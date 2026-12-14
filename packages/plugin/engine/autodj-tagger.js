'use strict';

const { callLlmByProvider, getProviderLabel, getTaggingBatchSpec } = require('./llm-client.js');

/**
 * 통합 증분 AI 자동 태거 (오토 DJ + 제작자 스튜디오 공용)
 * - 외부 API(Gemini / OpenRouter / OpenAI / Anthropic / Vertex / Custom): 100곡/배치 · maxTokens 16384
 * - RisuAI 호스트 내장 모델(host / host_main): 50곡/배치 · maxTokens 8192
 * - 미분류 곡 전체를 400ms 시간차로 연속 처리하며 배치마다 즉시 캐시/반영 + 중단 지원
 * - 출력 토큰 제한으로 JSON 배열 끝이 잘려도 완성된 {...} 객체를 부분 구출
 */

function sleepMs(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function recoverTruncatedJsonObjects(text, fromIndex = 0) {
  const recovered = [];
  let inStr = false;
  let esc = false;
  let objDepth = 0;
  let objStart = -1;

  for (let i = Math.max(0, fromIndex); i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (objDepth === 0) objStart = i;
      objDepth += 1;
    } else if (ch === '}') {
      if (objDepth > 0) {
        objDepth -= 1;
        if (objDepth === 0 && objStart !== -1) {
          const slice = text.slice(objStart, i + 1);
          try {
            const parsed = JSON.parse(slice);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              recovered.push(parsed);
            }
          } catch (_err) {
            // skip malformed object fragment
          }
          objStart = -1;
        }
      }
    }
  }
  return recovered;
}

function parseAutoDjTagJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = cleaned.indexOf('[');
  if (start !== -1) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = start; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end !== -1) {
      try {
        const arr = JSON.parse(cleaned.slice(start, end + 1));
        if (Array.isArray(arr)) {
          return arr.filter((x) => x && typeof x === 'object');
        }
      } catch (_err) {
        // fall through to object-level recovery
      }
    }
    return recoverTruncatedJsonObjects(cleaned, start + 1);
  }

  return recoverTruncatedJsonObjects(cleaned, 0);
}

async function runBatchAiTagging({
  hostAdapter,
  storage,
  tracks = [],
  sourceName = '',
  botContext = '',
  includeCharacters = false,
  forceAll = false,
  batchSize = null,
  maxTokens = null,
  delayMs = 400,
  onBatchTagged = null,
  onProgress = null,
  shouldAbort = null,
  diagnostics = null
}) {
  const validTracks = Array.isArray(tracks)
    ? tracks.filter((t) => t && typeof t.id === 'string' && t.id.trim())
    : [];
  const targets = forceAll
    ? validTracks
    : validTracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0);

  if (targets.length === 0) {
    return {
      ok: true,
      aborted: false,
      processedBatches: 0,
      totalBatches: 0,
      batchSize: 0,
      taggedNow: 0,
      totalTargets: 0,
      remainingUntagged: 0,
      providerLabel: '',
      taggedItems: []
    };
  }

  const config = await storage.getConfig();
  const auth = await storage.getAuth();
  const spec = getTaggingBatchSpec(config.creatorTagModel || 'host');
  const provider = spec.providerId;
  const providerLabel = getProviderLabel(provider, { short: true });

  const safeBatch =
    Number.isFinite(Number(batchSize)) && Number(batchSize) > 0
      ? Math.min(100, Math.max(10, Math.round(Number(batchSize))))
      : spec.batchSize;
  const safeMaxTokens =
    Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
      ? Math.round(Number(maxTokens))
      : spec.maxTokens;
  const safeDelay = Number.isFinite(Number(delayMs)) ? Math.max(0, Number(delayMs)) : 400;

  const totalBatches = Math.ceil(targets.length / safeBatch);
  let processedBatches = 0;
  let taggedNow = 0;
  let aborted = false;
  const allTaggedItems = [];

  for (let b = 0; b < totalBatches; b += 1) {
    if (typeof shouldAbort === 'function' && shouldAbort()) {
      aborted = true;
      break;
    }

    const chunk = targets.slice(b * safeBatch, (b + 1) * safeBatch);
    if (typeof onProgress === 'function') {
      try {
        onProgress({
          phase: 'batch_start',
          batchIndex: b + 1,
          totalBatches,
          batchSize: safeBatch,
          processedTargets: b * safeBatch,
          totalTargets: targets.length,
          taggedNow,
          providerLabel
        });
      } catch (_err) {
        // ignore progress callback error
      }
    }

    const schemaLine = includeCharacters
      ? '[{"id":"<exact id>","characters":["<character name if specific, else empty>"],"moods":["2~4 short Korean mood/scene tags"],"note":"<short Korean sentence on which roleplay scene fits this track>","priority":1|2|3}]'
      : '[{"id":"<exact id>","moods":["2~4 short Korean mood/scene tags"],"note":"<short Korean sentence on which roleplay scene fits this track>","priority":1|2|3}]';

    const sys = [
      includeCharacters
        ? 'You are the RisuPotify OST Catalog Tagger for Korean AI roleplay bots.'
        : 'You are the RisuPotify Auto-DJ Music Classifier for Korean AI roleplay chats.',
      'For each song (id, title, artist), infer its musical vibe, tempo, and best roleplay scene timing from your music knowledge.',
      'Output ONLY a strict JSON array:',
      schemaLine,
      'priority: 1=일상/차분, 2=감성/로맨스/서사, 3=긴장/전투/클라이맥스.',
      'Keep exact id values. Output ONLY the JSON array with no extra prose or markdown.'
    ].join('\n');

    const usr = [
      sourceName ? `${includeCharacters ? '봇 제목' : '라이브러리 이름'}: ${sourceName}` : '',
      botContext ? `세계관/등장인물 메모: ${String(botContext).trim().slice(0, 600)}` : '',
      '',
      '[SONGS]',
      chunk.map((t) => `- id=${t.id} | title=${t.title} | artist=${t.artist || ''}`).join('\n')
    ]
      .filter((line, idx) => line !== '' || idx > 1)
      .join('\n');

    const rawText = await callLlmByProvider({
      providerId: provider,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: usr }
      ],
      temperature: 0.3,
      maxTokens: safeMaxTokens,
      config,
      auth,
      hostAdapter
    });

    const parsed = parseAutoDjTagJson(rawText);
    const byId = new Map();
    for (const row of parsed) {
      if (row && typeof row.id === 'string' && row.id.trim()) {
        byId.set(row.id.trim().toLowerCase(), row);
      }
    }

    const batchTagged = [];
    for (const tr of chunk) {
      const m = byId.get(String(tr.id || '').toLowerCase());
      if (!m) continue;
      const moods = Array.isArray(m.moods)
        ? m.moods.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 5)
        : [];
      const note = typeof m.note === 'string' ? m.note.trim().slice(0, 140) : '';
      const characters =
        includeCharacters && Array.isArray(m.characters)
          ? m.characters.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 5)
          : [];
      if (!moods.length && !note && !characters.length) continue;
      const item = {
        id: tr.id,
        uri: tr.uri || '',
        moods,
        note,
        priority: Number.isFinite(Number(m.priority))
          ? Math.min(3, Math.max(1, Math.round(Number(m.priority))))
          : 1
      };
      if (includeCharacters) {
        item.characters = characters;
      }
      batchTagged.push(item);
    }

    processedBatches += 1;
    allTaggedItems.push(...batchTagged);

    if (batchTagged.length > 0) {
      if (typeof onBatchTagged === 'function') {
        const savedRes = await onBatchTagged(batchTagged, { batchIndex: b + 1, totalBatches });
        if (savedRes && Number.isFinite(Number(savedRes.savedCount))) {
          taggedNow += Number(savedRes.savedCount);
        } else {
          taggedNow += batchTagged.length;
        }
      } else {
        taggedNow += batchTagged.length;
      }
    }

    if (typeof onProgress === 'function') {
      try {
        onProgress({
          phase: 'batch_done',
          batchIndex: b + 1,
          totalBatches,
          batchSize: safeBatch,
          processedTargets: Math.min(targets.length, (b + 1) * safeBatch),
          totalTargets: targets.length,
          taggedNow,
          providerLabel
        });
      } catch (_err) {
        // ignore progress callback error
      }
    }

    if (b + 1 < totalBatches) {
      if (typeof shouldAbort === 'function' && shouldAbort()) {
        aborted = true;
        break;
      }
      await sleepMs(safeDelay);
    }
  }

  return {
    ok: true,
    aborted,
    processedBatches,
    totalBatches,
    batchSize: safeBatch,
    taggedNow,
    totalTargets: targets.length,
    remainingUntagged: Math.max(0, targets.length - taggedNow),
    providerLabel,
    taggedItems: allTaggedItems
  };
}

async function tagUntaggedAutoDjTracks({
  hostAdapter,
  storage,
  catalogResolver,
  diagnostics = null,
  batchSize = null,
  onProgress = null,
  shouldAbort = null,
  delayMs = 400
}) {
  const status = await catalogResolver.getGlobalAutoDjStatus();
  if (!status.configured || status.tracks.length === 0) {
    throw new Error('먼저 내 플레이리스트 또는 좋아요 표시한 곡을 기본 오토 DJ로 지정해 주세요.');
  }

  const runRes = await runBatchAiTagging({
    hostAdapter,
    storage,
    tracks: status.tracks,
    sourceName: status.sourceName,
    includeCharacters: false,
    forceAll: false,
    batchSize,
    delayMs,
    onProgress,
    shouldAbort,
    diagnostics,
    onBatchTagged: async (batchTagged) => {
      const saved = await catalogResolver.applyTrackTagCache(batchTagged);
      return { savedCount: saved.cachedNow };
    }
  });

  const afterStatus = await catalogResolver.getGlobalAutoDjStatus();
  if (diagnostics && (runRes.taggedNow > 0 || runRes.aborted)) {
    diagnostics.record(runRes.aborted ? 'WARN' : 'INFO', {
      code: runRes.aborted ? 'AUTODJ_TAG_ABORTED' : 'AUTODJ_TAGGED',
      source: 'autodj',
      message: runRes.aborted
        ? `${runRes.providerLabel} 기본 오토 DJ 태깅 사용자 중단 (${runRes.taggedNow}곡 저장 · 전체 ${afterStatus.taggedCount}/${afterStatus.total}곡)`
        : `${runRes.providerLabel}로 기본 오토 DJ ${runRes.taggedNow}곡 AI 분위기 태깅 완료 (${runRes.batchSize}곡/배치 · 전체 ${afterStatus.taggedCount}/${afterStatus.total}곡)`
    });
  }

  return {
    ok: true,
    aborted: runRes.aborted,
    processedBatches: runRes.processedBatches,
    totalBatches: runRes.totalBatches,
    batchSize: runRes.batchSize,
    taggedNow: runRes.taggedNow,
    totalTagged: afterStatus.taggedCount,
    totalTracks: afterStatus.total,
    remainingUntagged: afterStatus.untaggedCount,
    providerLabel: runRes.providerLabel
  };
}

module.exports = {
  parseAutoDjTagJson,
  runBatchAiTagging,
  tagUntaggedAutoDjTracks
};
