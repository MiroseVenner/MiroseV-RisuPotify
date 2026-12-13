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
