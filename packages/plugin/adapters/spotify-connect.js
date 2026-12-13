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
   * 본인 플레이리스트에서 최대 maxItems곡(기본 100곡)을 페이지네이션으로 불러오기 (오토 DJ용)
   */
  async getPlaylistItemsAll(playlistId, maxItems = 100) {
    const cap = Math.min(200, Math.max(1, Math.round(Number(maxItems) || 100)));
    const all = [];
    let offset = 0;
    while (all.length < cap) {
      const pageLimit = Math.min(50, cap - all.length);
      const batch = await this.getPlaylistItems(playlistId, pageLimit, offset);
      all.push(...batch);
      if (batch.length < pageLimit) break;
      offset += pageLimit;
    }
    return all.slice(0, cap);
  }

  /**
   * 2026 Spotify 정책 준수: 본인 '좋아요 표시한 곡' 조회 (GET /v1/me/tracks, user-library-read 스코프 필요)
   */
  async getLikedTracks(maxItems = 100) {
    const cap = Math.min(200, Math.max(1, Math.round(Number(maxItems) || 100)));
    const all = [];
    let offset = 0;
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
      if (items.length < pageLimit) break;
      offset += pageLimit;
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

  /**
   * 본인 플레이리스트에서 최대 maxItems곡(기본 100곡)을 페이지네이션으로 불러오기 (오토 DJ용)
   */
  async getPlaylistItemsAll(playlistId, maxItems = 100) {
    const cap = Math.min(200, Math.max(1, Math.round(Number(maxItems) || 100)));
    const all = [];
    let offset = 0;
    while (all.length < cap) {
      const pageLimit = Math.min(50, cap - all.length);
      const batch = await this.getPlaylistItems(playlistId, pageLimit, offset);
      all.push(...batch);
      if (batch.length < pageLimit) break;
      offset += pageLimit;
    }
    return all.slice(0, cap);
  }

  /**
   * 2026 Spotify 정책 준수: 본인 '좋아요 표시한 곡' 조회 (GET /v1/me/tracks, user-library-read 스코프 필요)
   */
  async getLikedTracks(maxItems = 100) {
    const cap = Math.min(200, Math.max(1, Math.round(Number(maxItems) || 100)));
    const all = [];
    let offset = 0;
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
      if (items.length < pageLimit) break;
      offset += pageLimit;
    }
    return all.slice(0, cap);
  }
}

module.exports = {
  SpotifyConnectAdapter,
  parseRetryAfterSec
};
