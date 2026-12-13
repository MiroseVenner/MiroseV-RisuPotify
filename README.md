<p align="center">
  <img src="assets/brand/brand-character-header.jpg" alt="RisuPotify by MiroseV" width="100%">
</p>

# RisuPotify v0.2.0 by MiroseV

공식 **RisuAI** · **PocketRisu** 전용 **Spotify Connect 연동 AI 배경음악(BGM) 플러그인**입니다.  
대화 장면의 분위기와 등장인물에 맞춰 사용자의 공식 Spotify 앱(PC · 모바일 · 웹)을 무광고 · 정식 음질로 자동 제어합니다.

> **제작:** **MiroseV** (`Mirose / 미로즈` · *Mirose Venner, The Gardener of the Poisoned Labyrinth*)  
> **GitHub 저장소:** https://github.com/MiroseVenner/MiroseV-RisuPotify · **프로필:** https://github.com/MiroseVenner/  
> **현재 버전:** `v0.2.0` (RisuAI Plugin API `v3.0` · **네이티브 자동 업데이트 지원**)

> [!CAUTION]
> **공식 지원 호스트 안내 (비공식 포크 미지원)**  
> 이 플러그인은 **공식 RisuAI**와 **PocketRisu** 두 환경만 공식 지원합니다.  
> 해적 리스(`HaejeokRisuai`) 등 그 외 비공식·서드파티 RisuAI 포크는 내부 API·DB·권한·로어북 구조 차이로 지원하지 않습니다.

---

## 빠른 설치 및 자동 업데이트

### 1. 플러그인 설치 (`dist/risupotify.js`)
1. 이 저장소의 [`dist/risupotify.js`](dist/risupotify.js) 파일을 내려받습니다. (무결성은 [`dist/SHA256SUMS.txt`](dist/SHA256SUMS.txt)에서 확인할 수 있습니다.)
2. 공식 RisuAI 또는 PocketRisu의 **설정 → 플러그인**에서 `risupotify.js`를 추가한 뒤 새로고침합니다.
3. 설정 메뉴의 **`RisuPotify`** (`초기 설정` 배지)를 눌러 **3단계 간편 마법사**를 따라 Spotify 계정을 연결합니다.
   - Spotify 개발자 앱의 **Redirect URI**에는 반드시 `http://127.0.0.1:8888/callback`을 입력해 주세요. (Spotify 정책상 `localhost`는 차단됩니다.)
   - Spotify Connect 원격 재생 제어는 Spotify 정책상 **Spotify Premium 계정**에서 정상 동작합니다.

### 2. RisuAI / PocketRisu 네이티브 자동 업데이트
`dist/risupotify.js` 최상단에는 공식 자동 업데이트 메타 헤더(`//@version`, `//@update-url`)가 포함되어 있습니다.
- 업데이트 원본 주소: `https://raw.githubusercontent.com/MiroseVenner/MiroseV-RisuPotify/main/dist/risupotify.js`
- 향후 새 버전이 `main` 브랜치에 배포되면 RisuAI / PocketRisu 플러그인 관리자에서 자동으로 업데이트를 감지합니다.

---

## 핵심 기능

- **3단 하이브리드 OST 카탈로그 (`RisuPotify.Music.List` / `RisuPotify.Persona.List`)**:
  - 봇 카드 비활성 로어북에 `[리스포티파이|...]` 한 줄 간편 문법으로 곡을 저장해 **메인 프롬프트 토큰을 0만큼만 소모**합니다.
  - **첫 메시지별 고정 BGM 즉시 재생**(`첫메시지=1, 2`), **페르소나별 전용 BGM**(`페르소나=...` / 별도 로어북 / 공용 저장), **봇 로어북이 없을 때 내 Spotify 플레이리스트·좋아요 곡 자동 오토 DJ 폴백**을 지원합니다.
- **다양한 AI 선곡 모델 선택**:
  - **1순위 추천:** OpenRouter · Jev Decisions API(선곡 전용 초고속·초저가 판정)
  - **2순위 추천:** 호스트 내장 보조 모델(별도 API 키 불필요)
  - 그 외 메인 모델 숨김 태그(`[BGM:id]`), OpenAI, Google AI Studio, Vertex AI, Anthropic, OpenRouter, 커스텀 엔드포인트 지원.
  - 완전 생성 게이트 + 1턴 1추론 + 화이트리스트 환각 차단 + 최근 곡 블랙리스트 + 재생 중 끊김 없는 **다음 곡(대기열) 예약 전환** 기본 탑재.
- **모바일 Zero-Lag UI & 4종 화면 테마**:
  - 구형 iPhone/iPad Safari에서도 가볍게 동작하도록 GPU 과부하 효과(`backdrop-filter`, `filter: drop-shadow` 등)를 배제했습니다.
  - 자유 위치 이동 가능한 초경량 플로팅 미니 플레이어와 **4종 수동 테마**(스포티파이 · 장미서재 · 백합정원 · 블랙앤화이트, WCAG 4.5:1+ 명암비 검증)를 제공합니다.
- **제작자 도구 2종**:
  - 플러그인 내장 **`제작자 스튜디오`** 탭(로어북 선택 AI OST 추천 · Spotify 실시간 검색 매칭 · 원클릭 로어북 저장)
  - 대량 편집용 오프라인 단일 HTML 도구: [`dist/RisuPotify_플레이리스트_제작기_v0.2.0.html`](dist/RisuPotify_플레이리스트_제작기_v0.2.0.html)
  - 상세 작성법은 [봇 제작자 가이드 (`docs/CREATOR_GUIDE.md`)](docs/CREATOR_GUIDE.md)를 참고하세요.

---

## 보안 (Zero-Leak)

- Spotify OAuth 2.0 **PKCE (`S256`)** 방식만 사용하며 Client Secret을 요구하거나 저장하지 않습니다.
- Spotify 토큰, Client ID, 외부 AI API 키는 전용 `pluginStorage` 영역에만 격리 보관되며 로어북 내보내기·진단 로그·채팅 본문에 절대 포함되지 않습니다.

---

## 라이선스 및 크레딧

<p align="left">
  <img src="assets/brand/brand-logo.jpg" alt="MiroseV Logo" width="64">
</p>

- **제작자:** **MiroseV** (*Mirose Venner, The Gardener of the Poisoned Labyrinth* · `Mirose / 미로즈`)
- **라이선스:** 제작자가 직접 작성한 플러그인 코드·오프라인 제작기·문서·아이콘 아트워크는 **CC0 1.0 Universal**로 공개합니다.
- **제3자 상표 안내:** Spotify, RisuAI, PocketRisu, OpenRouter, TypeSafe(Jev) 등 제3자의 상표·API·서비스 권리는 각 원권리자에게 있으며 CC0 적용 대상에서 제외됩니다.
