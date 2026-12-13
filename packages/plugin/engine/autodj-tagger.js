'use strict';

const { callLlmByProvider, getProviderLabel } = require('./llm-client.js');

/**
 * 내 라이브러리 오토 DJ — 최초 1회 증분 AI 자동 태거
 * - 이미 trackTagCache에 분위기 태그가 있는 곡은 건너뛰고 미분류 곡만 배치(25곡 단위)로 태깅
 * - Jev는 분류 전용이므로 일반 생성 모델(config.creatorTagModel -> 기본 내장 보조 모델)을 사용
 * - 태깅 완료된 곡은 URI 기준으로 영구 캐시되어, 이후 대화 중 Jev/보조 LLM이 초고속·정확 선곡
 */

function parseAutoDjTagJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = cleaned.indexOf('[');
  if (start === -1) return [];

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
  if (end === -1) return [];
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object') : [];
  } catch (_err) {
    return [];
  }
}

async function tagUntaggedAutoDjTracks({
  hostAdapter,
  storage,
  catalogResolver,
  diagnostics = null,
  batchSize = 25,
  maxBatches = 4
}) {
  const status = await catalogResolver.getGlobalAutoDjStatus();
  if (!status.configured || status.tracks.length === 0) {
    throw new Error('먼저 내 플레이리스트 또는 좋아요 표시한 곡을 기본 오토 DJ로 지정해 주세요.');
  }

  const untagged = status.tracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0);
  if (untagged.length === 0) {
    return {
      ok: true,
      taggedNow: 0,
      totalTagged: status.taggedCount,
      totalTracks: status.total,
      remainingUntagged: 0,
      providerLabel: ''
    };
  }

  const config = await storage.getConfig();
  const auth = await storage.getAuth();
  const rawProv = config.creatorTagModel || 'host';
  const provider = rawProv === 'openrouter_jev' || rawProv === 'main' || rawProv === 'manual' ? 'host' : rawProv;
  const providerLabel = getProviderLabel(provider, { short: true });

  const safeBatch = Math.min(30, Math.max(5, Math.round(Number(batchSize) || 25)));
  const safeMaxBatches = Math.min(8, Math.max(1, Math.round(Number(maxBatches) || 4)));

  let taggedNow = 0;
  let processedBatches = 0;

  for (let offset = 0; offset < untagged.length && processedBatches < safeMaxBatches; offset += safeBatch) {
    const chunk = untagged.slice(offset, offset + safeBatch);
    processedBatches += 1;

    const sys = [
      'You are the RisuPotify Auto-DJ Music Classifier for Korean AI roleplay chats.',
      'For each song (id, title, artist), infer its musical vibe, tempo, and best roleplay scene timing from your music knowledge.',
      'Output ONLY a strict JSON array:',
      '[{"id":"<exact id>","moods":["2~4 short Korean mood/scene tags"],"note":"<short Korean sentence on which roleplay scene fits this track>","priority":1|2|3}]',
      'priority: 1=일상/차분, 2=감성/로맨스/서사, 3=긴장/전투/클라이맥스.',
      'Keep exact id values. Output ONLY the JSON array with no extra prose.'
    ].join('\n');

    const usr = [
      `라이브러리 이름: ${status.sourceName}`,
      '',
      '[SONGS]',
      chunk.map((t) => `- id=${t.id} | title=${t.title} | artist=${t.artist || ''}`).join('\n')
    ].join('\n');

    const rawText = await callLlmByProvider({
      providerId: provider,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: usr }
      ],
      temperature: 0.3,
      maxTokens: 1600,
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
      if (!moods.length && !note) continue;
      batchTagged.push({
        uri: tr.uri,
        moods,
        note,
        priority: Number.isFinite(Number(m.priority)) ? Math.min(3, Math.max(1, Math.round(Number(m.priority)))) : 1
      });
    }

    if (batchTagged.length > 0) {
      const saved = await catalogResolver.applyTrackTagCache(batchTagged);
      taggedNow += saved.cachedNow;
    }
  }

  const afterStatus = await catalogResolver.getGlobalAutoDjStatus();
  if (diagnostics) {
    diagnostics.record('INFO', {
      code: 'AUTODJ_TAGGED',
      source: 'autodj',
      message: `${providerLabel}로 기본 오토 DJ ${taggedNow}곡 AI 분위기 태깅 완료 (전체 ${afterStatus.taggedCount}/${afterStatus.total}곡)`
    });
  }

  return {
    ok: true,
    processedBatches,
    taggedNow,
    totalTagged: afterStatus.taggedCount,
    totalTracks: afterStatus.total,
    remainingUntagged: afterStatus.untaggedCount,
    providerLabel
  };
}

module.exports = {
  parseAutoDjTagJson,
  tagUntaggedAutoDjTracks
};
