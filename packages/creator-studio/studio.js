(function RisuMusicOfflineCreatorStudio() {
  'use strict';

  const SCHEMA_ID = 'risupotify-catalog-v1';
  const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:8888/callback';
  const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
  const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
  const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
  const SPOTIFY_SCOPES = 'playlist-read-private playlist-read-collaborative';
  const SIMPLE_CATALOG_HEADER_RE = /^\[\s*(?:리스포티파이|risupotify)(?:\s*\|([^\]]*))?\s*\]$/i;
  const SIMPLE_HEADER_KV_RE =
    /^(우선|priority|policy|쿨다운|cooldown|페르소나|persona|personas)\s*=\s*([\s\S]*)$/i;
  const SIMPLE_TRACK_KV_RE =
    /^(id|제목|title|가수|아티스트|artist|링크|uri|url|spotify|스포티파이|유튜브|youtube|yt|오디오|audio|인물|캐릭터|chars|characters|페르소나|persona|personas|유저|첫메시지|오프닝|인사|greeting|first|fm|분위기|태그|moods|mood|설명|메모|note|우선|우선순위|priority|p|반복|repeat)\s*=\s*([\s\S]*)$/i;

  // LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
  const LEGACY_ACCEPTED_SCHEMAS = new Set(['risupotify-catalog-v1', 'risumusic-catalog-v1']);
  const LEGACY_CATALOG_MARKER_RE = /<!--\s*(?:RISUPOTIFY|RISUMUSIC)-CATALOG-V1\b([\s\S]*?)-->/gi;

  const SAMPLE_CATALOG = {
    schema: SCHEMA_ID,
    botTitle: '샘플 시나리오 봇',
    defaultPolicy: { priorityMode: 'balanced', cooldownTurns: 0 },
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
  };

  // --- Runtime State (Tokens stay in memory ONLY, never exported) ---
  let state = {
    schema: SCHEMA_ID,
    botTitle: '',
    personaTarget: '',
    defaultPolicy: { priorityMode: 'balanced', cooldownTurns: 0 },
    tracks: []
  };

  const ui = {
    selectedUidSet: new Set(),
    searchQuery: '',
    filterMode: 'all',
    sortMode: 'default',
    uidCounter: 1
  };

  const spotifyMem = {
    clientId: '',
    redirectUri: DEFAULT_REDIRECT_URI,
    codeVerifier: '',
    oauthState: '',
    authUrl: '',
    accessToken: '',
    playlists: [],
    searchResults: [],
    recItems: []
  };

  function nextUid() {
    const id = 'row_' + ui.uidCounter;
    ui.uidCounter += 1;
    return id;
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function splitTags(csv) {
    return String(csv || '')
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function extractSpotifyTrackUri(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const directUri = trimmed.match(/spotify:track:([A-Za-z0-9]{10,40})/i);
    if (directUri) return 'spotify:track:' + directUri[1];
    const webUrl = trimmed.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{10,40})/i);
    if (webUrl) return 'spotify:track:' + webUrl[1];
    if (/^[A-Za-z0-9]{22}$/.test(trimmed)) return 'spotify:track:' + trimmed;
    return null;
  }

  function sanitizeTrackId(rawId, fallbackSeed) {
    const cleaned = String(rawId || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (cleaned) return cleaned.slice(0, 48);
    return (
      String(fallbackSeed || 'track')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .slice(0, 48) || 'track'
    );
  }

  function normalizeFirstMessages(raw) {
    const nums = new Set();
    const pushToken = (tok) => {
      if (typeof tok === 'number') {
        if (Number.isFinite(tok) && tok >= 1) nums.add(Math.min(99, Math.round(tok)));
        return;
      }
      const str = String(tok || '').trim().toLowerCase();
      if (!str) return;
      if (str === '기본' || str === 'default' || str === 'first' || str === 'main') {
        nums.add(1);
        return;
      }
      const altMatch = str.match(/^(?:대체|alt|alternate)\s*#?(\d+)$/);
      if (altMatch) {
        const n = Number(altMatch[1]);
        if (Number.isFinite(n) && n >= 1) nums.add(Math.min(99, n + 1));
        return;
      }
      const numMatch = str.match(/^#?(\d+)$/);
      if (numMatch) {
        const n = Number(numMatch[1]);
        if (Number.isFinite(n) && n >= 1) nums.add(Math.min(99, n));
      }
    };
    if (Array.isArray(raw)) {
      for (const item of raw) pushToken(item);
    } else if (typeof raw === 'number') {
      pushToken(raw);
    } else if (typeof raw === 'string' && raw.trim()) {
      for (const part of raw.split(/[,，\s]+/)) pushToken(part);
    }
    return Array.from(nums).sort((a, b) => a - b);
  }

  function normalizeTrack(raw, fallbackIdx) {
    if (!raw || typeof raw !== 'object') return null;
    const rawUri = raw.uri || (raw.sources && raw.sources.spotify) || '';
    const uri = extractSpotifyTrackUri(rawUri);
    if (!uri) return null;
    const id = sanitizeTrackId(raw.id || raw.title || 'track_' + (fallbackIdx + 1), uri.slice(-8));
    const prioNum = Number(raw.priority);
    const priority = Number.isFinite(prioNum) && prioNum >= 1 ? Math.min(3, Math.round(prioNum)) : 1;
    const sources = raw.sources && typeof raw.sources === 'object' ? Object.assign({}, raw.sources) : {};
    sources.spotify = uri;

    return {
      _uid: raw._uid || nextUid(),
      id,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id,
      artist: typeof raw.artist === 'string' ? raw.artist.trim() : '',
      provider: 'spotify',
      uri,
      sources,
      characters: Array.isArray(raw.characters)
        ? raw.characters.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
        : [],
      personas: Array.isArray(raw.personas)
        ? raw.personas.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim())
        : [],
      firstMessages: normalizeFirstMessages(raw.firstMessages),
      moods: Array.isArray(raw.moods)
        ? raw.moods.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
        : [],
      note: typeof raw.note === 'string' ? raw.note.trim() : '',
      priority,
      repeat: typeof raw.repeat === 'boolean' ? raw.repeat : true
    };
  }

  // --- Pure-JS SHA-256 (FIPS 180-4) for PKCE S256 even under file:// ---
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256PureJs(bytes) {
    const len = bytes.length;
    const bitLenHi = Math.floor((len * 8) / 0x100000000);
    const bitLenLo = (len * 8) >>> 0;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, bitLenHi, false);
    dv.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i += 1) w[i] = dv.getUint32(offset + i * 4, false);
      for (let i = 16; i < 64; i += 1) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0; let b = h1; let c = h2; let d = h3;
      let e = h4; let f = h5; let g = h6; let h = h7;
      for (let i = 0; i < 64; i += 1) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, h0, false); ov.setUint32(4, h1, false);
    ov.setUint32(8, h2, false); ov.setUint32(12, h3, false);
    ov.setUint32(16, h4, false); ov.setUint32(20, h5, false);
    ov.setUint32(24, h6, false); ov.setUint32(28, h7, false);
    return out;
  }

  function bytesToBase64Url(bytes) {
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let out = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += alpha[(n >>> 18) & 63] + alpha[(n >>> 12) & 63] + alpha[(n >>> 6) & 63] + alpha[n & 63];
    }
    if (i < bytes.length) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      out += alpha[(b0 >>> 2) & 63] + alpha[((b0 << 4) | (b1 >>> 4)) & 63];
      if (i + 1 < bytes.length) out += alpha[(b1 << 2) & 63];
    }
    return out;
  }

  function randomBase64Url(len) {
    const bytes = new Uint8Array(len || 48);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    return bytesToBase64Url(bytes);
  }

  async function computePkceChallenge(verifier) {
    const encoded = new TextEncoder().encode(verifier);
    if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
      try {
        const digest = await window.crypto.subtle.digest('SHA-256', encoded);
        return bytesToBase64Url(new Uint8Array(digest));
      } catch (_err) {
        // Fallback to pure JS under file://
      }
    }
    return bytesToBase64Url(sha256PureJs(encoded));
  }

  function validateRedirectUri(uri) {
    try {
      const u = new URL(String(uri || '').trim());
      const host = u.hostname.toLowerCase();
      if (host === 'local' + 'host') {
        return { ok: false, error: 'Spotify 정책상 127.0.0.1 loopback 또는 https 주소만 허용됩니다.' };
      }
      if (u.protocol === 'https:') return { ok: true, normalized: u.toString() };
      if (u.protocol === 'http:' && (host === '127.0.0.1' || host === '[::1]')) {
        return { ok: true, normalized: u.toString() };
      }
      return { ok: false, error: 'Redirect URI는 http://127.0.0.1:<포트>/callback 또는 https:// 형식이어야 합니다.' };
    } catch (_err) {
      return { ok: false, error: '올바른 URL 형식이 아닙니다.' };
    }
  }

  function parseCallbackInput(raw) {
    const text = String(raw || '').trim();
    if (!text) return { ok: false, error: '콜백 주소 또는 인증 코드를 붙여넣어 주세요.' };
    if (/^https?:\/\//i.test(text) || text.includes('code=')) {
      try {
        const u = new URL(text.startsWith('http') ? text : 'http://127.0.0.1/?' + text.replace(/^\?/, ''));
        const err = u.searchParams.get('error');
        if (err) return { ok: false, error: 'Spotify 인증이 취소되었거나 거부되었습니다: ' + err };
        const code = u.searchParams.get('code');
        const st = u.searchParams.get('state') || '';
        if (!code) return { ok: false, error: 'URL에 code 파라미터가 없습니다. 주소창 전체를 복사해 주세요.' };
        return { ok: true, code, state: st };
      } catch (_err) {
        return { ok: false, error: '콜백 URL을 해석할 수 없습니다.' };
      }
    }
    return { ok: true, code: text, state: '' };
  }

  // --- Catalog Validation & Serialization (100% lossless with plugin catalog-resolver.js) ---
  function validateCatalog(cat) {
    const tracks = Array.isArray(cat && cat.tracks) ? cat.tracks : [];
    const errors = [];
    const warnings = [];
    const uriCounts = new Map();
    const idCounts = new Map();

    for (let i = 0; i < tracks.length; i += 1) {
      const t = tracks[i];
      if (!t || !t.uri || !extractSpotifyTrackUri(t.uri)) {
        errors.push((i + 1) + '번 곡: 유효한 Spotify 트랙 URI가 아닙니다.');
      } else {
        uriCounts.set(t.uri, (uriCounts.get(t.uri) || 0) + 1);
      }
      const id = String((t && t.id) || '').trim();
      if (!id || !/^[a-z0-9_-]+$/.test(id)) {
        errors.push((i + 1) + '번 곡: ID("' + id + '")는 영문 소문자·숫자·_·-만 허용됩니다.');
      } else {
        idCounts.set(id, (idCounts.get(id) || 0) + 1);
      }
      if ((!t.moods || t.moods.length === 0) && !t.note) {
        warnings.push((i + 1) + '번 곡(' + (t.title || id) + '): 분위기 태그나 설명이 비어 있습니다.');
      }
    }

    const duplicateUris = [...uriCounts.entries()].filter((p) => p[1] > 1).map((p) => p[0]);
    const duplicateIds = [...idCounts.entries()].filter((p) => p[1] > 1).map((p) => p[0]);
    if (duplicateUris.length) warnings.push('중복된 Spotify URI ' + duplicateUris.length + '건이 있습니다.');
    if (duplicateIds.length) errors.push('중복된 트랙 ID(' + duplicateIds.join(', ') + ')가 있습니다.');

    return { ok: errors.length === 0, errors, warnings, duplicateUris, duplicateIds };
  }

  function buildExportPayload(cat) {
    const safeTracks = (Array.isArray(cat && cat.tracks) ? cat.tracks : [])
      .map((t, idx) => normalizeTrack(t, idx))
      .filter(Boolean)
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

    return {
      schema: SCHEMA_ID,
      botTitle: typeof (cat && cat.botTitle) === 'string' ? cat.botTitle.trim() : '',
      personaTarget: typeof (cat && cat.personaTarget) === 'string' ? cat.personaTarget.trim() : '',
      defaultPolicy: {
        priorityMode:
          cat && cat.defaultPolicy && ['balanced', 'character-first', 'mood-first'].includes(cat.defaultPolicy.priorityMode)
            ? cat.defaultPolicy.priorityMode
            : 'balanced',
        cooldownTurns:
          cat && cat.defaultPolicy && Number.isFinite(Number(cat.defaultPolicy.cooldownTurns))
            ? Math.max(0, Math.min(5, Math.round(Number(cat.defaultPolicy.cooldownTurns))))
            : 0
      },
      tracks: safeTracks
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

  function parseSimpleTrackLine(line, idx, inheritedPersonas) {
    const m = /^[-*•]\s+([\s\S]+)$/.exec(String(line || '').trim());
    if (!m) return null;
    const segments = splitUnescapedPipes(m[1]);

    let uri = '';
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

      const directSpotifyUri = extractSpotifyTrackUri(unescapeSimpleField(trimmed));
      if (directSpotifyUri) {
        if (!uri) uri = directSpotifyUri;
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
          const parsedP = rawVal
            .split(/[,，]/)
            .map((s) => unescapeSimpleField(s))
            .filter(Boolean);
          personas = Array.from(new Set([...personas, ...parsedP]));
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
            if (Number.isFinite(num) && num >= 1) priority = Math.min(3, Math.round(num));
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
      : sanitizeTrackId(title, uri.slice(-8) || 'track_' + (idx + 1));

    return normalizeTrack(
      {
        id: resolvedId,
        title,
        artist,
        provider: 'spotify',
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
      idx
    );
  }

  function parseSimpleCatalogBlocks(text, allowHeaderless) {
    if (typeof text !== 'string' || !text.trim()) return [];
    const lines = text.split(/\r?\n/);
    const blocks = [];
    let current = null;

    const flushCurrent = () => {
      if (current && current.tracks.length > 0) blocks.push(current);
      current = null;
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      const header = parseSimpleCatalogHeader(trimmed);
      if (header) {
        flushCurrent();
        current = {
          schema: SCHEMA_ID,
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
          schema: SCHEMA_ID,
          botTitle: '',
          defaultPolicy: null,
          tracks
        });
      }
    }

    return blocks;
  }

  function exportLorebookBlock(cat) {
    const payload = buildExportPayload(cat || state);
    const headerPersona = String(payload.personaTarget || '').trim();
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
      headerParts.push('페르소나=' + headerPersonaList.map(escapeSimpleField).join(', '));
    }
    if (payload.defaultPolicy.priorityMode === 'character-first') {
      headerParts.push('우선=등장인물');
    } else if (payload.defaultPolicy.priorityMode === 'mood-first') {
      headerParts.push('우선=분위기');
    }
    if (payload.defaultPolicy.cooldownTurns > 0) {
      headerParts.push('쿨다운=' + payload.defaultPolicy.cooldownTurns);
    }

    const lines = ['[' + headerParts.join('|') + ']'];
    for (const t of payload.tracks) {
      const parts = [];
      const titleEsc = escapeSimpleField(t.title);
      const artistEsc = escapeSimpleField(t.artist);
      const hasDashInTitle = String(t.title || '').includes(' - ');

      if (artistEsc && !hasDashInTitle) {
        parts.push(titleEsc + ' - ' + artistEsc);
      } else {
        parts.push(titleEsc);
      }

      parts.push(t.uri);

      if (artistEsc && hasDashInTitle) {
        parts.push('가수=' + artistEsc);
      } else if (!artistEsc && hasDashInTitle) {
        parts.push('가수=');
      }

      if (Array.isArray(t.firstMessages) && t.firstMessages.length > 0) {
        parts.push('첫메시지=' + t.firstMessages.join(', '));
      }
      const extraPersonas = (Array.isArray(t.personas) ? t.personas : []).filter(
        (p) => !headerPersonaLower.has(String(p || '').trim().toLowerCase())
      );
      if (extraPersonas.length > 0) {
        parts.push('페르소나=' + extraPersonas.map(escapeSimpleField).join(', '));
      }
      if (Array.isArray(t.characters) && t.characters.length > 0) {
        parts.push('인물=' + t.characters.map(escapeSimpleField).join(', '));
      }
      if (Array.isArray(t.moods) && t.moods.length > 0) {
        parts.push('분위기=' + t.moods.map(escapeSimpleField).join(', '));
      }
      if (t.note) {
        parts.push('설명=' + escapeSimpleField(t.note));
      }
      if (Number(t.priority) > 1) {
        parts.push('우선=' + Math.min(3, Math.round(Number(t.priority))));
      }
      if (t.repeat === false) {
        parts.push('반복=꺼짐');
      }

      const defaultAutoId = sanitizeTrackId(t.title, t.uri.slice(-8));
      if (t.id && t.id !== defaultAutoId) {
        parts.push('id=' + escapeSimpleField(t.id));
      }

      if (t.sources && typeof t.sources === 'object') {
        if (t.sources.youtube) {
          parts.push('유튜브=' + escapeSimpleField(t.sources.youtube));
        }
        if (t.sources.audio || t.sources.audioUrl) {
          parts.push('오디오=' + escapeSimpleField(t.sources.audio || t.sources.audioUrl));
        }
      }

      lines.push('- ' + parts.join(' | '));
    }

    return lines.join('\n');
  }

  /**
   * LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
   * 이전 HTML 주석 JSON 블록 및 .json 파일 임시 로드 전용 파서
   */
  function parseLegacyCatalogImport(trimmed) {
    if (trimmed.includes('RISUPOTIFY-CATALOG-V1') || trimmed.includes('RISUMUSIC-CATALOG-V1')) {
      LEGACY_CATALOG_MARKER_RE.lastIndex = 0;
      const legacyBlocks = [];
      let m;
      while ((m = LEGACY_CATALOG_MARKER_RE.exec(trimmed)) !== null) {
        try {
          const parsed = JSON.parse(String(m[1] || '').trim());
          if (parsed && LEGACY_ACCEPTED_SCHEMAS.has(parsed.schema) && Array.isArray(parsed.tracks)) {
            const normTracks = [];
            for (let i = 0; i < parsed.tracks.length; i += 1) {
              const norm = normalizeTrack(parsed.tracks[i], normTracks.length);
              if (norm) normTracks.push(norm);
            }
            legacyBlocks.push({
              schema: SCHEMA_ID,
              botTitle: typeof parsed.botTitle === 'string' ? parsed.botTitle.trim() : '',
              defaultPolicy: parsed.defaultPolicy || null,
              tracks: normTracks
            });
          }
        } catch (_err) {}
      }
      if (legacyBlocks.length > 0) {
        const mergedTracks = [];
        for (const b of legacyBlocks) mergedTracks.push(...b.tracks);
        return {
          schema: SCHEMA_ID,
          botTitle: legacyBlocks[0].botTitle || '',
          personaTarget: '',
          defaultPolicy: legacyBlocks[0].defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
          tracks: mergedTracks
        };
      }
    }

    try {
      const parsed = JSON.parse(trimmed);
      const rawTracks = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.tracks)
          ? parsed.tracks
          : null;
      if (!rawTracks) return null;
      const tracks = rawTracks.map((t, idx) => normalizeTrack(t, idx)).filter(Boolean);
      return {
        schema: SCHEMA_ID,
        botTitle: typeof (parsed && parsed.botTitle) === 'string' ? parsed.botTitle.trim() : '',
        personaTarget: typeof (parsed && parsed.personaTarget) === 'string' ? parsed.personaTarget.trim() : '',
        defaultPolicy:
          parsed && parsed.defaultPolicy && typeof parsed.defaultPolicy === 'object'
            ? {
                priorityMode: parsed.defaultPolicy.priorityMode || 'balanced',
                cooldownTurns: Number.isFinite(Number(parsed.defaultPolicy.cooldownTurns))
                  ? Math.max(0, Math.min(5, Math.round(Number(parsed.defaultPolicy.cooldownTurns))))
                  : 0
              }
            : { priorityMode: 'balanced', cooldownTurns: 0 },
        tracks
      };
    } catch (_err) {
      return null;
    }
  }

  function parseImportedText(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
      return { ok: false, error: '불러올 목록 파일 또는 로어북 내용을 입력해 주세요.' };
    }
    const trimmed = rawText.trim();

    // 1) 표준 간편 문법 헤더 블록([리스포티파이|...])
    const simpleBlocks = parseSimpleCatalogBlocks(trimmed, false);
    if (simpleBlocks.length > 0) {
      const mergedTracks = [];
      let botTitle = '';
      let personaTarget = '';
      let defaultPolicy = null;
      for (const b of simpleBlocks) {
        if (!botTitle && b.botTitle) botTitle = b.botTitle;
        if (!personaTarget && b.personaTarget) personaTarget = b.personaTarget;
        if (!defaultPolicy && b.defaultPolicy) defaultPolicy = b.defaultPolicy;
        mergedTracks.push(...b.tracks);
      }
      return {
        ok: true,
        catalog: {
          schema: SCHEMA_ID,
          botTitle,
          personaTarget,
          defaultPolicy: defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
          tracks: mergedTracks
        }
      };
    }

    // 2) 헤더 없는 간편 문법("- 곡명 | 링크")
    const bareBlocks = parseSimpleCatalogBlocks(trimmed, true);
    if (bareBlocks.length > 0) {
      const mergedTracks = [];
      for (const b of bareBlocks) mergedTracks.push(...b.tracks);
      return {
        ok: true,
        catalog: {
          schema: SCHEMA_ID,
          botTitle: '',
          personaTarget: '',
          defaultPolicy: { priorityMode: 'balanced', cooldownTurns: 0 },
          tracks: mergedTracks
        }
      };
    }

    // 3) LEGACY-READ-ONLY: 이전 JSON 주석/파일 임시 로드 전용 (차기 버전 삭제 예정)
    const legacyCatalog = parseLegacyCatalogImport(trimmed);
    if (legacyCatalog) {
      return { ok: true, catalog: legacyCatalog };
    }

    return {
      ok: false,
      error: '해석할 수 없는 목록 형식입니다. [리스포티파이|...] 간편 로어북 문법을 확인해 주세요.'
    };
  }

  async function copyText(text) {
    const str = String(text ?? '');
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = Boolean(document.execCommand('copy'));
      document.body.removeChild(ta);
      if (ok) return true;
    } catch (_err) {}
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch (_err) {}
    return false;
  }

  function downloadFile(filename, content) {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_err) {} }, 1000);
  }

  // --- UI Helpers ---
  function byId(id) {
    return document.getElementById(id);
  }

  function setBanner(type, message) {
    const el = byId('studio-banner');
    if (!el) return;
    if (!message) {
      el.className = 'banner';
      el.textContent = '';
      return;
    }
    el.className = 'banner show ' + type;
    el.textContent = message;
  }

  function getFilteredAndSortedTracks(dupUriSet) {
    const q = ui.searchQuery.trim().toLowerCase();
    let list = state.tracks.map((track, origIdx) => ({ track, origIdx }));

    if (q) {
      list = list.filter(({ track }) => {
        const hay = [
          track.id,
          track.title,
          track.artist,
          track.uri,
          (track.characters || []).join(' '),
          (track.moods || []).join(' '),
          track.note
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    if (ui.filterMode === 'untagged') {
      list = list.filter(({ track }) => (!track.moods || track.moods.length === 0) && !track.note);
    } else if (ui.filterMode === 'duplicates') {
      list = list.filter(({ track }) => dupUriSet.has(track.uri));
    } else if (ui.filterMode === 'climax') {
      list = list.filter(({ track }) => track.priority === 3);
    } else if (ui.filterMode === 'character') {
      list = list.filter(({ track }) => track.characters && track.characters.length > 0);
    }

    if (ui.sortMode === 'title') {
      list.sort((a, b) => a.track.title.localeCompare(b.track.title, 'ko'));
    } else if (ui.sortMode === 'artist') {
      list.sort((a, b) => (a.track.artist || '').localeCompare(b.track.artist || '', 'ko'));
    } else if (ui.sortMode === 'priority') {
      list.sort((a, b) => (b.track.priority || 1) - (a.track.priority || 1));
    }

    return list;
  }

  function dedupUris() {
    const seen = new Set();
    const before = state.tracks.length;
    state.tracks = state.tracks.filter((t) => {
      if (seen.has(t.uri)) {
        ui.selectedUidSet.delete(t._uid);
        return false;
      }
      seen.add(t.uri);
      return true;
    });
    return before - state.tracks.length;
  }

  function fixTrackIds() {
    const used = new Set();
    let fixed = 0;
    for (let i = 0; i < state.tracks.length; i += 1) {
      const t = state.tracks[i];
      const base = sanitizeTrackId(t.id || t.title || 'track_' + (i + 1), 'track_' + (i + 1));
      let cand = base;
      let suffix = 2;
      while (used.has(cand)) {
        cand = base + '_' + suffix;
        suffix += 1;
      }
      if (cand !== t.id) {
        t.id = cand;
        fixed += 1;
      }
      if (!t._uid) t._uid = nextUid();
      used.add(cand);
    }
    return fixed;
  }

  // --- AI OST Recommendation & Spotify 2026 Search Matching ---
  function normalizeBlacklistToken(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/\s*[\(\[][^()\[\]]*(?:remaster|remix|ver\.?|version|live|inst\.?|instrumental|edit|mix|feat\.?|ft\.?|acoustic|radio|ost)[^()\[\]]*[\)\]]/gi, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  function getBlacklistTracks(includePrevRecs) {
    const out = Array.isArray(state.tracks) ? state.tracks.slice() : [];
    if (includePrevRecs && Array.isArray(spotifyMem.recItems)) {
      for (const it of spotifyMem.recItems) {
        if (it && it.suggestion) out.push(it.suggestion);
      }
    }
    return out;
  }

  function formatBlacklistLines(list, maxItems) {
    const cap = Number(maxItems) || 80;
    const seen = new Set();
    const lines = [];
    for (const item of list || []) {
      if (!item) continue;
      const title = typeof item === 'string' ? item.trim() : String(item.title || item.name || '').trim();
      const artist = typeof item === 'string' ? '' : String(item.artist || item.composer || '').trim();
      if (!title) continue;
      const key = normalizeBlacklistToken(title) + '|' + normalizeBlacklistToken(artist);
      if (!key || key === '|' || seen.has(key)) continue;
      seen.add(key);
      lines.push(artist ? '- ' + title + ' — ' + artist : '- ' + title);
      if (lines.length >= cap) break;
    }
    return lines;
  }

  function isBlacklistedSuggestion(sug, excludeList) {
    if (!sug || !Array.isArray(excludeList) || excludeList.length === 0) return false;
    const sTitle = normalizeBlacklistToken(sug.title || sug.name || '');
    const sArtist = normalizeBlacklistToken(sug.artist || sug.composer || '');
    if (!sTitle) return false;
    for (const ex of excludeList) {
      if (!ex) continue;
      const exTitle = normalizeBlacklistToken(typeof ex === 'string' ? ex : ex.title || ex.name || '');
      const exArtist = normalizeBlacklistToken(typeof ex === 'string' ? '' : ex.artist || ex.composer || '');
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

  function buildRecommendationMessages() {
    const botTitle = state.botTitle || String(byId('st-bot-title')?.value || '').trim();
    const botDesc = String(byId('st-rec-desc')?.value || '').trim();
    const genres = String(byId('st-rec-genres')?.value || '').trim();
    const refWorks = String(byId('st-rec-ref')?.value || '').trim();
    const vocalPref = String(byId('st-rec-vocal')?.value || 'any');
    const count = Math.min(12, Math.max(3, Math.round(Number(byId('st-rec-count')?.value) || 6)));
    const blacklistLines = formatBlacklistLines(getBlacklistTracks(true), 80);

    const vocalRule =
      vocalPref === 'instrumental'
        ? 'Prefer instrumental / orchestral / acoustic / soundtrack / lo-fi BGM tracks without heavy lyrics.'
        : vocalPref === 'vocal'
          ? 'Include fitting vocal songs as well as atmospheric OSTs.'
          : 'Mix instrumental BGM and fitting vocal tracks naturally depending on the scene.';

    const system = [
      'You are an expert OST/BGM Music Director for Korean AI roleplay bots.',
      'Recommend REAL, well-known songs or soundtracks that actually exist on Spotify.',
      'IMPORTANT: Do NOT invent Spotify URIs or IDs. Provide accurate song titles, artists/composers, and clean Spotify search queries.',
      vocalRule,
      blacklistLines.length > 0
        ? 'STRICT BLACKLIST RULE: NEVER recommend any track listed under [BLACKLIST] (nor remixes, covers, live versions, or alternate transliterations of them). Pick fresh, distinct artists and melodies.'
        : '',
      'Output ONLY a strict JSON array of exactly ' + count + ' items with this schema:',
      '[{"title":"Exact Track Title","artist":"Primary Artist or Composer","searchQuery":"best concise Spotify search query","characters":["character name if specific, else empty array"],"moods":["2~4 short Korean mood tags"],"note":"short Korean description of when to play this track","priority":1|2|3}]',
      'Include variety across everyday/calm (priority 1), character/emotional (priority 2), and tension/climax (priority 3) scenes.',
      'Output ONLY the JSON array. No prose or markdown outside the JSON.'
    ]
      .filter(Boolean)
      .join('\n');

    const loreExtra = String(byId('st-rec-lore-extra')?.value || '').trim();
    const user = [
      '봇 / 작품 제목: ' + (botTitle || '(미지정)'),
      '선호 장르 / 분위기: ' + (genres || '세계관에 어울리는 OST'),
      refWorks ? '참고 작품 / 아티스트: ' + refWorks : '',
      '요청 곡 수: ' + count + '곡',
      '',
      '[봇 디스크립션 / 세계관 / 등장인물]',
      (botDesc || '일반적인 스토리 롤플레잉 봇').slice(0, 1800),
      loreExtra ? '\n[추가 로어북 / 세계관 · 장소 · 인물 상세]\n' + loreExtra.slice(0, 2600) : '',
      blacklistLines.length > 0 ? '[BLACKLIST — ALREADY IN CATALOG / DO NOT RECOMMEND]' : '',
      blacklistLines.length > 0 ? blacklistLines.join('\n') : ''
    ]
      .filter(Boolean)
      .join('\n');

    return [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ];
  }

  function buildRecommendationPrompt() {
    const msgs = buildRecommendationMessages();
    return msgs[0].content + '\n\n---\n\n' + msgs[1].content;
  }

  function parseRecommendationsJson(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) return [];
    let cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    let parsed = null;
    try {
      parsed = JSON.parse(cleaned);
    } catch (_err) {
      const start = cleaned.indexOf('[');
      if (start !== -1) {
        let depth = 0; let inStr = false; let esc = false; let end = -1;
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
            if (depth === 0) { end = i; break; }
          }
        }
        if (end !== -1) {
          try { parsed = JSON.parse(cleaned.slice(start, end + 1)); } catch (_e2) { parsed = null; }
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

    const out = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const title = String(item.title || item.name || '').trim();
      const artist = String(item.artist || item.composer || '').trim();
      const searchQuery = String(item.searchQuery || item.query || (title + ' ' + artist)).trim();
      if (!title && !searchQuery) continue;
      const prioNum = Number(item.priority);
      const priority = Number.isFinite(prioNum) && prioNum >= 1 ? Math.min(3, Math.round(prioNum)) : 1;
      out.push({
        title: title || searchQuery,
        artist,
        searchQuery: searchQuery || (title + ' ' + artist).trim(),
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
    return out;
  }

  async function searchSpotifyTracks(query, limit) {
    if (!spotifyMem.accessToken) {
      throw new Error('먼저 2번 영역에서 Spotify 계정을 연결해 주세요.');
    }
    const q = String(query || '').trim();
    if (!q) return [];
    const safeLimit = Math.min(10, Math.max(1, Math.round(Number(limit) || 5)));
    const url =
      SPOTIFY_API_BASE +
      '/search?type=track&limit=' +
      safeLimit +
      '&q=' +
      encodeURIComponent(q);

    const res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + spotifyMem.accessToken }
    });
    if (res.status === 429) {
      const retrySec = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : 0) || 5;
      const err = new Error('Spotify API 요청 한도 초과(429). ' + retrySec + '초 후 다시 시도해 주세요.');
      err.status = 429;
      err.retryAfterSec = retrySec;
      throw err;
    }
    if (!res.ok) {
      throw new Error('Spotify 검색 실패 (HTTP ' + res.status + ')');
    }
    const data = await res.json();
    const rawItems = data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
    const results = [];
    for (const track of rawItems) {
      if (!track || !track.uri || !String(track.uri).startsWith('spotify:track:')) continue;
      const artists = Array.isArray(track.artists)
        ? track.artists.map((a) => a && a.name).filter(Boolean).join(', ')
        : '';
      results.push({
        id: track.id || '',
        uri: track.uri,
        title: track.name || track.uri,
        artist: artists,
        album: track.album && track.album.name ? String(track.album.name) : ''
      });
    }
    return results;
  }

  function scoreSearchCandidate(sug, cand) {
    const sTitle = String(sug.title || '').toLowerCase();
    const sArtist = String(sug.artist || '').toLowerCase();
    const cTitle = String(cand.title || '').toLowerCase();
    const cArtist = String(cand.artist || '').toLowerCase();
    let score = 0;
    if (sTitle && cTitle === sTitle) score += 10;
    else if (sTitle && (cTitle.includes(sTitle) || sTitle.includes(cTitle))) score += 5;
    if (sArtist && cArtist === sArtist) score += 8;
    else if (sArtist && (cArtist.includes(sArtist) || sArtist.includes(cArtist))) score += 4;
    return score;
  }

  async function matchRecommendationsJsonWithSpotify(rawJsonText, delayMs) {
    const rawSuggestions = parseRecommendationsJson(rawJsonText);
    if (rawSuggestions.length === 0) {
      throw new Error('추천 JSON 배열을 해석하지 못했습니다. AI 응답에서 [{...}] JSON 전체를 붙여넣어 주세요.');
    }
    const existingCatalog = getBlacklistTracks(false);
    const suggestions = existingCatalog.length > 0
      ? rawSuggestions.filter((sug) => !isBlacklistedSuggestion(sug, existingCatalog))
      : rawSuggestions;
    if (suggestions.length === 0) {
      throw new Error('추천된 모든 곡이 이미 현재 카탈로그에 포함되어 있습니다. 다시 추천을 받아 주세요.');
    }
    const pauseMs = typeof delayMs === 'number' ? delayMs : 120;
    const items = [];
    let matchedCount = 0;
    let rateLimited = false;
    let retryAfterSec = 0;

    for (let i = 0; i < suggestions.length; i += 1) {
      const sug = suggestions[i];
      if (rateLimited) {
        items.push({ suggestion: sug, candidates: [], selectedIndex: 0, matched: false, checked: false, statusNote: '429 대기 필요' });
        continue;
      }
      let candidates = [];
      let statusNote = '';
      try {
        const primary = sug.title && sug.artist
          ? 'track:' + sug.title.replace(/"/g, '') + ' artist:' + sug.artist.replace(/"/g, '')
          : sug.searchQuery;
        candidates = await searchSpotifyTracks(primary, 5);
        if (candidates.length === 0) {
          const fb = sug.searchQuery || (sug.title + ' ' + sug.artist).trim();
          if (fb && fb !== primary) {
            if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
            candidates = await searchSpotifyTracks(fb, 5);
          }
        }
        if (candidates.length > 1) {
          candidates = candidates.slice().sort((a, b) => scoreSearchCandidate(sug, b) - scoreSearchCandidate(sug, a));
        }
      } catch (err) {
        if (err && err.status === 429) {
          rateLimited = true;
          retryAfterSec = err.retryAfterSec || 5;
          statusNote = '429 한도 초과(' + retryAfterSec + '초 대기)';
        } else {
          statusNote = (err && err.message) || '검색 오류';
        }
      }
      const matched = candidates.length > 0;
      if (matched) matchedCount += 1;
      items.push({ suggestion: sug, candidates, selectedIndex: 0, matched, checked: matched, statusNote });
      if (i + 1 < suggestions.length && !rateLimited && pauseMs > 0) {
        await new Promise((r) => setTimeout(r, pauseMs));
      }
    }

    spotifyMem.recItems = items;
    renderAll();
    return { total: suggestions.length, matchedCount, rateLimited, retryAfterSec };
  }

  async function runExternalLlmRecommendations() {
    const provider = String(byId('st-rec-llm-provider')?.value || 'openai');
    const model = String(byId('st-rec-llm-model')?.value || '').trim();
    const apiKey = String(byId('st-rec-llm-key')?.value || '').trim();
    const endpoint = String(byId('st-rec-llm-endpoint')?.value || '').trim();
    if (!apiKey && !endpoint) {
      setBanner('error', '외부 API Key를 입력하거나, 위 [1단계: AI 추천 프롬프트 복사] 방식을 이용해 주세요.');
      return;
    }

    const messages = buildRecommendationMessages();
    setBanner('ok', '외부 AI에서 OST 추천 목록을 생성 중입니다...');
    try {
      let rawText = '';
      if (provider === 'gemini') {
        const mName = model || 'gemini-2.0-flash';
        const url = endpoint || ('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(mName) + ':generateContent');
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['x-goog-api-key'] = apiKey;
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: messages[0].content }] },
            contents: [{ role: 'user', parts: [{ text: messages[1].content }] }],
            generationConfig: { temperature: 0.55, maxOutputTokens: 1800 }
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error('Gemini API 오류 (HTTP ' + res.status + ')');
        const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
        rawText = Array.isArray(parts) ? parts.map((p) => (p && p.text) || '').join('') : '';
      } else {
        const url = endpoint || 'https://api.openai.com/v1/chat/completions';
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: model || 'gpt-4o-mini',
            messages,
            temperature: 0.55,
            max_tokens: 4096
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error('OpenAI 호환 API 오류 (HTTP ' + res.status + ')');
        rawText =
          (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
      }

      const parsed = parseRecommendationsJson(rawText);
      if (parsed.length === 0) {
        throw new Error('AI 응답에서 추천 JSON 배열을 찾지 못했습니다.');
      }
      byId('st-rec-json').value = JSON.stringify(parsed, null, 2);
      setBanner('ok', '외부 AI가 ' + parsed.length + '곡의 추천 목록을 생성했습니다! 이제 [2단계: Spotify에서 전곡 URI 자동 매칭]을 눌러 주세요.');
    } catch (err) {
      setBanner('error', '외부 AI 호출 실패: ' + (err && err.message ? err.message : err));
    }
  }

  function renderSearchAndRecommendPanels() {
    const spEl = byId('st-sp-search-results');
    if (spEl) {
      if (spotifyMem.searchResults.length === 0) {
        spEl.innerHTML = '';
      } else {
        spEl.innerHTML = spotifyMem.searchResults
          .map(
            (tr, idx) =>
              '<div class="track-row">' +
                '<div class="row-between">' +
                  '<div><strong>' + escapeHtml(tr.title) + '</strong>' +
                    '<div class="sub">' + escapeHtml(tr.artist) + (tr.album ? ' · ' + escapeHtml(tr.album) : '') + '</div>' +
                    '<div class="track-uri-code">' + escapeHtml(tr.uri) + '</div>' +
                  '</div>' +
                  '<button type="button" class="btn primary" data-st-sp-add="' + idx + '">+ 카탈로그에 추가</button>' +
                '</div>' +
              '</div>'
          )
          .join('');
      }
    }

    const recEl = byId('st-rec-results');
    if (!recEl) return;
    if (spotifyMem.recItems.length === 0) {
      recEl.innerHTML = '';
      return;
    }

    const checkedCount = spotifyMem.recItems.filter((it) => it.checked && it.matched && it.candidates[it.selectedIndex]).length;
    const rowsHtml = spotifyMem.recItems
      .map((item, idx) => {
        const sug = item.suggestion;
        const cur = item.candidates[item.selectedIndex] || null;
        const tagLine = [
          sug.characters && sug.characters.length ? '인물: ' + sug.characters.join(', ') : '',
          sug.moods && sug.moods.length ? '분위기: ' + sug.moods.join(', ') : '',
          '우선순위 ' + (sug.priority || 1)
        ].filter(Boolean).join(' · ');
        return (
          '<div class="track-row ' + (cur ? (item.checked ? 'selected' : '') : 'dup') + '">' +
            '<div class="row-between">' +
              '<strong>#' + (idx + 1) + ' AI 추천: ' + escapeHtml(sug.title) + (sug.artist ? ' — ' + escapeHtml(sug.artist) : '') + '</strong>' +
              (cur
                ? '<button type="button" class="btn ' + (item.checked ? 'active' : 'ghost') + '" data-st-rec-toggle="' + idx + '">' + (item.checked ? '✓ 추가 선택됨' : '○ 제외') + '</button>'
                : '<span class="pill warn">미발견</span>') +
            '</div>' +
            '<div class="sub">' +
              (cur
                ? 'Spotify 매칭 (' + (item.selectedIndex + 1) + '/' + item.candidates.length + '): <b>' + escapeHtml(cur.title) + '</b> — ' + escapeHtml(cur.artist) + (cur.album ? ' (' + escapeHtml(cur.album) + ')' : '')
                : 'Spotify에서 일치 곡을 찾지 못했습니다.' + (item.statusNote ? ' (' + escapeHtml(item.statusNote) + ')' : '')) +
            '</div>' +
            '<div class="sub">' + escapeHtml(tagLine) + (sug.note ? ' · ' + escapeHtml(sug.note) : '') + '</div>' +
            '<div class="row">' +
              (item.candidates.length > 1
                ? '<button type="button" class="btn ghost" data-st-rec-cycle="' + idx + '">다른 후보 (' + (item.selectedIndex + 1) + '/' + item.candidates.length + ')</button>'
                : '') +
              '<input class="input" style="flex:1;min-width:160px;" type="text" data-st-rec-requery="' + idx + '" value="' + escapeHtml(sug.searchQuery || (sug.title + ' ' + sug.artist).trim()) + '">' +
              '<button type="button" class="btn" data-st-rec-retry="' + idx + '">재검색</button>' +
            '</div>' +
          '</div>'
        );
      })
      .join('');

    recEl.innerHTML =
      rowsHtml +
      '<div class="row">' +
        '<button type="button" class="btn primary" id="st-rec-apply-selected"' + (checkedCount === 0 ? ' disabled' : '') + '>✓ 선택한 ' + checkedCount + '곡 카탈로그에 일괄 추가</button>' +
      '</div>';
  }

  function renderAll() {
    const val = validateCatalog(state);
    const dupUriSet = new Set(val.duplicateUris);
    const dupIdSet = new Set(val.duplicateIds);

    // Header & Meta sync
    const botTitleEl = byId('st-bot-title');
    if (botTitleEl && botTitleEl.value !== state.botTitle) botTitleEl.value = state.botTitle;
    const personaTargetEl = byId('st-persona-target');
    if (personaTargetEl && personaTargetEl.value !== (state.personaTarget || '')) {
      personaTargetEl.value = state.personaTarget || '';
    }

    const cooldownEl = byId('st-cooldown');
    if (cooldownEl) cooldownEl.value = String(state.defaultPolicy.cooldownTurns);

    document.querySelectorAll('[data-st-policy]').forEach((btn) => {
      const p = btn.getAttribute('data-st-policy');
      btn.classList.toggle('active', p === state.defaultPolicy.priorityMode);
    });

    // Validation summary
    const badgeEl = byId('st-val-badge');
    if (badgeEl) {
      if (val.ok && val.warnings.length === 0) {
        badgeEl.className = 'pill ok';
        badgeEl.textContent = '● 스키마 유효 · 총 ' + state.tracks.length + '곡 (오류/경고 0건)';
      } else if (val.ok) {
        badgeEl.className = 'pill warn';
        badgeEl.textContent = '● 스키마 유효 · 총 ' + state.tracks.length + '곡 (권장 안내 ' + val.warnings.length + '건)';
      } else {
        badgeEl.className = 'pill error';
        badgeEl.textContent = '○ 스키마 오류 ' + val.errors.length + '건 · ' + val.errors[0];
      }
    }

    const valListEl = byId('st-val-list');
    if (valListEl) {
      const items = [
        ...val.errors.map((e) => '<li class="err-item">[오류] ' + escapeHtml(e) + '</li>'),
        ...val.warnings.slice(0, 6).map((w) => '<li class="warn-item">[권장] ' + escapeHtml(w) + '</li>')
      ];
      valListEl.innerHTML = items.join('');
      valListEl.style.display = items.length ? 'block' : 'none';
    }

    const dedupBtn = byId('st-dedup-uri');
    if (dedupBtn) {
      dedupBtn.disabled = val.duplicateUris.length === 0;
      dedupBtn.textContent = val.duplicateUris.length
        ? '중복 URI 정리 (' + val.duplicateUris.length + '건)'
        : '중복 URI 없음';
    }

    const fixIdBtn = byId('st-fix-ids');
    if (fixIdBtn) {
      const hasIdIssue = val.duplicateIds.length > 0 || val.errors.some((e) => e.includes('ID('));
      fixIdBtn.disabled = !hasIdIssue;
    }

    // Spotify playlists list
    const plListEl = byId('st-sp-playlists');
    if (plListEl) {
      if (spotifyMem.playlists.length === 0) {
        plListEl.innerHTML = '';
      } else {
        plListEl.innerHTML = spotifyMem.playlists
          .map(
            (pl) =>
              '<button type="button" class="btn" data-st-import-pl="' +
              escapeHtml(pl.id) +
              '" data-st-import-name="' +
              escapeHtml(pl.name) +
              '">+ ' +
              escapeHtml(pl.name) +
              ' (' +
              pl.total +
              '곡 가져오기)</button>'
          )
          .join('');
      }
    }

    renderSearchAndRecommendPanels();

    // Bulk bar
    const bulkBarEl = byId('st-bulk-bar');
    const selectedCount = ui.selectedUidSet.size;
    if (bulkBarEl) {
      bulkBarEl.style.display = selectedCount > 0 ? 'flex' : 'none';
    }
    const selCountEl = byId('st-selected-count');
    if (selCountEl) selCountEl.textContent = String(selectedCount);

    // Filtered track list
    const visible = getFilteredAndSortedTracks(dupUriSet);
    const countLabel = byId('st-track-count-label');
    if (countLabel) {
      countLabel.textContent = '수록곡 편집 (' + visible.length + ' / 전체 ' + state.tracks.length + '곡)';
    }

    const listEl = byId('st-track-list');
    if (!listEl) return;

    // 로어북 블록 미리보기 실시간 동기화
    const previewEl = byId('st-export-preview');
    if (previewEl) {
      previewEl.value = exportLorebookBlock(state);
    }

    // 내부 팝업 모달이 열려 있으면 동기화
    const modalEl = byId('st-tracks-modal');
    const modalBody = byId('st-modal-body');
    const modalTitle = byId('st-modal-title');
    if (modalEl && modalBody && modalEl.classList.contains('open')) {
      if (modalTitle) modalTitle.textContent = '전체 수록곡 빠른 확인 · 삭제 (' + state.tracks.length + '곡)';
      modalBody.innerHTML = state.tracks.length === 0
        ? '<div class="sub">수록곡이 없습니다.</div>'
        : state.tracks
            .map(
              (tr, i) =>
                '<div class="track-row"><div class="row-between">' +
                  '<div><strong>#' + (i + 1) + ' · ' + escapeHtml(tr.title) + '</strong>' +
                  '<div class="sub">' + escapeHtml([tr.artist, (tr.characters || []).join(', '), (tr.moods || []).join(', '), tr.note].filter(Boolean).join(' · ') || tr.id) + '</div></div>' +
                  '<button type="button" class="btn danger" data-st-modal-del="' + i + '">삭제</button>' +
                '</div></div>'
            )
            .join('');
    }

    if (visible.length === 0) {
      listEl.innerHTML =
        '<div class="sub">' +
        (state.tracks.length === 0
          ? '아직 추가된 곡이 없습니다. [샘플 불러오기], [내 Spotify 플리 가져오기], 또는 아래 곡 일괄 추가를 사용해 보세요.'
          : '현재 검색/필터 조건에 일치하는 곡이 없습니다.') +
        '</div>';
      return;
    }

    listEl.innerHTML = visible
      .map(({ track, origIdx }) => {
        const isSel = ui.selectedUidSet.has(track._uid);
        const isDupUri = dupUriSet.has(track.uri);
        const isBadId = !track.id || !/^[a-z0-9_-]+$/.test(track.id) || dupIdSet.has(track.id);
        const rowClass =
          'track-row' + (isSel ? ' selected' : '') + (isBadId ? ' err' : isDupUri ? ' dup' : '');
        const badges = [];
        if (isDupUri) badges.push('<span class="pill warn">중복 URI</span>');
        if (isBadId) badges.push('<span class="pill error">ID 확인 필요</span>');

        return (
          '<div class="' + rowClass + '" data-st-uid="' + escapeHtml(track._uid) + '">' +
            '<div class="track-head">' +
              '<label class="track-check-wrap">' +
                '<input type="checkbox" class="track-check" data-st-sel="' + escapeHtml(track._uid) + '"' + (isSel ? ' checked' : '') + '>' +
                '<strong>#' + (origIdx + 1) + ' · ' + escapeHtml(track.title) + '</strong>' +
                badges.join('') +
              '</label>' +
              '<div class="row">' +
                '<button type="button" class="btn ghost" data-st-up="' + origIdx + '">↑</button>' +
                '<button type="button" class="btn ghost" data-st-down="' + origIdx + '">↓</button>' +
                '<button type="button" class="btn danger" data-st-del="' + origIdx + '">삭제</button>' +
              '</div>' +
            '</div>' +
            '<div class="track-uri-code">' + escapeHtml(track.uri) + '</div>' +
            '<div class="track-meta-grid">' +
              '<div class="field"><label>트랙 ID (영문소문자·숫자·_)</label>' +
                '<input class="input" type="text" data-st-field="id" data-st-idx="' + origIdx + '" value="' + escapeHtml(track.id) + '">' +
              '</div>' +
              '<div class="field"><label>곡 제목</label>' +
                '<input class="input" type="text" data-st-field="title" data-st-idx="' + origIdx + '" value="' + escapeHtml(track.title) + '">' +
              '</div>' +
              '<div class="field"><label>아티스트</label>' +
                '<input class="input" type="text" data-st-field="artist" data-st-idx="' + origIdx + '" value="' + escapeHtml(track.artist) + '">' +
              '</div>' +
              '<div class="field"><label>전용 등장인물 (쉼표 구분)</label>' +
                '<input class="input" type="text" data-st-field="characters" data-st-idx="' + origIdx + '" value="' + escapeHtml((track.characters || []).join(', ')) + '" placeholder="예: 엘리나, 주인공">' +
              '</div>' +
              '<div class="field"><label>분위기/장면 태그 (쉼표 구분)</label>' +
                '<input class="input" type="text" data-st-field="moods" data-st-idx="' + origIdx + '" value="' + escapeHtml((track.moods || []).join(', ')) + '" placeholder="예: 긴장, 결투, 위기">' +
              '</div>' +
              '<div class="field"><label>재생 타이밍 설명 (AI 선곡 핵심)</label>' +
                '<input class="input" type="text" data-st-field="note" data-st-idx="' + origIdx + '" value="' + escapeHtml(track.note) + '" placeholder="예: 결정적 대립이나 전투가 시작될 때">' +
              '</div>' +
              '<div class="field"><label>고정 첫 메시지 번호 (예: 1 또는 1, 2)</label>' +
                '<input class="input" type="text" data-st-field="firstMessages" data-st-idx="' + origIdx + '" value="' + escapeHtml((track.firstMessages || []).join(', ')) + '" placeholder="비워두면 일반 곡 · 1=기본 첫 메시지">' +
              '</div>' +
              '<div class="field"><label>전용 페르소나 (쉼표 구분)</label>' +
                '<input class="input" type="text" data-st-field="personas" data-st-idx="' + origIdx + '" value="' + escapeHtml((track.personas || []).join(', ')) + '" placeholder="예: 기사 레온 (비우면 공용)">' +
              '</div>' +
            '</div>' +
            '<div class="row">' +
              '<button type="button" class="btn ' + (track.priority === 1 ? 'active' : '') + '" data-st-prio="1" data-st-idx="' + origIdx + '">우선순위 1(일반)</button>' +
              '<button type="button" class="btn ' + (track.priority === 2 ? 'active' : '') + '" data-st-prio="2" data-st-idx="' + origIdx + '">2(캐릭터/이벤트)</button>' +
              '<button type="button" class="btn ' + (track.priority === 3 ? 'active' : '') + '" data-st-prio="3" data-st-idx="' + origIdx + '">3(클라이맥스)</button>' +
              '<button type="button" class="btn ' + (track.repeat ? 'active' : '') + '" data-st-repeat="' + origIdx + '">' + (track.repeat ? '한 곡 반복: ON' : '한 곡 반복: OFF') + '</button>' +
            '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  // --- Spotify PKCE + 2026 /items API ---
  async function prepareSpotifyLogin() {
    const clientId = String(byId('st-sp-client-id')?.value || '').trim();
    if (!/^[a-fA-F0-9]{16,64}$/.test(clientId)) {
      setBanner('error', '올바른 Spotify Client ID(영문·숫자 32자)를 입력해 주세요.');
      return null;
    }
    const redirectRaw = String(byId('st-sp-redirect')?.value || DEFAULT_REDIRECT_URI).trim() || DEFAULT_REDIRECT_URI;
    const redVal = validateRedirectUri(redirectRaw);
    if (!redVal.ok) {
      setBanner('error', redVal.error);
      return null;
    }

    spotifyMem.clientId = clientId;
    spotifyMem.redirectUri = redVal.normalized;
    spotifyMem.codeVerifier = randomBase64Url(48);
    spotifyMem.oauthState = randomBase64Url(16);
    const challenge = await computePkceChallenge(spotifyMem.codeVerifier);

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: spotifyMem.clientId,
      scope: SPOTIFY_SCOPES,
      redirect_uri: spotifyMem.redirectUri,
      state: spotifyMem.oauthState,
      code_challenge_method: 'S256',
      code_challenge: challenge
    });
    spotifyMem.authUrl = SPOTIFY_AUTHORIZE_URL + '?' + params.toString();

    const urlBox = byId('st-sp-auth-url');
    if (urlBox) urlBox.value = spotifyMem.authUrl;
    return spotifyMem.authUrl;
  }

  async function completeSpotifyLogin() {
    const raw = String(byId('st-sp-callback')?.value || '').trim();
    const parsed = parseCallbackInput(raw);
    if (!parsed.ok) {
      setBanner('error', parsed.error);
      return;
    }
    if (!spotifyMem.codeVerifier || !spotifyMem.clientId) {
      setBanner('error', '먼저 [1단계: Spotify 로그인 주소 만들기]를 눌러 주세요.');
      return;
    }
    if (parsed.state && spotifyMem.oauthState && parsed.state !== spotifyMem.oauthState) {
      setBanner('error', '보안 상태(state) 값이 일치하지 않습니다. 로그인 주소를 다시 생성해 주세요.');
      return;
    }

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: parsed.code,
      redirect_uri: spotifyMem.redirectUri,
      client_id: spotifyMem.clientId,
      code_verifier: spotifyMem.codeVerifier
    }).toString();

    try {
      const res = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) {
        setBanner('error', 'Spotify 토큰 발급 실패 (HTTP ' + res.status + '): ' + (data.error_description || data.error || 'Client ID 및 Redirect URI를 확인하세요.'));
        return;
      }
      spotifyMem.accessToken = data.access_token;
      spotifyMem.codeVerifier = '';
      const statusEl = byId('st-sp-status');
      if (statusEl) {
        statusEl.className = 'pill ok';
        statusEl.textContent = '● Spotify 연결됨 (임시 메모리 보관 · 내보내기 미포함)';
      }
      setBanner('ok', 'Spotify 연결 완료! 이제 [내 플레이리스트 목록 불러오기]를 눌러 곡을 가져오세요.');
    } catch (err) {
      setBanner('error', 'Spotify 토큰 요청 중 네트워크 오류: ' + (err && err.message ? err.message : err));
    }
  }

  async function fetchMyPlaylists() {
    if (!spotifyMem.accessToken) {
      setBanner('warn', '먼저 Spotify 계정을 연결해 주세요.');
      return;
    }
    try {
      const res = await fetch(SPOTIFY_API_BASE + '/me/playlists?limit=50', {
        headers: { Authorization: 'Bearer ' + spotifyMem.accessToken }
      });
      if (!res.ok) {
        setBanner('error', '플레이리스트 목록 조회 실패 (HTTP ' + res.status + '). 다시 로그인해 주세요.');
        return;
      }
      const data = await res.json();
      const raw = Array.isArray(data.items) ? data.items : [];
      spotifyMem.playlists = raw
        .filter((p) => p && p.id)
        .map((p) => ({
          id: p.id,
          name: p.name || '(이름 없음)',
          total: (p.items && p.items.total) || (p.tracks && p.tracks.total) || 0
        }));
      renderAll();
      setBanner('ok', '본인 소유/협업 플레이리스트 ' + spotifyMem.playlists.length + '개를 불러왔습니다.');
    } catch (err) {
      setBanner('error', '플레이리스트 조회 오류: ' + (err && err.message ? err.message : err));
    }
  }

  async function importSpotifyPlaylistItems(playlistId, playlistName) {
    if (!spotifyMem.accessToken) {
      setBanner('warn', '먼저 Spotify 계정을 연결해 주세요.');
      return;
    }
    const collected = [];
    let nextUrl = SPOTIFY_API_BASE + '/playlists/' + encodeURIComponent(playlistId) + '/items?limit=50';
    let guard = 0;

    try {
      setBanner('ok', '"' + playlistName + '" 곡 목록을 50곡씩 불러오는 중...');
      while (nextUrl && guard < 10) {
        guard += 1;
        const res = await fetch(nextUrl, {
          headers: { Authorization: 'Bearer ' + spotifyMem.accessToken }
        });
        if (res.status === 403) {
          setBanner('error', '2026 Spotify 정책상 본인 소유·협업 플레이리스트만 불러올 수 있습니다 (HTTP 403).');
          return;
        }
        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('Retry-After')) || 5;
          setBanner('warn', 'Spotify 요청 한도에 도달했습니다 (' + retryAfter + '초 후 재시도). 지금까지 불러온 ' + collected.length + '곡까지만 반영합니다.');
          break;
        }
        if (!res.ok) {
          setBanner('error', '플레이리스트 수록곡 조회 실패 (HTTP ' + res.status + ').');
          return;
        }
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        for (const entry of items) {
          const obj = entry && (entry.item || entry.track);
          if (!obj || obj.type !== 'track') continue;
          const uri = extractSpotifyTrackUri(obj.uri || (obj.id ? 'spotify:track:' + obj.id : ''));
          if (!uri) continue;
          const artist = Array.isArray(obj.artists)
            ? obj.artists.map((a) => a && a.name).filter(Boolean).join(', ')
            : '';
          collected.push({
            id: sanitizeTrackId(obj.name || 'pl_' + (collected.length + 1), uri.slice(-8)),
            title: obj.name || uri,
            artist,
            uri
          });
        }
        setBanner('ok', '"' + playlistName + '" 불러오는 중... (' + collected.length + '곡 / 최대 500곡)');
        nextUrl = data.next || '';
        if (nextUrl && guard < 10) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }

      const existingUris = new Set(state.tracks.map((t) => t.uri));
      let added = 0;
      for (const item of collected) {
        if (existingUris.has(item.uri)) continue;
        existingUris.add(item.uri);
        const norm = normalizeTrack(item, state.tracks.length);
        if (norm) {
          state.tracks.push(norm);
          added += 1;
        }
      }
      fixTrackIds();
      renderAll();
      setBanner('ok', '"' + playlistName + '"에서 새 곡 ' + added + '곡을 가져왔습니다! (중복 제외)');
    } catch (err) {
      setBanner('error', '수록곡 가져오기 오류: ' + (err && err.message ? err.message : err));
    }
  }

  // --- Event Binding ---
  function bindStaticEvents() {
    // Bot meta
    byId('st-bot-title').addEventListener('input', (e) => {
      state.botTitle = String(e.target.value || '').trim();
    });
    byId('st-cooldown').addEventListener('change', (e) => {
      const n = Math.max(0, Math.min(5, Math.round(Number(e.target.value) || 0)));
      state.defaultPolicy.cooldownTurns = n;
    });
    document.querySelectorAll('[data-st-policy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.defaultPolicy.priorityMode = btn.getAttribute('data-st-policy') || 'balanced';
        renderAll();
      });
    });

    // Top quick actions
    byId('st-load-sample').addEventListener('click', () => {
      state = {
        schema: SCHEMA_ID,
        botTitle: SAMPLE_CATALOG.botTitle,
        defaultPolicy: Object.assign({}, SAMPLE_CATALOG.defaultPolicy),
        tracks: SAMPLE_CATALOG.tracks.map((t, i) => normalizeTrack(t, i))
      };
      ui.selectedUidSet.clear();
      renderAll();
      setBanner('ok', '샘플 카탈로그(2곡)를 불러왔습니다.');
    });

    byId('st-clear-all').addEventListener('click', () => {
      state.tracks = [];
      ui.selectedUidSet.clear();
      renderAll();
      setBanner('warn', '편집 중인 곡 목록을 비웠습니다.');
    });

    byId('st-dedup-uri').addEventListener('click', () => {
      const removed = dedupUris();
      renderAll();
      setBanner('ok', '중복 URI ' + removed + '건을 정리했습니다.');
    });

    const botTitleInput = byId('st-bot-title');
    if (botTitleInput) {
      botTitleInput.addEventListener('input', (e) => {
        state.botTitle = String(e.target.value || '').trim();
        const previewEl = byId('st-export-preview');
        if (previewEl) previewEl.value = exportLorebookBlock(state);
      });
    }
    const personaTargetInput = byId('st-persona-target');
    if (personaTargetInput) {
      personaTargetInput.addEventListener('input', (e) => {
        state.personaTarget = String(e.target.value || '').trim();
        const previewEl = byId('st-export-preview');
        if (previewEl) previewEl.value = exportLorebookBlock(state);
      });
    }

    byId('st-fix-ids').addEventListener('click', () => {
      const fixed = fixTrackIds();
      renderAll();
      setBanner('ok', '트랙 ID ' + fixed + '건을 규칙에 맞게 자동 정리했습니다.');
    });

    // Spotify PKCE events
    byId('st-sp-copy-redirect').addEventListener('click', async () => {
      const val = String(byId('st-sp-redirect')?.value || DEFAULT_REDIRECT_URI).trim();
      const ok = await copyText(val);
      setBanner(ok ? 'ok' : 'warn', ok ? 'Redirect URI를 복사했습니다: ' + val : '복사 실패: 입력칸에서 직접 복사해 주세요.');
    });

    byId('st-sp-make-url').addEventListener('click', async () => {
      const url = await prepareSpotifyLogin();
      if (url) {
        setBanner('ok', 'Spotify 로그인 주소를 생성했습니다. [새 탭으로 로그인 열기]를 누르거나 주소를 복사해 진행하세요.');
      }
    });

    byId('st-sp-open-login').addEventListener('click', async () => {
      const url = spotifyMem.authUrl || (await prepareSpotifyLogin());
      if (!url) return;
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (!win) {
        await copyText(url);
        setBanner('warn', '팝업이 차단되어 로그인 주소를 복사했습니다. 브라우저 새 탭에 붙여넣어 열어 주세요.');
      }
    });

    byId('st-sp-copy-url').addEventListener('click', async () => {
      const url = spotifyMem.authUrl || (await prepareSpotifyLogin());
      if (!url) return;
      const ok = await copyText(url);
      setBanner(ok ? 'ok' : 'warn', ok ? 'Spotify 로그인 주소를 복사했습니다.' : '복사 실패');
    });

    byId('st-sp-connect').addEventListener('click', completeSpotifyLogin);
    byId('st-sp-fetch-pl').addEventListener('click', fetchMyPlaylists);

    byId('st-sp-playlists').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-st-import-pl]');
      if (!btn) return;
      importSpotifyPlaylistItems(
        btn.getAttribute('data-st-import-pl'),
        btn.getAttribute('data-st-import-name') || '플레이리스트'
      );
    });

    // Spotify direct track search & AI recommendation matching
    byId('st-sp-search-btn').addEventListener('click', async () => {
      const q = String(byId('st-sp-search-q')?.value || '').trim();
      if (!q) {
        setBanner('warn', '검색할 곡 제목, 아티스트 또는 장르를 입력해 주세요.');
        return;
      }
      try {
        spotifyMem.searchResults = await searchSpotifyTracks(q, 10);
        renderAll();
        setBanner(
          spotifyMem.searchResults.length ? 'ok' : 'warn',
          spotifyMem.searchResults.length
            ? '"' + q + '" 검색 결과 ' + spotifyMem.searchResults.length + '곡을 불러왔습니다.'
            : '"' + q + '" 검색 결과가 없습니다.'
        );
      } catch (err) {
        setBanner('error', (err && err.message) || 'Spotify 곡 검색 실패');
      }
    });

    byId('st-sp-search-results').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-st-sp-add]');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-st-sp-add'));
      const tr = spotifyMem.searchResults[idx];
      if (!tr) return;
      if (state.tracks.some((t) => t.uri === tr.uri)) {
        setBanner('warn', '"' + tr.title + '" 곡은 이미 카탈로그에 있습니다.');
        return;
      }
      const norm = normalizeTrack({ id: sanitizeTrackId(tr.title, 'track_' + (state.tracks.length + 1)), title: tr.title, artist: tr.artist, uri: tr.uri }, state.tracks.length);
      if (norm) {
        state.tracks.push(norm);
        fixTrackIds();
        renderAll();
        setBanner('ok', '"' + tr.title + '" 곡을 카탈로그에 추가했습니다.');
      }
    });

    byId('st-rec-copy-prompt').addEventListener('click', async () => {
      const prompt = buildRecommendationPrompt();
      const ok = await copyText(prompt);
      setBanner(
        ok ? 'ok' : 'warn',
        ok
          ? 'AI 추천 프롬프트를 복사했습니다! ChatGPT·Gemini·Claude에 붙여넣어 받은 JSON을 아래 2단계 칸에 붙여넣으세요.'
          : '클립보드 복사 실패'
      );
    });

    byId('st-rec-llm-run').addEventListener('click', runExternalLlmRecommendations);

    byId('st-rec-match-btn').addEventListener('click', async () => {
      const raw = String(byId('st-rec-json')?.value || '').trim();
      if (!raw) {
        setBanner('warn', '먼저 AI가 생성한 추천 JSON을 위 칸에 붙여넣어 주세요.');
        return;
      }
      try {
        setBanner('ok', 'Spotify 검색 API로 전곡 URI를 실시간 매칭 중입니다...');
        const res = await matchRecommendationsJsonWithSpotify(raw, 120);
        setBanner(
          res.matchedCount > 0 ? 'ok' : 'warn',
          res.rateLimited
            ? '일부 매칭 완료 (' + res.matchedCount + '/' + res.total + '곡 · 429 한도로 ' + res.retryAfterSec + '초 대기 필요)'
            : '추천 ' + res.total + '곡 중 ' + res.matchedCount + '곡을 Spotify에서 매칭했습니다! 아래에서 검토 후 추가하세요.'
        );
      } catch (err) {
        setBanner('error', (err && err.message) || 'Spotify 일괄 매칭 실패');
      }
    });

    byId('st-rec-clear-results').addEventListener('click', () => {
      spotifyMem.recItems = [];
      renderAll();
      setBanner('ok', '추천 매칭 결과를 비웠습니다.');
    });

    byId('st-rec-results').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-st-rec-toggle]');
      if (toggleBtn) {
        const idx = Number(toggleBtn.getAttribute('data-st-rec-toggle'));
        if (spotifyMem.recItems[idx]) {
          spotifyMem.recItems[idx].checked = !spotifyMem.recItems[idx].checked;
          renderAll();
        }
        return;
      }
      const cycleBtn = e.target.closest('[data-st-rec-cycle]');
      if (cycleBtn) {
        const idx = Number(cycleBtn.getAttribute('data-st-rec-cycle'));
        const item = spotifyMem.recItems[idx];
        if (item && item.candidates.length > 1) {
          item.selectedIndex = (item.selectedIndex + 1) % item.candidates.length;
          renderAll();
        }
        return;
      }
      const retryBtn = e.target.closest('[data-st-rec-retry]');
      if (retryBtn) {
        const idx = Number(retryBtn.getAttribute('data-st-rec-retry'));
        const item = spotifyMem.recItems[idx];
        if (!item) return;
        const inp = document.querySelector('[data-st-rec-requery="' + idx + '"]');
        const q = String((inp && inp.value) || item.suggestion.searchQuery || '').trim();
        if (!q) return;
        try {
          const hits = await searchSpotifyTracks(q, 5);
          item.suggestion.searchQuery = q;
          item.candidates = hits;
          item.selectedIndex = 0;
          item.matched = hits.length > 0;
          item.checked = hits.length > 0;
          item.statusNote = hits.length ? '' : '검색 결과 없음';
          renderAll();
          setBanner(hits.length ? 'ok' : 'warn', hits.length ? '"' + q + '" 재검색으로 ' + hits.length + '건 발견' : '"' + q + '" 결과 없음');
        } catch (err) {
          setBanner('error', (err && err.message) || '재검색 실패');
        }
        return;
      }
      const applyBtn = e.target.closest('#st-rec-apply-selected');
      if (applyBtn) {
        const existingUris = new Set(state.tracks.map((t) => t.uri));
        let added = 0;
        for (const item of spotifyMem.recItems) {
          if (!item.checked || !item.matched) continue;
          const cur = item.candidates[item.selectedIndex];
          if (!cur || !cur.uri || existingUris.has(cur.uri)) continue;
          existingUris.add(cur.uri);
          const sug = item.suggestion;
          const norm = normalizeTrack(
            {
              id: sanitizeTrackId(cur.title || sug.title, 'rec_' + (state.tracks.length + 1)),
              title: cur.title || sug.title,
              artist: cur.artist || sug.artist || '',
              uri: cur.uri,
              characters: sug.characters || [],
              moods: sug.moods || [],
              note: sug.note || '',
              priority: sug.priority || 1,
              repeat: true
            },
            state.tracks.length
          );
          if (norm) {
            state.tracks.push(norm);
            added += 1;
          }
        }
        fixTrackIds();
        renderAll();
        setBanner(added > 0 ? 'ok' : 'warn', added > 0 ? '추천 매칭 곡 ' + added + '곡을 카탈로그에 추가했습니다!' : '추가할 새 곡이 없습니다.');
      }
    });

    // Single track add
    byId('st-add-one').addEventListener('click', () => {
      const rawUri = String(byId('st-one-uri')?.value || '').trim();
      const uri = extractSpotifyTrackUri(rawUri);
      if (!uri) {
        setBanner('error', '유효한 Spotify 트랙 링크 또는 URI를 입력해 주세요.');
        return;
      }
      const title = String(byId('st-one-title')?.value || '').trim() || '트랙 ' + (state.tracks.length + 1);
      const artist = String(byId('st-one-artist')?.value || '').trim();
      const norm = normalizeTrack({ id: sanitizeTrackId(title, 'track_' + (state.tracks.length + 1)), title, artist, uri }, state.tracks.length);
      state.tracks.push(norm);
      fixTrackIds();
      byId('st-one-uri').value = '';
      byId('st-one-title').value = '';
      byId('st-one-artist').value = '';
      renderAll();
      setBanner('ok', '"' + title + '" 곡을 추가했습니다.');
    });

    // Bulk multi-line track add (format: URI or URI | Title | Artist)
    byId('st-add-bulk').addEventListener('click', () => {
      const raw = String(byId('st-bulk-lines')?.value || '');
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) {
        setBanner('warn', '일괄 추가할 Spotify 트랙 링크를 한 줄에 하나씩 입력해 주세요.');
        return;
      }
      let added = 0;
      let skipped = 0;
      for (const line of lines) {
        const parts = line.split('|').map((p) => p.trim());
        const uri = extractSpotifyTrackUri(parts[0] || line);
        if (!uri) {
          skipped += 1;
          continue;
        }
        const title = parts[1] || '트랙 ' + (state.tracks.length + 1);
        const artist = parts[2] || '';
        const norm = normalizeTrack({ id: sanitizeTrackId(title, 'track_' + (state.tracks.length + 1)), title, artist, uri }, state.tracks.length);
        if (norm) {
          state.tracks.push(norm);
          added += 1;
        }
      }
      fixTrackIds();
      byId('st-bulk-lines').value = '';
      renderAll();
      setBanner('ok', added + '곡을 일괄 추가했습니다.' + (skipped ? ' (인식 불가 ' + skipped + '줄 건너뜀)' : ''));
    });

    // Search / Filter / Sort / Select All
    byId('st-search').addEventListener('input', (e) => {
      ui.searchQuery = String(e.target.value || '');
      renderAll();
    });
    byId('st-filter').addEventListener('change', (e) => {
      ui.filterMode = String(e.target.value || 'all');
      renderAll();
    });
    byId('st-sort').addEventListener('change', (e) => {
      ui.sortMode = String(e.target.value || 'default');
      renderAll();
    });

    byId('st-select-visible').addEventListener('click', () => {
      const val = validateCatalog(state);
      const visible = getFilteredAndSortedTracks(new Set(val.duplicateUris));
      for (const item of visible) ui.selectedUidSet.add(item.track._uid);
      renderAll();
    });

    byId('st-clear-selection').addEventListener('click', () => {
      ui.selectedUidSet.clear();
      renderAll();
    });

    byId('st-open-modal').addEventListener('click', () => {
      const m = byId('st-tracks-modal');
      if (m) m.classList.add('open');
      renderAll();
    });
    byId('st-close-modal').addEventListener('click', () => {
      const m = byId('st-tracks-modal');
      if (m) m.classList.remove('open');
    });
    byId('st-modal-body').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-st-modal-del]');
      if (!delBtn) return;
      const idx = Number(delBtn.getAttribute('data-st-modal-del'));
      if (idx >= 0 && idx < state.tracks.length) {
        ui.selectedUidSet.delete(state.tracks[idx]._uid);
        state.tracks.splice(idx, 1);
        renderAll();
      }
    });

    // Bulk tag apply
    byId('st-bulk-apply').addEventListener('click', () => {
      if (ui.selectedUidSet.size === 0) return;
      const addChars = splitTags(byId('st-bulk-chars')?.value || '');
      const addMoods = splitTags(byId('st-bulk-moods')?.value || '');
      const prioVal = String(byId('st-bulk-prio')?.value || '');
      const repVal = String(byId('st-bulk-repeat')?.value || '');

      let affected = 0;
      for (const tr of state.tracks) {
        if (!ui.selectedUidSet.has(tr._uid)) continue;
        affected += 1;
        if (addChars.length) {
          tr.characters = Array.from(new Set([...(tr.characters || []), ...addChars]));
        }
        if (addMoods.length) {
          tr.moods = Array.from(new Set([...(tr.moods || []), ...addMoods]));
        }
        if (prioVal === '1' || prioVal === '2' || prioVal === '3') {
          tr.priority = Number(prioVal);
        }
        if (repVal === 'true' || repVal === 'false') {
          tr.repeat = repVal === 'true';
        }
      }
      byId('st-bulk-chars').value = '';
      byId('st-bulk-moods').value = '';
      byId('st-bulk-prio').value = '';
      byId('st-bulk-repeat').value = '';
      renderAll();
      setBanner('ok', '선택한 ' + affected + '곡에 태그/설정을 일괄 반영했습니다.');
    });

    byId('st-bulk-delete').addEventListener('click', () => {
      const before = state.tracks.length;
      state.tracks = state.tracks.filter((t) => !ui.selectedUidSet.has(t._uid));
      ui.selectedUidSet.clear();
      renderAll();
      setBanner('warn', '선택한 ' + (before - state.tracks.length) + '곡을 삭제했습니다.');
    });

    // Track list delegated input & click
    const listEl = byId('st-track-list');
    listEl.addEventListener('change', (e) => {
      const selCb = e.target.closest('[data-st-sel]');
      if (selCb) {
        const uid = selCb.getAttribute('data-st-sel');
        if (selCb.checked) ui.selectedUidSet.add(uid);
        else ui.selectedUidSet.delete(uid);
        renderAll();
        return;
      }
      const fieldEl = e.target.closest('[data-st-field]');
      if (fieldEl) {
        const idx = Number(fieldEl.getAttribute('data-st-idx'));
        const field = fieldEl.getAttribute('data-st-field');
        const tr = state.tracks[idx];
        if (!tr) return;
        const val = String(fieldEl.value || '');
        if (field === 'id') tr.id = val.trim();
        else if (field === 'title') tr.title = val.trim() || tr.title;
        else if (field === 'artist') tr.artist = val.trim();
        else if (field === 'characters') tr.characters = splitTags(val);
        else if (field === 'personas') tr.personas = splitTags(val);
        else if (field === 'firstMessages') tr.firstMessages = normalizeFirstMessages(val);
        else if (field === 'moods') tr.moods = splitTags(val);
        else if (field === 'note') tr.note = val.trim();
        renderAll();
      }
    });

    listEl.addEventListener('click', (e) => {
      const upBtn = e.target.closest('[data-st-up]');
      if (upBtn) {
        const idx = Number(upBtn.getAttribute('data-st-up'));
        if (idx > 0 && state.tracks[idx]) {
          const tmp = state.tracks[idx - 1];
          state.tracks[idx - 1] = state.tracks[idx];
          state.tracks[idx] = tmp;
          renderAll();
        }
        return;
      }
      const downBtn = e.target.closest('[data-st-down]');
      if (downBtn) {
        const idx = Number(downBtn.getAttribute('data-st-down'));
        if (idx >= 0 && idx + 1 < state.tracks.length) {
          const tmp = state.tracks[idx + 1];
          state.tracks[idx + 1] = state.tracks[idx];
          state.tracks[idx] = tmp;
          renderAll();
        }
        return;
      }
      const delBtn = e.target.closest('[data-st-del]');
      if (delBtn) {
        const idx = Number(delBtn.getAttribute('data-st-del'));
        if (idx >= 0 && idx < state.tracks.length) {
          ui.selectedUidSet.delete(state.tracks[idx]._uid);
          state.tracks.splice(idx, 1);
          renderAll();
        }
        return;
      }
      const prioBtn = e.target.closest('[data-st-prio]');
      if (prioBtn) {
        const idx = Number(prioBtn.getAttribute('data-st-idx'));
        const prio = Number(prioBtn.getAttribute('data-st-prio'));
        if (state.tracks[idx]) {
          state.tracks[idx].priority = prio;
          renderAll();
        }
        return;
      }
      const repBtn = e.target.closest('[data-st-repeat]');
      if (repBtn) {
        const idx = Number(repBtn.getAttribute('data-st-repeat'));
        if (state.tracks[idx]) {
          state.tracks[idx].repeat = !state.tracks[idx].repeat;
          renderAll();
        }
      }
    });

    // Export / Import
    byId('st-copy-lore').addEventListener('click', async () => {
      const val = validateCatalog(state);
      if (!val.ok) {
        setBanner('error', '내보내기 전 오류를 해결해 주세요: ' + val.errors[0]);
        return;
      }
      const block = exportLorebookBlock(state);
      byId('st-export-preview').value = block;
      const ok = await copyText(block);
      setBanner(
        ok ? 'ok' : 'warn',
        ok
          ? '로어북(RisuPotify.Music.List)용 간편 목록을 복사했습니다! 봇 로어북(항목 이름: RisuPotify.Music.List, 키: __risupotify_music_list__, 항상 활성화 OFF)에 붙여넣으세요.'
          : '자동 복사가 제한되었습니다. 아래 미리보기 상자에서 직접 복사해 주세요.'
      );
    });

    byId('st-download-txt').addEventListener('click', () => {
      const val = validateCatalog(state);
      if (!val.ok) {
        setBanner('error', '저장 전 오류를 해결해 주세요: ' + val.errors[0]);
        return;
      }
      const block = exportLorebookBlock(state);
      const safeName = (state.botTitle || 'risupotify_catalog').replace(/[\\/:*?"<>|\s]+/g, '_');
      downloadFile(safeName + '_risupotify.txt', block);
      setBanner('ok', safeName + '_risupotify.txt 파일을 저장했습니다.');
    });

    byId('st-import-file-btn').addEventListener('click', () => {
      byId('st-import-file').click();
    });

    byId('st-import-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const res = parseImportedText(String(reader.result || ''));
        if (!res.ok) {
          setBanner('error', res.error);
          return;
        }
        state = res.catalog;
        ui.selectedUidSet.clear();
        renderAll();
        setBanner('ok', '"' + file.name + '"에서 ' + state.tracks.length + '곡을 불러왔습니다.');
      };
      reader.readAsText(file, 'utf-8');
      e.target.value = '';
    });

    byId('st-import-paste-btn').addEventListener('click', () => {
      const raw = String(byId('st-import-paste')?.value || '');
      const res = parseImportedText(raw);
      if (!res.ok) {
        setBanner('error', res.error);
        return;
      }
      state = res.catalog;
      ui.selectedUidSet.clear();
      renderAll();
      setBanner('ok', '붙여넣은 카탈로그에서 ' + state.tracks.length + '곡을 불러왔습니다.');
    });

    const copyRepoBtn = byId('st-brand-copy-repo');
    if (copyRepoBtn) {
      copyRepoBtn.addEventListener('click', async () => {
        const url = copyRepoBtn.getAttribute('data-url') || '';
        const ok = await copyText(url);
        setBanner(ok ? 'ok' : 'warn', ok ? 'GitHub 저장소 주소를 복사했습니다: ' + url : '클립보드 자동 복사가 제한되었습니다.');
      });
    }

    const copyProfileBtn = byId('st-brand-copy-profile');
    if (copyProfileBtn) {
      copyProfileBtn.addEventListener('click', async () => {
        const url = copyProfileBtn.getAttribute('data-url') || '';
        const ok = await copyText(url);
        setBanner(ok ? 'ok' : 'warn', ok ? 'MiroseV 프로필 주소를 복사했습니다: ' + url : '클립보드 자동 복사가 제한되었습니다.');
      });
    }
  }

  // Expose structured hook for automated verification (read/write state without tokens)
  window.__RISUMUSIC_STUDIO__ = {
    getState() {
      return buildExportPayload(state);
    },
    exportLorebookBlock() {
      return exportLorebookBlock(state);
    },
    importText(raw) {
      const res = parseImportedText(raw);
      if (res.ok) {
        state = res.catalog;
        ui.selectedUidSet.clear();
        renderAll();
      }
      return res;
    },
    validate() {
      return validateCatalog(state);
    },
    dedupUris() {
      const n = dedupUris();
      renderAll();
      return n;
    },
    fixTrackIds() {
      const n = fixTrackIds();
      renderAll();
      return n;
    },
    buildRecommendationPrompt() {
      return buildRecommendationPrompt();
    },
    parseRecommendationsJson(raw) {
      return parseRecommendationsJson(raw);
    },
    setSpotifyTokenForTest(tok) {
      spotifyMem.accessToken = String(tok || '');
    },
    async matchRecommendationsJson(raw) {
      return matchRecommendationsJsonWithSpotify(raw, 0);
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindStaticEvents();
    renderAll();
  });
})();
