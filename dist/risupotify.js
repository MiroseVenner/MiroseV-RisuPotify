//@name risupotify
//@display-name RisuPotify v0.3.3 by MiroseV
//@api 3.0
//@version 0.3.3
//@update-url https://raw.githubusercontent.com/MiroseVenner/MiroseV-RisuPotify/main/dist/risupotify.js
//@link https://github.com/MiroseVenner/MiroseV-RisuPotify MiroseV GitHub
//@link https://github.com/MiroseVenner/ MiroseV
//@description 공식 RisuAI · PocketRisu 전용 Spotify 연동 AI 배경음악 플러그인 (비공식 포크 미지원)

/*
 * RisuPotify v0.3.3 by MiroseV
 * Author: MiroseV
 * License: GNU AGPL-3.0 (https://www.gnu.org/licenses/agpl-3.0.html)
 * GitHub: https://github.com/MiroseVenner/MiroseV-RisuPotify
 * 공식 RisuAI와 PocketRisu만 공식 지원합니다. 그 외 비공식 RisuAI 포크는 지원하지 않습니다.
 * Built from packages/plugin/ by scripts/build_plugin.mjs
 */
(function RisuMusicPluginBundle() {
  'use strict';

  const __modules = Object.create(null);
  const __cache = Object.create(null);

  function __normalizePath(parts) {
    const stack = [];
    for (let i = 0; i < parts.length; i += 1) {
      const seg = parts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return stack.join('/');
  }

  function __resolve(fromId, request) {
    const fromParts = fromId.split('/');
    fromParts.pop();
    const reqParts = String(request).split('/');
    let resolved = __normalizePath(fromParts.concat(reqParts));
    if (!__modules[resolved] && !resolved.endsWith('.js')) {
      resolved += '.js';
    }
    if (!__modules[resolved]) {
      throw new Error('[RisuPotify] 모듈을 찾을 수 없습니다: ' + request + ' (from ' + fromId + ')');
    }
    return resolved;
  }

  function __require(id) {
    if (__cache[id]) return __cache[id].exports;
    const mod = { exports: {} };
    __cache[id] = mod;
    const localRequire = function (req) {
      return __require(__resolve(id, req));
    };
    __modules[id](localRequire, mod, mod.exports);
    return mod.exports;
  }

  __modules["adapters/playback-interface.js"] = function (require, module, exports) {
    'use strict';

    /**
     * 멀티 소스 확장 대비 공통 재생 어댑터 추상 계약 (Phase 1: Spotify, Phase 5: YouTube / Direct Audio)
     */

    class PlaybackError extends Error {
      constructor(code, message, details = {}) {
        super(message || code);
        this.name = 'PlaybackError';
        this.code = code || 'UNKNOWN_ERROR';
        this.status = typeof details.status === 'number' ? details.status : 0;
        this.retryAfterSec =
          typeof details.retryAfterSec === 'number' ? details.retryAfterSec : 0;
        this.recoverable = Boolean(details.recoverable);
      }
    }

    const SPOTIFY_TRACK_ID_RE = /^[A-Za-z0-9]{22}$/;
    const SPOTIFY_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;
    const SPOTIFY_URL_RE =
      /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i;

    /**
     * 다양한 형태의 Spotify 트랙 입력(URI, 공유 URL, 22자 ID)을 표준 URI로 정규화합니다.
     */
    function extractSpotifyTrackUri(input) {
      if (typeof input !== 'string') return null;
      const trimmed = input.trim();
      if (!trimmed) return null;

      const uriMatch = trimmed.match(SPOTIFY_URI_RE);
      if (uriMatch) return `spotify:track:${uriMatch[1]}`;

      const urlMatch = trimmed.match(SPOTIFY_URL_RE);
      if (urlMatch) return `spotify:track:${urlMatch[1]}`;

      if (SPOTIFY_TRACK_ID_RE.test(trimmed)) {
        return `spotify:track:${trimmed}`;
      }
      return null;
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

    function normalizeTrack(raw) {
      if (typeof raw === 'string') {
        const uri = extractSpotifyTrackUri(raw);
        if (!uri) return null;
        return {
          id: uri.slice('spotify:track:'.length),
          title: '수동 지정 트랙',
          artist: '',
          provider: 'spotify',
          uri,
          sources: { spotify: uri },
          characters: [],
          personas: [],
          firstMessages: [],
          moods: [],
          note: '',
          priority: 1,
          repeat: true
        };
      }

      if (!raw || typeof raw !== 'object') return null;
      const provider =
        typeof raw.provider === 'string' && raw.provider.trim()
          ? raw.provider.trim().toLowerCase()
          : 'spotify';
      const rawUri =
        typeof raw.uri === 'string' && raw.uri.trim()
          ? raw.uri.trim()
          : raw.sources && typeof raw.sources[provider] === 'string'
            ? raw.sources[provider].trim()
            : '';

      let uri = rawUri;
      if (provider === 'spotify') {
        uri = extractSpotifyTrackUri(rawUri) || '';
      }
      if (!uri) return null;

      const sources = {
        ...(raw.sources && typeof raw.sources === 'object' ? raw.sources : {}),
        [provider]: uri
      };

      return {
        id:
          typeof raw.id === 'string' && raw.id.trim()
            ? raw.id.trim()
            : uri.replace(/[^a-zA-Z0-9_-]/g, '_'),
        title:
          typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : uri,
        artist: typeof raw.artist === 'string' ? raw.artist.trim() : '',
        provider,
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
        priority:
          Number.isFinite(Number(raw.priority)) && Number(raw.priority) >= 1
            ? Math.min(3, Math.round(Number(raw.priority)))
            : 1,
        repeat: typeof raw.repeat === 'boolean' ? raw.repeat : true
      };
    }

    function normalizeDevice(raw) {
      if (!raw || typeof raw !== 'object') return null;
      return {
        id: typeof raw.id === 'string' ? raw.id : '',
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '알 수 없는 기기',
        type: typeof raw.type === 'string' ? raw.type : 'Unknown',
        isActive: Boolean(raw.is_active ?? raw.isActive),
        isRestricted: Boolean(raw.is_restricted ?? raw.isRestricted),
        volumePercent:
          typeof raw.volume_percent === 'number'
            ? raw.volume_percent
            : typeof raw.volumePercent === 'number'
              ? raw.volumePercent
              : null
      };
    }

    function normalizePlaybackState(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const item = raw.item && typeof raw.item === 'object' ? raw.item : null;
      const device = raw.device && typeof raw.device === 'object' ? raw.device : null;
      const artists =
        item && Array.isArray(item.artists)
          ? item.artists.map((a) => (a && a.name ? a.name : '')).filter(Boolean).join(', ')
          : '';

      return {
        isPlaying: Boolean(raw.is_playing),
        deviceId: device && typeof device.id === 'string' ? device.id : '',
        deviceName: device && typeof device.name === 'string' ? device.name : '',
        trackUri: item && typeof item.uri === 'string' ? item.uri : '',
        trackId: item && typeof item.id === 'string' ? item.id : '',
        trackName: item && typeof item.name === 'string' ? item.name : '',
        artistName: artists,
        repeatState: typeof raw.repeat_state === 'string' ? raw.repeat_state : 'off',
        progressMs: typeof raw.progress_ms === 'number' ? raw.progress_ms : 0,
        durationMs: item && typeof item.duration_ms === 'number' ? item.duration_ms : 0
      };
    }

    class PlaybackAdapter {
      constructor(id) {
        this.id = id;
      }

      async isReady() {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: isReady() 미구현`);
      }

      async getDevices() {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: getDevices() 미구현`);
      }

      async getState() {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: getState() 미구현`);
      }

      async play(_track, _opts) {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: play() 미구현`);
      }

      async pause(_deviceId) {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: pause() 미구현`);
      }

      async resume(_deviceId) {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: resume() 미구현`);
      }

      async setRepeat(_enabled, _deviceId) {
        throw new PlaybackError('NOT_SUPPORTED', `${this.id}: setRepeat() 미구현`);
      }
    }

    module.exports = {
      PlaybackError,
      PlaybackAdapter,
      extractSpotifyTrackUri,
      normalizeFirstMessages,
      normalizeTrack,
      normalizeDevice,
      normalizePlaybackState
    };

  };
  __modules["adapters/spotify-auth.js"] = function (require, module, exports) {
    'use strict';

    const { SPOTIFY_CONSTANTS } = require('../meta.js');
    const { PlaybackError } = require('./playback-interface.js');

    /**
     * 순수 JS SHA-256 폴백 (FIPS 180-4)
     * 비-HTTPS LAN 환경(예: PocketRisu 모바일 로컬 네트워크 HTTP)에서
     * window.crypto.subtle이 비활성화되어도 PKCE S256이 정상 동작하도록 보장합니다.
     */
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
        for (let i = 0; i < 16; i += 1) {
          w[i] = dv.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i += 1) {
          const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
          const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
          w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        let f = h5;
        let g = h6;
        let h = h7;

        for (let i = 0; i < 64; i += 1) {
          const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
          const ch = (e & f) ^ (~e & g);
          const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
          const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const temp2 = (S0 + maj) >>> 0;

          h = g;
          g = f;
          f = e;
          e = (d + temp1) >>> 0;
          d = c;
          c = b;
          b = a;
          a = (temp1 + temp2) >>> 0;
        }

        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
      }

      const out = new Uint8Array(32);
      const outView = new DataView(out.buffer);
      outView.setUint32(0, h0, false);
      outView.setUint32(4, h1, false);
      outView.setUint32(8, h2, false);
      outView.setUint32(12, h3, false);
      outView.setUint32(16, h4, false);
      outView.setUint32(20, h5, false);
      outView.setUint32(24, h6, false);
      outView.setUint32(28, h7, false);
      return out;
    }

    function encodeUtf8(str) {
      if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(str);
      }
      const bytes = [];
      for (let i = 0; i < str.length; i += 1) {
        bytes.push(str.charCodeAt(i) & 0xff);
      }
      return new Uint8Array(bytes);
    }

    function bytesToBase64Url(bytes) {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      let result = '';
      let i = 0;
      for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        result +=
          alphabet[(n >>> 18) & 63] +
          alphabet[(n >>> 12) & 63] +
          alphabet[(n >>> 6) & 63] +
          alphabet[n & 63];
      }
      if (i < bytes.length) {
        const b0 = bytes[i];
        const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
        result += alphabet[(b0 >>> 2) & 63];
        result += alphabet[((b0 << 4) | (b1 >>> 4)) & 63];
        if (i + 1 < bytes.length) {
          result += alphabet[(b1 << 2) & 63];
        }
      }
      return result;
    }

    function generateRandomBase64Url(byteLength = 48) {
      const bytes = new Uint8Array(byteLength);
      if (
        typeof globalThis !== 'undefined' &&
        globalThis.crypto &&
        typeof globalThis.crypto.getRandomValues === 'function'
      ) {
        globalThis.crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < byteLength; i += 1) {
          bytes[i] = Math.floor(Math.random() * 256);
        }
      }
      return bytesToBase64Url(bytes);
    }

    async function computePkceChallenge(codeVerifier, { forcePureJs = false } = {}) {
      const data = encodeUtf8(codeVerifier);
      if (
        !forcePureJs &&
        typeof globalThis !== 'undefined' &&
        globalThis.crypto &&
        globalThis.crypto.subtle &&
        typeof globalThis.crypto.subtle.digest === 'function'
      ) {
        try {
          const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
          return bytesToBase64Url(new Uint8Array(digest));
        } catch (_err) {
          // 비보안 컨텍스트 예외 시 순수 JS 폴백 사용
        }
      }
      return bytesToBase64Url(sha256PureJs(data));
    }

    /**
     * Spotify 2026 OAuth Redirect URI 검증 (RFC 8252 준수)
     * 허용: https://<도메인>/... 또는 http://127.0.0.1[:포트]/...
     * 금지: 그 외 모든 http:// 주소 (loopback 호스트명 포함)
     */
    function validateRedirectUri(rawUri) {
      if (typeof rawUri !== 'string' || !rawUri.trim()) {
        return { ok: false, error: 'Redirect URI를 입력해 주세요.' };
      }
      const trimmed = rawUri.trim();
      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch (_err) {
        return {
          ok: false,
          error: '올바른 URL 형식이 아닙니다. 예: http://127.0.0.1:8888/callback'
        };
      }

      if (parsed.protocol === 'https:') {
        if (!parsed.hostname || parsed.hostname.indexOf('.') === -1) {
          return {
            ok: false,
            error: 'HTTPS Redirect URI에는 유효한 도메인이 필요합니다.'
          };
        }
        return { ok: true, normalized: parsed.toString() };
      }

      if (parsed.protocol === 'http:') {
        if (parsed.hostname !== '127.0.0.1') {
          return {
            ok: false,
            error:
              'Spotify 정책상 HTTP Redirect URI는 반드시 127.0.0.1 IP 주소만 허용됩니다. (예: http://127.0.0.1:8888/callback 또는 HTTPS 도메인 사용)'
          };
        }
        return { ok: true, normalized: parsed.toString() };
      }

      return {
        ok: false,
        error: 'Redirect URI는 http://127.0.0.1:... 또는 https://... 만 사용할 수 있습니다.'
      };
    }

    function validateClientId(rawClientId) {
      if (typeof rawClientId !== 'string') {
        return { ok: false, error: 'Spotify Client ID를 입력해 주세요.' };
      }
      const trimmed = rawClientId.trim();
      if (!/^[a-fA-F0-9]{16,64}$/.test(trimmed)) {
        return {
          ok: false,
          error: 'Spotify Client ID 형식이 올바르지 않습니다. 대시보드에서 32자리 영숫자 Client ID를 복사해 주세요.'
        };
      }
      return { ok: true, normalized: trimmed };
    }

    /**
     * 콜백 입력값 파서:
     * 1) 리다이렉트 전체 URL (http://127.0.0.1:8888/callback?code=...&state=...)
     * 2) 쿼리스트링 (?code=...&state=... 또는 code=...&state=...)
     * 3) 순수 Authorization Code 문자열
     */
    function parseCallbackInput(rawInput) {
      if (typeof rawInput !== 'string' || !rawInput.trim()) {
        return { ok: false, error: '리다이렉트된 주소(URL) 또는 인증 코드를 붙여넣어 주세요.' };
      }
      const trimmed = rawInput.trim();

      let searchParams = null;
      if (/^https?:\/\//i.test(trimmed)) {
        try {
          const parsed = new URL(trimmed);
          searchParams = parsed.searchParams;
        } catch (_err) {
          return { ok: false, error: '붙여넣은 URL을 해석할 수 없습니다. 전체 주소를 다시 복사해 주세요.' };
        }
      } else if (trimmed.includes('code=') || trimmed.includes('error=')) {
        const queryStr = trimmed.startsWith('?') ? trimmed.slice(1) : trimmed;
        searchParams = new URLSearchParams(queryStr);
      }

      if (searchParams) {
        const oauthErr = searchParams.get('error');
        if (oauthErr) {
          const msg =
            oauthErr === 'access_denied'
              ? 'Spotify 인증이 취소되었습니다. 다시 시도하여 권한을 허용해 주세요.'
              : `Spotify 인증 오류가 반환되었습니다 (${oauthErr}).`;
          return { ok: false, error: msg };
        }
        const code = (searchParams.get('code') || '').trim();
        const state = (searchParams.get('state') || '').trim();
        if (!code) {
          return { ok: false, error: 'URL에 code 파라미터가 없습니다. 인증 완료 후 이동된 주소를 복사해 주세요.' };
        }
        return { ok: true, code, state };
      }

      // 순수 코드 문자열 폴백
      if (/^[A-Za-z0-9._~-]{16,}$/.test(trimmed)) {
        return { ok: true, code: trimmed, state: '' };
      }

      return {
        ok: false,
        error: '올바른 콜백 URL 또는 인증 코드 형식이 아닙니다.'
      };
    }

    function buildFormBody(params) {
      const sp = new URLSearchParams();
      for (const key of Object.keys(params)) {
        if (params[key] !== undefined && params[key] !== null) {
          sp.set(key, String(params[key]));
        }
      }
      return sp.toString();
    }

    function createSpotifyAuth({ hostAdapter, storage, now = () => Date.now() }) {
      let inflightRefresh = null;

      async function saveClientSettings({ clientId, redirectUri }) {
        const cidCheck = validateClientId(clientId);
        if (!cidCheck.ok) {
          throw new PlaybackError('INVALID_CLIENT_ID', cidCheck.error);
        }
        const uriCheck = validateRedirectUri(
          redirectUri || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI
        );
        if (!uriCheck.ok) {
          throw new PlaybackError('INVALID_REDIRECT_URI', uriCheck.error);
        }

        await storage.updateAuth((prev) => ({
          ...prev,
          spotify: {
            ...prev.spotify,
            clientId: cidCheck.normalized,
            redirectUri: uriCheck.normalized
          }
        }));

        return {
          clientId: cidCheck.normalized,
          redirectUri: uriCheck.normalized
        };
      }

      async function createAuthorizationRequest({
        clientId,
        redirectUri,
        includePlaylistScopes = true
      } = {}) {
        const auth = await storage.getAuth();
        const targetClientId = clientId !== undefined ? clientId : auth.spotify.clientId;
        const targetRedirectUri =
          redirectUri !== undefined
            ? redirectUri
            : auth.spotify.redirectUri || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI;

        const saved = await saveClientSettings({
          clientId: targetClientId,
          redirectUri: targetRedirectUri
        });

        const codeVerifier = generateRandomBase64Url(48);
        const state = generateRandomBase64Url(24);
        const codeChallenge = await computePkceChallenge(codeVerifier);

        const scopes = includePlaylistScopes
          ? [...SPOTIFY_CONSTANTS.SCOPES_PLAYBACK, ...SPOTIFY_CONSTANTS.SCOPES_PLAYLIST]
          : [...SPOTIFY_CONSTANTS.SCOPES_PLAYBACK];

        await storage.updateAuth((prev) => ({
          ...prev,
          pendingPkce: {
            state,
            codeVerifier,
            redirectUri: saved.redirectUri,
            createdAt: now()
          }
        }));

        const params = new URLSearchParams({
          response_type: 'code',
          client_id: saved.clientId,
          scope: scopes.join(' '),
          redirect_uri: saved.redirectUri,
          state,
          code_challenge_method: 'S256',
          code_challenge: codeChallenge
        });

        return {
          authUrl: `${SPOTIFY_CONSTANTS.AUTH_ENDPOINT}?${params.toString()}`,
          state,
          redirectUri: saved.redirectUri
        };
      }

      async function exchangeCodeForToken(rawCallbackInput) {
        const parsed = parseCallbackInput(rawCallbackInput);
        if (!parsed.ok) {
          throw new PlaybackError('INVALID_CALLBACK', parsed.error);
        }

        const auth = await storage.getAuth();
        const pending = auth.pendingPkce;
        if (!pending || !pending.codeVerifier || !pending.redirectUri) {
          throw new PlaybackError(
            'PKCE_MISSING',
            '진행 중인 PKCE 인증 세션이 없습니다. 먼저 "Spotify 인증 페이지 열기" 버튼을 눌러 주세요.'
          );
        }

        if (pending.createdAt && now() - pending.createdAt > SPOTIFY_CONSTANTS.PKCE_TTL_MS) {
          await storage.updateAuth((prev) => ({ ...prev, pendingPkce: null }));
          throw new PlaybackError(
            'PKCE_EXPIRED',
            '인증 대기 시간(15분)이 만료되었습니다. 인증 페이지를 다시 열어 주세요.'
          );
        }

        if (parsed.state && pending.state && parsed.state !== pending.state) {
          throw new PlaybackError(
            'PKCE_STATE_MISMATCH',
            '인증 보안 상태(state)가 일치하지 않습니다. 방금 연 인증 페이지에서 복사한 URL인지 확인해 주세요.'
          );
        }

        if (!auth.spotify.clientId) {
          throw new PlaybackError('INVALID_CLIENT_ID', 'Spotify Client ID가 설정되어 있지 않습니다.');
        }

        const res = await hostAdapter.nativeFetch(SPOTIFY_CONSTANTS.TOKEN_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: buildFormBody({
            client_id: auth.spotify.clientId,
            grant_type: 'authorization_code',
            code: parsed.code,
            redirect_uri: pending.redirectUri,
            code_verifier: pending.codeVerifier
          })
        });

        if (!res.ok || !res.json || !res.json.access_token) {
          const errDesc =
            (res.json && (res.json.error_description || res.json.error)) ||
            `HTTP ${res.status}`;
          throw new PlaybackError(
            'TOKEN_EXCHANGE_FAILED',
            `Spotify 토큰 교환에 실패했습니다 (${errDesc}). Redirect URI가 Spotify 대시보드와 정확히 일치하는지 확인해 주세요.`,
            { status: res.status }
          );
        }

        const expiresInSec = Number(res.json.expires_in) || 3600;
        const expiresAt = now() + expiresInSec * 1000;

        await storage.updateAuth((prev) => ({
          ...prev,
          spotify: {
            ...prev.spotify,
            accessToken: String(res.json.access_token),
            refreshToken: res.json.refresh_token
              ? String(res.json.refresh_token)
              : prev.spotify.refreshToken,
            tokenType: String(res.json.token_type || 'Bearer'),
            scope: String(res.json.scope || prev.spotify.scope || ''),
            expiresAt
          },
          pendingPkce: null
        }));

        return getConnectionStatus();
      }

      async function performRefresh() {
        const auth = await storage.getAuth();
        if (!auth.spotify.clientId || !auth.spotify.refreshToken) {
          throw new PlaybackError(
            'AUTH_REQUIRED',
            'Spotify 연결이 필요합니다. 설정에서 Spotify 계정을 연결해 주세요.'
          );
        }

        const res = await hostAdapter.nativeFetch(SPOTIFY_CONSTANTS.TOKEN_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: buildFormBody({
            client_id: auth.spotify.clientId,
            grant_type: 'refresh_token',
            refresh_token: auth.spotify.refreshToken
          })
        });

        if (!res.ok || !res.json || !res.json.access_token) {
          // Refresh 실패 시 만료 표시 (단, clientId/redirectUri는 보존)
          await storage.updateAuth((prev) => ({
            ...prev,
            spotify: {
              ...prev.spotify,
              accessToken: '',
              expiresAt: 0
            }
          }));
          const errCode = (res.json && res.json.error) || `HTTP ${res.status}`;
          throw new PlaybackError(
            'TOKEN_REFRESH_FAILED',
            `Spotify 인증 토큰 갱신에 실패했습니다 (${errCode}). 설정에서 다시 연결해 주세요.`,
            { status: res.status }
          );
        }

        const expiresInSec = Number(res.json.expires_in) || 3600;
        const expiresAt = now() + expiresInSec * 1000;
        const nextToken = String(res.json.access_token);

        await storage.updateAuth((prev) => ({
          ...prev,
          spotify: {
            ...prev.spotify,
            accessToken: nextToken,
            refreshToken: res.json.refresh_token
              ? String(res.json.refresh_token)
              : prev.spotify.refreshToken,
            tokenType: String(res.json.token_type || 'Bearer'),
            scope: String(res.json.scope || prev.spotify.scope || ''),
            expiresAt
          }
        }));

        return nextToken;
      }

      async function refreshAccessToken() {
        if (!inflightRefresh) {
          inflightRefresh = performRefresh().finally(() => {
            inflightRefresh = null;
          });
        }
        return inflightRefresh;
      }

      async function getValidAccessToken({ forceRefresh = false } = {}) {
        const auth = await storage.getAuth();
        const sp = auth.spotify;

        if (!sp.accessToken && !sp.refreshToken) {
          throw new PlaybackError(
            'AUTH_REQUIRED',
            'Spotify 계정이 아직 연결되지 않았습니다. 설정에서 먼저 로그인해 주세요.'
          );
        }

        const needsRefresh =
          forceRefresh ||
          !sp.accessToken ||
          !sp.expiresAt ||
          now() >= sp.expiresAt - SPOTIFY_CONSTANTS.TOKEN_REFRESH_MARGIN_MS;

        if (needsRefresh) {
          if (!sp.refreshToken) {
            throw new PlaybackError(
              'TOKEN_REFRESH_FAILED',
              '액세스 토큰이 만료되었고 갱신 토큰이 없습니다. 다시 로그인해 주세요.'
            );
          }
          return refreshAccessToken();
        }

        return sp.accessToken;
      }

      /**
       * UI 표시용 비민감 연결 상태 (토큰/verifier 절대 미노출)
       */
      async function getConnectionStatus() {
        const auth = await storage.getAuth();
        const sp = auth.spotify;
        const hasAccessToken = Boolean(sp.accessToken);
        const hasRefreshToken = Boolean(sp.refreshToken);
        const isExpired = !sp.expiresAt || now() >= sp.expiresAt;

        return {
          connected: Boolean(hasAccessToken || hasRefreshToken),
          hasClientId: Boolean(sp.clientId),
          maskedClientId: sp.clientId
            ? `${sp.clientId.slice(0, 4)}••••${sp.clientId.slice(-4)}`
            : '',
          redirectUri: sp.redirectUri || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI,
          hasRefreshToken,
          hasPendingPkce: Boolean(auth.pendingPkce),
          expiresAt: sp.expiresAt || 0,
          isExpired: hasAccessToken ? isExpired : true,
          scope: sp.scope || ''
        };
      }

      async function disconnect({ keepClientConfig = true } = {}) {
        await storage.clearAuthTokens({ keepClientConfig });
        return getConnectionStatus();
      }

      /**
       * 2중 콜백 수신(자동 감지):
       * 동일 출처(예: PocketRisu HTTPS 콜백)로 리다이렉트되어 URL에 code & state가 있고
       * 저장된 pendingPkce.state와 정확히 일치할 때 자동으로 토큰 교환을 완료합니다.
       */
      async function tryAutoCompletePendingCallback(currentHref) {
        if (typeof currentHref !== 'string' || !currentHref.includes('code=')) {
          return { attempted: false, completed: false };
        }
        const auth = await storage.getAuth();
        if (!auth.pendingPkce || !auth.pendingPkce.state) {
          return { attempted: false, completed: false };
        }
        const parsed = parseCallbackInput(currentHref);
        if (!parsed.ok || !parsed.state || parsed.state !== auth.pendingPkce.state) {
          return { attempted: false, completed: false };
        }
        const status = await exchangeCodeForToken(currentHref);
        return { attempted: true, completed: true, status };
      }

      return {
        saveClientSettings,
        createAuthorizationRequest,
        exchangeCodeForToken,
        tryAutoCompletePendingCallback,
        refreshAccessToken,
        getValidAccessToken,
        getConnectionStatus,
        disconnect
      };
    }

    module.exports = {
      sha256PureJs,
      bytesToBase64Url,
      computePkceChallenge,
      validateRedirectUri,
      validateClientId,
      parseCallbackInput,
      createSpotifyAuth
    };

  };
  __modules["adapters/spotify-connect.js"] = function (require, module, exports) {
    'use strict';

    const { SPOTIFY_CONSTANTS } = require('../meta.js');
    const {
      PlaybackAdapter,
      PlaybackError,
      normalizeTrack,
      normalizeDevice,
      normalizePlaybackState
    } = require('./playback-interface.js');

    function buildQueryString(query) {
      if (!query || typeof query !== 'object') return '';
      const sp = new URLSearchParams();
      for (const key of Object.keys(query)) {
        const val = query[key];
        if (val !== undefined && val !== null && val !== '') {
          sp.set(key, String(val));
        }
      }
      const str = sp.toString();
      return str ? `?${str}` : '';
    }

    function parseRetryAfterSec(headerValue) {
      const num = Number(headerValue);
      if (Number.isFinite(num) && num > 0) {
        return Math.max(SPOTIFY_CONSTANTS.MIN_RATE_LIMIT_SEC, Math.ceil(num));
      }
      return SPOTIFY_CONSTANTS.MIN_RATE_LIMIT_SEC;
    }

    function sleepMs(ms) {
      return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
    }

    function extractSpotifyErrorMessage(json) {
      if (!json || typeof json !== 'object') return '';
      if (json.error && typeof json.error === 'object') {
        return `${json.error.reason || ''} ${json.error.message || ''}`.trim();
      }
      if (typeof json.error === 'string') {
        return `${json.error} ${json.error_description || ''}`.trim();
      }
      return '';
    }

    class SpotifyConnectAdapter extends PlaybackAdapter {
      constructor({
        hostAdapter,
        spotifyAuth,
        storage,
        diagnostics = null,
        now = () => Date.now(),
        onRateLimit = null
      }) {
        super('spotify');
        this.hostAdapter = hostAdapter;
        this.spotifyAuth = spotifyAuth;
        this.storage = storage;
        this.diagnostics = diagnostics;
        this.now = now;
        this.onRateLimit = typeof onRateLimit === 'function' ? onRateLimit : null;
        this._rateLimitUntil = 0;
      }

      _logError(err) {
        if (this.diagnostics) {
          this.diagnostics.recordError('spotify', err);
        }
        return err;
      }

      getRateLimitRemainingSec() {
        const diff = this._rateLimitUntil - this.now();
        if (diff <= 0) return 0;
        return Math.ceil(diff / 1000);
      }

      async isReady() {
        const status = await this.spotifyAuth.getConnectionStatus();
        return Boolean(status.connected);
      }

      async _apiRequest(method, path, { query = null, body = undefined, retryOn401 = true } = {}) {
        const remainingSec = this.getRateLimitRemainingSec();
        if (remainingSec > 0) {
          throw new PlaybackError(
            'RATE_LIMITED',
            `Spotify 요청 제한(429) 백오프 중입니다. 약 ${remainingSec}초 후 다시 시도해 주세요.`,
            { status: 429, retryAfterSec: remainingSec, recoverable: true }
          );
        }

        const accessToken = await this.spotifyAuth.getValidAccessToken();
        const url = `${SPOTIFY_CONSTANTS.API_BASE}${path}${buildQueryString(query)}`;
        const headers = {
          Authorization: `Bearer ${accessToken}`
        };

        let serializedBody;
        if (body !== undefined && body !== null) {
          headers['Content-Type'] = 'application/json';
          serializedBody = typeof body === 'string' ? body : JSON.stringify(body);
        }

        let res;
        try {
          res = await this.hostAdapter.nativeFetch(url, {
            method,
            headers,
            body: serializedBody
          });
        } catch (err) {
          throw this._logError(
            new PlaybackError(
              'NETWORK_ERROR',
              `Spotify API 네트워크 통신에 실패했습니다: ${err && err.message ? err.message : '알 수 없는 오류'}`,
              { recoverable: true }
            )
          );
        }

        // 401 Unauthorized -> Refresh Token 1회 자동 갱신 후 원요청 재시도
        if (res.status === 401) {
          if (retryOn401) {
            await this.spotifyAuth.getValidAccessToken({ forceRefresh: true });
            return this._apiRequest(method, path, { query, body, retryOn401: false });
          }
          throw this._logError(
            new PlaybackError(
              'TOKEN_REFRESH_FAILED',
              'Spotify 인증이 만료되었습니다. 설정에서 다시 로그인해 주세요.',
              { status: 401, recoverable: false }
            )
          );
        }

        // 403 Forbidden -> 무한 재시도 금지, 원인별 한글 안내
        if (res.status === 403) {
          const detail = extractSpotifyErrorMessage(res.json);
          if (/PREMIUM_REQUIRED|premium/i.test(detail)) {
            throw this._logError(
              new PlaybackError(
                'PREMIUM_REQUIRED',
                'Spotify Connect 원격 재생 제어는 Spotify Premium 구독 계정이 필요합니다.',
                { status: 403, recoverable: false }
              )
            );
          }
          throw this._logError(
            new PlaybackError(
              'FORBIDDEN',
              'Spotify API 접근 권한이 거부되었습니다(403). 앱 권한 범위 및 본인 소유 플레이리스트 여부를 확인해 주세요.',
              { status: 403, recoverable: false }
            )
          );
        }

        // 404 Not Found -> 활성 기기 없음(NO_ACTIVE_DEVICE) 처리
        if (res.status === 404) {
          const detail = extractSpotifyErrorMessage(res.json);
          if (/NO_ACTIVE_DEVICE|device/i.test(detail) || path.startsWith('/me/player')) {
            throw this._logError(
              new PlaybackError(
                'NO_ACTIVE_DEVICE',
                '활성화된 Spotify 기기가 없습니다. PC·스마트폰·웹에서 Spotify 앱을 실행한 뒤 기기를 선택해 주세요.',
                { status: 404, recoverable: true }
              )
            );
          }
          throw this._logError(
            new PlaybackError(
              'NOT_FOUND',
              '요청한 Spotify 리소스를 찾을 수 없습니다(404).',
              { status: 404, recoverable: false }
            )
          );
        }

        // 429 Too Many Requests -> Retry-After 존중 백오프
        if (res.status === 429) {
          const retryAfterSec = parseRetryAfterSec(res.getHeader('Retry-After'));
          this._rateLimitUntil = this.now() + retryAfterSec * 1000;
          if (this.onRateLimit) {
            try {
              this.onRateLimit(retryAfterSec);
            } catch (_err) {
              // 콜백 예외 무시
            }
          }
          throw this._logError(
            new PlaybackError(
              'RATE_LIMITED',
              `Spotify API 요청 한도를 초과했습니다(429). ${retryAfterSec}초 동안 자동 요청을 일시 중지합니다.`,
              { status: 429, retryAfterSec, recoverable: true }
            )
          );
        }

        if (res.status === 204) {
          return null;
        }

        if (!res.ok) {
          const detail = extractSpotifyErrorMessage(res.json);
          throw this._logError(
            new PlaybackError(
              'SPOTIFY_API_ERROR',
              `Spotify API 오류 (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
              { status: res.status, recoverable: res.status >= 500 }
            )
          );
        }

        return res.json;
      }

      async _resolveDeviceId(explicitDeviceId) {
        if (explicitDeviceId && typeof explicitDeviceId === 'string' && explicitDeviceId.trim()) {
          return explicitDeviceId.trim();
        }
        if (this.storage && typeof this.storage.getConfig === 'function') {
          const cfg = await this.storage.getConfig();
          if (cfg && cfg.preferredDeviceId) {
            return cfg.preferredDeviceId;
          }
        }
        return '';
      }

      async getDevices() {
        const data = await this._apiRequest('GET', '/me/player/devices');
        const rawList = data && Array.isArray(data.devices) ? data.devices : [];
        return rawList.map(normalizeDevice).filter(Boolean);
      }

      async getState() {
        const data = await this._apiRequest('GET', '/me/player');
        if (!data) return null;
        return normalizePlaybackState(data);
      }

      async transferPlayback(deviceId, play = false) {
        if (!deviceId || typeof deviceId !== 'string' || !deviceId.trim()) {
          throw new PlaybackError('INVALID_DEVICE', '전환할 기기 ID가 비어 있습니다.');
        }
        await this._apiRequest('PUT', '/me/player', {
          body: {
            device_ids: [deviceId.trim()],
            play: Boolean(play)
          }
        });
        return { ok: true, deviceId: deviceId.trim() };
      }

      async enqueue(trackInput, deviceId) {
        const normalized = normalizeTrack(trackInput);
        if (!normalized || normalized.provider !== 'spotify') {
          throw new PlaybackError('INVALID_TRACK', '예약할 유효한 Spotify 트랙 URI가 아닙니다.');
        }
        const resolved = await this._resolveDeviceId(deviceId);
        const query = { uri: normalized.uri };
        if (resolved) query.device_id = resolved;
        await this._apiRequest('POST', '/me/player/queue', { query, body: '{}' });
        return { ok: true, uri: normalized.uri, deviceId: resolved || null };
      }

      async play(trackInput, opts = {}) {
        const normalized = normalizeTrack(trackInput);
        if (!normalized || normalized.provider !== 'spotify') {
          throw new PlaybackError(
            'INVALID_TRACK',
            '유효한 Spotify 트랙 URI 또는 공유 링크를 입력해 주세요. (예: spotify:track:... 또는 https://open.spotify.com/track/...)'
          );
        }

        const useContextShuffle = Boolean(
          opts.contextUri &&
            typeof opts.contextUri === 'string' &&
            opts.contextUri.startsWith('spotify:playlist:') &&
            opts.shuffle === true &&
            opts.repeat === false
        );

        // 다곡 예약 지원: 주 트랙 + 추가 예약 트랙(queueUris)을 하나의 PUT /me/player/play uris 배열로 전달
        const uriList = [normalized.uri];
        const seen = new Set(uriList);
        if (!useContextShuffle && Array.isArray(opts.queueUris)) {
          for (const rawQ of opts.queueUris) {
            const normQ = normalizeTrack(typeof rawQ === 'string' ? { uri: rawQ } : rawQ);
            if (normQ && normQ.provider === 'spotify' && !seen.has(normQ.uri)) {
              seen.add(normQ.uri);
              uriList.push(normQ.uri);
              if (uriList.length >= 6) break;
            }
          }
        }

        let deviceId = await this._resolveDeviceId(opts.deviceId);
        const attemptPlay = async (targetDevId) => {
          const query = targetDevId ? { device_id: targetDevId } : null;
          const playBody = useContextShuffle
            ? { context_uri: opts.contextUri, offset: { uri: normalized.uri } }
            : { uris: uriList };
          await this._apiRequest('PUT', '/me/player/play', {
            query,
            body: playBody
          });
        };

        try {
          await attemptPlay(deviceId);
        } catch (err) {
          // 404 NO_ACTIVE_DEVICE 자동 복구: 사용 가능한 기기를 1회 재탐색해 활성화 후 재시도
          const canRecover =
            err &&
            err.code === 'NO_ACTIVE_DEVICE' &&
            opts.autoRecoverDevice !== false;
          if (!canRecover) {
            throw err;
          }
          const devices = await this.getDevices().catch(() => []);
          if (!devices.length) {
            throw err;
          }
          const picked =
            devices.find((d) => d.isActive) ||
            devices.find((d) => d.id && d.id === deviceId) ||
            devices[0];
          if (!picked || !picked.id) {
            throw err;
          }
          deviceId = picked.id;
          try {
            await this.transferPlayback(deviceId, false);
          } catch (_transferErr) {
            // 일부 기기는 transfer 없이 device_id 지정 play만으로 활성화됨
          }
          await attemptPlay(deviceId);
          if (this.storage && typeof this.storage.setConfig === 'function') {
            await this.storage.setConfig({
              preferredDeviceId: picked.id,
              preferredDeviceName: picked.name || ''
            }).catch(() => {});
          }
        }

        // 플레이리스트 셔플 이어듣기 모드면 일반 셔플 ON + 반복 OFF, 아니면 기본 한 곡 반복(state=track)
        const shouldRepeat = useContextShuffle
          ? false
          : opts.repeat !== undefined
            ? Boolean(opts.repeat)
            : true;
        const repeatState = opts.repeatState || (shouldRepeat ? 'track' : 'off');
        if (useContextShuffle) {
          try {
            await this.setShuffle(true, deviceId);
          } catch (_err) {
            // 일부 제한 기기에서 shuffle 실패 시 재생 성공 자체는 유지
          }
        }
        try {
          await this.setRepeatState(repeatState, deviceId);
        } catch (_err) {
          // 일부 제한 기기에서 repeat 실패 시 재생 성공 자체는 유지
        }

        return {
          ok: true,
          uri: normalized.uri,
          uris: uriList,
          contextUri: useContextShuffle ? opts.contextUri : null,
          shuffleEnabled: useContextShuffle,
          queuedCount: Math.max(0, uriList.length - 1),
          track: normalized,
          deviceId: deviceId || null,
          repeatState
        };
      }

      async pause(deviceId) {
        const resolved = await this._resolveDeviceId(deviceId);
        const query = resolved ? { device_id: resolved } : null;
        await this._apiRequest('PUT', '/me/player/pause', { query, body: '{}' });
      }

      async resume(deviceId) {
        const resolved = await this._resolveDeviceId(deviceId);
        const query = resolved ? { device_id: resolved } : null;
        await this._apiRequest('PUT', '/me/player/play', { query, body: '{}' });
      }

      async setRepeatState(state, deviceId) {
        const validState = state === 'context' || state === 'off' ? state : 'track';
        const resolved = await this._resolveDeviceId(deviceId);
        const query = { state: validState };
        if (resolved) {
          query.device_id = resolved;
        }
        await this._apiRequest('PUT', '/me/player/repeat', { query, body: '{}' });
      }

      async setRepeat(enabled, deviceId) {
        await this.setRepeatState(enabled ? 'track' : 'off', deviceId);
      }

      async setShuffle(enabled, deviceId) {
        const resolved = await this._resolveDeviceId(deviceId);
        const query = { state: enabled ? 'true' : 'false' };
        if (resolved) {
          query.device_id = resolved;
        }
        await this._apiRequest('PUT', '/me/player/shuffle', { query, body: '{}' });
      }

      /**
       * 2026 Spotify 정책 준수: 본인 소유/협업 플레이리스트 목록 조회 (Tier 2 / 제작자 스튜디오용)
       */
      async getMyPlaylists(limit = 50, offset = 0) {
        const data = await this._apiRequest('GET', '/me/playlists', {
          query: { limit: Math.min(50, Math.max(1, Number(limit) || 50)), offset: Math.max(0, Number(offset) || 0) }
        });
        const items = data && Array.isArray(data.items) ? data.items : [];
        return items.map((pl) => ({
          id: pl.id || '',
          name: pl.name || '이름 없는 플레이리스트',
          ownerId: pl.owner && pl.owner.id ? pl.owner.id : '',
          ownerName: pl.owner && pl.owner.display_name ? pl.owner.display_name : '',
          collaborative: Boolean(pl.collaborative),
          total: pl.items && typeof pl.items.total === 'number'
            ? pl.items.total
            : pl.tracks && typeof pl.tracks.total === 'number'
              ? pl.tracks.total
              : 0
        }));
      }

      /**
       * 2026 Spotify 정책 준수: 반드시 /playlists/{id}/items 경로 사용 (구 /tracks 금지)
       */
      async getPlaylistItems(playlistId, limit = 50, offset = 0) {
        if (!playlistId || typeof playlistId !== 'string' || !/^[A-Za-z0-9]+$/.test(playlistId.trim())) {
          throw new PlaybackError('INVALID_PLAYLIST', '올바른 Spotify 플레이리스트 ID가 아닙니다.');
        }
        const data = await this._apiRequest(
          'GET',
          `/playlists/${encodeURIComponent(playlistId.trim())}/items`,
          {
            query: {
              limit: Math.min(50, Math.max(1, Number(limit) || 50)),
              offset: Math.max(0, Number(offset) || 0)
            }
          }
        );
        const items = data && Array.isArray(data.items) ? data.items : [];
        const results = [];
        for (const entry of items) {
          const track = (entry && (entry.item || entry.track)) || null;
          if (!track || !track.uri || !String(track.uri).startsWith('spotify:track:')) continue;
          const artists = Array.isArray(track.artists)
            ? track.artists.map((a) => (a && a.name ? a.name : '')).filter(Boolean).join(', ')
            : '';
          results.push({
            id: track.id || '',
            uri: track.uri,
            title: track.name || track.uri,
            artist: artists
          });
        }
        return results;
      }

      /**
       * 본인 플레이리스트에서 최대 maxItems곡(기본 500곡)을 50곡 단위 시간차 페이지네이션으로 불러오기
       */
      async getPlaylistItemsAll(playlistId, maxItems = 500, options = {}) {
        const cap = Math.min(500, Math.max(1, Math.round(Number(maxItems) || 500)));
        const delayMs =
          options && Number.isFinite(Number(options.delayMs)) ? Math.max(0, Number(options.delayMs)) : 200;
        const onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
        const all = [];
        let offset = 0;
        let page = 0;
        while (all.length < cap) {
          const pageLimit = Math.min(50, cap - all.length);
          const batch = await this.getPlaylistItems(playlistId, pageLimit, offset);
          page += 1;
          all.push(...batch);
          if (onProgress) {
            try {
              onProgress({ loaded: Math.min(all.length, cap), page, maxItems: cap });
            } catch (_err) {
              // ignore progress callback errors
            }
          }
          if (batch.length < pageLimit || all.length >= cap) break;
          offset += pageLimit;
          await sleepMs(delayMs);
        }
        return all.slice(0, cap);
      }

      /**
       * 2026 Spotify 정책 준수: 본인 '좋아요 표시한 곡' 조회 (GET /v1/me/tracks, user-library-read 스코프 필요)
       */
      async getLikedTracks(maxItems = 500, options = {}) {
        const cap = Math.min(500, Math.max(1, Math.round(Number(maxItems) || 500)));
        const delayMs =
          options && Number.isFinite(Number(options.delayMs)) ? Math.max(0, Number(options.delayMs)) : 200;
        const onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
        const all = [];
        let offset = 0;
        let page = 0;
        while (all.length < cap) {
          const pageLimit = Math.min(50, cap - all.length);
          let data;
          try {
            data = await this._apiRequest('GET', '/me/tracks', {
              query: { limit: pageLimit, offset }
            });
          } catch (err) {
            if (err && err.code === 'FORBIDDEN') {
              throw new PlaybackError(
                'FORBIDDEN',
                '좋아요 표시한 곡을 읽으려면 [간편 연결 → 다시 로그인]으로 권한을 갱신하거나, 아래에서 내 플레이리스트를 선택해 주세요.',
                { status: 403, recoverable: false }
              );
            }
            throw err;
          }
          const items = data && Array.isArray(data.items) ? data.items : [];
          page += 1;
          for (const entry of items) {
            const track = (entry && (entry.item || entry.track)) || null;
            if (!track || !track.uri || !String(track.uri).startsWith('spotify:track:')) continue;
            const artists = Array.isArray(track.artists)
              ? track.artists.map((a) => (a && a.name ? a.name : '')).filter(Boolean).join(', ')
              : '';
            all.push({
              id: track.id || '',
              uri: track.uri,
              title: track.name || track.uri,
              artist: artists
            });
          }
          if (onProgress) {
            try {
              onProgress({ loaded: Math.min(all.length, cap), page, maxItems: cap });
            } catch (_err) {
              // ignore progress callback errors
            }
          }
          if (items.length < pageLimit || all.length >= cap) break;
          offset += pageLimit;
          await sleepMs(delayMs);
        }
        return all.slice(0, cap);
      }

      /**
       * 2026 Spotify 개발자 모드 정책 준수:
       * GET /v1/search?type=track 의 limit 상한은 최대 10건으로 제한됩니다.
       */
      async searchTracks(query, limit = 5, offset = 0) {
        const q = String(query || '').trim();
        if (!q) return [];
        const safeLimit = Math.min(10, Math.max(1, Math.round(Number(limit) || 5)));
        const safeOffset = Math.max(0, Math.round(Number(offset) || 0));

        const data = await this._apiRequest('GET', '/search', {
          query: {
            q,
            type: 'track',
            limit: safeLimit,
            offset: safeOffset
          }
        });

        const rawItems = data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
        const results = [];
        for (const track of rawItems) {
          if (!track || !track.uri || !String(track.uri).startsWith('spotify:track:')) continue;
          const artists = Array.isArray(track.artists)
            ? track.artists.map((a) => (a && a.name ? a.name : '')).filter(Boolean).join(', ')
            : '';
          results.push({
            id: track.id || '',
            uri: track.uri,
            title: track.name || track.uri,
            artist: artists,
            album: track.album && track.album.name ? String(track.album.name) : '',
            durationMs: Number(track.duration_ms) || 0,
            explicit: Boolean(track.explicit)
          });
        }
        return results;
      }
    }

    module.exports = {
      SpotifyConnectAdapter,
      parseRetryAfterSec
    };

  };
  __modules["core/bootstrap.js"] = function (require, module, exports) {
    'use strict';

    const { PLUGIN_META } = require('../meta.js');
    const { createDiagnostics } = require('./diagnostics.js');
    const { createHostAdapter } = require('./host-adapter.js');
    const { createStorage } = require('./storage.js');
    const { createCatalogResolver } = require('./catalog-resolver.js');
    const {
      resolveActiveTheme,
      buildThemedLogoSvg
    } = require('./theme-sync.js');
    const { createSpotifyAuth } = require('../adapters/spotify-auth.js');
    const { SpotifyConnectAdapter } = require('../adapters/spotify-connect.js');
    const { createImmersionGuard, pushRecentTrackId } = require('../engine/immersion-guard.js');
    const { createAuxSelector } = require('../engine/aux-selector.js');
    const {
      getProviderLabel,
      hasUnclosedThinkingBlock,
      stripThinkingBlocks
    } = require('../engine/llm-client.js');
    const { extractBgmTag, stripBgmTagsForDisplay } = require('../engine/main-tag-selector.js');
    const { createOnboardingWizard } = require('../ui/onboarding-wizard.js');
    const { createSettingsModal } = require('../ui/settings-modal.js');
    const { createMiniPlayer } = require('../ui/mini-player.js');
    const { createMenuStatusBadgeController, tagMenuIconHtml } = require('../ui/menu-badge.js');

    function simpleTextHash(str) {
      let h = 2166136261;
      const s = String(str || '');
      for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0).toString(16);
    }

    /**
     * RisuMusic 플러그인 진입점 초기화 (Phase 2 v0.2.0)
     * - 설정 메뉴: API.registerSetting(label, callback, MENU_ICON_HTML, 'html', PLUGIN_META.menuId)
     * - 설정/마법사: 플러그인 자체 iframe document.body + API.showContainer('fullscreen') / hideContainer()
     * - 플로팅 미니 플레이어: 호스트 API.getRootDocument() + SafeElement (x- 속성 전용)
     * - 선곡 엔진: 하이브리드 3단 카탈로그 + 보조/메인 LLM 선택 + Immersion Guard 화이트리스트
     */
    async function bootstrap(options = {}) {
      const now = options.now || (() => Date.now());
      const diagnostics = createDiagnostics({ now });
      const hostAdapter = createHostAdapter(options.api, { env: options.env, diagnostics });
      const api = hostAdapter.getApi();
      if (!api) {
        return {
          ok: false,
          code: 'NO_HOST_API',
          message: 'RisuAI / PocketRisu API를 찾을 수 없습니다.'
        };
      }

      const runtimeEnv = options.env || (typeof globalThis !== 'undefined' ? globalThis : {});
      const getDocument =
        options.getDocument ||
        (() => (runtimeEnv.document ? runtimeEnv.document : typeof document !== 'undefined' ? document : null));

      const storage = createStorage(api);
      const spotifyAuth = createSpotifyAuth({ hostAdapter, storage, now });
      const spotifyConnect = new SpotifyConnectAdapter({
        hostAdapter,
        storage,
        spotifyAuth,
        diagnostics,
        now
      });
      const catalogResolver = createCatalogResolver({ hostAdapter, storage, diagnostics });
      const immersionGuard = createImmersionGuard({ storage, diagnostics });
      const auxSelector = createAuxSelector({ hostAdapter, storage, diagnostics });

      // 동일 출처 리다이렉트 콜백 자동 감지
      let autoCallbackCompleted = false;
      try {
        const href = runtimeEnv && runtimeEnv.location ? String(runtimeEnv.location.href || '') : '';
        const autoRes = await spotifyAuth.tryAutoCompletePendingCallback(href);
        if (autoRes && autoRes.completed) {
          autoCallbackCompleted = true;
          if (
            runtimeEnv.history &&
            typeof runtimeEnv.history.replaceState === 'function' &&
            runtimeEnv.location &&
            runtimeEnv.location.pathname
          ) {
            try {
              runtimeEnv.history.replaceState(null, '', runtimeEnv.location.pathname);
            } catch (_err) {
              // ignore
            }
          }
        }
      } catch (_err) {
        // ignore
      }

      let settingsModal = null;
      let onboardingWizard = null;
      let miniPlayer = null;
      const menuBadge = createMenuStatusBadgeController({
        hostAdapter,
        label: PLUGIN_META.displayName
      });
      const uiPartIds = [];
      let lastMenuLabel = '';
      let lastChatKey = '';
      let lastCharIdx = -1;
      let lastMainTagSig = '';
      let hasBodyObserver = false;
      let pollTimer = null;
      let observerTimer = null;
      let outputSettleTimer = null;
      let openingSeedTimer = null;
      let pendingOutputText = '';
      let pendingInputText = '';
      let lastObservedOutputText = '';
      let pendingOutputRetries = 0;
      let turnSelectInflight = false;
      let openingSeedInflight = false;
      let lastSettledTurnSig = '';
      const openingSeedDoneChats = new Set();
      let rootObserver = null;
      let scriptHandlersRegistered = false;
      let unloaded = false;

      async function ensureScriptHandlers() {
        if (scriptHandlersRegistered) return true;
        const [okDisplay, okInput, okOutput] = await Promise.all([
          hostAdapter.addRisuScriptHandler('display', displayHandler),
          hostAdapter.addRisuScriptHandler('input', inputHandler),
          hostAdapter.addRisuScriptHandler('output', outputHandler)
        ]);
        scriptHandlersRegistered = Boolean(okDisplay || okInput || okOutput);
        return scriptHandlersRegistered;
      }
      const OUTPUT_SETTLE_MS = Number.isFinite(Number(options.outputSettleMs))
        ? Math.max(0, Number(options.outputSettleMs))
        : 1400;

      async function isHostGenerating() {
        if (!api || typeof api.isDoingChat !== 'function') return false;
        try {
          return Boolean(await api.isDoingChat());
        } catch (_err) {
          return false;
        }
      }

      async function getActiveFirstMessage(chat) {
        try {
          const ch = await hostAdapter.getCharacter();
          if (!ch || typeof ch !== 'object') return '';
          const fmIndex = chat && Number.isFinite(Number(chat.fmIndex)) ? Number(chat.fmIndex) : -1;
          if (
            fmIndex >= 0 &&
            Array.isArray(ch.alternateGreetings) &&
            typeof ch.alternateGreetings[fmIndex] === 'string' &&
            ch.alternateGreetings[fmIndex].trim()
          ) {
            return ch.alternateGreetings[fmIndex].trim();
          }
          if (typeof ch.firstMessage === 'string' && ch.firstMessage.trim()) {
            return ch.firstMessage.trim();
          }
          if (typeof ch.first_mes === 'string' && ch.first_mes.trim()) {
            return ch.first_mes.trim();
          }
        } catch (_err) {
          // ignore
        }
        return '';
      }

      function getActiveGreetingNumber(chat) {
        if (chat && typeof chat.fmIndex === 'number' && chat.fmIndex >= 0) {
          return chat.fmIndex + 2;
        }
        return 1;
      }

      function isPluginModalOpen() {
        return Boolean(
          (settingsModal && typeof settingsModal.isOpen === 'function' && settingsModal.isOpen()) ||
            (onboardingWizard && typeof onboardingWizard.isOpen === 'function' && onboardingWizard.isOpen())
        );
      }

      async function getCurrentChatCoord() {
        const charIdx = await hostAdapter.getCurrentCharacterIndex();
        const chatIdx = charIdx >= 0 ? await hostAdapter.getCurrentChatIndex() : -1;
        const chatKey = charIdx >= 0 && chatIdx >= 0 ? `${charIdx}:${chatIdx}` : 'global';
        return { charIdx, chatIdx, chatKey };
      }

      async function getCurrentChatContext(
        latestOutputText = '',
        { includeFirstMessage = false, latestInputText = '' } = {}
      ) {
        const { charIdx, chatIdx, chatKey } = await getCurrentChatCoord();
        const chat = charIdx >= 0 && chatIdx >= 0 ? await hostAdapter.getChatFromIndex(charIdx, chatIdx) : null;
        const rawMsgs = chat && Array.isArray(chat.message) ? chat.message.slice() : [];
        let firstMessageText = '';

        if (includeFirstMessage && rawMsgs.length <= 4) {
          const firstIsChar =
            rawMsgs.length > 0 &&
            rawMsgs[0] &&
            rawMsgs[0].role !== 'user' &&
            typeof rawMsgs[0].data === 'string' &&
            rawMsgs[0].data.trim();
          if (firstIsChar) {
            firstMessageText = rawMsgs[0].data.trim();
          } else {
            firstMessageText = await getActiveFirstMessage(chat);
            if (firstMessageText) {
              rawMsgs.unshift({ role: 'char', data: firstMessageText });
            }
          }
        }

        if (latestInputText && String(latestInputText).trim()) {
          const trimmedIn = String(latestInputText).trim();
          const last = rawMsgs[rawMsgs.length - 1];
          if (!last || String(last.data || '').trim() !== trimmedIn) {
            rawMsgs.push({ role: 'user', data: trimmedIn });
          }
        }

        if (latestOutputText) {
          const last = rawMsgs[rawMsgs.length - 1];
          if (!last || String(last.data || '') !== String(latestOutputText)) {
            rawMsgs.push({ role: 'char', data: String(latestOutputText) });
          }
        }

        const turnNumber = rawMsgs.length;
        const userTurnCount = rawMsgs.filter((m) => m && m.role === 'user').length;
        const lastData = turnNumber > 0 ? String(rawMsgs[turnNumber - 1]?.data || '') : '';
        const messageSig = `${turnNumber}:${simpleTextHash(lastData)}`;
        return {
          charIdx,
          chatIdx,
          chatKey,
          chat,
          messages: rawMsgs,
          turnNumber,
          userTurnCount,
          messageSig,
          firstMessageText
        };
      }

      async function syncMiniPlayer(statusNote = '') {
        if (!miniPlayer || unloaded) return;
        const [config, conn, coord] = await Promise.all([
          storage.getConfig(),
          spotifyAuth.getConnectionStatus(),
          getCurrentChatCoord()
        ]);
        const [catalog, chatState] = await Promise.all([
          catalogResolver.resolveCurrentCatalog({ charIdx: coord.charIdx }),
          immersionGuard.getChatPlaybackState(coord.chatKey)
        ]);

        const currentTrack =
          (chatState.currentTrackId &&
            catalog.tracks.find((t) => t.id === chatState.currentTrackId)) ||
          (chatState.currentUri
            ? {
                id: chatState.currentTrackId || '',
                uri: chatState.currentUri,
                title: chatState.currentTitle || '재생 중',
                artist: chatState.currentArtist || '',
                characters: [],
                moods: []
              }
            : null);

        await miniPlayer.render({
          connected: conn.connected,
          isPlaying: chatState.isPlaying,
          locked: chatState.locked,
          currentTrack,
          catalogTracks: catalog.tracks,
          preferredDeviceName: config.preferredDeviceName || '',
          nextQueuedTitle: chatState.lastQueuedTitle || '',
          statusNote
        });
      }

      async function executeDecision({
        chatKey,
        decision,
        catalog,
        turnNumber,
        openingSeed = false,
        openingSeedUserTurn = 0,
        forceImmediate = false,
        fixedOpeningGreetingNum = 0
      }) {
        const config = await storage.getConfig();
        const { verdict, chatState } = await immersionGuard.evaluateAndRecord({
          chatKey,
          decision,
          catalogTracks: catalog.tracks,
          config,
          turnNumber
        });

        if (!verdict.execute) {
          await syncMiniPlayer(verdict.code === 'HALLUCINATION_BLOCKED' ? verdict.reason : '');
          return { ok: true, executed: false, verdict, message: verdict.reason };
        }

        const ready = await spotifyConnect.isReady();
        if (!ready) {
          const msg = 'Spotify가 아직 연결되지 않아 재생 명령을 실행하지 못했습니다.';
          await syncMiniPlayer(msg);
          return { ok: false, executed: false, verdict, message: msg };
        }

        if (verdict.action === 'pause') {
          await spotifyConnect.pause(config.preferredDeviceId || undefined);
          await immersionGuard.saveChatPlaybackState(chatKey, { isPlaying: false });
          await syncMiniPlayer('일시정지됨');
          return { ok: true, executed: true, verdict, message: '재생을 일시정지했습니다.' };
        }

        if (verdict.action === 'play' && verdict.track) {
          const track = verdict.track;
          const switchMode = config.autoSwitchMode === 'immediate' ? 'immediate' : 'queue';

          // 다곡 예약 리스트 구성: 오프닝 시드는 정확히 2곡(주곡 1 + 예비 1), 일반 모드는 설정값(autoQueueCount) 준수
          const desiredQueue = openingSeed
            ? 1
            : Math.max(0, Math.min(4, Number(config.autoQueueCount ?? 2)));
          const queueList = [];
          const usedUris = new Set([track.uri]);
          if (Array.isArray(verdict.queueTracks)) {
            for (const qt of verdict.queueTracks) {
              if (queueList.length >= desiredQueue) break;
              if (qt && qt.uri && !usedUris.has(qt.uri)) {
                usedUris.add(qt.uri);
                queueList.push(qt);
              }
            }
          }
          if (desiredQueue > 0 && queueList.length < desiredQueue && Array.isArray(catalog.tracks)) {
            const targetMoods = new Set((track.moods || []).map((m) => String(m).toLowerCase()));
            const others = catalog.tracks
              .filter((t) => t && t.uri && !usedUris.has(t.uri))
              .sort((a, b) => {
                const sa = (a.moods || []).filter((m) => targetMoods.has(String(m).toLowerCase())).length;
                const sb = (b.moods || []).filter((m) => targetMoods.has(String(m).toLowerCase())).length;
                return sb - sa;
              });
            for (const cand of others) {
              if (queueList.length >= desiredQueue) break;
              usedUris.add(cand.uri);
              queueList.push(cand);
            }
          }

          // 재생 중인 곡이 있을 때 끊지 않고 다음 곡(대기열)에 예약하는 모드 (첫 메시지 고정 BGM은 즉시 재생)
          if (switchMode === 'queue' && !forceImmediate) {
            const playerState = await spotifyConnect.getState().catch(() => null);
            const isActivelyPlaying = playerState
              ? Boolean(playerState.isPlaying)
              : Boolean(chatState && chatState.isPlaying && chatState.currentUri);

            // Spotify에서 이미 정확히 이 곡이 재생 중이라면 중복 예약·재시작 없이 동기화만 수행
            if (!openingSeed && playerState && playerState.isPlaying && playerState.trackUri && playerState.trackUri === track.uri) {
              const prevSt = await immersionGuard.getChatPlaybackState(chatKey);
              await immersionGuard.saveChatPlaybackState(chatKey, {
                currentTrackId: track.id,
                currentUri: track.uri,
                currentTitle: track.title,
                currentArtist: track.artist || '',
                isPlaying: true,
                lastQueuedTrackId: '',
                lastQueuedUri: '',
                lastQueuedTitle: '',
                recentTrackIds: pushRecentTrackId(prevSt.recentTrackIds, track.id)
              });
              await syncMiniPlayer('');
              return {
                ok: true,
                executed: false,
                verdict,
                track,
                message: '이미 Spotify에서 재생 중인 곡이므로 유지합니다.'
              };
            }

            if (isActivelyPlaying) {
              const targetDeviceId = (playerState && playerState.deviceId) || config.preferredDeviceId || undefined;
              const tracksToEnqueue = openingSeed && queueList[0] ? [track, queueList[0]] : [track];
              const enqueuedTracks = [];
              try {
                await spotifyConnect.enqueue(tracksToEnqueue[0], targetDeviceId);
                enqueuedTracks.push(tracksToEnqueue[0]);
              } catch (err) {
                if (!err || err.code !== 'NO_ACTIVE_DEVICE') {
                  throw err;
                }
                // 활성 기기 없음(404)이면 아래 즉시 재생 + 기기 자동 복구 경로로 자연 폴백
              }

              if (enqueuedTracks.length > 0) {
                if (tracksToEnqueue.length > 1) {
                  try {
                    await spotifyConnect.enqueue(tracksToEnqueue[1], targetDeviceId);
                    enqueuedTracks.push(tracksToEnqueue[1]);
                  } catch (_err2) {
                    // 2번째 곡 예약 실패 시 1번째 곡 예약 성공은 유지
                  }
                }

                // 한 곡 반복(track)이 켜져 있으면 대기열 다음 곡으로 넘어가지 않으므로 반복을 해제
                if (!playerState || playerState.repeatState === 'track') {
                  await spotifyConnect.setRepeatState('off', targetDeviceId).catch(() => {});
                }

                const prevState = await immersionGuard.getChatPlaybackState(chatKey);
                let nextRecentIds = prevState.recentTrackIds;
                for (const et of enqueuedTracks) {
                  nextRecentIds = pushRecentTrackId(nextRecentIds, et.id);
                }
                const lastEnq = enqueuedTracks[enqueuedTracks.length - 1];
                const queuedDisplayTitle =
                  enqueuedTracks.length > 1 ? `${enqueuedTracks[0].title} 외 1곡` : enqueuedTracks[0].title;
                const statePatch = {
                  isPlaying: true,
                  lastSwitchTurn: turnNumber,
                  lastQueuedTrackId: lastEnq.id,
                  lastQueuedUri: lastEnq.uri,
                  lastQueuedTitle: queuedDisplayTitle,
                  recentTrackIds: nextRecentIds
                };
                if (openingSeed) {
                  statePatch.firstMsgSeeded = true;
                  statePatch.openingSeedUserTurn = openingSeedUserTurn;
                }
                if (playerState && playerState.trackUri && playerState.trackUri !== prevState.currentUri) {
                  const matchedPlaying = (catalog.tracks || []).find((t) => t && t.uri === playerState.trackUri);
                  statePatch.currentTrackId = matchedPlaying ? matchedPlaying.id : '';
                  statePatch.currentUri = playerState.trackUri;
                  statePatch.currentTitle = matchedPlaying ? matchedPlaying.title : (playerState.trackName || prevState.currentTitle);
                  statePatch.currentArtist = matchedPlaying ? (matchedPlaying.artist || '') : (playerState.artistName || prevState.currentArtist);
                }
                await immersionGuard.saveChatPlaybackState(chatKey, statePatch);

                if (miniPlayer) {
                  if (openingSeed) {
                    await miniPlayer.showToast(
                      `첫 메시지 오프닝 ${enqueuedTracks.length}곡 예약`,
                      enqueuedTracks.length > 1
                        ? `${enqueuedTracks[0].title} → ${enqueuedTracks[1].title}`
                        : `${enqueuedTracks[0].title} (현재 곡 종료 후 재생)`
                    );
                  } else {
                    await miniPlayer.showToast(
                      `다음 곡 예약: ${track.title}`,
                      `${track.artist || verdict.reason || '현재 곡 종료 후 재생'}`
                    );
                  }
                  await miniPlayer.render({ queuedCount: enqueuedTracks.length, nextQueuedTitle: queuedDisplayTitle });
                }
                await syncMiniPlayer('');
                return {
                  ok: true,
                  executed: true,
                  queued: true,
                  openingSeed,
                  verdict,
                  track,
                  queueTracks: enqueuedTracks.slice(1),
                  message: openingSeed
                    ? `⏭ 첫 메시지 오프닝 ${enqueuedTracks.length}곡 예약: ${enqueuedTracks.map((t) => t.title).join(' → ')}`
                    : `⏭ 다음 곡 예약: ${track.title} (현재 곡 종료 후 재생)`
                };
              }
            }
          }

          const usePlaylistShuffle = Boolean(
            config.playlistShuffleContinue &&
              catalog.playbackContextUri &&
              String(catalog.playbackContextUri).startsWith('spotify:playlist:')
          );

          try {
            await spotifyConnect.play(track, {
              deviceId: config.preferredDeviceId || undefined,
              queueUris: usePlaylistShuffle ? [] : queueList.map((t) => t.uri),
              contextUri: usePlaylistShuffle ? catalog.playbackContextUri : undefined,
              shuffle: usePlaylistShuffle,
              // 오프닝 2곡 시드 시 1곡 반복(track) 대신 context/off로 2곡이 자연스럽게 이어지도록 설정
              repeat: usePlaylistShuffle ? false : config.defaultRepeat !== false,
              repeatState: openingSeed
                ? usePlaylistShuffle
                  ? 'off'
                  : config.defaultRepeat !== false
                    ? queueList.length > 0
                      ? 'context'
                      : 'track'
                    : 'off'
                : undefined
            });
          } catch (err) {
            if (err && err.code === 'NO_ACTIVE_DEVICE' && miniPlayer) {
              await miniPlayer.openDevicesDrawer('활성 기기가 없습니다. 아래에서 Spotify 기기를 선택해 주세요.');
            }
            throw err;
          }

          const prevState = await immersionGuard.getChatPlaybackState(chatKey);
          let nextRecentIds = pushRecentTrackId(prevState.recentTrackIds, track.id);
          if (openingSeed && queueList[0]) {
            nextRecentIds = pushRecentTrackId(nextRecentIds, queueList[0].id);
          }
          const nextQueuedTitle = openingSeed && queueList[0] ? queueList[0].title : '';
          const playStatePatch = {
            currentTrackId: track.id,
            currentUri: track.uri,
            currentTitle: track.title,
            currentArtist: track.artist || '',
            isPlaying: true,
            lastSwitchTurn: turnNumber,
            lastQueuedTrackId: openingSeed && queueList[0] ? queueList[0].id : '',
            lastQueuedUri: openingSeed && queueList[0] ? queueList[0].uri : '',
            lastQueuedTitle: nextQueuedTitle,
            recentTrackIds: nextRecentIds
          };
          if (openingSeed) {
            playStatePatch.firstMsgSeeded = true;
            playStatePatch.openingSeedUserTurn = openingSeedUserTurn;
          }
          await immersionGuard.saveChatPlaybackState(chatKey, playStatePatch);
          const qSuffix = usePlaylistShuffle
            ? ' (플리 셔플 이어듣기)'
            : queueList.length > 0
              ? ` (+${queueList.length}곡 예약)`
              : '';
          if (miniPlayer) {
            if (fixedOpeningGreetingNum > 0) {
              await miniPlayer.showToast(
                `첫 메시지 #${fixedOpeningGreetingNum} 고정 BGM`,
                queueList[0] ? `${track.title} → ${queueList[0].title}` : track.title
              );
            } else if (openingSeed) {
              await miniPlayer.showToast(
                '첫 메시지 오프닝 시작',
                queueList[0] ? `${track.title} → ${queueList[0].title}` : track.title
              );
            } else {
              await miniPlayer.showToast(track.title, `${track.artist || verdict.reason || 'BGM 전환'}${qSuffix}`);
            }
          }
          await miniPlayer.render({ queuedCount: queueList.length, nextQueuedTitle });
          await syncMiniPlayer('');
          return {
            ok: true,
            executed: true,
            openingSeed,
            verdict,
            track,
            queueTracks: queueList,
            message:
              fixedOpeningGreetingNum > 0
                ? `♪ 첫 메시지 #${fixedOpeningGreetingNum} 고정 BGM 재생: ${track.title}${queueList[0] ? ` (+다음 곡: ${queueList[0].title})` : ''}`
                : openingSeed
                  ? `♪ 첫 메시지 오프닝 시작: ${track.title}${queueList[0] ? ` (+다음 곡: ${queueList[0].title})` : ''}`
                  : `♪ ${track.title} 재생 시작${qSuffix} (${verdict.reason || '자동 선곡'})`
          };
        }

        return { ok: true, executed: false, verdict, message: verdict.reason };
      }

      async function runAutoSelectNow({ force = false, latestOutputText = '' } = {}) {
        const config = await storage.getConfig();
        const ctx = await getCurrentChatContext(latestOutputText, { includeFirstMessage: true });
        const catalog = await catalogResolver.resolveCurrentCatalog({
          charIdx: ctx.charIdx,
          chat: ctx.chat
        });

        if (catalog.tracks.length === 0) {
          const msg = '현재 봇에 등록된 BGM 카탈로그가 없습니다. 설정에서 내 플레이리스트를 연결하거나 로어북 카탈로그를 추가해 주세요.';
          await syncMiniPlayer(msg);
          return { ok: false, skipped: true, message: msg };
        }

        const chatState = await immersionGuard.getChatPlaybackState(ctx.chatKey);
        const currentTrack =
          catalog.tracks.find((t) => t.id === chatState.currentTrackId) ||
          (chatState.currentUri
            ? { id: chatState.currentTrackId, title: chatState.currentTitle, uri: chatState.currentUri }
            : null);

        const auxRes = await auxSelector.selectTrack({
          chatKey: ctx.chatKey,
          messageSig: ctx.messageSig,
          recentMessages: ctx.messages,
          currentTrack,
          recentTrackIds: chatState.recentTrackIds,
          catalogTracks: catalog.tracks,
          activePersona: catalog.activePersona,
          force
        });

        if (auxRes.skipped) {
          return { ok: true, skipped: true, message: auxRes.decision.reason };
        }
        if (auxRes.error) {
          const errMsg = diagnostics.formatErrorForUser(auxRes.error, '보조 AI 선곡 실패');
          await syncMiniPlayer(errMsg);
          return { ok: false, skipped: false, message: errMsg };
        }

        return executeDecision({
          chatKey: ctx.chatKey,
          decision: auxRes.decision,
          catalog,
          turnNumber: force ? ctx.turnNumber + config.cooldownTurns + 1 : ctx.turnNumber
        });
      }

      async function handleAiOutputAsync(outputText) {
        if (unloaded) return;
        try {
          const config = await storage.getConfig();
          if (config.selectionMode === 'manual') return;

          if (config.selectionMode === 'main') {
            const decision = extractBgmTag(outputText);
            if (!decision) return;
            const ctx = await getCurrentChatContext(outputText);
            const tagSig = `${ctx.chatKey}::${ctx.messageSig}::${decision.action}:${decision.trackId}`;
            if (tagSig === lastMainTagSig) return;
            lastMainTagSig = tagSig;
            const catalog = await catalogResolver.resolveCurrentCatalog();
            await executeDecision({
              chatKey: ctx.chatKey,
              decision,
              catalog,
              turnNumber: ctx.turnNumber
            });
            return;
          }

          if (config.selectionMode === 'aux') {
            const ctx = await getCurrentChatContext(outputText);
            const chatState = await immersionGuard.getChatPlaybackState(ctx.chatKey);
            if (
              chatState.firstMsgSeeded &&
              chatState.openingSeedUserTurn > 0 &&
              ctx.userTurnCount <= chatState.openingSeedUserTurn
            ) {
              await immersionGuard.saveChatPlaybackState(ctx.chatKey, { openingSeedUserTurn: 0 });
              return;
            }
            await runAutoSelectNow({ force: false, latestOutputText: outputText });
          }
        } catch (err) {
          diagnostics.recordError('output', err, 'OUTPUT_HOOK_ERR');
          await syncMiniPlayer(diagnostics.formatErrorForUser(err, '자동 선곡 오류'));
        }
      }

      async function flushPendingOutputSelection() {
        outputSettleTimer = null;
        if (unloaded) return;
        if (turnSelectInflight) {
          if (pendingOutputRetries < 15) {
            pendingOutputRetries += 1;
            outputSettleTimer = setTimeout(() => {
              flushPendingOutputSelection().catch(() => {});
            }, 600);
          }
          return;
        }

        try {
          if (OUTPUT_SETTLE_MS > 0 && (await isHostGenerating()) && pendingOutputRetries < 15) {
            pendingOutputRetries += 1;
            outputSettleTimer = setTimeout(() => {
              flushPendingOutputSelection().catch(() => {});
            }, 900);
            return;
          }

          const ctx = await getCurrentChatContext();
          const lastMsg = ctx.messages[ctx.messages.length - 1];
          const storedCharText =
            lastMsg && lastMsg.role !== 'user' && typeof lastMsg.data === 'string' && lastMsg.data.trim()
              ? lastMsg.data
              : '';
          const candidateText = storedCharText || pendingOutputText;
          if (!candidateText || !candidateText.trim()) return;

          // 아직 <Thoughts>/<think>/<thinking> 추론 블록이 닫히지 않았거나 실제 본문이 없으면 대기
          const narrativeText = stripThinkingBlocks(candidateText);
          if ((hasUnclosedThinkingBlock(candidateText) || !narrativeText) && pendingOutputRetries < 15) {
            pendingOutputRetries += 1;
            lastObservedOutputText = candidateText;
            outputSettleTimer = setTimeout(() => {
              flushPendingOutputSelection().catch(() => {});
            }, OUTPUT_SETTLE_MS > 0 ? 1000 : 10);
            return;
          }

          // 스트리밍 완료 안정성 확인: 직전 관찰 시점보다 텍스트가 계속 변하고 있으면 1회 더 대기
          if (OUTPUT_SETTLE_MS > 0 && candidateText !== lastObservedOutputText && pendingOutputRetries < 6) {
            lastObservedOutputText = candidateText;
            pendingOutputRetries += 1;
            outputSettleTimer = setTimeout(() => {
              flushPendingOutputSelection().catch(() => {});
            }, 800);
            return;
          }

          const settledSig = `${ctx.chatKey}::${ctx.turnNumber}::${simpleTextHash(narrativeText)}`;
          if (settledSig === lastSettledTurnSig) {
            pendingOutputRetries = 0;
            return;
          }

          turnSelectInflight = true;
          pendingOutputRetries = 0;
          lastObservedOutputText = candidateText;
          try {
            await handleAiOutputAsync(candidateText);
            lastSettledTurnSig = settledSig;
          } finally {
            turnSelectInflight = false;
          }
        } catch (err) {
          diagnostics.recordError('output', err, 'OUTPUT_SETTLE_ERR');
        }
      }

      function scheduleOutputSelection(content) {
        if (unloaded) return;
        if (typeof content === 'string' && content.trim()) {
          pendingOutputText = content;
        }
        if (outputSettleTimer) {
          clearTimeout(outputSettleTimer);
          outputSettleTimer = null;
        }
        pendingOutputRetries = 0;
        if (OUTPUT_SETTLE_MS === 0) {
          Promise.resolve()
            .then(() => flushPendingOutputSelection())
            .catch(() => {});
          return;
        }
        outputSettleTimer = setTimeout(() => {
          flushPendingOutputSelection().catch(() => {});
        }, OUTPUT_SETTLE_MS);
      }

      async function flushOpeningSeed() {
        openingSeedTimer = null;
        if (unloaded || openingSeedInflight || turnSelectInflight) return;
        try {
          const config = await storage.getConfig();
          if (config.selectionMode === 'manual') return;

          const baseCtx = await getCurrentChatContext('');
          if (openingSeedDoneChats.has(baseCtx.chatKey)) return;

          const chatState = await immersionGuard.getChatPlaybackState(baseCtx.chatKey);
          if (chatState.firstMsgSeeded || chatState.locked) {
            openingSeedDoneChats.add(baseCtx.chatKey);
            return;
          }

          const rawMsgs = baseCtx.messages || [];
          const userCount = rawMsgs.filter((m) => m && m.role === 'user').length;
          const charCount = rawMsgs.filter((m) => m && m.role !== 'user').length;
          const trimmedIn = String(pendingInputText || '').trim();
          const lastData = rawMsgs.length > 0 ? String(rawMsgs[rawMsgs.length - 1]?.data || '').trim() : '';
          const effectiveUserTurn =
            trimmedIn && trimmedIn !== lastData ? userCount + 1 : Math.max(1, userCount);

          // 첫 메시지 직후 1~2턴 입력 시에만 오프닝 재생/예약 수행
          if (effectiveUserTurn > 2 || charCount > 2) return;

          const ready = await spotifyConnect.isReady();
          if (!ready) return;

          const catalog = await catalogResolver.resolveCurrentCatalog({
            charIdx: baseCtx.charIdx,
            chat: baseCtx.chat
          });
          if (!catalog.tracks || catalog.tracks.length === 0) return;

          // 1순위: 첫 메시지 번호별 고정 BGM 지정이 있으면 AI 호출 없이 즉시 재생
          const activeGreetingNum = getActiveGreetingNumber(baseCtx.chat);
          const matchedFixed = catalog.tracks
            .filter((t) => Array.isArray(t.firstMessages) && t.firstMessages.includes(activeGreetingNum))
            .sort((a, b) => Number(Boolean(b.personaMatched)) - Number(Boolean(a.personaMatched)));

          if (matchedFixed.length > 0) {
            openingSeedInflight = true;
            turnSelectInflight = true;
            try {
              const primary = matchedFixed[0];
              const queueTrackIds = matchedFixed.slice(1, 3).map((t) => t.id);
              const res = await executeDecision({
                chatKey: baseCtx.chatKey,
                decision: {
                  action: 'play',
                  trackId: primary.id,
                  queueTrackIds,
                  reason: `첫 메시지 #${activeGreetingNum} 고정 BGM`
                },
                catalog,
                turnNumber: effectiveUserTurn,
                openingSeed: true,
                openingSeedUserTurn: effectiveUserTurn,
                forceImmediate: true,
                fixedOpeningGreetingNum: activeGreetingNum
              });
              if (res && res.ok && res.executed) {
                openingSeedDoneChats.add(baseCtx.chatKey);
              }
            } finally {
              openingSeedInflight = false;
              turnSelectInflight = false;
            }
            return;
          }

          // 2순위: 고정 BGM이 없으면 기존 보조 LLM 기반 첫 메시지 오프닝 2곡 자동 예약 폴백
          if (config.selectionMode !== 'aux' || config.firstMessageAutoSeed === false) return;

          const ctx = await getCurrentChatContext('', {
            includeFirstMessage: true,
            latestInputText: trimmedIn
          });
          if (!ctx.messages || ctx.messages.length === 0) return;

          openingSeedInflight = true;
          turnSelectInflight = true;
          try {
            const auxRes = await auxSelector.selectTrack({
              chatKey: ctx.chatKey,
              messageSig: `opening:${ctx.messageSig}`,
              recentMessages: ctx.messages,
              currentTrack: null,
              recentTrackIds: chatState.recentTrackIds,
              catalogTracks: catalog.tracks,
              activePersona: catalog.activePersona,
              force: true
            });
            if (auxRes && !auxRes.error && !auxRes.skipped && auxRes.decision) {
              const res = await executeDecision({
                chatKey: ctx.chatKey,
                decision: auxRes.decision,
                catalog,
                turnNumber: ctx.turnNumber,
                openingSeed: true,
                openingSeedUserTurn: effectiveUserTurn
              });
              if (res && res.ok && res.executed) {
                openingSeedDoneChats.add(ctx.chatKey);
              }
            }
          } finally {
            openingSeedInflight = false;
            turnSelectInflight = false;
          }
        } catch (err) {
          diagnostics.recordError('input', err, 'OPENING_SEED_ERR');
        }
      }

      function scheduleOpeningSeed(content) {
        if (unloaded) return;
        if (typeof content === 'string' && content.trim()) {
          pendingInputText = content.trim();
        }
        if (openingSeedTimer) {
          clearTimeout(openingSeedTimer);
          openingSeedTimer = null;
        }
        if (OUTPUT_SETTLE_MS === 0) {
          Promise.resolve()
            .then(() => flushOpeningSeed())
            .catch(() => {});
          return;
        }
        openingSeedTimer = setTimeout(() => {
          flushOpeningSeed().catch(() => {});
        }, 150);
      }

      // RisuAI 스크립트 핸들러: display(숨김 태그 제거), input(첫 메시지 1~2턴 오프닝 2곡 즉시 예약), output(생성 완료 안정화 후 1회 선곡 트리거)
      const displayHandler = (content) => {
        try {
          return stripBgmTagsForDisplay(content);
        } catch (_err) {
          return content;
        }
      };

      const inputHandler = (content) => {
        if (typeof content === 'string' && content.trim()) {
          scheduleOpeningSeed(content);
        }
        return content;
      };

      const outputHandler = (content) => {
        if (typeof content === 'string' && content.trim()) {
          scheduleOutputSelection(content);
        }
        return content;
      };

      async function openPrimaryUi() {
        try {
          const config = await storage.getConfig();
          const conn = await spotifyAuth.getConnectionStatus();
          if (!config.onboardingCompleted && !conn.connected) {
            await onboardingWizard.open(conn.hasClientId ? 2 : 1);
          } else {
            await settingsModal.open(null, { tab: 'general' });
          }
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error('[RisuMusic] 설정 창 열기 오류:', err);
          }
          const d = getDocument();
          if (d && d.body) {
            d.body.innerHTML = `<div style="padding:20px;background:#0E1312;color:#EAF2EE;font-family:sans-serif;min-height:100vh;">
              <h2 style="margin:0 0 8px;">RisuMusic 설정 창 열기 오류</h2>
              <p style="color:#F9C4C4;">${String(err && err.message ? err.message : err)}</p>
              <button type="button" id="rm-err-close" style="min-height:44px;padding:10px 16px;border-radius:10px;border:1px solid #2D3A36;background:#212A27;color:#EAF2EE;cursor:pointer;">닫기</button>
            </div>`;
            const btn = d.getElementById('rm-err-close');
            if (btn) btn.onclick = () => hostAdapter.hideContainer();
            await hostAdapter.showContainer('fullscreen');
          }
        }
      }

      async function refreshMenuLabel() {
        const conn = await spotifyAuth.getConnectionStatus();
        const cfg = await storage.getConfig();
        const activeTheme = resolveActiveTheme(cfg);
        const label = PLUGIN_META.displayName;
        const statusKey = conn.connected ? 'connected' : 'needed';
        const iconHtml = tagMenuIconHtml(buildThemedLogoSvg(activeTheme, 18));
        const menuSig = `${label}::${activeTheme.id}`;
        let registered = Boolean(lastMenuLabel);
        if (menuSig !== lastMenuLabel) {
          const handle = await hostAdapter.registerSetting(
            label,
            openPrimaryUi,
            iconHtml,
            'html',
            PLUGIN_META.menuId
          );
          if (handle) {
            lastMenuLabel = menuSig;
            registered = true;
            if (handle.id && !uiPartIds.includes(handle.id)) {
              uiPartIds.push(handle.id);
            }
          }
        }
        menuBadge.setStatus(statusKey, label);
        await menuBadge.sync();
        menuBadge.scheduleSync();
        return registered;
      }

      miniPlayer = createMiniPlayer({
        hostAdapter,
        storage,
        onTogglePlayPause: async () => {
          try {
            const config = await storage.getConfig();
            const ctx = await getCurrentChatContext();
            const st = await immersionGuard.getChatPlaybackState(ctx.chatKey);
            if (st.isPlaying) {
              await spotifyConnect.pause(config.preferredDeviceId || undefined);
              await immersionGuard.saveChatPlaybackState(ctx.chatKey, { isPlaying: false });
            } else if (st.currentUri) {
              await spotifyConnect.resume(config.preferredDeviceId || undefined);
              await immersionGuard.saveChatPlaybackState(ctx.chatKey, { isPlaying: true });
            } else {
              const catalog = await catalogResolver.resolveCurrentCatalog();
              if (catalog.tracks[0]) {
                await spotifyConnect.play(catalog.tracks[0], {
                  deviceId: config.preferredDeviceId || undefined,
                  repeat: catalog.tracks[0].repeat
                });
                const prevSt = await immersionGuard.getChatPlaybackState(ctx.chatKey);
                await immersionGuard.saveChatPlaybackState(ctx.chatKey, {
                  currentTrackId: catalog.tracks[0].id,
                  currentUri: catalog.tracks[0].uri,
                  currentTitle: catalog.tracks[0].title,
                  currentArtist: catalog.tracks[0].artist || '',
                  isPlaying: true,
                  lastSwitchTurn: ctx.turnNumber,
                  lastQueuedTrackId: '',
                  lastQueuedUri: '',
                  lastQueuedTitle: '',
                  recentTrackIds: pushRecentTrackId(prevSt.recentTrackIds, catalog.tracks[0].id)
                });
              } else {
                await syncMiniPlayer('재생할 곡이 없습니다. 설정에서 플레이리스트를 연결해 주세요.');
                return;
              }
            }
            await syncMiniPlayer('');
          } catch (err) {
            await syncMiniPlayer(diagnostics.formatErrorForUser(err, '재생 제어 실패'));
          }
        },
        onToggleLock: async () => {
          const ctx = await getCurrentChatContext();
          const st = await immersionGuard.getChatPlaybackState(ctx.chatKey);
          const nextLock = !st.locked;
          await immersionGuard.saveChatPlaybackState(ctx.chatKey, { locked: nextLock });
          await syncMiniPlayer(nextLock ? '현재 곡을 고정했습니다.' : '곡 고정을 해제했습니다.');
        },
        onSelectTrack: async (track) => {
          try {
            const config = await storage.getConfig();
            const ctx = await getCurrentChatContext();
            const catalog = await catalogResolver.resolveCurrentCatalog();
            const extraUris = (catalog.tracks || [])
              .filter((t) => t && t.uri && t.uri !== track.uri)
              .slice(0, Math.max(0, Math.min(4, Number(config.autoQueueCount ?? 2))))
              .map((t) => t.uri);
            const usePlaylistShuffle = Boolean(
              config.playlistShuffleContinue &&
                catalog.playbackContextUri &&
                String(catalog.playbackContextUri).startsWith('spotify:playlist:')
            );
            await spotifyConnect.play(track, {
              deviceId: config.preferredDeviceId || undefined,
              queueUris: usePlaylistShuffle ? [] : extraUris,
              contextUri: usePlaylistShuffle ? catalog.playbackContextUri : undefined,
              shuffle: usePlaylistShuffle,
              repeat: usePlaylistShuffle ? false : config.defaultRepeat !== false
            });
            const prevManualSt = await immersionGuard.getChatPlaybackState(ctx.chatKey);
            await immersionGuard.saveChatPlaybackState(ctx.chatKey, {
              currentTrackId: track.id,
              currentUri: track.uri,
              currentTitle: track.title,
              currentArtist: track.artist || '',
              isPlaying: true,
              lastSwitchTurn: ctx.turnNumber,
              lastQueuedTrackId: '',
              lastQueuedUri: '',
              lastQueuedTitle: '',
              recentTrackIds: pushRecentTrackId(prevManualSt.recentTrackIds, track.id)
            });
            await miniPlayer.showToast(track.title, track.artist || '수동 선택');
            await miniPlayer.render({ queuedCount: extraUris.length, nextQueuedTitle: '' });
            await syncMiniPlayer('');
          } catch (err) {
            if (err && err.code === 'NO_ACTIVE_DEVICE') {
              await miniPlayer.openDevicesDrawer('활성 기기가 없습니다. 아래에서 Spotify 기기를 선택해 주세요.');
            } else {
              await syncMiniPlayer(diagnostics.formatErrorForUser(err, '트랙 재생 실패'));
            }
          }
        },
        onRefreshDevices: async () => {
          try {
            return await spotifyConnect.getDevices();
          } catch (err) {
            await syncMiniPlayer(diagnostics.formatErrorForUser(err, '기기 조회 실패'));
            return [];
          }
        },
        onSelectDevice: async (dev) => {
          await storage.setConfig({
            preferredDeviceId: dev.id,
            preferredDeviceName: dev.name
          });
          try {
            await spotifyConnect.transferPlayback(dev.id, false);
          } catch (_err) {
            // 대기 중인 기기는 다음 play 시 device_id로 즉시 활성화됨
          }
          await syncMiniPlayer(`기기 선택 완료: ${dev.name}`);
        },
        onSelectLlmModel: async (providerId) => {
          await storage.setConfig({ autoSelectModel: providerId });
          await syncMiniPlayer(`AI 선곡 모델 변경: ${getProviderLabel(providerId, { short: true })}`);
        },
        onAutoSelectNow: async () => {
          await syncMiniPlayer('장면에 맞는 배경음악 분석 중...');
          const res = await runAutoSelectNow({ force: true });
          await syncMiniPlayer(res.message || '');
        },
        onOpenCreator: async () => {
          await settingsModal.open(null, { tab: 'creator' });
        },
        onOpenAdvanced: async () => {
          await settingsModal.open(null, { tab: 'advanced' });
        },
        onOpenSettings: async () => {
          await openPrimaryUi();
        }
      });

      onboardingWizard = createOnboardingWizard({
        hostAdapter,
        storage,
        spotifyAuth,
        spotifyConnect,
        diagnostics,
        getDocument,
        onAuthChanged: async () => {
          await refreshMenuLabel();
          await syncMiniPlayer('');
        },
        onComplete: async () => {
          await refreshMenuLabel();
          await syncMiniPlayer('');
          await settingsModal.open({
            type: 'ok',
            message: '초기 설정이 완료되었습니다. 아래에서 플레이리스트 연결 및 자동 선곡을 제어할 수 있습니다.'
          });
        },
        onOpenChange: (isOpen) => {
          if (!isOpen && !unloaded) menuBadge.scheduleSync();
        }
      });

      settingsModal = createSettingsModal({
        hostAdapter,
        storage,
        spotifyAuth,
        spotifyConnect,
        catalogResolver,
        diagnostics,
        getDocument,
        onAuthChanged: async () => {
          await refreshMenuLabel();
          await syncMiniPlayer('');
        },
        onConfigChanged: async () => {
          await refreshMenuLabel();
          await syncMiniPlayer('');
        },
        onRunAutoSelect: runAutoSelectNow,
        onOpenWizard: async (step) => {
          await onboardingWizard.open(step || 1);
        },
        onRequestPermissions: async ({ forceHide = true } = {}) => {
          const currentCfg = await storage.getConfig();
          return hostAdapter.requestAllPermissions('권한 4종 사전 확인', {
            requireDbWrite: false,
            forceHide,
            registerHandlers: true,
            registerScriptHandlers: ensureScriptHandlers,
            hostOverride: currentCfg.hostOverride
          });
        },
        onOpenChange: (isOpen) => {
          if (!isOpen && !unloaded) menuBadge.scheduleSync();
        }
      });

      if (typeof hostAdapter.setContainerLifecycle === 'function') {
        hostAdapter.setContainerLifecycle({
          isContainerOpen: isPluginModalOpen,
          isUnloaded: () => unloaded
        });
      }

      const settingRegistered = await refreshMenuLabel();
      const cfgInit = await storage.getConfig();
      const initPerms =
        typeof hostAdapter.requestAllPermissions === 'function'
          ? await hostAdapter.requestAllPermissions('초기 설치 · 업데이트 권한 확인', {
              requireDbWrite: false,
              registerHandlers: true,
              registerScriptHandlers: ensureScriptHandlers,
              hostOverride: cfgInit.hostOverride
            })
          : null;
      await ensureScriptHandlers();
      await hostAdapter.addRisuChatListener('input', async (ev) => {
        const txt = typeof ev === 'string' ? ev : ev && typeof ev.data === 'string' ? ev.data : '';
        scheduleOpeningSeed(txt);
      });
      await hostAdapter.addRisuChatListener('output', async () => {
        const ctx = await getCurrentChatContext();
        const lastMsg = ctx.messages[ctx.messages.length - 1];
        if (lastMsg && lastMsg.role !== 'user' && lastMsg.data) {
          scheduleOutputSelection(String(lastMsg.data));
        }
      });

      // 초기 미니 플레이어 마운트 & RisuAI 설정창 열림 감지 (ARCHEIA Zero-Flicker 패턴 · 얕은 옵저버)
      const initialCoord = await getCurrentChatCoord();
      lastCharIdx = initialCoord.charIdx;
      lastChatKey = initialCoord.chatKey;
      await syncMiniPlayer('');
      try {
        const rootDoc = await hostAdapter.getRootDocument();
        const bodyEl = rootDoc ? await rootDoc.querySelector('body') : null;
        if (bodyEl) {
          rootObserver = await hostAdapter.createMutationObserver(() => {
            if (unloaded || isPluginModalOpen() || (miniPlayer && (miniPlayer.isMutatingDom() || miniPlayer.isDragging()))) {
              return;
            }
            menuBadge.scheduleSync();
            if (observerTimer) clearTimeout(observerTimer);
            observerTimer = setTimeout(() => {
              if (!unloaded && !isPluginModalOpen() && miniPlayer && !miniPlayer.isDragging()) {
                miniPlayer.refreshSettingsVisibility({ checkDockAttr: true }).catch(() => {});
              }
            }, 120);
          });
          if (rootObserver && typeof rootObserver.observe === 'function') {
            await rootObserver.observe(bodyEl, {
              childList: true,
              attributes: true,
              attributeFilter: ['x-dock-hide']
            });
            hasBodyObserver = true;
          }
        }
      } catch (_err) {
        // ignore
      }

      // 채팅방 전환 감지 (경량 4초 간격 · 좌표 전용 IPC · 모달/백그라운드 탭 시 0 IPC 일시정지)
      if (!options.disablePolling && typeof setInterval === 'function') {
        pollTimer = setInterval(async () => {
          if (unloaded || isPluginModalOpen()) return;
          const d = getDocument();
          if (d && d.hidden) return;
          try {
            const coord = await getCurrentChatCoord();
            if (coord.charIdx !== lastCharIdx) {
              lastCharIdx = coord.charIdx;
              if (typeof catalogResolver.invalidateTier1Cache === 'function') {
                catalogResolver.invalidateTier1Cache();
              }
            }
            if (coord.chatKey !== lastChatKey) {
              lastChatKey = coord.chatKey;
              const config = await storage.getConfig();
              if (config.autoResumeOnChatSwitch) {
                const st = await immersionGuard.getChatPlaybackState(coord.chatKey);
                if (st.currentUri && (await spotifyConnect.isReady())) {
                  await spotifyConnect.play(st.currentUri, {
                    deviceId: config.preferredDeviceId || undefined,
                    repeat: config.defaultRepeat
                  }).catch(() => {});
                }
              }
              await syncMiniPlayer('');
            } else if (miniPlayer && !miniPlayer.isDragging()) {
              await miniPlayer.refreshSettingsVisibility({ checkDockAttr: !hasBodyObserver });
              if (miniPlayer.isHostSettingsVisible()) {
                menuBadge.sync().catch(() => {});
              } else {
                const cfgForMenu = await storage.getConfig();
                if (!cfgForMenu.showMiniPlayer) {
                  menuBadge.sync().catch(() => {});
                }
              }
            }
          } catch (_err) {
            // ignore
          }
        }, 4000);
      }

      const doc = getDocument();
      const onKeyDown = async (ev) => {
        if (ev && String(ev.key || '').toLowerCase() === 'escape') {
          if (settingsModal && typeof settingsModal.isChangelogOpen === 'function' && settingsModal.isChangelogOpen()) {
            await settingsModal.closeChangelog();
          } else if (settingsModal && typeof settingsModal.isOpen === 'function' && settingsModal.isOpen()) {
            await settingsModal.close();
          } else if (onboardingWizard && typeof onboardingWizard.isOpen === 'function' && onboardingWizard.isOpen()) {
            await onboardingWizard.close();
          } else {
            await hostAdapter.hideContainer();
          }
        }
      };
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', onKeyDown);
      }

      async function cleanup() {
        unloaded = true;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (observerTimer) {
          clearTimeout(observerTimer);
          observerTimer = null;
        }
        if (outputSettleTimer) {
          clearTimeout(outputSettleTimer);
          outputSettleTimer = null;
        }
        if (openingSeedTimer) {
          clearTimeout(openingSeedTimer);
          openingSeedTimer = null;
        }
        pendingOutputText = '';
        pendingInputText = '';
        lastObservedOutputText = '';
        pendingOutputRetries = 0;
        if (rootObserver && typeof rootObserver.disconnect === 'function') {
          try {
            await rootObserver.disconnect();
          } catch (_err) {
            // ignore
          }
          rootObserver = null;
        }
        if (doc && typeof doc.removeEventListener === 'function') {
          try {
            doc.removeEventListener('keydown', onKeyDown);
          } catch (_err) {
            // ignore
          }
        }
        await hostAdapter.removeRisuScriptHandler('display', displayHandler);
        await hostAdapter.removeRisuScriptHandler('input', inputHandler);
        await hostAdapter.removeRisuScriptHandler('output', outputHandler);
        scriptHandlersRegistered = false;
        if (typeof hostAdapter.resetPermissionCache === 'function') {
          hostAdapter.resetPermissionCache();
        }
        if (miniPlayer) await miniPlayer.destroy();
        await menuBadge.destroy();
        await hostAdapter.hideContainer();
        for (const id of uiPartIds) {
          await hostAdapter.unregisterUIPart(id);
        }
      }

      await hostAdapter.registerUnload(cleanup);

      const cfg = await storage.getConfig();
      const hostInfo = await hostAdapter.detectHost(cfg.hostOverride);
      diagnostics.record('INFO', {
        code: 'INIT_OK',
        source: 'bootstrap',
        message: `플러그인 초기화 완료 (v${PLUGIN_META.version}, 호스트: ${hostInfo.label})`
      });
      hostAdapter.logDebug(cfg.debugLogging, '초기화 완료', {
        version: PLUGIN_META.version,
        host: hostInfo.effectiveHost,
        settingRegistered
      });

      return {
        ok: true,
        meta: PLUGIN_META,
        settingRegistered,
        initPerms,
        autoCallbackCompleted,
        diagnostics,
        hostAdapter,
        storage,
        catalogResolver,
        immersionGuard,
        auxSelector,
        spotifyAuth,
        spotifyConnect,
        onboardingWizard,
        settingsModal,
        miniPlayer,
        displayHandler,
        inputHandler,
        outputHandler,
        runAutoSelectNow,
        syncMiniPlayer,
        openPrimaryUi,
        refreshMenuLabel,
        cleanup
      };
    }

    module.exports = {
      bootstrap
    };

  };
  __modules["core/catalog-resolver.js"] = function (require, module, exports) {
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

  };
  __modules["core/config.js"] = function (require, module, exports) {
    'use strict';

    const { PLUGIN_META } = require('../meta.js');
    const {
      AUTO_SELECT_MODEL_IDS,
      CREATOR_MODEL_IDS,
      EXTERNAL_PROVIDER_IDS
    } = require('../engine/llm-client.js');

    const VALID_HOST_OVERRIDES = new Set(['auto', 'risuai', 'pocketrisu']);
    const VALID_SELECTION_MODES = new Set(['aux', 'main', 'manual']);
    const VALID_AUTO_SELECT_MODELS = new Set(AUTO_SELECT_MODEL_IDS);
    const VALID_CREATOR_MODELS = new Set(CREATOR_MODEL_IDS);
    const VALID_AUX_PROVIDERS = new Set(['host', ...EXTERNAL_PROVIDER_IDS]);
    const VALID_PRIORITY_MODES = new Set(['balanced', 'character-first', 'mood-first']);
    const VALID_AUTO_SWITCH_MODES = new Set(['queue', 'immediate']);
    const VALID_MINI_POSITIONS = new Set(['top-right', 'bottom-left', 'bottom-right']);
    const VALID_THEME_MODES = new Set(['spotify', 'briar', 'lily', 'bw']);

    const DEFAULT_LLM_PROVIDERS = Object.freeze({
      gemini_decision: Object.freeze({ model: 'gemini-decision-2' }),
      openrouter_gemini_decision: Object.freeze({ model: 'google/gemini-decision-2' }),
      openrouter_jev: Object.freeze({ model: 'typesafe/jev-latest' }),
      openai: Object.freeze({ model: 'gpt-4o-mini' }),
      gemini: Object.freeze({ model: 'gemini-2.0-flash' }),
      vertex: Object.freeze({ location: 'us-central1', project: '', model: 'gemini-2.0-flash' }),
      anthropic: Object.freeze({ model: 'claude-3-5-haiku-latest' }),
      openrouter: Object.freeze({ model: 'google/gemini-2.0-flash-001' }),
      custom: Object.freeze({ endpoint: '', model: 'gpt-4o-mini' })
    });

    const DEFAULT_CONFIG = Object.freeze({
      schemaVersion: 2,
      onboardingCompleted: false,
      lastSeenChangelogVersion: '',
      hostOverride: 'auto',
      themeMode: 'spotify', // 'spotify' (스포티파이) | 'briar' (장미서재) | 'lily' (백합정원) | 'bw' (블랙앤화이트)
      selectionMode: 'aux',
      auxProvider: 'host',
      autoSelectModel: 'host',
      creatorRecommendModel: 'host',
      creatorTagModel: 'host',
      llmProviders: DEFAULT_LLM_PROVIDERS,
      auxEndpoint: '',
      auxModel: '',
      recentTurns: 4,
      cooldownTurns: 0,
      strictKeepBias: false,
      priorityMode: 'balanced',
      autoSwitchMode: 'queue', // 'queue' (현재 곡 종료 후 다음 곡으로 예약) | 'immediate' (즉시 전환)
      firstMessageAutoSeed: true, // 새 채팅 1~2턴 입력 시 첫 메시지 기반 오프닝 2곡 즉시 예약
      defaultRepeat: true,
      autoQueueCount: 2,
      globalAutoDjEnabled: true,
      playlistShuffleContinue: false,
      preferredDeviceId: '',
      preferredDeviceName: '',
      showMiniPlayer: true,
      miniPlayerPosition: 'bottom-right',
      miniPlayerDraggable: true,
      miniPlayerCollapsedPos: null,
      miniPlayerExpandedPos: null,
      showToast: true,
      autoResumeOnChatSwitch: false,
      debugLogging: false
    });

    const DEFAULT_EXTERNAL_KEYS = Object.freeze({
      gemini_decision: '',
      openrouter_gemini_decision: '',
      openrouter_jev: '',
      openai: '',
      gemini: '',
      vertex: '',
      anthropic: '',
      openrouter: '',
      custom: ''
    });

    const DEFAULT_AUTH = Object.freeze({
      schemaVersion: 2,
      spotify: Object.freeze({
        clientId: '',
        redirectUri: 'http://127.0.0.1:8888/callback',
        accessToken: '',
        refreshToken: '',
        tokenType: 'Bearer',
        scope: '',
        expiresAt: 0
      }),
      pendingPkce: null,
      externalLlm: Object.freeze({
        apiKey: ''
      }),
      externalKeys: DEFAULT_EXTERNAL_KEYS
    });

    function clampInt(val, min, max, fallback) {
      const num = Number(val);
      if (!Number.isFinite(num)) return fallback;
      const rounded = Math.round(num);
      if (rounded < min) return min;
      if (rounded > max) return max;
      return rounded;
    }

    function normalizeString(val, fallback = '') {
      return typeof val === 'string' ? val.trim() : fallback;
    }

    function normalizeLlmProviders(rawProviders, legacyAuxProvider, legacyAuxEndpoint, legacyAuxModel) {
      const p = rawProviders && typeof rawProviders === 'object' ? rawProviders : {};
      const geminiDecision = p.gemini_decision && typeof p.gemini_decision === 'object' ? p.gemini_decision : {};
      const openrouterGeminiDecision =
        p.openrouter_gemini_decision && typeof p.openrouter_gemini_decision === 'object'
          ? p.openrouter_gemini_decision
          : {};
      const openrouterJev = p.openrouter_jev && typeof p.openrouter_jev === 'object' ? p.openrouter_jev : {};
      const openai = p.openai && typeof p.openai === 'object' ? p.openai : {};
      const gemini = p.gemini && typeof p.gemini === 'object' ? p.gemini : {};
      const vertex = p.vertex && typeof p.vertex === 'object' ? p.vertex : {};
      const anthropic = p.anthropic && typeof p.anthropic === 'object' ? p.anthropic : {};
      const openrouter = p.openrouter && typeof p.openrouter === 'object' ? p.openrouter : {};
      const custom = p.custom && typeof p.custom === 'object' ? p.custom : {};

      const out = {
        gemini_decision: {
          model: normalizeString(geminiDecision.model, '') || DEFAULT_LLM_PROVIDERS.gemini_decision.model
        },
        openrouter_gemini_decision: {
          model:
            normalizeString(openrouterGeminiDecision.model, '') ||
            DEFAULT_LLM_PROVIDERS.openrouter_gemini_decision.model
        },
        openrouter_jev: {
          model: normalizeString(openrouterJev.model, '') || DEFAULT_LLM_PROVIDERS.openrouter_jev.model
        },
        openai: {
          model: normalizeString(openai.model, '') || DEFAULT_LLM_PROVIDERS.openai.model
        },
        gemini: {
          model: normalizeString(gemini.model, '') || DEFAULT_LLM_PROVIDERS.gemini.model
        },
        vertex: {
          location: normalizeString(vertex.location, '') || DEFAULT_LLM_PROVIDERS.vertex.location,
          project: normalizeString(vertex.project, ''),
          model: normalizeString(vertex.model, '') || DEFAULT_LLM_PROVIDERS.vertex.model
        },
        anthropic: {
          model: normalizeString(anthropic.model, '') || DEFAULT_LLM_PROVIDERS.anthropic.model
        },
        openrouter: {
          model: normalizeString(openrouter.model, '') || DEFAULT_LLM_PROVIDERS.openrouter.model
        },
        custom: {
          endpoint: normalizeString(custom.endpoint, ''),
          model: normalizeString(custom.model, '') || DEFAULT_LLM_PROVIDERS.custom.model
        }
      };

      // 구버전(v0.1.3.3 이전) auxProvider/auxEndpoint/auxModel 자동 마이그레이션
      if (!rawProviders) {
        if (legacyAuxProvider === 'openai' && legacyAuxModel) {
          out.openai.model = legacyAuxModel;
        } else if (legacyAuxProvider === 'gemini' && legacyAuxModel) {
          out.gemini.model = legacyAuxModel;
        }
        if (legacyAuxEndpoint) {
          out.custom.endpoint = legacyAuxEndpoint;
          if (legacyAuxModel) out.custom.model = legacyAuxModel;
        }
      }

      return out;
    }

    function normalizeDragPos(raw) {
      if (!raw || typeof raw !== 'object') return null;
      if (
        (raw.ax === 'left' || raw.ax === 'right') &&
        (raw.ay === 'top' || raw.ay === 'bottom') &&
        Number.isFinite(Number(raw.x)) &&
        Number.isFinite(Number(raw.y))
      ) {
        return {
          ax: raw.ax,
          x: Math.round(Math.min(4000, Math.max(0, Number(raw.x))) * 100) / 100,
          ay: raw.ay,
          y: Math.round(Math.min(4000, Math.max(0, Number(raw.y))) * 100) / 100
        };
      }
      const x = Number(raw.leftPct);
      const y = Number(raw.topPct);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return {
        leftPct: Math.round(Math.min(96, Math.max(0, x)) * 10) / 10,
        topPct: Math.round(Math.min(94, Math.max(0, y)) * 10) / 10
      };
    }

    function normalizeConfig(raw) {
      const src = raw && typeof raw === 'object' ? raw : {};
      const hostOverride = VALID_HOST_OVERRIDES.has(src.hostOverride)
        ? src.hostOverride
        : DEFAULT_CONFIG.hostOverride;
      const themeMode = VALID_THEME_MODES.has(src.themeMode)
        ? src.themeMode
        : DEFAULT_CONFIG.themeMode;

      const legacyAuxProvider = VALID_AUX_PROVIDERS.has(src.auxProvider)
        ? src.auxProvider
        : DEFAULT_CONFIG.auxProvider;
      const legacySelectionMode = VALID_SELECTION_MODES.has(src.selectionMode)
        ? src.selectionMode
        : DEFAULT_CONFIG.selectionMode;
      const legacyAuxEndpoint = normalizeString(src.auxEndpoint, '');
      const legacyAuxModel = normalizeString(src.auxModel, '');

      // autoSelectModel <-> selectionMode/auxProvider 양방향 호환 동기화
      let autoSelectModel = DEFAULT_CONFIG.autoSelectModel;
      if (typeof src.autoSelectModel === 'string' && VALID_AUTO_SELECT_MODELS.has(src.autoSelectModel)) {
        autoSelectModel = src.autoSelectModel;
      } else if (legacySelectionMode === 'main') {
        autoSelectModel = 'main';
      } else if (legacySelectionMode === 'manual') {
        autoSelectModel = 'manual';
      } else {
        autoSelectModel = legacyAuxProvider;
      }

      const selectionMode =
        autoSelectModel === 'main'
          ? 'main'
          : autoSelectModel === 'manual'
            ? 'manual'
            : 'aux';
      const auxProvider =
        selectionMode === 'aux' && VALID_AUX_PROVIDERS.has(autoSelectModel)
          ? autoSelectModel
          : legacyAuxProvider;

      const creatorRecommendModel = VALID_CREATOR_MODELS.has(src.creatorRecommendModel)
        ? src.creatorRecommendModel
        : src.schemaVersion >= 2
          ? DEFAULT_CONFIG.creatorRecommendModel
          : VALID_CREATOR_MODELS.has(legacyAuxProvider)
            ? legacyAuxProvider
            : DEFAULT_CONFIG.creatorRecommendModel;

      const creatorTagModel = VALID_CREATOR_MODELS.has(src.creatorTagModel)
        ? src.creatorTagModel
        : src.schemaVersion >= 2
          ? DEFAULT_CONFIG.creatorTagModel
          : VALID_CREATOR_MODELS.has(legacyAuxProvider)
            ? legacyAuxProvider
            : DEFAULT_CONFIG.creatorTagModel;

      const llmProviders = normalizeLlmProviders(
        src.llmProviders,
        legacyAuxProvider,
        legacyAuxEndpoint,
        legacyAuxModel
      );

      const priorityMode = VALID_PRIORITY_MODES.has(src.priorityMode)
        ? src.priorityMode
        : DEFAULT_CONFIG.priorityMode;
      const autoSwitchMode = VALID_AUTO_SWITCH_MODES.has(src.autoSwitchMode)
        ? src.autoSwitchMode
        : DEFAULT_CONFIG.autoSwitchMode;
      const miniPlayerPosition = VALID_MINI_POSITIONS.has(src.miniPlayerPosition)
        ? src.miniPlayerPosition
        : DEFAULT_CONFIG.miniPlayerPosition;

      return {
        schemaVersion: 2,
        onboardingCompleted: Boolean(src.onboardingCompleted),
        lastSeenChangelogVersion: normalizeString(src.lastSeenChangelogVersion, ''),
        hostOverride,
        themeMode,
        selectionMode,
        auxProvider,
        autoSelectModel,
        creatorRecommendModel,
        creatorTagModel,
        llmProviders,
        auxEndpoint: llmProviders.custom.endpoint || legacyAuxEndpoint,
        auxModel:
          (llmProviders[auxProvider] && llmProviders[auxProvider].model) || legacyAuxModel,
        recentTurns: clampInt(src.recentTurns, 2, 10, DEFAULT_CONFIG.recentTurns),
        cooldownTurns: clampInt(src.cooldownTurns, 0, 5, DEFAULT_CONFIG.cooldownTurns),
        strictKeepBias: Boolean(src.strictKeepBias),
        priorityMode,
        autoSwitchMode,
        firstMessageAutoSeed:
          typeof src.firstMessageAutoSeed === 'boolean'
            ? src.firstMessageAutoSeed
            : DEFAULT_CONFIG.firstMessageAutoSeed,
        defaultRepeat:
          typeof src.defaultRepeat === 'boolean'
            ? src.defaultRepeat
            : DEFAULT_CONFIG.defaultRepeat,
        autoQueueCount: clampInt(src.autoQueueCount, 0, 4, DEFAULT_CONFIG.autoQueueCount),
        globalAutoDjEnabled:
          typeof src.globalAutoDjEnabled === 'boolean'
            ? src.globalAutoDjEnabled
            : DEFAULT_CONFIG.globalAutoDjEnabled,
        playlistShuffleContinue: Boolean(src.playlistShuffleContinue),
        preferredDeviceId: normalizeString(src.preferredDeviceId, ''),
        preferredDeviceName: normalizeString(src.preferredDeviceName, ''),
        showMiniPlayer:
          typeof src.showMiniPlayer === 'boolean'
            ? src.showMiniPlayer
            : DEFAULT_CONFIG.showMiniPlayer,
        miniPlayerPosition,
        miniPlayerDraggable:
          typeof src.miniPlayerDraggable === 'boolean'
            ? src.miniPlayerDraggable
            : DEFAULT_CONFIG.miniPlayerDraggable,
        miniPlayerCollapsedPos: normalizeDragPos(src.miniPlayerCollapsedPos),
        miniPlayerExpandedPos: normalizeDragPos(src.miniPlayerExpandedPos),
        showToast:
          typeof src.showToast === 'boolean' ? src.showToast : DEFAULT_CONFIG.showToast,
        autoResumeOnChatSwitch: Boolean(src.autoResumeOnChatSwitch),
        debugLogging: Boolean(src.debugLogging)
      };
    }

    function normalizeAuth(raw) {
      const src = raw && typeof raw === 'object' ? raw : {};
      const sp = src.spotify && typeof src.spotify === 'object' ? src.spotify : {};
      const ext =
        src.externalLlm && typeof src.externalLlm === 'object' ? src.externalLlm : {};
      const rawKeys =
        src.externalKeys && typeof src.externalKeys === 'object' ? src.externalKeys : {};
      const legacyKey = normalizeString(ext.apiKey, '');

      const externalKeys = {
        gemini_decision: normalizeString(rawKeys.gemini_decision, ''),
        openrouter_gemini_decision: normalizeString(rawKeys.openrouter_gemini_decision, ''),
        openrouter_jev: normalizeString(rawKeys.openrouter_jev, ''),
        openai: normalizeString(rawKeys.openai, ''),
        gemini: normalizeString(rawKeys.gemini, ''),
        vertex: normalizeString(rawKeys.vertex, ''),
        anthropic: normalizeString(rawKeys.anthropic, ''),
        openrouter: normalizeString(rawKeys.openrouter, ''),
        custom: normalizeString(rawKeys.custom, '')
      };

      // 구버전 단일 externalLlm.apiKey만 있을 때 하위호환 유지
      const pkce =
        src.pendingPkce && typeof src.pendingPkce === 'object'
          ? {
              state: normalizeString(src.pendingPkce.state, ''),
              codeVerifier: normalizeString(src.pendingPkce.codeVerifier, ''),
              redirectUri: normalizeString(src.pendingPkce.redirectUri, ''),
              createdAt: Number.isFinite(Number(src.pendingPkce.createdAt))
                ? Number(src.pendingPkce.createdAt)
                : 0
            }
          : null;

      return {
        schemaVersion: 2,
        spotify: {
          clientId: normalizeString(sp.clientId, ''),
          redirectUri: normalizeString(sp.redirectUri, DEFAULT_AUTH.spotify.redirectUri),
          accessToken: normalizeString(sp.accessToken, ''),
          refreshToken: normalizeString(sp.refreshToken, ''),
          tokenType: normalizeString(sp.tokenType, 'Bearer') || 'Bearer',
          scope: normalizeString(sp.scope, ''),
          expiresAt: Number.isFinite(Number(sp.expiresAt)) ? Number(sp.expiresAt) : 0
        },
        pendingPkce:
          pkce && pkce.state && pkce.codeVerifier && pkce.redirectUri ? pkce : null,
        externalLlm: {
          apiKey: legacyKey
        },
        externalKeys
      };
    }

    function getPublicConfigSummary(cfg) {
      const normalized = normalizeConfig(cfg);
      return {
        plugin: PLUGIN_META.name,
        version: PLUGIN_META.version,
        config: normalized
      };
    }

    module.exports = {
      DEFAULT_LLM_PROVIDERS,
      DEFAULT_CONFIG,
      DEFAULT_EXTERNAL_KEYS,
      DEFAULT_AUTH,
      normalizeConfig,
      normalizeAuth,
      getPublicConfigSummary
    };

  };
  __modules["core/diagnostics.js"] = function (require, module, exports) {
    'use strict';

    const { sanitizeForLog } = require('./storage.js');

    const MAX_LOG_ENTRIES = 60;

    function pad2(n) {
      return String(n).padStart(2, '0');
    }

    function formatClock(ts) {
      const d = new Date(ts);
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }

    function redactInlineSecrets(text) {
      return String(text ?? '')
        .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
        .replace(/((?:access_token|refresh_token|client_id|client_secret|api_key|code_verifier|code)\s*[=:]\s*)[^\s&"',}]+/gi, '$1[REDACTED]');
    }

    /**
     * Zero-Leak 진단 로그 및 오류 코드 포매터
     * - 모든 로그/오류 메시지는 민감 키/토큰 마스킹 후 보관합니다.
     */
    function createDiagnostics({ now = () => Date.now(), maxEntries = MAX_LOG_ENTRIES } = {}) {
      const entries = [];

      function record(level, { code = 'INFO', status = 0, source = 'core', message = '', detail = null } = {}) {
        const ts = now();
        const entry = {
          ts,
          time: formatClock(ts),
          level: String(level || 'INFO').toUpperCase(),
          code: String(code || 'INFO'),
          status: typeof status === 'number' ? status : 0,
          source: String(source || 'core'),
          message: redactInlineSecrets(message),
          detail: detail !== null && detail !== undefined ? sanitizeForLog(detail) : null
        };
        entries.push(entry);
        if (entries.length > maxEntries) {
          entries.splice(0, entries.length - maxEntries);
        }
        return entry;
      }

      function recordError(source, err, fallbackCode = 'ERROR') {
        const code = (err && err.code) || fallbackCode;
        const status = err && typeof err.status === 'number' ? err.status : 0;
        const msg = (err && err.message) || String(err || '알 수 없는 오류');
        return record('ERROR', {
          code,
          status,
          source,
          message: msg
        });
      }

      function formatErrorForUser(err, fallbackMsg = '작업을 완료하지 못했습니다.') {
        const code = (err && err.code) || 'UNKNOWN_ERROR';
        const status = err && typeof err.status === 'number' && err.status > 0 ? err.status : 0;
        const tag = status ? `[${code} / HTTP ${status}]` : `[${code}]`;
        const msg = redactInlineSecrets((err && err.message) || fallbackMsg);
        return `${tag} ${msg}`;
      }

      function getEntries() {
        return entries.slice();
      }

      function clear() {
        entries.length = 0;
      }

      function formatReportText({ version = '', hostLabel = '' } = {}) {
        const header = [
          `=== RisuPotify 진단 로그 ===`,
          `버전: v${version || 'unknown'} | 호스트: ${hostLabel || 'unknown'} | 기록 수: ${entries.length}건`,
          `※ 토큰·API 키·Client ID는 자동 제외(마스킹)됩니다.`
        ];
        if (entries.length === 0) {
          return [...header, '(아직 기록된 로그가 없습니다.)'].join('\n');
        }
        const lines = entries.map((e) => {
          const httpPart = e.status ? ` HTTP:${e.status}` : '';
          const detailPart =
            e.detail && typeof e.detail === 'object' ? ` | ${JSON.stringify(e.detail)}` : '';
          return `[${e.time}] [${e.level}] [${e.source}:${e.code}${httpPart}] ${e.message}${detailPart}`;
        });
        return [...header, ...lines].join('\n');
      }

      return {
        record,
        recordError,
        formatErrorForUser,
        getEntries,
        clear,
        formatReportText
      };
    }

    module.exports = {
      createDiagnostics,
      redactInlineSecrets,
      MAX_LOG_ENTRIES
    };

  };
  __modules["core/host-adapter.js"] = function (require, module, exports) {
    'use strict';

    const { CSS_MARKERS, PLUGIN_META } = require('../meta.js');
    const { sanitizeForLog } = require('./storage.js');

    /**
     * RisuAI Plugin API v3.0 전역 객체 탐색
     */
    function resolveHostApi(explicitApi) {
      if (explicitApi && typeof explicitApi === 'object') {
        return explicitApi;
      }
      if (typeof Risuai !== 'undefined' && Risuai) {
        return Risuai;
      }
      if (typeof risuai !== 'undefined' && risuai) {
        return risuai;
      }
      if (typeof globalThis !== 'undefined') {
        if (globalThis.Risuai) return globalThis.Risuai;
        if (globalThis.risuai) return globalThis.risuai;
      }
      return null;
    }

    const MANAGED_CSS_BLOCK_RE =
      /\/\*[^*\r\n]*RISU(?:POTIFY|MUSIC)-MANAGED-BEGIN[^*\r\n]*\*\/[\s\S]*?\/\*[^*\r\n]*RISU(?:POTIFY|MUSIC)-MANAGED-END[^*\r\n]*\*\//;

    /**
     * 구형(/* RISUPOTIFY-MANAGED-BEGIN * / ~ /* RISUPOTIFY-MANAGED-END * / 및 RISUMUSIC 구마커)과
     * 신형 버전·브랜드 포함 마커 구간을 모두 인식해 안전하게 교체합니다.
     * 마커 외부의 사용자 CSS 및 타 플러그인/모듈 CSS는 1바이트도 훼손하지 않습니다.
     */
    function mergeManagedCss(existingCss, managedBlock) {
      const base = typeof existingCss === 'string' ? existingCss : '';
      const body = typeof managedBlock === 'string' ? managedBlock.trim() : '';
      const wrapped = body
        ? `${CSS_MARKERS.BEGIN}\n${body}\n${CSS_MARKERS.END}`
        : '';

      const match = MANAGED_CSS_BLOCK_RE.exec(base);
      if (match) {
        const before = base.slice(0, match.index);
        const after = base.slice(match.index + match[0].length);
        if (!wrapped) {
          return `${before.replace(/\n+$/, '')}${after.replace(/^\n+/, '')}`.trim();
        }
        return `${before}${wrapped}${after}`;
      }

      if (!wrapped) {
        return base;
      }
      if (!base.trim()) {
        return wrapped;
      }
      return `${base.replace(/\s*$/, '')}\n\n${wrapped}`;
    }

    function readHeaderCaseInsensitive(headers, targetName) {
      if (!headers) return null;
      const lower = targetName.toLowerCase();
      if (typeof headers.get === 'function') {
        const v = headers.get(targetName) ?? headers.get(lower);
        return v !== undefined && v !== null ? String(v) : null;
      }
      if (typeof headers === 'object') {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === lower) {
            return headers[k] !== undefined && headers[k] !== null ? String(headers[k]) : null;
          }
        }
      }
      return null;
    }

    function safeUrlPath(rawUrl) {
      try {
        const u = new URL(String(rawUrl));
        return `${u.hostname}${u.pathname}`;
      } catch (_err) {
        return String(rawUrl || '').split('?')[0];
      }
    }

    function createHostAdapter(explicitApi, options = {}) {
      const api = resolveHostApi(explicitApi);
      const env = options.env || (typeof globalThis !== 'undefined' ? globalThis : {});
      const diagnostics = options.diagnostics || null;
      let cachedRuntimeInfo = undefined;
      let runtimeInfoFetched = false;
      const hostInfoCache = new Map();
      let personaDbCache = null; // { fetchedAt, data }
      const PERSONA_CACHE_TTL_MS = 30000;
      const grantedPerms = new Set();
      const lastPermStatus = {
        supported: Boolean(api && typeof api.requestPluginPermission === 'function'),
        dbRead: false,
        dbWrite: false,
        mainDom: false,
        replacer: false,
        checked: false,
        denied: []
      };
      let isContainerOpenFn = () => false;
      let isUnloadedFn = () => false;

      function setContainerLifecycle({ isContainerOpen = null, isUnloaded = null } = {}) {
        if (typeof isContainerOpen === 'function') isContainerOpenFn = isContainerOpen;
        if (typeof isUnloaded === 'function') isUnloadedFn = isUnloaded;
      }

      function resetPermissionCache() {
        grantedPerms.clear();
        lastPermStatus.dbRead = false;
        lastPermStatus.dbWrite = false;
        lastPermStatus.mainDom = false;
        lastPermStatus.replacer = false;
        lastPermStatus.checked = false;
        lastPermStatus.denied = [];
      }

      function getPermissionStatus() {
        return {
          ...lastPermStatus,
          denied: lastPermStatus.denied.slice()
        };
      }

      function clearHostCache() {
        cachedRuntimeInfo = undefined;
        runtimeInfoFetched = false;
        hostInfoCache.clear();
        personaDbCache = null;
      }

      function getApi() {
        return api;
      }

      /**
       * 호스트 자동 판별 (형제 프로젝트 ChangNaem / BriarStudy 검증 패턴 통합)
       * 공식 RisuAI vs PocketRisu 전용. 비공식 서드파티 포크 또는 판별 모호 시 'unknown' 반환.
       */
      async function detectHost(hostOverride = 'auto') {
        const cacheKey = String(hostOverride || 'auto');
        if (hostInfoCache.has(cacheKey)) {
          return hostInfoCache.get(cacheKey);
        }

        const capabilities = {
          hasApi: Boolean(api),
          hasGetRuntimeInfo: Boolean(api && typeof api.getRuntimeInfo === 'function'),
          hasRequestPluginPermission: Boolean(api && typeof api.requestPluginPermission === 'function'),
          hasSetDatabase: Boolean(api && typeof api.setDatabase === 'function'),
          hasSetDatabaseLite: Boolean(api && typeof api.setDatabaseLite === 'function'),
          hasGetDatabase: Boolean(api && typeof api.getDatabase === 'function'),
          hasNativeFetch: Boolean(api && typeof api.nativeFetch === 'function'),
          hasGetRootDocument: Boolean(api && typeof api.getRootDocument === 'function'),
          hasRegisterSetting: Boolean(api && typeof api.registerSetting === 'function'),
          hasUnregisterUIPart: Boolean(api && typeof api.unregisterUIPart === 'function'),
          hasShowContainer: Boolean(api && typeof api.showContainer === 'function'),
          hasHideContainer: Boolean(api && typeof api.hideContainer === 'function'),
          hasRunLLMModel: Boolean(api && typeof api.runLLMModel === 'function')
        };

        let runtimeInfo = cachedRuntimeInfo;
        if (!runtimeInfoFetched) {
          runtimeInfoFetched = true;
          runtimeInfo = null;
          try {
            if (api && typeof api.getRuntimeInfo === 'function') {
              runtimeInfo = await api.getRuntimeInfo();
            }
          } catch (_err) {
            runtimeInfo = null;
          }
          cachedRuntimeInfo = runtimeInfo;
        }

        const platform = String(runtimeInfo && runtimeInfo.platform ? runtimeInfo.platform : '').toLowerCase();
        const saveMethod = String(runtimeInfo && runtimeInfo.saveMethod ? runtimeInfo.saveMethod : '').toLowerCase();
        const appName = String(
          (runtimeInfo && (runtimeInfo.app || runtimeInfo.name || runtimeInfo.product)) || ''
        ).toLowerCase();
        const ua = String(env.navigator && env.navigator.userAgent ? env.navigator.userAgent : '').toLowerCase();
        const href = String(env.location && env.location.href ? env.location.href : '').toLowerCase();
        const combinedHint = `${platform} ${saveMethod} ${appName} ${ua} ${href}`;

        const unsupportedForkDetected = /haejeok|piraterisu|unofficialfork/.test(combinedHint);

        let detectedHost = 'unknown';
        let detectReason = '런타임 정보만으로 두 호스트를 구별할 수 없습니다.';

        if (unsupportedForkDetected) {
          detectReason = '비공식 서드파티 RisuAI 포크 신호가 감지되었습니다.';
        } else if (
          (runtimeInfo && runtimeInfo.isPocketRisu === true) ||
          /pocketrisu|pocket-risu|pocket_risu/.test(combinedHint) ||
          /^(server-sqlite|sqlite-server|pocket-sqlite)$/.test(saveMethod)
        ) {
          detectedHost = 'pocketrisu';
          detectReason = 'PocketRisu 런타임 식별 신호가 확인되었습니다.';
        } else if (
          /^(electron|tauri)$/.test(platform) ||
          (/^(indexeddb|opfs)$/.test(saveMethod) && platform !== 'node')
        ) {
          detectedHost = 'risuai';
          detectReason = '공식 RisuAI 클라이언트 저장 환경이 확인되었습니다.';
        } else if (capabilities.hasRequestPluginPermission && !capabilities.hasSetDatabaseLite) {
          detectedHost = 'risuai';
          detectReason = 'RisuAI v3 권한 API(requestPluginPermission)가 확인되었습니다.';
        }

        let effectiveHost = detectedHost;
        let source = 'auto';
        if (hostOverride === 'risuai' || hostOverride === 'pocketrisu') {
          effectiveHost = hostOverride;
          source = 'user-override';
        }

        const label =
          effectiveHost === 'pocketrisu'
            ? `PocketRisu (${source === 'auto' ? '자동 감지' : '수동 지정'})`
            : effectiveHost === 'risuai'
              ? `RisuAI (${source === 'auto' ? '자동 감지' : '수동 지정'})`
              : '미확인 (고급 설정에서 선택 가능)';

        const result = {
          detectedHost,
          effectiveHost,
          source,
          label,
          detectReason,
          runtimeInfo,
          unsupportedForkDetected,
          needsExplicitSelection: effectiveHost === 'unknown',
          capabilities,
          notice: PLUGIN_META.noticeUnsupportedForks
        };
        hostInfoCache.set(cacheKey, result);
        return result;
      }

      /**
       * DB 쓰기 보안 경계:
       * 1) 호스트 판별이 불명확('unknown')하면 사용자 명시 선택 전까지 DB 쓰기 거부.
       * 2) requestPluginPermission API가 존재하면 반드시 'dbWrite' 권한을 요청하며,
       *    거부 시 PocketRisu의 setDatabaseLite() 경로로 절대 자동 우회하지 않음.
       */
      async function getDatabase(keys = null) {
        if (!api || typeof api.getDatabase !== 'function') return null;
        try {
          if (Array.isArray(keys) && keys.length > 0) {
            try {
              return await api.getDatabase(keys);
            } catch (_keyErr) {
              return await api.getDatabase();
            }
          }
          return await api.getDatabase();
        } catch (_err) {
          return null;
        }
      }

      async function getPersonaSnapshot({ forceRefresh = false } = {}) {
        const now = Date.now();
        if (!forceRefresh && personaDbCache && now - personaDbCache.fetchedAt < PERSONA_CACHE_TTL_MS) {
          return personaDbCache.data;
        }
        const db = await getDatabase(['personas', 'selectedPersona', 'username', 'personaPrompt']);
        const data = db && typeof db === 'object' ? db : {};
        personaDbCache = { fetchedAt: now, data };
        return data;
      }

      function normalizePersonaRecord(raw, idx = -1, isSelected = false) {
        if (!raw || typeof raw !== 'object') return null;
        return {
          id: typeof raw.id === 'string' ? raw.id.trim() : idx >= 0 ? `persona_${idx}` : '',
          name: typeof raw.name === 'string' ? raw.name.trim() : '',
          note: typeof raw.note === 'string' ? raw.note.trim() : '',
          personaPrompt: typeof raw.personaPrompt === 'string' ? raw.personaPrompt.trim() : '',
          embeddedModule:
            raw.embeddedModule && typeof raw.embeddedModule === 'object' ? raw.embeddedModule : null,
          isSelected: Boolean(isSelected)
        };
      }

      async function listPersonas({ forceRefresh = false } = {}) {
        const db = await getPersonaSnapshot({ forceRefresh });
        const rawList = Array.isArray(db.personas) ? db.personas : [];
        const selectedIdx = Number.isInteger(db.selectedPersona) ? db.selectedPersona : -1;
        const out = [];
        for (let i = 0; i < rawList.length; i += 1) {
          const norm = normalizePersonaRecord(rawList[i], i, i === selectedIdx);
          if (norm && (norm.name || norm.id)) out.push(norm);
        }
        if (out.length === 0 && typeof db.username === 'string' && db.username.trim()) {
          out.push({
            id: '',
            name: db.username.trim(),
            note: '',
            personaPrompt: typeof db.personaPrompt === 'string' ? db.personaPrompt.trim() : '',
            embeddedModule: null,
            isSelected: true
          });
        }
        return out;
      }

      async function getActivePersona(chat = null, { forceRefresh = false } = {}) {
        const db = await getPersonaSnapshot({ forceRefresh });
        const rawList = Array.isArray(db.personas) ? db.personas : [];
        const bindedId = chat && typeof chat.bindedPersona === 'string' ? chat.bindedPersona.trim() : '';

        if (bindedId) {
          const foundIdx = rawList.findIndex((p) => p && typeof p.id === 'string' && p.id === bindedId);
          if (foundIdx !== -1) {
            return normalizePersonaRecord(rawList[foundIdx], foundIdx, true);
          }
        }

        const selectedIdx = Number.isInteger(db.selectedPersona) ? db.selectedPersona : -1;
        if (selectedIdx >= 0 && rawList[selectedIdx]) {
          return normalizePersonaRecord(rawList[selectedIdx], selectedIdx, true);
        }

        if (typeof db.username === 'string' && db.username.trim()) {
          return {
            id: '',
            name: db.username.trim(),
            note: '',
            personaPrompt: typeof db.personaPrompt === 'string' ? db.personaPrompt.trim() : '',
            embeddedModule: null,
            isSelected: true
          };
        }

        return null;
      }

      async function withContainerHiddenForPermission(fn) {
        const shouldToggle =
          Boolean(isContainerOpenFn()) &&
          Boolean(api && typeof api.hideContainer === 'function' && typeof api.showContainer === 'function');
        if (shouldToggle) {
          try {
            await api.hideContainer();
          } catch (_err) {
            // ignore
          }
        }
        try {
          return await fn();
        } finally {
          if (shouldToggle && Boolean(isContainerOpenFn()) && !Boolean(isUnloadedFn())) {
            try {
              await api.showContainer('fullscreen');
            } catch (_err) {
              // ignore
            }
          }
        }
      }

      async function ensureDbWritePermission(purpose = '데이터베이스 저장', { forceHide = false, hostOverride = 'auto' } = {}) {
        if (!api) {
          return { ok: false, code: 'NO_HOST_API', message: 'RisuAI/PocketRisu API를 찾을 수 없습니다.' };
        }
        const hostInfo = await detectHost(hostOverride);

        if (hostInfo.unsupportedForkDetected && hostInfo.source === 'auto') {
          return {
            ok: false,
            code: 'UNSUPPORTED_HOST',
            message: '지원하지 않는 비공식 RisuAI 포크가 감지되었습니다. 공식 RisuAI 또는 PocketRisu를 사용해 주세요.'
          };
        }

        if (hostInfo.effectiveHost === 'unknown') {
          return {
            ok: false,
            code: 'HOST_AMBIGUOUS',
            message:
              '호스트 환경 자동 판별이 불명확합니다. 고급 설정에서 공식 RisuAI 또는 PocketRisu를 직접 선택한 후 다시 시도해 주세요.'
          };
        }

        // requestPluginPermission이 존재하는 호스트(공식 RisuAI 포함)는 반드시 권한 승인 필요 (거부 시 setDatabaseLite 우회 금지)
        if (hostInfo.capabilities.hasRequestPluginPermission) {
          const needHide = Boolean(isContainerOpenFn()) && (forceHide || !grantedPerms.has('dbWrite'));
          let granted = false;
          try {
            granted = Boolean(
              needHide
                ? await withContainerHiddenForPermission(() => api.requestPluginPermission('dbWrite'))
                : await api.requestPluginPermission('dbWrite')
            );
          } catch (_err) {
            granted = false;
          }
          if (!granted) {
            grantedPerms.delete('dbWrite');
            lastPermStatus.dbWrite = false;
            return {
              ok: false,
              code: 'DB_WRITE_DENIED',
              message: `${purpose} 중단: 호스트에서 dbWrite 권한이 거부되었습니다. 다른 경로로 우회하지 않고 취소합니다.`
            };
          }
          grantedPerms.add('dbWrite');
          lastPermStatus.dbWrite = true;
          return { ok: true, method: 'requestPluginPermission', host: hostInfo.effectiveHost, hostInfo };
        }

        // PocketRisu 경로 (requestPluginPermission 미보유 + PocketRisu 확인/명시 선택)
        if (hostInfo.effectiveHost === 'pocketrisu') {
          if (typeof api.setDatabaseLite === 'function' || typeof api.setDatabase === 'function') {
            lastPermStatus.dbWrite = true;
            return { ok: true, method: 'pocketrisu', host: 'pocketrisu', hostInfo };
          }
        }

        return {
          ok: false,
          code: 'DB_WRITE_UNAVAILABLE',
          message: `${purpose} 중단: 현재 호스트에서 DB 쓰기 권한 API를 사용할 수 없습니다.`
        };
      }

      /**
       * 장미서재(BriarStudy) · 창냄(ChangNaem) 검증 패턴:
       * 설치·업데이트(초기 로드) 및 수동 [권한 4종 확인] 시 필요한 RisuAI v3 권한 4종을 한 번에 획득합니다.
       * 1) DB 읽기 (경량 페르소나 키 4종 조회)
       * 2) 화면(DOM) 제어 (getRootDocument)
       * 3) 채팅 스크립트 훅 (display/input/output 멱등 등록)
       * 4) DB 쓰기 (requestPluginPermission('dbWrite') — 거부 시 절대 우회 금지)
       */
      async function requestAllPermissions(
        purpose = '권한 4종 확인',
        {
          requireDbWrite = false,
          forceHide = false,
          registerHandlers = true,
          registerScriptHandlers = null,
          hostOverride = 'auto'
        } = {}
      ) {
        const res = {
          supported: Boolean(api && typeof api.requestPluginPermission === 'function'),
          dbRead: false,
          dbWrite: false,
          mainDom: false,
          replacer: false,
          checked: true,
          denied: []
        };

        const run = async () => {
          // 1. DB 읽기 (경량 키 조회 + 페르소나 캐시 워밍)
          if (api && typeof api.getDatabase === 'function') {
            try {
              const db = await getDatabase(['personas', 'selectedPersona', 'username', 'personaPrompt']);
              if (db && typeof db === 'object') {
                personaDbCache = { fetchedAt: Date.now(), data: db };
                res.dbRead = true;
                grantedPerms.add('dbRead');
              }
            } catch (_err) {
              // ignore
            }
          }
          if (!res.dbRead) res.denied.push('DB 읽기');

          // 2. 화면(DOM) 제어
          if (api && typeof api.getRootDocument === 'function') {
            try {
              const doc = await getRootDocument();
              if (doc) {
                res.mainDom = true;
                grantedPerms.add('mainDom');
              }
            } catch (_err) {
              // ignore
            }
          }
          if (!res.mainDom) res.denied.push('화면(DOM) 제어');

          // 3. 채팅 스크립트 훅
          if (registerHandlers && typeof registerScriptHandlers === 'function') {
            try {
              res.replacer = Boolean(await registerScriptHandlers());
              if (res.replacer) grantedPerms.add('replacer');
            } catch (_err) {
              res.replacer = false;
            }
          } else {
            res.replacer = grantedPerms.has('replacer');
          }
          if (!res.replacer) res.denied.push('채팅 스크립트 훅');

          // 4. DB 쓰기
          if (api && typeof api.requestPluginPermission === 'function') {
            let ok = false;
            try {
              ok = Boolean(await api.requestPluginPermission('dbWrite'));
            } catch (_err) {
              ok = false;
            }
            if (ok) {
              grantedPerms.add('dbWrite');
              res.dbWrite = true;
            } else {
              grantedPerms.delete('dbWrite');
              res.dbWrite = false;
              res.denied.push('DB 쓰기');
              if (requireDbWrite) {
                throw new Error(`${purpose} 중단: 데이터베이스 쓰기(dbWrite) 권한이 거부되었습니다.`);
              }
            }
          } else {
            const hostInfo = await detectHost(hostOverride);
            if (
              hostInfo.effectiveHost === 'pocketrisu' &&
              (typeof api.setDatabaseLite === 'function' || typeof api.setDatabase === 'function')
            ) {
              res.dbWrite = true;
            } else {
              res.denied.push('DB 쓰기');
              if (requireDbWrite) {
                throw new Error(`${purpose} 중단: requestPluginPermission("dbWrite") API를 사용할 수 없습니다.`);
              }
            }
          }
        };

        const needHide =
          Boolean(isContainerOpenFn()) &&
          (forceHide || !grantedPerms.has('dbWrite') || !grantedPerms.has('dbRead'));
        if (needHide) {
          await withContainerHiddenForPermission(run);
        } else {
          await run();
        }

        lastPermStatus.supported = res.supported;
        lastPermStatus.dbRead = res.dbRead;
        lastPermStatus.dbWrite = res.dbWrite;
        lastPermStatus.mainDom = res.mainDom;
        lastPermStatus.replacer = res.replacer;
        lastPermStatus.checked = true;
        lastPermStatus.denied = res.denied.slice();

        if (diagnostics) {
          diagnostics.record(res.denied.length === 0 ? 'INFO' : 'WARN', {
            code: 'PERMS_CHECK',
            source: 'host',
            message: `${purpose}: DB읽기=${res.dbRead ? 'OK' : 'NO'}, DB쓰기=${res.dbWrite ? 'OK' : 'NO'}, DOM=${res.mainDom ? 'OK' : 'NO'}, 훅=${res.replacer ? 'OK' : 'NO'}`
          });
        }
        return res;
      }

      async function writeDatabase(dbPatch, { hostOverride = 'auto' } = {}) {
        const perm = await ensureDbWritePermission('데이터베이스 저장', { hostOverride });
        if (!perm.ok) {
          return { ok: false, code: perm.code, message: perm.message };
        }
        const hostInfo = perm.hostInfo || (await detectHost(hostOverride));

        const executeWrite = async () => {
          if (hostInfo.capabilities.hasRequestPluginPermission) {
            if (typeof api.setDatabase === 'function') {
              await api.setDatabase(dbPatch);
              return { ok: true, method: 'setDatabase', host: hostInfo.effectiveHost };
            }
            if (typeof api.setDatabaseLite === 'function') {
              await api.setDatabaseLite(dbPatch);
              return { ok: true, method: 'setDatabaseLite', host: hostInfo.effectiveHost };
            }
          } else if (hostInfo.effectiveHost === 'pocketrisu') {
            if (typeof api.setDatabaseLite === 'function') {
              await api.setDatabaseLite(dbPatch);
              return { ok: true, method: 'setDatabaseLite', host: 'pocketrisu' };
            }
            if (typeof api.setDatabase === 'function') {
              await api.setDatabase(dbPatch);
              return { ok: true, method: 'setDatabase', host: 'pocketrisu' };
            }
          }
          return {
            ok: false,
            code: 'DB_WRITE_UNAVAILABLE',
            message: '현재 호스트에서 DB 쓰기 경로를 사용할 수 없습니다.'
          };
        };

        try {
          return await executeWrite();
        } catch (err) {
          const msg = String((err && err.message) || err || '');
          if (msg.includes('dbWrite permission was just granted')) {
            await getDatabase(['personas']).catch(() => null);
            return executeWrite();
          }
          throw err;
        }
      }

      /**
       * 모든 외부 HTTP 요청은 호스트 API.nativeFetch()를 경유합니다.
       * - POST/PUT/PATCH에 body가 없으면 RisuAI nativeFetch 제약 대응으로 '{}' 자동 보완
       * - HTTP 204 No Content 시 RisuAI 브리지의 Response 생성 예외를 정상 204로 안전 복구
       */
      async function nativeFetch(url, fetchOptions = {}) {
        if (!api || typeof api.nativeFetch !== 'function') {
          throw new Error('호스트 API.nativeFetch()를 사용할 수 없습니다.');
        }

        const method = String(fetchOptions.method || 'GET').toUpperCase();
        const headers = fetchOptions.headers ? { ...fetchOptions.headers } : {};
        const reqInit = { method, headers };

        if (
          fetchOptions.body !== undefined &&
          fetchOptions.body !== null &&
          fetchOptions.body !== ''
        ) {
          reqInit.body = fetchOptions.body;
        } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          reqInit.body = '{}';
          const hasContentType = Object.keys(headers).some(
            (k) => k.toLowerCase() === 'content-type'
          );
          if (!hasContentType) {
            headers['Content-Type'] = 'application/json';
          }
        }

        let res;
        try {
          res = await api.nativeFetch(url, reqInit);
        } catch (err) {
          const errMsg = String((err && err.message) || err || '');
          if (/null body status cannot have body/i.test(errMsg)) {
            if (diagnostics) {
              diagnostics.record('INFO', {
                code: 'HTTP_204_SYNTH',
                status: 204,
                source: 'nativeFetch',
                message: `${method} ${safeUrlPath(url)} → 204 No Content (RisuAI 브리지 복구)`
              });
            }
            return {
              ok: true,
              status: 204,
              headers: {},
              getHeader: () => null,
              text: '',
              json: null,
              synthesized204: true
            };
          }
          if (diagnostics) {
            diagnostics.record('ERROR', {
              code: 'NATIVE_FETCH_THROW',
              source: 'nativeFetch',
              message: `${method} ${safeUrlPath(url)} 실패: ${errMsg}`
            });
          }
          throw err;
        }

        const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500;
        const ok = typeof res.ok === 'boolean' ? res.ok : status >= 200 && status < 300;

        let textBody = '';
        let jsonBody = null;

        if (status !== 204) {
          if (typeof res.text === 'function') {
            try {
              textBody = await res.text();
            } catch (_err) {
              textBody = '';
            }
            if (textBody) {
              try {
                jsonBody = JSON.parse(textBody);
              } catch (_err) {
                jsonBody = null;
              }
            }
          } else if (typeof res.json === 'function') {
            try {
              jsonBody = await res.json();
              textBody = JSON.stringify(jsonBody);
            } catch (_err) {
              jsonBody = null;
            }
          } else if (res.data !== undefined && res.data !== null) {
            if (typeof res.data === 'string') {
              textBody = res.data;
              try {
                jsonBody = JSON.parse(textBody);
              } catch (_err) {
                jsonBody = null;
              }
            } else if (typeof res.data === 'object') {
              jsonBody = res.data;
              textBody = JSON.stringify(res.data);
            }
          }
        }

        if (diagnostics) {
          diagnostics.record(ok ? 'INFO' : 'WARN', {
            code: ok ? 'HTTP_OK' : 'HTTP_ERR',
            status,
            source: 'nativeFetch',
            message: `${method} ${safeUrlPath(url)} → HTTP ${status}`
          });
        }

        return {
          ok,
          status,
          headers: res.headers || {},
          getHeader: (name) => readHeaderCaseInsensitive(res.headers, name),
          text: textBody,
          json: jsonBody
        };
      }

      /**
       * RisuAI & PocketRisu v3 공식 플러그인 설정 메뉴 등록 (ARCHEIA / ChangNaem / BriarStudy 검증 패턴)
       */
      async function registerSetting(label, callback, icon = '', iconType = 'html', menuId = PLUGIN_META.menuId) {
        if (!api || typeof api.registerSetting !== 'function') {
          return null;
        }
        try {
          const handle = await api.registerSetting(label, callback, icon, iconType, menuId);
          return handle || { id: menuId, ok: true };
        } catch (_err) {
          try {
            const handle = await api.registerSetting(label, callback, icon, iconType);
            return handle || { id: menuId, ok: true };
          } catch (_err2) {
            return null;
          }
        }
      }

      async function unregisterUIPart(partId) {
        if (!partId || !api || typeof api.unregisterUIPart !== 'function') {
          return false;
        }
        try {
          await api.unregisterUIPart(partId);
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function showContainer(mode = 'fullscreen') {
        if (!api || typeof api.showContainer !== 'function') {
          return false;
        }
        await api.showContainer(mode);
        return true;
      }

      async function hideContainer() {
        if (!api || typeof api.hideContainer !== 'function') {
          return false;
        }
        try {
          await api.hideContainer();
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function getRootDocument() {
        if (!api || typeof api.getRootDocument !== 'function') {
          return null;
        }
        return api.getRootDocument();
      }

      async function registerUnload(handler) {
        if (!api || typeof api.onUnload !== 'function') {
          return false;
        }
        try {
          await api.onUnload(handler);
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function getCharacter() {
        if (!api || typeof api.getCharacter !== 'function') return null;
        try {
          return await api.getCharacter();
        } catch (_err) {
          return null;
        }
      }

      async function getCurrentCharacterIndex() {
        if (!api || typeof api.getCurrentCharacterIndex !== 'function') return -1;
        try {
          const idx = await api.getCurrentCharacterIndex();
          return typeof idx === 'number' ? idx : -1;
        } catch (_err) {
          return -1;
        }
      }

      async function getCurrentChatIndex() {
        if (!api || typeof api.getCurrentChatIndex !== 'function') return -1;
        try {
          const idx = await api.getCurrentChatIndex();
          return typeof idx === 'number' ? idx : -1;
        } catch (_err) {
          return -1;
        }
      }

      async function getChatFromIndex(charIdx, chatIdx) {
        if (!api || typeof api.getChatFromIndex !== 'function') return null;
        try {
          return await api.getChatFromIndex(charIdx, chatIdx);
        } catch (_err) {
          return null;
        }
      }

      async function getCurrentLorebookEntries() {
        if (!api || typeof api.getCurrentLorebookEntries !== 'function') return [];
        try {
          const list = await api.getCurrentLorebookEntries();
          return Array.isArray(list) ? list : [];
        } catch (_err) {
          return [];
        }
      }

      /**
       * 현재 활성 봇의 실제 로어북(character.globalLore)에 RisuPotify.Music.List 항목을 직접 저장/갱신/삭제
       * - 공식 RisuAI v3 API: getCharacter() + setCharacter(char) (또는 setChar / setCharacterFromIndex)
       */
      async function saveCharacterLorebookEntry({
        comment = 'RisuPotify.Music.List',
        key = '__risupotify_music_list__',
        content = '',
        alwaysActive = false,
        removeIfEmpty = false
      } = {}) {
        if (!api) {
          return { ok: false, code: 'NO_HOST_API', message: '호스트 앱 연결을 찾을 수 없습니다.' };
        }
        if (typeof api.requestPluginPermission === 'function' && !grantedPerms.has('dbWrite')) {
          const perm = await ensureDbWritePermission('봇 로어북 저장');
          if (!perm.ok) {
            return { ok: false, code: perm.code, message: perm.message };
          }
        }
        const charObj = await getCharacter();
        if (!charObj || typeof charObj !== 'object') {
          return { ok: false, code: 'NO_CHARACTER', message: '현재 열려 있는 봇을 찾지 못했습니다. 채팅방에 들어간 상태에서 다시 시도해 주세요.' };
        }

        const canSetChar = typeof api.setCharacter === 'function';
        const canSetCharLegacy = typeof api.setChar === 'function';
        const charIdx = await getCurrentCharacterIndex();
        const canSetByIdx = charIdx >= 0 && typeof api.setCharacterFromIndex === 'function';

        if (!canSetChar && !canSetCharLegacy && !canSetByIdx) {
          return {
            ok: false,
            code: 'LOREBOOK_API_UNAVAILABLE',
            message: '현재 앱 버전에서는 플러그인이 봇 로어북을 직접 수정할 수 없습니다. 아래 [로어북 내용 복사]로 붙여넣어 주세요.'
          };
        }

        const existingLore = Array.isArray(charObj.globalLore) ? charObj.globalLore.slice() : [];
        const targetComment = String(comment || 'RisuPotify.Music.List').trim();
        const targetKey = String(key || '__risupotify_music_list__').trim();
        const matchIdx = existingLore.findIndex((entry) => {
          if (!entry || typeof entry !== 'object') return false;
          const c = String(entry.comment || '').trim();
          const k = String(entry.key || '').trim();
          return c === targetComment || (targetKey && k === targetKey);
        });

        const trimmedContent = String(content || '').trim();
        if (removeIfEmpty && !trimmedContent) {
          if (matchIdx !== -1) {
            existingLore.splice(matchIdx, 1);
          }
        } else {
          const prevEntry = matchIdx !== -1 ? existingLore[matchIdx] : {};
          const nextEntry = {
            ...prevEntry,
            key: String(key || '__risupotify_music_list__'),
            secondkey: prevEntry.secondkey || '',
            insertorder: Number.isFinite(Number(prevEntry.insertorder)) ? Number(prevEntry.insertorder) : 100,
            comment: String(comment || 'RisuPotify.Music.List'),
            content: trimmedContent,
            mode: prevEntry.mode || 'normal',
            alwaysActive: Boolean(alwaysActive),
            selective: false,
            useRegex: false
          };
          if (matchIdx !== -1) {
            existingLore[matchIdx] = nextEntry;
          } else {
            existingLore.push(nextEntry);
          }
        }

        const updatedChar = { ...charObj, globalLore: existingLore };
        try {
          if (canSetChar) {
            await api.setCharacter(updatedChar);
          } else if (canSetCharLegacy) {
            await api.setChar(updatedChar);
          } else {
            await api.setCharacterFromIndex(charIdx, updatedChar);
          }
          if (diagnostics) {
            diagnostics.record('INFO', {
              code: 'LOREBOOK_SAVED',
              source: 'host',
              message: `봇 로어북 "${comment}" 저장 완료`
            });
          }
          return {
            ok: true,
            comment,
            removed: Boolean(removeIfEmpty && !trimmedContent)
          };
        } catch (err) {
          if (diagnostics) {
            diagnostics.recordError('host', err, 'LOREBOOK_WRITE_FAIL');
          }
          return {
            ok: false,
            code: 'LOREBOOK_WRITE_FAIL',
            message: `로어북 직접 저장에 실패했습니다: ${(err && err.message) || err}`
          };
        }
      }

      async function addRisuScriptHandler(mode, handler) {
        if (!api || typeof api.addRisuScriptHandler !== 'function') return false;
        try {
          await api.addRisuScriptHandler(mode, handler);
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function removeRisuScriptHandler(mode, handler) {
        if (!api || typeof api.removeRisuScriptHandler !== 'function') return false;
        try {
          await api.removeRisuScriptHandler(mode, handler);
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function addRisuChatListener(eventType, handler) {
        if (!api || typeof api.addRisuChatListener !== 'function') return false;
        try {
          await api.addRisuChatListener(eventType, handler);
          return true;
        } catch (_err) {
          return false;
        }
      }

      async function createMutationObserver(callback) {
        if (!api || typeof api.createMutationObserver !== 'function') return null;
        try {
          return await api.createMutationObserver(callback);
        } catch (_err) {
          return null;
        }
      }

      function logDebug(enabled, label, payload) {
        if (!enabled) return;
        if (typeof console !== 'undefined' && typeof console.info === 'function') {
          if (payload === undefined) {
            console.info(`[RisuPotify] ${label}`);
          } else {
            console.info(`[RisuPotify] ${label}`, sanitizeForLog(payload));
          }
        }
      }

      return {
        getApi,
        detectHost,
        clearHostCache,
        setContainerLifecycle,
        resetPermissionCache,
        getPermissionStatus,
        withContainerHiddenForPermission,
        ensureDbWritePermission,
        requestAllPermissions,
        getDatabase,
        writeDatabase,
        getActivePersona,
        listPersonas,
        nativeFetch,
        registerSetting,
        unregisterUIPart,
        showContainer,
        hideContainer,
        getRootDocument,
        registerUnload,
        getCharacter,
        getCurrentCharacterIndex,
        getCurrentChatIndex,
        getChatFromIndex,
        getCurrentLorebookEntries,
        saveCharacterLorebookEntry,
        addRisuScriptHandler,
        removeRisuScriptHandler,
        addRisuChatListener,
        createMutationObserver,
        mergeManagedCss,
        logDebug
      };
    }

    module.exports = {
      resolveHostApi,
      mergeManagedCss,
      readHeaderCaseInsensitive,
      createHostAdapter
    };

  };
  __modules["core/storage.js"] = function (require, module, exports) {
    'use strict';

    const { STORAGE_KEYS, LEGACY_STORAGE_KEYS } = require('../meta.js');
    const { normalizeConfig, normalizeAuth } = require('./config.js');

    const MAX_CHAT_STATE_ENTRIES = 50;

    const SENSITIVE_KEY_PATTERN =
      /^(access_?token|refresh_?token|client_?id|client_?secret|api_?key|authorization|code_?verifier|code|pendingPkce|externalLlm|externalKeys)$/i;

    function sanitizeForLog(value, depth = 0) {
      if (depth > 6) return '[MaxDepth]';
      if (value === null || value === undefined) return value;
      if (typeof value === 'string') {
        if (/^Bearer\s+/i.test(value)) return 'Bearer [REDACTED]';
        return value;
      }
      if (typeof value !== 'object') return value;
      if (Array.isArray(value)) {
        return value.map((item) => sanitizeForLog(item, depth + 1));
      }
      const out = {};
      for (const key of Object.keys(value)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
          out[key] = '[REDACTED]';
        } else {
          out[key] = sanitizeForLog(value[key], depth + 1);
        }
      }
      return out;
    }

    function createStorage(api) {
      const memoryFallback = new Map();
      const jsonCache = new Map();
      const missCache = new Set();

      function clearCache() {
        jsonCache.clear();
        missCache.clear();
      }

      function getBackend() {
        if (api && api.pluginStorage && typeof api.pluginStorage.getItem === 'function') {
          return api.pluginStorage;
        }
        return null;
      }

      async function readJson(key, fallback) {
        if (jsonCache.has(key)) {
          return jsonCache.get(key);
        }
        if (missCache.has(key)) {
          return fallback;
        }
        const backend = getBackend();
        try {
          let raw = backend
            ? await backend.getItem(key)
            : memoryFallback.has(key)
              ? memoryFallback.get(key)
              : null;
          // RisuMusic -> RisuPotify 업그레이드 시 기존 설정·로그인 토큰 자동 이관
          if ((raw === null || raw === undefined || raw === '') && LEGACY_STORAGE_KEYS && LEGACY_STORAGE_KEYS[key]) {
            const legacyKey = LEGACY_STORAGE_KEYS[key];
            const legacyRaw = backend
              ? await backend.getItem(legacyKey)
              : memoryFallback.has(legacyKey)
                ? memoryFallback.get(legacyKey)
                : null;
            if (legacyRaw !== null && legacyRaw !== undefined && legacyRaw !== '') {
              raw = legacyRaw;
              try {
                const parsedLegacy = typeof legacyRaw === 'string' ? JSON.parse(legacyRaw) : legacyRaw;
                await writeJson(key, parsedLegacy);
              } catch (_migErr) {
                // ignore migration write error
              }
            }
          }
          if (raw === null || raw === undefined || raw === '') {
            missCache.add(key);
            return fallback;
          }
          if (typeof raw === 'string') {
            const parsed = JSON.parse(raw);
            jsonCache.set(key, parsed);
            missCache.delete(key);
            return parsed;
          }
          if (typeof raw === 'object') {
            jsonCache.set(key, raw);
            missCache.delete(key);
            return raw;
          }
          missCache.add(key);
          return fallback;
        } catch (_err) {
          return fallback;
        }
      }

      async function writeJson(key, value) {
        const serialized = JSON.stringify(value);
        const backend = getBackend();
        if (backend && typeof backend.setItem === 'function') {
          await backend.setItem(key, serialized);
        } else {
          memoryFallback.set(key, serialized);
        }
        jsonCache.set(key, value);
        missCache.delete(key);
      }

      async function removeKey(key) {
        const backend = getBackend();
        if (backend && typeof backend.removeItem === 'function') {
          await backend.removeItem(key);
        } else {
          memoryFallback.delete(key);
        }
        jsonCache.delete(key);
        missCache.add(key);
      }

      async function getConfig() {
        const raw = await readJson(STORAGE_KEYS.CONFIG, null);
        return normalizeConfig(raw);
      }

      async function setConfig(patchOrFull) {
        const current = await getConfig();
        const patch = patchOrFull && typeof patchOrFull === 'object' ? { ...patchOrFull } : {};
        // autoSelectModel만 넘겼거나 selectionMode/auxProvider만 넘긴 경우 서로 덮어쓰지 않도록 정리
        if (patch.autoSelectModel === undefined && (patch.selectionMode !== undefined || patch.auxProvider !== undefined)) {
          const nextMode = patch.selectionMode !== undefined ? patch.selectionMode : current.selectionMode;
          const nextProv = patch.auxProvider !== undefined ? patch.auxProvider : current.auxProvider;
          patch.autoSelectModel =
            nextMode === 'main' ? 'main' : nextMode === 'manual' ? 'manual' : nextProv;
        }
        const merged = normalizeConfig({ ...current, ...patch });
        await writeJson(STORAGE_KEYS.CONFIG, merged);
        return merged;
      }

      async function getAuth() {
        const raw = await readJson(STORAGE_KEYS.AUTH, null);
        return normalizeAuth(raw);
      }

      async function setAuth(nextAuth) {
        const normalized = normalizeAuth(nextAuth);
        await writeJson(STORAGE_KEYS.AUTH, normalized);
        return normalized;
      }

      async function updateAuth(updater) {
        const current = await getAuth();
        const updated = typeof updater === 'function' ? updater(current) : { ...current, ...updater };
        return setAuth(updated);
      }

      async function clearAuthTokens({ keepClientConfig = true } = {}) {
        const current = await getAuth();
        const next = normalizeAuth({
          schemaVersion: 1,
          spotify: {
            clientId: keepClientConfig ? current.spotify.clientId : '',
            redirectUri: keepClientConfig
              ? current.spotify.redirectUri
              : 'http://127.0.0.1:8888/callback',
            accessToken: '',
            refreshToken: '',
            tokenType: 'Bearer',
            scope: '',
            expiresAt: 0
          },
          pendingPkce: null,
          externalLlm: current.externalLlm,
          externalKeys: current.externalKeys
        });
        await writeJson(STORAGE_KEYS.AUTH, next);
        return next;
      }

      async function getOverrides() {
        const raw = await readJson(STORAGE_KEYS.OVERRIDES, null);
        if (!raw || typeof raw !== 'object') {
          return {
            schemaVersion: 2,
            bots: {},
            personas: {},
            playlistCache: {},
            globalAutoDj: null,
            trackTagCache: {}
          };
        }
        return {
          schemaVersion: 2,
          bots: raw.bots && typeof raw.bots === 'object' ? raw.bots : {},
          personas: raw.personas && typeof raw.personas === 'object' ? raw.personas : {},
          playlistCache:
            raw.playlistCache && typeof raw.playlistCache === 'object' ? raw.playlistCache : {},
          globalAutoDj:
            raw.globalAutoDj && typeof raw.globalAutoDj === 'object' ? raw.globalAutoDj : null,
          trackTagCache:
            raw.trackTagCache && typeof raw.trackTagCache === 'object' ? raw.trackTagCache : {}
        };
      }

      async function setOverrides(nextOverrides) {
        const safe = {
          schemaVersion: 2,
          bots:
            nextOverrides && typeof nextOverrides.bots === 'object' ? nextOverrides.bots : {},
          personas:
            nextOverrides && typeof nextOverrides.personas === 'object' ? nextOverrides.personas : {},
          playlistCache:
            nextOverrides && typeof nextOverrides.playlistCache === 'object'
              ? nextOverrides.playlistCache
              : {},
          globalAutoDj:
            nextOverrides && nextOverrides.globalAutoDj && typeof nextOverrides.globalAutoDj === 'object'
              ? nextOverrides.globalAutoDj
              : null,
          trackTagCache:
            nextOverrides && nextOverrides.trackTagCache && typeof nextOverrides.trackTagCache === 'object'
              ? nextOverrides.trackTagCache
              : {}
        };
        await writeJson(STORAGE_KEYS.OVERRIDES, safe);
        return safe;
      }

      async function getChatState() {
        const raw = await readJson(STORAGE_KEYS.CHAT_STATE, null);
        if (!raw || typeof raw !== 'object' || typeof raw.entries !== 'object') {
          return { schemaVersion: 1, entries: {} };
        }
        return { schemaVersion: 1, entries: raw.entries };
      }

      async function setChatStateEntry(chatId, entry) {
        if (!chatId || typeof chatId !== 'string') return null;
        const state = await getChatState();
        const entries = { ...state.entries };
        entries[chatId] = {
          ...(entries[chatId] || {}),
          ...(entry || {}),
          updatedAt: Date.now()
        };

        const keys = Object.keys(entries);
        if (keys.length > MAX_CHAT_STATE_ENTRIES) {
          keys.sort((a, b) => (entries[b].updatedAt || 0) - (entries[a].updatedAt || 0));
          const trimmed = {};
          for (let i = 0; i < MAX_CHAT_STATE_ENTRIES; i += 1) {
            trimmed[keys[i]] = entries[keys[i]];
          }
          await writeJson(STORAGE_KEYS.CHAT_STATE, { schemaVersion: 1, entries: trimmed });
          return trimmed[chatId];
        }

        await writeJson(STORAGE_KEYS.CHAT_STATE, { schemaVersion: 1, entries });
        return entries[chatId];
      }

      /**
       * 민감 정보(risumusic.auth.v1)를 절대 포함하지 않는 안전 백업 객체 생성
       */
      async function exportSafeBackup() {
        const config = await getConfig();
        const overrides = await getOverrides();
        return {
          schema: 'risumusic-backup-v1',
          exportedAt: new Date().toISOString(),
          config,
          overrides
        };
      }

      return {
        getConfig,
        setConfig,
        getAuth,
        setAuth,
        updateAuth,
        clearAuthTokens,
        getOverrides,
        setOverrides,
        getChatState,
        setChatStateEntry,
        exportSafeBackup,
        removeKey,
        clearCache,
        sanitizeForLog
      };
    }

    module.exports = {
      createStorage,
      sanitizeForLog,
      MAX_CHAT_STATE_ENTRIES
    };

  };
  __modules["core/theme-sync.js"] = function (require, module, exports) {
    'use strict';

    const { UI_THEME, SPOTIFY_MARK_PATH } = require('../meta.js');

    /**
     * RisuPotify 4종 화면 테마 팔레트 모듈 (사용자 수동 선택 전용)
     * - 지원 테마: 스포티파이(spotify) · 장미서재(briar) · 백합정원(lily) · 블랙앤화이트(bw)
     * - 호스트 DB 자동 감지(IPC)를 사용하지 않고 설정값으로 즉시 O(1) 결정 (Zero-Lag · Zero-IPC)
     * - 외부 CDN 폰트·이미지 의존 0건, GPU 과부하 효과 0건
     */

    const THEME_ORDER = Object.freeze(['spotify', 'briar', 'lily', 'bw']);

    const THEME_PALETTES = Object.freeze({
      spotify: Object.freeze({
        id: 'spotify',
        name: '스포티파이',
        ...UI_THEME,
        accentBright: '#1ED760',
        insetBg: '#1B1B1B',
        selectBg: '#2A2A2A',
        selectHover: '#333333',
        switchTrackOff: '#535353',
        switchKnob: '#FFFFFF',
        switchKnobOn: '#FFFFFF',
        outlineBorder: '#727272',
        okBorder: '#245B39',
        okText: '#BEEFD0',
        warnBorder: '#6E5528',
        warnText: '#F7DDA9',
        dangerBorder: '#733135',
        dangerText: '#F9C4C4',
        posCardBg: '#141414',
        posCardHover: '#202020',
        posCardActive: '#1D1D1D',
        posThumbBg: '#242424',
        posThumbActiveBg: '#12291A',
        logoFill: '#1ED760'
      }),
      briar: Object.freeze({
        id: 'briar',
        name: '장미서재',
        bg: '#0F1512',
        overlayBg: 'rgba(6, 10, 8, 0.88)',
        surface: '#171E1B',
        surfaceAlt: '#1F2823',
        surfaceElevated: '#25302B',
        surfaceHover: '#2B3A32',
        insetBg: '#1C2420',
        selectBg: '#25302B',
        selectHover: '#2B3A32',
        border: 'rgba(158, 139, 105, 0.28)',
        outlineBorder: 'rgba(158, 139, 105, 0.44)',
        accent: '#6D604B',
        accentHover: '#7E6F58',
        accentText: '#F5F1EA',
        accentBright: '#9E8B69',
        whiteBtnBg: '#BFB5A5',
        whiteBtnText: '#121815',
        textPrimary: '#D9D3C8',
        textSecondary: '#ABA090',
        textMuted: '#968F80',
        switchTrackOff: '#36423B',
        switchKnob: '#D9D3C8',
        switchKnobOn: '#E8E1D6',
        danger: '#A65E64',
        dangerBg: '#25181A',
        dangerBorder: '#6E3E43',
        dangerText: '#D8A8AE',
        warn: '#A88B56',
        warnBg: '#241F15',
        warnBorder: '#635232',
        warnText: '#D9D0BE',
        okBg: '#1B2821',
        okBorder: '#4B6452',
        okText: '#CBD3CA',
        posCardBg: '#131A17',
        posCardHover: '#1F2823',
        posCardActive: '#25302B',
        posThumbBg: '#202B25',
        posThumbActiveBg: '#2B3A32',
        logoFill: '#9E8B69',
        fontFamily:
          '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
      }),
      lily: Object.freeze({
        id: 'lily',
        name: '백합정원',
        bg: '#111715',
        overlayBg: 'rgba(6, 10, 8, 0.88)',
        surface: '#18211E',
        surfaceAlt: '#1F2B27',
        surfaceElevated: '#25332E',
        surfaceHover: '#2B3D36',
        insetBg: '#1C2622',
        selectBg: '#25332E',
        selectHover: '#2B3D36',
        border: 'rgba(126, 169, 146, 0.26)',
        outlineBorder: 'rgba(126, 169, 146, 0.42)',
        accent: '#466D5B',
        accentHover: '#537F6B',
        accentText: '#F2F7F4',
        accentBright: '#7EA992',
        whiteBtnBg: '#B8C5BD',
        whiteBtnText: '#111715',
        textPrimary: '#D8DFD9',
        textSecondary: '#A2B1A9',
        textMuted: '#8A9D93',
        switchTrackOff: '#34433D',
        switchKnob: '#D8DFD9',
        switchKnobOn: '#E4EBE6',
        danger: '#A6636B',
        dangerBg: '#25181A',
        dangerBorder: '#6E3F45',
        dangerText: '#D8A8AE',
        warn: '#A89A68',
        warnBg: '#232117',
        warnBorder: '#5F573B',
        warnText: '#D8D6C8',
        okBg: '#192923',
        okBorder: '#456958',
        okText: '#C8D6CE',
        posCardBg: '#141D1A',
        posCardHover: '#1F2B27',
        posCardActive: '#25332E',
        posThumbBg: '#202E29',
        posThumbActiveBg: '#2B3D36',
        logoFill: '#7EA992',
        fontFamily:
          '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
      }),
      bw: Object.freeze({
        id: 'bw',
        name: '블랙앤화이트',
        bg: '#0A0A0A',
        overlayBg: 'rgba(0, 0, 0, 0.88)',
        surface: '#121212',
        surfaceAlt: '#1A1A1A',
        surfaceElevated: '#242424',
        surfaceHover: '#2E2E2E',
        insetBg: '#171717',
        selectBg: '#222222',
        selectHover: '#2C2C2C',
        border: 'rgba(255, 255, 255, 0.16)',
        outlineBorder: 'rgba(255, 255, 255, 0.34)',
        accent: '#E6E6E6',
        accentHover: '#FFFFFF',
        accentText: '#0A0A0A',
        accentBright: '#EAEAEA',
        whiteBtnBg: '#E6E6E6',
        whiteBtnText: '#0A0A0A',
        textPrimary: '#F0F0F0',
        textSecondary: '#A8A8A8',
        textMuted: '#8C8C8C',
        switchTrackOff: '#444444',
        switchKnob: '#D4D4D4',
        switchKnobOn: '#0A0A0A',
        danger: '#D4D4D4',
        dangerBg: '#1D1D1D',
        dangerBorder: '#6E6E6E',
        dangerText: '#F0F0F0',
        warn: '#D0D0D0',
        warnBg: '#1C1C1C',
        warnBorder: '#5A5A5A',
        warnText: '#E6E6E6',
        okBg: '#1A1A1A',
        okBorder: '#5C5C5C',
        okText: '#ECECEC',
        posCardBg: '#101010',
        posCardHover: '#1C1C1C',
        posCardActive: '#222222',
        posThumbBg: '#1D1D1D',
        posThumbActiveBg: '#2C2C2C',
        logoFill: '#EAEAEA',
        fontFamily:
          '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
      })
    });

    function buildThemedLogoSvg(theme, sizePx = 32) {
      const fill = (theme && theme.logoFill) || '#1ED760';
      const sz = Math.max(16, Math.round(Number(sizePx) || 32));
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${sz}" height="${sz}" viewBox="0 0 234.68 234.68" style="display:block;width:${sz}px;height:${sz}px;flex-shrink:0;"><path fill="${fill}" d="${SPOTIFY_MARK_PATH}"/></svg>`;
    }

    function resolveActiveTheme(config) {
      const mode = config && typeof config.themeMode === 'string' ? config.themeMode : 'spotify';
      return THEME_PALETTES[mode] || THEME_PALETTES.spotify;
    }

    module.exports = {
      THEME_ORDER,
      THEME_PALETTES,
      buildThemedLogoSvg,
      resolveActiveTheme
    };

  };
  __modules["engine/autodj-tagger.js"] = function (require, module, exports) {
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

  };
  __modules["engine/aux-selector.js"] = function (require, module, exports) {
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

  };
  __modules["engine/immersion-guard.js"] = function (require, module, exports) {
    'use strict';

    /**
     * Immersion Guard & 화이트리스트 검증 (SPEC 5.3)
     * 1) 화이트리스트 100% 검증 (카탈로그 외 환각 ID 차단)
     * 2) 수동 잠금(Lock) 우선
     * 3) 전환 쿨다운 (priority === 3 클라이맥스 또는 character-first 캐릭터 급전환 시 예외 허용)
     * 4) 동일 곡 재시작 방지 (이미 재생 중인 URI면 PUT /play 미전송)
     * 5) 채팅방별 상태 기억 (risumusic.chatState.v1)
     */

    function findWhitelistedTrack(rawTrackId, catalogTracks) {
      if (typeof rawTrackId !== 'string' || !rawTrackId.trim()) return null;
      if (!Array.isArray(catalogTracks) || catalogTracks.length === 0) return null;

      const trimmed = rawTrackId.trim();
      const exact = catalogTracks.find((t) => t && t.id === trimmed);
      if (exact) return exact;

      const lower = trimmed.toLowerCase();
      const normalized = catalogTracks.find(
        (t) => t && typeof t.id === 'string' && t.id.trim().toLowerCase() === lower
      );
      return normalized || null;
    }

    function hasSharpCharacterSwitch(nextTrack, currentTrack) {
      if (!nextTrack || !Array.isArray(nextTrack.characters) || nextTrack.characters.length === 0) {
        return false;
      }
      const prevChars =
        currentTrack && Array.isArray(currentTrack.characters) ? currentTrack.characters : [];
      if (prevChars.length === 0) return true;
      const prevSet = new Set(prevChars.map((c) => String(c).trim().toLowerCase()));
      return !nextTrack.characters.some((c) => prevSet.has(String(c).trim().toLowerCase()));
    }

    function evaluateDecision({
      decision,
      catalogTracks = [],
      chatState = {},
      config = {},
      turnNumber = 0
    }) {
      const safeDecision = decision && typeof decision === 'object' ? decision : { action: 'keep' };
      const action = String(safeDecision.action || 'keep').trim().toLowerCase();
      const reason = typeof safeDecision.reason === 'string' ? safeDecision.reason.trim() : '';

      // 1) 수동 잠금(Lock) 상태면 모든 자동 변경 차단
      if (chatState && chatState.locked) {
        return {
          execute: false,
          action: 'keep',
          code: 'LOCKED',
          reason: '사용자가 현재 곡을 고정(Lock)해 두었습니다.'
        };
      }

      // 2) keep 유지
      if (action === 'keep') {
        return {
          execute: false,
          action: 'keep',
          code: 'KEEP',
          reason: reason || '현재 분위기 유지'
        };
      }

      // 3) pause 요청
      if (action === 'pause') {
        if (!chatState || !chatState.isPlaying) {
          return {
            execute: false,
            action: 'keep',
            code: 'ALREADY_PAUSED',
            reason: '이미 일시정지 상태입니다.'
          };
        }
        return {
          execute: true,
          action: 'pause',
          code: 'PAUSE_ALLOWED',
          reason: reason || '장면 전환으로 일시정지'
        };
      }

      // 4) play 요청 -> 엄격한 화이트리스트 검증 (환각 차단)
      if (action !== 'play') {
        return {
          execute: false,
          action: 'keep',
          code: 'INVALID_ACTION',
          reason: `허용되지 않은 액션(${action})`
        };
      }

      const matched = findWhitelistedTrack(safeDecision.trackId, catalogTracks);
      if (!matched) {
        return {
          execute: false,
          action: 'keep',
          code: 'HALLUCINATION_BLOCKED',
          hallucinatedId: String(safeDecision.trackId || ''),
          reason: `카탈로그에 없는 트랙 ID("${String(safeDecision.trackId || '')}")를 차단했습니다.`
        };
      }

      // 5) 동일 곡 재시작 방지
      if (
        chatState &&
        chatState.isPlaying &&
        chatState.currentUri &&
        chatState.currentUri === matched.uri
      ) {
        return {
          execute: false,
          action: 'keep',
          code: 'ALREADY_PLAYING',
          track: matched,
          reason: '이미 재생 중인 곡이므로 처음부터 재시작하지 않고 유지합니다.'
        };
      }

      // 5.5) 다음 곡 예약 모드에서 동일 곡 중복 예약 방지
      const switchMode = config && config.autoSwitchMode === 'immediate' ? 'immediate' : 'queue';
      if (
        switchMode === 'queue' &&
        chatState &&
        chatState.isPlaying &&
        chatState.lastQueuedUri &&
        chatState.lastQueuedUri === matched.uri
      ) {
        return {
          execute: false,
          action: 'keep',
          code: 'ALREADY_QUEUED',
          track: matched,
          reason: '이미 다음 곡으로 예약된 트랙이므로 중복 예약하지 않습니다.'
        };
      }

      // 6) 전환 쿨다운 (기본값 0 = 비활성화; 사용자가 1~5턴 설정 시에만 제한)
      const cooldownTurns =
        Number.isFinite(Number(config.cooldownTurns)) ? Math.max(0, Number(config.cooldownTurns)) : 0;
      const lastSwitchTurn =
        chatState && Number.isFinite(Number(chatState.lastSwitchTurn))
          ? Number(chatState.lastSwitchTurn)
          : -999;
      const hasPreviousTrack = Boolean(chatState && chatState.currentUri);
      const turnsElapsed = Number(turnNumber) - lastSwitchTurn;

      if (hasPreviousTrack && cooldownTurns > 0 && turnsElapsed < cooldownTurns) {
        const currentTrack = findWhitelistedTrack(chatState.currentTrackId || '', catalogTracks);
        const isClimax = (matched.priority || 1) >= 3;
        const isCharPriorityBypass =
          config.priorityMode === 'character-first' && hasSharpCharacterSwitch(matched, currentTrack);

        if (!isClimax && !isCharPriorityBypass) {
          return {
            execute: false,
            action: 'keep',
            code: 'COOLDOWN_ACTIVE',
            track: matched,
            reason: `전환 쿨다운 중(${turnsElapsed}/${cooldownTurns}턴)이라 현재 곡을 유지합니다.`
          };
        }
      }

      // 다곡 예약(queueTrackIds) 화이트리스트 검증 (카탈로그 외 환각 ID 전부 제거)
      const queueTracks = [];
      const usedUris = new Set([matched.uri]);
      if (Array.isArray(safeDecision.queueTrackIds)) {
        for (const qId of safeDecision.queueTrackIds) {
          const qMatch = findWhitelistedTrack(qId, catalogTracks);
          if (qMatch && !usedUris.has(qMatch.uri)) {
            usedUris.add(qMatch.uri);
            queueTracks.push(qMatch);
            if (queueTracks.length >= 3) break;
          }
        }
      }

      return {
        execute: true,
        action: 'play',
        code: 'PLAY_ALLOWED',
        track: matched,
        queueTracks,
        reason: reason || '장면에 맞는 트랙으로 전환'
      };
    }

    function pushRecentTrackId(prevList, trackId, maxLen = 5) {
      const id = typeof trackId === 'string' ? trackId.trim() : '';
      const base = Array.isArray(prevList)
        ? prevList.filter((x) => typeof x === 'string' && x.trim() && x.trim() !== id)
        : [];
      if (!id) return base.slice(0, maxLen);
      return [id, ...base].slice(0, maxLen);
    }

    function createImmersionGuard({ storage, diagnostics = null }) {
      async function getChatPlaybackState(chatKey) {
        if (!chatKey) {
          return {
            currentTrackId: '',
            currentUri: '',
            currentTitle: '',
            currentArtist: '',
            isPlaying: false,
            locked: false,
            lastSwitchTurn: -999,
            lastQueuedTrackId: '',
            lastQueuedUri: '',
            lastQueuedTitle: '',
            firstMsgSeeded: false,
            openingSeedUserTurn: 0,
            recentTrackIds: []
          };
        }
        const all = await storage.getChatState();
        const entry = (all.entries && all.entries[chatKey]) || {};
        return {
          currentTrackId: String(entry.currentTrackId || ''),
          currentUri: String(entry.currentUri || ''),
          currentTitle: String(entry.currentTitle || ''),
          currentArtist: String(entry.currentArtist || ''),
          isPlaying: Boolean(entry.isPlaying),
          locked: Boolean(entry.locked),
          lastSwitchTurn: Number.isFinite(Number(entry.lastSwitchTurn))
            ? Number(entry.lastSwitchTurn)
            : -999,
          lastQueuedTrackId: String(entry.lastQueuedTrackId || ''),
          lastQueuedUri: String(entry.lastQueuedUri || ''),
          lastQueuedTitle: String(entry.lastQueuedTitle || ''),
          firstMsgSeeded: Boolean(entry.firstMsgSeeded),
          openingSeedUserTurn: Number.isFinite(Number(entry.openingSeedUserTurn))
            ? Number(entry.openingSeedUserTurn)
            : 0,
          recentTrackIds: Array.isArray(entry.recentTrackIds)
            ? entry.recentTrackIds.filter((x) => typeof x === 'string' && x.trim()).slice(0, 5)
            : []
        };
      }

      async function saveChatPlaybackState(chatKey, patch) {
        if (!chatKey) return null;
        return storage.setChatStateEntry(chatKey, patch);
      }

      async function evaluateAndRecord({ chatKey, decision, catalogTracks, config, turnNumber }) {
        const chatState = await getChatPlaybackState(chatKey);
        const verdict = evaluateDecision({
          decision,
          catalogTracks,
          chatState,
          config,
          turnNumber
        });

        if (diagnostics) {
          const level = verdict.code === 'HALLUCINATION_BLOCKED' ? 'WARN' : 'INFO';
          diagnostics.record(level, {
            code: verdict.code,
            source: 'guard',
            message: verdict.reason,
            detail: verdict.track ? { trackId: verdict.track.id } : null
          });
        }

        return { verdict, chatState };
      }

      return {
        getChatPlaybackState,
        saveChatPlaybackState,
        evaluateAndRecord
      };
    }

    module.exports = {
      findWhitelistedTrack,
      hasSharpCharacterSwitch,
      evaluateDecision,
      pushRecentTrackId,
      createImmersionGuard
    };

  };
  __modules["engine/llm-client.js"] = function (require, module, exports) {
    'use strict';

    /**
     * RisuPotify 통합 8종 AI 모델 클라이언트
     * - 공식 제공자 5종(OpenAI, Google AI Studio, Google Vertex AI, Anthropic, OpenRouter)은 공식 API 호출 주소 고정
     * - '기타 (직접 입력)'(custom)만 사용자가 호출 주소를 직접 입력·수정 가능
     * - 모든 외부 호출은 API.nativeFetch() 경유, API 키는 risupotify.auth.v1 격리 및 HTTP 헤더 전송
     */

    const LLM_PROVIDERS = Object.freeze({
      host: Object.freeze({
        id: 'host',
        label: '내장 보조 모델 (무키 추천 · 기본)',
        shortLabel: '내장 보조 모델',
        isExternal: false,
        isDecisionOnly: false,
        editableEndpoint: false,
        fixedEndpoint: '',
        defaultModel: '',
        placeholderModel: '',
        keyLabel: ''
      }),
      gemini_decision: Object.freeze({
        id: 'gemini_decision',
        label: 'Google AI Studio · Gemini Decision 2 (1순위 추천 · 선곡 전용)',
        shortLabel: 'AIS · Gemini Decision 2',
        isExternal: true,
        isDecisionOnly: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
        defaultModel: 'gemini-decision-2',
        placeholderModel: 'gemini-decision-2',
        keyLabel: 'Google AI Studio API 키 (Gemini / Decision 2 공용)'
      }),
      openrouter_gemini_decision: Object.freeze({
        id: 'openrouter_gemini_decision',
        label: 'OpenRouter · Gemini Decision 2 (1순위 추천 · 선곡 전용)',
        shortLabel: 'OR · Gemini Decision 2',
        isExternal: true,
        isDecisionOnly: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://openrouter.ai/api/v1/decisions',
        fallbackEndpoint: 'https://openrouter.ai/api/alpha/decisions',
        defaultModel: 'google/gemini-decision-2',
        placeholderModel: 'google/gemini-decision-2',
        keyLabel: 'OpenRouter API 키 (Gemini Decision 2 / Jev / OpenRouter 공용)'
      }),
      openrouter_jev: Object.freeze({
        id: 'openrouter_jev',
        label: 'OpenRouter · Jev (대안 추천 · 선곡 전용)',
        shortLabel: 'OpenRouter · Jev',
        isExternal: true,
        isDecisionOnly: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://openrouter.ai/api/alpha/decisions',
        defaultModel: 'typesafe/jev-latest',
        placeholderModel: 'typesafe/jev-latest',
        keyLabel: 'OpenRouter API 키 (Gemini Decision 2 / Jev / OpenRouter 공용)'
      }),
      host_main: Object.freeze({
        id: 'host_main',
        label: '내장 메인 모델 (RisuAI 메인)',
        shortLabel: '내장 메인 모델',
        isExternal: false,
        editableEndpoint: false,
        fixedEndpoint: '',
        defaultModel: '',
        placeholderModel: '',
        keyLabel: ''
      }),
      main: Object.freeze({
        id: 'main',
        label: '메인 모델 (내부 BGM 태그 삽입)',
        shortLabel: '메인 모델 (태그)',
        isExternal: false,
        editableEndpoint: false,
        fixedEndpoint: '',
        defaultModel: '',
        placeholderModel: '',
        keyLabel: ''
      }),
      manual: Object.freeze({
        id: 'manual',
        label: '수동 선택만 사용 (자동 선곡 끔)',
        shortLabel: '수동 선택',
        isExternal: false,
        editableEndpoint: false,
        fixedEndpoint: '',
        defaultModel: '',
        placeholderModel: '',
        keyLabel: ''
      }),
      openai: Object.freeze({
        id: 'openai',
        label: '외부 OpenAI 호환',
        shortLabel: 'OpenAI',
        isExternal: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://api.openai.com/v1/chat/completions',
        defaultModel: 'gpt-4o-mini',
        placeholderModel: 'gpt-4o-mini',
        keyLabel: 'OpenAI API 키'
      }),
      gemini: Object.freeze({
        id: 'gemini',
        label: '외부 Google AI Studio 호환',
        shortLabel: 'Google AI Studio',
        isExternal: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
        defaultModel: 'gemini-2.0-flash',
        placeholderModel: 'gemini-2.0-flash',
        keyLabel: 'Google AI Studio API 키'
      }),
      vertex: Object.freeze({
        id: 'vertex',
        label: '외부 Google Vertex AI 호환',
        shortLabel: 'Google Vertex AI',
        isExternal: true,
        editableEndpoint: false,
        fixedEndpoint:
          'https://{location}-aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent',
        defaultLocation: 'us-central1',
        defaultModel: 'gemini-2.0-flash',
        placeholderModel: 'gemini-2.0-flash',
        keyLabel: 'Vertex AI 액세스 토큰 (또는 API 키)'
      }),
      anthropic: Object.freeze({
        id: 'anthropic',
        label: '외부 Anthropic 호환',
        shortLabel: 'Anthropic',
        isExternal: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://api.anthropic.com/v1/messages',
        defaultModel: 'claude-3-5-haiku-latest',
        placeholderModel: 'claude-3-5-haiku-latest',
        keyLabel: 'Anthropic API 키'
      }),
      openrouter: Object.freeze({
        id: 'openrouter',
        label: 'OpenRouter',
        shortLabel: 'OpenRouter',
        isExternal: true,
        editableEndpoint: false,
        fixedEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
        defaultModel: 'google/gemini-2.0-flash-001',
        placeholderModel: 'google/gemini-2.0-flash-001',
        keyLabel: 'OpenRouter API 키'
      }),
      custom: Object.freeze({
        id: 'custom',
        label: '기타 (직접 입력)',
        shortLabel: '기타 모델',
        isExternal: true,
        editableEndpoint: true,
        fixedEndpoint: '',
        defaultModel: 'gpt-4o-mini',
        placeholderModel: '사용할 모델 이름',
        keyLabel: '외부 AI API 키 (선택)'
      })
    });

    const EXTERNAL_PROVIDER_IDS = Object.freeze([
      'gemini_decision',
      'openrouter_gemini_decision',
      'openrouter_jev',
      'openai',
      'gemini',
      'vertex',
      'anthropic',
      'openrouter',
      'custom'
    ]);

    const AUTO_SELECT_MODEL_IDS = Object.freeze([
      'gemini_decision',
      'openrouter_gemini_decision',
      'openrouter_jev',
      'host',
      'main',
      'openai',
      'gemini',
      'vertex',
      'anthropic',
      'openrouter',
      'custom',
      'manual'
    ]);

    const CREATOR_MODEL_IDS = Object.freeze([
      'host',
      'host_main',
      'openai',
      'gemini',
      'vertex',
      'anthropic',
      'openrouter',
      'custom'
    ]);

    function isDecisionOnlyProvider(providerId) {
      return Boolean(LLM_PROVIDERS[providerId] && LLM_PROVIDERS[providerId].isDecisionOnly);
    }

    function getProviderMeta(providerId) {
      return LLM_PROVIDERS[providerId] || LLM_PROVIDERS.host;
    }

    function getProviderLabel(providerId, { short = false } = {}) {
      const meta = getProviderMeta(providerId);
      return short ? meta.shortLabel : meta.label;
    }

    function resolveProviderEndpoint(providerId, providerCfg = {}) {
      const meta = getProviderMeta(providerId);
      if (!meta.isExternal) return '';
      if (providerId === 'custom') {
        return String(providerCfg.endpoint || '').trim();
      }
      const modelName = String(providerCfg.model || '').trim() || meta.defaultModel;
      if (providerId === 'gemini') {
        return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      }
      if (providerId === 'vertex') {
        const loc = String(providerCfg.location || '').trim() || meta.defaultLocation || 'us-central1';
        const proj = String(providerCfg.project || '').trim();
        if (!proj) {
          return meta.fixedEndpoint
            .replace(/\{location\}/g, loc)
            .replace(/\{model\}/g, modelName);
        }
        return `https://${encodeURIComponent(loc)}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(proj)}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(modelName)}:generateContent`;
      }
      return meta.fixedEndpoint;
    }

    async function extractResultString(rawRes) {
      if (typeof rawRes === 'string') return rawRes;
      if (!rawRes) return '';
      if (typeof rawRes.result === 'string') return rawRes.result;
      if (rawRes.result && typeof rawRes.result.getReader === 'function') {
        const reader = rawRes.result.getReader();
        let acc = '';
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (typeof value === 'string') acc += value;
            else if (value && typeof value['0'] === 'string') acc = value['0'];
          }
        } finally {
          reader.releaseLock();
        }
        return acc;
      }
      return String(rawRes.message || rawRes.content || '');
    }

    async function callHostLlm(api, messages, { useMainModel = false } = {}) {
      if (!api || typeof api.runLLMModel !== 'function') {
        throw new Error('호스트 내장 AI 호출 API(runLLMModel)를 지원하지 않는 환경입니다.');
      }
      const primaryMode = useMainModel ? 'model' : 'submodel';
      let res = await api.runLLMModel({
        mode: primaryMode,
        messages,
        allowPlugins: true
      });
      if (res && res.type === 'fail' && !useMainModel) {
        res = await api.runLLMModel({
          mode: 'otherAx',
          messages,
          allowPlugins: true
        });
      }
      if (res && res.type === 'fail') {
        const label = useMainModel ? '호스트 메인 모델' : '호스트 보조 모델';
        throw new Error(`${label} 호출 실패: ${res.result || res.message || 'unknown'}`);
      }
      return extractResultString(res);
    }

    function getProviderApiKey(auth, providerId) {
      if (!auth || typeof auth !== 'object') return '';
      const keys = auth.externalKeys && typeof auth.externalKeys === 'object' ? auth.externalKeys : null;
      if (keys && typeof keys[providerId] === 'string' && keys[providerId].trim()) {
        return keys[providerId].trim();
      }
      // Google AI Studio 일반 모델과 Gemini Decision 2는 동일 API 키 자동 공유
      if (keys && (providerId === 'gemini_decision' || providerId === 'gemini')) {
        const alt = providerId === 'gemini_decision' ? keys.gemini : keys.gemini_decision;
        if (typeof alt === 'string' && alt.trim()) return alt.trim();
      }
      // OpenRouter 3종(Gemini Decision 2 / Jev / 일반 OpenRouter)은 동일 API 키 자동 공유
      if (
        keys &&
        (providerId === 'openrouter_gemini_decision' ||
          providerId === 'openrouter_jev' ||
          providerId === 'openrouter')
      ) {
        for (const candidate of ['openrouter_gemini_decision', 'openrouter_jev', 'openrouter']) {
          if (candidate !== providerId && typeof keys[candidate] === 'string' && keys[candidate].trim()) {
            return keys[candidate].trim();
          }
        }
      }
      // 구버전 단일 키 폴백
      if (auth.externalLlm && typeof auth.externalLlm.apiKey === 'string' && auth.externalLlm.apiKey.trim()) {
        return auth.externalLlm.apiKey.trim();
      }
      return '';
    }

    function hasProviderApiKey(auth, providerId) {
      return Boolean(getProviderApiKey(auth, providerId));
    }

    async function callOpenAiCompatible({ hostAdapter, url, model, apiKey, messages, temperature = 0.25, maxTokens = 400, extraHeaders = null, label = '외부 OpenAI 호환' }) {
      if (!url) {
        throw new Error(`${label} 호출 주소가 비어 있습니다. 고급 설정에서 API 주소를 입력해 주세요.`);
      }
      const headers = {
        'Content-Type': 'application/json',
        ...(extraHeaders || {})
      };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const res = await hostAdapter.nativeFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens
        })
      });
      if (!res.ok) {
        throw new Error(`${label} API 오류 (HTTP ${res.status})`);
      }
      const content =
        res.json &&
        res.json.choices &&
        res.json.choices[0] &&
        res.json.choices[0].message &&
        res.json.choices[0].message.content;
      return typeof content === 'string' ? content : res.text || '';
    }

    async function callGeminiLike({ hostAdapter, url, apiKey, messages, temperature = 0.25, maxTokens = 400, isVertex = false }) {
      const sysMsg = messages.find((m) => m.role === 'system');
      const usrMsgs = messages.filter((m) => m.role !== 'system');
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) {
        if (isVertex && !/^AIza/i.test(apiKey)) {
          headers.Authorization = /^Bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`;
        } else {
          headers['x-goog-api-key'] = apiKey;
        }
      }
      const res = await hostAdapter.nativeFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          systemInstruction: sysMsg ? { parts: [{ text: sysMsg.content }] } : undefined,
          contents: usrMsgs.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: String(m.content || '') }]
          })),
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens
          }
        })
      });
      if (!res.ok) {
        throw new Error(`${isVertex ? 'Google Vertex AI' : 'Google AI Studio'} API 오류 (HTTP ${res.status})`);
      }
      const parts =
        res.json &&
        res.json.candidates &&
        res.json.candidates[0] &&
        res.json.candidates[0].content &&
        res.json.candidates[0].content.parts;
      if (Array.isArray(parts)) {
        return parts.map((p) => (p && p.text ? p.text : '')).join('');
      }
      return res.text || '';
    }

    async function callAnthropic({ hostAdapter, url, model, apiKey, messages, temperature = 0.25, maxTokens = 400 }) {
      const sysMsg = messages.find((m) => m.role === 'system');
      const chatMsgs = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content || '')
        }));
      const headers = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01'
      };
      if (apiKey) {
        headers['x-api-key'] = apiKey;
      }
      const res = await hostAdapter.nativeFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          system: sysMsg ? String(sysMsg.content || '') : undefined,
          messages: chatMsgs.length ? chatMsgs : [{ role: 'user', content: '' }],
          temperature,
          max_tokens: maxTokens
        })
      });
      if (!res.ok) {
        throw new Error(`외부 Anthropic API 오류 (HTTP ${res.status})`);
      }
      const blocks = res.json && Array.isArray(res.json.content) ? res.json.content : [];
      if (blocks.length > 0) {
        return blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('');
      }
      return res.text || '';
    }

    function hasUnclosedThinkingBlock(text) {
      if (typeof text !== 'string' || !text) return false;
      const tags = ['think', 'thinking', 'thoughts', 'reasoning'];
      for (const tag of tags) {
        const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi');
        const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
        let lastOpen = -1;
        let m;
        while ((m = openRe.exec(text)) !== null) lastOpen = m.index;
        if (lastOpen === -1) continue;
        let lastClose = -1;
        while ((m = closeRe.exec(text)) !== null) lastClose = m.index;
        if (lastClose < lastOpen) return true;
      }
      return false;
    }

    function stripThinkingBlocks(text) {
      if (typeof text !== 'string' || !text) return '';
      let out = text
        .replace(/<(think|thinking|thoughts|reasoning)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<(think|thinking|thoughts|reasoning)(?:\s[^>]*)?>[\s\S]*$/gi, ' ');
      return out.replace(/\n{3,}/g, '\n\n').trim();
    }

    const MODEL_TRACK_CAPS = Object.freeze({
      DECISION: 250,
      JEV: 250,
      AUX_GENERATION: 500,
      MAIN_TAG: 15,
      PER_CHARACTER_QUOTA: 50,
      PER_PERSONA_QUOTA: 50
    });

    function getTrackSelectionCap(providerId) {
      const pid = String(providerId || '').trim();
      if (isDecisionOnlyProvider(pid)) return MODEL_TRACK_CAPS.DECISION;
      if (pid === 'main') return MODEL_TRACK_CAPS.MAIN_TAG;
      return MODEL_TRACK_CAPS.AUX_GENERATION;
    }

    function getTaggingBatchSpec(providerId) {
      const raw = String(providerId || '').trim();
      const normalized = !raw || isDecisionOnlyProvider(raw) || raw === 'main' || raw === 'manual' ? 'host' : raw;
      if (normalized === 'host' || normalized === 'host_main') {
        return { providerId: normalized, batchSize: 50, maxTokens: 8192, isExternal: false };
      }
      return { providerId: normalized, batchSize: 100, maxTokens: 16384, isExternal: true };
    }

    function selectTopTracksLocally(validTracks, stateText, currentTrack, recentTrackIds = [], limit = 250, options = {}) {
      if (!Array.isArray(validTracks) || validTracks.length <= limit) return validTracks;
      const hay = String(stateText || '').toLowerCase();
      const recentSet = new Set(Array.isArray(recentTrackIds) ? recentTrackIds : []);
      const curId = currentTrack && currentTrack.id ? currentTrack.id : '';

      const scored = validTracks.map((tr, idx) => {
        let score = Number(tr.priority) || 1;
        if (tr.id === curId) score += 20;
        if (tr.personaMatched) score += 6;
        if (recentSet.has(tr.id)) score -= 3;
        const tokens = [
          ...(Array.isArray(tr.characters) ? tr.characters : []),
          ...(Array.isArray(tr.moods) ? tr.moods : []),
          tr.title || '',
          tr.note || ''
        ];
        for (const rawTok of tokens) {
          const tok = String(rawTok || '').trim().toLowerCase();
          if (tok.length >= 2 && hay.includes(tok)) {
            score += 4;
          }
        }
        return { tr, score, idx };
      });

      scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

      // 다중 캐릭터 봇(고유 등장인물 2명 이상)일 때만 캐릭터당 50곡 균등 쿼터 적용,
      // 1인 캐릭터 봇·공통 플리·오토 DJ는 전체 limit을 제한 없이 사용
      const distinctChars = new Set();
      for (const tr of validTracks) {
        if (Array.isArray(tr.characters)) {
          for (const c of tr.characters) {
            const norm = String(c || '').trim().toLowerCase();
            if (norm) distinctChars.add(norm);
          }
        }
      }
      const useCharQuota = distinctChars.size >= 2;
      const perCharQuota = Math.max(
        1,
        Number(options && options.perCharacterQuota) || MODEL_TRACK_CAPS.PER_CHARACTER_QUOTA
      );
      const perPersonaQuota = Math.max(
        1,
        Number(options && options.perPersonaQuota) || MODEL_TRACK_CAPS.PER_PERSONA_QUOTA
      );

      const selected = [];
      const overflow = [];
      const charCounts = new Map();
      const personaCounts = new Map();

      for (let i = 0; i < scored.length; i += 1) {
        if (selected.length >= limit) break;
        const { tr } = scored[i];
        const normChars = Array.isArray(tr.characters)
          ? tr.characters.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
          : [];
        const normPersonas = Array.isArray(tr.personas)
          ? tr.personas.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean)
          : [];

        if (tr.id !== curId) {
          if (useCharQuota && normChars.length > 0) {
            const allCharsFull = normChars.every((c) => (charCounts.get(c) || 0) >= perCharQuota);
            if (allCharsFull) {
              overflow.push(tr);
              continue;
            }
          }
          if (normPersonas.length > 0) {
            const allPersonasFull = normPersonas.every((p) => (personaCounts.get(p) || 0) >= perPersonaQuota);
            if (allPersonasFull) {
              overflow.push(tr);
              continue;
            }
          }
        }

        selected.push(tr);
        for (const c of normChars) {
          charCounts.set(c, (charCounts.get(c) || 0) + 1);
        }
        for (const p of normPersonas) {
          personaCounts.set(p, (personaCounts.get(p) || 0) + 1);
        }
      }

      for (let i = 0; i < overflow.length && selected.length < limit; i += 1) {
        selected.push(overflow[i]);
      }
      return selected;
    }

    function formatTrackCriteriaForDecision(track) {
      const parts = [];
      if (track.title) parts.push(track.artist ? `${track.title} - ${track.artist}` : track.title);
      if (Array.isArray(track.characters) && track.characters.length) {
        parts.push(`등장인물:${track.characters.join(',')}`);
      }
      if (Array.isArray(track.personas) && track.personas.length) {
        parts.push(`페르소나:${track.personas.join(',')}${track.personaMatched ? '(현재 페르소나 전용)' : ''}`);
      }
      if (Array.isArray(track.moods) && track.moods.length) {
        parts.push(`분위기:${track.moods.join(',')}`);
      }
      if (track.note) parts.push(track.note);
      if (Number(track.priority) >= 3) parts.push('[클라이맥스 우선]');
      return parts.join(' | ').slice(0, 260) || track.id;
    }

    async function runSingleDecisionChoice({ providerId, hostAdapter, model, apiKey, stateText, instructions, criteria }) {
      const pid = isDecisionOnlyProvider(providerId) ? providerId : 'gemini_decision';
      const meta = LLM_PROVIDERS[pid];
      const resolvedModel = String(model || '').trim() || meta.defaultModel;

      let res;
      if (pid === 'gemini_decision') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['x-goog-api-key'] = apiKey;
        }
        res = await hostAdapter.nativeFetch(meta.fixedEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: resolvedModel,
            input: stateText,
            questions: {
              bgm: {
                type: 'choice',
                instructions,
                criteria
              }
            }
          })
        });
        if (!res.ok) {
          throw new Error(`Google AI Studio Gemini Decision 2 API 오류 (HTTP ${res.status})`);
        }
      } else {
        const headers = {
          'Content-Type': 'application/json',
          'X-Title': 'RisuPotify'
        };
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
        }
        const payload = JSON.stringify({
          model: resolvedModel,
          state: stateText,
          questions: {
            bgm: {
              type: 'choice',
              instructions,
              criteria
            }
          }
        });
        res = await hostAdapter.nativeFetch(meta.fixedEndpoint, {
          method: 'POST',
          headers,
          body: payload
        });
        if (
          !res.ok &&
          (res.status === 404 || res.status === 405) &&
          meta.fallbackEndpoint
        ) {
          res = await hostAdapter.nativeFetch(meta.fallbackEndpoint, {
            method: 'POST',
            headers,
            body: payload
          });
        }
        if (!res.ok) {
          const errLabel = pid === 'openrouter_jev' ? 'OpenRouter Jev' : 'OpenRouter Gemini Decision 2';
          throw new Error(`${errLabel} API 오류 (HTTP ${res.status})`);
        }
      }

      const body = res.json || {};
      const ans = (body.answers && body.answers.bgm) || body.bgm || {};
      const selected = String(ans.choice || ans.selected || '').trim();
      const probabilities =
        ans.probabilities && typeof ans.probabilities === 'object' ? ans.probabilities : {};
      const confidence = Number.isFinite(Number(ans.confidence)) ? Number(ans.confidence) : 0;
      return { selected, probabilities, confidence };
    }

    /**
     * Decisions API 전용 초고속·초저가 선곡 호출 (Gemini Decision 2 AIS / OpenRouter · OpenRouter Jev 공용)
     * - 선택지 2~255개 제약 자동 준수 (250곡 초과 시 로컬 사전 필터로 압축해 항상 단 1회만 호출)
     * - 확률 분포(probabilities) 상위 1위 곡 재생 + 2~4위 곡 자동 예약(queueTrackIds)
     */
    async function callDecisionModelSelection({
      providerId = 'gemini_decision',
      hostAdapter,
      config = {},
      auth = {},
      recentMessages = [],
      currentTrack = null,
      recentTrackIds = [],
      catalogTracks = [],
      activePersona = null
    }) {
      const pid = isDecisionOnlyProvider(providerId) ? providerId : 'gemini_decision';
      const meta = LLM_PROVIDERS[pid];
      const apiKey = getProviderApiKey(auth, pid);
      if (!apiKey) {
        if (pid === 'gemini_decision') {
          throw new Error('Google AI Studio API 키가 설정되지 않았습니다. [고급 설정]에서 Google AI Studio API 키를 입력해 주세요.');
        }
        throw new Error('OpenRouter API 키가 설정되지 않았습니다. [고급 설정]에서 OpenRouter API 키를 입력해 주세요.');
      }

      const pCfg = (config && config.llmProviders && config.llmProviders[pid]) || {};
      const model = String(pCfg.model || '').trim() || meta.defaultModel;

      const recentLimit = Math.min(10, Math.max(2, Number(config.recentTurns) || 4));
      const trimmedRecent = recentMessages.slice(-recentLimit).map((m, idx) => {
        const role = m && m.role === 'user' ? 'USER' : 'CHAR';
        const data = stripThinkingBlocks(
          String((m && (m.data ?? m.content)) || '').replace(/\[BGM\s*:\s*[^\]]+\]/gi, '')
        ).slice(0, 900);
        return `[${idx + 1}:${role}] ${data}`;
      });

      const currentLine = currentTrack
        ? `현재 재생 중인 곡: id=${currentTrack.id || 'unknown'} | ${currentTrack.title || ''}${currentTrack.characters && currentTrack.characters.length ? ` | 등장인물:[${currentTrack.characters.join(',')}]` : ''}`
        : '현재 재생 중인 곡: 없음';

      const validTracks = Array.isArray(catalogTracks)
        ? catalogTracks.filter((t) => t && typeof t.id === 'string' && t.id.trim())
        : [];
      if (validTracks.length === 0) {
        return {
          decision: { action: 'keep', trackId: '', queueTrackIds: [], reason: '등록된 곡이 없습니다.' },
          confidence: 0
        };
      }

      const recentSet = new Set(Array.isArray(recentTrackIds) ? recentTrackIds.filter(Boolean) : []);
      const recentListed =
        validTracks.length > 2 && recentSet.size > 0
          ? validTracks
              .filter((t) => recentSet.has(t.id))
              .slice(0, 5)
              .map((t) => `${t.id}(${t.title || t.id})`)
          : [];
      const recentBlock = recentListed.length
        ? `\n[최근 재생 이력 — 새 곡으로 전환 시 반복 회피 권장]\n${recentListed.join(', ')}`
        : '';

      const personaLine =
        activePersona && activePersona.name
          ? `\n현재 플레이어 페르소나: ${activePersona.name}`
          : '';
      const stateText = `${currentLine}${personaLine}${recentBlock}\n\n[최근 대화]\n${trimmedRecent.join('\n\n')}`;

      const priorityRule =
        config.priorityMode === 'character-first'
          ? '특정 등장인물이 장면의 중심이면 해당 캐릭터 전용 테마곡을 최우선으로 고르세요.'
          : config.priorityMode === 'mood-first'
            ? '등장인물보다 현재 장면의 전반적인 분위기·감정선에 가장 잘 맞는 곡을 우선하세요.'
            : '등장인물 테마와 장면 분위기의 균형을 맞춰 가장 자연스러운 곡을 고르세요.';

      const keepRule = config.strictKeepBias
        ? '현재 재생 중인 곡이 여전히 장면에 어울리면 __keep__을 우선 선택하고, 분위기가 크게 바뀔 때만 곡을 바꾸세요.'
        : '장면·감정·등장인물이 바뀌면 가장 어울리는 곡 ID를 적극적으로 선택하세요. 완전히 같은 분위기가 이어질 때만 __keep__을 선택하세요.';

      const diversityRule = recentListed.length
        ? ' 새 곡으로 바꿀 때는 가급적 [최근 재생 이력]에 없는 신선한 곡을 우선 고르세요.'
        : '';

      const instructions = `롤플레잉 대화의 가장 최근 장면에 가장 어울리는 배경음악을 하나 고르세요. ${priorityRule} ${keepRule}${diversityRule}`;

      // Decisions API choice 상한: 2~255개. 250곡 초과 시 다중 API 호출 없이 스마트 균형 로컬 필터로 압축해 항상 1회만 호출
      const MAX_TRACKS_PER_CALL = getTrackSelectionCap(pid);
      const finalists = selectTopTracksLocally(
        validTracks,
        stateText,
        currentTrack,
        recentTrackIds,
        MAX_TRACKS_PER_CALL
      );

      const finalCriteria = {};
      for (const tr of finalists) {
        finalCriteria[tr.id] = formatTrackCriteriaForDecision(tr);
      }
      if (currentTrack && currentTrack.id) {
        finalCriteria.__keep__ = `현재 재생 중인 곡(${currentTrack.title || currentTrack.id})을 그대로 유지`;
      } else if (Object.keys(finalCriteria).length < 2) {
        // 1곡 카탈로그 시 Decisions API 최소 2선택지 제약 충족
        finalCriteria.__keep__ = '지금은 배경음악을 바꾸거나 재생하지 않고 현재 상태 유지';
      }

      const finalRes = await runSingleDecisionChoice({
        providerId: pid,
        hostAdapter,
        model,
        apiKey,
        stateText,
        instructions,
        criteria: finalCriteria
      });

      const confPct = Math.round(Math.max(0, Math.min(1, finalRes.confidence)) * 100);
      const selected = finalRes.selected;
      const modelTag = pid === 'openrouter_jev' ? 'Jev' : 'Gemini Decision 2';

      if (!selected || selected === '__keep__') {
        return {
          decision: {
            action: 'keep',
            trackId: '',
            queueTrackIds: [],
            reason: `${modelTag} 판정: 현재 곡 유지${confPct ? ` (신뢰도 ${confPct}%)` : ''}`
          },
          confidence: finalRes.confidence
        };
      }

      // 확률 분포 상위 2~4위 곡을 다음 곡 자동 예약 리스트로 추출 (최근 재생곡 후순위)
      const rankedRunners = Object.entries(finalRes.probabilities)
        .filter(([id, prob]) => id !== selected && id !== '__keep__' && id !== '__pause__' && Number(prob) > 0)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .map(([id]) => id);
      const freshRunners = rankedRunners.filter((id) => !recentSet.has(id));
      const queueTrackIds = (freshRunners.length >= 2 ? freshRunners : [...freshRunners, ...rankedRunners.filter((id) => recentSet.has(id))]).slice(0, 3);

      return {
        decision: {
          action: 'play',
          trackId: selected,
          queueTrackIds,
          reason: `${modelTag} 초고속 선곡${confPct ? ` (적합도 ${confPct}%)` : ''}`
        },
        confidence: finalRes.confidence
      };
    }

    async function callOpenRouterJevDecision(args = {}) {
      return callDecisionModelSelection({ ...args, providerId: 'openrouter_jev' });
    }

    /**
     * 지정된 제공자 ID로 통합 LLM 호출
     */
    async function callLlmByProvider({
      providerId = 'host',
      messages,
      temperature = 0.25,
      maxTokens = 400,
      config = {},
      auth = {},
      hostAdapter
    }) {
      const pid = LLM_PROVIDERS[providerId] ? providerId : 'host';
      if (isDecisionOnlyProvider(pid)) {
        throw new Error(`${getProviderMeta(pid).shortLabel}은(는) 대화 중 자동 선곡 전용 모델입니다. 제작자 스튜디오에서는 내장 보조/메인 모델 또는 일반 생성 AI를 선택해 주세요.`);
      }
      if (pid === 'host' || pid === 'main' || pid === 'manual') {
        return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: false });
      }
      if (pid === 'host_main') {
        return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: true });
      }

      const allProviderCfg = (config && config.llmProviders) || {};
      const pCfg = allProviderCfg[pid] || {};
      const meta = getProviderMeta(pid);
      const model = String(pCfg.model || '').trim() || meta.defaultModel;
      const apiKey = getProviderApiKey(auth, pid);

      if (pid === 'openai') {
        return callOpenAiCompatible({
          hostAdapter,
          url: meta.fixedEndpoint,
          model,
          apiKey,
          messages,
          temperature,
          maxTokens,
          label: '외부 OpenAI 호환'
        });
      }

      if (pid === 'openrouter') {
        return callOpenAiCompatible({
          hostAdapter,
          url: meta.fixedEndpoint,
          model,
          apiKey,
          messages,
          temperature,
          maxTokens,
          extraHeaders: { 'X-Title': 'RisuPotify' },
          label: 'OpenRouter'
        });
      }

      if (pid === 'gemini') {
        const url = resolveProviderEndpoint('gemini', { model });
        return callGeminiLike({
          hostAdapter,
          url,
          apiKey,
          messages,
          temperature,
          maxTokens,
          isVertex: false
        });
      }

      if (pid === 'vertex') {
        const project = String(pCfg.project || '').trim();
        if (!project) {
          throw new Error('Google Vertex AI 프로젝트 ID가 비어 있습니다. 고급 설정에서 프로젝트 ID를 입력해 주세요.');
        }
        const url = resolveProviderEndpoint('vertex', {
          location: pCfg.location,
          project,
          model
        });
        return callGeminiLike({
          hostAdapter,
          url,
          apiKey,
          messages,
          temperature,
          maxTokens,
          isVertex: true
        });
      }

      if (pid === 'anthropic') {
        return callAnthropic({
          hostAdapter,
          url: meta.fixedEndpoint,
          model,
          apiKey,
          messages,
          temperature,
          maxTokens
        });
      }

      if (pid === 'custom') {
        const endpoint = String(pCfg.endpoint || config.auxEndpoint || '').trim();
        return callOpenAiCompatible({
          hostAdapter,
          url: endpoint,
          model,
          apiKey,
          messages,
          temperature,
          maxTokens,
          label: '기타 외부 AI'
        });
      }

      return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: false });
    }

    module.exports = {
      LLM_PROVIDERS,
      MODEL_TRACK_CAPS,
      EXTERNAL_PROVIDER_IDS,
      AUTO_SELECT_MODEL_IDS,
      CREATOR_MODEL_IDS,
      getProviderMeta,
      getProviderLabel,
      isDecisionOnlyProvider,
      getTrackSelectionCap,
      getTaggingBatchSpec,
      selectTopTracksLocally,
      resolveProviderEndpoint,
      extractResultString,
      hasUnclosedThinkingBlock,
      stripThinkingBlocks,
      callHostLlm,
      getProviderApiKey,
      hasProviderApiKey,
      callDecisionModelSelection,
      callOpenRouterJevDecision,
      callLlmByProvider
    };

  };
  __modules["engine/main-tag-selector.js"] = function (require, module, exports) {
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

  };
  __modules["engine/ost-recommender.js"] = function (require, module, exports) {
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

  };
  __modules["meta.js"] = function (require, module, exports) {
    'use strict';

    /**
     * Project_RisuPotify — 플러그인 메타데이터, 실제 Spotify 공식 로고 SVG & 컬러 팔레트
     * 공식 지원 호스트: RisuAI (kwaroran/RisuAI), PocketRisu (PocketRisu/PocketRisu) 전용
     */

    const PLUGIN_VERSION = '0.3.3';

    const RELEASE_CHANGELOG = Object.freeze([
      Object.freeze({
        version: '0.3.3',
        tag: '알파',
        title: 'v0.3.3 알파 — Gemini Decision 2 (Google AI Studio · OpenRouter) 1순위 선곡 지원',
        items: Object.freeze([
          'Gemini Decision 2 정식 지원 (1순위 추천 · 선곡 전용): Google AI Studio(/v1beta/decisions, 무료 프로토타이핑 티어 · $0.10/1M 입력 · 출력 토큰 0 · 120~170ms)와 OpenRouter(google/gemini-decision-2, /api/v1/decisions · 404/405 시 alpha 자동 폴백) 2종 공급자를 추가했습니다.',
          '확률 분포 기반 초고속 1회 선곡 + 자동 대기열 예약: 기존 Jev와 동일한 2~255 선택지 제약(최대 250곡 무손실 1회 판정 · 초과 시 50곡 스마트 균형 필터)을 공용 Decisions 엔진으로 통합해 1위 곡 재생과 2~4위 곡 자동 예약을 환각 0%로 수행합니다.',
          'API 키 자동 공유 & 설정·마법사·미니 플레이어 UI 개편: Google AI Studio 일반 모델 ↔ Decision 2 간 키 자동 공유, OpenRouter 3종(Gemini Decision 2 · Jev · 일반) 간 키 자동 공유를 적용하고 3단계 마법사·고급 설정·미니 플레이어 선택 순위를 갱신했습니다. (기존 OpenRouter Jev 설정은 그대로 유지됩니다.)'
        ])
      }),
      Object.freeze({
        version: '0.3.2',
        tag: '알파',
        title: 'v0.3.2 알파 — 모델별 동적 상한(250/500곡) · 50곡 시간차 로드 · 통합 연속 AI 태깅',
        items: Object.freeze([
          'Spotify 500곡 시간차 불러오기 통일: 봇 연결 플레이리스트·제작자 스튜디오·기본 오토 DJ·좋아요 표시한 곡 모두 50곡 단위(200ms 간격) 페이지네이션으로 최대 500곡까지 실시간 진행 표시와 함께 안전하게 불러옵니다.',
          '선곡 모델별 동적 상한 & 스마트 50곡 균형 쿼터: OpenRouter Jev는 최대 250곡 무손실 1회 판정(초과 시 다중 캐릭터·페르소나당 최대 50곡 균등 필터), 보조·외부 생성 모델(Gemini 3.8 Flash · 4 Hydrogen 등)은 최대 500곡 전수 선곡을 지원합니다. (1인 봇·공통 플리는 제한 없이 500곡 풀 사용)',
          '통합 증분 AI 태깅 엔진(오토 DJ + 제작자 스튜디오): 외부 API는 100곡 단위(maxTokens 16384), RisuAI 호스트 내장 모델은 50곡 단위(maxTokens 8192)로 자동 분기해 미분류 곡 전체를 400ms 간격으로 연속 태깅하며, 배치마다 즉시 저장·[태깅 중단] 버튼·잘린 JSON 부분 복구를 지원합니다.',
          'Thinking 모델 maxTokens 보강(보조 선곡 2048 · OST 추천 4096) 및 모바일 Zero-Lag 보호용 제작자 스튜디오 50곡 더보기/페이지네이션·오프라인 제작기 동기화 적용.'
        ])
      }),
      Object.freeze({
        version: '0.3.1',
        tag: '알파',
        title: 'v0.3.1 알파 — 설정 메뉴 배지 중복·세로 줄바꿈 수정',
        items: Object.freeze([
          '형제 플러그인 잔존 배지 자동 정리: 장미서재·창냄 등 다른 플러그인과 함께 쓸 때 호스트 설정 메뉴 버튼 DOM 재사용으로 [설치됨]·[작동 중] 같은 외부 배지가 RisuPotify 버튼에 겹쳐 남는 현상을 자동 정리.',
          '좁은 사이드바 텍스트 세로 꺾임 방지: RisuPotify 메뉴 버튼에 줄바꿈 방지(white-space: nowrap · word-break: keep-all) 및 유연한 배지 줄넘김(flex-wrap: wrap) 보호와 18px 아이콘 정렬을 적용해 글자가 한 글자씩 세로로 꺾이지 않도록 개선.',
          '고아 배지 회수 및 깔끔한 언로드: 다른 플러그인 버튼에 남겨진 RisuPotify 배지를 자동 회수하고, 플러그인 해제 시 버튼 레이아웃 스타일을 원복.'
        ])
      }),
      Object.freeze({
        version: '0.3.0',
        tag: '알파',
        title: 'v0.3.0 알파 — 변경 사항 팝업 · 초기 권한 4종 · 자동 업데이트',
        items: Object.freeze([
          '변경 사항·사용 설명서 팝업: 새 버전 설치·업데이트 후 설정창 최초 진입 시 자동 안내(확인 후 동일 버전 재표시 안 함) 및 상단 [변경 사항 · 설명서] 버튼 상시 열람.',
          '초기 권한 4종 일괄 획득: 설치·업데이트 직후 DB 읽기·화면(DOM) 제어·채팅 스크립트 훅·DB 쓰기 권한을 한 번에 점검·요청.',
          'MiroseV 통합 브랜드 & 네이티브 자동 업데이트: dist/risupotify.js 고정 경로와 500바이트 헤더 규격으로 RisuAI / PocketRisu 자동 업데이트 지원.',
          '라이선스 단일화: GNU AGPL-3.0 단독 적용.',
          '알파 테스트 주의: 초기 알파 버전으로 일부 환경에서 불안정하거나 오류가 발생할 수 있으며, 문제가 생기면 [진단 로그] 탭에서 비밀키가 제외된 로그를 복사해 제보해 주세요.'
        ])
      }),
      Object.freeze({
        version: '0.2.0',
        tag: '누적 요약',
        title: 'v0.2.0 — 간편 로어북 단일화 · Zero-Lag 2트랙 UI · 오토 DJ',
        items: Object.freeze([
          '설정 메뉴 1줄 알약 배지(연결됨 / 초기 설정) 및 Zero-Lag 2트랙 UI(고르기 vs 확정하기 완전 분리).',
          '[리스포티파이|...] 1줄 1곡 간편 로어북 문법 단일화(메인 프롬프트 토큰 0 소모) 및 첫 메시지별 고정 BGM · 오프닝 2곡 자동 예약.',
          '페르소나별 전용 BGM(로어북 태그 · RisuPotify.Persona.List · 공용 저장) 및 봇 로어북 부재 시 내 Spotify 라이브러리 자동 오토 DJ 폴백.',
          '끊김 없는 다음 곡(대기열) 예약 전환, OpenRouter Jev(1순위)·내장 보조(2순위)·외부 8종 AI 모델 지원.',
          '4종 화면 테마(스포티파이·장미서재·백합정원·블랙앤화이트) 및 자유 위치 이동 초경량 플로팅 미니 플레이어.'
        ])
      })
    ]);

    const BRAND_META = Object.freeze({
      brand: 'MiroseV',
      authorCredit: 'MiroseV',
      profileUrl: 'https://github.com/MiroseVenner/',
      repoUrl: 'https://github.com/MiroseVenner/MiroseV-RisuPotify',
      updateUrl: 'https://raw.githubusercontent.com/MiroseVenner/MiroseV-RisuPotify/main/dist/risupotify.js'
    });

    const PLUGIN_META = Object.freeze({
      name: 'risupotify',
      displayName: 'RisuPotify',
      headerDisplayName: `RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand}`,
      menuId: 'risupotify-settings',
      apiVersion: '3.0',
      version: PLUGIN_VERSION,
      license: 'AGPL-3.0-only',
      brand: BRAND_META.brand,
      author: BRAND_META.authorCredit,
      profileUrl: BRAND_META.profileUrl,
      repoUrl: BRAND_META.repoUrl,
      updateUrl: BRAND_META.updateUrl,
      updateFileName: 'risupotify.js',
      links: Object.freeze([
        Object.freeze({ url: BRAND_META.repoUrl, label: 'MiroseV GitHub' }),
        Object.freeze({ url: BRAND_META.profileUrl, label: 'MiroseV' })
      ]),
      description:
        '공식 RisuAI · PocketRisu 전용 Spotify 연동 AI 배경음악 플러그인 (비공식 포크 미지원)',
      supportedHosts: Object.freeze(['risuai', 'pocketrisu']),
      noticeUnsupportedForks:
        '공식 RisuAI와 PocketRisu만 공식 지원합니다. 그 외 비공식 RisuAI 포크는 지원하지 않습니다.'
    });

    const LOREBOOK_META = Object.freeze({
      ENTRY_NAME: 'RisuPotify.Music.List',
      ACTIVATION_KEY: '__risupotify_music_list__',
      PERSONA_ENTRY_NAME: 'RisuPotify.Persona.List',
      PERSONA_ACTIVATION_KEY: '__risupotify_persona_list__'
    });

    // Real Spotify UI/Spotify Logo and Text Default Color.svg 공식 원형 마크 벡터 그대로 사용
    const SPOTIFY_MARK_PATH =
      'M117.34 0a117.34 117.34 0 1 0 0 234.68 117.34 117.34 0 0 0 0-234.68m53.82 169.239a7.307 7.307 0 0 1-10.064 2.432c-27.558-16.835-62.224-20.638-103.074-11.31a7.31 7.31 0 1 1-3.255-14.253c44.691-10.226 83.036-5.824 113.96 13.08a7.326 7.326 0 0 1 2.432 10.051m14.34-31.947a9.153 9.153 0 0 1-12.569 3.017c-31.536-19.39-79.62-25.002-116.929-13.679a9.165 9.165 0 0 1-5.312-17.508c42.622-12.93 95.593-6.658 131.805 15.588a9.153 9.153 0 0 1 3.018 12.594m1.247-33.282C148.926 81.564 86.527 79.494 50.428 90.468a10.973 10.973 0 1 1-6.372-21C85.492 56.875 154.4 59.319 197.932 85.157a10.975 10.975 0 0 1-11.198 18.879';

    const MENU_ICON_HTML =
      `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 234.68 234.68" style="display:block;width:20px;height:20px;flex-shrink:0;"><path fill="#1ed760" d="${SPOTIFY_MARK_PATH}"/></svg>`;

    const HEADER_LOGO_SVG =
      `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 234.68 234.68" style="display:block;width:32px;height:32px;flex-shrink:0;"><path fill="#1ed760" d="${SPOTIFY_MARK_PATH}"/></svg>`;

    const STORAGE_KEYS = Object.freeze({
      CONFIG: 'risupotify.config.v1',
      AUTH: 'risupotify.auth.v1',
      OVERRIDES: 'risupotify.overrides.v1',
      CHAT_STATE: 'risupotify.chatState.v1'
    });

    const LEGACY_STORAGE_KEYS = Object.freeze({
      'risupotify.config.v1': 'risumusic.config.v1',
      'risupotify.auth.v1': 'risumusic.auth.v1',
      'risupotify.overrides.v1': 'risumusic.overrides.v1',
      'risupotify.chatState.v1': 'risumusic.chatState.v1'
    });

    const CSS_MARKERS = Object.freeze({
      BEGIN: `/* RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand} | RISUPOTIFY-MANAGED-BEGIN v${PLUGIN_VERSION} */`,
      END: `/* RISUPOTIFY-MANAGED-END v${PLUGIN_VERSION} | RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand} */`,
      LEGACY_BEGIN: '/* RISUPOTIFY-MANAGED-BEGIN */',
      LEGACY_END: '/* RISUPOTIFY-MANAGED-END */'
    });

    const SPOTIFY_CONSTANTS = Object.freeze({
      DEVELOPER_DASHBOARD_URL: 'https://developer.spotify.com/dashboard',
      WEB_PLAYER_URL: 'https://open.spotify.com/',
      AUTH_ENDPOINT: 'https://accounts.spotify.com/authorize',
      TOKEN_ENDPOINT: 'https://accounts.spotify.com/api/token',
      API_BASE: 'https://api.spotify.com/v1',
      DEFAULT_REDIRECT_URI: 'http://127.0.0.1:8888/callback',
      SCOPES_PLAYBACK: Object.freeze([
        'user-modify-playback-state',
        'user-read-playback-state'
      ]),
      SCOPES_PLAYLIST: Object.freeze([
        'playlist-read-private',
        'playlist-read-collaborative',
        'user-library-read'
      ]),
      TOKEN_REFRESH_MARGIN_MS: 120 * 1000,
      MIN_RATE_LIMIT_SEC: 5,
      PKCE_TTL_MS: 15 * 60 * 1000
    });

    // Real Spotify UI 정밀 모사 컬러 팔레트 (#000000 / #121212 / #181818 / #242424 / #1ED760 / #FFFFFF / #B3B3B3)
    const UI_THEME = Object.freeze({
      bg: '#000000',
      overlayBg: 'rgba(0, 0, 0, 0.88)',
      surface: '#121212',
      surfaceAlt: '#181818',
      surfaceElevated: '#242424',
      surfaceHover: '#2A2A2A',
      border: '#282828',
      accent: '#1ED760',
      accentHover: '#3BE477',
      accentText: '#000000',
      whiteBtnBg: '#FFFFFF',
      whiteBtnText: '#000000',
      textPrimary: '#FFFFFF',
      textSecondary: '#B3B3B3',
      textMuted: '#8A8A8A',
      danger: '#F15E6C',
      dangerBg: '#2C1417',
      warn: '#FFA42B',
      warnBg: '#2B2112',
      okBg: '#12291A',
      fontFamily:
        '"Spotify Mix", -apple-system, BlinkMacSystemFont, "Segoe UI", "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    });

    module.exports = {
      BRAND_META,
      PLUGIN_META,
      RELEASE_CHANGELOG,
      LOREBOOK_META,
      SPOTIFY_MARK_PATH,
      MENU_ICON_HTML,
      HEADER_LOGO_SVG,
      STORAGE_KEYS,
      LEGACY_STORAGE_KEYS,
      CSS_MARKERS,
      SPOTIFY_CONSTANTS,
      UI_THEME
    };

  };
  __modules["ui/brand-assets.js"] = function (require, module, exports) {
    'use strict';

    /**
     * RisuPotify by MiroseV — Ultra-Lightweight Embedded Brand Assets (iframe & offline studio only)
     * Generated by scripts/build_brand_assets.py (Zero-Lag budget <= 55 KB total)
     */

    const BRAND_LOGO_DATA_URI = 'data:image/jpeg;base64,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';
    const BRAND_BANNER_DATA_URI = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHCAkIBgoJCAkMCwoMDxoRDw4ODx8WGBMaJSEnJiQhJCMpLjsyKSw4LCMkM0Y0OD0/QkNCKDFITUhATTtBQj//2wBDAQsMDA8NDx4RER4/KiQqPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz//wAARCADfAggDASIAAhEBAxEB/8QAHAAAAwADAQEBAAAAAAAAAAAAAwQFAQIGAAcI/8QARBAAAgEDAgQEAwUGBQMCBgMAAQIDAAQREiEFMUFREyJhcTKBkRShscHRBiNCUuHwFSQzYnKCsvE0kgclNkNTwmNz0v/EABkBAAMBAQEAAAAAAAAAAAAAAAECAwAEBf/EACcRAAICAgICAgICAwEAAAAAAAABAhESIQMxIkETUQRhMnFCUoGR/9oADAMBAAIRAxEAPwD5huZcL1FV8pFHliREqq2jVnXk75FSrcZugdBYAEkCmoES5nSFF0IpJdz2qqJsp8Mtpby5a6kGiMMSp6L7Vc4az+E62+FXWxMz79enf3pUtDDbhpz4duuyRdX9/wBPrSAkluIcPMIbfUTpXmQSTk+lOtEnsvScStrRmMQa5uSMFyc/f+QraCa9Xh0Oq48G30k4i+L1yeh3qdZEyQiC2hDI4EZkZMYJP3n1NdRDwe28pu5jcSqANCDOMe1MI9HNuIC2VV5ZM5z8YPbOdqwsc5kMkMOnAwCO/faumu0FrA7xQRxhRtrO/wBB+tToiFjCNKWYbnQudzz71qNYlGt6xGQisMYbTgj23oEjPLKVLhiM/CowfWqF+6x2xI8XW2y6iRSljCqREuxVnGF9vwrfoIGKKfJ8LTn/AHdfasSwsvlntCg/mA1f2K66zgE9ixmRZWLZOBvy7UhcosR027HJOPDbcD8xWo1nPqUDBbOWRNWxVjtW321o9K3Eejorr8Jqg1nBMvhzx6ZP5s8z6Gk7i1nhRlGZY8YI21elHaDpj1tDHeW2mNhk/wAPNT+hqZdWDRyFHUkfynn/AFoNlNLDPqsyUfO8ZO1XEuk4ugh0iKXm5J3H/H1rJg6ObkZ4y0cTFsc3Izo/WtRGFUeEd+erOdXvVG4tGtXMZXSM7N+v60k6NExZQcc2UdPUUaDYAHUSGHoymhTQlSGRsEfC35GmZF8RVdPix5W6EVhHTwz4u2+kqeee1Zq+wp0KGP7SEw+mVNsHbT6e1Et55JhoUDxF5knYfrWlzbOrh2jIxvpPNl9fWvNFoMdxbDSQpZhjGRkY/GpJsYI8ZjYyKWdh8ZPMiiBSyctSnr3FMRMs0ayqMhueD1rRF8GTwx8LeZMdO4qi0ILJGQ5jOcjceoomOWk4kU5T37fOt5SXBdOcfmBJxnvQriWOSNH6ZyCDzpXNJDpW9m7zKdLZ2I+lL/agLgPGQWI0kHr2obN4owB5c8gRlqDk+JvkKOdRc2ykeNU2zeWaWR8M/wBOftWoVFTIx64oUjB/Ko3Hc4piS1lMKGaPSFOkLvuSM/dtSbYzSjVC02CFkQ530n8qEM5we9Vp7Lw7ZoyMSY3GN8ipeBqypJBOd+fKjF2BjdnGZ7cCQf5eJjq0gZJNMBLe1IlSMToNnimXn7Gg8MZo42idvCS4ziQkgY5EfOmLuQW9uykxyNIukMCDjYj7qNuwaoweHxvG1ykGUiVXkIbCtq/hAHLntQbi0trW7jS5LrqIZ0U5Cqeg5nI250T7LLcqstpCYLfIVdTkeI3oO9dBwfh1m1mJfAUyMSGMg1HPX2qiVuhG6OYksopyf8Ptrx/9zqMfdWkfB7+TXpibyHDAkbfU12aBoXa2didIzGT1Xt8qBdYt5UuWIAOEkXO7L+opsELmzjZ7C7t1LSwsFHXA/I0FVlPwqTtk4ztXWcR4haPG0KAuCMcsCo9tI6KfAQKcnzLtnNI0rHUnRL1sDuDn2r3ig9vwqo0PiEmXBP0++gT2ka+ZWHs29JoaxMMGrOE6j7q2KRliWVV7AbA1o0IHm8yrnpWoNntKnkfoaHg+JjJrd4ZVUMTt9cVpgnG4znmKxggCruOdeaRc/pWiR6t2NGWNRjC5PrQMCMhzjB9qyBIeW3zxW+kGY9OXy2pl0RYwQcHqMcqDlQUrE1jYnmB61kRAgtkY6k9KIANDMxAUHn+lZihecjI0xjktGzJWCUFziFcD+Yj8BTMdoNmfzMe5pyOIJGFUAGstGFUMWG/Qb0jkUUaAeGqjJ+gFe+BcKvM9aNqBGkIc55k1uEJQlF5Y3xmhY1CLly2MFa86yaimQcelMmJgcuQB6mvDCsCoyPatYuLEHwI+XnFbCYhFQj0xijiJdQL509RigtHmTYEdQO9FMVxZhmOACQMUCcgkMo2G1MN5xpA3HyoTRNIFRdlydzTIWm3oJzVQ2wYHfNCddTDUQuF3NE316idXTNAuANYAJO29H3oMtaDDzNhAcAczXq9GOXrXqw1gYCyzsVbThGyfTFVeG+Fb2zXc4y5PkQfxGo2CZtI/i2qpCQ7KWlEYQYjz/fvTrsixpg8n+bvHUEhgqODhcfnnlRuG27XIQzKWjG6xLzJ7selAtoPtVwZXbFrG50sRu2/3mqIvIYLNFkOrOSIk2J35sfyp0TZdt2SaaCFQrqhLGJPKgAHfruasteQRRafHCgc47deXzriLe5nvpgAVRQMADyqoroeH2ANukjvrDb6QNvrTrfRNr7AcQ4khkTw7f4W1apG1E0jJxO6kOzaQdvKtXobSCaCUmFBNE2OWduh+e9TiRHNOpY5IBT071qZlQmBJOMzGTJU4JXOKFDxCWFisirIv0NV4pMXCsWBXw915ZOaNd2cMzoyohV8s2V3FamjWgfDOJwKSUdoj/JjY/LlVK6jR4zLOp1t/ED8I7elcrc28du66HK5JGDvT9lxCeBAkmSnQNy+Rrddmr6G9LDfPioeo54/OirEJEBhIZf5SfwPSl0ljkkLQsI25sjcj/fcVkyeOxK/uts/8/wCnrTGJt3aLLOXgyhXYvyOe1A1A/uighuEIMbrtn2qtKDM2VAjlQYx0x29RSc0KzoRukqnl1U+/ahQbG7O6S/T7NeKFuANieTikb6weCQLnKMcIx6H+U/lSOrSdM8pjuIR5GJ59qp2923FLR45MJoGJEHNv0FZM1URXR4ncRjUucOf4UPfP5UVrX7O/ja9UyjL56r6U4uIS8EvJVwAF2YHritYsKrIxYmNCUbuvT9KDYRV8TtpVhnmrHr61PIKyuoLeCVJ2GdGDkjHamkUhxGpyScqAM+4oN+MysI1KdcZ31Dn9d6m37GX0aWEht7ow5GiXdQeh6Z7UWWXR5ZPj1DBONv7G1S5mkkYSEk77E0yipGA7NlueWPKlcnVIerCSTyXL6hGAPTbNCMISM5b78AVtHrkAWPCr1ZhtRYLSeVTcRxvJEnOTOM+i/rSbbsZNR6ESTGNIyWbltTUdhLLC80qnQi5yQdPtt196qWNu8V9IPAypAwpwSh58z1FWrZEso5VSKUrI2pEK5A+n1qsYWJLk2c6LFFVGWaN2dWwNuQ79jj8KamjkWwbxSLvQVCTpJqCAb6cdM1ZP2HwTHIANRJYlCpJPPepzmJJ4oDM8ULAaRGQSSTjfPbr71nGhVKydPMzRRvHCya21Mx2U4PIdMYqNPH4NxNH0V9vbFXr2C44fdopfxbc6ihYcsjB271M4hGPtoI82uNW29sVH+LostqzW2IbhbGSIsImyshbIG48uPXNGhit7yeacqsEEQyqKCc+ntSY0SQQxIgEpY5Ydv7zVWN3jV44Y1RCoQg9QO/rVLE6H7a7milhW4mWOJRpVXT+/SiTcVt7e7d7c60kHmXl5u4qQ4JOqSQk0LxYkJ0jcb7UcmhXFN2ULriN3durIgj0fCRtik3ieTzTSkk+tZVriVQUTSv8AM21eW0uLgEgkjltsDQchkvo0zDCp041Y270FJiMiNTg9aZNo1sQ8kYkQ88c/6UadI2skmj+APj29/upb2EUhhnuYy+sKM4AHU1q1qviCNdTy9cnlTFvL4XDXx8bOQoqgnD5LWBWJUyOpckEH5UG3YLVWTG4cxjBYjDHAqdMn2dsOuRqBDZ5eldPdsPs8arjI07kfT7s0nPbJLakMApZvKW586SM3VsdpXSJM+DEZNI8Ntwc/SkB8S+9MtGiERsnmXPI/F2pf+NT606SRrsLGBpJPPG1b8oiuBknINYgDbYGR0pkRM6aTjYZJPagN+xMgmcgb7D8KIFYkgLp6Mx+tauNNwwxtgfhWzanIiXOp929ugosCPQRG4kGkHwk5bc/WqaRiNMM6g52XNZihRIghcDlsN6Zgs43BbJAXdmbYAdzUpSLxjSBCNGXXr2zjYUVoAEXVGqg7hpW05+XX5Ch3N/FZ6o7RCzLzc8x//n8fUcqng3FxI/jTiJQAznOM539yfegot7NKaRRwiDGsA91jb8wK0IVx/qn/AKkYD64NQ/KW3GRnejvBGsg8CbIIJyBuD0G1Nh+xPkKbQZiLOwK7eZCGUe5HKvLHHt8R+fpU6CW5RoXRjJJISAAcOPTPOnoZgxyAIZsZIddIOe4/hz/MNu4FK00PGSZkqqjKqCfr+Na38sczqIwV0qBuMcqYSQuxUBkZThlOxU+tAeAFyzFMjqWFNCeKa+xmrEpIy0mpU2Axz3rRh+7BOcgc9hjfcU1KW0ERuu2xxnNDEEcyNM7eDHnG57fnWTJKXxu/Qidz2HY9a0mcNgBQo79TTDxEL4hBMecjJ3IoMpjfSIgwY8gRT2JOWTsKjDSABgZr1ejjIcB84r1YMegEa5mJ7KSKcZmOIUwO7BtsbfpStsheXrjBzg0/DGFiaRtsjC017EocS+WK2VI0KyrsAeSDuO5Peh29oznxJVOM7KTjPvW/CrUSAkDVKvJfzqh+/WLw5Yw2DsUO/wBKrDyJS0a2c8sRRd0I5ryB9R3rorG40RnTunUDp6iudQo40Eg7/CdiPan7a4ktSFQ6mYbE8wPUdat0iT2WPGFtOtxqGk7MM/Ep7fjU6/dTOksSuUY4BOBnP9cVp4qQyB0fxmccuZ+Xb2ohhnlgMfiKkZUtGo365xmlsAoJpBN/pNsmcAjlmqNleqWIkOn+EatuVT/s5RjIk7f6erJUd+VbEyQoIpUDxru5QZ9cGjsJUvrRbi3+0oMPyUdh/WpcLs5VAwCLkEkZz/femYbmQKdGp7XqM749PT0r00SsdUABBHMbL/WigCV5auMPAdYPTGD8qPZ3ouUEVxs4+Fhsc14KFYFyXYbDOwHsKU4hCufEtyQwGp06+9K1Wxlsphi50E4lXdWHUfp3FL3EviMvgr/mE2bfYehPakba4e7QqX0um+RzP6Cik6I1kVdKDykD7x8q1mo2ngaW2+0xktOu5JG3qMdMUr4i2csN5FJqz5XTHNQAMn55o7XDxzYVsFzuRyz/AFFS55DA7odXhyZJQHY0jYyRc4i0T+HNF5hjUqjfIPP+/Spl24SEEyDCkkeoPOk4LqfwEjTA0ZAY8wK0k8NceIxd8bf+KVyCom5uHkC+DGE0fxjagkBXDOxZunX6CtokmnOIxpUEDPrRQiRgnScj+Ln99TbZRUuhCbKSMo2UnUAfWnbS1D2b3WSZFI05oV9CNcZGNwcgdOtHgaVeH6FKkM2kL1zQ7D0bLbvPOYUK6Nfw9GPb6b11NsVh4fEMLnSAAp2JNQbcSLCUjjckHShDjZxuTT9vOWVCY5Asa4AAzg9c/wB9a6IKiEtjElsEuYpigbBy8gPLrk/OnolZvOR5mGw7DtU57pW0odSrnLZU/If32ppL1CulZRqbbJyMetPpCbYfSpDSyELFHvk9T3qRxFZbu4jlt4ifBIZBp2Iz1roLUxuNClSmNIGc11fCbO1e3jlfGv7LuB3Vq4PyuWUWkjt/H44tWz5zPFFxKwcrEIZIhl1xyPYenWuc4gjQ+CQNLNENRxzBr6LxJY47e4kjXKu7E4Hyr5/xstpjbB28p2GOv60kZudN+x5QUbSEuFkLK8mCSPKvuaenE4IDIEJOAOZpThbgssenAEgZmz7V0NpGZhJdkZGdKAjkP610N0Qf7JH2GUHXNEzpjOM9O9EuYIltA8QGkg9MGunEAnvI9IGyjOO3Wue4pCYJJYlOY2BdcdKWMsjNV0Yhhe4ktbVDguoLY22qzHcRWeVcDSqEaQu/PH5UjwIShHuwuSulQc9qY4tKbqQtEEUAgNqOBk0sldo19ESWaIXDtE+rVy2I+VIPNkSKWIBwcdzT8cTXdzItwMIRyQYA9KWu7eJZCF1KRy3yD6+9KpeilePQThrLPexo2plBJC9zjYVbnuT9mKOCDtoUdT0rm4BpuwzswOc5UdcVWe7d5IhHC7+YlQV57dKdxy2TbrRmRJi7qZlLxAEJjY7VgSrLJHK4BAGydNu9BdpzKqSaInQ5yT3+tChgLIS0pGTgKg5nNZRfszkl0C4vAEkEmBk76alAedccs1XmijjiBw+tW8wY1MKaZ9HZ8UyVKgp3sYttXhghtxvj2piPQUYlSc7D0FaWcTPCxVclRk+395pu2jI4c8nlwTpx1qbkkxlFtEwqPtW/LSM+2KY4aiu7TuCSc4AoNzs0rdSqr9RVDh8RCKAuV67UZPRSCtjMMKucY3xnJbAHqfSlry+Xxltkdo4gfOwG49ff8BtzzRruc2ls+VAaQeTYf3zH3YqkI7W0SytYrGCT7VGCLmULIZH05IIIzjpkEc6knW2PJ3pHOOYYHkXJNs7AKR1FY+z/AGlyYWItww1O4A0k/j7VbX7JDFcS2VoEufAkfEihwmBsEz0O7d9sZqbE6raWsIJLZYEjmC24Yd/79KqpWLxcanK2Dk4fArmMl4yB8bMDk9iADilpIms5DI0XiRK2khiCFb1x91UWhcLIzAIRt4j5Cj588+gFLyPCbe4VWPnCrk8zg7tjoNgB8qyZ0z4YtPVGDDeWzxTXFq8Jk/0sx7OCOQ9e3WjycH4pPM9wsUaSLzTxBrHbV64705w2a7j4VCsONa27OWbfQus6SOx3IB7GlZ7xLTiUPjpK8MMSsixvjEhAYse+c4+lLnJ6RyKloXRvGhxp03EW2D2HNT7cx6ZHSt49EsWpT8gKSE5m4hJORoEpLcsj0+n603HpiuGQDCSDWozy7j5HIoNUPF3o3WIBCQCxJJySNt6QuE1sSXCaScK3WqLyBVA0AYHM0tcss0sdvbrqdj8WMZNNG2wcipJGkDi4ntoJjpg5HHX1pS9tvAuHRW1Kp2I3xTtxZzRW8k2kKqSadj6f1pfiCywnwXj8MYBPrVqajTRJ6NIHZ3Gsk9s16sRqdRGRgYr1TGjYawUtEdiMtjPy5V1/A+DW15dRxyqc6Rp32zkfkTXKcPOLPUOYl/Kumsr2e2PjwKNcYyVPbFR5U2nRTjpPZ0PHeBW3CpgUUqyFR5Dz2JP4CuYuruFZDlJR7Lmqdzxe94rbmSRMqWyHz1wBioV3aXayDOG1HYJuaf8AGU4oTncWEW9tW2fxMdmjzWbe7to1ZhKyuT8OCRjt9KTW1uGjLRvEwXnvgj3Fa20N1cQtLGFKqcHfltmuvJs5XFIsWl5bKDK90qzvudtgO1GN/HnTHNECxyCG8oPf09utRIIrqePXHCHXOM7Vgs6voaFSw5gEGjkwYouakPw3cJPQHGOecc886zE6uuGOrBOV1Dc+p6/KoDPhiDBuOYxWFOsnRbs3sM0cgYl4kW0gchTE7bop2B6USF5BKYhpVHGpeuO4rnDzAMDgnkN962DqjAaJUbpuRWzNidBPAdyWc+nIfdS/hJthAMnzbc6lG5ONpph/1GhNMzf/AH3Puc0c19GxYxN/kL4SRZMRY6fUU/LcRq2on91IM5Peo0shkTDS5xyG1ejYYGxdh35CkyGoZaVnXTGuFB2dueOlLTY3yxZuZoqxyy4ywVaI0JVSpxpIwMUrYyFLZC5YFtKA5OOdGjhHjAxrkE4UnfJoUBZY5OWWxVK0uUhnXMOoAAfF9Pz+tD+zN0hy1skYESoHIIGM9etaXdksVxBbMfJMdhqIwe+3PsKd4fcgvlojksSd+9WoP2W/xG3a9mnZnKs2eWNJxj8Kny8keNIbj43Ns4m/tmgTwmGfCbKt3BB50GySQgOAMRjWT9wqxx5CiYkcvIq4dyOe5waR4Y4+yyLq3ZkBAGTgAn5bmtB27GmqQ1LdQ2qRpqV3QHOk8z3P1rWzvIcLGCPN5mZmxgmpdxbMcsdiWO3rnH60EHwimgnWBh8/iKePI30T+NUdTFhsyA5DnI9uQo8DAzNg8vKM/f8A36UhaTQpZAmQBgM6TJq6dKctzFHEpaVDpXJww9zXSnZBjkcoWbJUeQdup/p+NaXV/wASt54UtZvLISiYONOTkg0GKVDEC+NxqbflnehwTKY1aXGpiXX/AG9vurn5eGPJ2X4uZ8Y7OdFsElfWyrqdxtnf+/pXIccmiAaLdmRyoODyq3rNwrksys4Iye3So/GCJOG6j8evBz8qhiotKiym5WK2sMaWUVwA2uQnJPIYO2K6sRmG1SJCpJRUxjka55mUcNsk1bqn5mrJtBcQ28jXUriSULjYd+3tVayZJyoyrLa5BlIDEq4ZuY5g+lI8buIrlUaF1d1jIfTTknDYlNsywq2qUjzMSWwp559qX403+QjCxCMb4wBg7elFQrbFy3o24e054WkUVnI+ckvnSp37mtMX0rN5E/1HVhkE9M7/AEpywuvC4daAgkaMHb1NawsskdyAdnlcfLamwTQuTuyR4bFwBKsZIOAT64xmg3vDZ7fS88qEscAA5PvyqhAIzcq5TC6SQMY0YbliteMOXRWHJT8VTxVWU+SV0TbJFiHjmUo2orlRk8udUricG5hLNgANuBy2pSzm02jONJJkwA3tRjIZ5oSVxgsPuproR9gcCV8FtOkZQEZLb9TWsRS2KSyyhSM4A5863ZmgVnEfmY4AFS72RmONQB5nNZux4wtWx2W5t54mCK+c5YEc/nmkZkX7UjIwOSCcDFeiwtszINsYLb7etBMunSQORyDSlMUilAdNuNBOWBDgds86NbxsF16SYgf+kH1r3DtS24kjyNQJbA+4+nOnbVZPsrDB8NFZT2PPp9KhJ0Mo3qzn7sYkGATghm+gqvbeeFfMM4wBvUq5UyXiR/8AEk/KrMKKjJnOOfPtTTeh+Mn8TeOS+jhZ/wB2pCkjbA5f1r3DI/B4taA+bNwAjE8l9v760MfZ04kzTsMFQwL8g2w5AbimeHCF+K27RIcRvr5khI1BOfn+dNVcZN/ysrmZBBZtpBa2iUsP5o2ZgR9Rj/qqNO0ELS2N7HIywORFOnMLzXPyqhcQSw8UtYnjYBreS3lGPhK6m39vKa1vYXggS7kwMQIrgH4kb4GHcjdSPSpRaTKRlKG4kcaWkMLXTCIDmV374r37u7kiseHwuqyyBdb7k/3z+VYiCeKmmHWrMXChc7Y/XNU7BGu1nvI2VTGjxwox+E6fMx9cHAA6n0qrdKzfNOfiN/aIw0kUWyywOw9I0GlB89zUbigQ8SZfNpkiiAxyzoXGaoxWzS8culJVFCR2yAn4Q2kZPbGDn1OKS4gTFdoPKwnRVIzyKeXPscZBqcKUhZXRKuJ2llVgNOkYAp/xNVtbykDIfB9mH6g0i4geJ5PFIlJ2QJtj3qhK+q0YnOVMZ/7qpPpA49FApmIAJgkfy0iXNtdLIsQZhqxkfDR/3mAXBAx1YUjeSSJhQ7BGYlgp50INp6KcnSCTXcrh0x+7ZixB33NK313JOqo2+kBQe45VQMAMLIwAeQhtQOw7YFITWozHHqBmYZCKc461T5W+yTbBw/Hljj3616tlXS4Ry2VIr1IPHoNw4k2yLtvN19qr2LmS40sToxlscz6VG4acJEP/AOWqltKESaTzAgADSxFPGKbIylSLKyJHbC2QM6EFU9+e/bHPNaSFkcSSgEY05TJwT+uwqfBOXMLtJKN2Gz+lU2jEnD3kE03TILg75HpXRFUtEJO2L3MEiqbvGllGHTqV9fWgcMt2k4dIVKhckEEc/Lmq1+gW2uF+0ylvDbY6Tnb2qBw6S7Xh/wC4bKsfMunJ32z99Z6ZltG1m8ksS2sbFFyWdgNyOwqnbwLFaYgyJk3YYwc/j7Unw23vIg7WzxKQ2DrGTy/rTrrxN8Za31Dk6jBHzoxWugNjH7sF3RAfIpUjnk5x+VLXdomUbxFjnznKjH9cVoLe/ByqW6tjZl2I9c996PE3EIuVvAxPM6tz7nNHvtA/6TnuJZru1jYETRyaTp67jBFeuneLisMkwOVjGFyPXYYr1wtzHxKOd4VDrhtKnY4JNaXk80kqXTRqmgBVGNsg9c1PS0P2x+O0Eur7V/rEEhSfKo9Kz4VvceGPDQ4XUQuxHTpTU8UjqmuOE5kX+M/pQroPgB0j1BhjEh74xyqlJC22TLxQkboyhlIPhyYHTmM/nS9hF4rqmBgMS2RtiqfFfEbh7jwkARhuHzjpyxS3CGCrKMAknuBtU2lY6einHYwMrNIBgLkk7e9KLaAmXMcqg7xhwdxjv3qxw9xkq0ZwcruQcCqt3xVb638BYXRolKliBux/8mocs5KSSRbjgnFts+fRxA3LoeQBbnjlnFOxpF9n1EHOOeaEATxOYAeQKSRgcug+uK3kKmPSoAyTjP8AFt+ufpQlJ4qhWvKgltdxiUBWIzyydqvx8avYFjt7VgY5CRv05E59Ns1yTsgkcuVLbkFR/frVESFhChZgfhJ08xjNJh8vY6m+Ma40RJbSMHOiRdsnqKk8KhAgaZFJdm8NARsT2z/fKmbydsSIuSBG25GOhofCDrtliZwFXJwehzzqsIpOkJOTcbMMXaEp4mDqOcJ99DTh85VnOkktpydic09HoW2eQtpfXgYbGB1P9KbLxeEHEiHHm0ZGOVVUFZNzdUSWgeOMEhSM6fUGvNbyh9OhSewOcU3frgK6upJO+D9KOiBIwNanO5OevemSFskmGRW0mLB9+dNQsAqqCF96Zm8OSIqWGSM/P0pW1jVsa1OrO9L2YOXzgBsDv6VN4voSzBChg7MG39sEVYkZGAIKagcDapPFShjRDh11tvnHPFTnFKinGyciSeJAEBGrBU4xn1rtpS6/ZwSpIuF6dd65ERuYbYH4WUCNgfWupttX2SzWb/UFwobfPemhoPLPOjeRnDWbAbeM3/a1TONPrtV2wqg4zzO1XCEP+H5x/rt/2tUTjjK6SBfhGcfSmZJdjfDAx4fYkcgD+dbLCXguAoGozuM/StODOn2exWfKxD4iB70KW6MUt0kTMI/HfTt7UG/Rq9gpRouVQbqkGD7ZpKbDqyYPxZpq4mi8fJkXJhxknrmk1lUsEQrz5A56UGwpbCcItHuLR9AyQ/IDNMCyMM8KODkk7HfG1b/stxNeGs8jRO51HZVz0ot5ftPfLMsL5OoqpAG+Klcsq9FsY1fsmXPFQskkCIjRo++RzIFd5+xHAeHXPBouJXFjE89wSfOurGDgc/avl0qqvEIxJ+7jYCVztywCfnzr7F+yDq/BhYOshWFMMXiMedWSQO4yTvScnR0cZD/bvg9ndCOfhzRpNG3hz+GuVAOyliNhvgb9xXzX7HPb38lvJCySx51IQdS4G+3Svsd/wa9edYU4i0XDQMC2hQJkdQTzPyxXPcZSx4R+0d1fOyRpFaRDQ7ElzlvIAeZwo2pYzpUUcP8AI5L9niZJ5kc4jK4Oe/SrmnRY+AgGZid8cu9clHxBg1vKgEcieRgOR67/AF+6uttbuGaN8xEy6MgNyVf5h3FHmjVURV5Wcs0ZHFkA2GletVUjb+NgQc/xZ9KnkB+MoCcDSKrBU0jnkevM0JsrxrRECK9+zpKqLGoDMQOePXrXrB4v8TjHjZQMUYtsGQ8x99B4rbrFcs+dmPL+/TFb2WqO/tIpIWTUwJDrjK8+vSqdwOenkOcTeeSa2PjssghaYuDuXLEZ9/KBTE032/h5yVjjuYQ67bI6nJHtnV/7hU68K5hUqwLwY1L/AAnURv6cq34dJNDAyLv9nk8QDuMgHHpnT99I1q0Pxy3T9iIw127QTeGFBCkDHlA5fX8arRu3D+DrPn98EM5//sk2T6KNVJNbN/jAsYtKxSyBlbG+g78/Rc/Si8YkM5jiCaRLJ4meykAIPktF+VI0Vhcn/Rpw/EFzMoc/vLUnOf4sqfxoXE5I2lLxozEKqFiDhQFAwPetrRf3ksRj8i27YLD4jkAH6naiiaUcWKxQiZ5oY9Ks2BgLuT7YP0plWexFbQhM9rJBhE0PjbC0y767BCVCtI67D0BP/wCwpPwHF8YbhSH5tv8AfntVCVVa7giGwjGojHInfH0wKE60NxqhuWNTo/eKAFAOxqfxFQBGM5AY5IHTNU5sBFOckjI2qZcyGJlJIYEEHK4FCDG5NBn1GXAk1BcBWG3OptwfDIYHDBtiOdUJZAFQnJ2A3NIXA8VlC8ydh9/5U0Schm3UOxlcEs3rXq3iYeGgVcnG+5r1KVjVaF+HtgR/86oQk+HKoGc4qVZtgD/lVW3IIPLJ5ZFXTSZyz6DAEBAAOZI39KaS4YW8qY3ZR17EUpqBUeVRjOTgdqzGdWpscuvKmlOtInRW+0K9vcGQ4Yo34UpwSSOPh+Wbzavh9twfrQGYFZF0KRpPTflTv7OsF4XuOev/ALae26FrQ7atFHNdRmRR++ON+dOBdttwa5y/kVOIzJjAztjpVngcpmieNiMLuKpGXoRocC+lZ04GTgCiTlIYi7MB2671ztxcTzHBdmApnIFFYD/5vGwAYLCzkd8DP44qRxhovsy+E+pVJUb7kc8/eab4UFluQsyhwFIAbfHKhftAiKtwVVQPGI2FSkUiPyXEcjRovSRTmp07MZ2ydW43+Yrx0M2lQdmH8ZoLE4YNqGCP4j3rXYEZuCRazb7Hn9a04fgLKzDbIGe22azc7WzeIW8w8o1E5rNoFCS5Zl8w5MR0oWmxvRSgnKksTjzGtzenCKORO5+dTlcA6csDk9azGTgYYkE96DoNNGI3C8QmKjnGKHCiukWrBCnka1tvNfSZJH7sdaJbf6ajfc9KEUqNJ7PfZIxHhUUEnVnG/oKOMKYh0DHH0NePwAB25DtW8dvNcHVCCRGdTE42GKOkDbJNxdM7SYGklc/caNwKUmNiVOdZOrOcVrxKNwrSuckKdsdN9q04UXMKBfKoOSQvxemaRakPKnHRZskM1nPCgDPqY4PKsPKqxCNzhguPfah2utQxV9I1kZHOgyZdtR3wMZ5dKpZNhZ5PEg3H8Y6e9euGw+VGB/x5UJj/AJbfmGHStpycnVj8KzMeYq2wxkgZxSra0YrnLdfSto2cOVQZJ2GN80zDZaYdUhbxDvjljPKpOSXYVFsWNysUBEjMCRgEfnUq6bxIzhj4QbGrHWqvEUSW1IUFHQb43zUiVW/w4j+FX2xSXlI6EoqKrsdibNtaKOYIx2510UhndolEkKf5gYxGdjv3Nc1G5+x2e2WXoB0zVhpmkMbNshlB3271REZdjk0c6i1LXhOZTjTGBp8p3FRr4EJJmWRzvs2McvSnndomgGdXnJ3znkaT4iCYTqBGx2PtWbAuz0OPskJAZtKZYFzivJDDKCoi1M7nHoPnWEi020QVgyuAcnbFbmQBEZSdQ257D0FEbF7BTpEkg8FVAERHwjc5rRCFVP3bIx3OeR7Yr0nluGLHKqp9fr86CGcsjPnsATyGKEk0bFoa4fKggK6HxnJJwAT2oxk1XCqFxgkrjtiicDtJJuHSyW8BnuRIqIp+FQc5Y+2Ou1Ylt44FWRZ0uNBxJ4KsyoOXx4x9Knkrot8dxtC1xZw3Ub5ABCnBI6c67X/4f8ahueGpw65uQt7AdKKxGZEHLHcjl3rkXCyqYUUrqRixB+IDp+Fc6YJnczYIQE7jnsefpQnFSRuKbifoIzKFZ3AjRASzOcY/pXz39rbIcYlubgK3hSqgiI5qyZ8xHYg/LFROAcb4ldRtBxS8mnsoCNOs5AO+Ax5kZ5E9cVZ45xqKbh01rwwklUzNcsMCMY5A9Sahi4yOtSUonzgx+QzDG3L1qjZ8TdTbqWLxxsQFO2M8xntSlxceNDFbxIAqA8hvinI+FoII9YxI3bbFdDr2cjkohEbxeKAqCCAAQehq1iXChSCSOQYd6iRo1tdghWlLYGMgGrUTaURpAdfNgvQ55VHkOjidrRK4nBI7o3xMmGA1ZBwdh+X0rMl9w95ftclxO0mkhYjGP3eeeDyJOTueWetPzKJUO5DAEgkD6VEubP8AzAkt2BbUMq3Rt/l0/P2EaemCacbaM3U0M1sv7q4hlGTEAM8+Y1dR17+9Dsp1hubaWXOl2aOUHsQA361oLjxJz9s2CqSABzP50BZPFDRSbBjlSf4T/e1Wx1RzqTuzoIolZgHbFwgNpnsCclvkuuo13OLmW6uFJy0gESgchjA+6nGmB4a19n95JF4H/XyJ/wDaM/OpbuIyscbYVfiYD4j/AHtSccdtluWSdJDtnLFBaOiW08k7H94GxpbHIZ54645nvW63vDpQjXUU8csZ28JuXpntz9s86nxzSRSYgHMZx8VHSBp5jLdMoUAM3bGeuOn/AIFO4rtk1J2MuVuJJb6SMImAI0O+ByH1wfln0ollC0he4lyXkJJPvQz/AJ2dUj/0IuW2Cx7n1/AYHSnyVQaAgXBxgbHFSZaK9mZiAqKY/hGAdRqbeSLG0bGMPgnCk7Zp15hlvJkLyyN6nX+XZVQb5OwFNAXkaaMzjLasDVzxzFJSIzMArBWycb9e2aoSuZV8qjOd2Ub1OmwEGkDIzv8AMCnRJjcLssYAVR5uZAzXq1geSPSMthuXvXqBSPQrbnAHvT1tJs2efTakLceZM8iTTKkjOgbAb71RnPIcaQMoC9TTkFu5gIA8xHLFTI5CcKQDq5HFMRSyuNidNKIOsmlJGOc6SBgZ6UxwY44aN9/N+FD8ywSESnKoTzonBGMtq7NvlWP3VaN3sV1QvemMcQk8Qbk0a3jcbq2kDrnBrN7atNeSsgzhsUeztXV8uCARjeqIVs9NJIsIXWSg2HXFKucxDHTmarS2wZAoxsd6VmtGwUTlzNZim/Bd5GbsG/8A1rXj5Bgm6Eyk7+1G4UhikdDz0sf+2lOPZMUpP8x/Cg+h12Y0uEOwPL5j1oKzFywcHAxn60V3IiUaXZydhjAHzpNpWV3Egw3LlzqMnu2ZG0kj3CyMQTjlgevKiQgjUCrHJBwoz0oMySFGIjKRIBn1NetbkRNIuhznlj2ox0Mg7ZLAqMkMelGgDJIgJAI7tsKUF3oDAatzvqBrBvlCEYJbHMihJv0MFifTeXJBHw7H505aR640Cg5yelRRMq3DYJxgDaqMHEI44guojHLblQTa6NJWxzRhM4PIdDTlldyW0TrGq+QmTJ2P386mLxGA7NLt7etYub63lREiKAqxOrO9NJpqgRTi7NeM3RnZ9KKowT5VxjbrS3BI9UZdzuxyGOd+/vQ76VdLgEanycDnvt0rPDJ3js/D1Y0saROtlWr7KaKcZBJy2eR2rSKMsSAc4HInFbQ3EZlKqTo6EnO1FhkALZPIbEjnTxnaElBJgJ3URkZ3yDWJpGLZY5PqKUuHDyM2eZo1spK+O/wg+VR1xRypbExG+HqiN400WUxkcvrWLi5M8pS3c6TvzxypO6vWeJucYGDlf4ccqQsGHhZbmSc7881Fq3bKLrRSaUMoBUsw31Gpd/jwZAj6QzbgdeVNuXK43B6HoKQujH9mY6X1F922xWXdBSZvbtqEIXU5Ubqo6Zq6RFPIsckyoM+WPOBjpXPQXDfZUXyhoidDZ3I54rE5eaUSK4AZi27b1pX0NCMZPyOgldojGoIKxtlQdmPTn2px+HpdcIa5eSRQCwVVA6DfeoYvVdP3kqhguAWNX4beGb9mI5xJKrMrk6ZDpOw6UttdgUVZJhKxxLFncEgnkccqHqZiULaVABXI2I71rNcJbzmMMMJ/McnuPxoLXUEnxzqB9cb8qrkYI4L5kkBZyNsfj2NDhXxSdBPvjbPatTPBuFkGkjBw2K9DewRBV2IDZyOZoym3HQHs6f8AY+6htpZrG6f9xcNpyw21dMjsc4rTj1pItwFlu5pVbJjUqsaLjoEB2H31zpnjuXKBtAkwpK8we9O8Y43Ld3cBkiRPAJyQSdRIAJNQaeVlo8iUHFm8kbrbxhNfiAj94FIwOuDU3i85SLTGvhxnCgYxtT32pDEGkl05GwqVdyJcTqiM5VmAOeXOmvZD2kgSzNBDCIWKsRvgkagTvn0o+uQ3DRTZIOypklTnbI9a3uCYYYYzGGAPlK9d6yJma7UpDhxjYnbHfb5Uuns6FajjXoQMRtZWQ48QbD1FXFbLoWOWXAPzqZd2zKzSaow2nJVc7dt/Wt4p83ahj5ZQCPei3kRmnqxm8XSVcbENTUN7EWTWRjqCmwpac6/EX/bn76n6iDyyOdBq0U/He2joBK5H7tQRjfCitGhlmVsoQQP5dj6EdRQOHuh0CdDjoCcH5U5cBYnGltSN8LHn7GpdHdLjdX6Il3YRt8SmF+hbkfmdj88H3ob21rDjxoXLFfiLFUzt2G/U86tOVkRlZwM42xkfOlTZIi6o5PCP+xmX7qZSZzvjREaLF01vl/DXL+HnfOnOPfpTEVrbTEiGNy4XGVy6E778sjoedODhlucnxjrznr+NbmxaVT4l08iDozn8Kdy+mKoP2TltoLYnxX1t/KuGb6bgfMn2pqOCe9ZVZfCt85Cdz3JPM+ppuKwijVtBXONs/KsC3bI3TP8AypcrGUKN442tlCxhlx2G9YM02/xk53yDyoTjSygHzE887fWtJmK6n+IauhzWoGSBXfiCRZJCwDA49KQu3d5GVQwLN5s8z/SmJmMmWBGBy3oE5jjMeoiQsdTgbH2zVIkZV6CNmOMlW3bbr99Jyoy+Tmw3H500zfvC4ACcufLNK3OeZPLfb3ooDCln0x5BBJBGK9WsZw6l/l6V6sMjawCSxNG2Aw3U9jRLeHxCQxOM4buvr9anxOUcMtO+IfG8ROu4rNPdE1SkrDXojS4EcefKAGbuaNBNKUZS5x1oGmIQ6yw8Q9D95o0ThoiqhRy5cufWtHoHKvIoeJm2lLFiSjdfStuAuVtHK6fgbOo+lKyughbzqMg4AamOCsq2GCQNWoHfflVo+iXplA+M3jtCqMwkOR15dq8twqRL4xdHIzlRkfSk5LwwXEhjiRstqDMDkVr9pnvpNHhx6sE+UYJo3sm1soRzO8RITUp5PjB/Gs6wObMT1DMv61JjJW5UYwwB2I5Vv/iVwSQRFjP/AOMUHYMSrbuTdNpYL5DkjDdqR45IW17gjXlTjHQV6zvDrZ5cHKldgB2oPFJlkgkwcgtnb5UfRSOmh2RdUflkQbjfmR61Nuo9LLrbWx5MDzpxriSQPqQqoHlXABaplwX8RNS6OuM0jZkmNHH2dmEi6RuI++/WtIdBZ2ZV59flRisfhbRkMwxkuMZrZrdTAqw6TIfj8/0/CjaQ8YtpieVKnKrmsFFP8HOmhEjSriLyHbIOe9aSkNbovVPLnqRSNsouN039CejVdsCP4e/pRlCFc4YEjlq5cq9CySXsmVMYC405ydhzobzKD+785zjU3wj9aIrQZgiR62cqM4yT60rLMwDCPKYAGW+I+w6VqqyTMWJLHUBrx6jkKYNuwWYnJ5bnn1/SgFIXMTDXkafICQTkn3NGtNYtjoBCk+ZgD99elXQJB3jB++t7BWa38pYZJBwdsdaz6DTfQa3z4xQE5Bx5vKadfX4Oonbn60nDm4kEisSThc+o2p25TwISZptIxuDtiggpYgZUAjDaFwRnJFLTXAgXLsdQ3Ea8/n2Fam6e5KwxSLCgUnxn2+nbPelIrd2thJGnlaUZlPPOeWOvvRM0mYupJpZSlypyBkRryHr6+5rS2jHhagAQOuOtPSQiGWVVBwIwTqOT160GxjD2ynfBmAregbM6Mal8IhsH3FCuzNJCisw0KcKMAU6UeOO4/en4gDg4z/eaeXg0d1EqtfRQBSTkxtn8qS0uxqZzSxhSdQJbHLt71nQpiU+Hg8tWNjXYW37MR20MrQ36zZXkFUA7csk0S34LbyQeAwRArAapBl9uQ22HtzoPkijfHJnJCMeKAtsxBGSjcz867Kz/APpKBWXT5H27bU3Fwq3jQG4EKhGwCYlQn0JByaUvJ9aNbcPRxbKSpeUYQE7HBqfyKTodcbRM4ZwVeJ8Yn1IXEQWTw1IzINgQfT271013wfhkhDT2EYeMKV0Q6A3dSORAr1jwq6s4VuAAZviWSNAQPTO+RTMEt/xSQwS3NpbsDpPmIY+y9qlNLkdqX/jKwl8apxTOP49w63+1G4s0WAFgohAwpP5bVIjtLqeM+BayOGbGVQnf0r6nD+zpt5dUk0dwvWOSLGfTmapSSaUAuoE8FPhAwVX5HGPlVYywSj2TlHOWXR8hSCW2vWW8UxPGMOrLg9qFLDGVLLzU9+lfQuOScGvEVIYrWRgN5skBPQBd2NcRxSw+zhnt/EeE/wARQjHociqKSZGXG1tEtJmQ4ViOuOhrZY5JcujHWD5d+tYhiDuDIdCdWP5U7HpiyIpFZSwOFzt8yKbQFF9k5LtkUprZOhX+lZjvSihBKyhTkAHke9UP8GN9OF1CJzk5IyXHoOpphv2WtguGvLiF+jTW4VPrqoeJZZUQXugpyp1Ghxys0Y7x8qBIul2UOHAJGodfWiWsEs8uIsDT1Y01ISXRZgd5IXkA1FsAfKgyp4Ui6t8ebb+/aiJaP4YV3LIBgBGxigyQ+EGAGV9eYpSUXTscskE7DWfKmy74xjmfr+FPmRZeEyMjAgKWDDqVP9PvqTZFpEWAHGoeYk4wo5/361TuWA4eyBQpmOhFAxjJ/Soy7PXhJU1+rAPKgBOW7861WXxEOQenWh3aNayhdYIbntQ1lUkKVw3MZFOqo5MrG10aCcMCMdRW6MgUjzHp0pZZ/KVKjBH8tbRspDEquxHLIoUMpDKAE41sowTyofkEy5kbb0G53rVZE8xwp2xjJ/WieVyksqvKqjAxldB96V6FnJoWlim8mkO+vOkDr0PLlQJXcR4XVhTpz2P505NM4Ztid9iTyJpV7rwmBJWVWbLJnAz0JqlSXZKacdsR04YM2wHMjr8qXugGfyHOWO+KNgSSZTJPryH60VbYq5LxHOfLnvTrRPLQEEyaU38x5Cgzqz7AYyNsjnVWVgi/CMEnPvilJWR3BU5Yb+9ZMzk27EwMEjp1r1F21ZJB3zXqIMhRGBcHH9aIsgG3blSyHEi8zvyFO+FGqEZPly2ep9KIyi2N2s7BOaxrtuFGT8zR4JQdmc+w5H1NRopGJ2zj8adUMTk75HIcgKWtgdPoreHJNCHhYMR0A3Pt3pK1ZhGqglcDf61rGWjDEFkbAOxxkd6xDM7kPISzMNz3p437BJUhsknGcnaqHAQV4mhdSF0kbjaicISF4GMrBSG5E4qvF9jiOpShPq1USJM9xeDXADFGC6tnZd8e9csLebWcxNz6iu0F1CRvKvyoby2r/wAOo+kZNFoU5Moy7SLj0NLXQwjgctOaq8Z/9SHijZE0gAshUE1JnDNG5I/hxtSsdBNgTjmO9a3UbEgbjAzkrivOzfxKx6cqzNdO+zZqbLqmeicM+iViFxnZc007oMa21YGxAwfnQonAhVigXGcYG5PvXpwhhGGZpP4ickf+KFiPJMNBeMjHw8qxGMlsAb0ZW0xZkK5CsrK67g8xj60rFoidi1z5clQNGsv7D86DPcnARwRjoRilcr6CpNC0ag37K65G+3IfOqFpZxPDbHxNbNLgqGxp59PlzpGN9PEXJ6k0VXBKDH8VM3sZJMovbMnivlwFnwcqGHxKeYrSYSKt0uFbSATuR/N0PvS4kZQ6I7lmkGEB5nIq01tgTni87KZFXTFEQS2Aeft9PelsZxohXR/1MkeVAuxBHPvWkDoOHSo+QMncb74qlfyw38pCotqBhc4JGB07UG54ZFb2LTJepMT5SqbHkaNr2CqEbO9NuixwJqkG4NbnVcwxPNJ4txLIAIBsQCRvvtvtvW/AuHXN5DcNCdKAAM2ASdsgDt71Tt7Ro+EWDounVLE2oruST3rWkarCW3DzNxljxGOMsIQwjj2Tn269a2jiEXBEUZ8txjv/APdpwJc/4uQrZfwBkj/lSsZlPDRCNTN42rGB0kyaXJGoFxcoJrnbfwV/7jSPCIRJwyFtQGbsD7qc4xdaLmWSMEyeGoU+GRyY5B+R++sgxrZwSW0aiJplmcKeXfFDOq/YPZ64tlW14k+pT4bj8FqfxJJLVQVkaJmc6QjYJGeZ7VbgBZ5yyjwpJdSknY7AZ+RBqHxM/apZLmU+HCraQerY2AH60FO5UZszY3l1LbyeJcO+hgU1AHBx7UdeMsYHEWYWxojGclc/E5PeleDqJI5yRgZ8oXcjbPzodxHpSB1JXUgO47c/u3+VPKKYIzadFA8TlHEARJIIUTRGoIyByJ35E9+dV7b9o7WKARJGi6BjEsZx9Qa5xIUM4aSVSpQtksB12xS8sgHiqWjOW75Ow6GhgjfJI7leLcNVDMqpCw3za3Ohj8tqm3H7S2njvJJbm6JGAbiYHH/tFckzL4sYl7AkEZwOlb6gY3GGyTzAwKVcUbsd8rqjpof2su4ZR9mZkjIyIl1MpH/VUziXGLq/kMl5NLJvsmsAD5VKj8QugjRyQDjSMn1ophumtnZYXMYJLNjOKdQSFc5B24hNCCsKBCRgkORt8qF4ryhWlIJPTmR9a9HBM6eJ4WEGxYnbPb5VhiQoXyDT1AzWpGuTHL8WtrFGkXiPIRli7YA+QqeHcEsCq6Tk6d8fjXpJWeQuXDtjHmAOPYUvLIW9d87n8qVJ+zonyK/BUVeAX6x/tJaO7FlLFWJ3yCCK7polndf8pYEN/FIGfI9ETf618wtWlhu4riFDqjcOoI2yDmrt7+0shB8Dh4jdtyGlLID7DH0pZwt2gw5P9jvOIfs/wK8YG54dEWAGHjUwnl1x+dcDxpbSxupra3CFFOU04ONs4yKj3/GuL36eHc3T+F/+NAEX6DnU3zFQMnA2FNGDXbJ8sozVJF5LslcJlmxsoX9K1a3u5PNMBEp6yMF+7nT9reNYfs7+7GJGjyX65J/SoKSvLIRIxLE96Kbd0MuCEKy22V7UW0Mh0s1xKwx4aLgfWjBXuXM07gNuAhOyDrmk7Yxx2ig7FiSRnGegrZJEBkjkyxxk9gO9I0LPmbuKVIZuFUgqvxgZ9h0qXeFFIVMHTtq6mjy4ljIhZVCjcgEk9zU74SRqzg4500YkP2NpITEoDEnPLNMRh3yBkdxqH61OjcLzz8qqxaTbfCoYDOpRuPfoa0nRW9Wbap9KLp1YBCnbYYr0gunjBZi4AGCxJx+VYnRjdAyhk1NkgL0NFkuisrRagkerBjOeWNzRhDLYEshGaOVwuh0KuwHP5bUt4IAlRdDyISDkcsUUtHNLIiSCNVJKdQ29CjgEZw5HiZz8W5z0o7umyTbfY3b2pCKcaQdx+dDluFjndFbWFbCv0YflTar/AJqK3kkyCNJwPhP50pKUSTQI10jYsBgY700oNbM1R54/EuY1WPQXA0627nmaRuCyzyKUCsearyqhJazM/itINRXxSM/CByz77UjeSeNKZCQM88chVXGk2FrQHGNzjJ6dq9QwTk9R3r1TFE4mAkBJIx2ptLkEgZIAHxYpHH1rKnfBGaw6bXQ5G2olid+Z65ptNJUoHJOdmFTgcMNIz2oiyb7DGKboZFWCIP5ZHKMdhmt4YPDGl2J07bDFJLcnSM48owNt8VkTF2wD9TSuSQJUy7Z3SW7bLGR2Zc10NnewTINCojdtIriozgZYAmmoLplbOSpHIinUvsm4ndrNjGy6e9HWUYwSx9c1y9pxMuuhjk9ziqMd4M76cetNYlFaR0ZcSYI7HlUy+4Ta3CErAqHuuwNMR3EeNh8smtmmQnZ8em9YyIj8NaFvLyPXGRS8tmAcyW4PqBVaYrJnRs1DwVUFnAPXBpRyFLCMaY3CL/KRWcQtHsdMmN8bb1aLOThQPnSlxZpINgqkdgTU5JFIyaJYzC2sMNfINjdR1I+VLTBdUmGAVjkAqc09NY3C6gq61xWsUX2270NlDoyRjtip1Q9RZMzm9c9N6pWPDLm4WKZ9UVrq3lIzgb7gdaHawxWvEDcSqlwmTpUgjfoacmlublAiI2gfAiDCr7U72KtDYubexikis1U62yZZVBY/3jNJQP476pkkfVuWRsmsxa45Qskan/a40k/OqkF1wtf/AFNk8TfzAkilehkawQ8KBAW4mSQ9JBgffQuNWgh4f4sbxMpbGpee4NVEs7S8T/KXKnI+FyG/rUvjvDHsrEOUXGrTqU7cj0pU9ha0Tv2dinezmkhaZcPglBkcuopyG4uk4bZr4qOiSRlUI3BB2pb9mrm4t7SYQzIoLbow57UwvE9fDrK1a0DuHj0YIywB5fOmd2BdFP8Axdo+KGa7tlwIAp09tWc0gJpL/hIgiRIofFZ/EZsM4158vbGedNtw5/tZu72OEQhNkEnlQ55H+b8PelJJwGZbZxa2ynLMBuT+NI3S0ZszOYdTR6JPAJxl8kL8zuaXLGythGSGUfARjBXtQ5OI6CVgSaVRzZjn5/8AmkZbq4uItc0CBNzkDSfepYv2TYyOIsqlVJ2GlQBQJMSIrXSt4SDyoTjJpTxpREmiMlc5BHImsx/vmDu4LbjemSrYpQhDP/qWscdsRsIiqt770S6tbTw45LVmDjc6pBkHHLFIXE7RRgPGMfzq1KteTavKy46ELVYjpWUENvbz6ZLNZCq7Y1YYHcH8qPHJGI5nNlGqA58y75PJF+n40lG091aKYy3jxuEIUfErHb6HavcSOdFpDIWSD431fHJ1P5URqHCU0AM51ZJJVFUknnvzoBe2RiCc9cmWpoiAJ1kHb1NZVETHXboKwcR2O7jiu45IJDrGQBkn5Uxc8RE8YUMEVjuSuP7AqaqDSAc5I+nrREtPtCJKxJX4VXlk9aIJeI+00U0ZhjkRkUaUJyMnPxf0Pep1wxgkZMhipwdjvTV1ZpHBqTysvIip3iOWCOuohufOgkBTTDRR+KDJ4WF6sM1uFiHMZoyXxtovCjHh6sE6l7cqVupFkjzCN8klhtnryrW72NqtGzsvQUF5COQNLCd8bmtpFZVJkYg5wB3pqAZYlgS3LrmtApxqOQB8PrW8cZ2aRTjt+tFJ8WWOMY3YKAPeiI3bpFfjAMHDUi76QPpUaMHxx02FVOOsSkA3OXJ78qSto8PqkBAxy/Kpw/idvKr5q+kYMpC6QBnccvWtDKgCvuZeZY9KpQ+FJbkvbowDHc8+9ZWwtJCdSFT/ALOX40xxyj5Mk+M4wSSVB5ZrMZ8+spkH061VWxsCGwWK43839K3j4fCpHgiR8jykDPP8aDmhcWT47ctu5I5+mKMgjgZZFdW/2c8D1NN3FhfgA6RCnLJ2HzNLrZX0RZkjD6lOSGyKW7DTNXuYxHqVyW1AnQuwPahTXs1ykqOFOrGXYYbHpQ0mkt5Q7BW05OByzjrQI7hkEh1eZ+eetUja6FTa6CSmGKKERtqfckdvSsloMa9w+BgDbehxzAKzBVLkdRyoQXUCe/KskArStGYIdBd31ZYkYyDSt2Ymtg8YZWJJIBzgcgDRIFSa1keWYrLEvkRRgZ79qTdlMTqPi5kN29K6G7/6hwiyjxVUkqMhWOdVAugvjPpwAefY+1G0RnxECYIGRg4x3NJNrkcAgluXLc0stRpgfRquATk7V6iSwmEKHPnbfSOgr1TQCcd96wDg71rms5zQWhzfURjGxHUUTxTzPxd6BmvA5NZ7MMo+cZP1FNxOPTHvU7O3UfOjJLgYxg0EYo+MMgbHJrbxADn8qll8MSDsaKk5LYOTmmDRUS4I3XNOx38gXGc+5qIJOgArIffO1awUXlv5Nt9vQ0zHdSSY0DGOprnkn0jAejx3kiHysT6VrBR0iNIx88vyUUaND/ExPqagRX4ONat76qbS/UnB29zQsNFtcAjJ2962LRsBsAw5DOalLdKSCpVT1pmOXUf9YAUlhoc8UIp1DHr0oPhSGVZYxGSOykZzXiSN/ELr2HOiRPGh8oc59DQsYi3HD7zB/cggHOAaJbST2y4Vypz/AKcg2qy0vlP7pmHof614QpKoCqhQ8x8X5Vrs1ULRcWjYiO7t0QdW06hT8dja3Sa7e5QDso2+hNIzcOjXLRMU/wBpGRUx1MEp+KJuepDQa+gplefhDwgFAJCv8UZw30qXxW4uvsn2eWd3QHVocbggH9aYteKXUOlpQtyn+7mKb4gU4nw0XM0jRlUZlVQCB6Y/OstPZn1ohfs/rnt57ZFVSSGMr742xgDqaswJZ2PDIoZbb/MeVnIbJLDcHI6fdXPx6bKOTQGLOunJ5f1ptUR08R7hkPMAjmaM2JdDck0128kmcFFyEJPm3wPupBtRwJSCEzz2x3xTy3PgK0juJVK7AkAj6UC6fVD4jFFzvzyT7GpKTsDM3KiGxit1A1uNTk0Pi5MsK2kGAAo1H/xSZmE14Gk8xZgT2FV2s0aBbgyOsrsdQVqDWLTY/HBTJnDAY1+zyKrMc7nPKk2hAuJFYAebY03eI0LiRZHJB5saSZ/ElkYjcg/LNOluwvjSZkz5Xwpd0I59jQE2YEt869IuX27UWzgNxOsQ8o5s5/hUczVOgUkNWoa1tvtSyaXkJSLbmP4m+X40GSIwO8bZLIcH19a2uLlJ5tSgLEihIl/lUcvrzo8pM1rHOoJZf3T7c8fCfpt8qwbFFyW3Ue2Sa2AZseXHritgsmcFCPej+DIpUNoJbkoPPsKxrQDy6grvoUnztjkO39+lVLRo7p2NuGZYl5BT5R60A8LdlZWbLNk5zsTXf/sDwNLT9nfHu4gZrty/mG4QbL+Z+dCTSQqhnKjgr19SsvQYrWytlXMzDBPL2rqP2o/Z0/aZDYsokZgNBHxEnbHrSnFODT2VsSpaQov7wMuD6kelBSTQsuCasgXCJNrLjII2FRWIjkdTkrkjPU1ZXJLnpipXh+KsmfU/fVETi6BiLzagAARtq2yMc6xFpln1ONKDcjNakOiMCMqetbadGlT0GTWoeT1oas4oru+COumMEDFUYnt4r9hawIiDIXIyffPeptp+7YuCQ6gNz54NNxnF4T/uJpJ9nb+PjiqDcSV3uYETBxGTzxjJpSaOaCPXpQqOeGzVC90niW2QPCXGPXJpWbz28m/NTjIoR6DyyebAxAuCyO6hhnANYW4njOFmG3LUM1paFsaQT8qLhjnUuRjqM05GSVmBLJJqdkUsOYUYBFVIOLFYVEtq+AOasDU6HQFwVU5BzTMYCDQ2oAdMg0rFUUOf4paON3kjPZ1OKzLfiaLSlwjdPiFKeGrHLMCB3FBmtoj5Si6gaW0FxByxk24IJOCSCTkZ9BSTxnUpBB7qeVM3ECxg6Awx2pQ6u+2ORqiZGUaZtLEFZljkDaRklRsPTNWYPs95YRyywq0gyrOPKSw67fKoa6yjaSBkYPtVDg9yImkgc4EmCvUZHpQmtCYs9cwGK1LQgumTz5qevvSotg9prZgJBso/mA5n78VUkk8JiBgozAkCp8swijdVBCsN8HY70/HK9SMnfYqhkdkVTlmHX3/pVCGBInKbBsAs5FAswqrrPPTpH3mmAykGQ7sebHkv9aSUm9AbJvECGvGxnAAG9eocmZJ2kAJ1HNeqi0jEj517NYzXqBQzmsjnWteoBDFvJjH31rv1Na5rOqsA3Gwzk1sjAMMULJI6VlTg5ohGDIBWwfPKlywyc75oinbNYwYMRyrZXPeghh3rIIrGGVkwfiOKMku2OYpHWBzrcS45fjQMUkm25U3DP3wR61GWVugoqSMGznHzFAJ0Ed0wYaZNI7c6djunI/1AflXNRyk/xj5ZNMLIGIUs2fQY/E0tBs6RLtw3mfK+mARWxlSTDoupu7E/lUaHUCMNt6sB+Ap2Mg8yD7lm/MUAlBihH7zBH/DrQnmQgrGwJPU4P4VpGEDBtOD3VAP1plX0rkyOw/5Yx8higYRktJJDmOCQZ/iUEfjgU19muBw0W5CK+kqNcijO/vTcdzagAloT65zR/ttu64VWkx/Ih29qFsKRyz8Lv5ZgRbO2DyA2Hzo8fAeLyPmSCNQRgapAMfSuhiu5o5QqWspiP8U+FA+f609rvnxpS3jHfLN+lByYMEcif2Z4nk4ERIxgh+dCfgl5GwM7OGO/mrs3hvJAA13pH+yMD9aEbKOYlHvJ5WHxKX2+lbM3xo48cJTzOz6mXrrxg0RLpTCB1FdQ3B7ZIzpjVnI2LAVEuuAP4uqOdUZt2BIAz7Vm1LsaHgRL2UOCM7mk4wNgSBqOfpVSXglwJtPjIzHfyjV+FYPCLiLeWJjtzI3p1SNJ2JJApbU/I9Qac0RRRGFG0mVQ0hPMJ0X58z8qZa1W2CK2guwBEWPM2eQ9Mn86at+GrCWluWzIxyXVQd/nRtE0iRHAh2iDyH/an6UykciEpJF4cbjSdTDPPY/WqLy2qv8AvJUlX1bJHyFCkvbXSVSEkEYPlxWtsNJCfhP9nMkkwQD4gqnY9q9Y2juDORqzshO4Pc/lWWnLRMjKjRyfEHO2oc/rsaGJSgVVOhQMDQTR2bRYto5ZJkjYBc8yn8I6n76+jR8RszaYtmGmJQqxnYgDYbVwvBbV4IGnnB8Rx5deVIX9ev0pa/upJb1YI5GRz5S68wDzP0NSlt0Vg6Ov4KG4lxCXiL/+nhYpAT/G/wDE/sPhHzprjRjMGXxrU7H060cyW3D+GxRwFRBHGAm+2Mc8/fXzb9quPTXxMEDFYCcEjm/P6D8aVK3otdbZG4rxC2HEpvsEQ+z5xz+I9SOwpO1GQ23Paq5t7dgFaNWCjG61j7BEMmNmTPTmPvro0kcEo27RFXAJU1oRm49KdeymR2yA/YpQntnSMytlTqAAI6U2hVFt0Yt4jLKEXmQRvRov/VLn+9q34YCA8mFLhsAt02oan/NjPPNLPZ18CxtMZZ1NzIXG6qoBI7DvWjaCoCnY7bHNHhePMusZJYfgKw627tkqDnoMClS0LyS8mTIMhgK2bUM7Z9RXnVVuioYqus4NbyxsV/dnUPbFMCTNY5cEavnkU+rq0ImIyVGCx2BxgYGKl4cAEqRim7aRArNhtQI8w5DfrQasVSCpKCfMxX1xmj3UJjZVyCqnILHBIz26e3ahPCsMmjJBB2w+cVvKy6o5DIruc+UKDg42B6n1oxS2il2BKMATzGOYNBtWhjkJuEdxy0g4+pNFPicwCMcuQP0rLxxizXDKG2LHJyee3p/QUqjdoDVjkU9syabciI9FMYH3ilLxmGVaNSDzAH3+lIXJYYyRjsDTkFjP4Ae5neJcAiMHLY9e1LSWznlV6FGuXJxIS2ORP50KV9aY2IJ6Ua5tyTmItJ70o8ckJ/eLp1HYHnVFQptHJnK4wCAwHavTTFtMasWGOnKg5AQ9zgVssbkalUmjSMFXAABPyFeoKk6sFdx0r1ExHrNY617NYqerNYr1Yxms1ivVjGc16sZr2c1jG64zuaIB1BNBFbajz61jGwOMit1fyZPMUHOTWc1gBY/M2T0o2aXVjyAFbqcjc0DBgQef41uJApxkClQ4zuM0RdJGwohGRMO5PtRUmOMYJ9zSmrTz5VsHXuKBh5LiUfxADp1o8d1N0n0+y1NEg9fkKysmThQ23fatRixFcSBv388jr/tOPwp+KW1I8yBvVsn8a51WfuB99GiYqch2oUGzrLW+t4sKgCj0XFUF4rahfM+/tXGrORud/c01FdYA0jHypHEZSOq/xm1xkyhR60Rboumq0jkXI2J2U/I1za3bMMSMrL2IpiK+VNkfb+U/kaXAOR0CPxBgGMkK/wC1Bqp0GQx+aYlv9igfjXNQcZtwSH1of9x2NUI+JRMMoGI7qpNK40MmUvBV1/fSSHPQufyoZ4Zakq8cYUg5BHmHzBpdb0ucKo/63A/U16S4uVddBhVc+YodTAexxS0HQ1IFhYyOOeF8hOP/AG9KVT7HG7OsoLNzLSZoixQ3B1GV5z1JfGPkOVGjtrVAPDt4wR1Cj8TRMR7uw4dc3X2k6zL3jJPpnbrSlzw5FTMP2h/Q4/OujkRW+Ikj3pd4wNtORTpsVo5FreXckKh9edLtObWZQ+ZDjOCBiutnt4Cn70DHqcVKu+GwTJiIM++2BuPY0+X2I4ksXUMzgtGuc5wBpP3c6ZFysWlofKynUpAGQe+aQ4jw65sUWSRNUTHAYDkfUdKTW6YddXoedarJtNHff4mLrha3KkLJjzL69RUfhxAmmuWYBgxUZ5f3zqDBeNHkxSFC3NW5VRtZ2+xqrkKZHyX6DvS40VU7Hp765uUNuGkNuGyVXcH0/OpNwhbiEMR6sM5p6a9jVAkIyAMA1KkCtMZCST2zkU6iHLZTlWJHJkkA9EOKC1zCvwoSe7HNIEAcjihksTtlvbamxEscectyOn/jtS8zO406yR60PD+3zzWNLdWPy2pqAZRvC6kZ9a2jbNzGfX9a0EeDkE/PetlyJ4yeeaWXRXifkEkLLNIFxjV1oW5bzLv3XatnYGWTzb6jtXhk8qyWictyZpgCYEZADKaoRq7htIzpUtv6fnSRQEjUp+u9UbZ3EDJ4Mh1HIJbCjbt3/KsHToGVdXKshBGxB2IoiSeEkiIoJcciNvpXmRZZtUjeGWGdMYOPXeiCGBMlWUMvMMd/xoZV0DroCIhOQHClwPO25LE+vf8ASszt4MSrpBZMYZueAeQ+tapdxK406derYKh5Yod28cvKQF+gzv8ASlc3YMmjeRk+xs8hAkJ2HU/0qcNUgzgAY5Vs5k8zOG8gwBQ3m/cFXjGsjZgMUFYuTGOFMH4gHaMMsY1EMNvTPzq3cESGQzsWIXyryAY+lc7YzGPWUGqQkaQeQ9aHcSSyE+JMW35Z2rONsVuyneXUMAVYwZHVcaR9+TUOR3eRmkJLk5ya2DMo8p27Vo8hY5IH0p0qMNWpgbSkukEHryNEaPSrNyxipxOSBRI5pAulXBGPhNagUMToSuoY1Dtsa9Q1ulc4ZdJ716j0EhnnXhXjXqJQzXqxWaxj1er1erGM1ivV41jHs1nNYr1YxtmvA1ivCsY3DYrwY1pWRWAb8zRQQq88UHJrwNYIwN+n1rcHFBR+9EG/SsYIGNbas79aFvnG1ZC78zWMFVwDhtjRFcdG+lBAHatwTWMHWTHfNFWZjsCPnSwJrYZxy3rGGRJIG85AXuBmjxsuAWJb3NJKxFbAkbjb0rUYqx3Cp8CqvsKYS9Y9/rURJtWwXejAy9ML86Wg2XEutwT9abj4oU+Akj/jXOL4nWQ/IVtpV/iLE99RoOIbOlfikcpAl06hyIGGHsRvWycQuC2mNSyctTeUiuejlMKkOMpnOpdiPlTsTgAMm4PWlxQcmdDHJcsuoum/rqP5VsUZh55Wb2OKhrM/c4oi3Lrjc+u9DENj8lrF4gkClmH8x1D6GtzKyfEpAHbcfrSazMy8zXpL6KBQHfBHoTWo1mb7iSohjEKTRsMHVup9CK5W6giZy0Q0Z/h5gV0Eg+1gvChGR/qE4rVeHRsP376j/tXH30yaQrVnLMjJsc47g0wtzM4jXOVQHCquBXQjhlkp/wBNifVs0aOCGL4IVHqd6OSBiQooLmYZWFj6mtzw+81bxkA/y1fLHFbKxyDgk0MmNiiTHwgjczJnqGBBH1ov+EnG8i/SqMrCQYdc+lLiJ0zggDsdxWyYKQr/AIUAd5Rj0Fatw6McnJNMxS+KzBI9YHUNgffWW1Y/hUegzWyZqJzWSk+WXf1FLNb6LjLSDSoyD3qobdeeN+5NZKyKPKwI9Rj8K1thi6dkaOCRiWZdKFjhmBpyK2QciHHUg4+6ngpwNRI9q9oAOTuehGxo9ivsX8ONSDjTnl0P1rEsxhwX8y9T1FFlJ3TVq6eYCp93GQpkLKF5YI2+gpfYGwd1Osc6FHDJqztRZZbdkyzkvz0ruc1JLFpfPgAbnHWi28oQtJkLgYXbOKLQlhkMqM5B8LbOSOQoUb+HeLKQxXrqOSaBJMxlDks2CM6jzphZlnuipHlwcetajBb+7EpFvGQqDm38xpN2KuFZtWB13r1yUSVY8chufWsMoRGI5jeilSAZZyFI1EA9ts0JcvkDqayZy6lWUYre2GdfcDI+VHoePY2bVTr0DZBnc7mk71443KR7kbH0osruU8rEAnp1oYhA+IA0LNGDfYoTg4+VYDYfKjFMFB2H0rVhg4xTWHAwBqPLma9WVBP1r1EFI//Z';
    const BRAND_CHARACTER_DATA_URI = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBUODAsLDBkSEw8VHhsgHx4bHR0hJTApISMtJB0dKjkqLTEzNjY2ICg7Pzo0PjA1NjP/2wBDAQkJCQwLDBgODhgzIh0iMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzP/wAARCACQAJADASIAAhEBAxEB/8QAHAAAAgMBAQEBAAAAAAAAAAAABAUCAwYHAQAI/8QAPhAAAgECBAMGAwYFAwMFAAAAAQIDBBEABRIhMUFRBhMiYXGBMpGhBxRCsdHwFSNSweEkYvEzorIWNENykv/EABkBAAMBAQEAAAAAAAAAAAAAAAIDBAEABf/EACMRAAICAwEAAQUBAQAAAAAAAAABAhEDEiExQSJRYXGBEzL/2gAMAwEAAhEDEQA/AOQE4JnpDAqSaw8bcxxGLIMvE1N3wqFHG6lTscSFo4U1Bnaw2PC/L6Xwbl9gMeNzfAUojue6NlvtqO+CZaXRSQOG8T/EOnTE1McwIkTTYX0ja2L6WFGnCPI1lHhubXGMs3JhcOn00FOvdRwi638bDcn1/wAYisbq5MK+EGwJG4GGdLlkjrJE/dmENtKwIHUWtxPkMMIqKmp0KRRGYseJYbedgbKPM39sdF0LUWxTT0VTVMWhp3lANjKwsq+52GGUWTSMLvU06D/axk/8QR9cGzZhFTxhi4kmCCwYh1TjutxYcvS/DCWozuqlqdUTSSMGvGzKCy+9v7DBby/Qaghu/Z4IwhkqJlkkFlX7sQTfpqYYiMgDs0UVRK0iDxL92JIt1sxxnWqKjS6yVLo19QQu179dzgT+JTxbfeJSdVz4uPK/rjNp36FpH7GilyeUIdFRTsP9xKf+QA+uFk1DW0rn+U0af1EXQ+h4fLE4O0Fa0rSp4XY3YxqAW98N6PO4apSCRBUWsbEIrnzsOPlbfG7yB0QjgRpp1WNDZBdlbg2BJIJC8iotmFyPFyHTGnqaSCrUh4/u7i/iRgt/PTezDzFvfCmro46ZEMTP8QVjcke/TA7doBxoTdxrVpSwRQob1PCwxQVK21AhThhPBojsd7m679P2cQk7r7sCQS6AcOd/2Mb4dFJp2CzRIj3hZmjb4dQscVat8MJaU0pQSSawy/8A5NrkYompqhF76SF0TbxMLX9scmgS6jhmaJpIgQt7EdfTHzI4TUgLP05jp7bkY+gzGoji7mOXRyAVBw53ODq+Gnpo49T2mZhsDc25nANtPo3Fk0di6FWaQ2G9rEE2A/fTDqkogNDz3MZJcLbj0J6Dy4nHsdHSwhKi+tQC3UH1/Tng1YWlqolcEosetizWAY8yPxcht6YFz+w2WTdeF1EGlW6ait9ICxkAD3/fXF1Q1PllO5Zu+eQGwPhRFJubAG5BO3K/DrixZY4oXZPh3Zzx3HXqfLgPM4R5g0k0YkJJZzck73P72+fXB6tICH1MX1FY9Qzk2SO9zwF/W35DEaeYrfTpiH9bC7H0HLHvcnZiNgdh1PXFUx7mJpT1st+uNCZRVkldxcdRiiOLWy31Ox38OCqenqpl1d3LLEeLaSbdd8eSo8M4WaneNCbBnBFsdZwVSUw7wKCQRudRuB6jA9Q2qYyKQHvuBz/XBRppGXYNrUXFjYkDlgVzRrKjrL3kbi0ik7qeuOMNFlVVHWIkE8rRyqoClhqWRRuFb0336emC5kFONZuu+kq0dwwt8vbh0xjkrJIpUmVmUqbahx2PEY2VPWx1NJFM4BI3Gnk3l09OHocY42ZLgrr6eT7veGMHfUVAIIHUX4j6jCqWMCUC5IK3awtfGk7swTO4YFGTWoVr+IcwPw8139MKq6mWRTVwj+W1taj8J5EeR+h26YGMumaq02Le8s6MfhBuGLXIPmMRramadEVwQguwLfiOINHYFbkR9OuPZp3ePSwUKH1Jtg3RuVR+CSzQGnSGOMhgLs559bYNhoJ6mSB5rd0DqklXchbfmeA88DxyItKYEiIJe7yHkOgw4olNLl9P3shbvGJsRfQPw8N+RPywEm14KirLXEjVMcMPdNqITuhuEFr/ACAPH164KeOV5hBSAtK4aQOSfPxfvgD1OKVZIKUStIRHKCoFtOpL2U25auFugOI0dK71Y1VMmox6y0cm5JPX+2OxxthTdE8xcU2XRoyBC/ikC8LDjb1NsADMddK8YQCR7KrdCenoMC59OBWilWWR1UjUXa525fmcAGazR9SC1sMn1jMT1jRojLlxhVNL3hW+3A7cMa7sF2eo84qzPLAkqQqou66grWuxF+fAY5wqPKpjTdipJPQAXJ+hx3b7LMuNH2SSd1s9RIz79L2H5YTkdRofjdytmvgooKaIRQQxxoOCqoAwPmeTUea0bU9VTxSKRsHQEYZYEr80oMrjV66ripw2yh23Y9AOJ9hicbZwHP4U7PZzPl6wgd2D3eoX2vcb+m3tjHuwhrndIlaNvEEPLyx1f7TsuTNqvL8zooamMP8AyWeameMM34fiA48Mcmq1YDVoN0O4PLyOKYO0IyX/AAqlLyIihBHGWLKeQ23GGuQmRwYCWCOPEvDfgMA0iRuDIiGQKPhbcXuPqBgynqbzFiC4vYMrWO/nywWz+DVg3xuVmhj8Vo5dSiIBxJxvaxv5+fUeYxGOB0qJBO0f9HdgWBW35Ec/TpiloXSmkcyVMciLqUM9xgoOk9KZVlYhFAKg6gFvv8unQjHTik/2Sxd/wSV9HItRfTeFRqBG1/8APXAEs1MaTuGiImHwuLWv+mHtYpqaSYQSeIsLhdtQ5jffofnhJKyfczTuh71XuD774FfkGXGWpANYTUNTmx98aRUPeaII4tbDVHE1iUXgNvTCbLXV8wMoUju42cG3O1h9SMOKZWWUSqQEMZKLsCpItc87b7euMyPocFwl/DzmlctNF4rqSt+vBT/f3xa9JJlVXIkgAaKO+3riijzNqWuMsRIZWIU+QxbWVEuYzSs1y0kBuffBY1JS/BknFx/Jk83jKpSzH4pFLsfUm30tgSJC8wdr6UQfPDXOBroKWQLaPuwL35jyxHs9JRnOKaOtiZqXxNoC6jIwGwsONzy54OboZjW1IcZVk1f90sctlaXMktTuJFBWJSC50nrsLmw+eO/ZC1P/AAamipoZYUiQJ3UqgMtutiR7jHKIO0faOCnjzWgyGM0tWGSCaoYvKwT8NlFkHGy7c+eNx2IzOtzaCaetoDRzRMA2n4JAwvsCAR6EYmmptbNcLEo+Jj/OKetqKYilzOWiHNoYlZz6FuHrjPU3/p/sqDmGYVEa1bnS1ZWS95Kx6a2O3ouNkQCLHGK7QdgsszJpq4rLNmTSXV2cACO1u7F76Vsb7b33wEeum6R38Fua/aD2P7QUc+VzV7BJBbvChUK19iGPAi1745r21pQk9NmC3WadSJiqkRzEWtKh/wBw4jiDflYnp2V9i6Wj72GeCNoJFjU95L3jsFbVY7ADe3DkLc8AfazHHN2doV0jW1VpS3/0OCTjGdRdmzi9OnMKHIquHLTmVbG6U8yNJEinxlF3Z9A4A8iehwHRLKc0CyxqxFywY7ix6jiRjrq0UUWTV8mZBbwQEF77BUQrp8rWtjm6xx5HBk1av/VVLSXTqLn13HPDsKeSxWTFpxP0bTKVymeFtDB1uGtvbDBcnFJQQ1GrSsovsfKxPy/LCuomZoKjULXBIXmB549/iLSRRprJRTpN/rhmWD8iRRlGLd9KEjeFmR+6SRDrkC7MVvufUC/DrjPzQGKaSE7vE7KfO22NFVJIzmXVYaAZBsSxCgEjnbjf0wlzYWq9d7GVEc+ZtY/UHC8fps1wjkxvPNqBYaVuAL3BkW4t6DDej7+COaSqWQy6yfEtrgsLW8rD2wlye8U0nj0hkRgytuo7xd/LDBKuqmEsdR3jSh7XZrgAMBsPQj1wM72dBxqkLhWlrkKTq4W2IGGlAWSQXV0ZkJYMdzv+WE0DaSo0kHnwJwzoZQsoAR3JBHg4DfjihCJcD8zyyT7lSyzQvHSzSatZHhIJ0lh6G18ZmamlppjCG7urp21R721WPLzHHHZmgTMfsvhYqGNIxBB32DEH/tbHKu06o1dAq/giAPPmf7YBS2Tv4KNdGq8as7fk89HnmRU0+ohKlFlmp0ksBJzJA4HUOO2NJRRxU8TLDEsa/EbDiep6nGP+z/LRlnZ/LEcjvK+N52BABFwCN+Pw/njcrCugoeBFjbbET9o9Fta9JRux2YWNuBxCaMsMexRfd4xrkZtItqfb5+eIGthaRY4j3zk7iM3CjqTwAxwHzaBTTnVjB9rZaSftjl1LmFXHBQ0EffzMxsqMxAW563046YwGPzn9pVWW7UZiiSk3mPfDlsfB/wBunBY42zMmR0EdvO1tHJSJ2dyGpeehSxqatjc1DcbA/wBIO56n0xlKapWQxR1lQzU7owJ0/CbXA8zc8cKgp13P9N/ywStzT9yCdnIII6cP74rgtVSJZTcnbNFTVglypHJ1ORoPrbjgfMJAdLxoykjex4kc8e0pH3FJoR4XTRMvRhzH0P8AzgadNMdi2r/dbhgiVRW3fB5JFVzdzNTNIZtW4RLgAMdyeQsTtzwtzp1jq4f5dlaNwFYEaf5j2+Qwe9VUwLDHRmUSl7Eo9gwLkWI48AfTjhdnzs80SqS40udZNyQZG/TCIXshs614A5RYVZTfVJGyjoTa4+oGGkMxdxCNOkRkI9wSxAuATxHK2EyEQVccsTaCh1oW4XGCCFKqYxqFxY3tYnkMMlG2FhjsnZ47iOaZeDljp6EHcfTB8TRlvhBsLC4vc8vTAdfCBJHL+ErYn22+m3scEZXSy1lVFTU5V5pZBGlm4seHt54JVVimk27fTr/YeJavsTmeXlfEzOrJbgWjHL1GOXQZSc4zago4VtNWyaHA/wDjU8fkATjrvY/I67svU1VNXyRSrVIsiNExYaluGG4vexGFXY/shW5Z2srcyr4O6gg1x0hJB7wufjFuAC7b9cTqaTkVrHJxhYp+1HP5sizvIIMqm7l6JDOtt7fgUEcxpBFuhxtOyHb3LO1dOsJK02YafHSudm6lCfiHlxH1xxLttmIzrtfmNYpuiyGOMctCeH9T74ztNLJBMpVipU3BBsQRzwSxJxS+TpZGpM/VM2TU8jBowFF/gYkqPbB8MSU8YRAB1sOJxyrsj27zqKnSLNYhXQFNUUmsCawtxPBhvzsfPDqr7R5lnZMFKhoaU7OyveRh01DZfQb+eEOOrKouWRL7D3Os/sz0OXuDONpZhuIfIdW8uXPpjhvbyJaftEsIBCmmS4Jve5N/rvjrdBRRQoFVRpXZU/qOMJ9oTO9PPVFINJaNDYG4IJ3F8Fif1A5qUNUc6MBSWRDxGlPniSi1S6ng4DD++J0itIJJm+FeB6sf8XxCqJRw6bPE4+ovishGVN/LUh1IjY2cjkcVwq5rGgJOkMOf4eOKo8wZkEQPh4qp5j+n2wZlhieraa5OpdOjp5e4Fhjn4DKCu0HO06Exd3t3YDuLAqSoJA523N/XCzNVaSrCKbd3GisOm1z9ScNIjKWEsyRGV7gsRfSvMn2v8sJZ3aqqp54WZVZS0pY/TC4LpmS1w+cxmmpnpxaqQ6Tbnx5dfPFtNFFKjgKplQlW1cCbbHyubgn064HkWqjVZO4CKu2tFAPvg+mlaKBI46caZGvK21yPz/4GCaMgm3xE1Tv4FSxbSLhjZgFvsL87dehPTHQ/s+7FUk8MGdVtUY6mV3FNAija11LHqdjb0xgIxpmWSFFVx8ZJ42FrenljrvZSjOZdi6cQlYZaWWRVktd1Ia4sffCsjcY8H4IJ5Pq+B7JWyrQpDU3jr6WZVaRQLFeGsX5Mp/dsGmaphpXLx61VSe9G3Lmv6YzFXVzzP/qFvKVMU6sLBxY2I977eeGuRpXU5+7VRkamMQMYfcDkR1twxNZ6LhSPzqYXkqJXbbxsDfhe++KIacz1ndQgu5FlVeJOG/a+nTJe0ldl8TakhlOj0O4v6XwDkjtRVkVWyuw1XkCkAsnMb9cegny0eXL6XTOh9gESsy5lk/8Ad0bSRqvMAnhbmOON1QUkc0QdgVRvgCsF9/8AGOWS5jl9NUy5zlxqab70hV4w4Wz38Q25EC/v54vgzbPM2ggoaHM/uiyOVZpDoBvchQwG3Pba+JJLaVlsW1Gl4dHzztLlmQUzwy1BMqLZIYyCxFuY/Cb8zji2d5xXdo5meRe7pVayrfwg8yT+I2xrYch7OZW8kfaHPhPVIus0tOD4jbgW5ny2xjM6zr+JVUYipY6WniWyQRnwr/ydzhuONCpzguLrLY56OCkWFYbrGCSW/P1wlMnfLK/HvG1enLH1XN4BCGO+7W4nyx9SUkk7FytlXYcsORNJ0rKdJjYeVmwfBIEjUlTqZuN7bW4flj16Nw4a+o8ltxxbTd3T1CPOnAaL8dJ6kY5gqSYbUhKamZYzZpvDsb2G2qx6cvnhRLEEhNtW+58XHBdTPrqVdCwW1lU8gOH76nAs5UyMGK6id7DGxVHNxp36WRVEwpWViLRge4x7JK6zMEBLA+LVj56eSAaNYfvBpbaw+eKmPisyFJBsWPwn3xnH4UYGtOB9NUhja9gNnHI3O3vjsf2V14ky2soXPijkWUXFtmWx+q/XHEadA0ioJFffgo+JuAx2r7LqSnjyCrIYGpapbUwPiCAAIPTiffCs3/IxNOaRtKmhglq45nUXBuduNsB9o89pciyeorZ2FolOlb7s3ID1OLayWSFD/MJYj4jyGPz12x7STZ9m0mmZ2pVYpApO1hsWt1P5Ynxw2YzLPSKYuqWlzbOpKmofXJPaR39eP6YKeWFInY+EDwgWub+XnirLKS6l2ZioayqeF8WVNCDJJIW/lruR54rZLgknl6rZVl8kc2uGpDLBq1KwuSDbr54j9672eKCNNMce+k/jPO+CaZWhhaybnc+XlgWSjkBSRL6tRsR1F/0wOquw8Wbabfwhgg06orWsPCRzB/5wllTTIlz4gxDD32+mHFOsrymeckCxKr0GB8yQa4REAXZr3HJf03wSJ5uH+r08FkcR70uRcsNvXGhpYUggWPY6Rv688K2McmYxwxk6Nr2wzUokSKg8J/LnjmLyvtFZLiRKoXMbG1hyF7WOLK2JWDk7m1j54nSExxC9/C7e+IzG6OfI475FX0VxMI45KcKCWNieeJSSmCEoVCu2+4BJ88UzA3jkS9yLXH78/piM8/fynvmPhQhTGALnlfywyhj6XUlLJUR2eRmubAE7ADrj0RM0zQmViFsLA8b8sDx1U0UXdRnSCdzzwZlgeFmdgQXAAY8bYGmrZ2zXhfDTNTSaJLBwNSADcHhv7YNoa+qpp2mp55YGUadUblTfieHy+eAp0CaVjJM8rbOfwjHjtJBShTGCoHENb54H0C36g/Mu1Oc12qGXNap4rWYGQ7jnjMxU71RMy3AB2ABsq247csEujau7cFda8fI4oSQRxrF4SwWxZWNwOnTHNVxD4NvrdjVYZaSJ2jqFEcfASEAuTx0j3xTJVnu4wQH7xrsBsNv82xKKvPcTJIgkdyrK7WNiNtxzFseSy001SKiXvZHZPEpYKNXTYcNhgFa9HxcVdfJccwjXQJImUXBZtjf97Yg0/wDpUcA21Aj3J/XA0SwSyN941hQvhKngfTmMFJHTxU4EzrOz/wDS0Egxeo4b+e+NbozEoxUvyqLkq9ciosEhZhZVHE+mFVR34nbQpRQbWJtY+Y64eVVZDEaemac1MUCkhhvZrbKp6YHjqDKBUmKSaUEGVmA0FuV7cR6jAqb9oFY4p8AKBI0717HWPCCeticXwTAqST4Y4wP74C7zupp49YY3B1LwJBOIU0heIgfib8sNXUTzXWO4HZqcO3FiTiLSakk6AYhK3dxpGp4DFbG1M/ntjBYOq3hW4uL/AL/ti2SrRKcxxqusjbwiy48gTvIJI+fLE44FkTxICCLgjiMG6+Qz/9k=';

    const BRAND_ASSET_STATS = Object.freeze({
      totalRawBytes: 30940,
      totalDataUriBytes: 41325,
      logoBytes: 2939,
      bannerBytes: 30363,
      characterBytes: 8023
    });

    module.exports = {
      BRAND_LOGO_DATA_URI,
      BRAND_BANNER_DATA_URI,
      BRAND_CHARACTER_DATA_URI,
      BRAND_ASSET_STATS
    };

  };
  __modules["ui/creator-tab.js"] = function (require, module, exports) {
    'use strict';

    const {
      CATALOG_SCHEMA_ID,
      SAMPLE_CATALOG,
      sanitizeTrackId,
      normalizeCatalogTrack,
      parseCatalogMarkerBlocks,
      serializeCatalogBlock
    } = require('../core/catalog-resolver.js');
    const { LOREBOOK_META } = require('../meta.js');
    const {
      extractSpotifyTrackUri,
      normalizeFirstMessages
    } = require('../adapters/playback-interface.js');
    const { callLlmByProvider, getProviderLabel } = require('../engine/llm-client.js');
    const { runBatchAiTagging } = require('../engine/autodj-tagger.js');
    const {
      extractBotProfileFromHost,
      buildCopyableRecommendationPrompt,
      generateOstRecommendations,
      matchRecommendationsWithSpotify
    } = require('../engine/ost-recommender.js');
    const {
      escapeHtml,
      copyTextReliable,
      openExternalWithFallback
    } = require('./dom-helpers.js');

    function spotifyUriToWebUrl(uri) {
      const m = String(uri || '').match(/spotify:track:([A-Za-z0-9]{10,40})/i);
      return m ? `https://open.spotify.com/track/${m[1]}` : 'https://open.spotify.com/';
    }

    function splitTags(csv) {
      return String(csv || '')
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }

    /**
     * LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
     * 이전 .json 백업 파일 텍스트 임시 로드 전용 파서
     */
    function parseLegacyJsonImport(trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        const rawTracks = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed.tracks)
            ? parsed.tracks
            : null;
        if (!rawTracks) return null;
        const tracks = rawTracks
          .map((t, idx) => normalizeCatalogTrack({ ...t, id: t && t.id ? t.id : `track_${idx + 1}` }, 1))
          .filter((t) => t && !t.disabled);
        return {
          schema: CATALOG_SCHEMA_ID,
          botTitle: typeof (parsed && parsed.botTitle) === 'string' ? parsed.botTitle.trim() : '',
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

    /**
     * 간편 로어북 문법([리스포티파이|...]) 파싱 (구버전 JSON 블록·파일은 임시 로드 전용 폴백)
     */
    function parseImportedCatalogText(rawText) {
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return { ok: false, error: '불러올 로어북 간편 목록 텍스트를 붙여넣어 주세요.' };
      }
      const trimmed = rawText.trim();

      // 1) 간편 문법 헤더 블록([리스포티파이|...]) 우선 시도 (구버전 주석 블록 임시 로드 포함)
      const markerBlocks = parseCatalogMarkerBlocks(trimmed, { allowHeaderless: false });
      if (markerBlocks.length > 0) {
        const mergedTracks = [];
        for (const b of markerBlocks) mergedTracks.push(...b.tracks);
        return {
          ok: true,
          catalog: {
            schema: CATALOG_SCHEMA_ID,
            botTitle: markerBlocks[0].botTitle || '',
            defaultPolicy: markerBlocks[0].defaultPolicy || {
              priorityMode: 'balanced',
              cooldownTurns: 0
            },
            tracks: mergedTracks
          }
        };
      }

      // 2) 헤더 없는 간편 문법("- 곡명 | 링크") 시도
      const bareBlocks = parseCatalogMarkerBlocks(trimmed, { allowHeaderless: true });
      if (bareBlocks.length > 0) {
        const mergedTracks = [];
        for (const b of bareBlocks) mergedTracks.push(...b.tracks);
        return {
          ok: true,
          catalog: {
            schema: CATALOG_SCHEMA_ID,
            botTitle: bareBlocks[0].botTitle || '',
            defaultPolicy: bareBlocks[0].defaultPolicy || {
              priorityMode: 'balanced',
              cooldownTurns: 0
            },
            tracks: mergedTracks
          }
        };
      }

      // 3) LEGACY-READ-ONLY: 이전 JSON 파일 임시 로드 전용 (차기 버전 삭제 예정)
      const legacyCatalog = parseLegacyJsonImport(trimmed);
      if (legacyCatalog) {
        return { ok: true, catalog: legacyCatalog };
      }

      return {
        ok: false,
        error: '해석할 수 없는 목록 형식입니다. [리스포티파이|...] 간편 로어북 문법을 확인해 주세요.'
      };
    }

    /**
     * 실시간 RISUMUSIC-CATALOG-V1 유효성 및 중복 URI/ID 검사
     */
    function validateCatalogDraft(draft) {
      const tracks = Array.isArray(draft && draft.tracks) ? draft.tracks : [];
      const errors = [];
      const warnings = [];
      const uriCounts = new Map();
      const idCounts = new Map();

      for (let i = 0; i < tracks.length; i += 1) {
        const t = tracks[i];
        if (!t || !t.uri || !extractSpotifyTrackUri(t.uri)) {
          errors.push(`${i + 1}번 곡: 유효한 Spotify 트랙 URI가 아닙니다.`);
        } else {
          uriCounts.set(t.uri, (uriCounts.get(t.uri) || 0) + 1);
        }
        const id = String((t && t.id) || '').trim();
        if (!id || !/^[a-z0-9_-]+$/.test(id)) {
          errors.push(`${i + 1}번 곡: ID("${id}")는 영문 소문자·숫자·_·-만 허용됩니다.`);
        } else {
          idCounts.set(id, (idCounts.get(id) || 0) + 1);
        }
        if ((!t.moods || t.moods.length === 0) && !t.note) {
          warnings.push(`${i + 1}번 곡(${t.title || id}): 분위기 태그나 설명이 비어 있습니다.`);
        }
      }

      const duplicateUris = [...uriCounts.entries()].filter(([, c]) => c > 1).map(([u]) => u);
      const duplicateIds = [...idCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
      if (duplicateUris.length) {
        warnings.push(`중복된 Spotify URI ${duplicateUris.length}건이 있습니다.`);
      }
      if (duplicateIds.length) {
        errors.push(`중복된 트랙 ID(${duplicateIds.join(', ')})가 있습니다.`);
      }

      return {
        ok: errors.length === 0,
        errors,
        warnings,
        duplicateUris,
        duplicateIds
      };
    }

    /**
     * AI 자동 태깅 초안 JSON 배열 내성 파서
     */
    function parseAiTaggingResponse(rawText) {
      if (typeof rawText !== 'string' || !rawText.trim()) return [];
      let cleaned = rawText.trim();
      cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

      const start = cleaned.indexOf('[');
      if (start === -1) return [];

      let depth = 0;
      let inStr = false;
      let escaped = false;
      let end = -1;
      for (let i = start; i < cleaned.length; i += 1) {
        const ch = cleaned[i];
        if (inStr) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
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
        return Array.isArray(arr) ? arr.filter((item) => item && typeof item === 'object') : [];
      } catch (_err) {
        return [];
      }
    }

    /**
     * AI 제안 태그를 기존 트랙 목록에 안전하게 병합 (URI·provider·sources 절대 불변!)
     */
    function mergeAiTagDrafts(tracks, suggestions) {
      const byId = new Map();
      for (const s of Array.isArray(suggestions) ? suggestions : []) {
        if (s && typeof s.id === 'string' && s.id.trim()) {
          byId.set(s.id.trim().toLowerCase(), s);
        }
      }
      let updatedCount = 0;
      const nextTracks = tracks.map((t) => {
        const match = byId.get(String(t.id || '').toLowerCase());
        if (!match) return t;
        updatedCount += 1;
        const moods = Array.isArray(match.moods)
          ? match.moods.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
          : t.moods;
        const characters = Array.isArray(match.characters)
          ? match.characters.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
          : t.characters;
        const note =
          typeof match.note === 'string' && match.note.trim() ? match.note.trim().slice(0, 140) : t.note;
        const priority =
          Number.isFinite(Number(match.priority)) && Number(match.priority) >= 1
            ? Math.min(3, Math.round(Number(match.priority)))
            : t.priority;

        return {
          ...t,
          characters,
          moods,
          note,
          priority
        };
      });
      return { tracks: nextTracks, updatedCount };
    }

    function summarizeCatalogQuotas(tracks) {
      const list = Array.isArray(tracks) ? tracks : [];
      const charCounts = new Map();
      const personaCounts = new Map();
      for (const tr of list) {
        if (!tr || typeof tr !== 'object') continue;
        if (Array.isArray(tr.characters)) {
          for (const rawC of tr.characters) {
            const c = String(rawC || '').trim();
            if (!c) continue;
            charCounts.set(c, (charCounts.get(c) || 0) + 1);
          }
        }
        if (Array.isArray(tr.personas)) {
          for (const rawP of tr.personas) {
            const p = String(rawP || '').trim();
            if (!p) continue;
            personaCounts.set(p, (personaCounts.get(p) || 0) + 1);
          }
        }
      }
      const overCharList = [];
      for (const [name, count] of charCounts.entries()) {
        if (count > 50) overCharList.push({ name, count });
      }
      const overPersonaList = [];
      for (const [name, count] of personaCounts.entries()) {
        if (count > 50) overPersonaList.push({ name, count });
      }
      return {
        total: list.length,
        distinctCharCount: charCounts.size,
        overCharList,
        overPersonaList,
        overJev250: list.length > 250
      };
    }

    async function generateAiTagsForTracks({
      hostAdapter,
      storage,
      tracks,
      botTitle = '',
      botContext = '',
      forceAll = false,
      onBatchMerged = null,
      onProgress = null,
      shouldAbort = null,
      diagnostics = null
    }) {
      if (!Array.isArray(tracks) || tracks.length === 0) {
        throw new Error('태깅할 곡이 목록에 없습니다. 먼저 플레이리스트나 곡을 추가해 주세요.');
      }

      let workingTracks = tracks.slice();
      let totalUpdated = 0;

      const runRes = await runBatchAiTagging({
        hostAdapter,
        storage,
        tracks: workingTracks,
        sourceName: botTitle || '(미지정)',
        botContext,
        includeCharacters: true,
        forceAll,
        delayMs: 400,
        onProgress,
        shouldAbort,
        diagnostics,
        onBatchTagged: async (batchTagged, meta) => {
          const merged = mergeAiTagDrafts(workingTracks, batchTagged);
          workingTracks = merged.tracks;
          totalUpdated += merged.updatedCount;
          if (typeof onBatchMerged === 'function') {
            await onBatchMerged(workingTracks, merged.updatedCount, meta);
          }
          return { savedCount: merged.updatedCount };
        }
      });

      if (totalUpdated === 0 && !runRes.aborted && runRes.totalTargets > 0) {
        throw new Error('AI 응답에서 유효한 태그 초안 JSON 배열을 찾지 못했습니다.');
      }
      if (diagnostics && (totalUpdated > 0 || runRes.aborted)) {
        diagnostics.record(runRes.aborted ? 'WARN' : 'INFO', {
          code: runRes.aborted ? 'CREATOR_AI_TAG_ABORTED' : 'CREATOR_AI_TAGGED',
          source: 'creator',
          message: runRes.aborted
            ? `${runRes.providerLabel} 제작자 자동 태깅 중단 (${totalUpdated}곡 반영 완료)`
            : `${runRes.providerLabel} 자동 태깅 초안 ${totalUpdated}곡 반영 완료 (${runRes.batchSize}곡/배치)`
        });
      }
      return {
        tracks: workingTracks,
        updatedCount: totalUpdated,
        aborted: runRes.aborted,
        batchSize: runRes.batchSize,
        providerLabel: runRes.providerLabel,
        remainingUntagged: runRes.remainingUntagged
      };
    }

    function triggerTextDownload(doc, filename, content) {
      try {
        if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          return false;
        }
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = filename;
        doc.body.appendChild(a);
        if (typeof a.click === 'function') a.click();
        if (a.parentNode) a.parentNode.removeChild(a);
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch (_err) {}
        }, 1000);
        return true;
      } catch (_err) {
        return false;
      }
    }

    function createCreatorTab({
      hostAdapter,
      storage,
      spotifyConnect,
      catalogResolver,
      diagnostics = null,
      onCatalogApplied = null
    }) {
      let draft = {
        schema: CATALOG_SCHEMA_ID,
        botTitle: '',
        defaultPolicy: { priorityMode: 'balanced', cooldownTurns: 0 },
        tracks: []
      };
      let initialized = false;
      let botContext = '';
      let playlistsCache = [];
      let modalView = ''; // '' | 'tracks' | 'recommend'
      let editingTrackIdx = -1;
      let modalSearchQuery = '';
      let compactVisibleLimit = 50;
      let modalPage = 1;
      const MODAL_PAGE_SIZE = 50;
      let aiTaggingRunning = false;
      let aiTagAbortRequested = false;
      let previewFallbackTrack = null;
      let botGreetings = [];
      let personaList = [];
      let activePersona = null;
      let selectedPersonaTarget = '';
      const recState = {
        botDescription: '',
        loreEntries: [],
        selectedLoreUids: new Set(),
        loreSearch: '',
        genres: '',
        referenceWorks: '',
        vocalPref: 'any', // 'any' | 'instrumental' | 'vocal'
        count: 6,
        items: [],
        searchQuery: '',
        searchResults: []
      };

      function ensureUniqueTrackId(baseId) {
        const used = new Set(draft.tracks.map((t) => t.id));
        let cand = sanitizeTrackId(baseId, `track_${draft.tracks.length + 1}`);
        let suffix = 2;
        while (used.has(cand)) {
          cand = `${sanitizeTrackId(baseId, 'track')}_${suffix}`;
          suffix += 1;
        }
        return cand;
      }

      async function syncFromCurrentBot({ overwrite = false } = {}) {
        if (initialized && !overwrite) return;
        if (catalogResolver) {
          const resolved = await catalogResolver.resolveCurrentCatalog({ includeAllPersonas: true });
          const sourceTracks = Array.isArray(resolved.allTracks) ? resolved.allTracks : resolved.tracks;
          if (resolved.activePersona) {
            activePersona = resolved.activePersona;
            if (!selectedPersonaTarget && activePersona.name) {
              selectedPersonaTarget = activePersona.name;
            }
          }
          draft = {
            schema: CATALOG_SCHEMA_ID,
            botTitle: resolved.botTitle || '',
            defaultPolicy: resolved.defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
            tracks: sourceTracks.map((t) => ({
              id: t.id,
              title: t.title,
              artist: t.artist || '',
              provider: t.provider || 'spotify',
              uri: t.uri,
              sources: t.sources || { spotify: t.uri },
              characters: Array.isArray(t.characters) ? t.characters.slice() : [],
              personas: Array.isArray(t.personas) ? t.personas.slice() : [],
              firstMessages: normalizeFirstMessages(t.firstMessages),
              moods: Array.isArray(t.moods) ? t.moods.slice() : [],
              note: t.note || '',
              priority: t.priority || 1,
              repeat: typeof t.repeat === 'boolean' ? t.repeat : true
            }))
          };
        }
        if (hostAdapter) {
          try {
            const [profile, personas] = await Promise.all([
              !recState.botDescription || recState.loreEntries.length === 0 || botGreetings.length === 0 || overwrite
                ? extractBotProfileFromHost(hostAdapter)
                : Promise.resolve(null),
              typeof hostAdapter.listPersonas === 'function'
                ? hostAdapter.listPersonas().catch(() => [])
                : Promise.resolve([])
            ]);
            if (profile) {
              if (!recState.botDescription && profile.description) recState.botDescription = profile.description;
              if (!draft.botTitle && profile.botTitle) draft.botTitle = profile.botTitle;
              if (Array.isArray(profile.loreEntries) && profile.loreEntries.length > 0) {
                recState.loreEntries = profile.loreEntries;
              }
              if (Array.isArray(profile.greetings)) {
                botGreetings = profile.greetings;
              }
            }
            if (Array.isArray(personas) && personas.length > 0) {
              personaList = personas;
              if (!selectedPersonaTarget) {
                const sel = personas.find((p) => p.isSelected) || personas[0];
                if (sel && sel.name) selectedPersonaTarget = sel.name;
              }
            }
          } catch (_err) {
            // ignore
          }
        }
        initialized = true;
      }

      function renderHtml(catalogInfo) {
        const val = validateCatalogDraft(draft);
        const dupUriSet = new Set(val.duplicateUris);

        const statusBadgeClass = val.ok ? 'rm-status-pill connected' : 'rm-status-pill';
        const statusSummary = val.ok
          ? `● 목록 정상 · 총 ${draft.tracks.length}곡${val.warnings.length ? ` (권장 안내 ${val.warnings.length}건)` : ''}`
          : `○ 확인 필요 ${val.errors.length}건 · ${val.errors[0]}`;

        const playlistsHtml = playlistsCache.length
          ? `<div class="rm-device-list">${playlistsCache
              .map(
                (pl) =>
                  `<button type="button" class="rm-btn full" data-rm-cr-import-pl="${escapeHtml(pl.id)}" data-rm-cr-import-name="${escapeHtml(pl.name)}">+ ${escapeHtml(pl.name)} (${pl.total}곡 가져오기)</button>`
              )
              .join('')}</div>`
          : '';

        const checkedRecCount = recState.items.filter((it) => it.checked && it.matched && it.candidates[it.selectedIndex]).length;
        const recItemsInnerHtml = recState.items
          .map((item, idx) => {
            const sug = item.suggestion;
            const cur = item.candidates[item.selectedIndex] || null;
            const tagsLine = [
              sug.characters && sug.characters.length ? `인물: ${sug.characters.join(', ')}` : '',
              sug.moods && sug.moods.length ? `분위기: ${sug.moods.join(', ')}` : '',
              `우선순위 ${sug.priority || 1}`
            ]
              .filter(Boolean)
              .join(' · ');
            return `
              <div class="rm-track-card ${cur ? '' : 'dup'}" data-rm-cr-rec-row="${idx}">
                <div class="rm-row-between">
                  <strong>#${idx + 1} AI 추천: ${escapeHtml(sug.title)}${sug.artist ? ` — ${escapeHtml(sug.artist)}` : ''}</strong>
                  <div class="rm-row">
                    ${
                      cur
                        ? `<button type="button" class="rm-btn ${item.checked ? 'active' : 'ghost'}" data-rm-cr-rec-toggle="${idx}">${item.checked ? '✓ 추가 선택됨' : '○ 제외'}</button>`
                        : '<span class="rm-hint">미발견</span>'
                    }
                  </div>
                </div>
                <div class="rm-hint">${
                  cur
                    ? `Spotify 매칭 (${item.selectedIndex + 1}/${item.candidates.length}): <b>${escapeHtml(cur.title)}</b> — ${escapeHtml(cur.artist)}${cur.album ? ` (${escapeHtml(cur.album)})` : ''}`
                    : `Spotify에서 정확히 일치하는 곡을 찾지 못했습니다.${item.statusNote ? ` (${escapeHtml(item.statusNote)})` : ''}`
                }</div>
                <div class="rm-hint">${escapeHtml(tagsLine)}${sug.note ? ` · ${escapeHtml(sug.note)}` : ''}</div>
                <div class="rm-row">
                  ${cur ? `<button type="button" class="rm-btn ghost" data-rm-cr-rec-preview="${idx}">▶ 미리듣기</button>` : ''}
                  ${
                    item.candidates.length > 1
                      ? `<button type="button" class="rm-btn ghost" data-rm-cr-rec-cycle="${idx}">다른 후보 (${item.selectedIndex + 1}/${item.candidates.length})</button>`
                      : ''
                  }
                  <input class="rm-input" style="flex:1;min-width:140px;" type="text" data-rm-cr-rec-requery="${idx}" value="${escapeHtml(sug.searchQuery || `${sug.title} ${sug.artist}`.trim())}" placeholder="재검색 키워드">
                  <button type="button" class="rm-btn" data-rm-cr-rec-retry="${idx}">재검색</button>
                </div>
              </div>`;
          })
          .join('');

        const recSummaryBtnHtml = recState.items.length
          ? `<div class="rm-row">
              <button type="button" class="rm-btn primary full" id="rm-cr-open-rec-modal">✨ AI 추천 매칭 결과 창 열기 (${recState.items.length}곡 · 선택 ${checkedRecCount}곡)</button>
            </div>`
          : '';

        const previewFallbackHtml = previewFallbackTrack
          ? `<div class="rm-notice-warn" id="rm-cr-preview-fallback">
              <div><b>모바일 미리듣기 안내:</b> 백그라운드의 Spotify 앱이 대기 상태여서 기기를 찾지 못했습니다. 아래 버튼으로 <b>${escapeHtml(previewFallbackTrack.title)}</b>을(를) Spotify 앱에서 바로 열어 재생해 보세요.</div>
              <div class="rm-row" style="margin-top:8px;">
                <button type="button" class="rm-btn primary" id="rm-cr-preview-open-app">Spotify 앱에서 바로 듣기 ↗</button>
                <button type="button" class="rm-btn ghost" id="rm-cr-preview-copy-url">트랙 주소 복사</button>
                <button type="button" class="rm-btn ghost" id="rm-cr-preview-dismiss">닫기</button>
              </div>
            </div>`
          : '';

        const spSearchHtml = recState.searchResults.length
          ? `<div class="rm-scroll-box" id="rm-cr-sp-search-results">${recState.searchResults
              .map(
                (tr, idx) => `
                  <div class="rm-compact-row">
                    <div class="rm-compact-meta">
                      <div class="rm-compact-title">${escapeHtml(tr.title)}</div>
                      <div class="rm-hint">${escapeHtml(tr.artist)}${tr.album ? ` · ${escapeHtml(tr.album)}` : ''}</div>
                    </div>
                    <div class="rm-row">
                      <button type="button" class="rm-btn ghost" data-rm-cr-sp-preview="${idx}">▶ 미리듣기</button>
                      <button type="button" class="rm-btn primary" data-rm-cr-sp-add="${idx}">+ 추가</button>
                    </div>
                  </div>`
              )
              .join('')}</div>`
          : '';

        const visibleCompactTracks = draft.tracks.slice(0, compactVisibleLimit);
        const compactMoreHtml =
          draft.tracks.length > compactVisibleLimit
            ? `<div class="rm-row" style="margin-top:8px;">
                <button type="button" class="rm-btn full" id="rm-cr-compact-more">+50곡 더 보기 (${visibleCompactTracks.length} / ${draft.tracks.length}곡 표시 중)</button>
              </div>`
            : '';
        const compactTracksHtml =
          draft.tracks.length === 0
            ? `<div class="rm-hint">아직 추가된 곡이 없습니다. 위에서 AI 추천·Spotify 검색·플레이리스트 가져오기 또는 곡 링크를 추가해 보세요.</div>`
            : `<div class="rm-scroll-box" id="rm-cr-compact-list">${visibleCompactTracks
                .map((tr, idx) => {
                  const isDup = dupUriSet.has(tr.uri);
                  const sub = [
                    tr.artist || '',
                    tr.firstMessages && tr.firstMessages.length ? `첫메시지:#${tr.firstMessages.join(',#')}` : '',
                    tr.personas && tr.personas.length ? `페르소나:${tr.personas.join(',')}` : '',
                    tr.characters && tr.characters.length ? `인물:${tr.characters.join(',')}` : '',
                    tr.moods && tr.moods.length ? tr.moods.slice(0, 3).join(',') : ''
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return `
                    <div class="rm-compact-row ${isDup ? 'dup' : ''}" data-rm-cr-idx="${idx}">
                      <div class="rm-compact-meta">
                        <div class="rm-compact-title">#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복)' : ''}</div>
                        <div class="rm-hint">${escapeHtml(sub || tr.id)}</div>
                      </div>
                      <div class="rm-row">
                        <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶</button>
                        <button type="button" class="rm-btn" data-rm-cr-edit-open="${idx}">편집</button>
                        <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
                      </div>
                    </div>`;
                })
                .join('')}</div>${compactMoreHtml}`;

        const buildTrackDetailCard = (tr, idx) => {
          const isDup = dupUriSet.has(tr.uri);
          return `
            <div class="rm-track-card ${isDup ? 'dup' : ''}" data-rm-cr-idx="${idx}">
              <div class="rm-row-between">
                <strong>#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복 URI)' : ''}</strong>
                <div class="rm-row">
                  <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶ 미리듣기</button>
                  <button type="button" class="rm-btn ghost" data-rm-cr-up="${idx}">↑</button>
                  <button type="button" class="rm-btn ghost" data-rm-cr-down="${idx}">↓</button>
                  <button type="button" class="rm-btn ghost" data-rm-cr-edit-close="1">접기</button>
                  <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
                </div>
              </div>
              <div class="rm-grid-2">
                <div class="rm-field">
                  <label>트랙 ID (영문소문자·숫자·_)</label>
                  <input class="rm-input" type="text" data-rm-cr-field="id" data-rm-cr-row="${idx}" value="${escapeHtml(tr.id)}">
                </div>
                <div class="rm-field">
                  <label>곡 제목</label>
                  <input class="rm-input" type="text" data-rm-cr-field="title" data-rm-cr-row="${idx}" value="${escapeHtml(tr.title)}">
                </div>
                <div class="rm-field">
                  <label>아티스트</label>
                  <input class="rm-input" type="text" data-rm-cr-field="artist" data-rm-cr-row="${idx}" value="${escapeHtml(tr.artist || '')}">
                </div>
                <div class="rm-field">
                  <label>전용 등장인물 (쉼표 구분)</label>
                  <input class="rm-input" type="text" data-rm-cr-field="characters" data-rm-cr-row="${idx}" value="${escapeHtml((tr.characters || []).join(', '))}" placeholder="예: 엘리나, 주인공">
                </div>
                <div class="rm-field">
                  <label>분위기/장면 태그 (쉼표 구분)</label>
                  <input class="rm-input" type="text" data-rm-cr-field="moods" data-rm-cr-row="${idx}" value="${escapeHtml((tr.moods || []).join(', '))}" placeholder="예: 긴장, 결투, 위기">
                </div>
                <div class="rm-field">
                  <label>재생 타이밍 설명 (AI 선곡 핵심)</label>
                  <input class="rm-input" type="text" data-rm-cr-field="note" data-rm-cr-row="${idx}" value="${escapeHtml(tr.note || '')}" placeholder="예: 무기를 들거나 전투가 시작될 때">
                </div>
                <div class="rm-field">
                  <label>고정 첫 메시지 번호 (예: 1 또는 1, 2)</label>
                  <input class="rm-input" type="text" data-rm-cr-field="firstMessages" data-rm-cr-row="${idx}" value="${escapeHtml((tr.firstMessages || []).join(', '))}" placeholder="비워두면 일반 곡 · 1=기본 첫 메시지">
                </div>
                <div class="rm-field">
                  <label>전용 페르소나 (쉼표 구분 · 비우면 모든 페르소나 공용)</label>
                  <div class="rm-row">
                    <input class="rm-input" style="flex:1;min-width:120px;" type="text" data-rm-cr-field="personas" data-rm-cr-row="${idx}" value="${escapeHtml((tr.personas || []).join(', '))}" placeholder="예: 기사 레온">
                    ${activePersona && activePersona.name ? `<button type="button" class="rm-btn ghost" data-rm-cr-fill-persona="${idx}">+ ${escapeHtml(activePersona.name)}</button>` : ''}
                  </div>
                </div>
              </div>
              <div class="rm-row">
                <button type="button" class="rm-btn ${tr.priority === 1 ? 'active' : ''}" data-rm-cr-prio="1" data-rm-cr-row="${idx}">우선순위 1(일반)</button>
                <button type="button" class="rm-btn ${tr.priority === 2 ? 'active' : ''}" data-rm-cr-prio="2" data-rm-cr-row="${idx}">2(캐릭터/이벤트)</button>
                <button type="button" class="rm-btn ${tr.priority === 3 ? 'active' : ''}" data-rm-cr-prio="3" data-rm-cr-row="${idx}">3(클라이맥스)</button>
                <button type="button" class="rm-btn ${tr.repeat ? 'active' : ''}" data-rm-cr-repeat="${idx}">${tr.repeat ? '한 곡 반복: ON' : '한 곡 반복: OFF'}</button>
              </div>
            </div>`;
        };

        const filteredModalTracks = draft.tracks
          .map((tr, idx) => ({ tr, idx }))
          .filter(({ tr }) => {
            const q = modalSearchQuery.trim().toLowerCase();
            if (!q) return true;
            return [tr.id, tr.title, tr.artist, (tr.characters || []).join(' '), (tr.moods || []).join(' '), tr.note]
              .join(' ')
              .toLowerCase()
              .includes(q);
          });

        const totalModalPages = Math.max(1, Math.ceil(filteredModalTracks.length / MODAL_PAGE_SIZE));
        if (modalPage > totalModalPages) modalPage = totalModalPages;
        if (modalPage < 1) modalPage = 1;
        const modalPageStart = (modalPage - 1) * MODAL_PAGE_SIZE;
        const pagedModalTracks = filteredModalTracks.slice(modalPageStart, modalPageStart + MODAL_PAGE_SIZE);
        const modalPagerHtml =
          totalModalPages > 1
            ? `<div class="rm-row-between" style="margin:6px 0;">
                <button type="button" class="rm-btn ghost" data-rm-cr-modal-page="prev" ${modalPage <= 1 ? 'disabled' : ''}>◀ 이전 50곡</button>
                <span class="rm-hint">${modalPage} / ${totalModalPages} 페이지 (${modalPageStart + 1}~${Math.min(filteredModalTracks.length, modalPageStart + MODAL_PAGE_SIZE)} / 총 ${filteredModalTracks.length}곡)</span>
                <button type="button" class="rm-btn ghost" data-rm-cr-modal-page="next" ${modalPage >= totalModalPages ? 'disabled' : ''}>다음 50곡 ▶</button>
              </div>`
            : '';

        const tracksModalHtml =
          modalView === 'tracks'
            ? `<div class="rm-submodal-backdrop" id="rm-cr-tracks-modal">
                <div class="rm-submodal">
                  <div class="rm-submodal-head">
                    <h3>수록곡 전체 관리 · 편집 (${draft.tracks.length}곡)</h3>
                    <div class="rm-row">
                      ${draft.tracks.length ? '<button type="button" class="rm-btn danger" id="rm-cr-clear-tracks">목록 비우기</button>' : ''}
                      <button type="button" class="rm-btn primary" id="rm-cr-close-modal">닫기 ✕</button>
                    </div>
                  </div>
                  <div class="rm-submodal-body">
                    ${previewFallbackHtml}
                    <div class="rm-row">
                      <input id="rm-cr-modal-search" class="rm-input" style="flex:1;min-width:180px;" type="text" value="${escapeHtml(modalSearchQuery)}" placeholder="곡 제목 · 아티스트 · 태그 검색">
                      <button type="button" class="rm-btn" id="rm-cr-modal-search-btn">검색</button>
                    </div>
                    ${modalPagerHtml}
                    ${
                      pagedModalTracks.length === 0
                        ? '<div class="rm-hint">표시할 곡이 없습니다.</div>'
                        : pagedModalTracks
                            .map(({ tr, idx }) => {
                              if (editingTrackIdx === idx) return buildTrackDetailCard(tr, idx);
                              const isDup = dupUriSet.has(tr.uri);
                              return `
                                <div class="rm-compact-row ${isDup ? 'dup' : ''}">
                                  <div class="rm-compact-meta">
                                    <div class="rm-compact-title">#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복)' : ''}</div>
                                    <div class="rm-hint">${escapeHtml([tr.artist, (tr.moods || []).join(', '), tr.note].filter(Boolean).join(' · ') || tr.id)}</div>
                                  </div>
                                  <div class="rm-row">
                                    <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶</button>
                                    <button type="button" class="rm-btn" data-rm-cr-edit-open="${idx}">편집</button>
                                    <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
                                  </div>
                                </div>`;
                            })
                            .join('')
                    }
                    ${modalPagerHtml}
                  </div>
                </div>
              </div>`
            : '';

        const recModalHtml =
          modalView === 'recommend' && recState.items.length > 0
            ? `<div class="rm-submodal-backdrop" id="rm-cr-rec-modal">
                <div class="rm-submodal">
                  <div class="rm-submodal-head">
                    <h3>✨ AI 추천 · Spotify 매칭 결과 (${recState.items.length}곡)</h3>
                    <button type="button" class="rm-btn ghost" id="rm-cr-close-modal">닫기 ✕</button>
                  </div>
                  <div class="rm-submodal-body" id="rm-cr-rec-results">
                    ${previewFallbackHtml}
                    ${recItemsInnerHtml}
                    <div class="rm-row">
                      <button type="button" class="rm-btn primary full" id="rm-cr-rec-apply-selected" ${checkedRecCount === 0 ? 'disabled' : ''}>✓ 선택한 ${checkedRecCount}곡 카탈로그에 일괄 추가</button>
                    </div>
                  </div>
                </div>
              </div>`
            : '';

        const quotaSummary = summarizeCatalogQuotas(draft.tracks);
        const quotaNotes = [];
        if (quotaSummary.overJev250) {
          quotaNotes.push(`총 ${quotaSummary.total}곡 — 보조·외부 생성 모델은 최대 500곡 전수 선곡, Decision 모델(Gemini Decision 2 · Jev)은 250곡 초과 시 스마트 균형 로컬 필터로 250곡 압축 후 1회 판정`);
        }
        if (quotaSummary.distinctCharCount >= 2 && quotaSummary.overCharList.length > 0) {
          const charText = quotaSummary.overCharList.slice(0, 3).map((x) => `${x.name}(${x.count}곡)`).join(', ');
          quotaNotes.push(`다중 캐릭터 50곡 균형 안내: ${charText} — 런타임 필터 개입 시 캐릭터당 최대 50곡 균등 배분`);
        }
        if (quotaSummary.overPersonaList.length > 0) {
          const perText = quotaSummary.overPersonaList.slice(0, 3).map((x) => `${x.name}(${x.count}곡)`).join(', ');
          quotaNotes.push(`페르소나 50곡 균형 안내: ${perText} — 런타임 필터 개입 시 페르소나당 최대 50곡 균등 배분`);
        }
        const quotaHintHtml = quotaNotes.length
          ? `<div class="rm-notice-warn" id="rm-cr-quota-hint" style="margin:8px 0;">${quotaNotes.map((line) => `<div>• ${escapeHtml(line)}</div>`).join('')}</div>`
          : '';
        const untaggedDraftCount = draft.tracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0).length;

        const liveLorePreview = serializeCatalogBlock(draft);

        const loreFilterQuery = recState.loreSearch.trim().toLowerCase();
        const visibleLoreEntries = recState.loreEntries.filter((entry) => {
          if (!loreFilterQuery) return true;
          return `${entry.comment} ${entry.key} ${entry.preview}`.toLowerCase().includes(loreFilterQuery);
        });
        const selectedLoreCount = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid)).length;
        const lorePickerHtml =
          recState.loreEntries.length > 0
            ? `<details class="rm-details" open>
                <summary>로어북 항목 선택 반영 (${selectedLoreCount} / ${recState.loreEntries.length}개 선택됨)</summary>
                <div class="rm-details-body">
                  <p class="rm-sub">봇 디스크립션 외에 곡 분위기에 반영할 로어북 항목을 선택하세요. 선택한 항목만 AI 추천에 함께 입력됩니다.</p>
                  <div class="rm-row">
                    <input id="rm-cr-lore-search" class="rm-input" style="flex:1;min-width:150px;" type="text" value="${escapeHtml(recState.loreSearch)}" placeholder="로어북 제목·키워드 검색">
                    <button type="button" class="rm-btn ghost" id="rm-cr-lore-all">전체 선택</button>
                    <button type="button" class="rm-btn ghost" id="rm-cr-lore-active">항상 활성만</button>
                    <button type="button" class="rm-btn ghost" id="rm-cr-lore-none">선택 해제</button>
                  </div>
                  <div class="rm-scroll-box" id="rm-cr-lore-list">
                    ${
                      visibleLoreEntries.length === 0
                        ? '<div class="rm-hint">검색 조건과 일치하는 로어북 항목이 없습니다.</div>'
                        : visibleLoreEntries
                            .map((entry) => {
                              const checked = recState.selectedLoreUids.has(entry.uid);
                              return `
                                <div class="rm-compact-row">
                                  <div class="rm-compact-meta">
                                    <div class="rm-compact-title">${escapeHtml(entry.comment)}${entry.alwaysActive ? ' · [항상 활성]' : ''} <span class="rm-hint">(${entry.charCount}자)</span></div>
                                    <div class="rm-hint">${escapeHtml(entry.preview)}</div>
                                  </div>
                                  <div class="rm-row">
                                    <button type="button" class="rm-btn ${checked ? 'active' : ''}" data-rm-cr-lore-toggle="${escapeHtml(entry.uid)}">${checked ? '✓ 반영' : '선택'}</button>
                                  </div>
                                </div>`;
                            })
                            .join('')
                    }
                  </div>
                </div>
              </details>`
            : '';

        const greetingAssignHtml =
          botGreetings.length > 0
            ? `<details class="rm-details" open>
                <summary>첫 메시지별 고정 BGM 지정 (${botGreetings.length}개 첫 메시지 · 첫 채팅 전송 시 즉시 재생)</summary>
                <div class="rm-details-body">
                  <p class="rm-sub">각 첫 메시지마다 고정 BGM을 지정해 두면, 사용자가 첫 채팅을 보내자마자 AI 추론 대기 없이 지정된 곡이 즉시 재생됩니다.</p>
                  <div class="rm-scroll-box">
                    ${botGreetings
                      .map((g) => {
                        const assigned = draft.tracks.find(
                          (t) => Array.isArray(t.firstMessages) && t.firstMessages.includes(g.number)
                        );
                        const assignedId = assigned ? assigned.id : '';
                        const opts = [
                          `<option value="">(지정 안 함 — AI 자동 선곡)</option>`,
                          ...draft.tracks.map(
                            (t) =>
                              `<option value="${escapeHtml(t.id)}" ${t.id === assignedId ? 'selected' : ''}>${escapeHtml(
                                t.artist ? `${t.title} - ${t.artist}` : t.title
                              )}</option>`
                          )
                        ].join('');
                        return `
                          <div class="rm-compact-row">
                            <div class="rm-compact-meta">
                              <div class="rm-compact-title">${escapeHtml(g.label)}</div>
                              <div class="rm-hint">${escapeHtml(g.preview)}</div>
                            </div>
                            <div class="rm-row">
                              <select class="rm-select" style="min-width:170px;max-width:240px;" data-rm-cr-greeting-assign="${g.number}">${opts}</select>
                            </div>
                          </div>`;
                      })
                      .join('')}
                  </div>
                </div>
              </details>`
            : '';

        const personaQuickBtnsHtml = personaList.length
          ? `<div class="rm-row" style="margin-top:6px;">${personaList
              .slice(0, 8)
              .map(
                (p) =>
                  `<button type="button" class="rm-btn ghost ${selectedPersonaTarget === p.name ? 'active' : ''}" data-rm-cr-pick-persona="${escapeHtml(p.name)}">${escapeHtml(p.name)}${p.isSelected ? ' (현재)' : ''}</button>`
              )
              .join('')}</div>`
          : '';

        return `
          <section class="rm-card" id="rm-creator-root" data-rm-creator-tracks="${draft.tracks.length}">
            <h2>제작자 스튜디오 — 봇 배경음악 목록 만들기</h2>
            <p class="rm-sub">아래에서 곡을 추가하고 <b>[봇 로어북에 바로 저장]</b>을 누르면 현재 봇의 로어북에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목으로 직접 저장됩니다. (항상 활성화 OFF 상태이므로 메인 채팅 토큰을 쓰지 않습니다)</p>
            <div class="${statusBadgeClass}" id="rm-cr-validation-badge">${escapeHtml(statusSummary)}</div>

            <div class="rm-grid-2">
              <div class="rm-field">
                <label for="rm-cr-bot-title">봇 / 작품 제목</label>
                <input id="rm-cr-bot-title" class="rm-input" type="text" value="${escapeHtml(draft.botTitle || (catalogInfo && catalogInfo.botTitle) || '')}" placeholder="예: 샘플 시나리오 봇">
              </div>
              <div class="rm-field">
                <label>봇 권장 선곡 기준</label>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'balanced' ? 'active' : ''}" data-rm-cr-policy="balanced">균형</button>
                  <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'character-first' ? 'active' : ''}" data-rm-cr-policy="character-first">등장인물</button>
                  <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'mood-first' ? 'active' : ''}" data-rm-cr-policy="mood-first">분위기</button>
                </div>
              </div>
            </div>

            <div class="rm-row">
              <button type="button" class="rm-btn primary" id="rm-cr-load-playlists">내 Spotify 플레이리스트에서 가져오기</button>
              <button type="button" class="rm-btn" id="rm-cr-load-current">현재 봇 목록 다시 불러오기</button>
              <button type="button" class="rm-btn ghost" id="rm-cr-load-sample">샘플 불러오기</button>
              ${val.duplicateUris.length ? '<button type="button" class="rm-btn danger" id="rm-cr-dedup-uri">중복 곡 정리</button>' : ''}
            </div>
            ${playlistsHtml}
          </section>

          <section class="rm-card" id="rm-cr-recommend-card">
            <h2>✨ AI OST 추천 &amp; Spotify 실시간 매칭</h2>
            <p class="rm-sub">현재 봇의 디스크립션과 원하는 장르를 바탕으로 AI가 어울리는 곡을 추천하고, <b>Spotify 검색 API</b>로 실제 트랙을 찾아 바로 미리듣기·추가할 수 있습니다.</p>
            <div class="rm-row">
              <button type="button" class="rm-btn" id="rm-cr-rec-load-bot">현재 봇 디스크립션 · 로어북 · 첫 메시지 불러오기</button>
              <button type="button" class="rm-btn ghost" id="rm-cr-rec-copy-prompt">추천 프롬프트 복사</button>
            </div>
            <div class="rm-field">
              <label for="rm-cr-rec-desc">봇 디스크립션 · 세계관 · 등장인물</label>
              <textarea id="rm-cr-rec-desc" class="rm-textarea" placeholder="현재 봇 설명을 자동으로 불러오거나 원하는 세계관·등장인물을 직접 적어 주세요.">${escapeHtml(recState.botDescription)}</textarea>
            </div>
            ${lorePickerHtml}
            <div class="rm-grid-2">
              <div class="rm-field">
                <label for="rm-cr-rec-genres">선호 장르 · 분위기</label>
                <input id="rm-cr-rec-genres" class="rm-input" type="text" value="${escapeHtml(recState.genres)}" placeholder="예: 다크 판타지, 오케스트라, 잔잔한 피아노, 재즈">
              </div>
              <div class="rm-field">
                <label for="rm-cr-rec-ref">참고 작품 · 아티스트 (선택)</label>
                <input id="rm-cr-rec-ref" class="rm-input" type="text" value="${escapeHtml(recState.referenceWorks)}" placeholder="예: 니어 오토마타, 지브리, 사와노 히로유키">
              </div>
            </div>
            <div class="rm-grid-2">
              <div class="rm-field">
                <label>보컬 스타일</label>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${recState.vocalPref === 'any' ? 'active' : ''}" data-rm-cr-rec-vocal="any">상관없음</button>
                  <button type="button" class="rm-btn ${recState.vocalPref === 'instrumental' ? 'active' : ''}" data-rm-cr-rec-vocal="instrumental">연주곡 위주</button>
                  <button type="button" class="rm-btn ${recState.vocalPref === 'vocal' ? 'active' : ''}" data-rm-cr-rec-vocal="vocal">보컬 포함</button>
                </div>
              </div>
              <div class="rm-field">
                <label>추천 곡 수</label>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${recState.count === 4 ? 'active' : ''}" data-rm-cr-rec-count="4">4곡</button>
                  <button type="button" class="rm-btn ${recState.count === 6 ? 'active' : ''}" data-rm-cr-rec-count="6">6곡</button>
                  <button type="button" class="rm-btn ${recState.count === 8 ? 'active' : ''}" data-rm-cr-rec-count="8">8곡</button>
                  <button type="button" class="rm-btn ${recState.count === 10 ? 'active' : ''}" data-rm-cr-rec-count="10">10곡</button>
                </div>
              </div>
            </div>
            <div class="rm-row">
              <button type="button" class="rm-btn primary full" id="rm-cr-rec-run">✨ AI 추천 생성 + Spotify 자동 매칭</button>
            </div>
            ${recSummaryBtnHtml}
            ${modalView === '' ? previewFallbackHtml : ''}

            <details class="rm-details" ${recState.searchResults.length ? 'open' : ''}>
              <summary>Spotify 곡 직접 검색해 추가하기 (최대 10곡)</summary>
              <div class="rm-details-body">
                <div class="rm-row">
                  <input id="rm-cr-sp-search-q" class="rm-input" style="flex:1;min-width:170px;" type="text" value="${escapeHtml(recState.searchQuery)}" placeholder="곡 제목, 아티스트, 또는 장르 키워드 (예: Joe Hisaishi piano)">
                  <button type="button" class="rm-btn primary" id="rm-cr-sp-search-btn">Spotify 검색</button>
                </div>
                ${spSearchHtml}
              </div>
            </details>
          </section>

          <section class="rm-card">
            <div class="rm-row-between">
              <h2>수록곡 목록 &amp; 편집 (${draft.tracks.length}곡)</h2>
              <div class="rm-row">
                <button type="button" class="rm-btn primary" id="rm-cr-open-tracks-modal">전체 수록곡 창에서 보기·편집 (${draft.tracks.length}곡)</button>
                ${draft.tracks.length ? '<button type="button" class="rm-btn danger" id="rm-cr-clear-tracks-main">전체 삭제</button>' : ''}
              </div>
            </div>
            <p class="rm-sub">곡을 추가·수정한 뒤 아래 <b>[봇 로어북에 바로 저장]</b>을 누르면 봇의 로어북 탭에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목으로 즉시 생성·갱신됩니다.</p>
            ${quotaHintHtml}
            ${compactTracksHtml}
            ${greetingAssignHtml}
          </section>

          <section class="rm-card">
            <h2>곡 직접 추가 &amp; AI 자동 태그 채우기</h2>
            <div class="rm-grid-2">
              <div class="rm-field">
                <label for="rm-cr-add-uri">Spotify 곡 공유 링크</label>
                <input id="rm-cr-add-uri" class="rm-input" type="text" placeholder="https://open.spotify.com/track/...">
              </div>
              <div class="rm-field">
                <label for="rm-cr-add-title">곡 제목</label>
                <input id="rm-cr-add-title" class="rm-input" type="text" placeholder="예: Crimson Waltz">
              </div>
            </div>
            <div class="rm-row">
              <input id="rm-cr-add-artist" class="rm-input" style="flex:1;min-width:160px;" type="text" placeholder="아티스트명 (선택)">
              <button type="button" class="rm-btn primary" id="rm-cr-add-btn">+ 곡 추가</button>
            </div>

            <div class="rm-field">
              <label for="rm-cr-bot-context">AI 태그 생성 참고 메모 (선택)</label>
              <textarea id="rm-cr-bot-context" class="rm-textarea" placeholder="예: 엘리나는 냉철한 여기사, 카이토는 유쾌한 길드 동료. 중세 판타지 분위기.">${escapeHtml(botContext)}</textarea>
            </div>
            <div class="rm-row">
              ${
                aiTaggingRunning
                  ? '<button type="button" class="rm-btn danger" id="rm-cr-ai-tag-stop">⏹ 태깅 중단</button>'
                  : `<button type="button" class="rm-btn primary" id="rm-cr-ai-tag">AI 자동 태그 초안 채우기 (${untaggedDraftCount > 0 ? `미분류 ${untaggedDraftCount}곡` : `전체 ${draft.tracks.length}곡 재태깅`})</button>`
              }
            </div>
            <div class="rm-hint" style="margin-top:6px;">외부 AI는 100곡 단위(maxTokens 16384), RisuAI 호스트 내장 모델은 50곡 단위로 자동 분할해 전체 연속 태깅합니다. (배치마다 즉시 반영 · 중단 가능)</div>
          </section>

          <section class="rm-card">
            <h2>봇 로어북 저장 &amp; 내보내기</h2>
            <p class="rm-sub"><b>[봇 로어북에 바로 저장]</b>은 현재 봇의 로어북에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목을 직접 만들고 저장합니다. 로어북을 건드리지 않고 내 기기에서만 시험하려면 <b>[이 기기에만 임시 적용]</b>을 사용하세요.</p>
            <div class="rm-row">
              <button type="button" class="rm-btn primary" id="rm-cr-save-lorebook">봇 로어북(${escapeHtml(LOREBOOK_META.ENTRY_NAME)})에 바로 저장</button>
              <button type="button" class="rm-btn" id="rm-cr-apply-bot">이 기기에만 임시 적용</button>
              <button type="button" class="rm-btn" id="rm-cr-copy-lore">로어북 내용 복사</button>
              <button type="button" class="rm-btn ghost" id="rm-cr-download-txt">파일로 저장 (.txt)</button>
            </div>
            <details class="rm-details">
              <summary>페르소나 전용 BGM 따로 저장 (별도 로어북 · 모든 봇 공용 페르소나 저장)</summary>
              <div class="rm-details-body">
                <p class="rm-sub">특정 페르소나에 맞는 BGM을 <b>별도 로어북(<code>${escapeHtml(LOREBOOK_META.PERSONA_ENTRY_NAME)}</code>)</b>으로 분리 저장하거나, <b>내 페르소나 전용 목록(모든 봇 공용)</b>으로 저장할 수 있습니다. 개별 곡 편집에서 <code>전용 페르소나</code>를 지정하면 기본 로어북 안에서도 자동 분기됩니다.</p>
                <div class="rm-field">
                  <label for="rm-cr-persona-target">대상 페르소나 이름</label>
                  <input id="rm-cr-persona-target" class="rm-input" type="text" value="${escapeHtml(selectedPersonaTarget)}" placeholder="예: 기사 레온">
                  ${personaQuickBtnsHtml}
                </div>
                <div class="rm-row">
                  <button type="button" class="rm-btn primary" id="rm-cr-save-persona-lorebook">별도 로어북(${escapeHtml(LOREBOOK_META.PERSONA_ENTRY_NAME)})에 저장</button>
                  <button type="button" class="rm-btn" id="rm-cr-save-persona-override">내 페르소나에 저장 (모든 봇 공용)</button>
                  <button type="button" class="rm-btn ghost" id="rm-cr-load-persona-override">페르소나 저장 목록 불러오기</button>
                </div>
              </div>
            </details>
            <details class="rm-details">
              <summary>생성된 로어북 내용 미리보기 — ${escapeHtml(LOREBOOK_META.ENTRY_NAME)} (${draft.tracks.length}곡)</summary>
              <div class="rm-details-body">
                <textarea id="rm-cr-lore-preview" class="rm-textarea" readonly>${escapeHtml(liveLorePreview)}</textarea>
              </div>
            </details>
            <details class="rm-details">
              <summary>로어북 목록 텍스트 붙여넣어 불러오기</summary>
              <div class="rm-details-body">
                <textarea id="rm-cr-import-text" class="rm-textarea" placeholder="[리스포티파이|...] 간편 로어북 목록을 붙여넣으세요"></textarea>
                <div class="rm-row">
                  <button type="button" class="rm-btn primary" id="rm-cr-import-apply">붙여넣은 목록 불러오기</button>
                </div>
              </div>
            </details>
          </section>
          ${tracksModalHtml}
          ${recModalHtml}
        `;
      }

      function flushInputsFromDom(doc) {
        const titleEl = doc.getElementById('rm-cr-bot-title');
        if (titleEl) draft.botTitle = String(titleEl.value || '').trim();
        const ctxEl = doc.getElementById('rm-cr-bot-context');
        if (ctxEl) botContext = String(ctxEl.value || '');
        const recDescEl = doc.getElementById('rm-cr-rec-desc');
        if (recDescEl) recState.botDescription = String(recDescEl.value || '');
        const loreSearchEl = doc.getElementById('rm-cr-lore-search');
        if (loreSearchEl) recState.loreSearch = String(loreSearchEl.value || '');
        const personaTargetEl = doc.getElementById('rm-cr-persona-target');
        if (personaTargetEl) selectedPersonaTarget = String(personaTargetEl.value || '').trim();
        const recGenresEl = doc.getElementById('rm-cr-rec-genres');
        if (recGenresEl) recState.genres = String(recGenresEl.value || '').trim();
        const recRefEl = doc.getElementById('rm-cr-rec-ref');
        if (recRefEl) recState.referenceWorks = String(recRefEl.value || '').trim();
        const spSearchEl = doc.getElementById('rm-cr-sp-search-q');
        if (spSearchEl) recState.searchQuery = String(spSearchEl.value || '').trim();
        const modalSearchEl = doc.getElementById('rm-cr-modal-search');
        if (modalSearchEl) modalSearchQuery = String(modalSearchEl.value || '');

        for (const el of doc.querySelectorAll('[data-rm-cr-field]')) {
          const idx = Number(el.getAttribute('data-rm-cr-row'));
          const field = el.getAttribute('data-rm-cr-field');
          if (!Number.isInteger(idx) || !draft.tracks[idx]) continue;
          const val = String(el.value || '');
          if (field === 'id') draft.tracks[idx].id = sanitizeTrackId(val, `track_${idx + 1}`);
          else if (field === 'title') draft.tracks[idx].title = val.trim() || draft.tracks[idx].title;
          else if (field === 'artist') draft.tracks[idx].artist = val.trim();
          else if (field === 'characters') draft.tracks[idx].characters = splitTags(val);
          else if (field === 'personas') draft.tracks[idx].personas = splitTags(val);
          else if (field === 'firstMessages') draft.tracks[idx].firstMessages = normalizeFirstMessages(val);
          else if (field === 'moods') draft.tracks[idx].moods = splitTags(val);
          else if (field === 'note') draft.tracks[idx].note = val.trim();
        }
      }

      function bindEvents(doc, { catalogInfo, setBanner, rerender, formatErr }) {
        const byId = (id) => doc.getElementById(id);

        async function handlePreviewTrack(tr) {
          if (!tr || !tr.uri) return;
          setBanner(doc, 'ok', `▶ 미리듣기 요청 중: ${tr.title || tr.uri}...`);
          try {
            await spotifyConnect.play(
              { uri: tr.uri, title: tr.title, artist: tr.artist },
              { repeat: true, autoRecoverDevice: true }
            );
            previewFallbackTrack = null;
            setBanner(doc, 'ok', `▶ 미리듣기 재생 중: ${tr.title}${tr.artist ? ` — ${tr.artist}` : ''}`);
          } catch (err) {
            if (err && err.code === 'NO_ACTIVE_DEVICE') {
              previewFallbackTrack = tr;
              await rerender({
                type: 'warn',
                message: `활성 Spotify 기기를 찾지 못했습니다. 모바일에서는 아래 [Spotify 앱에서 바로 듣기 ↗]를 눌러 주세요.`
              });
            } else {
              setBanner(doc, 'error', formatErr(err, '미리듣기 재생 실패'));
            }
          }
        }

        const openTracksModalBtn = byId('rm-cr-open-tracks-modal');
        if (openTracksModalBtn) {
          openTracksModalBtn.onclick = async () => {
            flushInputsFromDom(doc);
            modalView = 'tracks';
            editingTrackIdx = -1;
            await rerender();
          };
        }

        const openRecModalBtn = byId('rm-cr-open-rec-modal');
        if (openRecModalBtn) {
          openRecModalBtn.onclick = async () => {
            flushInputsFromDom(doc);
            modalView = 'recommend';
            await rerender();
          };
        }

        const closeModalBtn = byId('rm-cr-close-modal');
        if (closeModalBtn) {
          closeModalBtn.onclick = async () => {
            flushInputsFromDom(doc);
            modalView = '';
            editingTrackIdx = -1;
            await rerender();
          };
        }

        const modalSearchBtn = byId('rm-cr-modal-search-btn');
        if (modalSearchBtn) {
          modalSearchBtn.onclick = async () => {
            flushInputsFromDom(doc);
            modalPage = 1;
            await rerender();
          };
        }

        const compactMoreBtn = byId('rm-cr-compact-more');
        if (compactMoreBtn) {
          compactMoreBtn.onclick = async () => {
            flushInputsFromDom(doc);
            compactVisibleLimit += 50;
            await rerender();
          };
        }

        for (const prevBtn of doc.querySelectorAll('[data-rm-cr-modal-page="prev"]')) {
          prevBtn.onclick = async () => {
            flushInputsFromDom(doc);
            if (modalPage > 1) {
              modalPage -= 1;
              await rerender();
            }
          };
        }
        for (const nextBtn of doc.querySelectorAll('[data-rm-cr-modal-page="next"]')) {
          nextBtn.onclick = async () => {
            flushInputsFromDom(doc);
            modalPage += 1;
            await rerender();
          };
        }

        const clearTracksHandler = async () => {
          flushInputsFromDom(doc);
          draft.tracks = [];
          editingTrackIdx = -1;
          await rerender({
            type: 'warn',
            message: '편집 목록을 모두 비웠습니다. 현재 봇에도 삭제를 반영하려면 [현재 봇(Tier 3)에 바로 적용]을 눌러 주세요.'
          });
        };
        const clearTracksBtn = byId('rm-cr-clear-tracks');
        if (clearTracksBtn) clearTracksBtn.onclick = clearTracksHandler;
        const clearTracksMainBtn = byId('rm-cr-clear-tracks-main');
        if (clearTracksMainBtn) clearTracksMainBtn.onclick = clearTracksHandler;

        const previewOpenAppBtn = byId('rm-cr-preview-open-app');
        if (previewOpenAppBtn && previewFallbackTrack) {
          previewOpenAppBtn.onclick = async () => {
            const url = spotifyUriToWebUrl(previewFallbackTrack.uri);
            const res = await openExternalWithFallback(hostAdapter.getApi(), url, {
              docRef: doc,
              label: previewFallbackTrack.title || 'Spotify 트랙'
            });
            setBanner(doc, res.type, res.message);
          };
        }

        const previewCopyUrlBtn = byId('rm-cr-preview-copy-url');
        if (previewCopyUrlBtn && previewFallbackTrack) {
          previewCopyUrlBtn.onclick = async () => {
            const url = spotifyUriToWebUrl(previewFallbackTrack.uri);
            const ok = await copyTextReliable(url, null, doc);
            setBanner(doc, ok ? 'ok' : 'warn', ok ? `트랙 주소를 복사했습니다: ${url}` : '클립보드 복사 실패');
          };
        }

        const previewDismissBtn = byId('rm-cr-preview-dismiss');
        if (previewDismissBtn) {
          previewDismissBtn.onclick = async () => {
            previewFallbackTrack = null;
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-edit-open]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            editingTrackIdx = Number(btn.getAttribute('data-rm-cr-edit-open'));
            modalView = 'tracks';
            const q = modalSearchQuery.trim().toLowerCase();
            const filteredIds = draft.tracks
              .map((tr, i) => ({ tr, i }))
              .filter(({ tr }) => {
                if (!q) return true;
                return [tr.id, tr.title, tr.artist, (tr.characters || []).join(' '), (tr.moods || []).join(' '), tr.note]
                  .join(' ')
                  .toLowerCase()
                  .includes(q);
              });
            const pos = filteredIds.findIndex((item) => item.i === editingTrackIdx);
            if (pos >= 0) {
              modalPage = Math.floor(pos / MODAL_PAGE_SIZE) + 1;
            }
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-edit-close]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            editingTrackIdx = -1;
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-play]')) {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-rm-cr-play'));
            if (draft.tracks[idx]) await handlePreviewTrack(draft.tracks[idx]);
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-policy]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            draft.defaultPolicy.priorityMode = btn.getAttribute('data-rm-cr-policy') || 'balanced';
            await rerender();
          };
        }

        const loadCurBtn = byId('rm-cr-load-current');
        if (loadCurBtn) {
          loadCurBtn.onclick = async () => {
            await syncFromCurrentBot({ overwrite: true });
            await rerender({ type: 'ok', message: `현재 봇 카탈로그(${draft.tracks.length}곡)를 불러왔습니다.` });
          };
        }

        const loadSampleBtn = byId('rm-cr-load-sample');
        if (loadSampleBtn) {
          loadSampleBtn.onclick = async () => {
            draft = JSON.parse(JSON.stringify(SAMPLE_CATALOG));
            await rerender({ type: 'ok', message: '샘플 카탈로그(2곡)를 불러왔습니다.' });
          };
        }

        const dedupBtn = byId('rm-cr-dedup-uri');
        if (dedupBtn) {
          dedupBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const seen = new Set();
            const before = draft.tracks.length;
            draft.tracks = draft.tracks.filter((t) => {
              if (seen.has(t.uri)) return false;
              seen.add(t.uri);
              return true;
            });
            await rerender({ type: 'ok', message: `중복 URI ${before - draft.tracks.length}건을 정리했습니다.` });
          };
        }

        const loadPlBtn = byId('rm-cr-load-playlists');
        if (loadPlBtn) {
          loadPlBtn.onclick = async () => {
            flushInputsFromDom(doc);
            try {
              playlistsCache = await spotifyConnect.getMyPlaylists(50);
              await rerender({
                type: playlistsCache.length ? 'ok' : 'warn',
                message: playlistsCache.length
                  ? `내 플레이리스트 ${playlistsCache.length}개를 불러왔습니다. 가져올 목록을 눌러 주세요.`
                  : '가져올 본인 소유/협업 플레이리스트가 없습니다.'
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '플레이리스트 조회 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-import-pl]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            try {
              const plId = btn.getAttribute('data-rm-cr-import-pl') || '';
              const plName = btn.getAttribute('data-rm-cr-import-name') || plId;
              setBanner(doc, 'ok', `"${plName}" 곡 목록을 50곡씩 불러오는 중...`);
              const items =
                typeof spotifyConnect.getPlaylistItemsAll === 'function'
                  ? await spotifyConnect.getPlaylistItemsAll(plId, 500, {
                      delayMs: 200,
                      onProgress: (p) => {
                        setBanner(doc, 'ok', `"${plName}" 불러오는 중... (${p.loaded}곡 / 최대 ${p.maxItems}곡)`);
                      }
                    })
                  : await spotifyConnect.getPlaylistItems(plId, 50);
              const existingUris = new Set(draft.tracks.map((t) => t.uri));
              let added = 0;
              for (let i = 0; i < items.length; i += 1) {
                const it = items[i];
                if (existingUris.has(it.uri)) continue;
                existingUris.add(it.uri);
                draft.tracks.push({
                  id: sanitizeTrackId(it.title || `pl_${draft.tracks.length + 1}`, `pl_${draft.tracks.length + 1}`),
                  title: it.title || it.uri,
                  artist: it.artist || '',
                  provider: 'spotify',
                  uri: it.uri,
                  sources: { spotify: it.uri },
                  characters: [],
                  moods: [],
                  note: '',
                  priority: 1,
                  repeat: true
                });
                added += 1;
              }
              await rerender({ type: 'ok', message: `"${plName}"에서 새 곡 ${added}곡을 추가했습니다.` });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '플레이리스트 곡 가져오기 실패'));
            }
          };
        }

        // --- AI OST 추천 & Spotify 실시간 매칭 이벤트 ---
        const loadBotBtn = byId('rm-cr-rec-load-bot');
        if (loadBotBtn) {
          loadBotBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const profile = await extractBotProfileFromHost(hostAdapter);
            if (profile.botTitle && !draft.botTitle) draft.botTitle = profile.botTitle;
            recState.botDescription = profile.description || '';
            recState.loreEntries = Array.isArray(profile.loreEntries) ? profile.loreEntries : [];
            recState.selectedLoreUids = new Set();
            botGreetings = Array.isArray(profile.greetings) ? profile.greetings : [];
            await rerender({
              type: recState.botDescription || recState.loreEntries.length ? 'ok' : 'warn',
              message:
                recState.botDescription || recState.loreEntries.length
                  ? `현재 봇("${profile.botTitle || draft.botTitle || '이름 없음'}")의 디스크립션 · 로어북 ${recState.loreEntries.length}개 · 첫 메시지 ${botGreetings.length}개를 불러왔습니다.`
                  : '현재 봇에서 읽어올 디스크립션이나 로어북이 비어 있습니다. 아래 칸에 직접 입력해 주세요.'
            });
          };
        }

        const loreSearchInput = byId('rm-cr-lore-search');
        if (loreSearchInput) {
          loreSearchInput.oninput = async () => {
            recState.loreSearch = String(loreSearchInput.value || '');
            await rerender();
            const nextInp = doc.getElementById('rm-cr-lore-search');
            if (nextInp) {
              nextInp.focus();
              nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
            }
          };
        }

        const loreAllBtn = byId('rm-cr-lore-all');
        if (loreAllBtn) {
          loreAllBtn.onclick = async () => {
            flushInputsFromDom(doc);
            recState.selectedLoreUids = new Set(recState.loreEntries.map((e) => e.uid));
            await rerender();
          };
        }

        const loreActiveBtn = byId('rm-cr-lore-active');
        if (loreActiveBtn) {
          loreActiveBtn.onclick = async () => {
            flushInputsFromDom(doc);
            recState.selectedLoreUids = new Set(
              recState.loreEntries.filter((e) => e.alwaysActive).map((e) => e.uid)
            );
            await rerender();
          };
        }

        const loreNoneBtn = byId('rm-cr-lore-none');
        if (loreNoneBtn) {
          loreNoneBtn.onclick = async () => {
            flushInputsFromDom(doc);
            recState.selectedLoreUids = new Set();
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-lore-toggle]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const uid = btn.getAttribute('data-rm-cr-lore-toggle') || '';
            if (!uid) return;
            if (recState.selectedLoreUids.has(uid)) {
              recState.selectedLoreUids.delete(uid);
            } else {
              recState.selectedLoreUids.add(uid);
            }
            await rerender();
          };
        }

        for (const sel of doc.querySelectorAll('[data-rm-cr-greeting-assign]')) {
          sel.onchange = async () => {
            flushInputsFromDom(doc);
            const gNum = Number(sel.getAttribute('data-rm-cr-greeting-assign'));
            const targetTrackId = String(sel.value || '').trim();
            if (!Number.isInteger(gNum) || gNum < 1) return;
            for (const tr of draft.tracks) {
              const prev = normalizeFirstMessages(tr.firstMessages);
              const filtered = prev.filter((n) => n !== gNum);
              if (targetTrackId && tr.id === targetTrackId) {
                filtered.push(gNum);
              }
              tr.firstMessages = normalizeFirstMessages(filtered);
            }
            await rerender({
              type: 'ok',
              message: targetTrackId
                ? `첫 메시지 #${gNum}의 고정 BGM을 지정했습니다. 로어북에 저장하면 첫 채팅 전송 시 즉시 재생됩니다.`
                : `첫 메시지 #${gNum}의 고정 BGM 지정을 해제했습니다.`
            });
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-fill-persona]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-fill-persona'));
            if (!draft.tracks[idx] || !activePersona || !activePersona.name) return;
            const next = Array.from(new Set([...(draft.tracks[idx].personas || []), activePersona.name]));
            draft.tracks[idx].personas = next;
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-pick-persona]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            selectedPersonaTarget = btn.getAttribute('data-rm-cr-pick-persona') || '';
            await rerender();
          };
        }

        const savePersonaLoreBtn = byId('rm-cr-save-persona-lorebook');
        if (savePersonaLoreBtn) {
          savePersonaLoreBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const pName = selectedPersonaTarget.trim();
            if (!pName) {
              setBanner(doc, 'error', '먼저 대상 페르소나 이름을 입력하거나 선택해 주세요.');
              return;
            }
            const matchedTracks = draft.tracks.filter(
              (t) => Array.isArray(t.personas) && t.personas.some((p) => p.toLowerCase() === pName.toLowerCase())
            );
            const targetTracks = matchedTracks.length > 0 ? matchedTracks : draft.tracks;
            if (targetTracks.length === 0) {
              setBanner(doc, 'error', '저장할 곡이 목록에 없습니다.');
              return;
            }
            if (catalogResolver && typeof catalogResolver.saveToPersonaLorebook === 'function') {
              const res = await catalogResolver.saveToPersonaLorebook({
                personaName: pName,
                botTitle: draft.botTitle,
                defaultPolicy: draft.defaultPolicy,
                tracks: targetTracks
              });
              if (res && res.ok) {
                if (typeof onCatalogApplied === 'function') await onCatalogApplied();
                await rerender({
                  type: 'ok',
                  message: `별도 페르소나 로어북("${LOREBOOK_META.PERSONA_ENTRY_NAME}")에 "${pName}" 전용 ${targetTracks.length}곡을 저장했습니다!`
                });
                return;
              }
              const block = serializeCatalogBlock(
                { ...draft, tracks: targetTracks, personaTarget: pName },
                { personaTarget: pName }
              );
              await copyTextReliable(block, null, doc);
              setBanner(
                doc,
                'warn',
                `${(res && res.message) || '로어북 직접 저장 불가'} 대신 페르소나용 간편 목록을 클립보드에 복사했습니다.`
              );
            }
          };
        }

        const savePersonaOverrideBtn = byId('rm-cr-save-persona-override');
        if (savePersonaOverrideBtn) {
          savePersonaOverrideBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const pName = selectedPersonaTarget.trim();
            if (!pName) {
              setBanner(doc, 'error', '먼저 대상 페르소나 이름을 입력하거나 선택해 주세요.');
              return;
            }
            const matchedPersona = personaList.find((p) => p.name === pName) || { name: pName };
            const matchedTracks = draft.tracks.filter(
              (t) => Array.isArray(t.personas) && t.personas.some((p) => p.toLowerCase() === pName.toLowerCase())
            );
            const targetTracks = matchedTracks.length > 0 ? matchedTracks : draft.tracks;
            if (catalogResolver && typeof catalogResolver.savePersonaCatalogOverride === 'function') {
              const res = await catalogResolver.savePersonaCatalogOverride({
                persona: matchedPersona,
                tracks: targetTracks
              });
              if (typeof onCatalogApplied === 'function') await onCatalogApplied();
              await rerender({
                type: 'ok',
                message:
                  res.count > 0
                    ? `"${res.personaName}" 페르소나에 ${res.count}곡을 저장했습니다! 이제 어떤 봇에서든 이 페르소나를 쓰면 자동 적용됩니다.`
                    : `"${res.personaName}" 페르소나의 전용 BGM 목록을 비웠습니다.`
              });
            }
          };
        }

        const loadPersonaOverrideBtn = byId('rm-cr-load-persona-override');
        if (loadPersonaOverrideBtn) {
          loadPersonaOverrideBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const pName = selectedPersonaTarget.trim();
            if (!pName) {
              setBanner(doc, 'error', '먼저 불러올 페르소나 이름을 입력하거나 선택해 주세요.');
              return;
            }
            const matchedPersona = personaList.find((p) => p.name === pName) || { name: pName };
            if (catalogResolver && typeof catalogResolver.getPersonaCatalogOverride === 'function') {
              const res = await catalogResolver.getPersonaCatalogOverride(matchedPersona);
              if (res.tracks.length === 0) {
                setBanner(doc, 'warn', `"${pName}" 페르소나에 저장된 전용 BGM이 아직 없습니다.`);
                return;
              }
              draft.tracks = res.tracks.map((t) => ({ ...t }));
              await rerender({
                type: 'ok',
                message: `"${pName}" 페르소나에 저장된 ${res.tracks.length}곡을 편집 목록으로 불러왔습니다.`
              });
            }
          };
        }

        const copyRecPromptBtn = byId('rm-cr-rec-copy-prompt');
        if (copyRecPromptBtn) {
          copyRecPromptBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const excludeTracks = [
              ...(Array.isArray(draft.tracks) ? draft.tracks : []),
              ...(Array.isArray(recState.items) ? recState.items.map((it) => it && it.suggestion).filter(Boolean) : [])
            ];
            const selectedLoreEntries = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid));
            const promptText = buildCopyableRecommendationPrompt({
              botTitle: draft.botTitle,
              botDescription: recState.botDescription,
              selectedLoreEntries,
              genres: recState.genres,
              referenceWorks: recState.referenceWorks,
              vocalPref: recState.vocalPref,
              count: recState.count,
              excludeTracks
            });
            const ok = await copyTextReliable(promptText, null, doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? `AI OST 추천용 프롬프트를 복사했습니다${selectedLoreEntries.length > 0 ? ` (선택 로어북 ${selectedLoreEntries.length}개 포함)` : ''}${excludeTracks.length > 0 ? ` (기존 ${excludeTracks.length}곡 블랙리스트 포함)` : ''}.`
                : '클립보드 자동 복사가 제한된 환경입니다.'
            );
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-vocal]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            recState.vocalPref = btn.getAttribute('data-rm-cr-rec-vocal') || 'any';
            await rerender();
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-count]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            recState.count = Number(btn.getAttribute('data-rm-cr-rec-count')) || 6;
            await rerender();
          };
        }

        const runRecBtn = byId('rm-cr-rec-run');
        if (runRecBtn) {
          runRecBtn.onclick = async () => {
            flushInputsFromDom(doc);
            try {
              const excludeTracks = [
                ...(Array.isArray(draft.tracks) ? draft.tracks : []),
                ...(Array.isArray(recState.items) ? recState.items.map((it) => it && it.suggestion).filter(Boolean) : [])
              ];
              const selectedLoreEntries = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid));
              setBanner(
                doc,
                'ok',
                `1/2단계: 보조 AI가 봇에 어울리는 OST 후보를 추천 중입니다${selectedLoreEntries.length > 0 ? ` (선택 로어북 ${selectedLoreEntries.length}개 반영)` : ''}...`
              );
              const { suggestions } = await generateOstRecommendations({
                hostAdapter,
                storage,
                botTitle: draft.botTitle,
                botDescription: recState.botDescription,
                selectedLoreEntries,
                genres: recState.genres,
                referenceWorks: recState.referenceWorks,
                vocalPref: recState.vocalPref,
                count: recState.count,
                excludeTracks,
                diagnostics
              });

              setBanner(doc, 'ok', `2/2단계: 추천된 ${suggestions.length}곡을 Spotify 검색 API로 실시간 매칭 중입니다...`);
              const matched = await matchRecommendationsWithSpotify({
                spotifyConnect,
                suggestions,
                maxCandidates: 5,
                delayMs: 120,
                diagnostics
              });
              recState.items = matched.items;
              modalView = matched.items.length > 0 ? 'recommend' : '';

              const msg = matched.rateLimited
                ? `일부 매칭 완료(${matched.matchedCount}곡 성공, Spotify 요청 한도 429로 ${matched.retryAfterSec}초 대기 필요). 아래에서 미리듣기 후 추가하세요.`
                : `AI 추천 ${suggestions.length}곡 중 ${matched.matchedCount}곡을 Spotify에서 매칭했습니다! 미리듣기 후 원하는 곡을 카탈로그에 추가하세요.`;
              await rerender({ type: matched.matchedCount > 0 ? 'ok' : 'warn', message: msg });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, 'AI OST 추천·매칭 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-toggle]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-rec-toggle'));
            if (recState.items[idx]) {
              recState.items[idx].checked = !recState.items[idx].checked;
              await rerender();
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-cycle]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-rec-cycle'));
            const item = recState.items[idx];
            if (item && item.candidates.length > 1) {
              item.selectedIndex = (item.selectedIndex + 1) % item.candidates.length;
              await rerender();
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-preview]')) {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-rm-cr-rec-preview'));
            const item = recState.items[idx];
            const cur = item && item.candidates[item.selectedIndex];
            if (cur) await handlePreviewTrack(cur);
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-rec-retry]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-rec-retry'));
            const item = recState.items[idx];
            if (!item) return;
            let query = item.suggestion.searchQuery;
            for (const inp of doc.querySelectorAll('[data-rm-cr-rec-requery]')) {
              if (Number(inp.getAttribute('data-rm-cr-rec-requery')) === idx) {
                query = String(inp.value || '').trim();
              }
            }
            if (!query) return;
            try {
              const hits = await spotifyConnect.searchTracks(query, 5);
              item.suggestion.searchQuery = query;
              item.candidates = hits;
              item.selectedIndex = 0;
              item.matched = hits.length > 0;
              item.checked = hits.length > 0;
              item.statusNote = hits.length ? '' : '검색 결과 없음';
              await rerender({
                type: hits.length ? 'ok' : 'warn',
                message: hits.length ? `"${query}" 재검색으로 ${hits.length}개 후보를 찾았습니다.` : `"${query}" 검색 결과가 없습니다.`
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '재검색 실패'));
            }
          };
        }

        const applyRecBtn = byId('rm-cr-rec-apply-selected');
        if (applyRecBtn) {
          applyRecBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const existingUris = new Set(draft.tracks.map((t) => t.uri));
            let added = 0;
            let skippedDup = 0;
            for (const item of recState.items) {
              if (!item.checked || !item.matched) continue;
              const cur = item.candidates[item.selectedIndex];
              if (!cur || !cur.uri) continue;
              if (existingUris.has(cur.uri)) {
                skippedDup += 1;
                continue;
              }
              existingUris.add(cur.uri);
              const sug = item.suggestion;
              draft.tracks.push({
                id: ensureUniqueTrackId(cur.title || sug.title),
                title: cur.title || sug.title,
                artist: cur.artist || sug.artist || '',
                provider: 'spotify',
                uri: cur.uri,
                sources: { spotify: cur.uri },
                characters: Array.isArray(sug.characters) ? sug.characters.slice() : [],
                moods: Array.isArray(sug.moods) ? sug.moods.slice() : [],
                note: sug.note || '',
                priority: sug.priority || 1,
                repeat: true
              });
              added += 1;
            }
            modalView = '';
            await rerender({
              type: added > 0 ? 'ok' : 'warn',
              message:
                added > 0
                  ? `추천 곡 ${added}곡을 카탈로그에 추가했습니다!${skippedDup ? ` (이미 있는 곡 ${skippedDup}곡 제외)` : ''} [현재 봇에 바로 적용] 또는 [로어북 블록 복사]로 반영하세요.`
                  : '새로 추가할 선택 곡이 없습니다.'
            });
          };
        }

        const spSearchBtn = byId('rm-cr-sp-search-btn');
        if (spSearchBtn) {
          spSearchBtn.onclick = async () => {
            flushInputsFromDom(doc);
            if (!recState.searchQuery) {
              setBanner(doc, 'warn', '검색할 곡 제목, 아티스트 또는 장르 키워드를 입력해 주세요.');
              return;
            }
            try {
              recState.searchResults = await spotifyConnect.searchTracks(recState.searchQuery, 10);
              await rerender({
                type: recState.searchResults.length ? 'ok' : 'warn',
                message: recState.searchResults.length
                  ? `"${recState.searchQuery}" 검색 결과 ${recState.searchResults.length}곡을 불러왔습니다.`
                  : `"${recState.searchQuery}"에 해당하는 Spotify 곡이 없습니다.`
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, 'Spotify 곡 검색 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-sp-preview]')) {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-rm-cr-sp-preview'));
            const tr = recState.searchResults[idx];
            if (tr) await handlePreviewTrack(tr);
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-sp-add]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-sp-add'));
            const tr = recState.searchResults[idx];
            if (!tr) return;
            if (draft.tracks.some((t) => t.uri === tr.uri)) {
              setBanner(doc, 'warn', `"${tr.title}" 곡은 이미 카탈로그에 포함되어 있습니다.`);
              return;
            }
            draft.tracks.push({
              id: ensureUniqueTrackId(tr.title),
              title: tr.title,
              artist: tr.artist || '',
              provider: 'spotify',
              uri: tr.uri,
              sources: { spotify: tr.uri },
              characters: [],
              moods: [],
              note: '',
              priority: 1,
              repeat: true
            });
            await rerender({ type: 'ok', message: `"${tr.title}" 곡을 카탈로그에 추가했습니다.` });
          };
        }

        const addBtn = byId('rm-cr-add-btn');
        if (addBtn) {
          addBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const rawUri = byId('rm-cr-add-uri')?.value || '';
            const uri = extractSpotifyTrackUri(rawUri);
            if (!uri) {
              setBanner(doc, 'error', '유효한 Spotify 트랙 공유 링크 또는 URI를 입력해 주세요.');
              return;
            }
            const title = (byId('rm-cr-add-title')?.value || '').trim() || `트랙 ${draft.tracks.length + 1}`;
            const artist = (byId('rm-cr-add-artist')?.value || '').trim();
            draft.tracks.push({
              id: sanitizeTrackId(title, `track_${draft.tracks.length + 1}`),
              title,
              artist,
              provider: 'spotify',
              uri,
              sources: { spotify: uri },
              characters: [],
              moods: [],
              note: '',
              priority: 1,
              repeat: true
            });
            await rerender({ type: 'ok', message: `"${title}" 곡을 카탈로그에 추가했습니다.` });
          };
        }

        const aiTagStopBtn = byId('rm-cr-ai-tag-stop');
        if (aiTagStopBtn) {
          aiTagStopBtn.onclick = () => {
            aiTagAbortRequested = true;
            setBanner(doc, 'warn', '현재 배치 반영 후 자동 태깅을 중단합니다...');
          };
        }

        const aiTagBtn = byId('rm-cr-ai-tag');
        if (aiTagBtn) {
          aiTagBtn.onclick = async () => {
            if (aiTaggingRunning) return;
            flushInputsFromDom(doc);
            const untaggedNow = draft.tracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0).length;
            const forceAll = untaggedNow === 0;
            aiTaggingRunning = true;
            aiTagAbortRequested = false;
            try {
              await rerender({
                type: 'ok',
                message: '보조 AI로 등장인물·분위기·설명 초안을 연속 생성 중입니다...'
              });
              const res = await generateAiTagsForTracks({
                hostAdapter,
                storage,
                tracks: draft.tracks,
                botTitle: draft.botTitle,
                botContext,
                forceAll,
                diagnostics,
                shouldAbort: () => aiTagAbortRequested,
                onBatchMerged: async (updatedTracks) => {
                  draft.tracks = updatedTracks;
                },
                onProgress: (p) => {
                  setBanner(
                    doc,
                    'ok',
                    `[${p.batchIndex}/${p.totalBatches}배치 · ${p.batchSize}곡 단위] ${p.providerLabel} 자동 태깅 중... (${p.processedTargets}/${p.totalTargets}곡 처리 · 누적 ${p.taggedNow}곡 반영)`
                  );
                }
              });
              draft.tracks = res.tracks;
              aiTaggingRunning = false;
              aiTagAbortRequested = false;
              await rerender({
                type: res.aborted ? 'warn' : 'ok',
                message: res.aborted
                  ? `자동 태깅을 중단했습니다. 지금까지 ${res.updatedCount}곡의 초안을 반영했습니다. (남은 미분류 ${res.remainingUntagged}곡은 다시 눌러 이어서 진행 가능)`
                  : `${res.providerLabel} 자동 태깅 초안을 ${res.updatedCount}곡에 반영했습니다! (${res.batchSize}곡/배치) 내용을 검토한 뒤 로어북에 저장하세요.`
              });
            } catch (err) {
              aiTaggingRunning = false;
              aiTagAbortRequested = false;
              await rerender({
                type: 'error',
                message: formatErr(err, 'AI 자동 태깅 실패')
              });
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-cr-up]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-up'));
            if (idx > 0 && draft.tracks[idx]) {
              const tmp = draft.tracks[idx - 1];
              draft.tracks[idx - 1] = draft.tracks[idx];
              draft.tracks[idx] = tmp;
              await rerender();
            }
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-cr-down]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-down'));
            if (idx >= 0 && idx + 1 < draft.tracks.length) {
              const tmp = draft.tracks[idx + 1];
              draft.tracks[idx + 1] = draft.tracks[idx];
              draft.tracks[idx] = tmp;
              await rerender();
            }
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-cr-del]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-del'));
            if (idx >= 0 && idx < draft.tracks.length) {
              draft.tracks.splice(idx, 1);
              await rerender();
            }
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-cr-prio]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-row'));
            const prio = Number(btn.getAttribute('data-rm-cr-prio'));
            if (draft.tracks[idx]) {
              draft.tracks[idx].priority = prio;
              await rerender();
            }
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-cr-repeat]')) {
          btn.onclick = async () => {
            flushInputsFromDom(doc);
            const idx = Number(btn.getAttribute('data-rm-cr-repeat'));
            if (draft.tracks[idx]) {
              draft.tracks[idx].repeat = !draft.tracks[idx].repeat;
              await rerender();
            }
          };
        }

        const copyLoreBtn = byId('rm-cr-copy-lore');
        if (copyLoreBtn) {
          copyLoreBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const block = serializeCatalogBlock(draft);
            const ok = await copyTextReliable(block, null, doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? `로어북(${LOREBOOK_META.ENTRY_NAME})용 간편 목록을 복사했습니다! 봇 로어북에 붙여넣어 배포하세요.`
                : '클립보드 자동 복사가 제한된 환경입니다.'
            );
          };
        }

        const dlBtn = byId('rm-cr-download-txt');
        if (dlBtn) {
          dlBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const block = serializeCatalogBlock(draft);
            const safeName = (draft.botTitle || 'risupotify_catalog').replace(/[\\/:*?"<>|\s]+/g, '_');
            const ok = triggerTextDownload(doc, `${safeName}_risupotify.txt`, block);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok ? `${safeName}_risupotify.txt 다운로드를 시작했습니다.` : '파일 다운로드가 차단된 환경입니다. [로어북 내용 복사]를 사용해 주세요.'
            );
          };
        }

        const saveLorebookBtn = byId('rm-cr-save-lorebook');
        if (saveLorebookBtn) {
          saveLorebookBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const val = validateCatalogDraft(draft);
            if (!val.ok) {
              setBanner(doc, 'error', `저장 불가: ${val.errors[0]}`);
              return;
            }
            const key = (catalogInfo && catalogInfo.botKey) || 'global';
            if (catalogResolver && typeof catalogResolver.saveToBotLorebook === 'function') {
              const res = await catalogResolver.saveToBotLorebook({
                botKey: key,
                botTitle: draft.botTitle,
                defaultPolicy: draft.defaultPolicy,
                tracks: draft.tracks
              });
              if (res && res.ok) {
                if (typeof onCatalogApplied === 'function') await onCatalogApplied();
                await rerender({
                  type: 'ok',
                  message: res.removed
                    ? `봇 로어북에서 "${LOREBOOK_META.ENTRY_NAME}" 항목을 삭제했습니다.`
                    : `봇 로어북에 "${LOREBOOK_META.ENTRY_NAME}" (${draft.tracks.length}곡)을 직접 저장했습니다! 이제 봇 로어북 탭에서 바로 확인할 수 있습니다.`
                });
                return;
              }
              // 직접 저장 불가 환경: 로어북 내용을 자동 복사해 안내
              const block = serializeCatalogBlock(draft);
              await copyTextReliable(block, null, doc);
              setBanner(
                doc,
                'warn',
                `${(res && res.message) || '로어북 직접 저장이 지원되지 않는 환경입니다.'} 대신 로어북 내용을 클립보드에 자동 복사했으니, 봇 로어북에 "${LOREBOOK_META.ENTRY_NAME}" 항목으로 붙여넣어 주세요.`
              );
              return;
            }
            setBanner(doc, 'warn', '로어북 직접 저장 기능을 사용할 수 없습니다.');
          };
        }

        const applyBotBtn = byId('rm-cr-apply-bot');
        if (applyBotBtn) {
          applyBotBtn.onclick = async () => {
            flushInputsFromDom(doc);
            const val = validateCatalogDraft(draft);
            if (!val.ok) {
              setBanner(doc, 'error', `적용 불가: ${val.errors[0]}`);
              return;
            }
            const key = (catalogInfo && catalogInfo.botKey) || 'global';
            if (catalogResolver && typeof catalogResolver.saveBotCatalogOverride === 'function') {
              await catalogResolver.saveBotCatalogOverride({
                botKey: key,
                tracks: draft.tracks,
                baseTracks: catalogInfo && catalogInfo.baseTracks
              });
            } else {
              const overrides = await storage.getOverrides();
              await storage.setOverrides({
                ...overrides,
                bots: {
                  ...(overrides.bots || {}),
                  [key]: {
                    ...((overrides.bots && overrides.bots[key]) || {}),
                    tracks: draft.tracks.map((t) => ({ ...t }))
                  }
                }
              });
            }
            if (typeof onCatalogApplied === 'function') await onCatalogApplied();
            await rerender({
              type: 'ok',
              message: `이 기기에서만 ${draft.tracks.length}곡을 임시 적용했습니다! (봇 로어북 파일 자체에 넣으려면 [봇 로어북에 바로 저장]을 누르세요)`
            });
          };
        }

        const importBtn = byId('rm-cr-import-apply');
        if (importBtn) {
          importBtn.onclick = async () => {
            const raw = byId('rm-cr-import-text')?.value || '';
            const parsed = parseImportedCatalogText(raw);
            if (!parsed.ok) {
              setBanner(doc, 'error', parsed.error);
              return;
            }
            draft = parsed.catalog;
            await rerender({
              type: 'ok',
              message: `카탈로그(${draft.tracks.length}곡)를 성공적으로 불러왔습니다!`
            });
          };
        }
      }

      return {
        syncFromCurrentBot,
        renderHtml,
        bindEvents,
        getDraft() {
          return draft;
        },
        setDraft(next) {
          draft = next;
          initialized = true;
        }
      };
    }

    module.exports = {
      parseImportedCatalogText,
      validateCatalogDraft,
      parseAiTaggingResponse,
      mergeAiTagDrafts,
      generateAiTagsForTracks,
      createCreatorTab
    };

  };
  __modules["ui/dom-helpers.js"] = function (require, module, exports) {
    'use strict';

    const { CSS_MARKERS } = require('../meta.js');
    const { THEME_PALETTES } = require('../core/theme-sync.js');

    function escapeHtml(text) {
      return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    /**
     * 호스트 문서(getRootDocument) 오버레이용 SafeElement 가드 (Phase 2 미니 플레이어용 유지)
     * SafeElement.setAttribute()는 반드시 'x-' 접두사만 허용합니다.
     */
    async function setSafeAttr(el, name, value) {
      if (!name || typeof name !== 'string' || !name.startsWith('x-')) {
        throw new Error(`SafeElement 위반: x- 접두사가 없는 속성(${name})은 허용되지 않습니다.`);
      }
      if (el && typeof el.setAttribute === 'function') {
        await el.setAttribute(name, String(value));
      }
    }

    async function setSafeStyle(el, styleText) {
      if (!el) return;
      if (typeof el.setStyleAttribute === 'function') {
        await el.setStyleAttribute(styleText);
        return;
      }
      if (typeof el.setStyle === 'function') {
        const rules = String(styleText).split(';');
        for (const rule of rules) {
          const idx = rule.indexOf(':');
          if (idx === -1) continue;
          const prop = rule.slice(0, idx).trim();
          const val = rule.slice(idx + 1).trim();
          if (prop && val) {
            await el.setStyle(prop, val);
          }
        }
      }
    }

    async function setSafeText(el, text) {
      if (!el) return;
      const str = String(text ?? '');
      if (typeof el.setTextContent === 'function') {
        await el.setTextContent(str);
      } else if (typeof el.setInnerText === 'function') {
        await el.setInnerText(str);
      } else if (typeof el.setInnerHTML === 'function') {
        await el.setInnerHTML(escapeHtml(str));
      }
    }

    async function removeExistingByRootAttr(rootDoc, rootValue) {
      if (!rootDoc || typeof rootDoc.querySelector !== 'function') return;
      try {
        const existing = await rootDoc.querySelector(`[x-risumusic-root="${rootValue}"]`);
        if (existing && typeof existing.remove === 'function') {
          await existing.remove();
        }
      } catch (_err) {
        // ignore
      }
    }

    /**
     * ARCHEIA 검증 패턴: 샌드박스 iframe 및 비-HTTPS LAN HTTP(PocketRisu)에서도 동작하는 2중 클립보드 복사
     * 1순위: document.execCommand('copy') 동기 시도
     * 2순위: navigator.clipboard.writeText() 폴백
     */
    function copyTextSync(text, existingEl, docRef) {
      const doc = docRef || (typeof document !== 'undefined' ? document : null);
      if (!doc || typeof doc.execCommand !== 'function') return false;
      try {
        if (existingEl && typeof existingEl.select === 'function') {
          existingEl.focus && existingEl.focus();
          existingEl.select();
          if (typeof existingEl.setSelectionRange === 'function') {
            existingEl.setSelectionRange(0, String(existingEl.value || '').length);
          }
          if (doc.execCommand('copy')) return true;
        }
        if (doc.body && typeof doc.createElement === 'function') {
          const ta = doc.createElement('textarea');
          ta.value = String(text);
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-9999px';
          ta.style.left = '-9999px';
          doc.body.appendChild(ta);
          ta.focus && ta.focus();
          ta.select && ta.select();
          const ok = Boolean(doc.execCommand('copy'));
          if (ta.parentNode) ta.parentNode.removeChild(ta);
          return ok;
        }
      } catch (_err) {
        return false;
      }
      return false;
    }

    async function copyTextReliable(text, existingEl = null, docRef = null) {
      const str = String(text ?? '');
      if (copyTextSync(str, existingEl, docRef)) {
        return true;
      }
      try {
        if (
          typeof globalThis !== 'undefined' &&
          globalThis.navigator &&
          globalThis.navigator.clipboard &&
          typeof globalThis.navigator.clipboard.writeText === 'function'
        ) {
          await globalThis.navigator.clipboard.writeText(str);
          return true;
        }
      } catch (_err) {
        // ignore
      }
      return false;
    }

    /**
     * RisuAI / PocketRisu 샌드박스 iframe 외부 페이지 열기 + 즉시 클립보드 복사 백업
     * iframe에 allow-popups가 없으면 새 창 열기가 무반응 차단되므로,
     * 열기 실패 시 즉시 주소를 복사하고 브라우저 새 탭 붙여넣기 안내를 반환합니다.
     */
    async function openExternalWithFallback(api, url, { selectEl = null, docRef = null, label = '페이지' } = {}) {
      const targetUrl = String(url || '').trim();
      if (!targetUrl) {
        return { opened: false, copied: false, type: 'warn', message: '열 수 있는 주소가 아직 준비되지 않았습니다.' };
      }

      let opened = false;
      if (api && typeof api.openURL === 'function') {
        try {
          const res = await api.openURL(targetUrl);
          if (res !== false) opened = true;
        } catch (_err) {
          opened = false;
        }
      }

      if (!opened && typeof globalThis !== 'undefined' && typeof globalThis.open === 'function') {
        try {
          const win = globalThis.open(targetUrl, '_blank', 'noopener,noreferrer');
          if (win && !win.closed) {
            opened = true;
          }
        } catch (_err) {
          opened = false;
        }
      }

      if (opened) {
        return {
          opened: true,
          copied: false,
          type: 'ok',
          message: `${label}을(를) 새 창에서 열었습니다. 창이 보이지 않으면 아래 [주소 복사] 버튼으로 주소를 복사해 브라우저에서 열어 주세요.`
        };
      }

      const copied = await copyTextReliable(targetUrl, selectEl, docRef);
      if (copied) {
        return {
          opened: false,
          copied: true,
          type: 'warn',
          message: `RisuAI 보안 정책상 플러그인 안에서 새 창을 직접 열 수 없어, ${label} 주소를 클립보드에 자동 복사했습니다! 브라우저 새 탭 주소창에 붙여넣어(Ctrl+V) 열어 주세요.`
        };
      }

      return {
        opened: false,
        copied: false,
        type: 'warn',
        message: `RisuAI 보안 정책상 새 창 열기와 자동 복사가 제한된 환경입니다. 아래 주소 칸을 길게 눌러 직접 복사한 뒤 브라우저에서 열어 주세요.`
      };
    }

    function getThemeVarsCss(themeArg = null) {
      const T =
        themeArg && typeof themeArg === 'object'
          ? { ...THEME_PALETTES.spotify, ...themeArg }
          : THEME_PALETTES.spotify;
      return `:root{color-scheme:dark;--rm-bg:${T.bg};--rm-overlay:${T.overlayBg};--rm-surface:${T.surface};--rm-surface-alt:${T.surfaceAlt};--rm-surface-elev:${T.surfaceElevated};--rm-surface-hover:${T.surfaceHover};--rm-inset:${T.insetBg};--rm-select:${T.selectBg};--rm-select-hover:${T.selectHover};--rm-border:${T.border};--rm-outline:${T.outlineBorder};--rm-accent:${T.accent};--rm-accent-hover:${T.accentHover};--rm-accent-text:${T.accentText};--rm-accent-bright:${T.accentBright};--rm-white-bg:${T.whiteBtnBg};--rm-white-text:${T.whiteBtnText};--rm-text:${T.textPrimary};--rm-text-sub:${T.textSecondary};--rm-text-muted:${T.textMuted};--rm-sw-off:${T.switchTrackOff};--rm-sw-knob:${T.switchKnob};--rm-sw-knob-on:${T.switchKnobOn || T.switchKnob};--rm-danger:${T.danger};--rm-danger-bg:${T.dangerBg};--rm-danger-border:${T.dangerBorder};--rm-danger-text:${T.dangerText};--rm-warn:${T.warn};--rm-warn-bg:${T.warnBg};--rm-warn-border:${T.warnBorder};--rm-warn-text:${T.warnText};--rm-ok-bg:${T.okBg};--rm-ok-border:${T.okBorder};--rm-ok-text:${T.okText};--rm-pos-bg:${T.posCardBg};--rm-pos-hover:${T.posCardHover};--rm-pos-active:${T.posCardActive};--rm-thumb-bg:${T.posThumbBg};--rm-thumb-active:${T.posThumbActiveBg};--rm-font:${T.fontFamily};}`;
    }

    /**
     * 플러그인 자체 iframe(showContainer('fullscreen')) 전용 Zero-Lag 단일 골격 CSS (1줄 압축)
     * - 테마 전환 시 :root 변수 블록만 교체(0.1ms), 전체 CSS 재파싱 0회
     * - GPU 과부하 효과 및 외부 CDN 의존 0건
     * - 모바일 360~430px 44px 이상 터치 타깃 & 가로 넘침 방지
     */
    const CORE_MODAL_CSS =
      '*{box-sizing:border-box}' +
      'html,body{margin:0;padding:0;min-height:100%;background:var(--rm-bg);color:var(--rm-text);font-family:var(--rm-font);font-size:14px;line-height:1.55;overflow-x:hidden;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}' +
      '.rm-app{min-height:100vh;width:100%;padding:clamp(12px,3vw,28px);display:flex;flex-direction:column;align-items:center;background:var(--rm-bg)}' +
      '.rm-shell{width:min(100%,720px);display:flex;flex-direction:column;gap:12px;padding-bottom:56px}' +
      '.rm-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:14px 18px;background:var(--rm-surface);border:1px solid var(--rm-border);border-radius:12px}' +
      '.rm-brand{display:flex;align-items:center;gap:12px;min-width:0}' +
      '.rm-crest{width:38px;height:38px;border-radius:9999px;background:var(--rm-bg);border:1px solid var(--rm-border);display:flex;align-items:center;justify-content:center;flex-shrink:0}' +
      '.rm-brand h1{margin:0;font-size:19px;font-weight:800;letter-spacing:-.02em;line-height:1.2;color:var(--rm-text)}' +
      '.rm-brand p{margin:3px 0 0;font-size:12px;color:var(--rm-text-sub);word-break:keep-all}' +
      '.rm-card{background:var(--rm-surface);border:1px solid var(--rm-border);border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:12px}' +
      '.rm-card h2{margin:0;font-size:16px;font-weight:800;letter-spacing:-.01em;color:var(--rm-text)}' +
      '.rm-sub{margin:0;font-size:13px;color:var(--rm-text-sub);line-height:1.55;word-break:keep-all}' +
      '.rm-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}' +
      '.rm-step{padding:9px 8px;border-radius:10px;text-align:center;font-size:12px;font-weight:700;border:1px solid var(--rm-border);background:var(--rm-surface-alt);color:var(--rm-text-sub)}' +
      '.rm-step.active{background:var(--rm-accent);border-color:var(--rm-accent);color:var(--rm-accent-text)}' +
      '.rm-step.done{background:var(--rm-ok-bg);border-color:var(--rm-ok-border);color:var(--rm-ok-text)}' +
      '.rm-banner{display:none;padding:11px 13px;border-radius:10px;font-size:13px;line-height:1.5;overflow-wrap:break-word}' +
      '.rm-banner.show{display:block}' +
      '.rm-banner.ok{background:var(--rm-ok-bg);border:1px solid var(--rm-ok-border);color:var(--rm-ok-text)}' +
      '.rm-banner.warn{background:var(--rm-warn-bg);border:1px solid var(--rm-warn-border);color:var(--rm-warn-text)}' +
      '.rm-banner.error{background:var(--rm-danger-bg);border:1px solid var(--rm-danger-border);color:var(--rm-danger-text)}' +
      '.rm-field{display:flex;flex-direction:column;gap:6px;width:100%}' +
      '.rm-field label{font-size:13px;font-weight:600;color:var(--rm-text)}' +
      '.rm-hint{font-size:12px;color:var(--rm-text-sub);line-height:1.45}' +
      '.rm-input,.rm-textarea{width:100%;min-height:44px;padding:10px 14px;border-radius:8px;border:1px solid var(--rm-border);background:var(--rm-surface-elev);color:var(--rm-text);font-family:var(--rm-font);font-size:14px;line-height:1.4;touch-action:manipulation}' +
      '.rm-input[readonly]{background:var(--rm-surface-alt);color:var(--rm-text-sub);cursor:default;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}' +
      '.rm-textarea{min-height:78px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}' +
      '.rm-input:focus,.rm-textarea:focus{outline:2px solid var(--rm-text);outline-offset:0;border-color:var(--rm-text)}' +
      '.rm-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}' +
      '.rm-row-between{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between}' +
      '.rm-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;min-width:44px;padding:10px 18px;border-radius:9999px;border:1px solid transparent;background:var(--rm-surface-elev);color:var(--rm-text);font-family:var(--rm-font);font-size:13.5px;font-weight:700;line-height:1.25;text-decoration:none;cursor:pointer;touch-action:manipulation}' +
      '.rm-btn:hover{background:var(--rm-surface-hover)}' +
      '.rm-btn:disabled{opacity:.45;cursor:not-allowed}' +
      '.rm-btn.primary{background:var(--rm-accent);border-color:var(--rm-accent);color:var(--rm-accent-text)}' +
      '.rm-btn.primary:hover{background:var(--rm-accent-hover);border-color:var(--rm-accent-hover)}' +
      '.rm-btn.active{background:var(--rm-white-bg);border-color:var(--rm-white-bg);color:var(--rm-white-text)}' +
      '.rm-btn.active:hover{opacity:.92}' +
      '.rm-btn.danger{background:var(--rm-danger-bg);border-color:var(--rm-danger-border);color:var(--rm-danger-text)}' +
      '.rm-btn.danger:hover{border-color:var(--rm-danger)}' +
      '.rm-btn.ghost{background:transparent;border-color:var(--rm-outline);color:var(--rm-text)}' +
      '.rm-btn.ghost:hover{border-color:var(--rm-text);background:var(--rm-surface-alt)}' +
      '.rm-btn.full{width:100%}' +
      '.rm-status-pill{display:inline-flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;font-size:13px;font-weight:600;background:var(--rm-surface-alt);border:1px solid var(--rm-border);color:var(--rm-text)}' +
      '.rm-status-pill.connected{background:var(--rm-ok-bg);border-color:var(--rm-ok-border);color:var(--rm-ok-text)}' +
      '.rm-device-list{display:flex;flex-direction:column;gap:6px}' +
      '.rm-guide{background:var(--rm-surface-alt);border:1px solid var(--rm-border);border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.65;color:var(--rm-text-sub)}' +
      '.rm-guide ol{margin:0;padding-left:18px}' +
      '.rm-guide li{margin-bottom:4px}' +
      '.rm-guide code{background:var(--rm-surface-elev);padding:1px 6px;border-radius:6px;color:var(--rm-ok-text);font-size:12px;word-break:break-all}' +
      '.rm-details{background:var(--rm-surface);border:1px solid var(--rm-border);border-radius:14px;padding:12px 16px}' +
      '.rm-details summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-size:14px;font-weight:700;color:var(--rm-text);touch-action:manipulation}' +
      '.rm-details-body{display:flex;flex-direction:column;gap:12px;padding-top:12px;border-top:1px solid var(--rm-border);margin-top:8px}' +
      '.rm-notice-warn{padding:11px 14px;border-radius:10px;background:var(--rm-warn-bg);border:1px solid var(--rm-warn-border);color:var(--rm-warn-text);font-size:13px;line-height:1.55;word-break:keep-all}' +
      '.rm-log-box{width:100%;max-height:360px;overflow-y:auto;margin:0;padding:12px 14px;border-radius:10px;border:1px solid var(--rm-border);background:var(--rm-bg);color:var(--rm-text-sub);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;overflow-wrap:break-word}' +
      '.rm-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}' +
      '.rm-track-card{background:var(--rm-surface-alt);border:1px solid var(--rm-border);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px}' +
      '.rm-track-card.dup{border-color:var(--rm-warn)}' +
      '.rm-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}' +
      '.rm-scroll-box{max-height:240px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding-right:2px}' +
      '.rm-compact-row{background:var(--rm-surface-alt);border:1px solid var(--rm-border);border-radius:10px;padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}' +
      '.rm-compact-row.dup{border-color:var(--rm-warn)}' +
      '.rm-compact-meta{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}' +
      '.rm-compact-title{font-size:13.5px;font-weight:700;color:var(--rm-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.rm-submodal-backdrop{position:fixed;inset:0;z-index:9990;background:var(--rm-overlay);display:flex;align-items:center;justify-content:center;padding:12px}' +
      '.rm-submodal-backdrop[hidden]{display:none}' +
      '.rm-submodal{width:min(760px,100%);max-height:88vh;background:var(--rm-surface);border:1px solid var(--rm-border);border-radius:16px;display:flex;flex-direction:column;overflow:hidden}' +
      '.rm-submodal-head{padding:12px 14px;border-bottom:1px solid var(--rm-border);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;background:var(--rm-surface-alt)}' +
      '.rm-submodal-head h3{margin:0;font-size:15px;line-height:1.3}' +
      '.rm-submodal-body{padding:12px 14px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;flex:1}' +
      '.rm-submodal-foot{padding:12px 14px;border-top:1px solid var(--rm-border);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;background:var(--rm-surface-alt)}' +
      '.rm-floating-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:9999;width:min(560px,calc(100vw - 24px));padding:11px 14px;border-radius:12px;font-size:13px;line-height:1.45;display:none;overflow-wrap:break-word}' +
      '.rm-floating-toast.show{display:block}' +
      '.rm-floating-toast.ok{background:var(--rm-ok-bg);border:1px solid var(--rm-ok-border);color:var(--rm-ok-text)}' +
      '.rm-floating-toast.warn{background:var(--rm-warn-bg);border:1px solid var(--rm-warn-border);color:var(--rm-warn-text)}' +
      '.rm-floating-toast.error{background:var(--rm-danger-bg);border:1px solid var(--rm-danger-border);color:var(--rm-danger-text)}' +
      '.rm-pending-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:14px;z-index:9980;width:min(760px,calc(100vw - 24px));padding:10px 14px;border-radius:12px;background:var(--rm-surface-elev);border:1px solid var(--rm-accent-bright);color:var(--rm-text);display:none;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}' +
      '.rm-pending-bar.show{display:flex}' +
      '.rm-pending-summary{font-size:13px;font-weight:700;color:var(--rm-text);flex:1;min-width:180px;word-break:keep-all}' +
      '.rm-pending-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
      '.rm-sp-page{background:var(--rm-surface);min-height:100vh;width:100%;padding:clamp(16px,3vw,32px) clamp(14px,3vw,28px) 84px;display:flex;flex-direction:column;align-items:center}' +
      '.rm-sp-shell{width:min(100%,780px);display:flex;flex-direction:column;gap:22px}' +
      '.rm-sp-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:4px}' +
      '.rm-sp-title-wrap{display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1}' +
      '.rm-sp-title-wrap h1{margin:0;font-size:26px;font-weight:800;letter-spacing:-.03em;line-height:1.2;color:var(--rm-text);word-break:keep-all}' +
      '.rm-sp-title-sub{font-size:13px;color:var(--rm-text-sub);margin-top:5px;line-height:1.45;word-break:keep-all}' +
      '.rm-sp-tabs{display:flex;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--rm-border);padding-bottom:14px}' +
      '.rm-sp-section{display:flex;flex-direction:column;gap:14px;padding-bottom:6px}' +
      '.rm-sp-sec-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;font-size:16px;font-weight:800;letter-spacing:-.01em;color:var(--rm-text)}' +
      '.rm-sp-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:4px;background:var(--rm-accent);color:var(--rm-accent-text);font-size:11px;font-weight:800;line-height:1.3}' +
      '.rm-sp-badge.muted{background:var(--rm-surface-elev);color:var(--rm-text-sub)}' +
      '.rm-sp-row{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:44px}' +
      '.rm-sp-row-text{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}' +
      '.rm-sp-row-title{font-size:14px;font-weight:600;color:var(--rm-text);line-height:1.4}' +
      '.rm-sp-row-desc{font-size:13px;color:var(--rm-text-sub);line-height:1.45;word-break:keep-all}' +
      '.rm-sp-info-line{font-size:12.5px;color:var(--rm-text-sub);line-height:1.45}' +
      '.rm-sp-row-ctrl{display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end}' +
      '.rm-sp-inset{background:var(--rm-inset);border:1px solid var(--rm-border);border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:12px}' +
      '.rm-sp-outline-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;min-width:44px;padding:8px 16px;border-radius:9999px;border:1px solid var(--rm-outline);background:transparent;color:var(--rm-text);font-family:var(--rm-font);font-size:13px;font-weight:700;line-height:1.2;cursor:pointer;touch-action:manipulation}' +
      '.rm-sp-outline-btn:hover{border-color:var(--rm-text);background:var(--rm-surface-hover)}' +
      '.rm-sp-outline-btn.danger{border-color:var(--rm-danger-border);color:var(--rm-danger-text)}' +
      '.rm-sp-outline-btn.danger:hover{border-color:var(--rm-danger);background:var(--rm-danger-bg)}' +
      '.rm-sp-select{min-height:40px;min-width:170px;max-width:280px;padding:8px 12px;border-radius:6px;border:1px solid var(--rm-border);background:var(--rm-select);color:var(--rm-text);font-family:var(--rm-font);font-size:13px;font-weight:500;cursor:pointer;touch-action:manipulation}' +
      '.rm-sp-select.full{max-width:100%;width:100%}' +
      '.rm-sp-select:hover{background:var(--rm-select-hover)}' +
      '.rm-sp-select:focus{outline:2px solid var(--rm-text)}' +
      '.rm-sp-switch{display:inline-flex;align-items:center;justify-content:center;min-width:52px;min-height:44px;padding:0;border:0;background:transparent;cursor:pointer;touch-action:manipulation}' +
      '.rm-sp-switch-track{width:46px;height:24px;border-radius:9999px;background:var(--rm-sw-off);padding:2px;display:flex;align-items:center;justify-content:flex-start}' +
      '.rm-sp-switch.on .rm-sp-switch-track{background:var(--rm-accent);justify-content:flex-end}' +
      '.rm-sp-switch-thumb{width:20px;height:20px;border-radius:9999px;background:var(--rm-sw-knob);display:block}' +
      '.rm-sp-switch.on .rm-sp-switch-thumb{background:var(--rm-sw-knob-on)}' +
      '.rm-sp-pos-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}' +
      '.rm-sp-pos-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:92px;min-width:44px;padding:12px 8px;border-radius:8px;border:1px solid var(--rm-border);background:var(--rm-pos-bg);color:var(--rm-text-sub);font-family:var(--rm-font);font-size:12.5px;font-weight:700;cursor:pointer;touch-action:manipulation}' +
      '.rm-sp-pos-btn:hover{background:var(--rm-pos-hover);color:var(--rm-text)}' +
      '.rm-sp-pos-btn.active{border-color:var(--rm-text);color:var(--rm-text);background:var(--rm-pos-active)}' +
      '.rm-sp-pos-thumb{width:58px;height:36px;border-radius:4px;border:1px solid var(--rm-outline);background:var(--rm-thumb-bg);position:relative;display:block}' +
      '.rm-sp-pos-btn.active .rm-sp-pos-thumb{border-color:var(--rm-accent-bright);background:var(--rm-thumb-active)}' +
      '.rm-sp-pos-dot{position:absolute;width:18px;height:7px;border-radius:999px;background:var(--rm-text-muted)}' +
      '.rm-sp-pos-btn.active .rm-sp-pos-dot{background:var(--rm-accent-bright)}' +
      '.rm-sp-pos-dot.br{right:5px;bottom:5px}' +
      '.rm-sp-pos-dot.bl{left:5px;bottom:5px}' +
      '.rm-sp-pos-dot.tr{right:5px;top:5px}' +
      '.rm-sp-radio{width:14px;height:14px;border-radius:9999px;border:2px solid var(--rm-text-muted);display:inline-block}' +
      '.rm-sp-pos-btn.active .rm-sp-radio{border-color:var(--rm-accent-bright);border-width:4px;background:var(--rm-surface)}' +
      '.rm-brand-card{background:var(--rm-surface-alt);border:1px solid var(--rm-border);border-radius:12px;overflow:hidden;margin-top:8px}' +
      '.rm-brand-banner{display:block;width:100%;height:auto;max-height:132px;object-fit:cover;border-bottom:1px solid var(--rm-border)}' +
      '.rm-brand-body{padding:14px 16px;display:flex;flex-direction:column;gap:12px}' +
      '.rm-brand-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}' +
      '.rm-brand-avatar{width:48px;height:48px;border-radius:10px;border:1px solid var(--rm-border);object-fit:cover;flex-shrink:0}' +
      '.rm-brand-mark{width:18px;height:18px;border-radius:9999px;border:1px solid var(--rm-border);object-fit:cover;flex-shrink:0}' +
      '.rm-brand-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:9999px;background:var(--rm-surface-elev);border:1px solid var(--rm-border);font-size:11.5px;font-weight:700;color:var(--rm-text-sub);vertical-align:middle}' +
      '.rm-brand-links{display:flex;flex-direction:column;gap:8px}' +
      '.rm-brand-link-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}' +
      '.rm-brand-url{flex:1;min-width:190px}' +
      '@media (max-width:560px){.rm-sp-row{flex-direction:column;align-items:stretch;gap:8px}.rm-sp-row-ctrl{justify-content:flex-start}.rm-sp-select{max-width:100%;width:100%}.rm-sp-title-wrap h1{font-size:21px}}' +
      '@media (max-width:520px){.rm-grid-2{grid-template-columns:1fr}}' +
      '@media (max-width:480px){.rm-app{padding:10px}.rm-top,.rm-card{padding:14px}.rm-brand h1{font-size:16px}}';

    function getModalStylesheet(themeArg = null) {
      return `<style>${CSS_MARKERS.BEGIN}${getThemeVarsCss(themeArg)}${CORE_MODAL_CSS}${CSS_MARKERS.END}</style>`;
    }

    /**
     * 플러그인 iframe 문서에 단일 골격 CSS(1회 영구 마운트) + 테마 변수 CSS(테마 변경 시에만 갱신)를 부착합니다.
     */
    function ensureModalStylesheet(doc, themeArg = null) {
      if (!doc || typeof doc.createElement !== 'function') return false;
      const host = doc.head || doc.body;
      if (!host || typeof host.appendChild !== 'function') return false;
      const T =
        themeArg && typeof themeArg === 'object'
          ? { ...THEME_PALETTES.spotify, ...themeArg }
          : THEME_PALETTES.spotify;
      const themeId = String(T.id || 'spotify');

      let coreEl = typeof doc.getElementById === 'function' ? doc.getElementById('rm-modal-core-style') : null;
      if (!coreEl) {
        coreEl = doc.createElement('style');
        coreEl.id = 'rm-modal-core-style';
        coreEl.textContent = `${CSS_MARKERS.BEGIN}${CORE_MODAL_CSS}${CSS_MARKERS.END}`;
        host.appendChild(coreEl);
      }

      let themeEl = typeof doc.getElementById === 'function' ? doc.getElementById('rm-modal-theme-style') : null;
      if (!themeEl) {
        themeEl = doc.createElement('style');
        themeEl.id = 'rm-modal-theme-style';
        themeEl.setAttribute('data-rm-theme', themeId);
        themeEl.textContent = getThemeVarsCss(T);
        host.appendChild(themeEl);
      } else if (themeEl.getAttribute('data-rm-theme') !== themeId) {
        themeEl.setAttribute('data-rm-theme', themeId);
        themeEl.textContent = getThemeVarsCss(T);
      }
      return true;
    }

    module.exports = {
      escapeHtml,
      setSafeAttr,
      setSafeStyle,
      setSafeText,
      removeExistingByRootAttr,
      copyTextSync,
      copyTextReliable,
      openExternalWithFallback,
      CORE_MODAL_CSS,
      getThemeVarsCss,
      getModalStylesheet,
      ensureModalStylesheet
    };

  };
  __modules["ui/menu-badge.js"] = function (require, module, exports) {
    'use strict';

    /**
     * RisuAI / PocketRisu 설정 메뉴 1줄 라벨 + 회색 테두리 상태 알약 배지 컨트롤러 (Zero-Lag)
     * - 형제 프로젝트 Project_BriarStudy_theme (v1.3.7) 스타일 및 API v3.0 SafeElement 규격 준수
     * - 0단계 1-IPC 조기 종료 가드: 설정/메뉴가 닫혀 있으면 즉시 종료 (채팅·스트리밍 중 스캔 0회)
     * - SafeElement.setAttribute()에는 오직 x- 접두사 속성만 사용
     */

    const MENU_ANCHOR_KEY = 'rp_menu_anchor';
    const MENU_BADGE_ATTR = 'x-rp-menu-badge';
    const MENU_BADGE_STATE_ATTR = 'x-rp-menu-state';
    const MENU_LAYOUT_ATTR = 'x-rp-menu-layout';
    const FOREIGN_BADGE_SEL =
      '[x-bs-menu-badge], [x-lg-menu-badge], [x-cnui-menu-badge], [x-cn-menu-badge], [x-arch-menu-badge], ' +
      '[x-bs-menu-state], [x-lg-menu-state], [x-cnui-menu-state], [x-cn-menu-state]';
    const FOREIGN_ANCHOR_SEL =
      '[data-menu-anchor="bs_menu_anchor"], [class*="bs_menu_anchor"], [aria-label="bs_menu_anchor"], ' +
      '[data-menu-anchor="lg_menu_anchor"], [class*="lg_menu_anchor"], [aria-label="lg_menu_anchor"], ' +
      '[data-menu-anchor="cnui_menu_anchor"], [class*="cnui_menu_anchor"], [aria-label="cnui_menu_anchor"]';
    const LAYOUT_STYLE_PROPS = Object.freeze([
      ['flex-wrap', 'wrap'],
      ['row-gap', '3px'],
      ['white-space', 'nowrap'],
      ['word-break', 'keep-all'],
      ['overflow-wrap', 'normal']
    ]);

    const MENU_STATUS_PRESETS = Object.freeze({
      connected: Object.freeze({
        key: 'connected',
        text: '연결됨',
        border: 'rgba(156,163,175,0.58)',
        bg: 'rgba(156,163,175,0.13)',
        color: '#d4d8de'
      }),
      needed: Object.freeze({
        key: 'needed',
        text: '초기 설정',
        border: 'rgba(148,154,164,0.54)',
        bg: 'rgba(148,154,164,0.09)',
        color: '#bcc2cc'
      })
    });

    function tagMenuIconHtml(iconHtml, anchorKey = MENU_ANCHOR_KEY) {
      const attrs = `class="${anchorKey}" data-menu-anchor="${anchorKey}" aria-label="${anchorKey}"`;
      const raw = String(iconHtml || '');
      if (/<(svg|img)\b/i.test(raw)) {
        return raw.replace(/<(svg|img)\b/i, `<$1 ${attrs}`);
      }
      return `<span ${attrs}>${raw}</span>`;
    }

    function buildMenuBadgeStyle(st) {
      const preset = st || MENU_STATUS_PRESETS.needed;
      return (
        `display:inline-flex;align-items:center;justify-content:center;margin-left:4px;padding:1px 5px;` +
        `border:1px solid ${preset.border};border-radius:5px;background:${preset.bg};color:${preset.color};` +
        `font-family:var(--font-ui,-apple-system,BlinkMacSystemFont,"Pretendard","Noto Sans KR",sans-serif);` +
        `font-size:10px;font-weight:600;line-height:1.35;letter-spacing:-0.01em;` +
        `white-space:nowrap;flex-shrink:0;pointer-events:none;vertical-align:middle;`
      );
    }

    async function unwrapSafeArray(api, safeArr) {
      if (!safeArr) return [];
      if (Array.isArray(safeArr)) return safeArr;
      if (api && typeof api.unwarpSafeArray === 'function') {
        try {
          const res = await api.unwarpSafeArray(safeArr);
          if (Array.isArray(res)) return res;
        } catch (_err) {
          // ignore
        }
      }
      if (api && typeof api.unwrapSafeArray === 'function') {
        try {
          const res = await api.unwrapSafeArray(safeArr);
          if (Array.isArray(res)) return res;
        } catch (_err) {
          // ignore
        }
      }
      return [];
    }

    async function readSafeText(el) {
      if (!el) return '';
      try {
        if (typeof el.textContent === 'function') return String((await el.textContent()) || '');
        if (typeof el.getTextContent === 'function') return String((await el.getTextContent()) || '');
        if (typeof el.innerText === 'function') return String((await el.innerText()) || '');
        if (typeof el.textContent === 'string') return el.textContent;
      } catch (_err) {
        // ignore
      }
      return '';
    }

    async function setSafeStyle(el, css) {
      if (!el) return;
      if (typeof el.setStyleAttribute === 'function') {
        await el.setStyleAttribute(css);
        return;
      }
      if (typeof el.setStyle === 'function') {
        const rules = String(css || '').split(';');
        for (const rule of rules) {
          const idx = rule.indexOf(':');
          if (idx === -1) continue;
          const prop = rule.slice(0, idx).trim();
          const val = rule.slice(idx + 1).trim();
          if (prop && val) {
            await el.setStyle(prop, val);
          }
        }
      }
    }

    async function queryAllSafe(el, api, sel) {
      if (!el || !sel) return [];
      if (typeof el.querySelectorAll === 'function') {
        try {
          return await unwrapSafeArray(api, await el.querySelectorAll(sel));
        } catch (_err) {
          // fall through
        }
      }
      if (typeof el.querySelector === 'function') {
        try {
          const single = await el.querySelector(sel);
          return single ? [single] : [];
        } catch (_err) {
          return [];
        }
      }
      return [];
    }

    async function removeStaleNodes(parentEl, api, sel, maxLoops = 8) {
      if (!parentEl || !sel) return 0;
      let removed = 0;
      if (typeof parentEl.querySelectorAll === 'function') {
        const nodes = await queryAllSafe(parentEl, api, sel);
        for (const node of nodes) {
          try {
            if (node && typeof node.remove === 'function') {
              await node.remove();
              removed += 1;
            }
          } catch (_err) {
            // ignore
          }
        }
        return removed;
      }
      if (typeof parentEl.querySelector === 'function') {
        for (let i = 0; i < maxLoops; i += 1) {
          let node = null;
          try {
            node = await parentEl.querySelector(sel);
          } catch (_err) {
            node = null;
          }
          if (!node) break;
          try {
            if (typeof node.remove === 'function') {
              await node.remove();
              removed += 1;
            } else {
              break;
            }
          } catch (_err) {
            break;
          }
        }
      }
      return removed;
    }

    function createMenuStatusBadgeController({
      hostAdapter,
      anchorKey = MENU_ANCHOR_KEY,
      badgeAttr = MENU_BADGE_ATTR,
      badgeStateAttr = MENU_BADGE_STATE_ATTR,
      label = 'RisuPotify'
    } = {}) {
      let currentLabel = String(label || 'RisuPotify');
      let currentStatus = MENU_STATUS_PRESETS.needed;
      let syncing = false;
      let stopped = false;
      let timer = null;
      let cachedRootDoc = null;

      async function ensureRootDoc() {
        if (cachedRootDoc) return cachedRootDoc;
        if (!hostAdapter || typeof hostAdapter.getRootDocument !== 'function') return null;
        try {
          cachedRootDoc = await hostAdapter.getRootDocument();
        } catch (_err) {
          cachedRootDoc = null;
        }
        return cachedRootDoc;
      }

      async function findMenuButtons(doc, api) {
        const out = [];
        const seen = new Set();
        const pushBtn = (el) => {
          if (el && !seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        };
        const anchorSel = `[data-menu-anchor="${anchorKey}"], [class*="${anchorKey}"], [aria-label="${anchorKey}"]`;

        // 0단계 Zero-Lag 가드: 1 IPC로 설정/메뉴 미오픈 시 즉시 종료
        try {
          const host = await doc.querySelector(`.rs-setting-cont, [role="menu"], ${anchorSel}`);
          if (!host) return out;
        } catch (_err) {
          return out;
        }

        // 1순위: 아이콘 앵커를 품은 <button> 즉시 탐색
        try {
          const viaHas = await unwrapSafeArray(
            api,
            await doc.querySelectorAll(
              `button:has([data-menu-anchor="${anchorKey}"]), button:has([class*="${anchorKey}"]), button:has([aria-label="${anchorKey}"])`
            )
          );
          for (const b of viaHas) pushBtn(b);
        } catch (_err) {
          // ignore
        }
        if (out.length) return out;

        // 2순위: 앵커 요소에서 getParent() 최대 4단계 상위 BUTTON/A 탐색
        try {
          const anchors = await unwrapSafeArray(api, await doc.querySelectorAll(anchorSel));
          for (const a of anchors) {
            let cur = a;
            for (let depth = 0; depth < 4 && cur; depth += 1) {
              cur = typeof cur.getParent === 'function' ? await cur.getParent() : null;
              if (!cur) break;
              let tag = '';
              try {
                if (typeof cur.getNodeName === 'function') {
                  tag = String((await cur.getNodeName()) || '').toUpperCase();
                } else if (typeof cur.nodeName === 'string') {
                  tag = cur.nodeName.toUpperCase();
                }
              } catch (_err) {
                tag = '';
              }
              if (tag === 'BUTTON' || tag === 'A') {
                pushBtn(cur);
                break;
              }
            }
          }
        } catch (_err) {
          // ignore
        }
        if (out.length) return out;

        // 3순위: 설정/메뉴 영역 한정 텍스트 폴백 (.rs-sidebar/.setting-area 스캔 금지)
        if (!currentLabel) return out;
        try {
          const btns = await unwrapSafeArray(
            api,
            await doc.querySelectorAll('.rs-setting-cont button, [role="menu"] button')
          );
          for (const b of btns) {
            const clean = (await readSafeText(b)).replace(/\s+/g, ' ').trim();
            if (clean === currentLabel || clean.startsWith(`${currentLabel} `)) {
              pushBtn(b);
            }
          }
        } catch (_err) {
          // ignore
        }
        return out;
      }

      function setStatus(statusKeyOrPreset, nextLabel) {
        if (typeof nextLabel === 'string' && nextLabel.trim()) {
          currentLabel = nextLabel.trim();
        }
        if (typeof statusKeyOrPreset === 'string') {
          currentStatus = MENU_STATUS_PRESETS[statusKeyOrPreset] || MENU_STATUS_PRESETS.needed;
        } else if (statusKeyOrPreset && typeof statusKeyOrPreset === 'object') {
          currentStatus = statusKeyOrPreset;
        } else {
          currentStatus = MENU_STATUS_PRESETS.needed;
        }
      }

      async function isOwnMenuButton(btn, anchorSel) {
        if (!btn) return false;
        try {
          if (typeof btn.querySelector === 'function') {
            const foreignAnchor = await btn.querySelector(FOREIGN_ANCHOR_SEL);
            if (foreignAnchor) return false;
            const ownAnchor = await btn.querySelector(anchorSel);
            if (ownAnchor) return true;
          }
        } catch (_err) {
          // fall through to label check
        }
        if (!currentLabel) return false;
        const clean = (await readSafeText(btn)).replace(/\s+/g, ' ').trim();
        return clean === currentLabel || clean.startsWith(`${currentLabel} `);
      }

      async function applyButtonLayoutGuard(btn) {
        if (!btn || typeof btn.setStyle !== 'function') return;
        try {
          const already =
            typeof btn.getAttribute === 'function' ? await btn.getAttribute(MENU_LAYOUT_ATTR) : '';
          if (already === '1') return;
          for (const [prop, val] of LAYOUT_STYLE_PROPS) {
            await btn.setStyle(prop, val);
          }
          if (typeof btn.setAttribute === 'function') {
            await btn.setAttribute(MENU_LAYOUT_ATTR, '1');
          }
        } catch (_err) {
          // ignore
        }
      }

      async function sync() {
        if (stopped || syncing) return false;
        syncing = true;
        try {
          const doc = await ensureRootDoc();
          if (!doc) return false;
          const api = hostAdapter && typeof hostAdapter.getApi === 'function' ? hostAdapter.getApi() : null;
          const anchorSel = `[data-menu-anchor="${anchorKey}"], [class*="${anchorKey}"], [aria-label="${anchorKey}"]`;

          // 0단계 Zero-Lag 가드: 설정/메뉴 미오픈 시 1 IPC로 즉시 종료
          try {
            const host = await doc.querySelector(`.rs-setting-cont, [role="menu"], ${anchorSel}`);
            if (!host) return false;
          } catch (_err) {
            return false;
          }

          const rawBtns = await findMenuButtons(doc, api);
          const verifiedBtns = [];
          for (const btn of rawBtns) {
            if (await isOwnMenuButton(btn, anchorSel)) {
              verifiedBtns.push(btn);
            }
          }

          const st = currentStatus || MENU_STATUS_PRESETS.needed;
          const sig = `${st.key}|${st.text}`;
          for (const btn of verifiedBtns) {
            // 호스트 Svelte {#each} DOM 재사용으로 남은 형제 플러그인 잔존 배지 제거
            await removeStaleNodes(btn, api, FOREIGN_BADGE_SEL);

            // 본인 배지 중복 제거 (첫 번째만 유지)
            const ownBadges = await queryAllSafe(btn, api, `[${badgeAttr}="1"]`);
            let badge = ownBadges.length ? ownBadges[0] : null;
            if (ownBadges.length > 1) {
              for (let i = 1; i < ownBadges.length; i += 1) {
                try {
                  if (ownBadges[i] && typeof ownBadges[i].remove === 'function') {
                    await ownBadges[i].remove();
                  }
                } catch (_err) {
                  // ignore
                }
              }
            }

            await applyButtonLayoutGuard(btn);

            if (!badge) {
              badge = await doc.createElement('span');
              await badge.setAttribute(badgeAttr, '1');
              await btn.appendChild(badge);
            }
            const prev = typeof badge.getAttribute === 'function' ? await badge.getAttribute(badgeStateAttr) : '';
            if (prev !== sig) {
              await badge.setAttribute(badgeStateAttr, sig);
              await setSafeStyle(badge, buildMenuBadgeStyle(st));
              if (typeof badge.setTextContent === 'function') {
                await badge.setTextContent(st.text);
              }
            }
          }

          // 고아 x-rp-menu-badge 회수 (다른 플러그인 버튼으로 재사용된 경우)
          const allOwnBadges = await queryAllSafe(doc, api, `[${badgeAttr}="1"]`);
          if (allOwnBadges.length > verifiedBtns.length || (!verifiedBtns.length && allOwnBadges.length > 0)) {
            for (const b of allOwnBadges) {
              try {
                const parent = b && typeof b.getParent === 'function' ? await b.getParent() : null;
                if (!parent || !(await isOwnMenuButton(parent, anchorSel))) {
                  if (b && typeof b.remove === 'function') {
                    await b.remove();
                  }
                }
              } catch (_err) {
                // ignore
              }
            }
          }

          return verifiedBtns.length > 0;
        } catch (_err) {
          return false;
        } finally {
          syncing = false;
        }
      }

      function scheduleSync(delayMs = 180) {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          sync().catch(() => {});
        }, delayMs);
      }

      async function destroy() {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          const doc = await ensureRootDoc();
          if (!doc) return;
          const api = hostAdapter && typeof hostAdapter.getApi === 'function' ? hostAdapter.getApi() : null;
          const badges = await queryAllSafe(doc, api, `[${badgeAttr}="1"]`);
          for (const b of badges) {
            try {
              if (b && typeof b.remove === 'function') await b.remove();
            } catch (_err) {
              // ignore
            }
          }
          const styledBtns = await queryAllSafe(doc, api, `[${MENU_LAYOUT_ATTR}="1"]`);
          for (const btn of styledBtns) {
            try {
              if (btn && typeof btn.setStyle === 'function') {
                for (const [prop] of LAYOUT_STYLE_PROPS) {
                  await btn.setStyle(prop, '');
                }
              }
              if (btn && typeof btn.setAttribute === 'function') {
                await btn.setAttribute(MENU_LAYOUT_ATTR, '');
              }
            } catch (_err) {
              // ignore
            }
          }
        } catch (_err) {
          // ignore
        } finally {
          cachedRootDoc = null;
        }
      }

      return {
        PRESETS: MENU_STATUS_PRESETS,
        setStatus,
        sync,
        scheduleSync,
        destroy
      };
    }

    module.exports = {
      MENU_ANCHOR_KEY,
      MENU_BADGE_ATTR,
      MENU_BADGE_STATE_ATTR,
      MENU_LAYOUT_ATTR,
      FOREIGN_BADGE_SEL,
      FOREIGN_ANCHOR_SEL,
      MENU_STATUS_PRESETS,
      tagMenuIconHtml,
      buildMenuBadgeStyle,
      createMenuStatusBadgeController
    };

  };
  __modules["ui/mini-player.js"] = function (require, module, exports) {
    'use strict';

    const {
      THEME_PALETTES,
      resolveActiveTheme
    } = require('../core/theme-sync.js');
    const {
      AUTO_SELECT_MODEL_IDS,
      getProviderMeta,
      getProviderLabel,
      hasProviderApiKey
    } = require('../engine/llm-client.js');
    const {
      setSafeAttr,
      setSafeStyle,
      setSafeText,
      removeExistingByRootAttr
    } = require('./dom-helpers.js');
    const { getSpriteIconStyle } = require('./sprite-icons.js');

    const MINI_PLAYER_ROOT_ID = 'risumusic-mini-player';
    const TOAST_ROOT_ID = 'risumusic-toast';

    /**
     * RisuPotify — 경량 플로팅 미니 플레이어 & 토스트
     * - 기본 Spotify 테마 + 장미 서재(BriarStudy) / 백합 정원(LilyGarden) 설치 시 자동 테마 연동
     * - 상단 Connect 기기 선택 바 + AI 선곡 모델 간편 선택 바
     * - 아이콘 순서:
     *   1) AI 자동 인식 및 재생 / 2) 재생·일시정지 / 3) 재생 목록 / 4) 곡 고정 / 5) 제작자 스튜디오 / 6) 설정
     * - RisuAI SafeElement 절대 규격 준수(x- 속성 전용) + Zero-Flicker 3중 방어
     */
    function createMiniPlayer({
      hostAdapter,
      storage,
      onTogglePlayPause,
      onToggleLock,
      onSelectTrack,
      onSelectDevice,
      onRefreshDevices,
      onSelectLlmModel,
      onAutoSelectNow,
      onOpenCreator,
      onOpenAdvanced,
      onOpenSettings
    }) {
      let expanded = false;
      let activeDrawer = ''; // '' | 'tracks' | 'devices' | 'llm'
      let tracksVisibleLimit = 20;
      let cachedRootDoc = null;
      let devicesCache = [];
      let toastTimer = null;
      let renderQueue = Promise.resolve();
      let lastRenderSig = '';
      let lastSettingsOpen = false;
      let lastThemeId = 'spotify';
      let lastKeySig = '';
      let mutatingDom = false;
      let justDraggedUntil = 0;
      let activeDragCleanup = null;

      async function getRootDocCached() {
        if (cachedRootDoc) return cachedRootDoc;
        cachedRootDoc = await hostAdapter.getRootDocument();
        return cachedRootDoc;
      }

      async function runChunked(items, chunkSize, worker) {
        const out = [];
        for (let i = 0; i < items.length; i += chunkSize) {
          const slice = items.slice(i, i + chunkSize);
          const part = await Promise.all(slice.map((item, idx) => worker(item, i + idx)));
          out.push(...part);
        }
        return out;
      }
      const dragSession = {
        active: false,
        moved: false,
        body: null,
        root: null,
        theme: null,
        isExpandedCard: false,
        startPt: null,
        originLeft: 0,
        originTop: 0,
        vw: 400,
        vh: 760,
        elW: 168,
        elH: 48,
        lastLeft: 0,
        lastTop: 0,
        pendingPos: null,
        applyingPos: false,
        moveId: null,
        upId: null,
        cancelId: null,
        watchdogTimer: null
      };
      let lastViewState = {
        connected: false,
        isPlaying: false,
        locked: false,
        currentTrack: null,
        catalogTracks: [],
        preferredDeviceName: '',
        queuedCount: 0,
        nextQueuedTitle: '',
        statusNote: ''
      };

      function formatPosKey(pos) {
        if (!pos || typeof pos !== 'object') return '';
        if ((pos.ax === 'left' || pos.ax === 'right') && (pos.ay === 'top' || pos.ay === 'bottom')) {
          return `${pos.ax}:${pos.x},${pos.ay}:${pos.y}`;
        }
        if (Number.isFinite(Number(pos.leftPct)) && Number.isFinite(Number(pos.topPct))) {
          return `${pos.leftPct},${pos.topPct}`;
        }
        return '';
      }

      function computeRenderSig(config, settingsOpen, themeId, keySig) {
        const cur = lastViewState.currentTrack;
        const trackIds = Array.isArray(lastViewState.catalogTracks)
          ? lastViewState.catalogTracks.map((t) => (t ? `${t.id}:${t.uri}` : '')).join(',')
          : '';
        const devIds = Array.isArray(devicesCache)
          ? devicesCache.map((d) => (d ? `${d.id}:${d.isActive ? 1 : 0}` : '')).join(',')
          : '';
        return JSON.stringify([
          Boolean(config.showMiniPlayer),
          config.miniPlayerPosition || 'bottom-right',
          Boolean(config.miniPlayerDraggable),
          formatPosKey(config.miniPlayerCollapsedPos),
          formatPosKey(config.miniPlayerExpandedPos),
          config.preferredDeviceId || '',
          config.autoSelectModel || 'host',
          themeId || 'spotify',
          keySig || '',
          Boolean(settingsOpen),
          Boolean(expanded),
          activeDrawer,
          activeDrawer === 'tracks' ? tracksVisibleLimit : 0,
          Boolean(lastViewState.connected),
          Boolean(lastViewState.isPlaying),
          Boolean(lastViewState.locked),
          cur ? cur.uri || '' : '',
          cur ? cur.title || '' : '',
          cur ? cur.artist || '' : '',
          lastViewState.preferredDeviceName || '',
          Number(lastViewState.queuedCount) || 0,
          lastViewState.nextQueuedTitle || '',
          lastViewState.statusNote || '',
          trackIds,
          devIds
        ]);
      }

      function getPositionStyle(pos, customPos = null, isExpandedCard = false) {
        const maxRightReserve = isExpandedCard ? 'min(336px, calc(100vw - 24px))' : '168px';
        const maxBottomReserve = isExpandedCard ? '220px' : '54px';
        if (
          customPos &&
          (customPos.ax === 'left' || customPos.ax === 'right') &&
          (customPos.ay === 'top' || customPos.ay === 'bottom') &&
          Number.isFinite(Number(customPos.x)) &&
          Number.isFinite(Number(customPos.y))
        ) {
          const hProp = customPos.ax === 'right' ? 'right' : 'left';
          const vProp = customPos.ay === 'bottom' ? 'bottom' : 'top';
          const hAuto = hProp === 'left' ? 'right:auto;' : 'left:auto;';
          const vAuto = vProp === 'top' ? 'bottom:auto;' : 'top:auto;';
          const hx = Math.max(8, Number(customPos.x)).toFixed(2);
          const vy = Math.max(8, Number(customPos.y)).toFixed(2);
          return `position:fixed;${hAuto}${vAuto}${hProp}:clamp(8px, ${hx}px, calc(100vw - ${maxRightReserve} - 8px));${vProp}:clamp(8px, ${vy}px, calc(100vh - ${maxBottomReserve} - 8px));${vProp}:clamp(8px, ${vy}px, calc(100dvh - ${maxBottomReserve} - 8px));z-index:88;`;
        }
        if (customPos && Number.isFinite(Number(customPos.leftPct)) && Number.isFinite(Number(customPos.topPct))) {
          const lp = Math.min(96, Math.max(0, Number(customPos.leftPct)));
          const tp = Math.min(94, Math.max(0, Number(customPos.topPct)));
          return `position:fixed;right:auto;bottom:auto;left:clamp(8px, ${lp}vw, calc(100vw - ${maxRightReserve} - 8px));top:clamp(8px, ${tp}vh, calc(100vh - ${maxBottomReserve} - 8px));top:clamp(8px, ${tp}dvh, calc(100dvh - ${maxBottomReserve} - 8px));z-index:88;`;
        }
        if (pos === 'top-right') {
          return 'position:fixed;top:56px;right:14px;left:auto;bottom:auto;z-index:88;';
        }
        if (pos === 'bottom-left') {
          return 'position:fixed;left:14px;bottom:84px;right:auto;top:auto;z-index:88;';
        }
        return 'position:fixed;right:14px;bottom:84px;left:auto;top:auto;z-index:88;';
      }

      function clearDragWatchdog() {
        if (dragSession.watchdogTimer) {
          clearTimeout(dragSession.watchdogTimer);
          dragSession.watchdogTimer = null;
        }
      }

      async function detachActiveDrag() {
        clearDragWatchdog();
        dragSession.active = false;
        dragSession.moved = false;
        dragSession.pendingPos = null;
        if (typeof activeDragCleanup === 'function') {
          const fn = activeDragCleanup;
          activeDragCleanup = null;
          try {
            await fn();
          } catch (_err) {
            // ignore
          }
        }
      }

      function extractPointerXY(ev) {
        if (!ev || typeof ev !== 'object') return null;
        const x = Number.isFinite(Number(ev.clientX)) ? Number(ev.clientX) : Number(ev.pageX);
        const y = Number.isFinite(Number(ev.clientY)) ? Number(ev.clientY) : Number(ev.pageY);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return { x, y };
      }

      async function isEventInsideElement(el, ev, padX = 6, padY = 4) {
        const pt = extractPointerXY(ev);
        if (!pt || !el || typeof el.getBoundingClientRect !== 'function') return true;
        try {
          const r = await el.getBoundingClientRect();
          if (!r || !(Number(r.width) > 0 && Number(r.height) > 0)) return true;
          return (
            pt.x >= Number(r.left) - padX &&
            pt.x <= Number(r.right) + padX &&
            pt.y >= Number(r.top) - padY &&
            pt.y <= Number(r.bottom) + padY
          );
        } catch (_err) {
          return true;
        }
      }

      function clampDragCoords(pt) {
        const dx = pt.x - dragSession.startPt.x;
        const dy = pt.y - dragSession.startPt.y;
        const maxL = Math.max(8, dragSession.vw - dragSession.elW - 8);
        const maxT = Math.max(8, dragSession.vh - dragSession.elH - 8);
        return {
          dist: Math.hypot(dx, dy),
          left: Math.min(maxL, Math.max(8, dragSession.originLeft + dx)),
          top: Math.min(maxT, Math.max(8, dragSession.originTop + dy))
        };
      }

      async function flushDragPos() {
        if (dragSession.applyingPos || !dragSession.pendingPos || !dragSession.active || !dragSession.root) {
          return;
        }
        dragSession.applyingPos = true;
        try {
          while (dragSession.pendingPos && dragSession.active && dragSession.root) {
            const next = dragSession.pendingPos;
            dragSession.pendingPos = null;
            await setSafeStyle(
              dragSession.root,
              `position:fixed;left:${next.left.toFixed(2)}px;top:${next.top.toFixed(2)}px;right:auto;bottom:auto;z-index:88;pointer-events:auto;box-sizing:border-box;font-family:${dragSession.theme.fontFamily};`
            );
          }
        } catch (_err) {
          // ignore
        } finally {
          dragSession.applyingPos = false;
        }
      }

      async function finishDrag(endEv) {
        if (!dragSession.active) return;
        dragSession.active = false;
        clearDragWatchdog();

        const body = dragSession.body;
        const root = dragSession.root;
        const theme = dragSession.theme;
        const isExpandedCard = dragSession.isExpandedCard;
        const moved = dragSession.moved;
        const vw = dragSession.vw;
        const vh = dragSession.vh;
        const elW = dragSession.elW;
        const elH = dragSession.elH;
        let lastLeft = dragSession.lastLeft;
        let lastTop = dragSession.lastTop;
        const moveId = dragSession.moveId;

        dragSession.moveId = null;
        dragSession.moved = false;
        dragSession.pendingPos = null;

        if (body && moveId !== null && typeof body.removeEventListener === 'function') {
          await body.removeEventListener('pointermove', moveId).catch(() => {});
        }

        const pt = extractPointerXY(endEv);
        if (pt && moved && dragSession.startPt) {
          const c = clampDragCoords(pt);
          lastLeft = c.left;
          lastTop = c.top;
        }

        if (!moved) return;

        justDraggedUntil = Date.now() + 320;
        const centerX = lastLeft + elW / 2;
        const centerY = lastTop + elH / 2;
        const ax = centerX > vw / 2 ? 'right' : 'left';
        const ay = centerY > vh / 2 ? 'bottom' : 'top';
        const x = Math.round(Math.max(8, ax === 'right' ? vw - (lastLeft + elW) : lastLeft) * 100) / 100;
        const y = Math.round(Math.max(8, ay === 'bottom' ? vh - (lastTop + elH) : lastTop) * 100) / 100;
        const savedPos = { ax, x, ay, y };

        // Zero-Flicker moveOnly 확정: DOM을 파괴·재생성하지 않고 인플레이스 스타일만 1회 갱신
        if (root && theme) {
          const finalAnchor = getPositionStyle('', savedPos, isExpandedCard);
          await setSafeStyle(
            root,
            `${finalAnchor}pointer-events:auto;box-sizing:border-box;font-family:${theme.fontFamily};`
          );
          await setSafeAttr(root, 'x-risumusic-pos', 'custom');
        }

        const patch = isExpandedCard
          ? { miniPlayerExpandedPos: savedPos }
          : { miniPlayerCollapsedPos: savedPos };
        const updatedConfig = await storage.setConfig(patch);
        if (updatedConfig) {
          lastRenderSig = computeRenderSig(updatedConfig, lastSettingsOpen, lastThemeId, lastKeySig);
        }
      }

      function armDragWatchdog() {
        clearDragWatchdog();
        dragSession.watchdogTimer = setTimeout(() => {
          finishDrag(null).catch(() => {});
        }, 6000);
      }

      async function onBodyPointerMove(moveEv) {
        if (!dragSession.active || !dragSession.startPt) return;
        if (moveEv && typeof moveEv.buttons === 'number' && moveEv.buttons === 0) {
          await finishDrag(moveEv);
          return;
        }
        const pt = extractPointerXY(moveEv);
        if (!pt) return;
        const { dist, left, top } = clampDragCoords(pt);
        if (!dragSession.moved && dist < 6) return;
        dragSession.moved = true;
        dragSession.lastLeft = left;
        dragSession.lastTop = top;
        armDragWatchdog();
        dragSession.pendingPos = { left, top };
        flushDragPos();
      }

      async function attachDragBehavior({ rootDoc, body, root, handleEl, isExpandedCard, theme }) {
        if (!handleEl || typeof handleEl.addEventListener !== 'function') return;

        // 마운트 시점에 body pointerup / pointercancel을 미리 상시 등록해 빠른 드롭 유실 원천 차단
        let upId = null;
        let cancelId = null;
        const onGlobalEnd = async (endEv) => {
          if (!dragSession.active) return;
          await finishDrag(endEv);
        };

        if (body && typeof body.addEventListener === 'function') {
          [upId, cancelId] = await Promise.all([
            body.addEventListener('pointerup', onGlobalEnd),
            body.addEventListener('pointercancel', onGlobalEnd)
          ]);
          dragSession.upId = upId;
          dragSession.cancelId = cancelId;
        }

        activeDragCleanup = async () => {
          const removals = [];
          if (body && typeof body.removeEventListener === 'function') {
            if (dragSession.moveId !== null) {
              const mid = dragSession.moveId;
              dragSession.moveId = null;
              removals.push(body.removeEventListener('pointermove', mid).catch(() => {}));
            }
            if (upId !== null) {
              const uid = upId;
              upId = null;
              removals.push(body.removeEventListener('pointerup', uid).catch(() => {}));
            }
            if (cancelId !== null) {
              const cid = cancelId;
              cancelId = null;
              removals.push(body.removeEventListener('pointercancel', cid).catch(() => {}));
            }
          }
          dragSession.upId = null;
          dragSession.cancelId = null;
          if (removals.length > 0) await Promise.all(removals);
        };

        await handleEl.addEventListener('pointerdown', async (downEv) => {
          if (downEv && typeof downEv.button === 'number' && downEv.button !== 0) return;
          const startPt = extractPointerXY(downEv);
          if (!startPt) return;

          // PocketRisu 이벤트 누수 방어: 실제 핸들 영역 내부 클릭인지 좌표 검증
          if (!(await isEventInsideElement(handleEl, downEv))) return;

          if (dragSession.active) {
            await finishDrag(null);
          }

          dragSession.active = true;
          dragSession.moved = false;
          dragSession.body = body;
          dragSession.root = root;
          dragSession.theme = theme;
          dragSession.isExpandedCard = isExpandedCard;
          dragSession.startPt = startPt;
          dragSession.pendingPos = null;

          let rootRect = null;
          let bodyRect = null;
          try {
            [rootRect, bodyRect] = await Promise.all([
              typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null,
              body && typeof body.getBoundingClientRect === 'function' ? body.getBoundingClientRect() : null
            ]);
          } catch (_err) {
            // ignore
          }

          // getBoundingClientRect 대기 중 이미 pointerup이 들어왔으면 즉시 중단
          if (!dragSession.active) return;

          dragSession.vw =
            (bodyRect && Number(bodyRect.width) > 0 ? Number(bodyRect.width) : 0) ||
            (typeof globalThis !== 'undefined' && Number(globalThis.innerWidth) > 0 ? Number(globalThis.innerWidth) : 400);
          dragSession.vh =
            (bodyRect && Number(bodyRect.height) > 0 ? Number(bodyRect.height) : 0) ||
            (typeof globalThis !== 'undefined' && Number(globalThis.innerHeight) > 0 ? Number(globalThis.innerHeight) : 760);
          dragSession.elW = rootRect && Number(rootRect.width) > 0 ? Number(rootRect.width) : isExpandedCard ? 336 : 168;
          dragSession.elH = rootRect && Number(rootRect.height) > 0 ? Number(rootRect.height) : isExpandedCard ? 220 : 48;
          dragSession.originLeft =
            rootRect && Number.isFinite(Number(rootRect.left))
              ? Number(rootRect.left)
              : Math.max(8, startPt.x - dragSession.elW / 2);
          dragSession.originTop =
            rootRect && Number.isFinite(Number(rootRect.top))
              ? Number(rootRect.top)
              : Math.max(8, startPt.y - 20);
          dragSession.lastLeft = dragSession.originLeft;
          dragSession.lastTop = dragSession.originTop;

          armDragWatchdog();
          if (body && typeof body.addEventListener === 'function') {
            dragSession.moveId = await body.addEventListener('pointermove', onBodyPointerMove);
          }
        });
      }

      async function makeEl(rootDoc, tag, { style = '', text = null, attrs = null } = {}) {
        const el = await rootDoc.createElement(tag);
        const ops = [];
        if (attrs) {
          for (const k of Object.keys(attrs)) {
            ops.push(setSafeAttr(el, k, attrs[k]));
          }
        }
        if (style) ops.push(setSafeStyle(el, style));
        if (text !== null && text !== undefined) ops.push(setSafeText(el, text));
        if (ops.length > 0) await Promise.all(ops);
        return el;
      }

      async function makeIconSpan(rootDoc, iconName, sizePx = 20, themeId = 'spotify') {
        return makeEl(rootDoc, 'span', {
          style: getSpriteIconStyle(iconName, sizePx, themeId),
          attrs: { 'x-risumusic-icon': iconName }
        });
      }

      async function makeTouchButton(
        rootDoc,
        theme,
        {
          icon = '',
          iconSize = 20,
          label = '',
          variant = 'ghost', // 'ghost' | 'whiteCircle' | 'pill' | 'row' | 'activeRow'
          role = '',
          extraAttrs = null,
          extraStyle = '',
          labelColor = '',
          onClick
        }
      ) {
        const T = theme || THEME_PALETTES.spotify;
        let bg = T.surfaceAlt;
        let fg = T.textPrimary;
        let border = 'transparent';
        let radius = '9999px';

        if (variant === 'whiteCircle') {
          bg = T.whiteBtnBg;
          fg = T.whiteBtnText;
        } else if (variant === 'pill') {
          bg = T.surface;
          border = T.border;
        } else if (variant === 'row') {
          bg = T.surfaceAlt;
          border = T.border;
          radius = '8px';
        } else if (variant === 'activeRow') {
          bg = T.surfaceElevated;
          fg = T.accentBright;
          border = T.accentBright;
          radius = '8px';
        } else {
          bg = 'transparent';
        }

        const baseStyle = [
          'display:inline-flex',
          'align-items:center',
          'justify-content:center',
          'gap:7px',
          'min-width:44px',
          'min-height:44px',
          'padding:0 10px',
          `border-radius:${radius}`,
          `border:1px solid ${border}`,
          `background:${bg}`,
          `color:${labelColor || fg}`,
          'font-size:13px',
          'font-weight:700',
          'line-height:1.2',
          'cursor:pointer',
          'touch-action:manipulation',
          'box-sizing:border-box',
          `font-family:${T.fontFamily}`,
          extraStyle
        ]
          .filter(Boolean)
          .join(';');

        const attrs = {};
        if (role) attrs['x-risumusic-role'] = role;
        if (extraAttrs && typeof extraAttrs === 'object') {
          for (const k of Object.keys(extraAttrs)) attrs[k] = extraAttrs[k];
        }

        // Zero-IPC hover: 호스트 DOM pointerenter/pointerleave 스타일 IPC 제거 (클릭만 등록)
        const [btn, iconEl, labelEl] = await Promise.all([
          makeEl(rootDoc, 'button', {
            style: baseStyle,
            attrs: Object.keys(attrs).length ? attrs : null
          }),
          icon ? makeIconSpan(rootDoc, icon, iconSize, T.id) : null,
          label
            ? makeEl(rootDoc, 'span', {
                style: `overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:236px;color:${labelColor || fg};`,
                text: label
              })
            : null
        ]);

        const attachOps = [];
        if (iconEl) attachOps.push(btn.appendChild(iconEl));
        if (labelEl) attachOps.push(btn.appendChild(labelEl));
        if (typeof onClick === 'function' && typeof btn.addEventListener === 'function') {
          attachOps.push(btn.addEventListener('click', onClick));
        }
        if (attachOps.length > 0) await Promise.all(attachOps);

        return btn;
      }

      async function isHostSettingsOpen(rootDoc, { checkDockAttr = true } = {}) {
        try {
          if (!checkDockAttr) {
            const settingEl = await rootDoc.querySelector('.rs-setting-cont');
            return Boolean(settingEl);
          }
          const [settingEl, body] = await Promise.all([
            rootDoc.querySelector('.rs-setting-cont'),
            rootDoc.querySelector('body')
          ]);
          if (settingEl) return true;
          if (body && typeof body.getAttribute === 'function') {
            const dockHide = await body.getAttribute('x-dock-hide');
            if (dockHide === '1' || dockHide === 'true') return true;
          }
          return false;
        } catch (_err) {
          return false;
        }
      }

      async function resolveCurrentTheme(config) {
        return resolveActiveTheme(config);
      }

      async function renderImpl(nextState = null, { force = false } = {}) {
        if (nextState && typeof nextState === 'object') {
          lastViewState = { ...lastViewState, ...nextState };
        }
        if (dragSession.active) return false;

        const [rootDoc, config, auth] = await Promise.all([
          getRootDocCached(),
          storage.getConfig(),
          storage.getAuth()
        ]);
        if (!rootDoc) return false;

        const T = await resolveCurrentTheme(config);
        lastThemeId = T.id;
        const keySig = AUTO_SELECT_MODEL_IDS.map((id) => (hasProviderApiKey(auth, id) ? '1' : '0')).join('');
        lastKeySig = keySig;
        const settingsOpen = await isHostSettingsOpen(rootDoc);
        lastSettingsOpen = settingsOpen;
        const shouldShow = Boolean(config.showMiniPlayer) && !settingsOpen;
        const nextSig = computeRenderSig(config, settingsOpen, T.id, keySig);

        // Zero-Flicker 시그니처 캐싱
        if (!force && nextSig === lastRenderSig) {
          if (!shouldShow) return false;
          const alive = await rootDoc.querySelector(`[x-risumusic-root="${MINI_PLAYER_ROOT_ID}"]`);
          if (alive) return true;
        }

        mutatingDom = true;
        try {
          if (!shouldShow) {
            await removeExistingByRootAttr(rootDoc, MINI_PLAYER_ROOT_ID);
            lastRenderSig = nextSig;
            return false;
          }

          const body = await rootDoc.querySelector('body');
          if (!body) return false;

          await detachActiveDrag();
          await removeExistingByRootAttr(rootDoc, MINI_PLAYER_ROOT_ID);
          lastRenderSig = nextSig;

          const canDrag = config.miniPlayerDraggable !== false;
          const customPos = canDrag
            ? expanded
              ? config.miniPlayerExpandedPos
              : config.miniPlayerCollapsedPos
            : null;
          const anchorStyle = getPositionStyle(config.miniPlayerPosition, customPos, expanded);
          const root = await makeEl(rootDoc, 'div', {
            attrs: {
              'x-risumusic-root': MINI_PLAYER_ROOT_ID,
              'x-risumusic-expanded': expanded ? '1' : '0',
              'x-risumusic-pos': customPos ? 'custom' : config.miniPlayerPosition,
              'x-risumusic-draggable': canDrag ? '1' : '0',
              'x-risumusic-theme': T.id
            },
            style: `${anchorStyle}pointer-events:auto;box-sizing:border-box;font-family:${T.fontFamily};`
          });

          const cur = lastViewState.currentTrack;
          const trackTitle =
            (cur && cur.title) ||
            (lastViewState.connected ? 'RisuPotify 대기 중' : 'RisuPotify');

          // ---------------- 접힌 상태 ----------------
          if (!expanded) {
            const pill = await makeTouchButton(rootDoc, T, {
              icon: lastViewState.locked ? 'lock' : 'spotify',
              iconSize: 20,
              label: trackTitle,
              variant: 'pill',
              role: 'mini-expand-pill',
              labelColor: lastViewState.isPlaying ? T.accentBright : T.textPrimary,
              extraStyle: [
                'padding:0 14px',
                `background:${T.bg}`,
                `border:1px solid ${lastViewState.isPlaying ? T.accentBright : T.border}`,
                'max-width:min(240px, calc(100vw - 28px))',
                canDrag ? 'cursor:grab;touch-action:none' : ''
              ]
                .filter(Boolean)
                .join(';'),
              onClick: async () => {
                if (Date.now() < justDraggedUntil) return;
                expanded = true;
                await render();
              }
            });
            if (canDrag) {
              await attachDragBehavior({
                rootDoc,
                body,
                root,
                handleEl: pill,
                isExpandedCard: false,
                theme: T
              });
            }
            await root.appendChild(pill);
            await body.appendChild(root);
            return true;
          }

          // ---------------- 펼친 상태 ----------------
          const card = await makeEl(rootDoc, 'div', {
            attrs: { 'x-risumusic-role': 'mini-card', 'x-risumusic-theme': T.id },
            style: [
              'width:min(336px, calc(100vw - 24px))',
              `background:${T.bg}`,
              `border:1px solid ${T.border}`,
              'border-radius:14px',
              'padding:12px',
              'display:flex',
              'flex-direction:column',
              'gap:9px',
              `color:${T.textPrimary}`,
              'box-sizing:border-box'
            ].join(';')
          });

          // 상단: 드래그 핸들(로고 + 지금 재생 중인 곡) + 접기 버튼
          const head = await makeEl(rootDoc, 'div', {
            style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;'
          });
          const dragHandle = await makeEl(rootDoc, 'div', {
            attrs: { 'x-risumusic-role': 'mini-drag-handle' },
            style: `display:flex;align-items:center;gap:10px;min-width:0;flex:1;user-select:none;${canDrag ? 'cursor:grab;touch-action:none;' : ''}`
          });
          await dragHandle.appendChild(await makeIconSpan(rootDoc, 'spotify', 24, T.id));

          const infoCol = await makeEl(rootDoc, 'div', {
            style: 'display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;'
          });
          await infoCol.appendChild(
            await makeEl(rootDoc, 'div', {
              attrs: { 'x-risumusic-role': 'mini-track-title' },
              style: `font-size:14px;font-weight:800;color:${lastViewState.isPlaying ? T.accentBright : T.textPrimary};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`,
              text: trackTitle
            })
          );

          const subParts = [];
          if (cur && cur.artist) subParts.push(cur.artist);
          if (lastViewState.locked) subParts.push('곡 고정');
          if (lastViewState.nextQueuedTitle) subParts.push(`다음 곡: ${lastViewState.nextQueuedTitle}`);
          else if (lastViewState.queuedCount > 0) subParts.push(`다음 곡 +${lastViewState.queuedCount}`);
          await infoCol.appendChild(
            await makeEl(rootDoc, 'div', {
              style: `font-size:12px;color:${T.textSecondary};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`,
              text: subParts.length ? subParts.join(' · ') : (canDrag ? '상단을 끌어 위치 이동 · AI 자동 재생' : 'AI 자동 재생 또는 재생목록 선택')
            })
          );
          await dragHandle.appendChild(infoCol);
          if (canDrag) {
            await attachDragBehavior({
              rootDoc,
              body,
              root,
              handleEl: dragHandle,
              isExpandedCard: true,
              theme: T
            });
          }
          await head.appendChild(dragHandle);

          await head.appendChild(
            await makeTouchButton(rootDoc, T, {
              icon: 'chevron_down',
              iconSize: 18,
              role: 'mini-collapse-btn',
              extraStyle: 'padding:0;width:44px;',
              onClick: async () => {
                expanded = false;
                activeDrawer = '';
                await render();
              }
            })
          );
          await card.appendChild(head);

          // 1) Spotify Connect 기기 선택 바
          const hasDev = Boolean(lastViewState.preferredDeviceName);
          const devLabel = hasDev
            ? `${lastViewState.preferredDeviceName} · 기기 변경 ${activeDrawer === 'devices' ? '▲' : '▾'}`
            : `재생 기기 선택하기 ${activeDrawer === 'devices' ? '▲' : '▾'}`;
          await card.appendChild(
            await makeTouchButton(rootDoc, T, {
              icon: hasDev || activeDrawer === 'devices' ? 'connect_active' : 'connect',
              iconSize: 18,
              label: devLabel,
              variant: activeDrawer === 'devices' ? 'activeRow' : 'row',
              labelColor: hasDev || activeDrawer === 'devices' ? T.accentBright : T.textPrimary,
              role: 'mini-device-bar',
              extraStyle: `width:100%;justify-content:space-between;padding:0 12px;background:${T.surface};`,
              onClick: async () => {
                if (activeDrawer === 'devices') {
                  activeDrawer = '';
                  await render();
                } else {
                  activeDrawer = 'devices';
                  if (typeof onRefreshDevices === 'function') {
                    devicesCache = (await onRefreshDevices()) || [];
                  }
                  await render();
                }
              }
            })
          );

          // 2) AI 선곡 모델 간편 선택 바
          const activeLlmId = config.autoSelectModel || 'host';
          const activeLlmShort = getProviderLabel(activeLlmId, { short: true });
          await card.appendChild(
            await makeTouchButton(rootDoc, T, {
              icon: 'spotify_ai',
              iconSize: 18,
              label: `AI 모델: ${activeLlmShort} ${activeDrawer === 'llm' ? '▲' : '▾'}`,
              variant: activeDrawer === 'llm' ? 'activeRow' : 'row',
              labelColor: activeDrawer === 'llm' ? T.accentBright : T.textPrimary,
              role: 'mini-llm-bar',
              extraStyle: `width:100%;justify-content:space-between;padding:0 12px;background:${T.surface};`,
              onClick: async () => {
                activeDrawer = activeDrawer === 'llm' ? '' : 'llm';
                await render();
              }
            })
          );

          if (lastViewState.statusNote) {
            await card.appendChild(
              await makeEl(rootDoc, 'div', {
                attrs: { 'x-risumusic-role': 'mini-status-note' },
                style: `font-size:12px;color:${T.textSecondary};background:${T.surface};border:1px solid ${T.border};border-radius:8px;padding:7px 10px;word-break:break-word;`,
                text: lastViewState.statusNote
              })
            );
          }

          // 컨트롤 바 — 요청 순서 유지 (6개 버튼 병렬 생성):
          // 1) AI 자동 인식 및 재생 / 2) 재생·일시정지 / 3) 재생목록 / 4) 곡 고정 / 5) 제작자 스튜디오 / 6) 설정
          const [ctrlRow, ctrlButtons] = await Promise.all([
            makeEl(rootDoc, 'div', {
              style: `display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 2px;background:${T.surface};border-radius:12px;border:1px solid ${T.border};`
            }),
            Promise.all([
              makeTouchButton(rootDoc, T, {
                icon: 'spotify_ai',
                iconSize: 22,
                role: 'mini-auto-pick',
                extraStyle: 'padding:0;width:44px;',
                onClick: async () => {
                  if (typeof onAutoSelectNow === 'function') await onAutoSelectNow();
                }
              }),
              makeTouchButton(rootDoc, T, {
                icon: lastViewState.isPlaying ? 'pause_dark' : 'play_dark',
                iconSize: 20,
                variant: 'whiteCircle',
                role: 'mini-play-pause',
                extraStyle: 'padding:0;width:44px;height:44px;',
                onClick: async () => {
                  if (typeof onTogglePlayPause === 'function') await onTogglePlayPause();
                }
              }),
              makeTouchButton(rootDoc, T, {
                icon: activeDrawer === 'tracks' ? 'queue_active' : 'queue',
                iconSize: 20,
                role: 'mini-tracks-toggle',
                extraStyle: 'padding:0;width:44px;',
                onClick: async () => {
                  if (activeDrawer === 'tracks') {
                    activeDrawer = '';
                    tracksVisibleLimit = 20;
                  } else {
                    activeDrawer = 'tracks';
                    tracksVisibleLimit = 20;
                  }
                  await render();
                }
              }),
              makeTouchButton(rootDoc, T, {
                icon: lastViewState.locked ? 'lock' : 'unlock',
                iconSize: 19,
                role: 'mini-lock-toggle',
                extraStyle: 'padding:0;width:44px;',
                onClick: async () => {
                  if (typeof onToggleLock === 'function') await onToggleLock();
                }
              }),
              makeTouchButton(rootDoc, T, {
                icon: 'studio',
                iconSize: 20,
                role: 'mini-open-creator',
                extraStyle: 'padding:0;width:44px;',
                onClick: async () => {
                  if (typeof onOpenCreator === 'function') await onOpenCreator();
                  else if (typeof onOpenSettings === 'function') await onOpenSettings();
                }
              }),
              makeTouchButton(rootDoc, T, {
                icon: 'settings',
                iconSize: 19,
                role: 'mini-open-settings',
                extraStyle: 'padding:0;width:44px;',
                onClick: async () => {
                  if (typeof onOpenSettings === 'function') await onOpenSettings();
                }
              })
            ])
          ]);
          for (const b of ctrlButtons) {
            await ctrlRow.appendChild(b);
          }

          await card.appendChild(ctrlRow);

          // 재생목록 서랍 (20곡 페이지네이션 + 8개 단위 Promise.all 청크 병렬화)
          if (activeDrawer === 'tracks') {
            const listWrap = await makeEl(rootDoc, 'div', {
              attrs: { 'x-risumusic-role': 'mini-tracks-drawer' },
              style: `display:flex;flex-direction:column;gap:6px;max-height:200px;overflow-y:auto;padding:8px;background:${T.surface};border-radius:10px;border:1px solid ${T.border};`
            });
            const tracks = Array.isArray(lastViewState.catalogTracks) ? lastViewState.catalogTracks : [];
            await listWrap.appendChild(
              await makeEl(rootDoc, 'div', {
                style: `font-size:12px;font-weight:800;color:${T.textPrimary};border-bottom:2px solid ${T.accentBright};display:inline-block;padding-bottom:4px;align-self:flex-start;`,
                text: `재생목록 (${tracks.length}곡)`
              })
            );
            if (tracks.length === 0) {
              await listWrap.appendChild(
                await makeEl(rootDoc, 'div', {
                  style: `font-size:12px;color:${T.textSecondary};padding:4px 2px;`,
                  text: '등록된 곡이 없습니다. 제작자 스튜디오에서 곡을 추가해 보세요.'
                })
              );
            } else {
              const visibleTracks = tracks.slice(0, tracksVisibleLimit);
              const trackBtns = await runChunked(visibleTracks, 8, (tr) => {
                const isCur = Boolean(cur && cur.uri === tr.uri);
                return makeTouchButton(rootDoc, T, {
                  label: `${tr.title}${tr.artist ? ` · ${tr.artist}` : ''}`,
                  variant: isCur ? 'activeRow' : 'row',
                  labelColor: isCur ? T.accentBright : T.textPrimary,
                  role: 'mini-track-item',
                  extraStyle: 'width:100%;justify-content:flex-start;padding:0 12px;',
                  onClick: async () => {
                    if (typeof onSelectTrack === 'function') await onSelectTrack(tr);
                  }
                });
              });
              for (const tb of trackBtns) {
                await listWrap.appendChild(tb);
              }
              if (tracks.length > visibleTracks.length) {
                const remain = tracks.length - visibleTracks.length;
                await listWrap.appendChild(
                  await makeTouchButton(rootDoc, T, {
                    label: `더 보기 (+20곡 · 남은 ${remain}곡)`,
                    variant: 'row',
                    role: 'mini-tracks-more',
                    extraStyle: `width:100%;justify-content:center;padding:0 10px;background:${T.surfaceElevated};`,
                    onClick: async () => {
                      tracksVisibleLimit += 20;
                      await render(null, { force: true });
                    }
                  })
                );
              }
            }
            await card.appendChild(listWrap);
          }

          // Connect 기기 선택 서랍
          if (activeDrawer === 'devices') {
            const devWrap = await makeEl(rootDoc, 'div', {
              attrs: { 'x-risumusic-role': 'mini-devices-drawer' },
              style: `display:flex;flex-direction:column;gap:6px;max-height:210px;overflow-y:auto;padding:10px;background:${T.surface};border-radius:10px;border:1px solid ${T.border};`
            });
            await devWrap.appendChild(
              await makeEl(rootDoc, 'div', {
                style: `font-size:13px;font-weight:800;color:${T.textPrimary};`,
                text: 'Connect · 재생 기기 선택'
              })
            );
            await devWrap.appendChild(
              await makeTouchButton(rootDoc, T, {
                label: '↻ 기기 목록 새로고침',
                variant: 'row',
                role: 'mini-device-refresh',
                extraStyle: `width:100%;justify-content:center;padding:0 10px;background:${T.surfaceElevated};`,
                onClick: async () => {
                  if (typeof onRefreshDevices === 'function') {
                    devicesCache = (await onRefreshDevices()) || [];
                  }
                  await render(null, { force: true });
                }
              })
            );
            if (!devicesCache.length) {
              await devWrap.appendChild(
                await makeEl(rootDoc, 'div', {
                  style: `font-size:12px;color:${T.textSecondary};padding:4px 2px;line-height:1.45;`,
                  text: '다른 기기를 찾을 수 없습니다. Spotify 앱을 열어 아무 곡이나 잠깐 재생한 뒤 [새로고침]을 눌러 주세요.'
                })
              );
            } else {
              const devBtns = await runChunked(devicesCache, 8, (dev) => {
                const isPref = dev.id && dev.id === config.preferredDeviceId;
                return makeTouchButton(rootDoc, T, {
                  icon: dev.isActive || isPref ? 'connect_active' : 'connect',
                  iconSize: 16,
                  label: `${dev.name}${dev.isActive ? ' (재생 중)' : ''}`,
                  variant: isPref ? 'activeRow' : 'row',
                  labelColor: dev.isActive || isPref ? T.accentBright : T.textPrimary,
                  role: 'mini-device-item',
                  extraStyle: 'width:100%;justify-content:flex-start;padding:0 12px;',
                  onClick: async () => {
                    if (typeof onSelectDevice === 'function') await onSelectDevice(dev);
                    activeDrawer = '';
                    await render();
                  }
                });
              });
              for (const db of devBtns) {
                await devWrap.appendChild(db);
              }
            }
            await card.appendChild(devWrap);
          }

          // AI 선곡 모델 간편 선택 서랍
          if (activeDrawer === 'llm') {
            const llmWrap = await makeEl(rootDoc, 'div', {
              attrs: { 'x-risumusic-role': 'mini-llm-drawer' },
              style: `display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;padding:10px;background:${T.surface};border-radius:10px;border:1px solid ${T.border};`
            });
            await llmWrap.appendChild(
              await makeEl(rootDoc, 'div', {
                style: `font-size:13px;font-weight:800;color:${T.textPrimary};border-bottom:2px solid ${T.accentBright};display:inline-block;padding-bottom:4px;align-self:flex-start;`,
                text: 'AI 자동 선곡 모델 빠른 선택'
              })
            );
            const llmBtns = await runChunked(AUTO_SELECT_MODEL_IDS, 8, (pid) => {
              const meta = getProviderMeta(pid);
              const isCur = pid === activeLlmId;
              const rankTag =
                pid === 'gemini_decision' || pid === 'openrouter_gemini_decision'
                  ? ' ★1순위'
                  : pid === 'openrouter_jev'
                    ? ' (대안)'
                    : pid === 'host'
                      ? ' (무키 기본)'
                      : '';
              const keyNote = meta.isExternal
                ? hasProviderApiKey(auth, pid)
                  ? ' · 키 있음'
                  : ' · 키 미설정'
                : '';
              return makeTouchButton(rootDoc, T, {
                label: `${isCur ? '✓ ' : ''}${meta.shortLabel}${rankTag}${keyNote}`,
                variant: isCur ? 'activeRow' : 'row',
                labelColor: isCur ? T.accentBright : T.textPrimary,
                role: 'mini-llm-item',
                extraAttrs: { 'x-risumusic-llm': pid },
                extraStyle: 'width:100%;justify-content:flex-start;padding:0 12px;',
                onClick: async () => {
                  if (typeof onSelectLlmModel === 'function') {
                    await onSelectLlmModel(pid);
                  } else {
                    await storage.setConfig({ autoSelectModel: pid });
                  }
                  activeDrawer = '';
                  await render();
                }
              });
            });
            for (const lb of llmBtns) {
              await llmWrap.appendChild(lb);
            }
            await llmWrap.appendChild(
              await makeTouchButton(rootDoc, T, {
                label: '고급 설정에서 모델·키 관리 →',
                variant: 'row',
                role: 'mini-llm-open-advanced',
                extraStyle: `width:100%;justify-content:center;padding:0 10px;background:${T.surfaceElevated};`,
                onClick: async () => {
                  activeDrawer = '';
                  if (typeof onOpenAdvanced === 'function') await onOpenAdvanced();
                  else if (typeof onOpenSettings === 'function') await onOpenSettings();
                }
              })
            );
            await card.appendChild(llmWrap);
          }

          await root.appendChild(card);
          await body.appendChild(root);
          return true;
        } finally {
          mutatingDom = false;
        }
      }

      async function render(nextState = null, opts = {}) {
        const task = renderQueue.then(() => renderImpl(nextState, opts));
        renderQueue = task.catch(() => {});
        return task;
      }

      async function refreshSettingsVisibility({ checkDockAttr = true } = {}) {
        if (mutatingDom || dragSession.active) return false;
        const config = await storage.getConfig();
        if (!config.showMiniPlayer && !lastSettingsOpen) {
          return false;
        }
        const rootDoc = await getRootDocCached();
        if (!rootDoc) return false;
        const settingsOpenNow = await isHostSettingsOpen(rootDoc, { checkDockAttr });
        const curTheme = await resolveCurrentTheme(config);
        if (settingsOpenNow !== lastSettingsOpen || curTheme.id !== lastThemeId) {
          await render();
          return true;
        }
        return false;
      }

      async function showToast(title, subtitle = '', durationMs = 2500) {
        const config = await storage.getConfig();
        if (!config.showToast) return false;
        const rootDoc = await getRootDocCached();
        if (!rootDoc) return false;
        const body = await rootDoc.querySelector('body');
        if (!body) return false;
        const T = await resolveCurrentTheme(config);

        if (toastTimer) {
          clearTimeout(toastTimer);
          toastTimer = null;
        }
        await removeExistingByRootAttr(rootDoc, TOAST_ROOT_ID);

        const toast = await makeEl(rootDoc, 'div', {
          attrs: { 'x-risumusic-root': TOAST_ROOT_ID, 'x-risumusic-theme': T.id },
          style: [
            'position:fixed',
            'top:16px',
            'right:14px',
            'z-index:99920',
            'max-width:min(310px, calc(100vw - 28px))',
            `background:${T.surface}`,
            `border:1px solid ${T.accentBright}`,
            'border-radius:12px',
            'padding:10px 14px',
            'display:flex',
            'align-items:center',
            'gap:10px',
            'pointer-events:none',
            'box-sizing:border-box',
            `font-family:${T.fontFamily}`
          ].join(';')
        });
        await toast.appendChild(await makeIconSpan(rootDoc, 'spotify', 22, T.id));
        const txtBox = await makeEl(rootDoc, 'div', {
          style: 'display:flex;flex-direction:column;gap:2px;min-width:0;'
        });
        await txtBox.appendChild(
          await makeEl(rootDoc, 'div', {
            style: `font-size:13px;font-weight:800;color:${T.accentBright};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`,
            text: title
          })
        );
        if (subtitle) {
          await txtBox.appendChild(
            await makeEl(rootDoc, 'div', {
              style: `font-size:11.5px;color:${T.textSecondary};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`,
              text: subtitle
            })
          );
        }
        await toast.appendChild(txtBox);
        await body.appendChild(toast);

        toastTimer = setTimeout(() => {
          toastTimer = null;
          removeExistingByRootAttr(rootDoc, TOAST_ROOT_ID).catch(() => {});
        }, Math.max(800, Number(durationMs) || 2500));
        return true;
      }

      async function destroy() {
        await detachActiveDrag();
        if (toastTimer) {
          clearTimeout(toastTimer);
          toastTimer = null;
        }
        lastRenderSig = '';
        mutatingDom = true;
        try {
          const rootDoc = cachedRootDoc || (await hostAdapter.getRootDocument());
          cachedRootDoc = null;
          if (rootDoc) {
            await removeExistingByRootAttr(rootDoc, MINI_PLAYER_ROOT_ID);
            await removeExistingByRootAttr(rootDoc, TOAST_ROOT_ID);
          }
        } finally {
          mutatingDom = false;
        }
      }

      return {
        render,
        refreshSettingsVisibility,
        showToast,
        destroy,
        isMutatingDom: () => mutatingDom,
        isDragging: () => Boolean(dragSession.active),
        isHostSettingsVisible: () => Boolean(lastSettingsOpen),
        openDevicesDrawer: async (statusMsg = '') => {
          expanded = true;
          activeDrawer = 'devices';
          if (typeof onRefreshDevices === 'function') {
            devicesCache = (await onRefreshDevices()) || [];
          }
          await render({ statusNote: statusMsg }, { force: true });
        },
        setExpanded: async (nextVal) => {
          expanded = Boolean(nextVal);
          if (!expanded) activeDrawer = '';
          await render();
        },
        isExpanded: () => expanded
      };
    }

    module.exports = {
      createMiniPlayer,
      MINI_PLAYER_ROOT_ID,
      TOAST_ROOT_ID
    };

  };
  __modules["ui/onboarding-wizard.js"] = function (require, module, exports) {
    'use strict';

    const { BRAND_META, PLUGIN_META, SPOTIFY_CONSTANTS } = require('../meta.js');
    const { BRAND_LOGO_DATA_URI } = require('./brand-assets.js');
    const {
      resolveActiveTheme,
      buildThemedLogoSvg
    } = require('../core/theme-sync.js');
    const { hasProviderApiKey } = require('../engine/llm-client.js');
    const {
      escapeHtml,
      copyTextReliable,
      openExternalWithFallback,
      getModalStylesheet,
      ensureModalStylesheet
    } = require('./dom-helpers.js');

    /**
     * 비개발자 · 초심자 최우선 3단계 간편 설치 마법사 (v0.1.3)
     * - RisuAI 샌드박스 iframe에서 팝업 차단 시에도 막히지 않도록 모든 외부 주소에
     *   [열기(차단 시 자동 복사)] + [상시 보이는 주소 칸] + [주소 복사] 버튼 3종 제공
     */
    function createOnboardingWizard({
      hostAdapter,
      storage,
      spotifyAuth,
      spotifyConnect,
      diagnostics = null,
      getDocument = () => (typeof document !== 'undefined' ? document : null),
      onAuthChanged = null,
      onComplete = null,
      onOpenChange = null
    }) {
      let currentStep = 1;
      let lastAuthUrl = '';
      let cachedDevices = [];
      let selectedDeviceId = '';
      let lastTestTrack = '';
      let diagOpen = false;
      let modalOpen = false;

      function formatErr(err, fallback) {
        if (diagnostics) {
          return diagnostics.formatErrorForUser(err, fallback);
        }
        return (err && err.message) || fallback;
      }

      function refreshLogBox(doc, hostLabel = '') {
        const pre = doc.getElementById('rm-wiz-log-box');
        if (pre && diagnostics) {
          pre.textContent = diagnostics.formatReportText({
            version: PLUGIN_META.version,
            hostLabel
          });
        }
      }

      function setBanner(doc, type, message) {
        const el = doc.getElementById('rm-wizard-banner');
        if (!el) return;
        if (!message) {
          el.className = 'rm-banner';
          el.textContent = '';
          return;
        }
        el.className = `rm-banner show ${type || 'ok'}`;
        el.textContent = String(message);
      }

      async function close() {
        modalOpen = false;
        if (typeof onOpenChange === 'function') onOpenChange(false);
        await hostAdapter.hideContainer();
      }

      async function open(initialStep = 1, bannerMsg = null) {
        currentStep = initialStep;
        modalOpen = true;
        if (typeof onOpenChange === 'function') onOpenChange(true);
        await render(bannerMsg);
        await hostAdapter.showContainer('fullscreen');
      }

      async function ensureAuthUrlPrepared(conn) {
        if (!conn.hasClientId) return '';
        if (lastAuthUrl && conn.hasPendingPkce) return lastAuthUrl;
        try {
          const req = await spotifyAuth.createAuthorizationRequest({
            includePlaylistScopes: true
          });
          lastAuthUrl = req.authUrl;
          return lastAuthUrl;
        } catch (_err) {
          return '';
        }
      }

      async function render(initialBanner = null) {
        const doc = getDocument();
        if (!doc || !doc.body) return false;

        const config = await storage.getConfig();
        const auth = await storage.getAuth();
        let conn = await spotifyAuth.getConnectionStatus();
        if (!selectedDeviceId && config.preferredDeviceId) {
          selectedDeviceId = config.preferredDeviceId;
        }

        const activeRedirectUri =
          auth.spotify.redirectUri || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI;

        if (currentStep === 2 && conn.hasClientId && !conn.connected) {
          await ensureAuthUrlPrepared(conn);
          conn = await spotifyAuth.getConnectionStatus();
        }

        const stepClass = (stepNum) =>
          stepNum === currentStep
            ? 'rm-step active'
            : stepNum < currentStep
              ? 'rm-step done'
              : 'rm-step';

        let bodyHtml = '';
        if (currentStep === 1) {
          bodyHtml = `
            <section class="rm-card">
              <h2>1단계 — Spotify 연결 열쇠(Client ID) 만들기 (1분)</h2>
              <p class="rm-sub">아래 순서대로 따라 하면 코딩을 전혀 몰라도 바로 연결할 수 있습니다. (무료)</p>

              <div class="rm-field">
                <label for="rm-wiz-dashboard-url">1. Spotify 개발자 페이지 주소</label>
                <div class="rm-hint">RisuAI 보안 설정 때문에 버튼으로 새 창이 안 열릴 수 있습니다. 안 열리면 자동으로 주소가 복사되니 브라우저 새 탭에 붙여넣어 열어 주세요.</div>
                <input id="rm-wiz-dashboard-url" class="rm-input" type="text" readonly value="${escapeHtml(SPOTIFY_CONSTANTS.DEVELOPER_DASHBOARD_URL)}">
                <div class="rm-row">
                  <button type="button" class="rm-btn primary" id="rm-wiz-open-dashboard">개발자 페이지 열기 ↗</button>
                  <button type="button" class="rm-btn" id="rm-wiz-copy-dashboard">주소 복사</button>
                </div>
              </div>

              <div class="rm-guide">
                <ol>
                  <li>위 페이지에 Spotify 계정으로 로그인한 뒤 <b>Create app</b>을 누르세요.<br>(App name · App description은 아무 이름이나 적고, 아래 체크박스에서 <b>Web API</b>를 체크하세요.)</li>
                  <li>같은 화면의 <b>Redirect URIs</b> 칸에 아래 고정 주소를 <b>[주소 복사]</b>로 복사해 그대로 붙여넣고 <b>Add</b> → 맨 아래 <b>Save</b>를 누르세요.</li>
                  <li>만들어진 앱의 <b>Settings</b>에서 <b>Client ID</b>를 복사해 맨 아래 입력칸에 붙여넣으세요.</li>
                </ol>
              </div>

              <div class="rm-field">
                <label for="rm-wiz-fixed-redirect">Spotify 설정에 붙여넣을 고정 주소 (수정할 필요 없음)</label>
                <input id="rm-wiz-fixed-redirect" class="rm-input" type="text" readonly value="${escapeHtml(activeRedirectUri)}">
                <div class="rm-row">
                  <button type="button" class="rm-btn" id="rm-wiz-copy-redirect">고정 주소 복사</button>
                </div>
              </div>

              <div class="rm-field">
                <label for="rm-wiz-client-id">2. 복사한 Client ID 붙여넣기</label>
                <input id="rm-wiz-client-id" class="rm-input" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(auth.spotify.clientId || '')}" placeholder="여기에 32자리 Client ID를 붙여넣으세요">
              </div>

              <div class="rm-row-between">
                <button type="button" class="rm-btn ghost" id="rm-wiz-skip">나중에 설정하기</button>
                <button type="button" class="rm-btn primary" id="rm-wiz-step1-next">다음 단계로 →</button>
              </div>
            </section>
          `;
        } else if (currentStep === 2) {
          const devicesHtml =
            cachedDevices.length === 0
              ? `<div class="rm-hint">PC나 스마트폰에서 Spotify 앱(또는 웹)을 켜고 아무 노래나 1초만 틀어 둔 뒤 <b>내 기기 찾기</b>를 눌러 주세요.</div>`
              : cachedDevices
                  .map((dev) => {
                    const isSel = dev.id && dev.id === selectedDeviceId;
                    return `<button type="button" class="rm-btn full ${isSel ? 'active' : ''}" data-rm-device-id="${escapeHtml(dev.id)}" data-rm-device-name="${escapeHtml(dev.name)}">${dev.isActive ? '● ' : '○ '}${escapeHtml(dev.name)} (${escapeHtml(dev.type)})${isSel ? ' [선택됨]' : ''}</button>`;
                  })
                  .join('');

          bodyHtml = `
            <section class="rm-card">
              <h2>2단계 — Spotify 계정 로그인 연결</h2>
              <div class="rm-status-pill ${conn.connected ? 'connected' : ''}">
                ${conn.connected ? `● Spotify 연결 완료! (${escapeHtml(conn.maskedClientId)})` : '○ 아래 버튼으로 Spotify 로그인 페이지를 열어 주세요.'}
              </div>

              <div class="rm-field">
                <label for="rm-wiz-auth-url">1. Spotify 로그인 주소 (새 창이 안 열리면 바로 복사해 브라우저에 붙여넣으세요)</label>
                <input id="rm-wiz-auth-url" class="rm-input" type="text" readonly value="${escapeHtml(lastAuthUrl)}">
                <div class="rm-row">
                  <button type="button" class="rm-btn primary" id="rm-wiz-open-link">로그인 페이지 열기 ↗</button>
                  <button type="button" class="rm-btn" id="rm-wiz-copy-url">로그인 주소 복사</button>
                  <button type="button" class="rm-btn ghost" id="rm-wiz-gen-auth">새 링크 만들기</button>
                </div>
              </div>

              <div class="rm-guide">
                <ol>
                  <li>위 주소를 브라우저에서 열어 Spotify 로그인 후 <b>동의(Agree)</b>를 누르세요.</li>
                  <li>브라우저에 <b>"사이트에 연결할 수 없음"</b> 화면이 뜨면 <b>정상입니다!</b></li>
                  <li>그 화면 맨 위 <b>주소창의 인터넷 주소 전체</b>를 복사해서 아래 칸에 붙여넣고 <b>[Spotify 연결하기]</b>를 누르세요.</li>
                </ol>
              </div>

              <div class="rm-field">
                <label for="rm-wiz-callback">2. 이동된 브라우저 주소 붙여넣기</label>
                <textarea id="rm-wiz-callback" class="rm-textarea" placeholder="http://127.0.0.1:8888/callback?code=... 로 시작하는 주소 전체를 붙여넣으세요"></textarea>
              </div>

              <button type="button" class="rm-btn primary full" id="rm-wiz-exchange">Spotify 연결하기</button>
            </section>

            <section class="rm-card">
              <h2>내 기기 찾기 &amp; 1곡 소리 테스트</h2>
              <div class="rm-row">
                <button type="button" class="rm-btn primary" id="rm-wiz-refresh-devices">내 기기 찾기 ↻</button>
                <button type="button" class="rm-btn" id="rm-wiz-open-spotify">Spotify 열기 ↗</button>
                <button type="button" class="rm-btn ghost" id="rm-wiz-copy-spotify">Spotify 주소 복사</button>
              </div>
              <input id="rm-wiz-spotify-url" class="rm-input" type="text" readonly value="${escapeHtml(SPOTIFY_CONSTANTS.WEB_PLAYER_URL)}">
              <div class="rm-device-list" id="rm-wiz-device-list">${devicesHtml}</div>
              <div class="rm-field">
                <label for="rm-wiz-test-track">테스트할 노래의 Spotify 공유 링크 (선택)</label>
                <input id="rm-wiz-test-track" class="rm-input" type="text" value="${escapeHtml(lastTestTrack)}" placeholder="https://open.spotify.com/track/... 링크를 붙여넣어 보세요">
              </div>
              <div class="rm-row">
                <button type="button" class="rm-btn primary" id="rm-wiz-test-play">▶ 테스트 재생</button>
                <button type="button" class="rm-btn" id="rm-wiz-test-pause">⏸ 일시정지</button>
              </div>
              <div class="rm-row-between">
                <button type="button" class="rm-btn ghost" id="rm-wiz-step2-prev">← 이전 단계</button>
                <button type="button" class="rm-btn primary" id="rm-wiz-step2-next">다음 단계 (마무리) →</button>
              </div>
            </section>

            <details class="rm-details" id="rm-wiz-diag-details" ${diagOpen ? 'open' : ''}>
              <summary>오류 코드 · 진단 로그 보기 (문제 발생 시 복사)</summary>
              <div class="rm-details-body">
                <pre class="rm-log-box" id="rm-wiz-log-box">${escapeHtml(diagnostics ? diagnostics.formatReportText({ version: PLUGIN_META.version }) : '(로그 없음)')}</pre>
                <div class="rm-row">
                  <button type="button" class="rm-btn" id="rm-wiz-copy-log">진단 로그 복사 (비밀키 제외)</button>
                  <button type="button" class="rm-btn ghost" id="rm-wiz-clear-log">로그 비우기</button>
                </div>
              </div>
            </details>
          `;
        } else {
          const hasGeminiKey = hasProviderApiKey(auth, 'gemini_decision');
          const hasOrKey = hasProviderApiKey(auth, 'openrouter_gemini_decision');
          const isGeminiDec = config.autoSelectModel === 'gemini_decision';
          const isOrGeminiDec = config.autoSelectModel === 'openrouter_gemini_decision';
          const isJev = config.autoSelectModel === 'openrouter_jev';
          const isOrDecision = isOrGeminiDec || isJev;
          const isHost = config.autoSelectModel === 'host';
          bodyHtml = `
            <section class="rm-card">
              <h2>3단계 — 취향에 맞게 고르고 마무리</h2>
              <div class="rm-field">
                <label>대화 중 자동 선곡 모델 (권장 순위)</label>
                <div class="rm-hint">
                  <strong>1순위 추천: Gemini Decision 2</strong> (AIS 무료 티어 · OpenRouter 지원, 출력 토큰 0 · 120~170ms · 환각 0%) ·
                  <strong>대안: OpenRouter · Jev</strong> ·
                  <strong>무키 기본: 내장 보조 모델</strong> (별도 API 키 없이 바로 시작)
                </div>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${isGeminiDec ? 'active' : ''}" data-rm-auto-model="gemini_decision">★ AIS · Gemini Decision 2 (1순위 · 무료 티어)</button>
                  <button type="button" class="rm-btn ${isOrGeminiDec ? 'active' : ''}" data-rm-auto-model="openrouter_gemini_decision">★ OR · Gemini Decision 2 (1순위 · OpenRouter)</button>
                  <button type="button" class="rm-btn ${isJev ? 'active' : ''}" data-rm-auto-model="openrouter_jev">OpenRouter · Jev (대안 · 선곡 전용)</button>
                  <button type="button" class="rm-btn ${isHost ? 'active' : ''}" data-rm-auto-model="host">내장 보조 모델 (키 없이 시작 · 기본)</button>
                  <button type="button" class="rm-btn ${config.autoSelectModel === 'main' ? 'active' : ''}" data-rm-auto-model="main">메인 모델 (내부 BGM 태그)</button>
                  <button type="button" class="rm-btn ${config.autoSelectModel === 'manual' ? 'active' : ''}" data-rm-auto-model="manual">직접 선곡만 사용</button>
                </div>
                ${isGeminiDec ? `
                  <div class="rm-guide" style="margin-top:6px;">
                    <div><strong>Gemini Decision 2는 대화 중 자동 선곡 전용 모델입니다.</strong> Google AI Studio 키만 입력하면 초고속(120~170ms)·출력 토큰 0으로 선곡합니다. 제작자 스튜디오의 AI 곡 추천·자동 태그는 내장 보조 모델을 그대로 사용합니다.</div>
                    <div class="rm-field" style="margin-top:8px;">
                      <label for="rm-wiz-gemini-key">Google AI Studio API 키 (${hasGeminiKey ? '현재 저장됨 · 변경할 때만 입력' : '미설정 — 입력 후 저장'})</label>
                      <input id="rm-wiz-gemini-key" class="rm-input" type="password" autocomplete="off" value="" placeholder="AIza...">
                    </div>
                    <div class="rm-row" style="margin-top:6px;">
                      <button type="button" class="rm-btn primary" id="rm-wiz-save-gemini-key">Google AI Studio 키 저장</button>
                    </div>
                  </div>
                ` : ''}
                ${isOrDecision ? `
                  <div class="rm-guide" style="margin-top:6px;">
                    <div><strong>${isOrGeminiDec ? 'OpenRouter · Gemini Decision 2' : 'OpenRouter · Jev'}는 대화 중 자동 선곡 전용 모델입니다.</strong> 제작자 스튜디오의 AI 곡 추천·자동 태그는 내장 보조 모델을 그대로 사용합니다.</div>
                    <div class="rm-field" style="margin-top:8px;">
                      <label for="rm-wiz-or-key">OpenRouter API 키 (${hasOrKey ? '현재 저장됨 · 변경할 때만 입력' : '미설정 — 입력 후 저장'})</label>
                      <input id="rm-wiz-or-key" class="rm-input" type="password" autocomplete="off" value="" placeholder="sk-or-v1-...">
                    </div>
                    <div class="rm-row" style="margin-top:6px;">
                      <button type="button" class="rm-btn primary" id="rm-wiz-save-or-key">OpenRouter 키 저장</button>
                    </div>
                  </div>
                ` : ''}
              </div>

              <div class="rm-field">
                <label>미니 플레이어 위치</label>
                <div class="rm-hint">채팅 입력창이나 다른 플러그인 버튼과 안 겹치는 자리를 골라 주세요.</div>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${config.miniPlayerPosition === 'bottom-right' ? 'active' : ''}" data-rm-pos="bottom-right">오른쪽 아래 (추천)</button>
                  <button type="button" class="rm-btn ${config.miniPlayerPosition === 'bottom-left' ? 'active' : ''}" data-rm-pos="bottom-left">왼쪽 아래</button>
                  <button type="button" class="rm-btn ${config.miniPlayerPosition === 'top-right' ? 'active' : ''}" data-rm-pos="top-right">오른쪽 위</button>
                </div>
              </div>

              <div class="rm-field">
                <label>사용 중인 앱 선택</label>
                <div class="rm-notice-warn">${escapeHtml(PLUGIN_META.noticeUnsupportedForks)}</div>
                <div class="rm-row">
                  <button type="button" class="rm-btn ${config.hostOverride === 'auto' ? 'active' : ''}" data-rm-host="auto">자동 인식 (추천)</button>
                  <button type="button" class="rm-btn ${config.hostOverride === 'risuai' ? 'active' : ''}" data-rm-host="risuai">공식 RisuAI</button>
                  <button type="button" class="rm-btn ${config.hostOverride === 'pocketrisu' ? 'active' : ''}" data-rm-host="pocketrisu">PocketRisu</button>
                </div>
              </div>

              <div class="rm-row-between">
                <button type="button" class="rm-btn ghost" id="rm-wiz-step3-prev">← 이전 단계</button>
                <button type="button" class="rm-btn primary" id="rm-wiz-finish">완료하고 시작하기 ✓</button>
              </div>
            </section>
          `;
        }

        const activeTheme = resolveActiveTheme(config);
        const styleMounted = ensureModalStylesheet(doc, activeTheme);
        const shellHtml = `
          <div class="rm-app" id="rm-wizard-root" data-rm-view="wizard" data-rm-step="${currentStep}" data-rm-theme="${escapeHtml(activeTheme.id)}">
            <div class="rm-shell">
              <header class="rm-top">
                <div class="rm-brand">
                  <div class="rm-crest">${buildThemedLogoSvg(activeTheme, 30)}</div>
                  <div>
                    <h1 id="rm-wiz-heading">${escapeHtml(PLUGIN_META.displayName)} 간편 시작 (${currentStep}/3)</h1>
                    <p><img class="rm-brand-mark" src="${BRAND_LOGO_DATA_URI}" width="18" height="18" alt="MiroseV" style="vertical-align:-4px;margin-right:6px;">v${escapeHtml(PLUGIN_META.version)} by ${escapeHtml(BRAND_META.brand)} · 공식 RisuAI / PocketRisu 전용</p>
                  </div>
                </div>
                <button type="button" class="rm-btn ghost" id="rm-wiz-close">닫기 ✕</button>
              </header>

              <div class="rm-steps" id="rm-wiz-steps">
                <div class="${stepClass(1)}">1. 열쇠 준비</div>
                <div class="${stepClass(2)}">2. 로그인 · 테스트</div>
                <div class="${stepClass(3)}">3. 마무리</div>
              </div>

              <div id="rm-wizard-banner" class="rm-banner"></div>
              <div id="rm-wizard-body">${bodyHtml}</div>
              <footer class="rm-card" id="rm-wiz-brand-footer">
                <div class="rm-brand-head">
                  <img class="rm-brand-mark" src="${BRAND_LOGO_DATA_URI}" width="18" height="18" alt="MiroseV">
                  <span class="rm-hint"><strong>${escapeHtml(PLUGIN_META.headerDisplayName)}</strong> · 공식 RisuAI · PocketRisu 전용</span>
                </div>
                <div class="rm-brand-link-row">
                  <input id="rm-wiz-repo-url" class="rm-input rm-brand-url" type="text" readonly value="${escapeHtml(BRAND_META.repoUrl)}">
                  <button type="button" class="rm-btn ghost" id="rm-wiz-open-repo">GitHub 열기 ↗</button>
                  <button type="button" class="rm-btn ghost" id="rm-wiz-copy-repo">주소 복사</button>
                </div>
              </footer>
            </div>
          </div>`;

        const existingRoot = typeof doc.getElementById === 'function' ? doc.getElementById('rm-wizard-root') : null;
        if (existingRoot && styleMounted) {
          existingRoot.setAttribute('data-rm-step', String(currentStep));
          existingRoot.setAttribute('data-rm-theme', activeTheme.id);
          const heading = doc.getElementById('rm-wiz-heading');
          if (heading) heading.textContent = `${PLUGIN_META.displayName} 간편 시작 (${currentStep}/3)`;
          const stepsEl = doc.getElementById('rm-wiz-steps');
          if (stepsEl) {
            stepsEl.innerHTML = `<div class="${stepClass(1)}">1. 열쇠 준비</div><div class="${stepClass(2)}">2. 로그인 · 테스트</div><div class="${stepClass(3)}">3. 마무리</div>`;
          }
          const bodySlot = doc.getElementById('rm-wizard-body');
          if (bodySlot) {
            bodySlot.innerHTML = bodyHtml;
          } else {
            doc.body.innerHTML = shellHtml;
          }
        } else {
          doc.body.innerHTML = styleMounted ? shellHtml : `${getModalStylesheet(activeTheme)}${shellHtml}`;
        }

        if (initialBanner) {
          setBanner(doc, initialBanner.type, initialBanner.message);
        }

        bindEvents(doc, activeRedirectUri);
        return true;
      }

      function bindEvents(doc, activeRedirectUri) {
        const byId = (id) => doc.getElementById(id);

        const closeBtn = byId('rm-wiz-close');
        if (closeBtn) closeBtn.onclick = () => close();

        const wizOpenRepoBtn = byId('rm-wiz-open-repo');
        if (wizOpenRepoBtn) {
          wizOpenRepoBtn.onclick = async () => {
            const res = await openExternalWithFallback(hostAdapter.getApi(), BRAND_META.repoUrl, {
              selectEl: byId('rm-wiz-repo-url'),
              docRef: doc,
              label: 'RisuPotify GitHub 저장소'
            });
            setBanner(doc, res.type, res.message);
          };
        }

        const wizCopyRepoBtn = byId('rm-wiz-copy-repo');
        if (wizCopyRepoBtn) {
          wizCopyRepoBtn.onclick = async () => {
            const ok = await copyTextReliable(BRAND_META.repoUrl, byId('rm-wiz-repo-url'), doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? `GitHub 저장소 주소(${BRAND_META.repoUrl})를 복사했습니다.`
                : '자동 복사가 제한된 환경입니다. 주소 칸을 길게 눌러 직접 복사해 주세요.'
            );
          };
        }

        if (currentStep === 1) {
          const openDashBtn = byId('rm-wiz-open-dashboard');
          if (openDashBtn) {
            openDashBtn.onclick = async () => {
              const res = await openExternalWithFallback(
                hostAdapter.getApi(),
                SPOTIFY_CONSTANTS.DEVELOPER_DASHBOARD_URL,
                {
                  selectEl: byId('rm-wiz-dashboard-url'),
                  docRef: doc,
                  label: 'Spotify 개발자 페이지'
                }
              );
              setBanner(doc, res.type, res.message);
            };
          }

          const copyDashBtn = byId('rm-wiz-copy-dashboard');
          if (copyDashBtn) {
            copyDashBtn.onclick = async () => {
              const ok = await copyTextReliable(
                SPOTIFY_CONSTANTS.DEVELOPER_DASHBOARD_URL,
                byId('rm-wiz-dashboard-url'),
                doc
              );
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok
                  ? 'Spotify 개발자 페이지 주소를 복사했습니다! 브라우저 새 탭 주소창에 붙여넣어 열어 주세요.'
                  : '자동 복사가 제한된 환경입니다. 위 주소 칸을 길게 눌러 직접 복사해 주세요.'
              );
            };
          }

          const copyRedirectBtn = byId('rm-wiz-copy-redirect');
          if (copyRedirectBtn) {
            copyRedirectBtn.onclick = async () => {
              const ok = await copyTextReliable(
                activeRedirectUri,
                byId('rm-wiz-fixed-redirect'),
                doc
              );
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok
                  ? `고정 주소(${activeRedirectUri})를 복사했습니다. Spotify 앱 만들기 화면의 Redirect URIs 칸에 그대로 붙여넣으세요!`
                  : `자동 복사가 제한된 환경입니다. 위 고정 주소 칸을 길게 눌러 직접 복사해 주세요.`
              );
            };
          }

          const skipBtn = byId('rm-wiz-skip');
          if (skipBtn) {
            skipBtn.onclick = async () => {
              await storage.setConfig({ onboardingCompleted: true });
              if (typeof onComplete === 'function') await onComplete();
              else await close();
            };
          }

          const nextBtn = byId('rm-wiz-step1-next');
          if (nextBtn) {
            nextBtn.onclick = async () => {
              try {
                const clientId = byId('rm-wiz-client-id')?.value || '';
                await spotifyAuth.saveClientSettings({
                  clientId,
                  redirectUri: activeRedirectUri
                });
                lastAuthUrl = '';
                currentStep = 2;
                await render({
                  type: 'ok',
                  message: 'Client ID를 저장했습니다! 이제 [로그인 페이지 열기 ↗] 또는 [로그인 주소 복사]로 브라우저에서 로그인해 주세요.'
                });
              } catch (err) {
                setBanner(doc, 'error', err && err.message ? err.message : '설정을 저장할 수 없습니다.');
              }
            };
          }
          return;
        }

        if (currentStep === 2) {
          const openAuthBtn = byId('rm-wiz-open-link');
          if (openAuthBtn) {
            openAuthBtn.onclick = async () => {
              const urlInput = byId('rm-wiz-auth-url');
              const urlVal = (urlInput && urlInput.value) || lastAuthUrl;
              const res = await openExternalWithFallback(hostAdapter.getApi(), urlVal, {
                selectEl: urlInput,
                docRef: doc,
                label: 'Spotify 로그인 페이지'
              });
              setBanner(doc, res.type, res.message);
            };
          }

          const genBtn = byId('rm-wiz-gen-auth');
          if (genBtn) {
            genBtn.onclick = async () => {
              try {
                const req = await spotifyAuth.createAuthorizationRequest({ includePlaylistScopes: true });
                lastAuthUrl = req.authUrl;
                const urlInput = byId('rm-wiz-auth-url');
                if (urlInput) urlInput.value = req.authUrl;
                setBanner(
                  doc,
                  'ok',
                  '새 로그인 링크를 만들었습니다. [로그인 페이지 열기 ↗] 또는 [로그인 주소 복사]를 눌러 진행해 주세요.'
                );
              } catch (err) {
                setBanner(doc, 'error', err && err.message ? err.message : '로그인 링크 생성 실패');
              }
            };
          }

          const copyBtn = byId('rm-wiz-copy-url');
          if (copyBtn) {
            copyBtn.onclick = async () => {
              const urlInput = byId('rm-wiz-auth-url');
              const val = (urlInput && urlInput.value) || lastAuthUrl;
              if (!val) {
                setBanner(doc, 'warn', '로그인 링크가 아직 없습니다. [새 링크 만들기]를 눌러 주세요.');
                return;
              }
              const ok = await copyTextReliable(val, urlInput, doc);
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok
                  ? '로그인 주소를 복사했습니다! 브라우저 새 탭 주소창에 붙여넣어 열어 주세요.'
                  : '자동 복사가 제한된 환경입니다. 위 주소 칸을 길게 눌러 직접 복사해 주세요.'
              );
            };
          }

          const exchangeBtn = byId('rm-wiz-exchange');
          if (exchangeBtn) {
            exchangeBtn.onclick = async () => {
              try {
                const raw = byId('rm-wiz-callback')?.value || '';
                await spotifyAuth.exchangeCodeForToken(raw);
                if (diagnostics) {
                  diagnostics.record('INFO', { code: 'AUTH_CONNECTED', source: 'wizard', message: 'Spotify PKCE 연결 완료' });
                }
                if (typeof onAuthChanged === 'function') await onAuthChanged();
                await render({
                  type: 'ok',
                  message: 'Spotify 연결에 성공했습니다! 아래 [내 기기 찾기 ↻]를 눌러 소리가 잘 나오는지 테스트해 보세요.'
                });
              } catch (err) {
                if (diagnostics) diagnostics.recordError('wizard', err);
                setBanner(doc, 'error', formatErr(err, '연결에 실패했습니다. 이동된 주소 전체를 다시 복사해 보세요.'));
                refreshLogBox(doc);
              }
            };
          }

          const openSpBtn = byId('rm-wiz-open-spotify');
          if (openSpBtn) {
            openSpBtn.onclick = async () => {
              const res = await openExternalWithFallback(
                hostAdapter.getApi(),
                SPOTIFY_CONSTANTS.WEB_PLAYER_URL,
                {
                  selectEl: byId('rm-wiz-spotify-url'),
                  docRef: doc,
                  label: 'Spotify 웹 플레이어'
                }
              );
              setBanner(doc, res.type, res.message);
            };
          }

          const copySpBtn = byId('rm-wiz-copy-spotify');
          if (copySpBtn) {
            copySpBtn.onclick = async () => {
              const ok = await copyTextReliable(
                SPOTIFY_CONSTANTS.WEB_PLAYER_URL,
                byId('rm-wiz-spotify-url'),
                doc
              );
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok
                  ? 'Spotify 주소(https://open.spotify.com/)를 복사했습니다. 브라우저에 붙여넣거나 Spotify 앱을 켜 주세요.'
                  : '자동 복사가 제한된 환경입니다. 아래 주소 칸을 직접 복사해 주세요.'
              );
            };
          }

          const refreshDevBtn = byId('rm-wiz-refresh-devices');
          if (refreshDevBtn) {
            refreshDevBtn.onclick = async () => {
              try {
                cachedDevices = await spotifyConnect.getDevices();
                if (cachedDevices.length === 0) {
                  await render({
                    type: 'warn',
                    message: '켜진 Spotify 기기가 안 보입니다. PC/폰에서 Spotify 앱(또는 웹)을 켜고 아무 노래나 1초만 재생한 뒤 다시 눌러 주세요.'
                  });
                  return;
                }
                if (!selectedDeviceId) {
                  const activeDev = cachedDevices.find((d) => d.isActive) || cachedDevices[0];
                  if (activeDev) {
                    selectedDeviceId = activeDev.id;
                    await storage.setConfig({
                      preferredDeviceId: activeDev.id,
                      preferredDeviceName: activeDev.name
                    });
                  }
                }
                await render({ type: 'ok', message: `${cachedDevices.length}개의 Spotify 기기를 찾았습니다!` });
              } catch (err) {
                setBanner(doc, 'error', err && err.message ? err.message : '기기 찾기 실패');
              }
            };
          }

          const devBtns = doc.querySelectorAll('[data-rm-device-id]');
          for (const btn of devBtns) {
            btn.onclick = async () => {
              selectedDeviceId = btn.getAttribute('data-rm-device-id') || '';
              const devName = btn.getAttribute('data-rm-device-name') || '';
              await storage.setConfig({
                preferredDeviceId: selectedDeviceId,
                preferredDeviceName: devName
              });
              await render({ type: 'ok', message: `재생 기기를 "${devName}"(으)로 선택했습니다.` });
            };
          }

          const playBtn = byId('rm-wiz-test-play');
          if (playBtn) {
            playBtn.onclick = async () => {
              try {
                lastTestTrack = byId('rm-wiz-test-track')?.value || '';
                await spotifyConnect.play(lastTestTrack, {
                  deviceId: selectedDeviceId || undefined,
                  repeat: true
                });
                setBanner(doc, 'ok', '선택한 기기에서 노래 재생을 시작했습니다!');
                refreshLogBox(doc);
              } catch (err) {
                setBanner(doc, 'error', formatErr(err, '테스트 재생 실패'));
                refreshLogBox(doc);
              }
            };
          }

          const pauseBtn = byId('rm-wiz-test-pause');
          if (pauseBtn) {
            pauseBtn.onclick = async () => {
              try {
                await spotifyConnect.pause(selectedDeviceId || undefined);
                setBanner(doc, 'ok', '재생을 일시정지했습니다.');
                refreshLogBox(doc);
              } catch (err) {
                setBanner(doc, 'error', formatErr(err, '일시정지 실패'));
                refreshLogBox(doc);
              }
            };
          }

          const diagDetails = byId('rm-wiz-diag-details');
          if (diagDetails) {
            diagDetails.ontoggle = () => {
              diagOpen = Boolean(diagDetails.open);
            };
          }
          const copyLogBtn = byId('rm-wiz-copy-log');
          if (copyLogBtn) {
            copyLogBtn.onclick = async () => {
              const text = diagnostics
                ? diagnostics.formatReportText({ version: PLUGIN_META.version })
                : '';
              const ok = await copyTextReliable(text, null, doc);
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok ? '비밀키가 제외된 진단 로그를 복사했습니다.' : '클립보드 자동 복사가 제한된 환경입니다.'
              );
            };
          }
          const clearLogBtn = byId('rm-wiz-clear-log');
          if (clearLogBtn) {
            clearLogBtn.onclick = async () => {
              if (diagnostics) diagnostics.clear();
              refreshLogBox(doc);
              setBanner(doc, 'ok', '진단 로그를 비웠습니다.');
            };
          }

          const prevBtn = byId('rm-wiz-step2-prev');
          if (prevBtn) {
            prevBtn.onclick = async () => {
              currentStep = 1;
              await render();
            };
          }
          const nextBtn = byId('rm-wiz-step2-next');
          if (nextBtn) {
            nextBtn.onclick = async () => {
              currentStep = 3;
              await render();
            };
          }
          return;
        }

        // Step 3
        for (const btn of doc.querySelectorAll('[data-rm-auto-model]')) {
          btn.onclick = async () => {
            await storage.setConfig({ autoSelectModel: btn.getAttribute('data-rm-auto-model') });
            await render();
          };
        }
        const saveGeminiKeyBtn = byId('rm-wiz-save-gemini-key');
        if (saveGeminiKeyBtn) {
          saveGeminiKeyBtn.onclick = async () => {
            const keyVal = (byId('rm-wiz-gemini-key')?.value || '').trim();
            if (!keyVal) {
              setBanner(doc, 'warn', 'Google AI Studio API 키를 입력한 뒤 저장을 눌러 주세요.');
              return;
            }
            await storage.updateAuth((prev) => ({
              ...prev,
              externalKeys: {
                ...(prev.externalKeys || {}),
                gemini_decision: keyVal,
                gemini: (prev.externalKeys && prev.externalKeys.gemini) || keyVal
              }
            }));
            await render({ type: 'ok', message: 'Google AI Studio API 키를 안전 영역에 저장했습니다! 이제 Gemini Decision 2로 초고속 자동 선곡을 사용할 수 있습니다.' });
          };
        }
        const saveOrKeyBtn = byId('rm-wiz-save-or-key');
        if (saveOrKeyBtn) {
          saveOrKeyBtn.onclick = async () => {
            const keyVal = (byId('rm-wiz-or-key')?.value || '').trim();
            if (!keyVal) {
              setBanner(doc, 'warn', 'OpenRouter API 키를 입력한 뒤 저장을 눌러 주세요.');
              return;
            }
            await storage.updateAuth((prev) => ({
              ...prev,
              externalKeys: {
                ...(prev.externalKeys || {}),
                openrouter_gemini_decision: keyVal,
                openrouter_jev: keyVal,
                openrouter: (prev.externalKeys && prev.externalKeys.openrouter) || keyVal
              }
            }));
            await render({ type: 'ok', message: 'OpenRouter API 키를 안전 영역에 저장했습니다! 이제 초고속 자동 선곡을 사용할 수 있습니다.' });
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-pos]')) {
          btn.onclick = async () => {
            await storage.setConfig({ miniPlayerPosition: btn.getAttribute('data-rm-pos') });
            await render();
          };
        }
        for (const btn of doc.querySelectorAll('[data-rm-host]')) {
          btn.onclick = async () => {
            await storage.setConfig({ hostOverride: btn.getAttribute('data-rm-host') });
            await render();
          };
        }

        const prev3 = byId('rm-wiz-step3-prev');
        if (prev3) {
          prev3.onclick = async () => {
            currentStep = 2;
            await render();
          };
        }
        const finishBtn = byId('rm-wiz-finish');
        if (finishBtn) {
          finishBtn.onclick = async () => {
            await storage.setConfig({ onboardingCompleted: true });
            if (typeof onAuthChanged === 'function') await onAuthChanged();
            if (typeof onComplete === 'function') {
              await onComplete();
            } else {
              await close();
            }
          };
        }
      }

      return {
        open,
        close,
        render,
        isOpen: () => modalOpen
      };
    }

    module.exports = {
      createOnboardingWizard
    };

  };
  __modules["ui/settings-modal.js"] = function (require, module, exports) {
    'use strict';

    const { BRAND_META, PLUGIN_META, RELEASE_CHANGELOG, SPOTIFY_CONSTANTS } = require('../meta.js');
    const {
      BRAND_LOGO_DATA_URI,
      BRAND_BANNER_DATA_URI,
      BRAND_CHARACTER_DATA_URI
    } = require('./brand-assets.js');
    const {
      THEME_ORDER,
      THEME_PALETTES,
      resolveActiveTheme,
      buildThemedLogoSvg
    } = require('../core/theme-sync.js');
    const {
      LLM_PROVIDERS,
      EXTERNAL_PROVIDER_IDS,
      AUTO_SELECT_MODEL_IDS,
      CREATOR_MODEL_IDS,
      getProviderMeta,
      getProviderLabel,
      isDecisionOnlyProvider,
      resolveProviderEndpoint,
      hasProviderApiKey
    } = require('../engine/llm-client.js');
    const {
      escapeHtml,
      copyTextReliable,
      openExternalWithFallback,
      getModalStylesheet,
      ensureModalStylesheet
    } = require('./dom-helpers.js');
    const { SAMPLE_CATALOG, serializeCatalogBlock } = require('../core/catalog-resolver.js');
    const { buildMainLlmPromptGuide } = require('../engine/main-tag-selector.js');
    const { tagUntaggedAutoDjTracks } = require('../engine/autodj-tagger.js');
    const { createCreatorTab } = require('./creator-tab.js');

    const VALID_TABS = new Set(['general', 'advanced', 'creator', 'logs']);

    const TRACK_A_LABELS = Object.freeze({
      themeMode: '화면 테마',
      globalAutoDjEnabled: '기본 오토 DJ 자동 폴백',
      playlistShuffleContinue: '플레이리스트 셔플 이어듣기',
      autoSwitchMode: '자동 선곡 전환 방식',
      firstMessageAutoSeed: '첫 메시지 오프닝 2곡 예약',
      defaultRepeat: '한 곡 반복',
      autoQueueCount: '다음 곡 자동 예약',
      priorityMode: '선곡 기준',
      showMiniPlayer: '미니 플레이어 표시',
      showToast: '곡 변경 알림',
      miniPlayerDraggable: '자유 위치 이동',
      miniPlayerPosition: '기본 위치',
      miniPlayerCollapsedPos: '접힌 위치 초기화',
      miniPlayerExpandedPos: '펼친 위치 초기화',
      autoSelectModel: '자동 선곡 모델',
      creatorRecommendModel: '곡 추천 모델',
      creatorTagModel: '자동 태그 모델',
      strictKeepBias: '같은 곡 유지 우선',
      cooldownTurns: '연속 변경 제한',
      recentTurns: '참고 대화 수',
      hostOverride: '실행 중인 앱'
    });

    function isSameFieldValue(a, b) {
      if (a === b) return true;
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        try {
          return JSON.stringify(a) === JSON.stringify(b);
        } catch (_err) {
          return false;
        }
      }
      return false;
    }

    function computeDraftDiff(base, draft) {
      const patch = {};
      const labels = [];
      if (!base || !draft) return { patch, labels };
      for (const key of Object.keys(TRACK_A_LABELS)) {
        if (!isSameFieldValue(base[key], draft[key])) {
          patch[key] = draft[key];
          labels.push(TRACK_A_LABELS[key]);
        }
      }
      return { patch, labels };
    }

    const TAB_HEADER_COPY = Object.freeze({
      general: Object.freeze({
        title: 'RisuPotify 일반 사용자 설정',
        subtitle: 'Spotify 연동과 기본 재생·화면 설정을 간편하게 관리합니다.'
      }),
      advanced: Object.freeze({
        title: 'RisuPotify 고급 사용자 설정',
        subtitle: 'AI 모델 설정을 기본값에서 변경하여 원하는 방식으로 음악을 선곡하고 재생합니다.'
      }),
      creator: Object.freeze({
        title: 'RisuPotify 제작자 스튜디오',
        subtitle: '캐릭터 봇 제작자가 원하는 배경음악을 직접 넣거나, RisuAI 메인·보조 모델이 추천한 곡을 대량으로 추가할 수 있습니다.'
      }),
      logs: Object.freeze({
        title: 'RisuPotify 진단 로그',
        subtitle: '동작 상태와 오류 기록을 확인하고, 비밀키가 제외된 로그를 안전하게 복사할 수 있습니다.'
      })
    });

    function createSettingsModal({
      hostAdapter,
      storage,
      spotifyAuth,
      spotifyConnect,
      catalogResolver = null,
      diagnostics = null,
      getDocument = () => (typeof document !== 'undefined' ? document : null),
      onAuthChanged = null,
      onConfigChanged = null,
      onRunAutoSelect = null,
      onOpenWizard = null,
      onRequestPermissions = null,
      onOpenChange = null
    }) {
      let cachedDevices = [];
      let cachedState = null;
      let cachedPlaylists = [];
      let autoDjPlaylists = [];
      let lastTrackInput = '';
      let activeTab = 'general'; // 'general' | 'advanced' | 'creator' | 'logs'
      let editingProvider = 'gemini_decision'; // 고급 설정 최상단 외부 모델 편집 대상 (1순위 추천 AIS Gemini Decision 2 우선 표시)
      let catalogModalOpen = false;
      let changelogModalOpen = false;
      let toastHideTimer = null;
      let modalOpen = false;
      let baseConfig = null;
      let draftConfig = null;
      let lastRenderedCatalog = null;
      let autoDjTaggingRunning = false;
      let autoDjTagAbortRequested = false;

      const creatorTab = createCreatorTab({
        hostAdapter,
        storage,
        spotifyConnect,
        catalogResolver,
        diagnostics,
        onCatalogApplied: async () => {
          if (typeof onConfigChanged === 'function') await onConfigChanged();
        }
      });

      function formatErr(err, fallback) {
        if (diagnostics) {
          return diagnostics.formatErrorForUser(err, fallback);
        }
        return (err && err.message) || fallback;
      }

      function refreshLogBox(doc, hostLabel = '') {
        const pre = doc.getElementById('rm-set-log-box');
        if (pre && diagnostics) {
          pre.textContent = diagnostics.formatReportText({
            version: PLUGIN_META.version,
            hostLabel
          });
        }
      }

      function setBanner(doc, type, message) {
        const el = doc.getElementById('rm-settings-banner');
        const toast = doc.getElementById('rm-floating-toast');
        if (toastHideTimer) {
          clearTimeout(toastHideTimer);
          toastHideTimer = null;
        }
        if (!message) {
          if (el) {
            el.className = 'rm-banner';
            el.textContent = '';
          }
          if (toast) {
            toast.className = 'rm-floating-toast';
            toast.textContent = '';
          }
          return;
        }
        const cls = type || 'ok';
        const text = String(message);
        if (el) {
          el.className = `rm-banner show ${cls}`;
          el.textContent = text;
        }
        if (toast) {
          toast.className = `rm-floating-toast show ${cls}`;
          toast.textContent = text;
          toastHideTimer = setTimeout(() => {
            toastHideTimer = null;
            if (toast) toast.className = 'rm-floating-toast';
          }, 3600);
        }
      }

      function syncPendingBar(doc) {
        const bar = doc && typeof doc.getElementById === 'function' ? doc.getElementById('rm-pending-bar') : null;
        if (!bar) return;
        const { labels } = computeDraftDiff(baseConfig, draftConfig);
        if (labels.length === 0) {
          bar.className = 'rm-pending-bar';
          return;
        }
        const summaryEl = doc.getElementById('rm-pending-summary');
        if (summaryEl) {
          const preview = labels.slice(0, 3).join(', ') + (labels.length > 3 ? ` 외 ${labels.length - 3}건` : '');
          summaryEl.textContent = `변경 대기 ${labels.length}건 (${preview})`;
        }
        bar.className = 'rm-pending-bar show';
      }

      function updateDraftField(doc, patch) {
        if (!draftConfig) return;
        draftConfig = { ...draftConfig, ...patch };
        if (patch.themeMode !== undefined && doc) {
          const previewTheme = resolveActiveTheme(draftConfig);
          ensureModalStylesheet(doc, previewTheme);
          const rootEl = doc.getElementById('rm-settings-root');
          if (rootEl) rootEl.setAttribute('data-rm-theme', previewTheme.id);
          const crestEl = doc.getElementById('rm-settings-logo-crest');
          if (crestEl) crestEl.innerHTML = buildThemedLogoSvg(previewTheme, 30);
        }
        syncPendingBar(doc);
      }

      async function commitPendingDraft(doc, { silent = false } = {}) {
        const { patch, labels } = computeDraftDiff(baseConfig, draftConfig);
        if (labels.length === 0) return false;
        const saved = await storage.setConfig(patch);
        baseConfig = saved;
        draftConfig = { ...saved };

        if (patch.defaultRepeat !== undefined) {
          const conn = await spotifyAuth.getConnectionStatus();
          if (conn && conn.connected) {
            await spotifyConnect.setRepeat(saved.defaultRepeat, saved.preferredDeviceId || undefined).catch(() => {});
          }
        }
        if (typeof onConfigChanged === 'function') {
          await onConfigChanged();
        }
        if (doc) {
          syncPendingBar(doc);
          if (!silent) {
            setBanner(doc, 'ok', `변경 사항 ${labels.length}건을 일괄 적용했습니다.`);
          }
        }
        return true;
      }

      async function discardPendingDraft(doc) {
        if (!baseConfig) return;
        draftConfig = { ...baseConfig };
        const restoredTheme = resolveActiveTheme(draftConfig);
        if (doc) {
          ensureModalStylesheet(doc, restoredTheme);
          const rootEl = doc.getElementById('rm-settings-root');
          if (rootEl) rootEl.setAttribute('data-rm-theme', restoredTheme.id);
          const crestEl = doc.getElementById('rm-settings-logo-crest');
          if (crestEl) crestEl.innerHTML = buildThemedLogoSvg(restoredTheme, 30);
        }
        await render({ type: 'ok', message: '미적용 변경 사항을 되돌렸습니다.' }, { useCachedCatalogOnly: true });
      }

      function buildChangelogModalHtml() {
        const sectionsHtml = (Array.isArray(RELEASE_CHANGELOG) ? RELEASE_CHANGELOG : [])
          .map((entry) => {
            const itemsHtml = (Array.isArray(entry.items) ? entry.items : [])
              .map((item) => `<li>${escapeHtml(item)}</li>`)
              .join('');
            return `<div style="margin-bottom:8px;"><strong>${escapeHtml(entry.title || `v${entry.version}`)}</strong><ul style="margin:6px 0 0;padding-left:18px;">${itemsHtml}</ul></div>`;
          })
          .join('');
        const sampleSyntax = [
          '[리스포티파이|내 봇 이름]',
          '# 첫 메시지 #1 고정 오프닝 BGM',
          '- Rainy Afternoon - Acoustic Trio | spotify:track:0VjIjW4GlUZAMYd2vXMi3b | 첫메시지=1 | 분위기=일상, 카페 | 설명=평온한 일상 대화',
          '# 페르소나 전용 · 전투 장면',
          '- Crimson Waltz - Composer | https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT | 페르소나=기사 레온 | 인물=엘리나 | 분위기=긴장, 전투 | 우선=3'
        ].join('\n');

        return `<div class="rm-submodal-backdrop" id="rm-changelog-modal" ${changelogModalOpen ? '' : 'hidden'}>
          <div class="rm-submodal" role="dialog" aria-modal="true" aria-labelledby="rm-changelog-title" tabindex="-1">
            <header class="rm-submodal-head">
              <div>
                <h3 id="rm-changelog-title">RisuPotify v${escapeHtml(PLUGIN_META.version)} 알파 · 변경 사항 및 사용 설명서</h3>
                <div class="rm-hint">v0.2.0 → v${escapeHtml(PLUGIN_META.version)} 누적 요약 · by ${escapeHtml(BRAND_META.brand)}</div>
              </div>
              <button type="button" class="rm-sp-outline-btn" id="rm-changelog-close-top">닫기 ✕</button>
            </header>
            <div class="rm-submodal-body">
              <div class="rm-notice-warn">
                <strong>알파 테스트 및 이용 조건 안내:</strong> 현재 <strong>v${escapeHtml(PLUGIN_META.version)} 알파</strong> 버전으로 일부 환경에서 불안정하거나 오류가 발생할 수 있습니다. Spotify Connect 원격 재생 제어는 Spotify 정책상 <strong>Spotify Premium 계정</strong>이 필요하며, 공식 <strong>RisuAI</strong>와 <strong>PocketRisu</strong>만 지원합니다.
              </div>
              <div class="rm-guide">${sectionsHtml}</div>
              <div class="rm-field">
                <label>빠른 로어북 문법 예시 (항상 활성화 OFF · 키: __risupotify_music_list__)</label>
                <pre class="rm-log-box">${escapeHtml(sampleSyntax)}</pre>
              </div>
              <p class="rm-hint">Spotify 연결·오토 DJ·화면 테마는 ‘일반 설정’ 탭, AI 선곡 모델(1순위 Gemini Decision 2 · 대안 Jev · 무키 내장 보조)은 ‘고급 설정’ 탭, 로어북 편집은 ‘제작자 스튜디오’ 탭, 문제 제보는 ‘진단 로그’ 탭에서 확인할 수 있습니다.</p>
            </div>
            <footer class="rm-submodal-foot">
              <span class="rm-hint">이 버전에서는 다시 자동으로 뜨지 않습니다.</span>
              <button type="button" class="rm-btn primary" id="rm-changelog-confirm">확인했습니다 ✓</button>
            </footer>
          </div>
        </div>`;
      }

      function openChangelog() {
        changelogModalOpen = true;
        const doc = getDocument();
        const el = doc && typeof doc.getElementById === 'function' ? doc.getElementById('rm-changelog-modal') : null;
        if (el) el.hidden = false;
      }

      async function closeChangelog() {
        changelogModalOpen = false;
        const doc = getDocument();
        const el = doc && typeof doc.getElementById === 'function' ? doc.getElementById('rm-changelog-modal') : null;
        if (el) el.hidden = true;
        try {
          if (!baseConfig || baseConfig.lastSeenChangelogVersion !== PLUGIN_META.version) {
            const saved = await storage.setConfig({ lastSeenChangelogVersion: PLUGIN_META.version });
            baseConfig = saved;
            if (draftConfig) {
              draftConfig = { ...draftConfig, lastSeenChangelogVersion: saved.lastSeenChangelogVersion };
            }
          }
        } catch (_err) {
          // ignore changelog seen save error
        }
      }

      async function close() {
        const doc = getDocument();
        if (autoDjTaggingRunning) {
          autoDjTagAbortRequested = true;
        }
        changelogModalOpen = false;
        const clEl = doc && typeof doc.getElementById === 'function' ? doc.getElementById('rm-changelog-modal') : null;
        if (clEl) clEl.hidden = true;
        try {
          await commitPendingDraft(doc, { silent: true });
        } catch (_err) {
          // ignore close commit error
        }
        modalOpen = false;
        if (typeof onOpenChange === 'function') onOpenChange(false);
        await hostAdapter.hideContainer();
      }

      async function open(initialBanner = null, opts = {}) {
        if (opts && VALID_TABS.has(opts.tab)) {
          activeTab = opts.tab;
        }
        modalOpen = true;
        if (typeof onOpenChange === 'function') onOpenChange(true);
        const savedCfg = await storage.getConfig();
        baseConfig = savedCfg;
        draftConfig = { ...savedCfg };
        changelogModalOpen = Boolean(
          savedCfg.lastSeenChangelogVersion !== PLUGIN_META.version && !(opts && opts.suppressChangelog)
        );

        // 트랙 A: 블로킹 getCharacter() 없이 캐시 스냅샷으로 0ms 즉시 오픈
        await render(initialBanner, { useCachedCatalogOnly: true });
        await hostAdapter.showContainer('fullscreen');

        // 캐시 미보유 또는 제작자 탭 최초 진입 시 비블로킹 백그라운드 보강
        const needsCatalogRefresh = Boolean(
          catalogResolver &&
            (typeof catalogResolver.getCachedCatalog !== 'function' || !catalogResolver.getCachedCatalog())
        );
        const needsCreatorSync = activeTab === 'creator';
        if (needsCatalogRefresh || needsCreatorSync) {
          Promise.resolve()
            .then(async () => {
              if (needsCatalogRefresh && catalogResolver) {
                await catalogResolver.resolveCurrentCatalog();
              }
              if (needsCreatorSync) {
                await creatorTab.syncFromCurrentBot({ overwrite: false });
              }
              if (modalOpen) {
                await render(null, { useCachedCatalogOnly: true });
              }
            })
            .catch(() => {});
        }
      }

      function renderModelOptions(ids, selectedId, auth) {
        return ids
          .map((id) => {
            const meta = getProviderMeta(id);
            const keySuffix = meta.isExternal
              ? hasProviderApiKey(auth, id)
                ? ' · 키 설정됨'
                : ' · 키 미설정'
              : '';
            return `<option value="${escapeHtml(id)}" ${selectedId === id ? 'selected' : ''}>${escapeHtml(meta.label)}${keySuffix}</option>`;
          })
          .join('');
      }

      async function render(initialBanner = null, { useCachedCatalogOnly = false } = {}) {
        const doc = getDocument();
        if (!doc || !doc.body) return false;

        const [savedConfig, auth, conn] = await Promise.all([
          storage.getConfig(),
          storage.getAuth(),
          spotifyAuth.getConnectionStatus()
        ]);
        if (!baseConfig || !draftConfig) {
          baseConfig = savedConfig;
          draftConfig = { ...savedConfig };
        } else {
          baseConfig = savedConfig;
        }
        const config = { ...savedConfig, ...draftConfig };
        const hostInfo = await hostAdapter.detectHost(config.hostOverride);
        const activeTheme = resolveActiveTheme(config);

        const emptyCatalog = {
          botKey: 'global',
          botTitle: '현재 채팅',
          linkedPlaylistName: '',
          usedGlobalAutoDj: false,
          globalAutoDjName: '',
          tierCounts: { tier1: 0, tier2: 0, tier3: 0, autoDj: 0, total: 0 },
          tracks: []
        };
        let catalog = emptyCatalog;
        if (catalogResolver) {
          if (useCachedCatalogOnly && typeof catalogResolver.getCachedCatalog === 'function') {
            catalog = catalogResolver.getCachedCatalog() || lastRenderedCatalog || emptyCatalog;
          } else {
            catalog = await catalogResolver.resolveCurrentCatalog();
          }
        }
        lastRenderedCatalog = catalog;

        const autoDjStatus =
          activeTab === 'general' && catalogResolver && typeof catalogResolver.getGlobalAutoDjStatus === 'function'
            ? await catalogResolver.getGlobalAutoDjStatus()
            : { configured: false, sourceName: '', total: 0, taggedCount: 0, untaggedCount: 0 };

        if (activeTab === 'creator' && !useCachedCatalogOnly) {
          await creatorTab.syncFromCurrentBot({ overwrite: false });
        }

        const spSwitch = (id, checked, label) =>
          `<button type="button" class="rm-sp-switch ${checked ? 'on' : ''}" id="${id}" role="switch" aria-checked="${checked ? 'true' : 'false'}" aria-label="${escapeHtml(label)}"><span class="rm-sp-switch-track"><span class="rm-sp-switch-thumb"></span></span></button>`;

        const permStatus =
          typeof hostAdapter.getPermissionStatus === 'function'
            ? hostAdapter.getPermissionStatus()
            : null;
        const formatPermSummary = (st) => {
          if (!st || !st.checked) return '아직 확인 전 (버튼을 눌러 4종 권한을 한 번에 확인하세요)';
          return [
            `DB 읽기: ${st.dbRead ? '허용' : '미확인'}`,
            `DB 쓰기: ${st.dbWrite ? '허용' : '미승인'}`,
            `화면(DOM): ${st.mainDom ? '허용' : '미승인'}`,
            `스크립트 훅: ${st.replacer ? '허용' : '미승인'}`
          ].join(' · ');
        };
        const permSummaryText = formatPermSummary(permStatus);

        let activeBodyHtml = '';
        let catalogModalHtml = '';
        const logCount = diagnostics ? diagnostics.getEntries().length : 0;

        if (activeTab === 'general') {
          const stateText = cachedState
            ? `${cachedState.isPlaying ? '▶ 재생 중' : '⏸ 일시정지'}: ${cachedState.trackName || '(곡 정보 없음)'}${cachedState.artistName ? ` — ${cachedState.artistName}` : ''} [${cachedState.deviceName || '기기 미상'}]`
            : config.preferredDeviceName
              ? `기본 선택 기기: ${config.preferredDeviceName}`
              : '현재 상태 미조회 — [새로고침 ↻]을 눌러 확인하세요.';

          const devicesHtml = cachedDevices.length
            ? `<div class="rm-device-list">${cachedDevices
                .map((dev) => {
                  const isPref = dev.id && dev.id === config.preferredDeviceId;
                  return `<button type="button" class="rm-btn full ${isPref ? 'active' : ''}" data-rm-set-device-id="${escapeHtml(dev.id)}" data-rm-set-device-name="${escapeHtml(dev.name)}">${dev.isActive ? '● ' : '○ '}${escapeHtml(dev.name)} (${escapeHtml(dev.type)})${isPref ? ' [기본 기기]' : ''}</button>`;
                })
                .join('')}</div>`
            : '';

          const playlistsHtml = cachedPlaylists.length
            ? `<div class="rm-device-list">${cachedPlaylists
                .map(
                  (pl) =>
                    `<button type="button" class="rm-btn full ${pl.id === catalog.linkedPlaylistId ? 'active' : ''}" data-rm-link-playlist-id="${escapeHtml(pl.id)}" data-rm-link-playlist-name="${escapeHtml(pl.name)}">♪ ${escapeHtml(pl.name)} (${pl.total}곡)${pl.id === catalog.linkedPlaylistId ? ' [연결됨]' : ' — 이 봇에 연결'}</button>`
                )
                .join('')}</div>`
            : '';

          const autoDjPlaylistsHtml = autoDjPlaylists.length
            ? `<div class="rm-device-list">${autoDjPlaylists
                .map(
                  (pl) =>
                    `<button type="button" class="rm-btn full" data-rm-autodj-pl-id="${escapeHtml(pl.id)}" data-rm-autodj-pl-name="${escapeHtml(pl.name)}">♪ ${escapeHtml(pl.name)} (${pl.total}곡) — 기본 오토 DJ로 지정</button>`
                )
                .join('')}</div>`
            : '';

          const themeOptionsHtml = THEME_ORDER.map((id) => {
            const pal = THEME_PALETTES[id];
            if (!pal) return '';
            return `<option value="${escapeHtml(id)}" ${activeTheme.id === id ? 'selected' : ''}>${escapeHtml(pal.name)}</option>`;
          }).join('');
          const themeSelectRowHtml = `<div class="rm-sp-row" id="rm-theme-select-row">
            <div class="rm-sp-row-text">
              <span class="rm-sp-row-title">화면 테마</span>
              <span class="rm-sp-row-desc">설정창·미니 플레이어·사이드바 아이콘 색상을 원하는 테마로 직접 선택합니다.</span>
            </div>
            <div class="rm-sp-row-ctrl">
              <select id="rm-set-theme-select" class="rm-sp-select" aria-label="화면 테마">${themeOptionsHtml}</select>
            </div>
          </div>`;

          // ===================== 1. 일반 설정 탭 =====================
          activeBodyHtml = `
              <!-- 1. 계정 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">계정 <span class="rm-sp-badge ${conn.connected ? '' : 'muted'}">${conn.connected ? '연결됨' : '미연결'}</span></h2>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-desc">${conn.connected ? `Spotify 계정이 연결되어 있습니다 (${escapeHtml(conn.maskedClientId)})` : '로그인 방식을 설정하고 Spotify 계정을 연결하세요.'}</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-open-wizard">${conn.connected ? '수정하기 ↗' : '간편 연결 ↗'}</button>
                    ${conn.connected ? '<button type="button" class="rm-sp-outline-btn danger" id="rm-set-disconnect">연결 해제</button>' : ''}
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-desc">Spotify 개발자 대시보드 열기 또는 주소 복사</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-open-dashboard">개발자 페이지 ↗</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-copy-dashboard">주소 복사</button>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">앱 권한 확인 (4종)</span>
                    <span class="rm-sp-row-desc">${escapeHtml(permSummaryText)}</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-check-perms">권한 4종 확인</button>
                  </div>
                </div>
              </section>

              <!-- 2. 현재 봇 재생목록 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">현재 봇 재생목록</h2>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">${escapeHtml(catalog.botTitle)} · 총 ${catalog.tierCounts.total}곡</span>
                      <span class="rm-sp-row-desc">${catalog.usedGlobalAutoDj ? `기본 오토 DJ 자동 적용 중: ${escapeHtml(catalog.globalAutoDjName)} (${catalog.tracks.length}곡)` : `봇 로어북 ${catalog.tierCounts.tier1}곡 · 내 플레이리스트 ${catalog.tierCounts.tier2}곡 · 기기 임시 저장 ${catalog.tierCounts.tier3}곡${catalog.linkedPlaylistName ? ` · 연결 플리: ${escapeHtml(catalog.linkedPlaylistName)}` : ''}`}</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <button type="button" class="rm-sp-outline-btn" id="rm-set-open-catalog-modal">곡 목록 · 삭제 (${catalog.tracks.length})</button>
                    </div>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-desc">내 Spotify 계정의 플레이리스트를 이 봇에 연결합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-load-playlists">플레이리스트 불러오기</button>
                  </div>
                </div>
                ${playlistsHtml}
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-desc">현재 대화 장면에 어울리는 곡을 AI로 즉시 추천받아 재생합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-btn primary" id="rm-set-auto-select-now">지금 AI 선곡 실행</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-copy-sample-catalog">샘플 복사</button>
                  </div>
                </div>
              </section>

              <!-- 2-2. 내 라이브러리 자동 오토 DJ (봇 로어북 0설정 자동 폴백) -->
              <section class="rm-sp-section" id="rm-set-autodj-section">
                <h2 class="rm-sp-sec-head">내 라이브러리 자동 오토 DJ <span class="rm-sp-badge ${autoDjStatus.configured ? '' : 'muted'}">${autoDjStatus.configured ? '설정됨' : '0설정 폴백'}</span></h2>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">봇에 곡이 없을 때 내 라이브러리 자동 사용</span>
                    <span class="rm-sp-row-desc">봇 카드에 로어북 배경음악이 없어도, 아래에 지정한 내 플레이리스트·좋아요 곡으로 자동 디제잉합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-autodj-toggle', config.globalAutoDjEnabled, '봇에 곡이 없을 때 내 라이브러리 자동 사용')}
                  </div>
                </div>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title" id="rm-set-autodj-summary">${autoDjStatus.configured ? `${escapeHtml(autoDjStatus.sourceName)} · 총 ${autoDjStatus.total}곡 (AI 분위기 태그 ${autoDjStatus.taggedCount}/${autoDjStatus.total}곡)` : '기본 오토 DJ 미설정'}</span>
                    <span class="rm-sp-row-desc">최대 500곡을 50곡씩 시간차로 불러옵니다. 최초 1회 [AI 분위기 태깅]을 돌려 캐시해 두면(외부 AI 100곡 · 내장 모델 50곡 단위 연속 처리), 이후 대화에서는 Decision 모델(Gemini Decision 2 · Jev, 최대 250곡 무손실 · 초과 시 균형 필터)과 보조 모델(최대 500곡)이 내 노래 분위기를 정확히 읽고 선곡합니다.</span>
                  </div>
                  <div class="rm-row">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-autodj-load-pl">내 플레이리스트에서 선택</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-autodj-load-liked">좋아요 표시한 곡 불러오기</button>
                    ${
                      autoDjStatus.configured
                        ? autoDjTaggingRunning
                          ? '<button type="button" class="rm-btn danger" id="rm-set-autodj-tag-stop">⏹ 태깅 중단</button>'
                          : `<button type="button" class="rm-btn primary" id="rm-set-autodj-tag-run">✨ AI 1회 분위기 태깅${autoDjStatus.untaggedCount > 0 ? ` (${autoDjStatus.untaggedCount}곡)` : ' (완료)'}</button>`
                        : ''
                    }
                    ${autoDjStatus.configured ? '<button type="button" class="rm-sp-outline-btn danger" id="rm-set-autodj-clear">지정 해제</button>' : ''}
                  </div>
                  ${autoDjPlaylistsHtml}
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">플레이리스트 셔플 이어듣기</span>
                    <span class="rm-sp-row-desc">한 곡 반복 대신 AI가 고른 곡부터 플레이리스트 전체를 셔플로 이어 재생합니다. (비슷한 추천곡까지 이어 들으시려면 Spotify 앱의 &lsquo;자동 재생&rsquo;을 켜 두세요.)</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-shuffle-continue', config.playlistShuffleContinue, '플레이리스트 셔플 이어듣기')}
                  </div>
                </div>
              </section>

              <!-- 3. 기본 재생 및 선곡 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">기본 재생 및 선곡</h2>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">현재 자동 선곡 모델</span>
                    <span class="rm-sp-row-desc">적용 중: <strong>${escapeHtml(getProviderLabel(config.autoSelectModel))}</strong> · 1순위 추천: <strong>Gemini Decision 2 (AIS / OpenRouter · 선곡 전용)</strong> / 대안: <strong>OpenRouter · Jev</strong> / 무키 기본: <strong>내장 보조 모델</strong></span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-goto-advanced">모델 변경 →</button>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">자동 선곡 전환 방식</span>
                    <span class="rm-sp-row-desc">재생 중인 곡이 있을 때 AI가 새 곡을 고르면 끊지 않고 다음 곡(대기열)에 추가합니다. 재생 중인 곡이 없으면 바로 시작합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-set-switch-mode-select" class="rm-sp-select" aria-label="자동 선곡 전환 방식">
                      <option value="queue" ${config.autoSwitchMode !== 'immediate' ? 'selected' : ''}>다음 곡으로 예약 (기본 · 끊김 없음)</option>
                      <option value="immediate" ${config.autoSwitchMode === 'immediate' ? 'selected' : ''}>즉시 곡 전환</option>
                    </select>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">첫 메시지 오프닝 2곡 즉시 예약</span>
                    <span class="rm-sp-row-desc">새 채팅에서 첫 메시지 직후 1~2턴을 보낼 때 AI 답변을 기다리지 않고 첫 메시지 분위기로 곧바로 2곡을 예약·재생합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-first-msg-seed', config.firstMessageAutoSeed !== false, '첫 메시지 오프닝 2곡 즉시 예약')}
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">한 곡 반복 자동 켜기</span>
                    <span class="rm-sp-row-desc">곡이 끝나 Spotify 기기 연결이 끊어지지 않도록 중단 없이 반복 재생합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-repeat', config.defaultRepeat, '한 곡 반복 자동 켜기')}
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">다음 곡 자동 예약</span>
                    <span class="rm-sp-row-desc">곡을 재생할 때 분위기가 맞는 다음 곡을 미리 함께 예약합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-adv-queue-select" class="rm-sp-select" aria-label="다음 곡 자동 예약">
                      <option value="0" ${config.autoQueueCount === 0 ? 'selected' : ''}>자동 예약 끔</option>
                      <option value="1" ${config.autoQueueCount === 1 ? 'selected' : ''}>다음 곡 +1</option>
                      <option value="2" ${config.autoQueueCount === 2 ? 'selected' : ''}>다음 곡 +2 (기본)</option>
                      <option value="3" ${config.autoQueueCount === 3 ? 'selected' : ''}>다음 곡 +3</option>
                    </select>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">선곡 기준</span>
                    <span class="rm-sp-row-desc">등장인물 테마와 장면 분위기 중 어느 쪽을 우선할지 선택하세요.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-adv-priority-select" class="rm-sp-select" aria-label="선곡 기준">
                      <option value="balanced" ${config.priorityMode === 'balanced' ? 'selected' : ''}>균형 (추천)</option>
                      <option value="character-first" ${config.priorityMode === 'character-first' ? 'selected' : ''}>등장인물 우선</option>
                      <option value="mood-first" ${config.priorityMode === 'mood-first' ? 'selected' : ''}>분위기 우선</option>
                    </select>
                  </div>
                </div>
              </section>

              <!-- 4. 화면 및 미니 플레이어 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">화면 및 미니 플레이어</h2>
                ${themeSelectRowHtml}
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">미니 플레이어 표시</span>
                    <span class="rm-sp-row-desc">채팅 화면 위에 미니 플레이어를 띄웁니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-mini-toggle', config.showMiniPlayer, '미니 플레이어 표시')}
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">곡 변경 알림</span>
                    <span class="rm-sp-row-desc">배경음악이 바뀔 때 상단에 짧게 곡 제목을 알려줍니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-toast-toggle', config.showToast, '곡 변경 알림')}
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">미니 플레이어 자유 위치 이동</span>
                    <span class="rm-sp-row-desc">켜면 채팅 화면에서 접힌 아이콘과 펼친 미니 플레이어를 끌어서 각각 원하는 위치에 둘 수 있습니다. 끄면 아래 기본 위치에 고정됩니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-set-drag-toggle', config.miniPlayerDraggable, '미니 플레이어 자유 위치 이동')}
                  </div>
                </div>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">미니 플레이어 기본 위치</span>
                      <span class="rm-sp-row-desc">채팅 입력창이나 다른 버튼과 겹치지 않는 기본 자리를 선택하세요. (자유 이동으로 옮긴 위치가 있으면 아래 버튼으로 초기화할 수 있습니다.)</span>
                    </div>
                    ${(config.miniPlayerCollapsedPos || config.miniPlayerExpandedPos) ? '<div class="rm-sp-row-ctrl"><button type="button" class="rm-sp-outline-btn" id="rm-set-pos-reset">이동 위치 초기화</button></div>' : ''}
                  </div>
                  <div class="rm-sp-pos-grid">
                    <button type="button" class="rm-sp-pos-btn ${config.miniPlayerPosition === 'bottom-left' ? 'active' : ''}" data-rm-set-pos="bottom-left">
                      <span class="rm-sp-pos-thumb"><span class="rm-sp-pos-dot bl"></span></span>
                      <span>왼쪽 아래</span>
                      <span class="rm-sp-radio"></span>
                    </button>
                    <button type="button" class="rm-sp-pos-btn ${config.miniPlayerPosition === 'bottom-right' ? 'active' : ''}" data-rm-set-pos="bottom-right">
                      <span class="rm-sp-pos-thumb"><span class="rm-sp-pos-dot br"></span></span>
                      <span>오른쪽 아래 (기본)</span>
                      <span class="rm-sp-radio"></span>
                    </button>
                    <button type="button" class="rm-sp-pos-btn ${config.miniPlayerPosition === 'top-right' ? 'active' : ''}" data-rm-set-pos="top-right">
                      <span class="rm-sp-pos-thumb"><span class="rm-sp-pos-dot tr"></span></span>
                      <span>오른쪽 위</span>
                      <span class="rm-sp-radio"></span>
                    </button>
                  </div>
                </div>
              </section>

              <!-- 5. 출력 · 재생 기기 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">출력 <span class="rm-sp-badge">Connect</span></h2>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">기기 상태</span>
                      <span class="rm-sp-row-desc">${escapeHtml(stateText)}</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <button type="button" class="rm-sp-outline-btn" id="rm-set-refresh-player">새로고침 ↻</button>
                      <button type="button" class="rm-sp-outline-btn" id="rm-set-open-spotify">Spotify 열기 ↗</button>
                      <button type="button" class="rm-sp-outline-btn" id="rm-set-copy-spotify">주소 복사</button>
                    </div>
                  </div>
                  ${devicesHtml}
                  <div class="rm-field">
                    <label for="rm-set-track-input">수동 재생 테스트 (Spotify 곡 공유 링크)</label>
                    <input id="rm-set-track-input" class="rm-input" type="text" value="${escapeHtml(lastTrackInput)}" placeholder="https://open.spotify.com/track/... 링크를 붙여넣으세요">
                  </div>
                  <div class="rm-row">
                    <button type="button" class="rm-btn primary" id="rm-set-play">▶ 재생</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-resume">이어듣기</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-set-pause">⏸ 일시정지</button>
                  </div>
                </div>
              </section>
        `;
          if (catalogModalOpen) {
            catalogModalHtml = `<div class="rm-submodal-backdrop" id="rm-set-catalog-modal">
                <div class="rm-submodal">
                  <div class="rm-submodal-head">
                    <h3>현재 봇 적용 곡 목록 (${catalog.tracks.length}곡)</h3>
                    <button type="button" class="rm-btn primary" id="rm-set-close-catalog-modal">닫기 ✕</button>
                  </div>
                  <div class="rm-submodal-body">
                    ${
                      catalog.tracks.length === 0
                        ? '<div class="rm-hint">현재 적용된 곡이 없습니다. [제작자 스튜디오] 탭이나 [플레이리스트 불러오기]로 추가해 보세요.</div>'
                        : catalog.tracks
                            .map((tr, idx) => {
                              const tierLabel = tr.tier === 1 ? '봇 로어북' : tr.tier === 2 ? '내 플레이리스트' : '기기 임시 저장';
                              return `
                                <div class="rm-compact-row">
                                  <div class="rm-compact-meta">
                                    <div class="rm-compact-title">#${idx + 1} · ${escapeHtml(tr.title)} <span class="rm-hint">[${tierLabel}]</span></div>
                                    <div class="rm-hint">${escapeHtml([tr.artist, (tr.moods || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ') || tr.id)}</div>
                                  </div>
                                  <div class="rm-row">
                                    <button type="button" class="rm-btn ghost" data-rm-set-cat-play="${idx}">▶</button>
                                    <button type="button" class="rm-btn danger" data-rm-set-cat-del="${idx}">삭제</button>
                                  </div>
                                </div>`;
                            })
                            .join('')
                    }
                  </div>
                </div>
              </div>`;
          }
        } else if (activeTab === 'advanced') {
          // ===================== 2. 고급 설정 탭 =====================
          const editMeta = getProviderMeta(editingProvider);
          const editCfg = (config.llmProviders && config.llmProviders[editingProvider]) || {};
          const editEndpoint = resolveProviderEndpoint(editingProvider, editCfg);
          const editHasKey = hasProviderApiKey(auth, editingProvider);

          const mainGuideHtml = `<div id="rm-main-guide-slot">${
            config.autoSelectModel === 'main'
              ? `<div class="rm-sp-inset">
                <div class="rm-field">
                  <label for="rm-main-prompt-guide">메인 모델 (내부 BGM 태그 삽입) 안내문 — 글로벌 노트/작가의 노트에 붙여넣기</label>
                  <textarea id="rm-main-prompt-guide" class="rm-textarea" readonly>${escapeHtml(buildMainLlmPromptGuide(catalog.tracks))}</textarea>
                  <div class="rm-row">
                    <button type="button" class="rm-sp-outline-btn" id="rm-copy-main-guide">메인 AI 안내문 복사</button>
                  </div>
                </div>
              </div>`
              : ''
          }</div>`;

          activeBodyHtml = `
              <div class="rm-notice-warn" id="rm-adv-beginner-notice">
                <strong>초심자 권장 안내:</strong> 이 화면의 항목을 잘 모르시거나 처음 사용하시는 경우, <strong>Google AI Studio 키가 있으면 1순위 추천인 AIS · Gemini Decision 2(무료 티어 · 선곡 전용)</strong>, OpenRouter 키가 있으면 <strong>OpenRouter · Gemini Decision 2</strong>(또는 대안 Jev)를, 별도 키 없이 쓰시려면 <strong>기본값(내장 보조 모델)</strong>을 그대로 사용하시는 것을 권장합니다.
              </div>

              <!-- 1. 최상단: 외부 AI 모델 연결 설정 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">
                  1. 외부 AI 모델 연결 설정
                  <span class="rm-sp-badge ${editHasKey ? '' : 'muted'}">${editHasKey ? '키 저장됨' : '미설정'}</span>
                </h2>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">설정할 외부 AI 서비스</span>
                      <span class="rm-sp-row-desc">공식 서비스 8종(Gemini Decision 2 · Jev 포함)은 정확한 공식 호출 주소가 고정되어 있으며, <strong>기타 (직접 입력)</strong>만 주소를 직접 바꿀 수 있습니다.</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <select id="rm-adv-edit-provider" class="rm-sp-select" aria-label="설정할 외부 AI 서비스">
                        ${EXTERNAL_PROVIDER_IDS.map((pid) => {
                          const m = LLM_PROVIDERS[pid];
                          const savedTag = hasProviderApiKey(auth, pid) ? ' (키 저장됨)' : '';
                          return `<option value="${escapeHtml(pid)}" ${editingProvider === pid ? 'selected' : ''}>${escapeHtml(m.label)}${savedTag}</option>`;
                        }).join('')}
                      </select>
                    </div>
                  </div>

                  ${isDecisionOnlyProvider(editingProvider) ? `
                    <div class="rm-guide" id="rm-adv-jev-note">
                      ${
                        editingProvider === 'gemini_decision'
                          ? `<strong>★ Google AI Studio · Gemini Decision 2는 '대화 중 자동 선곡' 1순위 추천 모델입니다.</strong> 출력 토큰 0 · 120~170ms 초고속 응답 · 무료 프로토타이핑 티어(유료 \$0.10/1M 입력)를 지원하며, Decisions API로 최대 250곡을 무손실 1회 판정(초과 시 50곡 균형 필터)합니다. <strong>제작자 스튜디오(곡 추천·자동 태그)</strong>에는 일반 생성 모델을 선택해 주세요. (Google AI Studio 일반 모델과 API 키가 자동 공유됩니다.)`
                          : editingProvider === 'openrouter_gemini_decision'
                            ? `<strong>★ OpenRouter · Gemini Decision 2는 '대화 중 자동 선곡' 1순위 추천 모델입니다.</strong> OpenRouter Decisions API(<code>google/gemini-decision-2</code>)로 출력 토큰 0 · 최대 250곡을 무손실 1회 판정(초과 시 50곡 균형 필터)합니다. <strong>제작자 스튜디오(곡 추천·자동 태그)</strong>에는 일반 생성 모델을 선택해 주세요. (OpenRouter 일반 · Jev 모델과 API 키가 자동 공유됩니다.)`
                            : `<strong>★ Jev는 '대화 중 자동 선곡' 전용 모델입니다.</strong> OpenRouter Decisions API로 최대 250곡을 무손실 1회 판정(251~500곡은 다중 캐릭터·페르소나 50곡 균형 필터 적용)하며, 보조·외부 생성 모델(Gemini 3.8 Flash · 4 Hydrogen 등)은 최대 500곡까지 전수 전달됩니다. <strong>제작자 스튜디오(곡 추천·자동 태그)</strong>에는 일반 생성 모델을 선택해 주세요. (OpenRouter 일반 · Gemini Decision 2 모델과 API 키가 자동 공유됩니다.)`
                      }
                    </div>
                  ` : ''}

                  <div class="rm-field">
                    <label for="rm-adv-provider-endpoint">API 호출 주소 ${editMeta.editableEndpoint ? '(직접 입력 가능)' : '(공식 고정 주소 · 수정 불가)'}</label>
                    <input id="rm-adv-provider-endpoint" class="rm-input" type="url" value="${escapeHtml(editEndpoint)}" ${editMeta.editableEndpoint ? '' : 'readonly'} placeholder="https://example.com/v1/chat/completions">
                  </div>

                  ${editingProvider === 'vertex' ? `
                    <div class="rm-grid-2">
                      <div class="rm-field">
                        <label for="rm-adv-vertex-location">Vertex AI 리전 (Location)</label>
                        <input id="rm-adv-vertex-location" class="rm-input" type="text" value="${escapeHtml(editCfg.location || 'us-central1')}" placeholder="us-central1">
                      </div>
                      <div class="rm-field">
                        <label for="rm-adv-vertex-project">Google Cloud 프로젝트 ID</label>
                        <input id="rm-adv-vertex-project" class="rm-input" type="text" value="${escapeHtml(editCfg.project || '')}" placeholder="my-gcp-project-id">
                      </div>
                    </div>
                  ` : ''}

                  <div class="rm-field">
                    <label for="rm-adv-provider-model">모델 이름</label>
                    <input id="rm-adv-provider-model" class="rm-input" type="text" value="${escapeHtml(editCfg.model || editMeta.defaultModel)}" placeholder="${escapeHtml(editMeta.placeholderModel)}">
                  </div>

                  <div class="rm-field">
                    <label for="rm-adv-provider-apikey">${escapeHtml(editMeta.keyLabel || 'API 키')} (${editHasKey ? '현재 저장됨 · 바꿀 때만 새로 입력' : '미설정'})</label>
                    <input id="rm-adv-provider-apikey" class="rm-input" type="password" autocomplete="off" value="" placeholder="새 키 입력 후 아래 저장 버튼 클릭">
                  </div>

                  <div class="rm-row">
                    <button type="button" class="rm-btn primary" id="rm-adv-save-provider">${escapeHtml(editMeta.shortLabel)} 설정 저장</button>
                    ${editHasKey ? '<button type="button" class="rm-sp-outline-btn danger" id="rm-adv-clear-provider-key">저장된 키 삭제</button>' : ''}
                  </div>
                </div>
              </section>

              <!-- 2. 용도별 사용할 AI 모델 선택 (3개 항목) -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">2. 항목별 사용할 AI 모델 선택</h2>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">① 대화 중 자동 선곡 모델</span>
                      <span class="rm-sp-row-desc">1순위 추천: <strong>Gemini Decision 2 (AIS / OpenRouter · 선곡 전용)</strong> · 대안: <strong>OpenRouter · Jev</strong> · 무키 기본: <strong>내장 보조 모델</strong></span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <select id="rm-adv-role-auto" class="rm-sp-select" aria-label="대화 중 자동 선곡 모델">
                        ${renderModelOptions(AUTO_SELECT_MODEL_IDS, config.autoSelectModel, auth)}
                      </select>
                    </div>
                  </div>

                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">② 제작자 스튜디오 · AI 곡 추천 모델</span>
                      <span class="rm-sp-row-desc">봇 설명·장르로 어울리는 곡을 추천할 모델입니다. (※ Decision 전용 모델은 제외되며 내장 보조/메인 또는 일반 생성 AI 선택)</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <select id="rm-adv-role-rec" class="rm-sp-select" aria-label="제작자 스튜디오 AI 곡 추천 모델">
                        ${renderModelOptions(CREATOR_MODEL_IDS, config.creatorRecommendModel, auth)}
                      </select>
                    </div>
                  </div>

                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">③ 제작자 스튜디오 · AI 자동 태그 모델</span>
                      <span class="rm-sp-row-desc">곡의 분위기 태그와 재생 설명을 자동 작성할 모델입니다. (※ Decision 전용 모델은 제외되며 일반 생성 AI 선택)</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <select id="rm-adv-role-tag" class="rm-sp-select" aria-label="제작자 스튜디오 AI 자동 태그 모델">
                        ${renderModelOptions(CREATOR_MODEL_IDS, config.creatorTagModel, auth)}
                      </select>
                    </div>
                  </div>
                </div>
                ${mainGuideHtml}
              </section>

              <!-- 3. 세부 선곡 정책 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">3. 세부 선곡 정책</h2>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">같은 곡 유지 우선</span>
                    <span class="rm-sp-row-desc">분위기가 크게 바뀔 때만 곡을 전환합니다. (기본: 꺼짐)</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    ${spSwitch('rm-adv-keep-toggle', config.strictKeepBias, '같은 곡 유지 우선')}
                  </div>
                </div>

                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">연속 변경 제한</span>
                    <span class="rm-sp-row-desc">곡이 바뀐 뒤 일정 대화 수 동안 재변경을 제한합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-adv-cd-select" class="rm-sp-select" aria-label="연속 변경 제한">
                      <option value="0" ${config.cooldownTurns === 0 ? 'selected' : ''}>비활성화 (기본값)</option>
                      <option value="1" ${config.cooldownTurns === 1 ? 'selected' : ''}>1턴 제한</option>
                      <option value="2" ${config.cooldownTurns === 2 ? 'selected' : ''}>2턴 제한</option>
                      <option value="3" ${config.cooldownTurns === 3 ? 'selected' : ''}>3턴 제한</option>
                      <option value="4" ${config.cooldownTurns === 4 ? 'selected' : ''}>4턴 제한</option>
                      <option value="5" ${config.cooldownTurns === 5 ? 'selected' : ''}>5턴 제한</option>
                    </select>
                  </div>
                </div>

                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">참고 대화 수</span>
                    <span class="rm-sp-row-desc">AI가 분위기를 읽을 때 참고할 최근 메시지 개수입니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-adv-turns-select" class="rm-sp-select" aria-label="참고 대화 수">
                      ${[2, 3, 4, 5, 6, 8, 10]
                        .map((n) => `<option value="${n}" ${config.recentTurns === n ? 'selected' : ''}>최근 ${n}개${n === 4 ? ' (기본)' : ''}</option>`)
                        .join('')}
                    </select>
                  </div>
                </div>
              </section>

              <!-- 4. 실행 앱 및 Spotify 고급 연결 -->
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">4. 실행 앱 및 Spotify 고급 연결</h2>
                <div class="rm-notice-warn">${escapeHtml(PLUGIN_META.noticeUnsupportedForks)}</div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">실행 중인 앱</span>
                    <span class="rm-sp-row-desc">${escapeHtml(hostInfo.label)} — ${escapeHtml(hostInfo.detectReason)}</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <select id="rm-adv-host-select" class="rm-sp-select" aria-label="실행 중인 앱">
                      <option value="auto" ${config.hostOverride === 'auto' ? 'selected' : ''}>자동 인식</option>
                      <option value="risuai" ${config.hostOverride === 'risuai' ? 'selected' : ''}>공식 RisuAI</option>
                      <option value="pocketrisu" ${config.hostOverride === 'pocketrisu' ? 'selected' : ''}>PocketRisu</option>
                    </select>
                  </div>
                </div>
                <div class="rm-sp-row">
                  <div class="rm-sp-row-text">
                    <span class="rm-sp-row-title">RisuAI · PocketRisu 필수 권한 4종</span>
                    <span class="rm-sp-row-desc">${escapeHtml(permSummaryText)} · 팝업 표시를 위해 설정창이 잠시 닫혔다가 자동 복귀합니다.</span>
                  </div>
                  <div class="rm-sp-row-ctrl">
                    <button type="button" class="rm-sp-outline-btn" id="rm-adv-check-perms">권한 4종 확인</button>
                  </div>
                </div>
                <div class="rm-sp-inset">
                  <div class="rm-field">
                    <label for="rm-adv-client-id">Spotify 앱 ID (Client ID)</label>
                    <input id="rm-adv-client-id" class="rm-input" type="text" value="${escapeHtml(auth.spotify.clientId || '')}">
                  </div>
                  <div class="rm-field">
                    <label for="rm-adv-redirect-uri">로그인 연결 주소 (특별한 이유가 없으면 기본값 유지)</label>
                    <input id="rm-adv-redirect-uri" class="rm-input" type="url" value="${escapeHtml(auth.spotify.redirectUri || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI)}">
                  </div>
                  <div class="rm-row">
                    <button type="button" class="rm-btn primary" id="rm-adv-save-client">앱 설정 저장</button>
                    <button type="button" class="rm-sp-outline-btn" id="rm-adv-copy-backup">안전 설정 백업 복사</button>
                  </div>
                </div>
              </section>
        `;
        } else if (activeTab === 'creator') {
          // ===================== 3. 제작자 스튜디오 탭 =====================
          activeBodyHtml = creatorTab.renderHtml(catalog);
        } else {
          // ===================== 4. 진단 로그 탭 =====================
          activeBodyHtml = `
              <section class="rm-sp-section">
                <h2 class="rm-sp-sec-head">진단 기록 <span class="rm-sp-badge muted">최근 ${logCount}건</span></h2>
                <div class="rm-sp-inset">
                  <div class="rm-sp-row">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">실행 환경 요약</span>
                      <span class="rm-sp-row-desc">${escapeHtml(PLUGIN_META.displayName)} v${escapeHtml(PLUGIN_META.version)} by ${escapeHtml(PLUGIN_META.brand)} · 앱: ${escapeHtml(hostInfo.label)} · 테마: ${escapeHtml(activeTheme.name)}</span>
                    </div>
                    <div class="rm-sp-row-ctrl">
                      <button type="button" class="rm-btn primary" id="rm-set-copy-log">진단 로그 복사 (비밀키 제외)</button>
                      <button type="button" class="rm-sp-outline-btn" id="rm-set-clear-log">로그 비우기</button>
                    </div>
                  </div>
                  <pre class="rm-log-box" id="rm-set-log-box">${escapeHtml(diagnostics ? diagnostics.formatReportText({ version: PLUGIN_META.version, hostLabel: hostInfo.label }) : '(로그 없음)')}</pre>
                </div>
              </section>
        `;
        }

        const headerCopy = TAB_HEADER_COPY[activeTab] || TAB_HEADER_COPY.general;
        const styleMounted = ensureModalStylesheet(doc, activeTheme);
        const existingRoot = typeof doc.getElementById === 'function' ? doc.getElementById('rm-settings-root') : null;

        if (existingRoot && styleMounted) {
          existingRoot.setAttribute('data-rm-tab', activeTab);
          existingRoot.setAttribute('data-rm-theme', activeTheme.id);
          const crestEl = doc.getElementById('rm-settings-logo-crest');
          if (crestEl) crestEl.innerHTML = buildThemedLogoSvg(activeTheme, 30);
          const titleEl = doc.getElementById('rm-settings-title');
          if (titleEl) titleEl.textContent = headerCopy.title;
          const subEl = doc.getElementById('rm-settings-subtitle');
          if (subEl) subEl.textContent = headerCopy.subtitle;

          const tabMap = [
            ['rm-tab-general', 'general', '일반 설정'],
            ['rm-tab-advanced', 'advanced', '고급 설정'],
            ['rm-tab-creator', 'creator', '제작자 스튜디오'],
            ['rm-tab-logs', 'logs', `진단 로그${logCount ? ` (${logCount})` : ''}`]
          ];
          for (const [tid, tkey, tlabel] of tabMap) {
            const btn = doc.getElementById(tid);
            if (btn) {
              btn.className = `rm-btn ${activeTab === tkey ? 'active' : ''}`;
              btn.textContent = tlabel;
            }
          }

          const contentEl = doc.getElementById('rm-tab-content');
          if (contentEl) contentEl.innerHTML = activeBodyHtml;
          const submodalSlot = doc.getElementById('rm-submodal-slot');
          if (submodalSlot) submodalSlot.innerHTML = catalogModalHtml;
          const clEl = doc.getElementById('rm-changelog-modal');
          if (clEl) clEl.hidden = !changelogModalOpen;
        } else {
          const shellHtml = `
          <div class="rm-sp-page" id="rm-settings-root" data-rm-view="settings" data-rm-tab="${activeTab}" data-rm-theme="${escapeHtml(activeTheme.id)}">
            <div class="rm-sp-shell">
              <header class="rm-sp-header">
                <div class="rm-sp-title-wrap">
                  <div class="rm-crest" id="rm-settings-logo-crest">${buildThemedLogoSvg(activeTheme, 30)}</div>
                  <div>
                    <h1 id="rm-settings-title">${escapeHtml(headerCopy.title)}</h1>
                    <div class="rm-sp-title-sub" id="rm-settings-subtitle">${escapeHtml(headerCopy.subtitle)}</div>
                    <div style="margin-top:6px;">
                      <span class="rm-brand-pill"><img class="rm-brand-mark" src="${BRAND_LOGO_DATA_URI}" width="18" height="18" alt="MiroseV">v${escapeHtml(PLUGIN_META.version)} · by ${escapeHtml(BRAND_META.brand)}</span>
                    </div>
                  </div>
                </div>
                <div class="rm-row">
                  <button type="button" class="rm-sp-outline-btn" id="rm-open-changelog">변경 사항 · 설명서</button>
                  <button type="button" class="rm-sp-outline-btn" id="rm-set-close">닫기 ✕</button>
                </div>
              </header>

              <nav class="rm-sp-tabs" aria-label="설정 탭">
                <button type="button" class="rm-btn ${activeTab === 'general' ? 'active' : ''}" id="rm-tab-general">일반 설정</button>
                <button type="button" class="rm-btn ${activeTab === 'advanced' ? 'active' : ''}" id="rm-tab-advanced">고급 설정</button>
                <button type="button" class="rm-btn ${activeTab === 'creator' ? 'active' : ''}" id="rm-tab-creator">제작자 스튜디오</button>
                <button type="button" class="rm-btn ${activeTab === 'logs' ? 'active' : ''}" id="rm-tab-logs">진단 로그${logCount ? ` (${logCount})` : ''}</button>
              </nav>

              <div id="rm-settings-banner" class="rm-banner"></div>
              <div id="rm-tab-content">${activeBodyHtml}</div>

              <footer class="rm-brand-card" id="rm-brand-footer" aria-label="브랜드 및 프로젝트 정보">
                <img class="rm-brand-banner" src="${BRAND_BANNER_DATA_URI}" width="520" height="223" loading="lazy" decoding="async" alt="MiroseV Brand Banner">
                <div class="rm-brand-body">
                  <div class="rm-brand-head">
                    <img class="rm-brand-avatar" src="${BRAND_CHARACTER_DATA_URI}" width="48" height="48" loading="lazy" decoding="async" alt="MiroseV">
                    <div class="rm-sp-row-text">
                      <span class="rm-sp-row-title">${escapeHtml(PLUGIN_META.headerDisplayName)}</span>
                      <span class="rm-sp-row-desc">공식 RisuAI · PocketRisu 전용 · 네이티브 자동 업데이트 지원 · GNU AGPL-3.0</span>
                    </div>
                  </div>
                  <div class="rm-brand-links">
                    <div class="rm-field">
                      <label for="rm-brand-repo-url">프로젝트 GitHub 저장소 (자동 업데이트 원본)</label>
                      <div class="rm-brand-link-row">
                        <input id="rm-brand-repo-url" class="rm-input rm-brand-url" type="text" readonly value="${escapeHtml(BRAND_META.repoUrl)}">
                        <button type="button" class="rm-sp-outline-btn" id="rm-brand-open-repo">GitHub 열기 ↗</button>
                        <button type="button" class="rm-sp-outline-btn" id="rm-brand-copy-repo">주소 복사</button>
                      </div>
                    </div>
                    <div class="rm-field">
                      <label for="rm-brand-profile-url">제작자 MiroseV 프로필</label>
                      <div class="rm-brand-link-row">
                        <input id="rm-brand-profile-url" class="rm-input rm-brand-url" type="text" readonly value="${escapeHtml(BRAND_META.profileUrl)}">
                        <button type="button" class="rm-sp-outline-btn" id="rm-brand-open-profile">MiroseV 열기 ↗</button>
                        <button type="button" class="rm-sp-outline-btn" id="rm-brand-copy-profile">주소 복사</button>
                      </div>
                    </div>
                  </div>
                </div>
              </footer>
            </div>
            <div id="rm-submodal-slot">${catalogModalHtml}</div>
            ${buildChangelogModalHtml()}
            <div id="rm-pending-bar" class="rm-pending-bar" role="region" aria-label="변경 대기 설정">
              <span id="rm-pending-summary" class="rm-pending-summary"></span>
              <div class="rm-pending-actions">
                <button type="button" class="rm-sp-outline-btn" id="rm-draft-discard">변경 취소</button>
                <button type="button" class="rm-btn primary" id="rm-draft-apply">변경 적용</button>
              </div>
            </div>
            <div id="rm-floating-toast" class="rm-floating-toast" role="status" aria-live="polite"></div>
          </div>`;
          doc.body.innerHTML = styleMounted ? shellHtml : `${getModalStylesheet(activeTheme)}${shellHtml}`;
        }

        syncPendingBar(doc);

        if (initialBanner) {
          setBanner(doc, initialBanner.type, initialBanner.message);
        } else if (hostInfo.unsupportedForkDetected) {
          setBanner(doc, 'error', PLUGIN_META.noticeUnsupportedForks);
        }

        bindEvents(doc, config, auth, conn, catalog, hostInfo.label);
        return true;
      }

      function bindEvents(doc, config, auth, conn, catalog, hostLabel = '') {
        const byId = (id) => doc.getElementById(id);

        const notifyConfig = async () => {
          if (typeof onConfigChanged === 'function') await onConfigChanged();
        };

        const openChangelogBtn = byId('rm-open-changelog');
        if (openChangelogBtn) openChangelogBtn.onclick = () => openChangelog();

        const changelogCloseTop = byId('rm-changelog-close-top');
        if (changelogCloseTop) changelogCloseTop.onclick = () => closeChangelog();

        const changelogConfirmBtn = byId('rm-changelog-confirm');
        if (changelogConfirmBtn) changelogConfirmBtn.onclick = () => closeChangelog();

        const changelogBackdrop = byId('rm-changelog-modal');
        if (changelogBackdrop) {
          changelogBackdrop.onclick = (ev) => {
            if (ev && ev.target === changelogBackdrop) closeChangelog();
          };
        }

        const closeBtn = byId('rm-set-close');
        if (closeBtn) closeBtn.onclick = () => close();

        const applyDraftBtn = byId('rm-draft-apply');
        if (applyDraftBtn) {
          applyDraftBtn.onclick = async () => {
            try {
              await commitPendingDraft(doc, { silent: false });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '변경 사항 적용 실패'));
            }
          };
        }

        const discardDraftBtn = byId('rm-draft-discard');
        if (discardDraftBtn) {
          discardDraftBtn.onclick = async () => {
            await discardPendingDraft(doc);
          };
        }

        const toggleSwitchInPlace = (btn, nextVal) => {
          if (!btn) return;
          if (btn.classList && typeof btn.classList.toggle === 'function') {
            btn.classList.toggle('on', Boolean(nextVal));
          } else {
            btn.className = `rm-sp-switch ${nextVal ? 'on' : ''}`;
          }
          if (typeof btn.setAttribute === 'function') {
            btn.setAttribute('aria-checked', nextVal ? 'true' : 'false');
          }
        };

        const switchTab = async (nextTab) => {
          if (!VALID_TABS.has(nextTab) || activeTab === nextTab) return;
          activeTab = nextTab;
          catalogModalOpen = false;
          if (activeTab === 'creator') {
            await creatorTab.syncFromCurrentBot({ overwrite: false });
          }
          await render(null, { useCachedCatalogOnly: true });
        };

        const tabGenBtn = byId('rm-tab-general');
        if (tabGenBtn) tabGenBtn.onclick = () => switchTab('general');

        const tabAdvBtn = byId('rm-tab-advanced');
        if (tabAdvBtn) tabAdvBtn.onclick = () => switchTab('advanced');

        const tabCrBtn = byId('rm-tab-creator');
        if (tabCrBtn) tabCrBtn.onclick = () => switchTab('creator');

        const tabLogsBtn = byId('rm-tab-logs');
        if (tabLogsBtn) tabLogsBtn.onclick = () => switchTab('logs');

        const brandOpenRepoBtn = byId('rm-brand-open-repo');
        if (brandOpenRepoBtn) {
          brandOpenRepoBtn.onclick = async () => {
            const res = await openExternalWithFallback(hostAdapter.getApi(), BRAND_META.repoUrl, {
              selectEl: byId('rm-brand-repo-url'),
              docRef: doc,
              label: 'RisuPotify GitHub 저장소'
            });
            setBanner(doc, res.type, res.message);
          };
        }

        const brandCopyRepoBtn = byId('rm-brand-copy-repo');
        if (brandCopyRepoBtn) {
          brandCopyRepoBtn.onclick = async () => {
            const ok = await copyTextReliable(BRAND_META.repoUrl, byId('rm-brand-repo-url'), doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? `GitHub 저장소 주소(${BRAND_META.repoUrl})를 복사했습니다.`
                : '자동 복사가 제한된 환경입니다. 주소 칸을 길게 눌러 직접 복사해 주세요.'
            );
          };
        }

        const brandOpenProfileBtn = byId('rm-brand-open-profile');
        if (brandOpenProfileBtn) {
          brandOpenProfileBtn.onclick = async () => {
            const res = await openExternalWithFallback(hostAdapter.getApi(), BRAND_META.profileUrl, {
              selectEl: byId('rm-brand-profile-url'),
              docRef: doc,
              label: 'MiroseV GitHub 프로필'
            });
            setBanner(doc, res.type, res.message);
          };
        }

        const brandCopyProfileBtn = byId('rm-brand-copy-profile');
        if (brandCopyProfileBtn) {
          brandCopyProfileBtn.onclick = async () => {
            const ok = await copyTextReliable(BRAND_META.profileUrl, byId('rm-brand-profile-url'), doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? `MiroseV 프로필 주소(${BRAND_META.profileUrl})를 복사했습니다.`
                : '자동 복사가 제한된 환경입니다. 주소 칸을 길게 눌러 직접 복사해 주세요.'
            );
          };
        }

        const runPermissionCheck = async (btn) => {
          if (typeof onRequestPermissions !== 'function') return;
          if (btn) btn.disabled = true;
          try {
            setBanner(
              doc,
              'ok',
              '권한 4종(DB 읽기 · 화면 제어 · 스크립트 훅 · DB 쓰기)을 확인합니다. 팝업 표시를 위해 설정창이 잠시 닫혔다가 자동 복귀합니다...'
            );
            const res = await onRequestPermissions({ forceHide: true });
            const summary = [
              `DB 읽기: ${res.dbRead ? '허용' : '미확인'}`,
              `DB 쓰기: ${res.dbWrite ? '허용' : '미승인'}`,
              `화면(DOM): ${res.mainDom ? '허용' : '미승인'}`,
              `스크립트 훅: ${res.replacer ? '허용' : '미승인'}`
            ].join(' · ');
            if (!res.supported && res.dbWrite) {
              await render(
                {
                  type: 'ok',
                  message: `현재 환경(PocketRisu)은 별도 권한 팝업 없이 바로 사용할 수 있습니다. (${summary})`
                },
                { useCachedCatalogOnly: true }
              );
            } else if (!res.denied || res.denied.length === 0) {
              await render(
                {
                  type: 'ok',
                  message: `필수 권한 4종을 모두 확인했습니다! (${summary})`
                },
                { useCachedCatalogOnly: true }
              );
            } else {
              await render(
                {
                  type: 'warn',
                  message: `일부 권한이 아직 허용되지 않았습니다 (${res.denied.join(', ')}). (${summary})`
                },
                { useCachedCatalogOnly: true }
              );
            }
          } catch (err) {
            setBanner(doc, 'error', formatErr(err, '권한 확인 중 오류가 발생했습니다.'));
          } finally {
            if (btn) btn.disabled = false;
          }
        };

        const setCheckPermsBtn = byId('rm-set-check-perms');
        if (setCheckPermsBtn) {
          setCheckPermsBtn.onclick = () => runPermissionCheck(setCheckPermsBtn);
        }

        const advCheckPermsBtn = byId('rm-adv-check-perms');
        if (advCheckPermsBtn) {
          advCheckPermsBtn.onclick = () => runPermissionCheck(advCheckPermsBtn);
        }

        // ---------------- 제작자 스튜디오 탭 ----------------
        if (activeTab === 'creator') {
          creatorTab.bindEvents(doc, {
            catalogInfo: catalog,
            setBanner,
            rerender: render,
            formatErr
          });
          return;
        }

        // ---------------- 진단 로그 탭 ----------------
        if (activeTab === 'logs') {
          const copyLogBtn = byId('rm-set-copy-log');
          if (copyLogBtn) {
            copyLogBtn.onclick = async () => {
              const text = diagnostics
                ? diagnostics.formatReportText({ version: PLUGIN_META.version, hostLabel })
                : '';
              const ok = await copyTextReliable(text, null, doc);
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok
                  ? '비밀키가 제외된 진단 로그를 클립보드에 복사했습니다.'
                  : '클립보드 자동 복사가 제한된 환경입니다.'
              );
            };
          }
          const clearLogBtn = byId('rm-set-clear-log');
          if (clearLogBtn) {
            clearLogBtn.onclick = async () => {
              if (diagnostics) diagnostics.clear();
              await render({ type: 'ok', message: '진단 로그를 비웠습니다.' });
            };
          }
          return;
        }

        // ---------------- 고급 설정 탭 ----------------
        if (activeTab === 'advanced') {
          const editProvSel = byId('rm-adv-edit-provider');
          if (editProvSel) {
            editProvSel.onchange = async () => {
              editingProvider = EXTERNAL_PROVIDER_IDS.includes(editProvSel.value)
                ? editProvSel.value
                : 'openai';
              await render();
            };
          }

          const saveProvBtn = byId('rm-adv-save-provider');
          if (saveProvBtn) {
            saveProvBtn.onclick = async () => {
              const pid = editingProvider;
              const meta = getProviderMeta(pid);
              const nextProviders = {
                ...(config.llmProviders || {}),
                [pid]: { ...(config.llmProviders && config.llmProviders[pid]) }
              };
              const modelVal = (byId('rm-adv-provider-model')?.value || '').trim() || meta.defaultModel;
              nextProviders[pid].model = modelVal;
              if (pid === 'custom') {
                nextProviders.custom.endpoint = (byId('rm-adv-provider-endpoint')?.value || '').trim();
              }
              if (pid === 'vertex') {
                nextProviders.vertex.location =
                  (byId('rm-adv-vertex-location')?.value || '').trim() || 'us-central1';
                nextProviders.vertex.project = (byId('rm-adv-vertex-project')?.value || '').trim();
              }

              await storage.setConfig({ llmProviders: nextProviders });

              const newKey = (byId('rm-adv-provider-apikey')?.value || '').trim();
              if (newKey) {
                await storage.updateAuth((prev) => {
                  const nextKeys = { ...(prev.externalKeys || {}), [pid]: newKey };
                  if (pid === 'gemini_decision' && !nextKeys.gemini) nextKeys.gemini = newKey;
                  if (pid === 'gemini' && !nextKeys.gemini_decision) nextKeys.gemini_decision = newKey;
                  if (
                    pid === 'openrouter_gemini_decision' ||
                    pid === 'openrouter_jev' ||
                    pid === 'openrouter'
                  ) {
                    if (!nextKeys.openrouter_gemini_decision) nextKeys.openrouter_gemini_decision = newKey;
                    if (!nextKeys.openrouter_jev) nextKeys.openrouter_jev = newKey;
                    if (!nextKeys.openrouter) nextKeys.openrouter = newKey;
                  }
                  return { ...prev, externalKeys: nextKeys };
                });
              }
              await notifyConfig();
              await render({
                type: 'ok',
                message: `${meta.shortLabel} 설정을 저장했습니다. (API 키는 안전 영역에 격리 보관)`
              });
            };
          }

          const clearProvKeyBtn = byId('rm-adv-clear-provider-key');
          if (clearProvKeyBtn) {
            clearProvKeyBtn.onclick = async () => {
              const pid = editingProvider;
              const meta = getProviderMeta(pid);
              await storage.updateAuth((prev) => {
                const nextKeys = { ...(prev.externalKeys || {}), [pid]: '' };
                if (pid === 'gemini_decision' || pid === 'gemini') {
                  nextKeys.gemini_decision = '';
                  nextKeys.gemini = '';
                }
                if (
                  pid === 'openrouter_gemini_decision' ||
                  pid === 'openrouter_jev' ||
                  pid === 'openrouter'
                ) {
                  nextKeys.openrouter_gemini_decision = '';
                  nextKeys.openrouter_jev = '';
                  nextKeys.openrouter = '';
                }
                return { ...prev, externalKeys: nextKeys, externalLlm: { apiKey: '' } };
              });
              await notifyConfig();
              await render({
                type: 'ok',
                message: `저장된 ${meta.shortLabel} API 키를 삭제했습니다.`
              });
            };
          }

          const roleAutoSel = byId('rm-adv-role-auto');
          if (roleAutoSel) {
            roleAutoSel.onchange = () => {
              const nextModel = roleAutoSel.value;
              updateDraftField(doc, { autoSelectModel: nextModel });
              const slot = byId('rm-main-guide-slot');
              if (slot) {
                slot.innerHTML =
                  nextModel === 'main'
                    ? `<div class="rm-sp-inset"><div class="rm-field"><label for="rm-main-prompt-guide">메인 모델 (내부 BGM 태그 삽입) 안내문 — 글로벌 노트/작가의 노트에 붙여넣기</label><textarea id="rm-main-prompt-guide" class="rm-textarea" readonly>${escapeHtml(buildMainLlmPromptGuide(catalog.tracks))}</textarea><div class="rm-row"><button type="button" class="rm-sp-outline-btn" id="rm-copy-main-guide">메인 AI 안내문 복사</button></div></div></div>`
                    : '';
                const copyBtn = byId('rm-copy-main-guide');
                if (copyBtn) {
                  copyBtn.onclick = async () => {
                    const ta = byId('rm-main-prompt-guide');
                    const ok = await copyTextReliable(ta ? ta.value : '', ta, doc);
                    setBanner(
                      doc,
                      ok ? 'ok' : 'warn',
                      ok ? '메인 AI 프롬프트 안내문을 복사했습니다.' : '자동 복사가 제한된 환경입니다.'
                    );
                  };
                }
              }
            };
          }

          const roleRecSel = byId('rm-adv-role-rec');
          if (roleRecSel) {
            roleRecSel.onchange = () => {
              updateDraftField(doc, { creatorRecommendModel: roleRecSel.value });
            };
          }

          const roleTagSel = byId('rm-adv-role-tag');
          if (roleTagSel) {
            roleTagSel.onchange = () => {
              updateDraftField(doc, { creatorTagModel: roleTagSel.value });
            };
          }

          const copyMainGuideBtn = byId('rm-copy-main-guide');
          if (copyMainGuideBtn) {
            copyMainGuideBtn.onclick = async () => {
              const ta = byId('rm-main-prompt-guide');
              const ok = await copyTextReliable(ta ? ta.value : '', ta, doc);
              setBanner(
                doc,
                ok ? 'ok' : 'warn',
                ok ? '메인 AI 프롬프트 안내문을 복사했습니다.' : '자동 복사가 제한된 환경입니다.'
              );
            };
          }

          const keepToggle = byId('rm-adv-keep-toggle');
          if (keepToggle) {
            keepToggle.onclick = () => {
              const nextVal = !(draftConfig && draftConfig.strictKeepBias);
              updateDraftField(doc, { strictKeepBias: nextVal });
              toggleSwitchInPlace(keepToggle, nextVal);
            };
          }

          const cdSel = byId('rm-adv-cd-select');
          if (cdSel) {
            cdSel.onchange = () => {
              updateDraftField(doc, { cooldownTurns: Number(cdSel.value) || 0 });
            };
          }

          const turnsSel = byId('rm-adv-turns-select');
          if (turnsSel) {
            turnsSel.onchange = () => {
              updateDraftField(doc, { recentTurns: Number(turnsSel.value) || 4 });
            };
          }

          const hostSel = byId('rm-adv-host-select');
          if (hostSel) {
            hostSel.onchange = () => {
              updateDraftField(doc, { hostOverride: hostSel.value });
            };
          }

          const saveClientBtn = byId('rm-adv-save-client');
          if (saveClientBtn) {
            saveClientBtn.onclick = async () => {
              try {
                await spotifyAuth.saveClientSettings({
                  clientId: byId('rm-adv-client-id')?.value || '',
                  redirectUri: byId('rm-adv-redirect-uri')?.value || SPOTIFY_CONSTANTS.DEFAULT_REDIRECT_URI
                });
                await render({ type: 'ok', message: 'Spotify 앱 설정을 저장했습니다.' });
              } catch (err) {
                setBanner(doc, 'error', formatErr(err, '저장 실패'));
              }
            };
          }

          const backupBtn = byId('rm-adv-copy-backup');
          if (backupBtn) {
            backupBtn.onclick = async () => {
              const backup = await storage.exportSafeBackup();
              const copied = await copyTextReliable(JSON.stringify(backup, null, 2), null, doc);
              setBanner(
                doc,
                copied ? 'ok' : 'warn',
                copied
                  ? '비밀키·토큰이 제외된 안전 설정 백업을 클립보드에 복사했습니다.'
                  : '클립보드 자동 복사가 차단된 환경입니다.'
              );
            };
          }
          return;
        }

        // ---------------- 일반 설정 탭 ----------------
        const gotoAdvBtn = byId('rm-set-goto-advanced');
        if (gotoAdvBtn) gotoAdvBtn.onclick = () => switchTab('advanced');

        const themeSelect = byId('rm-set-theme-select');
        if (themeSelect) {
          themeSelect.onchange = () => {
            const nextMode = THEME_PALETTES[themeSelect.value] ? themeSelect.value : 'spotify';
            updateDraftField(doc, { themeMode: nextMode });
          };
        }

        const openCatModalBtn = byId('rm-set-open-catalog-modal');
        if (openCatModalBtn) {
          openCatModalBtn.onclick = async () => {
            catalogModalOpen = true;
            await render(null, { useCachedCatalogOnly: true });
          };
        }

        const closeCatModalBtn = byId('rm-set-close-catalog-modal');
        if (closeCatModalBtn) {
          closeCatModalBtn.onclick = async () => {
            catalogModalOpen = false;
            await render(null, { useCachedCatalogOnly: true });
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-set-cat-play]')) {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-rm-set-cat-play'));
            const tr = catalog.tracks[idx];
            if (!tr) return;
            try {
              await spotifyConnect.play(tr, {
                deviceId: config.preferredDeviceId || undefined,
                repeat: config.defaultRepeat !== false,
                autoRecoverDevice: true
              });
              setBanner(doc, 'ok', `▶ 미리듣기 재생 중: ${tr.title}`);
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '미리듣기 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-set-cat-del]')) {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-rm-set-cat-del'));
            const tr = catalog.tracks[idx];
            if (!tr || !catalogResolver || typeof catalogResolver.deleteTrackFromCurrentBot !== 'function') return;
            await catalogResolver.deleteTrackFromCurrentBot(tr);
            await creatorTab.syncFromCurrentBot({ overwrite: true });
            await notifyConfig();
            await render({ type: 'ok', message: `"${tr.title}" 곡을 현재 봇 목록에서 삭제했습니다.` });
          };
        }

        const openWizBtn = byId('rm-set-open-wizard');
        if (openWizBtn) {
          openWizBtn.onclick = async () => {
            if (typeof onOpenWizard === 'function') {
              await onOpenWizard(conn.hasClientId ? 2 : 1);
            }
          };
        }

        const openDashBtn = byId('rm-set-open-dashboard');
        if (openDashBtn) {
          openDashBtn.onclick = async () => {
            const res = await openExternalWithFallback(
              hostAdapter.getApi(),
              SPOTIFY_CONSTANTS.DEVELOPER_DASHBOARD_URL,
              { docRef: doc, label: 'Spotify 개발자 페이지' }
            );
            setBanner(doc, res.type, res.message);
          };
        }

        const copyDashBtn = byId('rm-set-copy-dashboard');
        if (copyDashBtn) {
          copyDashBtn.onclick = async () => {
            const ok = await copyTextReliable(
              SPOTIFY_CONSTANTS.DEVELOPER_DASHBOARD_URL,
              null,
              doc
            );
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? 'Spotify 개발자 페이지 주소(https://developer.spotify.com/dashboard)를 복사했습니다.'
                : '클립보드 자동 복사가 차단된 환경입니다.'
            );
          };
        }

        const openSpBtn = byId('rm-set-open-spotify');
        if (openSpBtn) {
          openSpBtn.onclick = async () => {
            const res = await openExternalWithFallback(
              hostAdapter.getApi(),
              SPOTIFY_CONSTANTS.WEB_PLAYER_URL,
              { docRef: doc, label: 'Spotify 웹 플레이어' }
            );
            setBanner(doc, res.type, res.message);
          };
        }

        const copySpBtn = byId('rm-set-copy-spotify');
        if (copySpBtn) {
          copySpBtn.onclick = async () => {
            const ok = await copyTextReliable(SPOTIFY_CONSTANTS.WEB_PLAYER_URL, null, doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok ? 'Spotify 주소(https://open.spotify.com/)를 복사했습니다.' : '클립보드 자동 복사가 차단된 환경입니다.'
            );
          };
        }

        const disconnectBtn = byId('rm-set-disconnect');
        if (disconnectBtn) {
          disconnectBtn.onclick = async () => {
            await spotifyAuth.disconnect({ keepClientConfig: true });
            cachedDevices = [];
            cachedState = null;
            cachedPlaylists = [];
            if (typeof onAuthChanged === 'function') await onAuthChanged();
            await render({ type: 'ok', message: 'Spotify 계정 연결을 해제했습니다. (Client ID는 유지됩니다)' });
          };
        }

        const autoDjToggle = byId('rm-set-autodj-toggle');
        if (autoDjToggle) {
          autoDjToggle.onclick = () => {
            const nextVal = !(draftConfig ? draftConfig.globalAutoDjEnabled : config.globalAutoDjEnabled);
            updateDraftField(doc, { globalAutoDjEnabled: nextVal });
            toggleSwitchInPlace(autoDjToggle, nextVal);
          };
        }

        const shuffleContToggle = byId('rm-set-shuffle-continue');
        if (shuffleContToggle) {
          shuffleContToggle.onclick = () => {
            const nextVal = !(draftConfig ? draftConfig.playlistShuffleContinue : config.playlistShuffleContinue);
            updateDraftField(doc, { playlistShuffleContinue: nextVal });
            toggleSwitchInPlace(shuffleContToggle, nextVal);
          };
        }

        const autoDjLoadPlBtn = byId('rm-set-autodj-load-pl');
        if (autoDjLoadPlBtn) {
          autoDjLoadPlBtn.onclick = async () => {
            try {
              autoDjPlaylists = await spotifyConnect.getMyPlaylists(50);
              await render({
                type: autoDjPlaylists.length ? 'ok' : 'warn',
                message: autoDjPlaylists.length
                  ? `내 플레이리스트 ${autoDjPlaylists.length}개를 불러왔습니다. 기본 오토 DJ로 쓸 플레이리스트를 눌러 주세요.`
                  : '가져올 본인 소유/협업 플레이리스트가 없습니다.'
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '플레이리스트 목록 조회 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-autodj-pl-id]')) {
          btn.onclick = async () => {
            if (!catalogResolver) return;
            try {
              const id = btn.getAttribute('data-rm-autodj-pl-id') || '';
              const name = btn.getAttribute('data-rm-autodj-pl-name') || id;
              setBanner(doc, 'ok', `"${name}" 곡 목록을 50곡씩 불러오는 중...`);
              const items =
                typeof spotifyConnect.getPlaylistItemsAll === 'function'
                  ? await spotifyConnect.getPlaylistItemsAll(id, 500, {
                      delayMs: 200,
                      onProgress: (p) => {
                        setBanner(doc, 'ok', `"${name}" 곡 목록 불러오는 중... (${p.loaded}곡 / 최대 ${p.maxItems}곡)`);
                      }
                    })
                  : await spotifyConnect.getPlaylistItems(id, 50);
              const saved = await catalogResolver.saveGlobalAutoDj({
                sourceType: 'playlist',
                sourceId: id,
                sourceName: name,
                contextUri: `spotify:playlist:${id}`,
                items
              });
              autoDjPlaylists = [];
              await notifyConfig();
              await render({
                type: 'ok',
                message: `"${saved.sourceName}" (${saved.total}곡)을 기본 오토 DJ로 지정했습니다!${saved.untaggedCount > 0 ? ` 이제 [✨ AI 1회 분위기 태깅]을 눌러 두시면 선곡 정확도가 크게 올라갑니다.` : ''}`
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '오토 DJ 플레이리스트 저장 실패'));
            }
          };
        }

        const autoDjLoadLikedBtn = byId('rm-set-autodj-load-liked');
        if (autoDjLoadLikedBtn) {
          autoDjLoadLikedBtn.onclick = async () => {
            if (!catalogResolver) return;
            try {
              setBanner(doc, 'ok', '내 Spotify 좋아요 표시한 곡을 50곡씩 불러오는 중...');
              const items = await spotifyConnect.getLikedTracks(500, {
                delayMs: 200,
                onProgress: (p) => {
                  setBanner(doc, 'ok', `좋아요 표시한 곡 불러오는 중... (${p.loaded}곡 / 최대 ${p.maxItems}곡)`);
                }
              });
              if (!items.length) {
                setBanner(doc, 'warn', '불러올 좋아요 표시한 곡이 없습니다.');
                return;
              }
              const saved = await catalogResolver.saveGlobalAutoDj({
                sourceType: 'liked',
                sourceId: 'liked',
                sourceName: '좋아요 표시한 곡',
                contextUri: '',
                items
              });
              autoDjPlaylists = [];
              await notifyConfig();
              await render({
                type: 'ok',
                message: `좋아요 표시한 곡 ${saved.total}곡을 기본 오토 DJ로 지정했습니다!${saved.untaggedCount > 0 ? ' [✨ AI 1회 분위기 태깅]을 1회 실행해 두세요.' : ''}`
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '좋아요 표시한 곡 불러오기 실패'));
            }
          };
        }

        const autoDjTagStopBtn = byId('rm-set-autodj-tag-stop');
        if (autoDjTagStopBtn) {
          autoDjTagStopBtn.onclick = () => {
            autoDjTagAbortRequested = true;
            setBanner(doc, 'warn', '현재 진행 중인 배치 저장 후 태깅을 중단합니다...');
          };
        }

        const autoDjTagRunBtn = byId('rm-set-autodj-tag-run');
        if (autoDjTagRunBtn) {
          autoDjTagRunBtn.onclick = async () => {
            if (!catalogResolver || autoDjTaggingRunning) return;
            autoDjTaggingRunning = true;
            autoDjTagAbortRequested = false;
            try {
              await render({
                type: 'ok',
                message: '미분류 곡의 분위기와 어울리는 장면을 AI가 연속 분석·캐시하는 중입니다...'
              });
              const res = await tagUntaggedAutoDjTracks({
                hostAdapter,
                storage,
                catalogResolver,
                diagnostics,
                delayMs: 400,
                shouldAbort: () => autoDjTagAbortRequested,
                onProgress: (p) => {
                  const curDoc = getDocument();
                  if (!curDoc) return;
                  setBanner(
                    curDoc,
                    'ok',
                    `[${p.batchIndex}/${p.totalBatches}배치 · ${p.batchSize}곡 단위] ${p.providerLabel} 분위기 태깅 중... (${p.processedTargets}/${p.totalTargets}곡 처리 · 누적 ${p.taggedNow}곡 저장)`
                  );
                }
              });
              await notifyConfig();
              const doneMsg = res.aborted
                ? `태깅을 중단했습니다. 이번 실행에서 ${res.taggedNow}곡을 저장했습니다. (전체 ${res.totalTagged}/${res.totalTracks}곡 완료 · 남은 ${res.remainingUntagged}곡은 나중에 이어서 태깅 가능)`
                : res.taggedNow > 0
                  ? `${res.providerLabel}로 ${res.taggedNow}곡 분위기 태깅을 캐시했습니다! (${res.batchSize}곡/배치 · 전체 ${res.totalTagged}/${res.totalTracks}곡 완료${res.remainingUntagged > 0 ? ` · 남은 ${res.remainingUntagged}곡은 다시 누르면 이어서 처리됩니다` : ''})`
                  : `이미 모든 곡(${res.totalTagged}/${res.totalTracks}곡)의 분위기 태깅이 캐시되어 있습니다!`;
              autoDjTaggingRunning = false;
              autoDjTagAbortRequested = false;
              await render({
                type: res.aborted ? 'warn' : 'ok',
                message: doneMsg
              });
            } catch (err) {
              autoDjTaggingRunning = false;
              autoDjTagAbortRequested = false;
              await render({
                type: 'error',
                message: formatErr(err, '오토 DJ AI 자동 태깅 실패')
              });
            }
          };
        }

        const autoDjClearBtn = byId('rm-set-autodj-clear');
        if (autoDjClearBtn) {
          autoDjClearBtn.onclick = async () => {
            if (!catalogResolver) return;
            await catalogResolver.clearGlobalAutoDj();
            autoDjPlaylists = [];
            await notifyConfig();
            await render({ type: 'ok', message: '기본 오토 DJ 지정을 해제했습니다. (기존 곡 태그 캐시는 유지됩니다)' });
          };
        }

        const loadPlBtn = byId('rm-set-load-playlists');
        if (loadPlBtn) {
          loadPlBtn.onclick = async () => {
            try {
              cachedPlaylists = await spotifyConnect.getMyPlaylists(50);
              await render({
                type: cachedPlaylists.length ? 'ok' : 'warn',
                message: cachedPlaylists.length
                  ? `내 플레이리스트 ${cachedPlaylists.length}개를 불러왔습니다. 아래에서 현재 봇에 연결할 플레이리스트를 눌러 주세요.`
                  : '가져올 본인 소유/협업 플레이리스트가 없습니다.'
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '플레이리스트 목록 조회 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-link-playlist-id]')) {
          btn.onclick = async () => {
            if (!catalogResolver) return;
            try {
              const id = btn.getAttribute('data-rm-link-playlist-id') || '';
              const name = btn.getAttribute('data-rm-link-playlist-name') || id;
              setBanner(doc, 'ok', `"${name}" 곡 목록을 50곡씩 불러오는 중...`);
              const items =
                typeof spotifyConnect.getPlaylistItemsAll === 'function'
                  ? await spotifyConnect.getPlaylistItemsAll(id, 500, {
                      delayMs: 200,
                      onProgress: (p) => {
                        setBanner(doc, 'ok', `"${name}" 불러오는 중... (${p.loaded}곡 / 최대 ${p.maxItems}곡)`);
                      }
                    })
                  : await spotifyConnect.getPlaylistItems(id, 50);
              const linked = await catalogResolver.linkUserPlaylist({
                botKey: catalog.botKey,
                playlist: { id, name },
                items
              });
              await notifyConfig();
              await render({
                type: 'ok',
                message: `"${linked.playlistName}" (${linked.count}곡)을 현재 봇에 연결했습니다!`
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '플레이리스트 곡 불러오기 실패'));
            }
          };
        }

        const autoNowBtn = byId('rm-set-auto-select-now');
        if (autoNowBtn) {
          autoNowBtn.onclick = async () => {
            if (typeof onRunAutoSelect !== 'function') return;
            try {
              const res = await onRunAutoSelect({ force: true });
              await render({
                type: res && res.ok ? 'ok' : 'warn',
                message: (res && res.message) || '자동 선곡을 실행했습니다.'
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '자동 선곡 실행 실패'));
            }
          };
        }

        const sampleBtn = byId('rm-set-copy-sample-catalog');
        if (sampleBtn) {
          sampleBtn.onclick = async () => {
            const block = serializeCatalogBlock(SAMPLE_CATALOG);
            const ok = await copyTextReliable(block, null, doc);
            setBanner(
              doc,
              ok ? 'ok' : 'warn',
              ok
                ? '비활성 로어북/메모용 샘플 카탈로그를 복사했습니다!'
                : '클립보드 자동 복사가 차단된 환경입니다.'
            );
          };
        }

        const miniToggleBtn = byId('rm-set-mini-toggle');
        if (miniToggleBtn) {
          miniToggleBtn.onclick = () => {
            const nextVal = !(draftConfig ? draftConfig.showMiniPlayer : config.showMiniPlayer);
            updateDraftField(doc, { showMiniPlayer: nextVal });
            toggleSwitchInPlace(miniToggleBtn, nextVal);
          };
        }

        const toastToggleBtn = byId('rm-set-toast-toggle');
        if (toastToggleBtn) {
          toastToggleBtn.onclick = () => {
            const nextVal = !(draftConfig ? draftConfig.showToast : config.showToast);
            updateDraftField(doc, { showToast: nextVal });
            toggleSwitchInPlace(toastToggleBtn, nextVal);
          };
        }

        const dragToggleBtn = byId('rm-set-drag-toggle');
        if (dragToggleBtn) {
          dragToggleBtn.onclick = () => {
            const nextVal = !(draftConfig ? draftConfig.miniPlayerDraggable : config.miniPlayerDraggable);
            updateDraftField(doc, { miniPlayerDraggable: nextVal });
            toggleSwitchInPlace(dragToggleBtn, nextVal);
          };
        }

        const posResetBtn = byId('rm-set-pos-reset');
        if (posResetBtn) {
          posResetBtn.onclick = () => {
            updateDraftField(doc, {
              miniPlayerCollapsedPos: null,
              miniPlayerExpandedPos: null
            });
            posResetBtn.style.display = 'none';
          };
        }

        const posBtns = Array.from(doc.querySelectorAll('[data-rm-set-pos]'));
        for (const btn of posBtns) {
          btn.onclick = () => {
            const nextPos = btn.getAttribute('data-rm-set-pos');
            updateDraftField(doc, {
              miniPlayerPosition: nextPos,
              miniPlayerCollapsedPos: null,
              miniPlayerExpandedPos: null
            });
            for (const other of posBtns) {
              const active = other === btn;
              if (other.classList && typeof other.classList.toggle === 'function') {
                other.classList.toggle('active', active);
              } else {
                other.className = `rm-sp-pos-btn ${active ? 'active' : ''}`;
              }
            }
          };
        }

        const refreshBtn = byId('rm-set-refresh-player');
        if (refreshBtn) {
          refreshBtn.onclick = async () => {
            try {
              cachedDevices = await spotifyConnect.getDevices();
              cachedState = await spotifyConnect.getState();
              await render({
                type: cachedDevices.length ? 'ok' : 'warn',
                message: cachedDevices.length
                  ? `활성 기기 ${cachedDevices.length}대와 재생 상태를 불러왔습니다.`
                  : '켜진 Spotify 기기가 안 보입니다. PC/폰 Spotify 앱에서 노래를 잠깐 재생한 뒤 다시 눌러 주세요.'
              });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '상태 조회 실패'));
            }
          };
        }

        for (const btn of doc.querySelectorAll('[data-rm-set-device-id]')) {
          btn.onclick = async () => {
            const id = btn.getAttribute('data-rm-set-device-id') || '';
            const name = btn.getAttribute('data-rm-set-device-name') || '';
            await storage.setConfig({ preferredDeviceId: id, preferredDeviceName: name });
            await notifyConfig();
            await render({ type: 'ok', message: `기본 재생 기기를 "${name}"(으)로 저장했습니다.` });
          };
        }

        const playBtn = byId('rm-set-play');
        if (playBtn) {
          playBtn.onclick = async () => {
            try {
              lastTrackInput = byId('rm-set-track-input')?.value || '';
              await spotifyConnect.play(lastTrackInput, {
                deviceId: config.preferredDeviceId || undefined,
                repeat: config.defaultRepeat
              });
              cachedState = await spotifyConnect.getState().catch(() => cachedState);
              await render({ type: 'ok', message: '노래 재생 명령을 보냈습니다.' });
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '재생 실패'));
            }
          };
        }

        const resumeBtn = byId('rm-set-resume');
        if (resumeBtn) {
          resumeBtn.onclick = async () => {
            try {
              await spotifyConnect.resume(config.preferredDeviceId || undefined);
              setBanner(doc, 'ok', '재생을 이어서 시작했습니다.');
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '이어듣기 실패'));
            }
          };
        }

        const pauseBtn = byId('rm-set-pause');
        if (pauseBtn) {
          pauseBtn.onclick = async () => {
            try {
              await spotifyConnect.pause(config.preferredDeviceId || undefined);
              setBanner(doc, 'ok', '재생을 일시정지했습니다.');
            } catch (err) {
              setBanner(doc, 'error', formatErr(err, '일시정지 실패'));
            }
          };
        }

        const switchModeSel = byId('rm-set-switch-mode-select');
        if (switchModeSel) {
          switchModeSel.onchange = () => {
            const nextMode = switchModeSel.value === 'immediate' ? 'immediate' : 'queue';
            updateDraftField(doc, { autoSwitchMode: nextMode });
          };
        }

        const firstMsgSeedBtn = byId('rm-set-first-msg-seed');
        if (firstMsgSeedBtn) {
          firstMsgSeedBtn.onclick = () => {
            const curVal = draftConfig ? draftConfig.firstMessageAutoSeed !== false : config.firstMessageAutoSeed !== false;
            const nextVal = !curVal;
            updateDraftField(doc, { firstMessageAutoSeed: nextVal });
            toggleSwitchInPlace(firstMsgSeedBtn, nextVal);
          };
        }

        const repeatBtn = byId('rm-set-repeat');
        if (repeatBtn) {
          repeatBtn.onclick = () => {
            const nextRepeat = !(draftConfig ? draftConfig.defaultRepeat : config.defaultRepeat);
            updateDraftField(doc, { defaultRepeat: nextRepeat });
            toggleSwitchInPlace(repeatBtn, nextRepeat);
          };
        }

        const queueSel = byId('rm-adv-queue-select');
        if (queueSel) {
          queueSel.onchange = () => {
            updateDraftField(doc, { autoQueueCount: Number(queueSel.value) || 0 });
          };
        }

        const prioSel = byId('rm-adv-priority-select');
        if (prioSel) {
          prioSel.onchange = () => {
            updateDraftField(doc, { priorityMode: prioSel.value });
          };
        }
      }

      return {
        open,
        close,
        render,
        isOpen: () => modalOpen,
        isChangelogOpen: () => changelogModalOpen,
        openChangelog,
        closeChangelog
      };
    }

    module.exports = {
      createSettingsModal,
      TAB_HEADER_COPY
    };

  };
  __modules["ui/sprite-icons.js"] = function (require, module, exports) {
    'use strict';

    // Auto-generated by scripts/build_sprites.py (4x HiDPI 4-Theme Lossless RGBA PNG)
    const SPRITE_DATA_URI = "data:image/png;base64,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";
    const SPRITE_COUNT = 14;
    const SPRITE_ROWS = 4;
    const SPRITE_X_POSITIONS = Object.freeze({
      "spotify": "0.0000%",
      "spotify_ai": "7.6923%",
      "play_dark": "15.3846%",
      "pause_dark": "23.0769%",
      "queue": "30.7692%",
      "queue_active": "38.4615%",
      "lock": "46.1538%",
      "unlock": "53.8462%",
      "studio": "61.5385%",
      "settings": "69.2308%",
      "connect": "76.9231%",
      "connect_active": "84.6154%",
      "repeat_active": "92.3077%",
      "chevron_down": "100.0000%"
    });
    const SPRITE_Y_POSITIONS = Object.freeze({
      "spotify": "0.0000%",
      "briar": "33.3333%",
      "lily": "66.6667%",
      "bw": "100.0000%"
    });

    function getSpriteIconStyle(name, sizePx = 20, themeId = 'spotify') {
      const x = SPRITE_X_POSITIONS[name] || SPRITE_X_POSITIONS.spotify;
      const y = SPRITE_Y_POSITIONS[themeId] || SPRITE_Y_POSITIONS.spotify;
      return [
        'display:inline-block',
        `width:${sizePx}px`,
        `height:${sizePx}px`,
        'flex-shrink:0',
        'vertical-align:middle',
        `background-image:url("${SPRITE_DATA_URI}")`,
        'background-repeat:no-repeat',
        `background-size:${SPRITE_COUNT * 100}% ${SPRITE_ROWS * 100}%`,
        `background-position:${x} ${y}`,
        'pointer-events:none'
      ].join(';');
    }

    module.exports = {
      SPRITE_DATA_URI,
      SPRITE_COUNT,
      SPRITE_ROWS,
      SPRITE_X_POSITIONS,
      SPRITE_Y_POSITIONS,
      getSpriteIconStyle
    };

  };

  const { bootstrap } = __require('core/bootstrap.js');
  const __initPromise = Promise.resolve()
    .then(() => bootstrap())
    .catch((err) => {
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error('[RisuMusic] 초기화 오류:', err && err.message ? err.message : err);
      }
      return { ok: false, error: err && err.message ? err.message : String(err) };
    });

  if (typeof globalThis !== 'undefined' && typeof globalThis.__RISUMUSIC_TEST_HOOK__ === 'function') {
    globalThis.__RISUMUSIC_TEST_HOOK__({ require: __require, initPromise: __initPromise });
  }
})();
