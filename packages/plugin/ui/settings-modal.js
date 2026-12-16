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
