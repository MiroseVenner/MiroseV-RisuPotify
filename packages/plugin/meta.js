'use strict';

/**
 * Project_RisuPotify — 플러그인 메타데이터, 실제 Spotify 공식 로고 SVG & 컬러 팔레트
 * 공식 지원 호스트: RisuAI (kwaroran/RisuAI), PocketRisu (PocketRisu/PocketRisu) 전용
 */

const PLUGIN_VERSION = '0.2.0';

const BRAND_META = Object.freeze({
  brand: 'MiroseV',
  alias: 'Mirose / 미로즈',
  fullName: 'Mirose Venner, The Gardener of the Poisoned Labyrinth',
  authorCredit: 'MiroseV (Mirose Venner)',
  profileUrl: 'https://github.com/MiroseVenner/',
  repoUrl: 'https://github.com/MiroseVenner/MiroseV-RisuPotify',
  updateUrl: 'https://raw.githubusercontent.com/MiroseVenner/MiroseV-RisuPotify/main/dist/risupotify.js'
});

const PLUGIN_META = Object.freeze({
  name: 'risupotify',
  displayName: 'RisuPotify',
  headerDisplayName: `RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand}`,
  menuId: 'risupotify-settings',
  apiVersion: '3.0',
  version: PLUGIN_VERSION,
  brand: BRAND_META.brand,
  author: BRAND_META.authorCredit,
  authorFullName: BRAND_META.fullName,
  profileUrl: BRAND_META.profileUrl,
  repoUrl: BRAND_META.repoUrl,
  updateUrl: BRAND_META.updateUrl,
  updateFileName: 'risupotify.js',
  links: Object.freeze([
    Object.freeze({ url: BRAND_META.repoUrl, label: 'MiroseV GitHub' }),
    Object.freeze({ url: BRAND_META.profileUrl, label: 'MiroseV' })
  ]),
  description:
    '공식 RisuAI · PocketRisu 전용 Spotify 연동 AI 배경음악 플러그인 (비공식 포크 미지원)',
  supportedHosts: Object.freeze(['risuai', 'pocketrisu']),
  noticeUnsupportedForks:
    '공식 RisuAI와 PocketRisu만 공식 지원합니다. 그 외 비공식 RisuAI 포크는 지원하지 않습니다.'
});

const LOREBOOK_META = Object.freeze({
  ENTRY_NAME: 'RisuPotify.Music.List',
  ACTIVATION_KEY: '__risupotify_music_list__',
  PERSONA_ENTRY_NAME: 'RisuPotify.Persona.List',
  PERSONA_ACTIVATION_KEY: '__risupotify_persona_list__'
});

// Real Spotify UI/Spotify Logo and Text Default Color.svg 공식 원형 마크 벡터 그대로 사용
const SPOTIFY_MARK_PATH =
  'M117.34 0a117.34 117.34 0 1 0 0 234.68 117.34 117.34 0 0 0 0-234.68m53.82 169.239a7.307 7.307 0 0 1-10.064 2.432c-27.558-16.835-62.224-20.638-103.074-11.31a7.31 7.31 0 1 1-3.255-14.253c44.691-10.226 83.036-5.824 113.96 13.08a7.326 7.326 0 0 1 2.432 10.051m14.34-31.947a9.153 9.153 0 0 1-12.569 3.017c-31.536-19.39-79.62-25.002-116.929-13.679a9.165 9.165 0 0 1-5.312-17.508c42.622-12.93 95.593-6.658 131.805 15.588a9.153 9.153 0 0 1 3.018 12.594m1.247-33.282C148.926 81.564 86.527 79.494 50.428 90.468a10.973 10.973 0 1 1-6.372-21C85.492 56.875 154.4 59.319 197.932 85.157a10.975 10.975 0 0 1-11.198 18.879';

const MENU_ICON_HTML =
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 234.68 234.68" style="display:block;width:20px;height:20px;flex-shrink:0;"><path fill="#1ed760" d="${SPOTIFY_MARK_PATH}"/></svg>`;

const HEADER_LOGO_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 234.68 234.68" style="display:block;width:32px;height:32px;flex-shrink:0;"><path fill="#1ed760" d="${SPOTIFY_MARK_PATH}"/></svg>`;

const STORAGE_KEYS = Object.freeze({
  CONFIG: 'risupotify.config.v1',
  AUTH: 'risupotify.auth.v1',
  OVERRIDES: 'risupotify.overrides.v1',
  CHAT_STATE: 'risupotify.chatState.v1'
});

const LEGACY_STORAGE_KEYS = Object.freeze({
  'risupotify.config.v1': 'risumusic.config.v1',
  'risupotify.auth.v1': 'risumusic.auth.v1',
  'risupotify.overrides.v1': 'risumusic.overrides.v1',
  'risupotify.chatState.v1': 'risumusic.chatState.v1'
});

const CSS_MARKERS = Object.freeze({
  BEGIN: `/* RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand} | RISUPOTIFY-MANAGED-BEGIN v${PLUGIN_VERSION} */`,
  END: `/* RISUPOTIFY-MANAGED-END v${PLUGIN_VERSION} | RisuPotify v${PLUGIN_VERSION} by ${BRAND_META.brand} */`,
  LEGACY_BEGIN: '/* RISUPOTIFY-MANAGED-BEGIN */',
  LEGACY_END: '/* RISUPOTIFY-MANAGED-END */'
});

const SPOTIFY_CONSTANTS = Object.freeze({
  DEVELOPER_DASHBOARD_URL: 'https://developer.spotify.com/dashboard',
  WEB_PLAYER_URL: 'https://open.spotify.com/',
  AUTH_ENDPOINT: 'https://accounts.spotify.com/authorize',
  TOKEN_ENDPOINT: 'https://accounts.spotify.com/api/token',
  API_BASE: 'https://api.spotify.com/v1',
  DEFAULT_REDIRECT_URI: 'http://127.0.0.1:8888/callback',
  SCOPES_PLAYBACK: Object.freeze([
    'user-modify-playback-state',
    'user-read-playback-state'
  ]),
  SCOPES_PLAYLIST: Object.freeze([
    'playlist-read-private',
    'playlist-read-collaborative',
    'user-library-read'
  ]),
  TOKEN_REFRESH_MARGIN_MS: 120 * 1000,
  MIN_RATE_LIMIT_SEC: 5,
  PKCE_TTL_MS: 15 * 60 * 1000
});

// Real Spotify UI 정밀 모사 컬러 팔레트 (#000000 / #121212 / #181818 / #242424 / #1ED760 / #FFFFFF / #B3B3B3)
const UI_THEME = Object.freeze({
  bg: '#000000',
  overlayBg: 'rgba(0, 0, 0, 0.88)',
  surface: '#121212',
  surfaceAlt: '#181818',
  surfaceElevated: '#242424',
  surfaceHover: '#2A2A2A',
  border: '#282828',
  accent: '#1ED760',
  accentHover: '#3BE477',
  accentText: '#000000',
  whiteBtnBg: '#FFFFFF',
  whiteBtnText: '#000000',
  textPrimary: '#FFFFFF',
  textSecondary: '#B3B3B3',
  textMuted: '#8A8A8A',
  danger: '#F15E6C',
  dangerBg: '#2C1417',
  warn: '#FFA42B',
  warnBg: '#2B2112',
  okBg: '#12291A',
  fontFamily:
    '"Spotify Mix", -apple-system, BlinkMacSystemFont, "Segoe UI", "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
});

module.exports = {
  BRAND_META,
  PLUGIN_META,
  LOREBOOK_META,
  SPOTIFY_MARK_PATH,
  MENU_ICON_HTML,
  HEADER_LOGO_SVG,
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  CSS_MARKERS,
  SPOTIFY_CONSTANTS,
  UI_THEME
};
