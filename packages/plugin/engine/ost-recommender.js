'use strict';

const { callLlmByProvider, getProviderLabel } = require('./llm-client.js');

// LEGACY-READ-ONLY (차기 버전 삭제 예정: 구버전 주석 블록 본문 정리용)
const RISUMUSIC_BLOCK_STRIP_RE = /<!--\s*(?:RISUPOTIFY|RISUMUSIC)-CATALOG-V1\b[\s\S]*?-->/gi;
const SIMPLE_CATALOG_LINE_RE = /^\[\s*(?:리스포티파이|risupotify)(?:\s*\|[^\]]*)?\s*\]/im;

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRisuPotifyLoreEntry(entry) {
  if (!entry || typeof entry !== 'object') return true;
  const comment = String(entry.comment || '').trim();
  const content = String(entry.content || '');
  if (
    comment === 'RisuPotify.Music.List' ||
    comment === 'RisuPotify.Persona.List' ||
    comment.includes('[RisuPotify]') ||
    SIMPLE_CATALOG_LINE_RE.test(content) ||
    // LEGACY-READ-ONLY (차기 버전 삭제 예정)
    comment.includes('[RisuMusic]') ||
    content.includes('RISUPOTIFY-CATALOG-V1') ||
    content.includes('RISUMUSIC-CATALOG-V1')
  ) {
    return true;
  }
  return false;
}

/**
 * 현재 열려 있는 RisuAI / PocketRisu 봇의 이름 · 디스크립션 · 선택 가능한 로어북 항목 목록 · 첫 메시지 목록 추출
 */
async function extractBotProfileFromHost(hostAdapter) {
  let botTitle = '';
  let description = '';
  const loreEntries = [];
  const greetings = [];
  const seenLoreKeys = new Set();

  const [ch, hostEntries] = await Promise.all([
    hostAdapter.getCharacter().catch(() => null),
    hostAdapter.getCurrentLorebookEntries().catch(() => [])
  ]);

  if (ch && typeof ch === 'object') {
    if (typeof ch.name === 'string') botTitle = ch.name.trim();
    const descParts = [];
    for (const key of ['desc', 'description', 'personality', 'scenario', 'creatorNotes', 'creator_notes']) {
      if (typeof ch[key] === 'string' && ch[key].trim()) {
        const cleaned = ch[key].replace(RISUMUSIC_BLOCK_STRIP_RE, '').trim();
        if (cleaned) descParts.push(cleaned);
      }
    }
    description = descParts.join('\n\n').slice(0, 1800);

    // 봇 카드의 첫 메시지(기본 #1 + 대체 #2, #3...) 추출
    const baseFirst =
      (typeof ch.firstMessage === 'string' && ch.firstMessage.trim()) ||
      (typeof ch.first_mes === 'string' && ch.first_mes.trim()) ||
      '';
    if (baseFirst) {
      greetings.push({
        number: 1,
        fmIndex: -1,
        label: '첫 메시지 #1 (기본)',
        preview: baseFirst.replace(/\s+/g, ' ').slice(0, 80),
        text: baseFirst
      });
    }
    if (Array.isArray(ch.alternateGreetings)) {
      for (let i = 0; i < ch.alternateGreetings.length; i += 1) {
        const alt = typeof ch.alternateGreetings[i] === 'string' ? ch.alternateGreetings[i].trim() : '';
        if (!alt) continue;
        greetings.push({
          number: i + 2,
          fmIndex: i,
          label: `첫 메시지 #${i + 2} (대체 ${i + 1})`,
          preview: alt.replace(/\s+/g, ' ').slice(0, 80),
          text: alt
        });
      }
    }
  }

  const pushLoreEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (String(entry.mode || '').toLowerCase() === 'folder') return;
    if (isRisuPotifyLoreEntry(entry)) return;
    const comment = String(entry.comment || '').trim();
    const key = String(entry.key || '').trim();
    const content = String(entry.content || '').trim();
    if (!content) return;
    const dedupKey = `${comment}::${content.slice(0, 80)}`;
    if (seenLoreKeys.has(dedupKey)) return;
    seenLoreKeys.add(dedupKey);
    loreEntries.push({
      uid: `lore_${loreEntries.length + 1}`,
      comment: comment || key || `로어북 항목 #${loreEntries.length + 1}`,
      key,
      content,
      preview: content.replace(/\s+/g, ' ').slice(0, 100),
      charCount: content.length,
      alwaysActive: Boolean(entry.alwaysActive)
    });
  };

  if (Array.isArray(hostEntries)) {
    for (const entry of hostEntries) pushLoreEntry(entry);
  }
  if (ch && Array.isArray(ch.globalLore)) {
    for (const entry of ch.globalLore) pushLoreEntry(entry);
  }

  return {
    botTitle,
    description,
    loreEntries,
    greetings
  };
}

function normalizeTrackToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s*[\(\[][^()\[\]]*(?:remaster|remix|ver\.?|version|live|inst\.?|instrumental|edit|mix|feat\.?|ft\.?|acoustic|radio|ost)[^()\[\]]*[\)\]]/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function formatBlacklistLines(excludeTracks = [], maxItems = 80) {
  if (!Array.isArray(excludeTracks) || excludeTracks.length === 0) return [];
  const seen = new Set();
  const lines = [];
  for (const item of excludeTracks) {
    if (!item) continue;
    const title = typeof item === 'string' ? item.trim() : String(item.title || item.name || '').trim();
    const artist = typeof item === 'string' ? '' : String(item.artist || item.composer || '').trim();
    if (!title) continue;
    const key = `${normalizeTrackToken(title)}|${normalizeTrackToken(artist)}`;
    if (!key || key === '|' || seen.has(key)) continue;
    seen.add(key);
    lines.push(artist ? `- ${title} — ${artist}` : `- ${title}`);
    if (lines.length >= maxItems) break;
  }
  return lines;
}

function isBlacklistedSuggestion(suggestion, excludeTracks = []) {
  if (!suggestion || !Array.isArray(excludeTracks) || excludeTracks.length === 0) return false;
  const sTitle = normalizeTrackToken(suggestion.title || suggestion.name || '');
  const sArtist = normalizeTrackToken(suggestion.artist || suggestion.composer || '');
  if (!sTitle) return false;

  for (const ex of excludeTracks) {
    if (!ex) continue;
    const exTitle = normalizeTrackToken(typeof ex === 'string' ? ex : ex.title || ex.name || '');
    const exArtist = normalizeTrackToken(typeof ex === 'string' ? '' : ex.artist || ex.composer || '');
    if (!exTitle || sTitle !== exTitle) continue;
    if (
      !sArtist ||
      !exArtist ||
      sArtist === exArtist ||
      sArtist.includes(exArtist) ||
      exArtist.includes(sArtist) ||
      sTitle.length >= 8
    ) {
      return true;
    }
  }
  return false;
}

function formatSelectedLoreBlock(selectedLoreEntries = [], maxTotalChars = 2600) {
  if (!Array.isArray(selectedLoreEntries) || selectedLoreEntries.length === 0) return '';
  const lines = [];
  let total = 0;
  for (const entry of selectedLoreEntries) {
    if (!entry) continue;
    const title = String(entry.comment || entry.title || '').trim();
    const content = String(entry.content || '').trim().slice(0, 450);
    if (!content) continue;
    const line = title ? `- [${title}] ${content}` : `- ${content}`;
    if (total + line.length > maxTotalChars && lines.length > 0) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join('\n');
}

function buildOstRecommendationMessages({
  botTitle = '',
  botDescription = '',
  selectedLoreEntries = [],
  genres = '',
  referenceWorks = '',
  vocalPref = 'any',
  count = 6,
  excludeTracks = []
}) {
  const safeCount = Math.min(12, Math.max(3, Math.round(Number(count) || 6)));
  const blacklistLines = formatBlacklistLines(excludeTracks, 80);
  const selectedLoreBlock = formatSelectedLoreBlock(selectedLoreEntries, 2600);
  const vocalRule =
    vocalPref === 'instrumental'
      ? 'Prefer instrumental / orchestral / acoustic / soundtrack / lo-fi BGM tracks without heavy lyrics.'
      : vocalPref === 'vocal'
        ? 'Include fitting vocal songs as well as atmospheric OSTs.'
        : 'Mix instrumental BGM and fitting vocal tracks naturally depending on the scene.';

  const system = [
    'You are an expert OST/BGM Music Director for Korean AI roleplay bots.',
    'Recommend REAL, well-known songs or soundtracks that actually exist on Spotify.',
    'IMPORTANT: Do NOT invent Spotify URIs or IDs. Instead provide accurate real song titles, artists/composers, and clean Spotify search queries.',
    vocalRule,
    selectedLoreBlock
      ? 'Actively reflect the worldbuilding, locations, factions, emotions, and character themes from [선택된 로어북 설정] when choosing moods and tracks.'
      : '',
    blacklistLines.length > 0
      ? 'STRICT BLACKLIST RULE: NEVER recommend any track listed under [BLACKLIST] (nor remixes, covers, live versions, or alternate transliterations of them). Pick fresh, distinct artists and melodies.'
      : '',
    `Output ONLY a strict JSON array of exactly ${safeCount} items with this schema:`,
    '[{"title":"Exact Track Title","artist":"Primary Artist or Composer","searchQuery":"best concise Spotify search query","characters":["character name if specific, else empty array"],"moods":["2~4 short Korean mood tags"],"note":"short Korean description of when to play this track","priority":1|2|3}]',
    'Include variety across everyday/calm (priority 1), character/emotional/event (priority 2), and tension/climax (priority 3) scenes.',
    'Output ONLY the JSON array. No prose or markdown outside the JSON.'
  ]
    .filter(Boolean)
    .join('\n');

  const user = [
    `봇 / 작품 제목: ${String(botTitle || '(미지정)').trim()}`,
    `선호 장르 / 분위기: ${String(genres || '세계관에 어울리는 OST').trim()}`,
    referenceWorks ? `참고 작품 / 아티스트: ${String(referenceWorks).trim()}` : '',
    `요청 곡 수: ${safeCount}곡`,
    '',
    '[봇 디스크립션 / 세계관 / 등장인물]',
    String(botDescription || '일반적인 스토리 롤플레잉 봇').trim().slice(0, 1800),
    selectedLoreBlock ? '\n[선택된 로어북 설정 / 세계관 · 장소 · 인물 상세]' : '',
    selectedLoreBlock || '',
    blacklistLines.length > 0 ? '\n[BLACKLIST — ALREADY IN CATALOG / DO NOT RECOMMEND]' : '',
    blacklistLines.length > 0 ? blacklistLines.join('\n') : ''
  ]
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

function buildCopyableRecommendationPrompt(opts) {
  const msgs = buildOstRecommendationMessages(opts);
  return `${msgs[0].content}\n\n---\n\n${msgs[1].content}`;
}

/**
 * LLM 추천 응답 JSON 배열 내성 파서
 */
function parseRecommendationsJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_err) {
    // 첫 번째 JSON 배열 [...] 구간 추출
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
          parsed = JSON.parse(cleaned.slice(start, end + 1));
        } catch (_err2) {
          parsed = null;
        }
      }
    }
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && Array.isArray(parsed.recommendations)
      ? parsed.recommendations
      : parsed && Array.isArray(parsed.tracks)
        ? parsed.tracks
        : [];

  const normalized = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || item.name || '').trim();
    const artist = String(item.artist || item.composer || '').trim();
    const searchQuery = String(item.searchQuery || item.query || `${title} ${artist}`).trim();
    if (!title && !searchQuery) continue;

    const prioNum = Number(item.priority);
    const priority = Number.isFinite(prioNum) && prioNum >= 1 ? Math.min(3, Math.round(prioNum)) : 1;

    normalized.push({
      title: title || searchQuery,
      artist,
      searchQuery: searchQuery || `${title} ${artist}`.trim(),
      characters: Array.isArray(item.characters)
        ? item.characters.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
        : [],
      moods: Array.isArray(item.moods)
        ? item.moods.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
        : [],
      note: typeof item.note === 'string' ? item.note.trim().slice(0, 140) : '',
      priority
    });
  }
  return normalized;
}

/**
 * 1단계: LLM으로 봇 설명·장르 기반 추천 곡 목록 생성 (allowPlugins: true 준수)
 */
async function generateOstRecommendations({
  hostAdapter,
  storage,
  botTitle = '',
  botDescription = '',
  selectedLoreEntries = [],
  genres = '',
  referenceWorks = '',
  vocalPref = 'any',
  count = 6,
  excludeTracks = [],
  diagnostics = null
}) {
  const hasSelectedLore = Array.isArray(selectedLoreEntries) && selectedLoreEntries.length > 0;
  if (
    !String(botDescription || '').trim() &&
    !hasSelectedLore &&
    !String(genres || '').trim() &&
    !String(botTitle || '').trim()
  ) {
    throw new Error('봇 설명, 로어북 항목, 제목, 또는 원하는 장르 중 최소 한 가지를 입력해 주세요.');
  }

  const messages = buildOstRecommendationMessages({
    botTitle,
    botDescription,
    selectedLoreEntries,
    genres,
    referenceWorks,
    vocalPref,
    count,
    excludeTracks
  });

  const config = await storage.getConfig();
  const auth = await storage.getAuth();
  const provider = config.creatorRecommendModel || config.auxProvider || 'host';
  const rawText = await callLlmByProvider({
    providerId: provider,
    messages,
    temperature: 0.55,
    maxTokens: 4096,
    config,
    auth,
    hostAdapter
  });

  const rawSuggestions = parseRecommendationsJson(rawText);
  if (rawSuggestions.length === 0) {
    throw new Error('AI 응답에서 추천 곡 JSON 배열을 찾지 못했습니다. 다시 시도해 주세요.');
  }

  const suggestions = Array.isArray(excludeTracks) && excludeTracks.length > 0
    ? rawSuggestions.filter((sug) => !isBlacklistedSuggestion(sug, excludeTracks))
    : rawSuggestions;
  const filteredOut = rawSuggestions.length - suggestions.length;
  if (suggestions.length === 0) {
    throw new Error('AI가 이미 목록에 있는 곡만 추천했습니다. 다시 시도하거나 다른 장르/참고 작품을 입력해 주세요.');
  }

  if (diagnostics) {
    diagnostics.record('INFO', {
      code: 'OST_RECOMMEND_GENERATED',
      source: 'creator',
      message: `${getProviderLabel(provider, { short: true })} OST 추천 ${suggestions.length}곡 초안 생성 완료${filteredOut > 0 ? ` (중복 ${filteredOut}곡 제외)` : ''}`
    });
  }

  return { suggestions, filteredOut };
}

function scoreCandidate(suggestion, candidate) {
  const sTitle = String(suggestion.title || '').toLowerCase();
  const sArtist = String(suggestion.artist || '').toLowerCase();
  const cTitle = String(candidate.title || '').toLowerCase();
  const cArtist = String(candidate.artist || '').toLowerCase();
  let score = 0;
  if (sTitle && cTitle === sTitle) score += 10;
  else if (sTitle && (cTitle.includes(sTitle) || sTitle.includes(cTitle))) score += 5;
  if (sArtist && cArtist === sArtist) score += 8;
  else if (sArtist && (cArtist.includes(sArtist) || sArtist.includes(cArtist))) score += 4;
  return score;
}

/**
 * 2단계: 추천 곡 목록을 Spotify Search API (2026 limit<=10)로 실시간 검증·매칭
 */
async function matchRecommendationsWithSpotify({
  spotifyConnect,
  suggestions,
  maxCandidates = 5,
  delayMs = 120,
  diagnostics = null
}) {
  const safeLimit = Math.min(10, Math.max(1, Number(maxCandidates) || 5));
  const items = [];
  let matchedCount = 0;
  let unmatchedCount = 0;
  let rateLimited = false;
  let retryAfterSec = 0;

  for (let i = 0; i < suggestions.length; i += 1) {
    const sug = suggestions[i];
    if (rateLimited) {
      items.push({
        suggestion: sug,
        candidates: [],
        selectedIndex: 0,
        matched: false,
        checked: false,
        statusNote: '요청 한도(429)로 대기 중 — 잠시 후 개별 재검색 가능'
      });
      unmatchedCount += 1;
      continue;
    }

    let candidates = [];
    let statusNote = '';
    try {
      // 1차: 정밀 검색 (track + artist) 또는 searchQuery
      const primaryQuery =
        sug.title && sug.artist
          ? `track:${sug.title.replace(/"/g, '')} artist:${sug.artist.replace(/"/g, '')}`
          : sug.searchQuery;
      candidates = await spotifyConnect.searchTracks(primaryQuery, safeLimit);

      // 2차 폴백: 일반 키워드 검색 (한글/일어/OST 로마자 표기 보완)
      if (candidates.length === 0) {
        const fallbackQuery = sug.searchQuery || `${sug.title} ${sug.artist}`.trim();
        if (fallbackQuery && fallbackQuery !== primaryQuery) {
          await sleep(delayMs);
          candidates = await spotifyConnect.searchTracks(fallbackQuery, safeLimit);
        }
      }

      if (candidates.length > 1) {
        candidates = candidates
          .slice()
          .sort((a, b) => scoreCandidate(sug, b) - scoreCandidate(sug, a));
      }
    } catch (err) {
      if (err && (err.code === 'RATE_LIMITED' || err.status === 429)) {
        rateLimited = true;
        retryAfterSec = Number(err.retryAfterSec) || 5;
        statusNote = `Spotify 요청 한도 초과(429, ${retryAfterSec}초 대기 필요)`;
      } else {
        statusNote = (err && err.message) || '검색 중 오류';
      }
    }

    const matched = candidates.length > 0;
    if (matched) matchedCount += 1;
    else unmatchedCount += 1;

    items.push({
      suggestion: sug,
      candidates,
      selectedIndex: 0,
      matched,
      checked: matched,
      statusNote
    });

    if (i + 1 < suggestions.length && !rateLimited && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  if (diagnostics) {
    diagnostics.record(rateLimited ? 'WARN' : 'INFO', {
      code: rateLimited ? 'OST_MATCH_PARTIAL_429' : 'OST_MATCH_DONE',
      source: 'creator',
      message: `Spotify 실시간 매칭 완료: 성공 ${matchedCount}곡 / 미발견 ${unmatchedCount}곡`
    });
  }

  return {
    items,
    matchedCount,
    unmatchedCount,
    rateLimited,
    retryAfterSec
  };
}

module.exports = {
  extractBotProfileFromHost,
  formatBlacklistLines,
  isBlacklistedSuggestion,
  buildOstRecommendationMessages,
  buildCopyableRecommendationPrompt,
  parseRecommendationsJson,
  generateOstRecommendations,
  matchRecommendationsWithSpotify
};
