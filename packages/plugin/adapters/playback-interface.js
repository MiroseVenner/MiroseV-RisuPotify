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
