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
