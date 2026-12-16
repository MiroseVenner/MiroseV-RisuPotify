'use strict';

const { formatCatalogForPrompt } = require('../core/catalog-resolver.js');
const {
  extractResultString,
  hasUnclosedThinkingBlock,
  stripThinkingBlocks,
  isDecisionOnlyProvider,
  callDecisionModelSelection,
  callLlmByProvider,
  getProviderLabel,
  getTrackSelectionCap,
  selectTopTracksLocally
} = require('./llm-client.js');

/**
 * 보조 LLM 선곡 엔진 (SPEC 5.1)
 * - 통합 LLM 클라이언트(llm-client.js)를 통해 내장 보조 모델 및 외부 6종 API 호출
 */

/**
 * 내성 JSON 파서: 코드펜스나 앞뒤 설명문이 섞여도 첫 번째 유효 JSON 객체를 추출합니다.
 */
function parseAuxSelectionJson(rawText) {
  const fallback = {
    ok: false,
    decision: { action: 'keep', trackId: '', reason: 'PARSE_FALLBACK' }
  };
  if (typeof rawText !== 'string' || !rawText.trim()) return fallback;

  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  // 균형 잡힌 첫 JSON 객체 구간 추출
  const startIdx = cleaned.indexOf('{');
  if (startIdx === -1) return fallback;

  let depth = 0;
  let inStr = false;
  let escaped = false;
  let endIdx = -1;
  for (let i = startIdx; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx === -1) return fallback;
  const jsonSlice = cleaned.slice(startIdx, endIdx + 1);

  try {
    const obj = JSON.parse(jsonSlice);
    if (!obj || typeof obj !== 'object') return fallback;
    const action = String(obj.action || 'keep').trim().toLowerCase();
    if (action !== 'keep' && action !== 'play' && action !== 'pause') {
      return fallback;
    }
    const queueTrackIds = Array.isArray(obj.queueTrackIds)
      ? obj.queueTrackIds
          .filter((q) => typeof q === 'string' && q.trim())
          .map((q) => q.trim())
          .slice(0, 4)
      : [];
    return {
      ok: true,
      decision: {
        action,
        trackId: typeof obj.trackId === 'string' ? obj.trackId.trim() : '',
        queueTrackIds,
        reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 140) : ''
      }
    };
  } catch (_err) {
    return fallback;
  }
}

function buildAuxMessages({
  recentMessages = [],
  currentTrack = null,
  recentTrackIds = [],
  catalogTracks = [],
  activePersona = null,
  config = {},
  maxTracks = 500
}) {
  const priorityRule =
    config.priorityMode === 'character-first'
      ? '특정 등장인물이 장면의 중심이 되면 해당 캐릭터 전용 테마를 최우선으로 고릅니다.'
      : config.priorityMode === 'mood-first'
        ? '등장인물보다 현재 장면의 전반적인 분위기·감정선과 맞는 곡을 우선합니다.'
        : '등장인물 테마와 장면 분위기의 균형을 맞춰 자연스럽게 선택합니다.';

  const keepRule = config.strictKeepBias
    ? '3. Strong KEEP bias: if the current playing track still fits the scene, ALWAYS return {"action":"keep",...}. Change music only on major mood/scene shifts.'
    : '3. Responsive switching: if the scene, emotion, or active character shifts, proactively pick the best matching track. Return {"action":"keep",...} only when the exact same mood continues.';

  const recentSet = new Set(Array.isArray(recentTrackIds) ? recentTrackIds.filter(Boolean) : []);
  const recentListed =
    Array.isArray(catalogTracks) && catalogTracks.length > 2 && recentSet.size > 0
      ? catalogTracks
          .filter((t) => t && recentSet.has(t.id))
          .slice(0, 5)
          .map((t) => `${t.id} (${t.title || t.id})`)
      : [];

  const diversityRule = recentListed.length
    ? '6. Anti-repetition blacklist: when action is "play", treat [RECENTLY PLAYED] as a blacklist to avoid repeating the same songs; choose a fresh fitting track from [CATALOG] unless no other track matches the scene.'
    : '';

  const personaLine =
    activePersona && activePersona.name
      ? `현재 플레이어 페르소나: ${activePersona.name}${activePersona.note ? ` (${activePersona.note.slice(0, 60)})` : ''}`
      : '';
  const hasPersonaTracks = Array.isArray(catalogTracks) && catalogTracks.some((t) => t && t.personaMatched);
  const personaRule = hasPersonaTracks
    ? '7. Persona themes: tracks marked (현재 페르소나 전용) are dedicated to the active player persona; prefer them when the player persona takes the spotlight or matches the scene mood.'
    : '';

  const sys = [
    'You are the RisuMusic BGM Director. Select the best background music and optional follow-up queue tracks for the latest roleplay scene in ONE single decision.',
    'STRICT RULES:',
    '1. Output ONLY a single valid JSON object: {"action":"keep"|"play"|"pause","trackId":"<main id or empty>","queueTrackIds":["<optional 1~3 backup ids from CATALOG>"],"reason":"<short Korean reason>"}',
    '2. NEVER invent a trackId or queueTrackIds. You may ONLY pick exact ids listed in [CATALOG].',
    keepRule,
    '4. When action is "play", also suggest 1~3 mood-compatible backup ids in "queueTrackIds" (different from trackId) so playback stays continuous without disconnecting Spotify.',
    `5. Priority policy: ${priorityRule}`,
    diversityRule,
    personaRule
  ]
    .filter(Boolean)
    .join('\n');

  const currentLine = currentTrack
    ? `현재 재생 중: id=${currentTrack.id || 'unknown'} | ${currentTrack.title || ''}${currentTrack.characters && currentTrack.characters.length ? ` | chars:[${currentTrack.characters.join(',')}]` : ''}`
    : '현재 재생 중: 없음';

  const recentLimit = Math.min(10, Math.max(2, Number(config.recentTurns) || 4));
  const trimmedRecent = recentMessages.slice(-recentLimit).map((m, idx) => {
    const role = m && m.role === 'user' ? 'USER' : 'CHAR';
    const data = stripThinkingBlocks(
      String((m && (m.data ?? m.content)) || '').replace(/\[BGM\s*:\s*[^\]]+\]/gi, '')
    ).slice(0, 900);
    return `[${idx + 1}:${role}] ${data}`;
  });

  const stateText = [currentLine, personaLine, trimmedRecent.join('\n')].filter(Boolean).join('\n');
  const safeMaxTracks = Math.max(1, Math.round(Number(maxTracks) || 500));
  const selectedTracks =
    Array.isArray(catalogTracks) && catalogTracks.length > safeMaxTracks
      ? selectTopTracksLocally(catalogTracks, stateText, currentTrack, recentTrackIds, safeMaxTracks)
      : catalogTracks;

  const usr = [
    currentLine,
    personaLine,
    recentListed.length
      ? `\n[RECENTLY PLAYED — AVOID REPEATING WHEN SWITCHING]\n${recentListed.join(', ')}`
      : '',
    '',
    '[CATALOG]',
    formatCatalogForPrompt(selectedTracks, safeMaxTracks),
    '',
    '[RECENT CHAT]',
    trimmedRecent.join('\n\n')
  ]
    .filter((v, i) => v !== '' || i > 2)
    .join('\n');

  return [
    { role: 'system', content: sys },
    { role: 'user', content: usr }
  ];
}

function createAuxSelector({ hostAdapter, storage, diagnostics = null }) {
  let inflight = false;
  let lastProcessedSig = '';

  async function selectTrack({
    chatKey = '',
    messageSig = '',
    recentMessages = [],
    currentTrack = null,
    recentTrackIds = [],
    catalogTracks = [],
    activePersona = null,
    force = false
  }) {
    if (!Array.isArray(catalogTracks) || catalogTracks.length === 0) {
      return {
        skipped: true,
        code: 'EMPTY_CATALOG',
        decision: { action: 'keep', trackId: '', reason: '등록된 BGM 카탈로그가 없습니다.' }
      };
    }

    const dedupSig = `${chatKey}::${messageSig}`;
    if (!force && messageSig && dedupSig === lastProcessedSig) {
      return {
        skipped: true,
        code: 'DUPLICATE_TURN',
        decision: { action: 'keep', trackId: '', reason: '이미 분석된 턴입니다.' }
      };
    }
    if (inflight) {
      return {
        skipped: true,
        code: 'INFLIGHT',
        decision: { action: 'keep', trackId: '', reason: '선곡 분석이 이미 진행 중입니다.' }
      };
    }

    inflight = true;
    try {
      const config = await storage.getConfig();
      const auth = await storage.getAuth();
      const provider =
        config.autoSelectModel &&
        config.autoSelectModel !== 'main' &&
        config.autoSelectModel !== 'manual'
          ? config.autoSelectModel
          : config.auxProvider || 'host';

      let parsed;
      if (isDecisionOnlyProvider(provider)) {
        const decisionRes = await callDecisionModelSelection({
          providerId: provider,
          hostAdapter,
          config,
          auth,
          recentMessages,
          currentTrack,
          recentTrackIds,
          catalogTracks,
          activePersona
        });
        parsed = { ok: true, decision: decisionRes.decision };
      } else {
        const selectionCap = getTrackSelectionCap(provider);
        const messages = buildAuxMessages({
          recentMessages,
          currentTrack,
          recentTrackIds,
          catalogTracks,
          activePersona,
          config,
          maxTracks: selectionCap
        });
        const rawText = await callLlmByProvider({
          providerId: provider,
          messages,
          temperature: 0.2,
          maxTokens: 2048,
          config,
          auth,
          hostAdapter
        });
        parsed = parseAuxSelectionJson(rawText);
      }

      if (messageSig) {
        lastProcessedSig = dedupSig;
      }

      if (diagnostics) {
        diagnostics.record(parsed.ok ? 'INFO' : 'WARN', {
          code: parsed.ok ? 'AUX_SELECTED' : 'AUX_PARSE_FALLBACK',
          source: 'aux',
          message: `${getProviderLabel(provider, { short: true })} 자동 선곡 결과: ${parsed.decision.action}${parsed.decision.trackId ? `(${parsed.decision.trackId})` : ''} — ${parsed.decision.reason}`
        });
      }

      return {
        skipped: false,
        provider,
        parsedOk: parsed.ok,
        decision: parsed.decision
      };
    } catch (err) {
      if (diagnostics) {
        diagnostics.recordError('aux', err, 'AUX_CALL_FAILED');
      }
      return {
        skipped: false,
        error: err,
        decision: {
          action: 'keep',
          trackId: '',
          reason: (err && err.message) || '보조 LLM 호출 실패'
        }
      };
    } finally {
      inflight = false;
    }
  }

  return {
    selectTrack
  };
}

module.exports = {
  extractResultString,
  hasUnclosedThinkingBlock,
  stripThinkingBlocks,
  parseAuxSelectionJson,
  buildAuxMessages,
  createAuxSelector
};
