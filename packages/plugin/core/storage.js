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
