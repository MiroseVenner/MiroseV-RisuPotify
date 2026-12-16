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
