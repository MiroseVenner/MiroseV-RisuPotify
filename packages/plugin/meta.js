'use strict';

/**
 * Project_RisuPotify — 플러그인 메타데이터, 실제 Spotify 공식 로고 SVG & 컬러 팔레트
 * 공식 지원 호스트: RisuAI (kwaroran/RisuAI), PocketRisu (PocketRisu/PocketRisu) 전용
 */

const PLUGIN_VERSION = '0.3.3';

const RELEASE_CHANGELOG = Object.freeze([
  Object.freeze({
    version: '0.3.3',
    tag: '알파',
    title: 'v0.3.3 알파 — Gemini Decision 2 (Google AI Studio · OpenRouter) 1순위 선곡 지원',
    items: Object.freeze([
      'Gemini Decision 2 정식 지원 (1순위 추천 · 선곡 전용): Google AI Studio(/v1beta/decisions, 무료 프로토타이핑 티어 · $0.10/1M 입력 · 출력 토큰 0 · 120~170ms)와 OpenRouter(google/gemini-decision-2, /api/v1/decisions · 404/405 시 alpha 자동 폴백) 2종 공급자를 추가했습니다.',
      '확률 분포 기반 초고속 1회 선곡 + 자동 대기열 예약: 기존 Jev와 동일한 2~255 선택지 제약(최대 250곡 무손실 1회 판정 · 초과 시 50곡 스마트 균형 필터)을 공용 Decisions 엔진으로 통합해 1위 곡 재생과 2~4위 곡 자동 예약을 환각 0%로 수행합니다.',
      'API 키 자동 공유 & 설정·마법사·미니 플레이어 UI 개편: Google AI Studio 일반 모델 ↔ Decision 2 간 키 자동 공유, OpenRouter 3종(Gemini Decision 2 · Jev · 일반) 간 키 자동 공유를 적용하고 3단계 마법사·고급 설정·미니 플레이어 선택 순위를 갱신했습니다. (기존 OpenRouter Jev 설정은 그대로 유지됩니다.)'
    ])
  }),
  Object.freeze({
    version: '0.3.2',
    tag: '알파',
    title: 'v0.3.2 알파 — 모델별 동적 상한(250/500곡) · 50곡 시간차 로드 · 통합 연속 AI 태깅',
    items: Object.freeze([
      'Spotify 500곡 시간차 불러오기 통일: 봇 연결 플레이리스트·제작자 스튜디오·기본 오토 DJ·좋아요 표시한 곡 모두 50곡 단위(200ms 간격) 페이지네이션으로 최대 500곡까지 실시간 진행 표시와 함께 안전하게 불러옵니다.',
      '선곡 모델별 동적 상한 & 스마트 50곡 균형 쿼터: OpenRouter Jev는 최대 250곡 무손실 1회 판정(초과 시 다중 캐릭터·페르소나당 최대 50곡 균등 필터), 보조·외부 생성 모델(Gemini 3.8 Flash · 4 Hydrogen 등)은 최대 500곡 전수 선곡을 지원합니다. (1인 봇·공통 플리는 제한 없이 500곡 풀 사용)',
      '통합 증분 AI 태깅 엔진(오토 DJ + 제작자 스튜디오): 외부 API는 100곡 단위(maxTokens 16384), RisuAI 호스트 내장 모델은 50곡 단위(maxTokens 8192)로 자동 분기해 미분류 곡 전체를 400ms 간격으로 연속 태깅하며, 배치마다 즉시 저장·[태깅 중단] 버튼·잘린 JSON 부분 복구를 지원합니다.',
      'Thinking 모델 maxTokens 보강(보조 선곡 2048 · OST 추천 4096) 및 모바일 Zero-Lag 보호용 제작자 스튜디오 50곡 더보기/페이지네이션·오프라인 제작기 동기화 적용.'
    ])
  }),
  Object.freeze({
    version: '0.3.1',
    tag: '알파',
    title: 'v0.3.1 알파 — 설정 메뉴 배지 중복·세로 줄바꿈 수정',
    items: Object.freeze([
      '형제 플러그인 잔존 배지 자동 정리: 장미서재·창냄 등 다른 플러그인과 함께 쓸 때 호스트 설정 메뉴 버튼 DOM 재사용으로 [설치됨]·[작동 중] 같은 외부 배지가 RisuPotify 버튼에 겹쳐 남는 현상을 자동 정리.',
      '좁은 사이드바 텍스트 세로 꺾임 방지: RisuPotify 메뉴 버튼에 줄바꿈 방지(white-space: nowrap · word-break: keep-all) 및 유연한 배지 줄넘김(flex-wrap: wrap) 보호와 18px 아이콘 정렬을 적용해 글자가 한 글자씩 세로로 꺾이지 않도록 개선.',
      '고아 배지 회수 및 깔끔한 언로드: 다른 플러그인 버튼에 남겨진 RisuPotify 배지를 자동 회수하고, 플러그인 해제 시 버튼 레이아웃 스타일을 원복.'
    ])
  }),
  Object.freeze({
    version: '0.3.0',
    tag: '알파',
    title: 'v0.3.0 알파 — 변경 사항 팝업 · 초기 권한 4종 · 자동 업데이트',
    items: Object.freeze([
      '변경 사항·사용 설명서 팝업: 새 버전 설치·업데이트 후 설정창 최초 진입 시 자동 안내(확인 후 동일 버전 재표시 안 함) 및 상단 [변경 사항 · 설명서] 버튼 상시 열람.',
      '초기 권한 4종 일괄 획득: 설치·업데이트 직후 DB 읽기·화면(DOM) 제어·채팅 스크립트 훅·DB 쓰기 권한을 한 번에 점검·요청.',
      'MiroseV 통합 브랜드 & 네이티브 자동 업데이트: dist/risupotify.js 고정 경로와 500바이트 헤더 규격으로 RisuAI / PocketRisu 자동 업데이트 지원.',
      '라이선스 단일화: GNU AGPL-3.0 단독 적용.',
      '알파 테스트 주의: 초기 알파 버전으로 일부 환경에서 불안정하거나 오류가 발생할 수 있으며, 문제가 생기면 [진단 로그] 탭에서 비밀키가 제외된 로그를 복사해 제보해 주세요.'
    ])
  }),
  Object.freeze({
    version: '0.2.0',
    tag: '누적 요약',
    title: 'v0.2.0 — 간편 로어북 단일화 · Zero-Lag 2트랙 UI · 오토 DJ',
    items: Object.freeze([
      '설정 메뉴 1줄 알약 배지(연결됨 / 초기 설정) 및 Zero-Lag 2트랙 UI(고르기 vs 확정하기 완전 분리).',
      '[리스포티파이|...] 1줄 1곡 간편 로어북 문법 단일화(메인 프롬프트 토큰 0 소모) 및 첫 메시지별 고정 BGM · 오프닝 2곡 자동 예약.',
      '페르소나별 전용 BGM(로어북 태그 · RisuPotify.Persona.List · 공용 저장) 및 봇 로어북 부재 시 내 Spotify 라이브러리 자동 오토 DJ 폴백.',
      '끊김 없는 다음 곡(대기열) 예약 전환, OpenRouter Jev(1순위)·내장 보조(2순위)·외부 8종 AI 모델 지원.',
      '4종 화면 테마(스포티파이·장미서재·백합정원·블랙앤화이트) 및 자유 위치 이동 초경량 플로팅 미니 플레이어.'
    ])
  })
]);

const BRAND_META = Object.freeze({
  brand: 'MiroseV',
  authorCredit: 'MiroseV',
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
  license: 'AGPL-3.0-only',
  brand: BRAND_META.brand,
  author: BRAND_META.authorCredit,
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
  RELEASE_CHANGELOG,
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
