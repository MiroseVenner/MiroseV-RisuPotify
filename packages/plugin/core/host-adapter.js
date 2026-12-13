'use strict';

const { CSS_MARKERS, PLUGIN_META } = require('../meta.js');
const { sanitizeForLog } = require('./storage.js');

/**
 * RisuAI Plugin API v3.0 전역 객체 탐색
 */
function resolveHostApi(explicitApi) {
  if (explicitApi && typeof explicitApi === 'object') {
    return explicitApi;
  }
  if (typeof Risuai !== 'undefined' && Risuai) {
    return Risuai;
  }
  if (typeof risuai !== 'undefined' && risuai) {
    return risuai;
  }
  if (typeof globalThis !== 'undefined') {
    if (globalThis.Risuai) return globalThis.Risuai;
    if (globalThis.risuai) return globalThis.risuai;
  }
  return null;
}

const MANAGED_CSS_BLOCK_RE =
  /\/\*[^*\r\n]*RISU(?:POTIFY|MUSIC)-MANAGED-BEGIN[^*\r\n]*\*\/[\s\S]*?\/\*[^*\r\n]*RISU(?:POTIFY|MUSIC)-MANAGED-END[^*\r\n]*\*\//;

/**
 * 구형(/* RISUPOTIFY-MANAGED-BEGIN * / ~ /* RISUPOTIFY-MANAGED-END * / 및 RISUMUSIC 구마커)과
 * 신형 버전·브랜드 포함 마커 구간을 모두 인식해 안전하게 교체합니다.
 * 마커 외부의 사용자 CSS 및 타 플러그인/모듈 CSS는 1바이트도 훼손하지 않습니다.
 */
function mergeManagedCss(existingCss, managedBlock) {
  const base = typeof existingCss === 'string' ? existingCss : '';
  const body = typeof managedBlock === 'string' ? managedBlock.trim() : '';
  const wrapped = body
    ? `${CSS_MARKERS.BEGIN}\n${body}\n${CSS_MARKERS.END}`
    : '';

  const match = MANAGED_CSS_BLOCK_RE.exec(base);
  if (match) {
    const before = base.slice(0, match.index);
    const after = base.slice(match.index + match[0].length);
    if (!wrapped) {
      return `${before.replace(/\n+$/, '')}${after.replace(/^\n+/, '')}`.trim();
    }
    return `${before}${wrapped}${after}`;
  }

  if (!wrapped) {
    return base;
  }
  if (!base.trim()) {
    return wrapped;
  }
  return `${base.replace(/\s*$/, '')}\n\n${wrapped}`;
}

function readHeaderCaseInsensitive(headers, targetName) {
  if (!headers) return null;
  const lower = targetName.toLowerCase();
  if (typeof headers.get === 'function') {
    const v = headers.get(targetName) ?? headers.get(lower);
    return v !== undefined && v !== null ? String(v) : null;
  }
  if (typeof headers === 'object') {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === lower) {
        return headers[k] !== undefined && headers[k] !== null ? String(headers[k]) : null;
      }
    }
  }
  return null;
}

function safeUrlPath(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    return `${u.hostname}${u.pathname}`;
  } catch (_err) {
    return String(rawUrl || '').split('?')[0];
  }
}

function createHostAdapter(explicitApi, options = {}) {
  const api = resolveHostApi(explicitApi);
  const env = options.env || (typeof globalThis !== 'undefined' ? globalThis : {});
  const diagnostics = options.diagnostics || null;
  let cachedRuntimeInfo = undefined;
  let runtimeInfoFetched = false;
  const hostInfoCache = new Map();
  let personaDbCache = null; // { fetchedAt, data }
  const PERSONA_CACHE_TTL_MS = 30000;
  const grantedPerms = new Set();
  const lastPermStatus = {
    supported: Boolean(api && typeof api.requestPluginPermission === 'function'),
    dbRead: false,
    dbWrite: false,
    mainDom: false,
    replacer: false,
    checked: false,
    denied: []
  };
  let isContainerOpenFn = () => false;
  let isUnloadedFn = () => false;

  function setContainerLifecycle({ isContainerOpen = null, isUnloaded = null } = {}) {
    if (typeof isContainerOpen === 'function') isContainerOpenFn = isContainerOpen;
    if (typeof isUnloaded === 'function') isUnloadedFn = isUnloaded;
  }

  function resetPermissionCache() {
    grantedPerms.clear();
    lastPermStatus.dbRead = false;
    lastPermStatus.dbWrite = false;
    lastPermStatus.mainDom = false;
    lastPermStatus.replacer = false;
    lastPermStatus.checked = false;
    lastPermStatus.denied = [];
  }

  function getPermissionStatus() {
    return {
      ...lastPermStatus,
      denied: lastPermStatus.denied.slice()
    };
  }

  function clearHostCache() {
    cachedRuntimeInfo = undefined;
    runtimeInfoFetched = false;
    hostInfoCache.clear();
    personaDbCache = null;
  }

  function getApi() {
    return api;
  }

  /**
   * 호스트 자동 판별 (형제 프로젝트 ChangNaem / BriarStudy 검증 패턴 통합)
   * 공식 RisuAI vs PocketRisu 전용. 비공식 서드파티 포크 또는 판별 모호 시 'unknown' 반환.
   */
  async function detectHost(hostOverride = 'auto') {
    const cacheKey = String(hostOverride || 'auto');
    if (hostInfoCache.has(cacheKey)) {
      return hostInfoCache.get(cacheKey);
    }

    const capabilities = {
      hasApi: Boolean(api),
      hasGetRuntimeInfo: Boolean(api && typeof api.getRuntimeInfo === 'function'),
      hasRequestPluginPermission: Boolean(api && typeof api.requestPluginPermission === 'function'),
      hasSetDatabase: Boolean(api && typeof api.setDatabase === 'function'),
      hasSetDatabaseLite: Boolean(api && typeof api.setDatabaseLite === 'function'),
      hasGetDatabase: Boolean(api && typeof api.getDatabase === 'function'),
      hasNativeFetch: Boolean(api && typeof api.nativeFetch === 'function'),
      hasGetRootDocument: Boolean(api && typeof api.getRootDocument === 'function'),
      hasRegisterSetting: Boolean(api && typeof api.registerSetting === 'function'),
      hasUnregisterUIPart: Boolean(api && typeof api.unregisterUIPart === 'function'),
      hasShowContainer: Boolean(api && typeof api.showContainer === 'function'),
      hasHideContainer: Boolean(api && typeof api.hideContainer === 'function'),
      hasRunLLMModel: Boolean(api && typeof api.runLLMModel === 'function')
    };

    let runtimeInfo = cachedRuntimeInfo;
    if (!runtimeInfoFetched) {
      runtimeInfoFetched = true;
      runtimeInfo = null;
      try {
        if (api && typeof api.getRuntimeInfo === 'function') {
          runtimeInfo = await api.getRuntimeInfo();
        }
      } catch (_err) {
        runtimeInfo = null;
      }
      cachedRuntimeInfo = runtimeInfo;
    }

    const platform = String(runtimeInfo && runtimeInfo.platform ? runtimeInfo.platform : '').toLowerCase();
    const saveMethod = String(runtimeInfo && runtimeInfo.saveMethod ? runtimeInfo.saveMethod : '').toLowerCase();
    const appName = String(
      (runtimeInfo && (runtimeInfo.app || runtimeInfo.name || runtimeInfo.product)) || ''
    ).toLowerCase();
    const ua = String(env.navigator && env.navigator.userAgent ? env.navigator.userAgent : '').toLowerCase();
    const href = String(env.location && env.location.href ? env.location.href : '').toLowerCase();
    const combinedHint = `${platform} ${saveMethod} ${appName} ${ua} ${href}`;

    const unsupportedForkDetected = /haejeok|piraterisu|unofficialfork/.test(combinedHint);

    let detectedHost = 'unknown';
    let detectReason = '런타임 정보만으로 두 호스트를 구별할 수 없습니다.';

    if (unsupportedForkDetected) {
      detectReason = '비공식 서드파티 RisuAI 포크 신호가 감지되었습니다.';
    } else if (
      (runtimeInfo && runtimeInfo.isPocketRisu === true) ||
      /pocketrisu|pocket-risu|pocket_risu/.test(combinedHint) ||
      /^(server-sqlite|sqlite-server|pocket-sqlite)$/.test(saveMethod)
    ) {
      detectedHost = 'pocketrisu';
      detectReason = 'PocketRisu 런타임 식별 신호가 확인되었습니다.';
    } else if (
      /^(electron|tauri)$/.test(platform) ||
      (/^(indexeddb|opfs)$/.test(saveMethod) && platform !== 'node')
    ) {
      detectedHost = 'risuai';
      detectReason = '공식 RisuAI 클라이언트 저장 환경이 확인되었습니다.';
    } else if (capabilities.hasRequestPluginPermission && !capabilities.hasSetDatabaseLite) {
      detectedHost = 'risuai';
      detectReason = 'RisuAI v3 권한 API(requestPluginPermission)가 확인되었습니다.';
    }

    let effectiveHost = detectedHost;
    let source = 'auto';
    if (hostOverride === 'risuai' || hostOverride === 'pocketrisu') {
      effectiveHost = hostOverride;
      source = 'user-override';
    }

    const label =
      effectiveHost === 'pocketrisu'
        ? `PocketRisu (${source === 'auto' ? '자동 감지' : '수동 지정'})`
        : effectiveHost === 'risuai'
          ? `RisuAI (${source === 'auto' ? '자동 감지' : '수동 지정'})`
          : '미확인 (고급 설정에서 선택 가능)';

    const result = {
      detectedHost,
      effectiveHost,
      source,
      label,
      detectReason,
      runtimeInfo,
      unsupportedForkDetected,
      needsExplicitSelection: effectiveHost === 'unknown',
      capabilities,
      notice: PLUGIN_META.noticeUnsupportedForks
    };
    hostInfoCache.set(cacheKey, result);
    return result;
  }

  /**
   * DB 쓰기 보안 경계:
   * 1) 호스트 판별이 불명확('unknown')하면 사용자 명시 선택 전까지 DB 쓰기 거부.
   * 2) requestPluginPermission API가 존재하면 반드시 'dbWrite' 권한을 요청하며,
   *    거부 시 PocketRisu의 setDatabaseLite() 경로로 절대 자동 우회하지 않음.
   */
  async function getDatabase(keys = null) {
    if (!api || typeof api.getDatabase !== 'function') return null;
    try {
      if (Array.isArray(keys) && keys.length > 0) {
        try {
          return await api.getDatabase(keys);
        } catch (_keyErr) {
          return await api.getDatabase();
        }
      }
      return await api.getDatabase();
    } catch (_err) {
      return null;
    }
  }

  async function getPersonaSnapshot({ forceRefresh = false } = {}) {
    const now = Date.now();
    if (!forceRefresh && personaDbCache && now - personaDbCache.fetchedAt < PERSONA_CACHE_TTL_MS) {
      return personaDbCache.data;
    }
    const db = await getDatabase(['personas', 'selectedPersona', 'username', 'personaPrompt']);
    const data = db && typeof db === 'object' ? db : {};
    personaDbCache = { fetchedAt: now, data };
    return data;
  }

  function normalizePersonaRecord(raw, idx = -1, isSelected = false) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: typeof raw.id === 'string' ? raw.id.trim() : idx >= 0 ? `persona_${idx}` : '',
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
      note: typeof raw.note === 'string' ? raw.note.trim() : '',
      personaPrompt: typeof raw.personaPrompt === 'string' ? raw.personaPrompt.trim() : '',
      embeddedModule:
        raw.embeddedModule && typeof raw.embeddedModule === 'object' ? raw.embeddedModule : null,
      isSelected: Boolean(isSelected)
    };
  }

  async function listPersonas({ forceRefresh = false } = {}) {
    const db = await getPersonaSnapshot({ forceRefresh });
    const rawList = Array.isArray(db.personas) ? db.personas : [];
    const selectedIdx = Number.isInteger(db.selectedPersona) ? db.selectedPersona : -1;
    const out = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const norm = normalizePersonaRecord(rawList[i], i, i === selectedIdx);
      if (norm && (norm.name || norm.id)) out.push(norm);
    }
    if (out.length === 0 && typeof db.username === 'string' && db.username.trim()) {
      out.push({
        id: '',
        name: db.username.trim(),
        note: '',
        personaPrompt: typeof db.personaPrompt === 'string' ? db.personaPrompt.trim() : '',
        embeddedModule: null,
        isSelected: true
      });
    }
    return out;
  }

  async function getActivePersona(chat = null, { forceRefresh = false } = {}) {
    const db = await getPersonaSnapshot({ forceRefresh });
    const rawList = Array.isArray(db.personas) ? db.personas : [];
    const bindedId = chat && typeof chat.bindedPersona === 'string' ? chat.bindedPersona.trim() : '';

    if (bindedId) {
      const foundIdx = rawList.findIndex((p) => p && typeof p.id === 'string' && p.id === bindedId);
      if (foundIdx !== -1) {
        return normalizePersonaRecord(rawList[foundIdx], foundIdx, true);
      }
    }

    const selectedIdx = Number.isInteger(db.selectedPersona) ? db.selectedPersona : -1;
    if (selectedIdx >= 0 && rawList[selectedIdx]) {
      return normalizePersonaRecord(rawList[selectedIdx], selectedIdx, true);
    }

    if (typeof db.username === 'string' && db.username.trim()) {
      return {
        id: '',
        name: db.username.trim(),
        note: '',
        personaPrompt: typeof db.personaPrompt === 'string' ? db.personaPrompt.trim() : '',
        embeddedModule: null,
        isSelected: true
      };
    }

    return null;
  }

  async function withContainerHiddenForPermission(fn) {
    const shouldToggle =
      Boolean(isContainerOpenFn()) &&
      Boolean(api && typeof api.hideContainer === 'function' && typeof api.showContainer === 'function');
    if (shouldToggle) {
      try {
        await api.hideContainer();
      } catch (_err) {
        // ignore
      }
    }
    try {
      return await fn();
    } finally {
      if (shouldToggle && Boolean(isContainerOpenFn()) && !Boolean(isUnloadedFn())) {
        try {
          await api.showContainer('fullscreen');
        } catch (_err) {
          // ignore
        }
      }
    }
  }

  async function ensureDbWritePermission(purpose = '데이터베이스 저장', { forceHide = false, hostOverride = 'auto' } = {}) {
    if (!api) {
      return { ok: false, code: 'NO_HOST_API', message: 'RisuAI/PocketRisu API를 찾을 수 없습니다.' };
    }
    const hostInfo = await detectHost(hostOverride);

    if (hostInfo.unsupportedForkDetected && hostInfo.source === 'auto') {
      return {
        ok: false,
        code: 'UNSUPPORTED_HOST',
        message: '지원하지 않는 비공식 RisuAI 포크가 감지되었습니다. 공식 RisuAI 또는 PocketRisu를 사용해 주세요.'
      };
    }

    if (hostInfo.effectiveHost === 'unknown') {
      return {
        ok: false,
        code: 'HOST_AMBIGUOUS',
        message:
          '호스트 환경 자동 판별이 불명확합니다. 고급 설정에서 공식 RisuAI 또는 PocketRisu를 직접 선택한 후 다시 시도해 주세요.'
      };
    }

    // requestPluginPermission이 존재하는 호스트(공식 RisuAI 포함)는 반드시 권한 승인 필요 (거부 시 setDatabaseLite 우회 금지)
    if (hostInfo.capabilities.hasRequestPluginPermission) {
      const needHide = Boolean(isContainerOpenFn()) && (forceHide || !grantedPerms.has('dbWrite'));
      let granted = false;
      try {
        granted = Boolean(
          needHide
            ? await withContainerHiddenForPermission(() => api.requestPluginPermission('dbWrite'))
            : await api.requestPluginPermission('dbWrite')
        );
      } catch (_err) {
        granted = false;
      }
      if (!granted) {
        grantedPerms.delete('dbWrite');
        lastPermStatus.dbWrite = false;
        return {
          ok: false,
          code: 'DB_WRITE_DENIED',
          message: `${purpose} 중단: 호스트에서 dbWrite 권한이 거부되었습니다. 다른 경로로 우회하지 않고 취소합니다.`
        };
      }
      grantedPerms.add('dbWrite');
      lastPermStatus.dbWrite = true;
      return { ok: true, method: 'requestPluginPermission', host: hostInfo.effectiveHost, hostInfo };
    }

    // PocketRisu 경로 (requestPluginPermission 미보유 + PocketRisu 확인/명시 선택)
    if (hostInfo.effectiveHost === 'pocketrisu') {
      if (typeof api.setDatabaseLite === 'function' || typeof api.setDatabase === 'function') {
        lastPermStatus.dbWrite = true;
        return { ok: true, method: 'pocketrisu', host: 'pocketrisu', hostInfo };
      }
    }

    return {
      ok: false,
      code: 'DB_WRITE_UNAVAILABLE',
      message: `${purpose} 중단: 현재 호스트에서 DB 쓰기 권한 API를 사용할 수 없습니다.`
    };
  }

  /**
   * 장미서재(BriarStudy) · 창냄(ChangNaem) 검증 패턴:
   * 설치·업데이트(초기 로드) 및 수동 [권한 4종 확인] 시 필요한 RisuAI v3 권한 4종을 한 번에 획득합니다.
   * 1) DB 읽기 (경량 페르소나 키 4종 조회)
   * 2) 화면(DOM) 제어 (getRootDocument)
   * 3) 채팅 스크립트 훅 (display/input/output 멱등 등록)
   * 4) DB 쓰기 (requestPluginPermission('dbWrite') — 거부 시 절대 우회 금지)
   */
  async function requestAllPermissions(
    purpose = '권한 4종 확인',
    {
      requireDbWrite = false,
      forceHide = false,
      registerHandlers = true,
      registerScriptHandlers = null,
      hostOverride = 'auto'
    } = {}
  ) {
    const res = {
      supported: Boolean(api && typeof api.requestPluginPermission === 'function'),
      dbRead: false,
      dbWrite: false,
      mainDom: false,
      replacer: false,
      checked: true,
      denied: []
    };

    const run = async () => {
      // 1. DB 읽기 (경량 키 조회 + 페르소나 캐시 워밍)
      if (api && typeof api.getDatabase === 'function') {
        try {
          const db = await getDatabase(['personas', 'selectedPersona', 'username', 'personaPrompt']);
          if (db && typeof db === 'object') {
            personaDbCache = { fetchedAt: Date.now(), data: db };
            res.dbRead = true;
            grantedPerms.add('dbRead');
          }
        } catch (_err) {
          // ignore
        }
      }
      if (!res.dbRead) res.denied.push('DB 읽기');

      // 2. 화면(DOM) 제어
      if (api && typeof api.getRootDocument === 'function') {
        try {
          const doc = await getRootDocument();
          if (doc) {
            res.mainDom = true;
            grantedPerms.add('mainDom');
          }
        } catch (_err) {
          // ignore
        }
      }
      if (!res.mainDom) res.denied.push('화면(DOM) 제어');

      // 3. 채팅 스크립트 훅
      if (registerHandlers && typeof registerScriptHandlers === 'function') {
        try {
          res.replacer = Boolean(await registerScriptHandlers());
          if (res.replacer) grantedPerms.add('replacer');
        } catch (_err) {
          res.replacer = false;
        }
      } else {
        res.replacer = grantedPerms.has('replacer');
      }
      if (!res.replacer) res.denied.push('채팅 스크립트 훅');

      // 4. DB 쓰기
      if (api && typeof api.requestPluginPermission === 'function') {
        let ok = false;
        try {
          ok = Boolean(await api.requestPluginPermission('dbWrite'));
        } catch (_err) {
          ok = false;
        }
        if (ok) {
          grantedPerms.add('dbWrite');
          res.dbWrite = true;
        } else {
          grantedPerms.delete('dbWrite');
          res.dbWrite = false;
          res.denied.push('DB 쓰기');
          if (requireDbWrite) {
            throw new Error(`${purpose} 중단: 데이터베이스 쓰기(dbWrite) 권한이 거부되었습니다.`);
          }
        }
      } else {
        const hostInfo = await detectHost(hostOverride);
        if (
          hostInfo.effectiveHost === 'pocketrisu' &&
          (typeof api.setDatabaseLite === 'function' || typeof api.setDatabase === 'function')
        ) {
          res.dbWrite = true;
        } else {
          res.denied.push('DB 쓰기');
          if (requireDbWrite) {
            throw new Error(`${purpose} 중단: requestPluginPermission("dbWrite") API를 사용할 수 없습니다.`);
          }
        }
      }
    };

    const needHide =
      Boolean(isContainerOpenFn()) &&
      (forceHide || !grantedPerms.has('dbWrite') || !grantedPerms.has('dbRead'));
    if (needHide) {
      await withContainerHiddenForPermission(run);
    } else {
      await run();
    }

    lastPermStatus.supported = res.supported;
    lastPermStatus.dbRead = res.dbRead;
    lastPermStatus.dbWrite = res.dbWrite;
    lastPermStatus.mainDom = res.mainDom;
    lastPermStatus.replacer = res.replacer;
    lastPermStatus.checked = true;
    lastPermStatus.denied = res.denied.slice();

    if (diagnostics) {
      diagnostics.record(res.denied.length === 0 ? 'INFO' : 'WARN', {
        code: 'PERMS_CHECK',
        source: 'host',
        message: `${purpose}: DB읽기=${res.dbRead ? 'OK' : 'NO'}, DB쓰기=${res.dbWrite ? 'OK' : 'NO'}, DOM=${res.mainDom ? 'OK' : 'NO'}, 훅=${res.replacer ? 'OK' : 'NO'}`
      });
    }
    return res;
  }

  async function writeDatabase(dbPatch, { hostOverride = 'auto' } = {}) {
    const perm = await ensureDbWritePermission('데이터베이스 저장', { hostOverride });
    if (!perm.ok) {
      return { ok: false, code: perm.code, message: perm.message };
    }
    const hostInfo = perm.hostInfo || (await detectHost(hostOverride));

    const executeWrite = async () => {
      if (hostInfo.capabilities.hasRequestPluginPermission) {
        if (typeof api.setDatabase === 'function') {
          await api.setDatabase(dbPatch);
          return { ok: true, method: 'setDatabase', host: hostInfo.effectiveHost };
        }
        if (typeof api.setDatabaseLite === 'function') {
          await api.setDatabaseLite(dbPatch);
          return { ok: true, method: 'setDatabaseLite', host: hostInfo.effectiveHost };
        }
      } else if (hostInfo.effectiveHost === 'pocketrisu') {
        if (typeof api.setDatabaseLite === 'function') {
          await api.setDatabaseLite(dbPatch);
          return { ok: true, method: 'setDatabaseLite', host: 'pocketrisu' };
        }
        if (typeof api.setDatabase === 'function') {
          await api.setDatabase(dbPatch);
          return { ok: true, method: 'setDatabase', host: 'pocketrisu' };
        }
      }
      return {
        ok: false,
        code: 'DB_WRITE_UNAVAILABLE',
        message: '현재 호스트에서 DB 쓰기 경로를 사용할 수 없습니다.'
      };
    };

    try {
      return await executeWrite();
    } catch (err) {
      const msg = String((err && err.message) || err || '');
      if (msg.includes('dbWrite permission was just granted')) {
        await getDatabase(['personas']).catch(() => null);
        return executeWrite();
      }
      throw err;
    }
  }

  /**
   * 모든 외부 HTTP 요청은 호스트 API.nativeFetch()를 경유합니다.
   * - POST/PUT/PATCH에 body가 없으면 RisuAI nativeFetch 제약 대응으로 '{}' 자동 보완
   * - HTTP 204 No Content 시 RisuAI 브리지의 Response 생성 예외를 정상 204로 안전 복구
   */
  async function nativeFetch(url, fetchOptions = {}) {
    if (!api || typeof api.nativeFetch !== 'function') {
      throw new Error('호스트 API.nativeFetch()를 사용할 수 없습니다.');
    }

    const method = String(fetchOptions.method || 'GET').toUpperCase();
    const headers = fetchOptions.headers ? { ...fetchOptions.headers } : {};
    const reqInit = { method, headers };

    if (
      fetchOptions.body !== undefined &&
      fetchOptions.body !== null &&
      fetchOptions.body !== ''
    ) {
      reqInit.body = fetchOptions.body;
    } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      reqInit.body = '{}';
      const hasContentType = Object.keys(headers).some(
        (k) => k.toLowerCase() === 'content-type'
      );
      if (!hasContentType) {
        headers['Content-Type'] = 'application/json';
      }
    }

    let res;
    try {
      res = await api.nativeFetch(url, reqInit);
    } catch (err) {
      const errMsg = String((err && err.message) || err || '');
      if (/null body status cannot have body/i.test(errMsg)) {
        if (diagnostics) {
          diagnostics.record('INFO', {
            code: 'HTTP_204_SYNTH',
            status: 204,
            source: 'nativeFetch',
            message: `${method} ${safeUrlPath(url)} → 204 No Content (RisuAI 브리지 복구)`
          });
        }
        return {
          ok: true,
          status: 204,
          headers: {},
          getHeader: () => null,
          text: '',
          json: null,
          synthesized204: true
        };
      }
      if (diagnostics) {
        diagnostics.record('ERROR', {
          code: 'NATIVE_FETCH_THROW',
          source: 'nativeFetch',
          message: `${method} ${safeUrlPath(url)} 실패: ${errMsg}`
        });
      }
      throw err;
    }

    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500;
    const ok = typeof res.ok === 'boolean' ? res.ok : status >= 200 && status < 300;

    let textBody = '';
    let jsonBody = null;

    if (status !== 204) {
      if (typeof res.text === 'function') {
        try {
          textBody = await res.text();
        } catch (_err) {
          textBody = '';
        }
        if (textBody) {
          try {
            jsonBody = JSON.parse(textBody);
          } catch (_err) {
            jsonBody = null;
          }
        }
      } else if (typeof res.json === 'function') {
        try {
          jsonBody = await res.json();
          textBody = JSON.stringify(jsonBody);
        } catch (_err) {
          jsonBody = null;
        }
      } else if (res.data !== undefined && res.data !== null) {
        if (typeof res.data === 'string') {
          textBody = res.data;
          try {
            jsonBody = JSON.parse(textBody);
          } catch (_err) {
            jsonBody = null;
          }
        } else if (typeof res.data === 'object') {
          jsonBody = res.data;
          textBody = JSON.stringify(res.data);
        }
      }
    }

    if (diagnostics) {
      diagnostics.record(ok ? 'INFO' : 'WARN', {
        code: ok ? 'HTTP_OK' : 'HTTP_ERR',
        status,
        source: 'nativeFetch',
        message: `${method} ${safeUrlPath(url)} → HTTP ${status}`
      });
    }

    return {
      ok,
      status,
      headers: res.headers || {},
      getHeader: (name) => readHeaderCaseInsensitive(res.headers, name),
      text: textBody,
      json: jsonBody
    };
  }

  /**
   * RisuAI & PocketRisu v3 공식 플러그인 설정 메뉴 등록 (ARCHEIA / ChangNaem / BriarStudy 검증 패턴)
   */
  async function registerSetting(label, callback, icon = '', iconType = 'html', menuId = PLUGIN_META.menuId) {
    if (!api || typeof api.registerSetting !== 'function') {
      return null;
    }
    try {
      const handle = await api.registerSetting(label, callback, icon, iconType, menuId);
      return handle || { id: menuId, ok: true };
    } catch (_err) {
      try {
        const handle = await api.registerSetting(label, callback, icon, iconType);
        return handle || { id: menuId, ok: true };
      } catch (_err2) {
        return null;
      }
    }
  }

  async function unregisterUIPart(partId) {
    if (!partId || !api || typeof api.unregisterUIPart !== 'function') {
      return false;
    }
    try {
      await api.unregisterUIPart(partId);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function showContainer(mode = 'fullscreen') {
    if (!api || typeof api.showContainer !== 'function') {
      return false;
    }
    await api.showContainer(mode);
    return true;
  }

  async function hideContainer() {
    if (!api || typeof api.hideContainer !== 'function') {
      return false;
    }
    try {
      await api.hideContainer();
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function getRootDocument() {
    if (!api || typeof api.getRootDocument !== 'function') {
      return null;
    }
    return api.getRootDocument();
  }

  async function registerUnload(handler) {
    if (!api || typeof api.onUnload !== 'function') {
      return false;
    }
    try {
      await api.onUnload(handler);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function getCharacter() {
    if (!api || typeof api.getCharacter !== 'function') return null;
    try {
      return await api.getCharacter();
    } catch (_err) {
      return null;
    }
  }

  async function getCurrentCharacterIndex() {
    if (!api || typeof api.getCurrentCharacterIndex !== 'function') return -1;
    try {
      const idx = await api.getCurrentCharacterIndex();
      return typeof idx === 'number' ? idx : -1;
    } catch (_err) {
      return -1;
    }
  }

  async function getCurrentChatIndex() {
    if (!api || typeof api.getCurrentChatIndex !== 'function') return -1;
    try {
      const idx = await api.getCurrentChatIndex();
      return typeof idx === 'number' ? idx : -1;
    } catch (_err) {
      return -1;
    }
  }

  async function getChatFromIndex(charIdx, chatIdx) {
    if (!api || typeof api.getChatFromIndex !== 'function') return null;
    try {
      return await api.getChatFromIndex(charIdx, chatIdx);
    } catch (_err) {
      return null;
    }
  }

  async function getCurrentLorebookEntries() {
    if (!api || typeof api.getCurrentLorebookEntries !== 'function') return [];
    try {
      const list = await api.getCurrentLorebookEntries();
      return Array.isArray(list) ? list : [];
    } catch (_err) {
      return [];
    }
  }

  /**
   * 현재 활성 봇의 실제 로어북(character.globalLore)에 RisuPotify.Music.List 항목을 직접 저장/갱신/삭제
   * - 공식 RisuAI v3 API: getCharacter() + setCharacter(char) (또는 setChar / setCharacterFromIndex)
   */
  async function saveCharacterLorebookEntry({
    comment = 'RisuPotify.Music.List',
    key = '__risupotify_music_list__',
    content = '',
    alwaysActive = false,
    removeIfEmpty = false
  } = {}) {
    if (!api) {
      return { ok: false, code: 'NO_HOST_API', message: '호스트 앱 연결을 찾을 수 없습니다.' };
    }
    if (typeof api.requestPluginPermission === 'function' && !grantedPerms.has('dbWrite')) {
      const perm = await ensureDbWritePermission('봇 로어북 저장');
      if (!perm.ok) {
        return { ok: false, code: perm.code, message: perm.message };
      }
    }
    const charObj = await getCharacter();
    if (!charObj || typeof charObj !== 'object') {
      return { ok: false, code: 'NO_CHARACTER', message: '현재 열려 있는 봇을 찾지 못했습니다. 채팅방에 들어간 상태에서 다시 시도해 주세요.' };
    }

    const canSetChar = typeof api.setCharacter === 'function';
    const canSetCharLegacy = typeof api.setChar === 'function';
    const charIdx = await getCurrentCharacterIndex();
    const canSetByIdx = charIdx >= 0 && typeof api.setCharacterFromIndex === 'function';

    if (!canSetChar && !canSetCharLegacy && !canSetByIdx) {
      return {
        ok: false,
        code: 'LOREBOOK_API_UNAVAILABLE',
        message: '현재 앱 버전에서는 플러그인이 봇 로어북을 직접 수정할 수 없습니다. 아래 [로어북 내용 복사]로 붙여넣어 주세요.'
      };
    }

    const existingLore = Array.isArray(charObj.globalLore) ? charObj.globalLore.slice() : [];
    const targetComment = String(comment || 'RisuPotify.Music.List').trim();
    const targetKey = String(key || '__risupotify_music_list__').trim();
    const matchIdx = existingLore.findIndex((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const c = String(entry.comment || '').trim();
      const k = String(entry.key || '').trim();
      return c === targetComment || (targetKey && k === targetKey);
    });

    const trimmedContent = String(content || '').trim();
    if (removeIfEmpty && !trimmedContent) {
      if (matchIdx !== -1) {
        existingLore.splice(matchIdx, 1);
      }
    } else {
      const prevEntry = matchIdx !== -1 ? existingLore[matchIdx] : {};
      const nextEntry = {
        ...prevEntry,
        key: String(key || '__risupotify_music_list__'),
        secondkey: prevEntry.secondkey || '',
        insertorder: Number.isFinite(Number(prevEntry.insertorder)) ? Number(prevEntry.insertorder) : 100,
        comment: String(comment || 'RisuPotify.Music.List'),
        content: trimmedContent,
        mode: prevEntry.mode || 'normal',
        alwaysActive: Boolean(alwaysActive),
        selective: false,
        useRegex: false
      };
      if (matchIdx !== -1) {
        existingLore[matchIdx] = nextEntry;
      } else {
        existingLore.push(nextEntry);
      }
    }

    const updatedChar = { ...charObj, globalLore: existingLore };
    try {
      if (canSetChar) {
        await api.setCharacter(updatedChar);
      } else if (canSetCharLegacy) {
        await api.setChar(updatedChar);
      } else {
        await api.setCharacterFromIndex(charIdx, updatedChar);
      }
      if (diagnostics) {
        diagnostics.record('INFO', {
          code: 'LOREBOOK_SAVED',
          source: 'host',
          message: `봇 로어북 "${comment}" 저장 완료`
        });
      }
      return {
        ok: true,
        comment,
        removed: Boolean(removeIfEmpty && !trimmedContent)
      };
    } catch (err) {
      if (diagnostics) {
        diagnostics.recordError('host', err, 'LOREBOOK_WRITE_FAIL');
      }
      return {
        ok: false,
        code: 'LOREBOOK_WRITE_FAIL',
        message: `로어북 직접 저장에 실패했습니다: ${(err && err.message) || err}`
      };
    }
  }

  async function addRisuScriptHandler(mode, handler) {
    if (!api || typeof api.addRisuScriptHandler !== 'function') return false;
    try {
      await api.addRisuScriptHandler(mode, handler);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function removeRisuScriptHandler(mode, handler) {
    if (!api || typeof api.removeRisuScriptHandler !== 'function') return false;
    try {
      await api.removeRisuScriptHandler(mode, handler);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function addRisuChatListener(eventType, handler) {
    if (!api || typeof api.addRisuChatListener !== 'function') return false;
    try {
      await api.addRisuChatListener(eventType, handler);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function createMutationObserver(callback) {
    if (!api || typeof api.createMutationObserver !== 'function') return null;
    try {
      return await api.createMutationObserver(callback);
    } catch (_err) {
      return null;
    }
  }

  function logDebug(enabled, label, payload) {
    if (!enabled) return;
    if (typeof console !== 'undefined' && typeof console.info === 'function') {
      if (payload === undefined) {
        console.info(`[RisuPotify] ${label}`);
      } else {
        console.info(`[RisuPotify] ${label}`, sanitizeForLog(payload));
      }
    }
  }

  return {
    getApi,
    detectHost,
    clearHostCache,
    setContainerLifecycle,
    resetPermissionCache,
    getPermissionStatus,
    withContainerHiddenForPermission,
    ensureDbWritePermission,
    requestAllPermissions,
    getDatabase,
    writeDatabase,
    getActivePersona,
    listPersonas,
    nativeFetch,
    registerSetting,
    unregisterUIPart,
    showContainer,
    hideContainer,
    getRootDocument,
    registerUnload,
    getCharacter,
    getCurrentCharacterIndex,
    getCurrentChatIndex,
    getChatFromIndex,
    getCurrentLorebookEntries,
    saveCharacterLorebookEntry,
    addRisuScriptHandler,
    removeRisuScriptHandler,
    addRisuChatListener,
    createMutationObserver,
    mergeManagedCss,
    logDebug
  };
}

module.exports = {
  resolveHostApi,
  mergeManagedCss,
  readHeaderCaseInsensitive,
  createHostAdapter
};
