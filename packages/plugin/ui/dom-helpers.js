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
