'use strict';

/**
 * 메인 LLM 숨김 태그 선곡기 (SPEC 5.2)
 * - output 단계: 응답 내 [BGM:트랙ID] 또는 [BGM:keep] / [BGM:pause] 감지
 * - display 단계: 채팅 화면에서 [BGM:...] 태그를 깔끔하게 제거해 몰입 유지
 */

const BGM_TAG_GLOBAL_RE = /\[BGM\s*:\s*([a-zA-Z0-9_-]+)\]/gi;
const BGM_TAG_CHECK_RE = /\[bgm\s*:\s*[a-z0-9_-]+\]/i;
const BGM_TAG_DISPLAY_RE = /[ \t]*\[BGM\s*:\s*[a-zA-Z0-9_-]+\][ \t]*/gi;
const DATA_URI_MASK_RE = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{128,}/gi;
const DISPLAY_LRU_MAX = 64;
const DISPLAY_LRU_MAX_LEN = 180000;
const displayLru = new Map();

function saveDisplayLru(key, val) {
  if (key.length > DISPLAY_LRU_MAX_LEN) return;
  if (displayLru.has(key)) {
    displayLru.delete(key);
  } else if (displayLru.size >= DISPLAY_LRU_MAX) {
    const oldest = displayLru.keys().next().value;
    if (oldest !== undefined) displayLru.delete(oldest);
  }
  displayLru.set(key, val);
}

function extractBgmTag(text) {
  if (typeof text !== 'string' || text.length < 7 || !text.includes('[')) {
    return null;
  }
  if (!BGM_TAG_CHECK_RE.test(text)) {
    return null;
  }
  BGM_TAG_GLOBAL_RE.lastIndex = 0;
  let lastMatch = null;
  let m;
  while ((m = BGM_TAG_GLOBAL_RE.exec(text)) !== null) {
    lastMatch = m[1];
  }
  if (!lastMatch) return null;

  const token = String(lastMatch).trim();
  const lower = token.toLowerCase();
  if (lower === 'keep') {
    return { action: 'keep', trackId: '', reason: '메인 LLM [BGM:keep]' };
  }
  if (lower === 'pause' || lower === 'stop' || lower === 'none' || lower === 'off') {
    return { action: 'pause', trackId: '', reason: `메인 LLM [BGM:${token}]` };
  }
  return {
    action: 'play',
    trackId: token,
    reason: `메인 LLM 태그 [BGM:${token}]`
  };
}

function stripBgmTagsForDisplay(text) {
  if (typeof text !== 'string' || text.length < 7 || !text.includes('[')) {
    return text;
  }
  if (text.length <= DISPLAY_LRU_MAX_LEN && displayLru.has(text)) {
    const cached = displayLru.get(text);
    displayLru.delete(text);
    displayLru.set(text, cached);
    return cached;
  }
  if (!BGM_TAG_CHECK_RE.test(text)) {
    saveDisplayLru(text, text);
    return text;
  }

  let working = text;
  const hoisted = [];
  if (working.includes('base64,')) {
    DATA_URI_MASK_RE.lastIndex = 0;
    working = working.replace(DATA_URI_MASK_RE, (uri) => {
      const idx = hoisted.length;
      hoisted.push(uri);
      return `\u0000RM_B64_${idx}\u0000`;
    });
  }

  BGM_TAG_DISPLAY_RE.lastIndex = 0;
  let out = working
    .replace(BGM_TAG_DISPLAY_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trimEnd();

  if (hoisted.length > 0) {
    out = out.replace(/\u0000RM_B64_(\d+)\u0000/g, (_m, i) => hoisted[Number(i)] || '');
  }

  saveDisplayLru(text, out);
  return out;
}

/**
 * 메인 LLM 모드 사용 시 글로벌 노트/작가의 노트에 붙여넣을 축약 프롬프트 안내문 생성
 * (SPEC 5.2: 권장 15곡 이하)
 */
function buildMainLlmPromptGuide(tracks, maxTracks = 15) {
  const list = Array.isArray(tracks) ? tracks.slice(0, maxTracks) : [];
  const lines = list.map((t) => {
    const tags = [
      ...(Array.isArray(t.characters) ? t.characters : []),
      ...(Array.isArray(t.moods) ? t.moods : [])
    ].slice(0, 4);
    return `- ${t.id}: ${t.title}${tags.length ? ` (${tags.join(', ')})` : ''}`;
  });
  return [
    '[RisuMusic BGM Tag Rule]',
    'At the very end of every response, output exactly ONE hidden tag: [BGM:track_id] or [BGM:keep] or [BGM:pause].',
    'ONLY use an exact track_id from the list below. Prefer [BGM:keep] unless the mood or active character clearly shifts.',
    lines.length ? lines.join('\n') : '- (현재 봇에 등록된 BGM 카탈로그가 없습니다)'
  ].join('\n');
}

module.exports = {
  extractBgmTag,
  stripBgmTagsForDisplay,
  buildMainLlmPromptGuide
};
