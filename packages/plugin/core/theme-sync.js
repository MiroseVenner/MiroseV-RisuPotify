'use strict';

const { UI_THEME, SPOTIFY_MARK_PATH } = require('../meta.js');

/**
 * RisuPotify 4종 화면 테마 팔레트 모듈 (사용자 수동 선택 전용)
 * - 지원 테마: 스포티파이(spotify) · 장미서재(briar) · 백합정원(lily) · 블랙앤화이트(bw)
 * - 호스트 DB 자동 감지(IPC)를 사용하지 않고 설정값으로 즉시 O(1) 결정 (Zero-Lag · Zero-IPC)
 * - 외부 CDN 폰트·이미지 의존 0건, GPU 과부하 효과 0건
 */

const THEME_ORDER = Object.freeze(['spotify', 'briar', 'lily', 'bw']);

const THEME_PALETTES = Object.freeze({
  spotify: Object.freeze({
    id: 'spotify',
    name: '스포티파이',
    ...UI_THEME,
    accentBright: '#1ED760',
    insetBg: '#1B1B1B',
    selectBg: '#2A2A2A',
    selectHover: '#333333',
    switchTrackOff: '#535353',
    switchKnob: '#FFFFFF',
    switchKnobOn: '#FFFFFF',
    outlineBorder: '#727272',
    okBorder: '#245B39',
    okText: '#BEEFD0',
    warnBorder: '#6E5528',
    warnText: '#F7DDA9',
    dangerBorder: '#733135',
    dangerText: '#F9C4C4',
    posCardBg: '#141414',
    posCardHover: '#202020',
    posCardActive: '#1D1D1D',
    posThumbBg: '#242424',
    posThumbActiveBg: '#12291A',
    logoFill: '#1ED760'
  }),
  briar: Object.freeze({
    id: 'briar',
    name: '장미서재',
    bg: '#0F1512',
    overlayBg: 'rgba(6, 10, 8, 0.88)',
    surface: '#171E1B',
    surfaceAlt: '#1F2823',
    surfaceElevated: '#25302B',
    surfaceHover: '#2B3A32',
    insetBg: '#1C2420',
    selectBg: '#25302B',
    selectHover: '#2B3A32',
    border: 'rgba(158, 139, 105, 0.28)',
    outlineBorder: 'rgba(158, 139, 105, 0.44)',
    accent: '#6D604B',
    accentHover: '#7E6F58',
    accentText: '#F5F1EA',
    accentBright: '#9E8B69',
    whiteBtnBg: '#BFB5A5',
    whiteBtnText: '#121815',
    textPrimary: '#D9D3C8',
    textSecondary: '#ABA090',
    textMuted: '#968F80',
    switchTrackOff: '#36423B',
    switchKnob: '#D9D3C8',
    switchKnobOn: '#E8E1D6',
    danger: '#A65E64',
    dangerBg: '#25181A',
    dangerBorder: '#6E3E43',
    dangerText: '#D8A8AE',
    warn: '#A88B56',
    warnBg: '#241F15',
    warnBorder: '#635232',
    warnText: '#D9D0BE',
    okBg: '#1B2821',
    okBorder: '#4B6452',
    okText: '#CBD3CA',
    posCardBg: '#131A17',
    posCardHover: '#1F2823',
    posCardActive: '#25302B',
    posThumbBg: '#202B25',
    posThumbActiveBg: '#2B3A32',
    logoFill: '#9E8B69',
    fontFamily:
      '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
  }),
  lily: Object.freeze({
    id: 'lily',
    name: '백합정원',
    bg: '#111715',
    overlayBg: 'rgba(6, 10, 8, 0.88)',
    surface: '#18211E',
    surfaceAlt: '#1F2B27',
    surfaceElevated: '#25332E',
    surfaceHover: '#2B3D36',
    insetBg: '#1C2622',
    selectBg: '#25332E',
    selectHover: '#2B3D36',
    border: 'rgba(126, 169, 146, 0.26)',
    outlineBorder: 'rgba(126, 169, 146, 0.42)',
    accent: '#466D5B',
    accentHover: '#537F6B',
    accentText: '#F2F7F4',
    accentBright: '#7EA992',
    whiteBtnBg: '#B8C5BD',
    whiteBtnText: '#111715',
    textPrimary: '#D8DFD9',
    textSecondary: '#A2B1A9',
    textMuted: '#8A9D93',
    switchTrackOff: '#34433D',
    switchKnob: '#D8DFD9',
    switchKnobOn: '#E4EBE6',
    danger: '#A6636B',
    dangerBg: '#25181A',
    dangerBorder: '#6E3F45',
    dangerText: '#D8A8AE',
    warn: '#A89A68',
    warnBg: '#232117',
    warnBorder: '#5F573B',
    warnText: '#D8D6C8',
    okBg: '#192923',
    okBorder: '#456958',
    okText: '#C8D6CE',
    posCardBg: '#141D1A',
    posCardHover: '#1F2B27',
    posCardActive: '#25332E',
    posThumbBg: '#202E29',
    posThumbActiveBg: '#2B3D36',
    logoFill: '#7EA992',
    fontFamily:
      '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
  }),
  bw: Object.freeze({
    id: 'bw',
    name: '블랙앤화이트',
    bg: '#0A0A0A',
    overlayBg: 'rgba(0, 0, 0, 0.88)',
    surface: '#121212',
    surfaceAlt: '#1A1A1A',
    surfaceElevated: '#242424',
    surfaceHover: '#2E2E2E',
    insetBg: '#171717',
    selectBg: '#222222',
    selectHover: '#2C2C2C',
    border: 'rgba(255, 255, 255, 0.16)',
    outlineBorder: 'rgba(255, 255, 255, 0.34)',
    accent: '#E6E6E6',
    accentHover: '#FFFFFF',
    accentText: '#0A0A0A',
    accentBright: '#EAEAEA',
    whiteBtnBg: '#E6E6E6',
    whiteBtnText: '#0A0A0A',
    textPrimary: '#F0F0F0',
    textSecondary: '#A8A8A8',
    textMuted: '#8C8C8C',
    switchTrackOff: '#444444',
    switchKnob: '#D4D4D4',
    switchKnobOn: '#0A0A0A',
    danger: '#D4D4D4',
    dangerBg: '#1D1D1D',
    dangerBorder: '#6E6E6E',
    dangerText: '#F0F0F0',
    warn: '#D0D0D0',
    warnBg: '#1C1C1C',
    warnBorder: '#5A5A5A',
    warnText: '#E6E6E6',
    okBg: '#1A1A1A',
    okBorder: '#5C5C5C',
    okText: '#ECECEC',
    posCardBg: '#101010',
    posCardHover: '#1C1C1C',
    posCardActive: '#222222',
    posThumbBg: '#1D1D1D',
    posThumbActiveBg: '#2C2C2C',
    logoFill: '#EAEAEA',
    fontFamily:
      '"Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, "Segoe UI", sans-serif'
  })
});

function buildThemedLogoSvg(theme, sizePx = 32) {
  const fill = (theme && theme.logoFill) || '#1ED760';
  const sz = Math.max(16, Math.round(Number(sizePx) || 32));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sz}" height="${sz}" viewBox="0 0 234.68 234.68" style="display:block;width:${sz}px;height:${sz}px;flex-shrink:0;"><path fill="${fill}" d="${SPOTIFY_MARK_PATH}"/></svg>`;
}

function resolveActiveTheme(config) {
  const mode = config && typeof config.themeMode === 'string' ? config.themeMode : 'spotify';
  return THEME_PALETTES[mode] || THEME_PALETTES.spotify;
}

module.exports = {
  THEME_ORDER,
  THEME_PALETTES,
  buildThemedLogoSvg,
  resolveActiveTheme
};
