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
