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
