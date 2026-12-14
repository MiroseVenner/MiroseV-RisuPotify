'use strict';

const { LOREBOOK_META } = require('../meta.js');
const {
  normalizeTrack,
  normalizeFirstMessages,
  extractSpotifyTrackUri
} = require('../adapters/playback-interface.js');

const CATALOG_SCHEMA_ID = 'risupotify-catalog-v1';
const SIMPLE_CATALOG_HEADER_RE = /^\[\s*(?:리스포티파이|risupotify)(?:\s*\|([^\]]*))?\s*\]$/i;
const SIMPLE_CATALOG_DETECT_RE =
  /(?:^|\r?\n)\s*\[\s*(?:리스포티파이|risupotify)(?:\s*\|[^\]]*)?\s*\]/i;
const SIMPLE_HEADER_KV_RE =
  /^(우선|priority|policy|쿨다운|cooldown|페르소나|persona|personas)\s*=\s*([\s\S]*)$/i;
const SIMPLE_TRACK_KV_RE =
  /^(id|제목|title|가수|아티스트|artist|링크|uri|url|spotify|스포티파이|유튜브|youtube|yt|오디오|audio|인물|캐릭터|chars|characters|페르소나|persona|personas|유저|첫메시지|오프닝|인사|greeting|first|fm|분위기|태그|moods|mood|설명|메모|note|우선|우선순위|priority|p|반복|repeat)\s*=\s*([\s\S]*)$/i;

// LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
const LEGACY_ACCEPTED_SCHEMA_IDS = new Set(['risupotify-catalog-v1', 'risumusic-catalog-v1']);
const LEGACY_CATALOG_MARKER_RE = /<!--\s*(?:RISUPOTIFY|RISUMUSIC)-CATALOG-V1\b([\s\S]*?)-->/gi;

const SAMPLE_CATALOG = Object.freeze({
  schema: CATALOG_SCHEMA_ID,
  botTitle: '샘플 시나리오 봇',
  defaultPolicy: {
    priorityMode: 'balanced',
    cooldownTurns: 0
  },
  tracks: [
    {
      id: 'cafe_calm',
      title: 'Rainy Afternoon',
      artist: 'Acoustic Trio',
      provider: 'spotify',
      uri: 'spotify:track:0VjIjW4GlUZAMYd2vXMi3b',
      sources: { spotify: 'spotify:track:0VjIjW4GlUZAMYd2vXMi3b' },
      characters: [],
      moods: ['일상', '카페', '차분함'],
      note: '평온한 일상 대화나 휴식 장면일 때',
      priority: 1,
      repeat: true
    },
    {
      id: 'duel_tension',
      title: 'Crimson Waltz',
      artist: 'Example Composer',
      provider: 'spotify',
      uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
      sources: { spotify: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' },
      characters: ['엘리나'],
      moods: ['긴장', '결투', '위기'],
      note: '무기를 들거나 결정적 대립·전투가 시작될 때',
      priority: 3,
      repeat: true
    }
  ]
});

function sanitizeTrackId(rawId, fallbackSeed = 'track') {
  const cleaned = String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned) return cleaned.slice(0, 48);
  return String(fallbackSeed)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 48) || 'track';
}

function normalizeCatalogTrack(raw, tier = 1) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.disabled === true) {
    const uri = raw.uri ? extractSpotifyTrackUri(raw.uri) || String(raw.uri).trim() : '';
    const id = raw.id ? sanitizeTrackId(raw.id) : '';
    if (!id && !uri) return null;
    return {
      id,
      uri,
      disabled: true,
      tier
    };
  }

  const base = normalizeTrack(raw);
  if (!base) return null;
  return {
    ...base,
    id: sanitizeTrackId(raw.id || base.id, base.uri.slice(-8)),
    disabled: false,
    tier
  };
}

function escapeSimpleField(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .trim();
}

function unescapeSimpleField(value) {
  return String(value ?? '')
    .replace(/\\(\\|[|])/g, '$1')
    .trim();
}

function splitUnescapedPipes(text) {
  const str = String(text ?? '');
  const parts = [];
  let current = '';
  let backslashes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\\') {
      backslashes += 1;
      current += ch;
      continue;
    }
    if (ch === '|' && backslashes % 2 === 0) {
      parts.push(current);
      current = '';
      backslashes = 0;
      continue;
    }
    backslashes = 0;
    current += ch;
  }
  parts.push(current);
  return parts;
}

function hasCatalogMarkup(text) {
  if (typeof text !== 'string' || !text) return false;
  if (SIMPLE_CATALOG_DETECT_RE.test(text)) return true;
  // LEGACY-READ-ONLY (차기 버전 삭제 예정)
  return text.includes('RISUPOTIFY-CATALOG-V1') || text.includes('RISUMUSIC-CATALOG-V1');
}

function parseSimplePolicyMode(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === '등장인물' || val === '인물' || val === 'character-first' || val === 'character') {
    return 'character-first';
  }
  if (val === '분위기' || val === 'mood-first' || val === 'mood') {
    return 'mood-first';
  }
  return 'balanced';
}

function parseSimpleCatalogHeader(line) {
  const m = SIMPLE_CATALOG_HEADER_RE.exec(String(line || '').trim());
  if (!m) return null;
  let botTitle = '';
  let priorityMode = 'balanced';
  let cooldownTurns = 0;
  let hasPolicy = false;
  let personas = [];

  if (m[1]) {
    const segments = splitUnescapedPipes(m[1]);
    for (const rawSeg of segments) {
      const seg = rawSeg.trim();
      if (!seg) continue;
      const kv = SIMPLE_HEADER_KV_RE.exec(seg);
      if (kv) {
        const key = kv[1].toLowerCase();
        const rawVal = kv[2];
        const val = unescapeSimpleField(rawVal);
        if (key === '우선' || key === 'priority' || key === 'policy') {
          priorityMode = parseSimplePolicyMode(val);
          hasPolicy = true;
        } else if (key === '쿨다운' || key === 'cooldown') {
          const num = Number(val);
          if (Number.isFinite(num)) {
            cooldownTurns = Math.max(0, Math.min(5, Math.round(num)));
            hasPolicy = true;
          }
        } else if (key === '페르소나' || key === 'persona' || key === 'personas') {
          personas = rawVal
            .split(/[,，]/)
            .map((s) => unescapeSimpleField(s))
            .filter(Boolean);
        }
      } else if (!botTitle) {
        botTitle = unescapeSimpleField(seg);
      }
    }
  }

  return {
    botTitle,
    personas,
    defaultPolicy: hasPolicy ? { priorityMode, cooldownTurns } : null
  };
}

function parseSimpleTrackLine(line, idx = 0, inheritedPersonas = []) {
  const m = /^[-*•]\s+([\s\S]+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const segments = splitUnescapedPipes(m[1]);

  let uri = '';
  let provider = 'spotify';
  const sources = {};
  let titleSeg = '';
  let explicitTitle = '';
  let positionalArtist = '';
  let hasExplicitArtist = false;
  let explicitArtist = '';
  let explicitId = '';
  let characters = [];
  let personas = Array.isArray(inheritedPersonas) ? inheritedPersonas.slice() : [];
  let firstMessages = [];
  let moods = [];
  let note = '';
  let priority = 1;
  let repeat = true;

  for (const rawSeg of segments) {
    const trimmed = rawSeg.trim();
    if (!trimmed) continue;

    // URL 쿼리(?si=...)의 '='가 키-값으로 오인되지 않도록 Spotify URI/URL/22자 ID를 먼저 검사
    const directSpotifyUri = extractSpotifyTrackUri(unescapeSimpleField(trimmed));
    if (directSpotifyUri) {
      if (!uri) {
        uri = directSpotifyUri;
        provider = 'spotify';
      }
      sources.spotify = directSpotifyUri;
      continue;
    }

    const kv = SIMPLE_TRACK_KV_RE.exec(trimmed);
    if (kv) {
      const key = kv[1].toLowerCase();
      const rawVal = kv[2];
      const val = unescapeSimpleField(rawVal);

      if (key === 'id') {
        explicitId = val;
      } else if (key === '제목' || key === 'title') {
        explicitTitle = val;
      } else if (key === '가수' || key === '아티스트' || key === 'artist') {
        hasExplicitArtist = true;
        explicitArtist = val;
      } else if (key === '링크' || key === 'uri' || key === 'url' || key === 'spotify' || key === '스포티파이') {
        const parsedUri = extractSpotifyTrackUri(val);
        if (parsedUri) {
          uri = parsedUri;
          provider = 'spotify';
          sources.spotify = parsedUri;
        }
      } else if (key === '유튜브' || key === 'youtube' || key === 'yt') {
        if (val) sources.youtube = val;
      } else if (key === '오디오' || key === 'audio') {
        if (val) sources.audio = val;
      } else if (key === '인물' || key === '캐릭터' || key === 'chars' || key === 'characters') {
        characters = rawVal
          .split(/[,，]/)
          .map((s) => unescapeSimpleField(s))
          .filter(Boolean);
      } else if (key === '페르소나' || key === 'persona' || key === 'personas' || key === '유저') {
        const parsedPersonas = rawVal
          .split(/[,，]/)
          .map((s) => unescapeSimpleField(s))
          .filter(Boolean);
        personas = Array.from(new Set([...personas, ...parsedPersonas]));
      } else if (
        key === '첫메시지' ||
        key === '오프닝' ||
        key === '인사' ||
        key === 'greeting' ||
        key === 'first' ||
        key === 'fm'
      ) {
        firstMessages = normalizeFirstMessages(val);
      } else if (key === '분위기' || key === '태그' || key === 'moods' || key === 'mood') {
        moods = rawVal
          .split(/[,，]/)
          .map((s) => unescapeSimpleField(s))
          .filter(Boolean);
      } else if (key === '설명' || key === '메모' || key === 'note') {
        note = val;
      } else if (key === '우선' || key === '우선순위' || key === 'priority' || key === 'p') {
        const lower = val.toLowerCase();
        if (lower === '클라이맥스' || lower === '높음') {
          priority = 3;
        } else if (lower === '중요' || lower === '캐릭터' || lower === '이벤트') {
          priority = 2;
        } else if (lower === '보통' || lower === '일반') {
          priority = 1;
        } else {
          const num = Number(val);
          if (Number.isFinite(num) && num >= 1) {
            priority = Math.min(3, Math.round(num));
          }
        }
      } else if (key === '반복' || key === 'repeat') {
        const lower = val.toLowerCase();
        if (lower === '꺼짐' || lower === 'off' || lower === 'false' || lower === '0' || lower === 'no' || lower === '아니오') {
          repeat = false;
        } else {
          repeat = true;
        }
      }
      continue;
    }

    const unescaped = unescapeSimpleField(trimmed);
    if (!titleSeg) {
      titleSeg = unescaped;
    } else if (!positionalArtist) {
      positionalArtist = unescaped;
    }
  }

  if (!uri) return null;

  let title = '';
  let artist = '';
  if (hasExplicitArtist) {
    title = explicitTitle || titleSeg;
    artist = explicitArtist;
  } else if (positionalArtist) {
    title = explicitTitle || titleSeg;
    artist = positionalArtist;
  } else if (titleSeg.includes(' - ')) {
    const sepIdx = titleSeg.lastIndexOf(' - ');
    title = explicitTitle || titleSeg.slice(0, sepIdx).trim();
    artist = titleSeg.slice(sepIdx + 3).trim();
  } else {
    title = explicitTitle || titleSeg;
    artist = '';
  }

  if (!title) title = uri;
  const resolvedId = explicitId
    ? sanitizeTrackId(explicitId)
    : sanitizeTrackId(title, uri.slice(-8) || `track_${idx + 1}`);

  return normalizeCatalogTrack(
    {
      id: resolvedId,
      title,
      artist,
      provider,
      uri,
      sources,
      characters,
      personas,
      firstMessages,
      moods,
      note,
      priority,
      repeat
    },
    1
  );
}

/**
 * 창냄 스타일 간편 로어북 문법([리스포티파이|...] + "- 곡명 - 가수 | spotify:track:... | 키=값") 파싱
 */
function parseSimpleCatalogBlocks(text, { allowHeaderless = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let current = null;

  const flushCurrent = () => {
    if (current && current.tracks.length > 0) {
      blocks.push(current);
    }
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const header = parseSimpleCatalogHeader(trimmed);
    if (header) {
      flushCurrent();
      current = {
        schema: CATALOG_SCHEMA_ID,
        botTitle: header.botTitle,
        personaTarget: header.personas.join(', '),
        headerPersonas: header.personas,
        defaultPolicy: header.defaultPolicy,
        tracks: []
      };
      continue;
    }

    if (!current) continue;
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    if (trimmed.startsWith('<!--')) {
      flushCurrent();
      continue;
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      const track = parseSimpleTrackLine(trimmed, current.tracks.length, current.headerPersonas);
      if (track) current.tracks.push(track);
      continue;
    }
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      flushCurrent();
    }
  }
  flushCurrent();

  if (blocks.length === 0 && allowHeaderless) {
    const tracks = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
      if (/^[-*•]\s+/.test(trimmed)) {
        const track = parseSimpleTrackLine(trimmed, tracks.length);
        if (track) tracks.push(track);
      }
    }
    if (tracks.length > 0) {
      blocks.push({
        schema: CATALOG_SCHEMA_ID,
        botTitle: '',
        defaultPolicy: null,
        tracks
      });
    }
  }

  return blocks;
}

/**
 * LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
 * 이전 HTML 주석 JSON 블록(<!-- RISUPOTIFY|RISUMUSIC-CATALOG-V1 { ... } -->) 임시 로드 전용 파서
 */
function parseLegacyCatalogBlocks(text) {
  if (
    typeof text !== 'string' ||
    (!text.includes('RISUPOTIFY-CATALOG-V1') && !text.includes('RISUMUSIC-CATALOG-V1'))
  ) {
    return [];
  }
  const legacyBlocks = [];
  LEGACY_CATALOG_MARKER_RE.lastIndex = 0;
  let match;
  while ((match = LEGACY_CATALOG_MARKER_RE.exec(text)) !== null) {
    const rawJson = String(match[1] || '').trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !LEGACY_ACCEPTED_SCHEMA_IDS.has(parsed.schema) ||
        !Array.isArray(parsed.tracks)
      ) {
        continue;
      }
      const tracks = [];
      for (const item of parsed.tracks) {
        const norm = normalizeCatalogTrack(item, 1);
        if (norm) tracks.push(norm);
      }
      legacyBlocks.push({
        schema: CATALOG_SCHEMA_ID,
        botTitle: typeof parsed.botTitle === 'string' ? parsed.botTitle.trim() : '',
        defaultPolicy:
          parsed.defaultPolicy && typeof parsed.defaultPolicy === 'object'
            ? {
                priorityMode: parsed.defaultPolicy.priorityMode,
                cooldownTurns: parsed.defaultPolicy.cooldownTurns
              }
            : null,
        tracks
      });
    } catch (_err) {
      // 잘못된 구버전 JSON 블록은 건너뜀
    }
  }
  return legacyBlocks;
}

/**
 * 텍스트 내 표준 간편 문법([리스포티파이|...])을 파싱합니다. (구버전 JSON 블록은 임시 로드 전용 폴백)
 */
function parseCatalogMarkerBlocks(text, opts = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    return [];
  }
  const results = [];
  const allowHeaderless = Boolean(opts && opts.allowHeaderless);

  // 1) 표준 간편 문법 우선 추출
  const simpleBlocks = parseSimpleCatalogBlocks(text, { allowHeaderless: false });
  if (simpleBlocks.length > 0) {
    results.push(...simpleBlocks);
  }

  // 2) LEGACY-READ-ONLY: 이전 JSON 주석 문법 임시 로드 전용 (차기 버전 삭제 예정)
  const legacyBlocks = parseLegacyCatalogBlocks(text);
  if (legacyBlocks.length > 0) {
    results.push(...legacyBlocks);
  }

  // 3) 전용 로어북/붙여넣기 폴백: 헤더 없이 "- 곡명 | 링크" 줄만 적은 경우
  if (results.length === 0 && allowHeaderless) {
    const bareBlocks = parseSimpleCatalogBlocks(text, { allowHeaderless: true });
    if (bareBlocks.length > 0) {
      results.push(...bareBlocks);
    }
  }

  return results;
}

function buildCatalogPayload(catalog) {
  const safeTracks = (Array.isArray(catalog && catalog.tracks) ? catalog.tracks : [])
    .map((t) => normalizeCatalogTrack(t, 1))
    .filter((t) => t && !t.disabled)
    .map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      provider: t.provider,
      uri: t.uri,
      sources: t.sources,
      characters: t.characters,
      personas: t.personas,
      firstMessages: t.firstMessages,
      moods: t.moods,
      note: t.note,
      priority: t.priority,
      repeat: t.repeat
    }));

  const rawPolicy =
    catalog && catalog.defaultPolicy && typeof catalog.defaultPolicy === 'object'
      ? catalog.defaultPolicy
      : null;
  const priorityMode =
    rawPolicy && ['balanced', 'character-first', 'mood-first'].includes(rawPolicy.priorityMode)
      ? rawPolicy.priorityMode
      : 'balanced';
  const cooldownTurns =
    rawPolicy && Number.isFinite(Number(rawPolicy.cooldownTurns))
      ? Math.max(0, Math.min(5, Math.round(Number(rawPolicy.cooldownTurns))))
      : 0;

  return {
    schema: CATALOG_SCHEMA_ID,
    botTitle: typeof (catalog && catalog.botTitle) === 'string' ? catalog.botTitle.trim() : '',
    personaTarget:
      typeof (catalog && catalog.personaTarget) === 'string' ? catalog.personaTarget.trim() : '',
    defaultPolicy: { priorityMode, cooldownTurns },
    tracks: safeTracks
  };
}

/**
 * 비활성 로어북/메모 수납용 창냄 스타일 간편 문법 직렬화 (Zero-Leak: 허용 필드만 출력, 기본값 생략)
 */
function serializeCatalogBlock(catalog, opts = {}) {
  const payload = buildCatalogPayload(catalog);
  const headerPersona = String((opts && opts.personaTarget) || payload.personaTarget || '').trim();
  const headerPersonaList = headerPersona
    ? headerPersona
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const headerPersonaLower = new Set(headerPersonaList.map((s) => s.toLowerCase()));

  const headerParts = ['리스포티파이'];
  if (payload.botTitle) {
    headerParts.push(escapeSimpleField(payload.botTitle));
  }
  if (headerPersonaList.length > 0) {
    headerParts.push(`페르소나=${headerPersonaList.map(escapeSimpleField).join(', ')}`);
  }
  if (payload.defaultPolicy.priorityMode === 'character-first') {
    headerParts.push('우선=등장인물');
  } else if (payload.defaultPolicy.priorityMode === 'mood-first') {
    headerParts.push('우선=분위기');
  }
  if (payload.defaultPolicy.cooldownTurns > 0) {
    headerParts.push(`쿨다운=${payload.defaultPolicy.cooldownTurns}`);
  }

  const lines = [`[${headerParts.join('|')}]`];
  for (const t of payload.tracks) {
    const parts = [];
    const titleEsc = escapeSimpleField(t.title);
    const artistEsc = escapeSimpleField(t.artist);
    const hasDashInTitle = String(t.title || '').includes(' - ');

    if (artistEsc && !hasDashInTitle) {
      parts.push(`${titleEsc} - ${artistEsc}`);
    } else {
      parts.push(titleEsc);
    }

    parts.push(t.uri);

    if (artistEsc && hasDashInTitle) {
      parts.push(`가수=${artistEsc}`);
    } else if (!artistEsc && hasDashInTitle) {
      parts.push('가수=');
    }

    if (Array.isArray(t.firstMessages) && t.firstMessages.length > 0) {
      parts.push(`첫메시지=${t.firstMessages.join(', ')}`);
    }
    const extraPersonas = (Array.isArray(t.personas) ? t.personas : []).filter(
      (p) => !headerPersonaLower.has(String(p || '').trim().toLowerCase())
    );
    if (extraPersonas.length > 0) {
      parts.push(`페르소나=${extraPersonas.map(escapeSimpleField).join(', ')}`);
    }
    if (Array.isArray(t.characters) && t.characters.length > 0) {
      parts.push(`인물=${t.characters.map(escapeSimpleField).join(', ')}`);
    }
    if (Array.isArray(t.moods) && t.moods.length > 0) {
      parts.push(`분위기=${t.moods.map(escapeSimpleField).join(', ')}`);
    }
    if (t.note) {
      parts.push(`설명=${escapeSimpleField(t.note)}`);
    }
    if (Number(t.priority) > 1) {
      parts.push(`우선=${Math.min(3, Math.round(Number(t.priority)))}`);
    }
    if (t.repeat === false) {
      parts.push('반복=꺼짐');
    }

    const defaultAutoId = sanitizeTrackId(t.title, t.uri.slice(-8));
    if (t.id && t.id !== defaultAutoId) {
      parts.push(`id=${escapeSimpleField(t.id)}`);
    }

    if (t.sources && typeof t.sources === 'object') {
      if (t.sources.youtube) {
        parts.push(`유튜브=${escapeSimpleField(t.sources.youtube)}`);
      }
      if (t.sources.audio || t.sources.audioUrl) {
        parts.push(`오디오=${escapeSimpleField(t.sources.audio || t.sources.audioUrl)}`);
      }
    }

    lines.push(`- ${parts.join(' | ')}`);
  }

  return lines.join('\n');
}

/**
 * 하이브리드 3단 소스 병합:
 * Tier 1(봇 카드) -> Tier 2(유저 본인 Spotify 플리) -> Tier 3(봇별 커스텀 오버라이드)
 * 동일 id 또는 동일 uri 충돌 시 높은 Tier가 덮어씁니다. Tier 3의 disabled:true는 목록에서 제외합니다.
 */
function mergeCatalogTiers({ tier1 = [], tier2 = [], tier3 = [] }) {
  const ordered = [];

  function applyTrack(rawTrack, tier) {
    const track = normalizeCatalogTrack(rawTrack, tier);
    if (!track) return;

    const existingIdx = ordered.findIndex(
      (item) =>
        (track.id && item.id === track.id) ||
        (track.uri && item.uri === track.uri)
    );

    if (track.disabled) {
      if (existingIdx !== -1) {
        ordered[existingIdx] = { ...ordered[existingIdx], disabled: true, tier };
      }
      return;
    }

    if (existingIdx !== -1) {
      const prev = ordered[existingIdx];
      ordered[existingIdx] = {
        ...prev,
        ...track,
        characters: track.characters.length ? track.characters : prev.characters,
        personas: track.personas.length ? track.personas : prev.personas,
        firstMessages: track.firstMessages.length ? track.firstMessages : prev.firstMessages,
        moods: track.moods.length ? track.moods : prev.moods,
        note: track.note || prev.note,
        personaMatched: Boolean(track.personaMatched || prev.personaMatched),
        disabled: false,
        tier
      };
    } else {
      ordered.push(track);
    }
  }

  for (const t of tier1) applyTrack(t, 1);
  for (const t of tier2) applyTrack(t, 2);
  for (const t of tier3) applyTrack(t, 3);

  const activeTracks = ordered.filter((t) => !t.disabled);
  // 고유 ID 보장
  const usedIds = new Set();
  for (const t of activeTracks) {
    let candidate = t.id;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${t.id}_${suffix}`;
      suffix += 1;
    }
    t.id = candidate;
    usedIds.add(candidate);
  }
  return activeTracks;
}

function getBotKey(character, charIdx = -1) {
  if (character && typeof character === 'object') {
    const rawId = character.chaId || character.id || character.uuid || character.name;
    if (typeof rawId === 'string' && rawId.trim()) {
      return `bot:${rawId.trim().slice(0, 80)}`;
    }
  }
  if (typeof charIdx === 'number' && charIdx >= 0) {
    return `char:${charIdx}`;
  }
  return 'global';
}

function getPersonaKey(persona) {
  if (!persona) return '';
  if (typeof persona === 'string') {
    const clean = persona.trim().toLowerCase();
    return clean ? `persona:${clean.slice(0, 80)}` : '';
  }
  if (typeof persona === 'object') {
    const rawId = persona.id || persona.name || persona.note || '';
    const clean = String(rawId).trim().toLowerCase();
    return clean ? `persona:${clean.slice(0, 80)}` : '';
  }
  return '';
}

function matchesActivePersona(trackPersonas, activePersona) {
  const list = Array.isArray(trackPersonas)
    ? trackPersonas.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (list.length === 0) return true;
  if (!activePersona || typeof activePersona !== 'object') return false;

  const candidates = [activePersona.name, activePersona.note, activePersona.id]
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  if (candidates.length === 0) return false;

  for (const tag of list) {
    for (const cand of candidates) {
      if (cand === tag || cand.includes(tag) || (cand.length >= 2 && tag.includes(cand))) {
        return true;
      }
    }
  }
  return false;
}

function formatCatalogForPrompt(tracks, maxTracks = 500) {
  const list = Array.isArray(tracks) ? tracks.slice(0, maxTracks) : [];
  if (list.length === 0) return '(등록된 곡 없음)';
  return list
    .map((t) => {
      const titleArtist = t.artist ? `${t.title} - ${t.artist}` : t.title;
      const chars = t.characters && t.characters.length ? `chars:[${t.characters.join(',')}]` : 'chars:[]';
      const moods = t.moods && t.moods.length ? `moods:[${t.moods.join(',')}]` : 'moods:[]';
      const personaStr =
        t.personas && t.personas.length
          ? ` | persona:[${t.personas.join(',')}]${t.personaMatched ? '(현재 페르소나 전용)' : ''}`
          : '';
      const openingStr =
        t.firstMessages && t.firstMessages.length ? ` | opening:[#${t.firstMessages.join(',#')}]` : '';
      const note = t.note ? ` | note:${t.note.slice(0, 90)}` : '';
      return `- ${t.id} | ${titleArtist} | ${chars} | ${moods}${personaStr}${openingStr}${note} | p=${t.priority || 1}`;
    })
    .join('\n');
}

function createCatalogResolver({ hostAdapter, storage, diagnostics = null }) {
  let tier1Cache = null; // { charIdx, data }
  let lastResolvedCatalog = null;

  function invalidateTier1Cache() {
    tier1Cache = null;
  }

  function getCachedCatalog() {
    return lastResolvedCatalog;
  }

  async function extractTier1FromHost({ charIdx = null, forceRefresh = false } = {}) {
    let resolvedCharIdx = typeof charIdx === 'number' ? charIdx : -1;
    if (typeof charIdx !== 'number') {
      try {
        resolvedCharIdx = await hostAdapter.getCurrentCharacterIndex();
      } catch (_err) {
        resolvedCharIdx = -1;
      }
    }

    if (resolvedCharIdx < 0) {
      return {
        botKey: 'global',
        botTitle: '현재 채팅',
        defaultPolicy: null,
        tracks: []
      };
    }

    if (!forceRefresh && tier1Cache && tier1Cache.charIdx === resolvedCharIdx) {
      return tier1Cache.data;
    }

    const tier1Tracks = [];
    let botTitle = '';
    let defaultPolicy = null;

    const [character, loreEntries] = await Promise.all([
      hostAdapter.getCharacter().catch(() => null),
      hostAdapter.getCurrentLorebookEntries().catch(() => [])
    ]);

    const pushBlocks = (text, opts = {}) => {
      const blocks = parseCatalogMarkerBlocks(text, opts);
      for (const blk of blocks) {
        if (!botTitle && blk.botTitle) botTitle = blk.botTitle;
        if (!defaultPolicy && blk.defaultPolicy) defaultPolicy = blk.defaultPolicy;
        tier1Tracks.push(...blk.tracks);
      }
    };

    // 1) 캐릭터/모듈 로어북 엔트리 (비활성/트리거 불가 엔트리 및 페르소나 전용 로어북 포함)
    if (Array.isArray(loreEntries)) {
      for (const entry of loreEntries) {
        if (!entry || typeof entry !== 'object') continue;
        const comment = String(entry.comment || '');
        const content = String(entry.content || '');
        const isDedicatedEntry =
          comment === LOREBOOK_META.ENTRY_NAME ||
          comment === LOREBOOK_META.PERSONA_ENTRY_NAME ||
          comment.includes('[RisuMusic]') ||
          comment.includes('[RisuPotify]');
        if (isDedicatedEntry || hasCatalogMarkup(content)) {
          pushBlocks(content, { allowHeaderless: isDedicatedEntry });
        }
      }
    }

    // 2) 캐릭터 객체 내부 globalLore / creatorNotes / extensions
    if (character && typeof character === 'object') {
      if (!botTitle && typeof character.name === 'string') {
        botTitle = character.name.trim();
      }
      if (Array.isArray(character.globalLore)) {
        for (const entry of character.globalLore) {
          const comment = String((entry && entry.comment) || '');
          const content = String((entry && entry.content) || '');
          const isDedicatedEntry =
            comment === LOREBOOK_META.ENTRY_NAME ||
            comment === LOREBOOK_META.PERSONA_ENTRY_NAME ||
            comment.includes('[RisuMusic]') ||
            comment.includes('[RisuPotify]');
          if (isDedicatedEntry || hasCatalogMarkup(content)) {
            pushBlocks(content, { allowHeaderless: isDedicatedEntry });
          }
        }
      }
      for (const field of ['creatorNotes', 'creator_notes', 'desc', 'systemPrompt']) {
        if (typeof character[field] === 'string') {
          pushBlocks(character[field]);
        }
      }
      if (character.extensions && typeof character.extensions === 'object') {
        try {
          const extStr = JSON.stringify(character.extensions);
          if (extStr.includes('RISUPOTIFY-CATALOG-V1') || extStr.includes('RISUMUSIC-CATALOG-V1')) {
            pushBlocks(extStr);
          }
        } catch (_err) {
          // ignore
        }
      }
    }

    const data = {
      botKey: getBotKey(character, resolvedCharIdx),
      botTitle: botTitle || '현재 채팅',
      defaultPolicy,
      tracks: tier1Tracks
    };
    tier1Cache = { charIdx: resolvedCharIdx, data };
    return data;
  }

  function enrichTrackWithTagCache(track, tagCache) {
    if (!track || !track.uri || !tagCache || typeof tagCache !== 'object') return track;
    const cached = tagCache[track.uri];
    if (!cached || typeof cached !== 'object') return track;
    const hasExistingMoods = Array.isArray(track.moods) && track.moods.length > 0;
    const moods = hasExistingMoods
      ? track.moods
      : Array.isArray(cached.moods)
        ? cached.moods.slice()
        : [];
    const note =
      track.note && !/^플레이리스트\s+"|^오토 DJ 라이브러리/i.test(track.note)
        ? track.note
        : typeof cached.note === 'string' && cached.note.trim()
          ? cached.note.trim()
          : track.note || '';
    const priority =
      Number(track.priority) > 1
        ? Number(track.priority)
        : Number.isFinite(Number(cached.priority)) && Number(cached.priority) >= 1
          ? Math.min(3, Math.round(Number(cached.priority)))
          : track.priority || 1;
    return {
      ...track,
      moods,
      note,
      priority,
      aiTagged: Boolean(moods.length > 0 || (cached.note && cached.note.trim()))
    };
  }

  function extractPersonaSources(activePersona, overrides) {
    if (!activePersona || typeof activePersona !== 'object') return [];
    const personaLabel = activePersona.name || activePersona.note || activePersona.id || '';
    const collected = [];

    const pushPersonaTracks = (list) => {
      for (const tr of Array.isArray(list) ? list : []) {
        const norm = normalizeCatalogTrack(tr, 3);
        if (!norm || norm.disabled) continue;
        const nextPersonas =
          norm.personas && norm.personas.length > 0
            ? norm.personas
            : personaLabel
              ? [personaLabel]
              : [];
        collected.push({
          ...norm,
          personas: nextPersonas,
          personaMatched: true
        });
      }
    };

    // 1) 페르소나 내장 모듈 로어북
    const embLore =
      activePersona.embeddedModule && Array.isArray(activePersona.embeddedModule.lorebook)
        ? activePersona.embeddedModule.lorebook
        : [];
    for (const entry of embLore) {
      if (!entry || typeof entry !== 'object') continue;
      const comment = String(entry.comment || '');
      const content = String(entry.content || '');
      const isDedicated =
        comment === LOREBOOK_META.ENTRY_NAME ||
        comment === LOREBOOK_META.PERSONA_ENTRY_NAME ||
        comment.includes('[RisuMusic]') ||
        comment.includes('[RisuPotify]');
      if (isDedicated || hasCatalogMarkup(content)) {
        const blks = parseCatalogMarkerBlocks(content, { allowHeaderless: isDedicated });
        for (const b of blks) pushPersonaTracks(b.tracks);
      }
    }

    // 2) 페르소나 메모(note) 내 간편 문법 / 카탈로그 블록 (프롬프트 토큰 0 소모)
    if (typeof activePersona.note === 'string' && hasCatalogMarkup(activePersona.note)) {
      const noteBlks = parseCatalogMarkerBlocks(activePersona.note, { allowHeaderless: false });
      for (const b of noteBlks) pushPersonaTracks(b.tracks);
    }

    // 3) 플러그인 내 페르소나별 저장 목록 (모든 봇 공용)
    const personasMap = (overrides && overrides.personas) || {};
    const candidateKeys = Array.from(
      new Set(
        [
          getPersonaKey(activePersona),
          activePersona.name ? getPersonaKey(activePersona.name) : ''
        ].filter(Boolean)
      )
    );
    for (const pKey of candidateKeys) {
      const pEntry = personasMap[pKey];
      if (pEntry && Array.isArray(pEntry.tracks)) {
        pushPersonaTracks(pEntry.tracks);
      }
    }

    return collected;
  }

  async function resolveCurrentCatalog({
    charIdx = null,
    chat = null,
    forceRefresh = false,
    includeAllPersonas = false
  } = {}) {
    const t1 = await extractTier1FromHost({ charIdx, forceRefresh });
    const [config, overrides, activePersona] = await Promise.all([
      storage.getConfig(),
      storage.getOverrides(),
      typeof hostAdapter.getActivePersona === 'function'
        ? hostAdapter.getActivePersona(chat, { forceRefresh }).catch(() => null)
        : Promise.resolve(null)
    ]);
    const tagCache = overrides.trackTagCache || {};
    const botCfg = (overrides.bots && overrides.bots[t1.botKey]) || {};
    const globalCfg = (overrides.bots && overrides.bots.global) || {};

    // Tier 2: 봇에 연결된 본인 Spotify 플레이리스트 (없으면 전체 기본 플리 폴백)
    const linkedPlaylistId = botCfg.linkedPlaylistId || globalCfg.linkedPlaylistId || '';
    const linkedPlaylistName = botCfg.linkedPlaylistName || globalCfg.linkedPlaylistName || '';
    const cachedPl =
      linkedPlaylistId && overrides.playlistCache && overrides.playlistCache[linkedPlaylistId]
        ? overrides.playlistCache[linkedPlaylistId]
        : null;
    const tier2Tracks =
      cachedPl && Array.isArray(cachedPl.tracks)
        ? cachedPl.tracks.map((tr) => enrichTrackWithTagCache(tr, tagCache))
        : [];

    // Tier 3: 봇별 커스텀 오버라이드
    const tier3Tracks = Array.isArray(botCfg.tracks) ? botCfg.tracks : [];

    const mergedAll = mergeCatalogTiers({
      tier1: t1.tracks,
      tier2: tier2Tracks,
      tier3: tier3Tracks
    });

    const personaOwnTracks = extractPersonaSources(activePersona, overrides);

    let merged;
    if (includeAllPersonas) {
      merged = mergedAll;
    } else {
      const filteredBotTracks = [];
      for (const tr of mergedAll) {
        const hasPersonaTags = Array.isArray(tr.personas) && tr.personas.length > 0;
        if (!hasPersonaTags) {
          filteredBotTracks.push({ ...tr, personaMatched: false });
        } else if (matchesActivePersona(tr.personas, activePersona)) {
          filteredBotTracks.push({ ...tr, personaMatched: true });
        }
      }
      merged =
        personaOwnTracks.length > 0
          ? mergeCatalogTiers({ tier1: filteredBotTracks, tier2: [], tier3: personaOwnTracks }).map(
              (tr) => ({
                ...tr,
                personaMatched: Boolean(
                  tr.personaMatched ||
                    (Array.isArray(tr.personas) &&
                      tr.personas.length > 0 &&
                      matchesActivePersona(tr.personas, activePersona))
                )
              })
            )
          : filteredBotTracks;
    }

    // 글로벌 오토 DJ 폴백: 봇 카드·봇 연결 플리·페르소나 BGM에 곡이 하나도 없을 때 사용자 기본 라이브러리 자동 사용
    let usedGlobalAutoDj = false;
    let globalAutoDjName = '';
    let playbackContextUri = linkedPlaylistId ? `spotify:playlist:${linkedPlaylistId}` : '';

    const gDj = overrides.globalAutoDj;
    if (
      merged.length === 0 &&
      config.globalAutoDjEnabled !== false &&
      gDj &&
      Array.isArray(gDj.tracks) &&
      gDj.tracks.length > 0
    ) {
      usedGlobalAutoDj = true;
      globalAutoDjName = gDj.sourceName || '내 기본 오토 DJ';
      playbackContextUri = gDj.contextUri || '';
      merged = gDj.tracks
        .map((tr) => enrichTrackWithTagCache(tr, tagCache))
        .filter((tr) => tr && !tr.disabled);
    }

    const tierCounts = {
      tier1: t1.tracks.length,
      tier2: tier2Tracks.length,
      tier3: tier3Tracks.length,
      persona: personaOwnTracks.length,
      autoDj: usedGlobalAutoDj ? merged.length : 0,
      total: merged.length
    };

    const result = {
      botKey: t1.botKey,
      botTitle: t1.botTitle,
      defaultPolicy: t1.defaultPolicy,
      activePersona,
      linkedPlaylistId,
      linkedPlaylistName,
      usedGlobalAutoDj,
      globalAutoDjName,
      playbackContextUri,
      tierCounts,
      baseTracks: [...t1.tracks, ...tier2Tracks],
      allTracks: mergedAll,
      tracks: merged
    };
    lastResolvedCatalog = result;
    return result;
  }

  /**
   * 현재 봇에 카탈로그 편집본(Tier 3)을 저장하면서,
   * 사용자가 삭제한 Tier 1(로어북)/Tier 2(플리) 곡은 disabled:true 툼스톤으로 기록해 완전히 제외합니다.
   */
  async function saveBotCatalogOverride({ botKey, tracks, baseTracks = null }) {
    const resolvedBase = Array.isArray(baseTracks)
      ? baseTracks
      : (await resolveCurrentCatalog()).baseTracks || [];
    const overrides = await storage.getOverrides();
    const key = botKey || 'global';
    const nextTracks = Array.isArray(tracks) ? tracks.map((t) => ({ ...t, disabled: false })) : [];
    const keptUris = new Set(nextTracks.map((t) => t.uri).filter(Boolean));
    const keptIds = new Set(nextTracks.map((t) => t.id).filter(Boolean));

    const tombstones = [];
    const seenTomb = new Set();
    for (const bt of resolvedBase) {
      if (!bt || !bt.uri) continue;
      if (!keptUris.has(bt.uri) && !keptIds.has(bt.id) && !seenTomb.has(bt.uri)) {
        seenTomb.add(bt.uri);
        tombstones.push({ id: bt.id || '', uri: bt.uri, disabled: true });
      }
    }

    await storage.setOverrides({
      ...overrides,
      bots: {
        ...(overrides.bots || {}),
        [key]: {
          ...((overrides.bots && overrides.bots[key]) || {}),
          tracks: [...nextTracks, ...tombstones]
        }
      }
    });

    return {
      botKey: key,
      activeCount: nextTracks.length,
      disabledCount: tombstones.length
    };
  }

  /**
   * 현재 봇의 실제 로어북(RisuPotify.Music.List)에 곡 목록을 직접 저장/갱신/삭제
   */
  async function saveToBotLorebook({ botKey, botTitle = '', defaultPolicy = null, tracks = [] }) {
    const safeTracks = Array.isArray(tracks) ? tracks.filter((t) => t && !t.disabled) : [];
    const block =
      safeTracks.length > 0
        ? serializeCatalogBlock({
            schema: CATALOG_SCHEMA_ID,
            botTitle,
            defaultPolicy: defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
            tracks: safeTracks
          })
        : '';

    const writeRes = await hostAdapter.saveCharacterLorebookEntry({
      comment: LOREBOOK_META.ENTRY_NAME,
      key: LOREBOOK_META.ACTIVATION_KEY,
      content: block,
      alwaysActive: false,
      removeIfEmpty: safeTracks.length === 0
    });

    if (writeRes && writeRes.ok) {
      invalidateTier1Cache();
      // 로어북이 새 원본이 되었으므로 이 봇의 기존 임시 저장 오버라이드/삭제 표시를 깔끔히 정리
      const key = botKey || (await extractTier1FromHost()).botKey || 'global';
      const overrides = await storage.getOverrides();
      if (overrides.bots && overrides.bots[key] && Array.isArray(overrides.bots[key].tracks)) {
        const nextBot = { ...overrides.bots[key] };
        delete nextBot.tracks;
        await storage.setOverrides({
          ...overrides,
          bots: { ...(overrides.bots || {}), [key]: nextBot }
        });
      }
    }

    return writeRes;
  }

  /**
   * 현재 봇의 별도 페르소나 로어북(RisuPotify.Persona.List)에 페르소나 전용 BGM 저장/갱신/삭제
   */
  async function saveToPersonaLorebook({
    personaName = '',
    botTitle = '',
    defaultPolicy = null,
    tracks = []
  }) {
    const safeTracks = Array.isArray(tracks) ? tracks.filter((t) => t && !t.disabled) : [];
    const block =
      safeTracks.length > 0
        ? serializeCatalogBlock(
            {
              schema: CATALOG_SCHEMA_ID,
              botTitle,
              personaTarget: personaName,
              defaultPolicy: defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
              tracks: safeTracks
            },
            { personaTarget: personaName }
          )
        : '';

    const writeRes = await hostAdapter.saveCharacterLorebookEntry({
      comment: LOREBOOK_META.PERSONA_ENTRY_NAME,
      key: LOREBOOK_META.PERSONA_ACTIVATION_KEY,
      content: block,
      alwaysActive: false,
      removeIfEmpty: safeTracks.length === 0
    });

    if (writeRes && writeRes.ok) {
      invalidateTier1Cache();
    }
    return writeRes;
  }

  /**
   * 플러그인 저장소(risupotify.overrides.v1)에 특정 페르소나 전용 BGM 목록 저장 (모든 봇에서 공용 적용)
   */
  async function savePersonaCatalogOverride({ persona, tracks = [] }) {
    const pKey = getPersonaKey(persona);
    if (!pKey) {
      throw new Error('저장할 페르소나 이름이 지정되지 않았습니다.');
    }
    const pName =
      typeof persona === 'string'
        ? persona.trim()
        : String((persona && (persona.name || persona.note || persona.id)) || '').trim();
    const safeTracks = (Array.isArray(tracks) ? tracks : [])
      .map((t) => normalizeCatalogTrack(t, 3))
      .filter((t) => t && !t.disabled)
      .map((t) => ({
        ...t,
        personas: t.personas && t.personas.length > 0 ? t.personas : pName ? [pName] : []
      }));

    const overrides = await storage.getOverrides();
    const nextPersonas = { ...(overrides.personas || {}) };
    if (safeTracks.length === 0) {
      delete nextPersonas[pKey];
    } else {
      nextPersonas[pKey] = {
        name: pName,
        updatedAt: Date.now(),
        tracks: safeTracks
      };
    }
    await storage.setOverrides({
      ...overrides,
      personas: nextPersonas
    });
    return {
      personaKey: pKey,
      personaName: pName,
      count: safeTracks.length
    };
  }

  async function getPersonaCatalogOverride(persona) {
    const pKey = getPersonaKey(persona);
    if (!pKey) return { personaKey: '', name: '', tracks: [] };
    const overrides = await storage.getOverrides();
    const entry = overrides.personas && overrides.personas[pKey];
    if (!entry || !Array.isArray(entry.tracks)) {
      return { personaKey: pKey, name: '', tracks: [] };
    }
    return {
      personaKey: pKey,
      name: entry.name || '',
      tracks: entry.tracks.map((t) => normalizeCatalogTrack(t, 3)).filter((t) => t && !t.disabled)
    };
  }

  /**
   * 현재 봇의 활성 카탈로그에서 특정 곡 1개를 즉시 삭제
   * - 로어북 직접 쓰기가 가능하면 RisuPotify.Music.List에서도 즉시 반영
   * - 그렇지 않으면 기기 내 숨김(disabled:true)으로 안전 삭제
   */
  async function deleteTrackFromCurrentBot(targetTrack) {
    if (!targetTrack || (!targetTrack.uri && !targetTrack.id)) return false;
    const current = await resolveCurrentCatalog();
    const remaining = current.tracks.filter(
      (t) =>
        !(
          (targetTrack.uri && t.uri === targetTrack.uri) ||
          (targetTrack.id && t.id === targetTrack.id)
        )
    );
    if (typeof hostAdapter.saveCharacterLorebookEntry === 'function' && current.tierCounts.tier1 > 0) {
      const loreRes = await saveToBotLorebook({
        botKey: current.botKey,
        botTitle: current.botTitle,
        defaultPolicy: current.defaultPolicy,
        tracks: remaining
      });
      if (loreRes && loreRes.ok) {
        invalidateTier1Cache();
        return true;
      }
    }
    await saveBotCatalogOverride({
      botKey: current.botKey,
      tracks: remaining,
      baseTracks: current.baseTracks
    });
    invalidateTier1Cache();
    return true;
  }

  /**
   * Tier 2: 유저 본인 Spotify 플레이리스트를 불러와 캐시하고 현재 봇(또는 전체 기본값)에 연결
   */
  async function linkUserPlaylist({ botKey, playlist, items, asGlobalDefault = false }) {
    if (!playlist || !playlist.id) {
      throw new Error('유효한 플레이리스트 정보가 아닙니다.');
    }
    const normalizedItems = (Array.isArray(items) ? items : [])
      .map((item, idx) =>
        normalizeCatalogTrack(
          {
            id: sanitizeTrackId(item.title || `pl_${idx + 1}`, `pl_${idx + 1}`),
            title: item.title || item.uri,
            artist: item.artist || '',
            provider: 'spotify',
            uri: item.uri,
            sources: { spotify: item.uri },
            characters: [],
            moods: [],
            note: `플레이리스트 "${playlist.name}" 수록곡`,
            priority: 1,
            repeat: true
          },
          2
        )
      )
      .filter(Boolean);

    const overrides = await storage.getOverrides();
    const targetKey = asGlobalDefault ? 'global' : botKey || 'global';
    const nextOverrides = {
      ...overrides,
      bots: {
        ...(overrides.bots || {}),
        [targetKey]: {
          ...((overrides.bots && overrides.bots[targetKey]) || {}),
          linkedPlaylistId: playlist.id,
          linkedPlaylistName: playlist.name || playlist.id
        }
      },
      playlistCache: {
        ...(overrides.playlistCache || {}),
        [playlist.id]: {
          id: playlist.id,
          name: playlist.name || playlist.id,
          updatedAt: Date.now(),
          tracks: normalizedItems
        }
      }
    };
    await storage.setOverrides(nextOverrides);

    if (diagnostics) {
      diagnostics.record('INFO', {
        code: 'PLAYLIST_LINKED',
        source: 'catalog',
        message: `본인 플레이리스트 "${playlist.name}" (${normalizedItems.length}곡) → ${targetKey} 연결 완료`
      });
    }

    return {
      botKey: targetKey,
      playlistId: playlist.id,
      playlistName: playlist.name,
      count: normalizedItems.length
    };
  }

  async function unlinkUserPlaylist(botKey) {
    const overrides = await storage.getOverrides();
    const key = botKey || 'global';
    const nextBots = { ...(overrides.bots || {}) };
    if (nextBots[key]) {
      const updated = { ...nextBots[key] };
      delete updated.linkedPlaylistId;
      delete updated.linkedPlaylistName;
      nextBots[key] = updated;
    }
    await storage.setOverrides({ ...overrides, bots: nextBots });
  }

  /**
   * 글로벌 오토 DJ 라이브러리 저장 (본인 플레이리스트 또는 좋아요 표시한 곡)
   * 기존 trackTagCache에 이미 AI 태깅된 곡은 태그를 그대로 유지합니다.
   */
  async function saveGlobalAutoDj({ sourceType = 'playlist', sourceId = '', sourceName = '', contextUri = '', items = [] }) {
    const overrides = await storage.getOverrides();
    const tagCache = overrides.trackTagCache || {};
    const usedIds = new Set();
    const normalizedItems = [];

    for (let idx = 0; idx < (Array.isArray(items) ? items.length : 0); idx += 1) {
      const item = items[idx];
      if (!item || !item.uri) continue;
      let baseId = sanitizeTrackId(item.title || `dj_${idx + 1}`, `dj_${idx + 1}`);
      let uniqueId = baseId;
      let seq = 2;
      while (usedIds.has(uniqueId)) {
        uniqueId = `${baseId}_${seq}`;
        seq += 1;
      }
      usedIds.add(uniqueId);

      const tr = normalizeCatalogTrack(
        {
          id: uniqueId,
          title: item.title || item.uri,
          artist: item.artist || '',
          provider: 'spotify',
          uri: item.uri,
          sources: { spotify: item.uri },
          characters: [],
          moods: [],
          note: `오토 DJ 라이브러리 "${sourceName || '내 곡'}" 수록곡`,
          priority: 1,
          repeat: true
        },
        2
      );
      if (tr) {
        normalizedItems.push(enrichTrackWithTagCache(tr, tagCache));
      }
    }

    const nextGlobal = {
      sourceType,
      sourceId: String(sourceId || ''),
      sourceName: String(sourceName || '내 라이브러리 오토 DJ'),
      contextUri: String(contextUri || ''),
      tracks: normalizedItems,
      updatedAt: Date.now()
    };

    await storage.setOverrides({
      ...overrides,
      globalAutoDj: nextGlobal
    });

    const taggedCount = normalizedItems.filter((t) => Array.isArray(t.moods) && t.moods.length > 0).length;
    if (diagnostics) {
      diagnostics.record('INFO', {
        code: 'AUTODJ_SAVED',
        source: 'catalog',
        message: `기본 오토 DJ "${nextGlobal.sourceName}" (${normalizedItems.length}곡, 기존 태그 ${taggedCount}곡 재사용) 저장`
      });
    }

    return {
      sourceName: nextGlobal.sourceName,
      total: normalizedItems.length,
      taggedCount,
      untaggedCount: Math.max(0, normalizedItems.length - taggedCount)
    };
  }

  async function clearGlobalAutoDj() {
    const overrides = await storage.getOverrides();
    await storage.setOverrides({
      ...overrides,
      globalAutoDj: null
    });
  }

  async function applyTrackTagCache(taggedTracks) {
    const overrides = await storage.getOverrides();
    const nextCache = { ...(overrides.trackTagCache || {}) };
    let cachedNow = 0;

    for (const tr of Array.isArray(taggedTracks) ? taggedTracks : []) {
      if (!tr || !tr.uri) continue;
      const moods = Array.isArray(tr.moods)
        ? tr.moods.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
        : [];
      const note = typeof tr.note === 'string' ? tr.note.trim().slice(0, 140) : '';
      if (!moods.length && !note) continue;
      nextCache[tr.uri] = {
        moods,
        note,
        priority: Number.isFinite(Number(tr.priority)) ? Math.min(3, Math.max(1, Math.round(Number(tr.priority)))) : 1,
        taggedAt: Date.now()
      };
      cachedNow += 1;
    }

    let nextGlobal = overrides.globalAutoDj;
    if (nextGlobal && Array.isArray(nextGlobal.tracks)) {
      nextGlobal = {
        ...nextGlobal,
        tracks: nextGlobal.tracks.map((tr) => enrichTrackWithTagCache(tr, nextCache)),
        updatedAt: Date.now()
      };
    }

    await storage.setOverrides({
      ...overrides,
      globalAutoDj: nextGlobal,
      trackTagCache: nextCache
    });

    return {
      cachedNow,
      cacheSize: Object.keys(nextCache).length
    };
  }

  async function getGlobalAutoDjStatus() {
    const overrides = await storage.getOverrides();
    const tagCache = overrides.trackTagCache || {};
    const gDj = overrides.globalAutoDj;
    if (!gDj || !Array.isArray(gDj.tracks) || gDj.tracks.length === 0) {
      return {
        configured: false,
        sourceType: '',
        sourceName: '',
        contextUri: '',
        total: 0,
        taggedCount: 0,
        untaggedCount: 0,
        tracks: []
      };
    }
    const enriched = gDj.tracks.map((tr) => enrichTrackWithTagCache(tr, tagCache));
    const taggedCount = enriched.filter((t) => Array.isArray(t.moods) && t.moods.length > 0).length;
    return {
      configured: true,
      sourceType: gDj.sourceType || 'playlist',
      sourceName: gDj.sourceName || '내 기본 오토 DJ',
      contextUri: gDj.contextUri || '',
      total: enriched.length,
      taggedCount,
      untaggedCount: Math.max(0, enriched.length - taggedCount),
      tracks: enriched
    };
  }

  return {
    resolveCurrentCatalog,
    getCachedCatalog,
    invalidateTier1Cache,
    saveBotCatalogOverride,
    saveToBotLorebook,
    saveToPersonaLorebook,
    savePersonaCatalogOverride,
    getPersonaCatalogOverride,
    deleteTrackFromCurrentBot,
    linkUserPlaylist,
    unlinkUserPlaylist,
    saveGlobalAutoDj,
    clearGlobalAutoDj,
    applyTrackTagCache,
    getGlobalAutoDjStatus
  };
}

module.exports = {
  CATALOG_SCHEMA_ID,
  SAMPLE_CATALOG,
  sanitizeTrackId,
  normalizeCatalogTrack,
  hasCatalogMarkup,
  parseSimpleCatalogBlocks,
  parseLegacyCatalogBlocks,
  parseCatalogMarkerBlocks,
  serializeCatalogBlock,
  mergeCatalogTiers,
  getBotKey,
  getPersonaKey,
  matchesActivePersona,
  formatCatalogForPrompt,
  createCatalogResolver
};
