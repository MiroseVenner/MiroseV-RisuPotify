'use strict';

/**
 * RisuPotify 통합 8종 AI 모델 클라이언트
 * - 공식 제공자 5종(OpenAI, Google AI Studio, Google Vertex AI, Anthropic, OpenRouter)은 공식 API 호출 주소 고정
 * - '기타 (직접 입력)'(custom)만 사용자가 호출 주소를 직접 입력·수정 가능
 * - 모든 외부 호출은 API.nativeFetch() 경유, API 키는 risupotify.auth.v1 격리 및 HTTP 헤더 전송
 */

const LLM_PROVIDERS = Object.freeze({
  host: Object.freeze({
    id: 'host',
    label: '내장 보조 모델 (무키 추천 · 기본)',
    shortLabel: '내장 보조 모델',
    isExternal: false,
    isDecisionOnly: false,
    editableEndpoint: false,
    fixedEndpoint: '',
    defaultModel: '',
    placeholderModel: '',
    keyLabel: ''
  }),
  gemini_decision: Object.freeze({
    id: 'gemini_decision',
    label: 'Google AI Studio · Gemini Decision 2 (1순위 추천 · 선곡 전용)',
    shortLabel: 'AIS · Gemini Decision 2',
    isExternal: true,
    isDecisionOnly: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
    defaultModel: 'gemini-decision-2',
    placeholderModel: 'gemini-decision-2',
    keyLabel: 'Google AI Studio API 키 (Gemini / Decision 2 공용)'
  }),
  openrouter_gemini_decision: Object.freeze({
    id: 'openrouter_gemini_decision',
    label: 'OpenRouter · Gemini Decision 2 (1순위 추천 · 선곡 전용)',
    shortLabel: 'OR · Gemini Decision 2',
    isExternal: true,
    isDecisionOnly: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://openrouter.ai/api/v1/decisions',
    fallbackEndpoint: 'https://openrouter.ai/api/alpha/decisions',
    defaultModel: 'google/gemini-decision-2',
    placeholderModel: 'google/gemini-decision-2',
    keyLabel: 'OpenRouter API 키 (Gemini Decision 2 / Jev / OpenRouter 공용)'
  }),
  openrouter_jev: Object.freeze({
    id: 'openrouter_jev',
    label: 'OpenRouter · Jev (대안 추천 · 선곡 전용)',
    shortLabel: 'OpenRouter · Jev',
    isExternal: true,
    isDecisionOnly: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://openrouter.ai/api/alpha/decisions',
    defaultModel: 'typesafe/jev-latest',
    placeholderModel: 'typesafe/jev-latest',
    keyLabel: 'OpenRouter API 키 (Gemini Decision 2 / Jev / OpenRouter 공용)'
  }),
  host_main: Object.freeze({
    id: 'host_main',
    label: '내장 메인 모델 (RisuAI 메인)',
    shortLabel: '내장 메인 모델',
    isExternal: false,
    editableEndpoint: false,
    fixedEndpoint: '',
    defaultModel: '',
    placeholderModel: '',
    keyLabel: ''
  }),
  main: Object.freeze({
    id: 'main',
    label: '메인 모델 (내부 BGM 태그 삽입)',
    shortLabel: '메인 모델 (태그)',
    isExternal: false,
    editableEndpoint: false,
    fixedEndpoint: '',
    defaultModel: '',
    placeholderModel: '',
    keyLabel: ''
  }),
  manual: Object.freeze({
    id: 'manual',
    label: '수동 선택만 사용 (자동 선곡 끔)',
    shortLabel: '수동 선택',
    isExternal: false,
    editableEndpoint: false,
    fixedEndpoint: '',
    defaultModel: '',
    placeholderModel: '',
    keyLabel: ''
  }),
  openai: Object.freeze({
    id: 'openai',
    label: '외부 OpenAI 호환',
    shortLabel: 'OpenAI',
    isExternal: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    placeholderModel: 'gpt-4o-mini',
    keyLabel: 'OpenAI API 키'
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: '외부 Google AI Studio 호환',
    shortLabel: 'Google AI Studio',
    isExternal: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
    defaultModel: 'gemini-2.0-flash',
    placeholderModel: 'gemini-2.0-flash',
    keyLabel: 'Google AI Studio API 키'
  }),
  vertex: Object.freeze({
    id: 'vertex',
    label: '외부 Google Vertex AI 호환',
    shortLabel: 'Google Vertex AI',
    isExternal: true,
    editableEndpoint: false,
    fixedEndpoint:
      'https://{location}-aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent',
    defaultLocation: 'us-central1',
    defaultModel: 'gemini-2.0-flash',
    placeholderModel: 'gemini-2.0-flash',
    keyLabel: 'Vertex AI 액세스 토큰 (또는 API 키)'
  }),
  anthropic: Object.freeze({
    id: 'anthropic',
    label: '외부 Anthropic 호환',
    shortLabel: 'Anthropic',
    isExternal: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://api.anthropic.com/v1/messages',
    defaultModel: 'claude-3-5-haiku-latest',
    placeholderModel: 'claude-3-5-haiku-latest',
    keyLabel: 'Anthropic API 키'
  }),
  openrouter: Object.freeze({
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    isExternal: true,
    editableEndpoint: false,
    fixedEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'google/gemini-2.0-flash-001',
    placeholderModel: 'google/gemini-2.0-flash-001',
    keyLabel: 'OpenRouter API 키'
  }),
  custom: Object.freeze({
    id: 'custom',
    label: '기타 (직접 입력)',
    shortLabel: '기타 모델',
    isExternal: true,
    editableEndpoint: true,
    fixedEndpoint: '',
    defaultModel: 'gpt-4o-mini',
    placeholderModel: '사용할 모델 이름',
    keyLabel: '외부 AI API 키 (선택)'
  })
});

const EXTERNAL_PROVIDER_IDS = Object.freeze([
  'gemini_decision',
  'openrouter_gemini_decision',
  'openrouter_jev',
  'openai',
  'gemini',
  'vertex',
  'anthropic',
  'openrouter',
  'custom'
]);

const AUTO_SELECT_MODEL_IDS = Object.freeze([
  'gemini_decision',
  'openrouter_gemini_decision',
  'openrouter_jev',
  'host',
  'main',
  'openai',
  'gemini',
  'vertex',
  'anthropic',
  'openrouter',
  'custom',
  'manual'
]);

const CREATOR_MODEL_IDS = Object.freeze([
  'host',
  'host_main',
  'openai',
  'gemini',
  'vertex',
  'anthropic',
  'openrouter',
  'custom'
]);

function isDecisionOnlyProvider(providerId) {
  return Boolean(LLM_PROVIDERS[providerId] && LLM_PROVIDERS[providerId].isDecisionOnly);
}

function getProviderMeta(providerId) {
  return LLM_PROVIDERS[providerId] || LLM_PROVIDERS.host;
}

function getProviderLabel(providerId, { short = false } = {}) {
  const meta = getProviderMeta(providerId);
  return short ? meta.shortLabel : meta.label;
}

function resolveProviderEndpoint(providerId, providerCfg = {}) {
  const meta = getProviderMeta(providerId);
  if (!meta.isExternal) return '';
  if (providerId === 'custom') {
    return String(providerCfg.endpoint || '').trim();
  }
  const modelName = String(providerCfg.model || '').trim() || meta.defaultModel;
  if (providerId === 'gemini') {
    return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
  }
  if (providerId === 'vertex') {
    const loc = String(providerCfg.location || '').trim() || meta.defaultLocation || 'us-central1';
    const proj = String(providerCfg.project || '').trim();
    if (!proj) {
      return meta.fixedEndpoint
        .replace(/\{location\}/g, loc)
        .replace(/\{model\}/g, modelName);
    }
    return `https://${encodeURIComponent(loc)}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(proj)}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(modelName)}:generateContent`;
  }
  return meta.fixedEndpoint;
}

async function extractResultString(rawRes) {
  if (typeof rawRes === 'string') return rawRes;
  if (!rawRes) return '';
  if (typeof rawRes.result === 'string') return rawRes.result;
  if (rawRes.result && typeof rawRes.result.getReader === 'function') {
    const reader = rawRes.result.getReader();
    let acc = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (typeof value === 'string') acc += value;
        else if (value && typeof value['0'] === 'string') acc = value['0'];
      }
    } finally {
      reader.releaseLock();
    }
    return acc;
  }
  return String(rawRes.message || rawRes.content || '');
}

async function callHostLlm(api, messages, { useMainModel = false } = {}) {
  if (!api || typeof api.runLLMModel !== 'function') {
    throw new Error('호스트 내장 AI 호출 API(runLLMModel)를 지원하지 않는 환경입니다.');
  }
  const primaryMode = useMainModel ? 'model' : 'submodel';
  let res = await api.runLLMModel({
    mode: primaryMode,
    messages,
    allowPlugins: true
  });
  if (res && res.type === 'fail' && !useMainModel) {
    res = await api.runLLMModel({
      mode: 'otherAx',
      messages,
      allowPlugins: true
    });
  }
  if (res && res.type === 'fail') {
    const label = useMainModel ? '호스트 메인 모델' : '호스트 보조 모델';
    throw new Error(`${label} 호출 실패: ${res.result || res.message || 'unknown'}`);
  }
  return extractResultString(res);
}

function getProviderApiKey(auth, providerId) {
  if (!auth || typeof auth !== 'object') return '';
  const keys = auth.externalKeys && typeof auth.externalKeys === 'object' ? auth.externalKeys : null;
  if (keys && typeof keys[providerId] === 'string' && keys[providerId].trim()) {
    return keys[providerId].trim();
  }
  // Google AI Studio 일반 모델과 Gemini Decision 2는 동일 API 키 자동 공유
  if (keys && (providerId === 'gemini_decision' || providerId === 'gemini')) {
    const alt = providerId === 'gemini_decision' ? keys.gemini : keys.gemini_decision;
    if (typeof alt === 'string' && alt.trim()) return alt.trim();
  }
  // OpenRouter 3종(Gemini Decision 2 / Jev / 일반 OpenRouter)은 동일 API 키 자동 공유
  if (
    keys &&
    (providerId === 'openrouter_gemini_decision' ||
      providerId === 'openrouter_jev' ||
      providerId === 'openrouter')
  ) {
    for (const candidate of ['openrouter_gemini_decision', 'openrouter_jev', 'openrouter']) {
      if (candidate !== providerId && typeof keys[candidate] === 'string' && keys[candidate].trim()) {
        return keys[candidate].trim();
      }
    }
  }
  // 구버전 단일 키 폴백
  if (auth.externalLlm && typeof auth.externalLlm.apiKey === 'string' && auth.externalLlm.apiKey.trim()) {
    return auth.externalLlm.apiKey.trim();
  }
  return '';
}

function hasProviderApiKey(auth, providerId) {
  return Boolean(getProviderApiKey(auth, providerId));
}

async function callOpenAiCompatible({ hostAdapter, url, model, apiKey, messages, temperature = 0.25, maxTokens = 400, extraHeaders = null, label = '외부 OpenAI 호환' }) {
  if (!url) {
    throw new Error(`${label} 호출 주소가 비어 있습니다. 고급 설정에서 API 주소를 입력해 주세요.`);
  }
  const headers = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {})
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const res = await hostAdapter.nativeFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens
    })
  });
  if (!res.ok) {
    throw new Error(`${label} API 오류 (HTTP ${res.status})`);
  }
  const content =
    res.json &&
    res.json.choices &&
    res.json.choices[0] &&
    res.json.choices[0].message &&
    res.json.choices[0].message.content;
  return typeof content === 'string' ? content : res.text || '';
}

async function callGeminiLike({ hostAdapter, url, apiKey, messages, temperature = 0.25, maxTokens = 400, isVertex = false }) {
  const sysMsg = messages.find((m) => m.role === 'system');
  const usrMsgs = messages.filter((m) => m.role !== 'system');
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    if (isVertex && !/^AIza/i.test(apiKey)) {
      headers.Authorization = /^Bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`;
    } else {
      headers['x-goog-api-key'] = apiKey;
    }
  }
  const res = await hostAdapter.nativeFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      systemInstruction: sysMsg ? { parts: [{ text: sysMsg.content }] } : undefined,
      contents: usrMsgs.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content || '') }]
      })),
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens
      }
    })
  });
  if (!res.ok) {
    throw new Error(`${isVertex ? 'Google Vertex AI' : 'Google AI Studio'} API 오류 (HTTP ${res.status})`);
  }
  const parts =
    res.json &&
    res.json.candidates &&
    res.json.candidates[0] &&
    res.json.candidates[0].content &&
    res.json.candidates[0].content.parts;
  if (Array.isArray(parts)) {
    return parts.map((p) => (p && p.text ? p.text : '')).join('');
  }
  return res.text || '';
}

async function callAnthropic({ hostAdapter, url, model, apiKey, messages, temperature = 0.25, maxTokens = 400 }) {
  const sysMsg = messages.find((m) => m.role === 'system');
  const chatMsgs = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '')
    }));
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01'
  };
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  const res = await hostAdapter.nativeFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      system: sysMsg ? String(sysMsg.content || '') : undefined,
      messages: chatMsgs.length ? chatMsgs : [{ role: 'user', content: '' }],
      temperature,
      max_tokens: maxTokens
    })
  });
  if (!res.ok) {
    throw new Error(`외부 Anthropic API 오류 (HTTP ${res.status})`);
  }
  const blocks = res.json && Array.isArray(res.json.content) ? res.json.content : [];
  if (blocks.length > 0) {
    return blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('');
  }
  return res.text || '';
}

function hasUnclosedThinkingBlock(text) {
  if (typeof text !== 'string' || !text) return false;
  const tags = ['think', 'thinking', 'thoughts', 'reasoning'];
  for (const tag of tags) {
    const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi');
    const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
    let lastOpen = -1;
    let m;
    while ((m = openRe.exec(text)) !== null) lastOpen = m.index;
    if (lastOpen === -1) continue;
    let lastClose = -1;
    while ((m = closeRe.exec(text)) !== null) lastClose = m.index;
    if (lastClose < lastOpen) return true;
  }
  return false;
}

function stripThinkingBlocks(text) {
  if (typeof text !== 'string' || !text) return '';
  let out = text
    .replace(/<(think|thinking|thoughts|reasoning)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(think|thinking|thoughts|reasoning)(?:\s[^>]*)?>[\s\S]*$/gi, ' ');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

const MODEL_TRACK_CAPS = Object.freeze({
  DECISION: 250,
  JEV: 250,
  AUX_GENERATION: 500,
  MAIN_TAG: 15,
  PER_CHARACTER_QUOTA: 50,
  PER_PERSONA_QUOTA: 50
});

function getTrackSelectionCap(providerId) {
  const pid = String(providerId || '').trim();
  if (isDecisionOnlyProvider(pid)) return MODEL_TRACK_CAPS.DECISION;
  if (pid === 'main') return MODEL_TRACK_CAPS.MAIN_TAG;
  return MODEL_TRACK_CAPS.AUX_GENERATION;
}

function getTaggingBatchSpec(providerId) {
  const raw = String(providerId || '').trim();
  const normalized = !raw || isDecisionOnlyProvider(raw) || raw === 'main' || raw === 'manual' ? 'host' : raw;
  if (normalized === 'host' || normalized === 'host_main') {
    return { providerId: normalized, batchSize: 50, maxTokens: 8192, isExternal: false };
  }
  return { providerId: normalized, batchSize: 100, maxTokens: 16384, isExternal: true };
}

function selectTopTracksLocally(validTracks, stateText, currentTrack, recentTrackIds = [], limit = 250, options = {}) {
  if (!Array.isArray(validTracks) || validTracks.length <= limit) return validTracks;
  const hay = String(stateText || '').toLowerCase();
  const recentSet = new Set(Array.isArray(recentTrackIds) ? recentTrackIds : []);
  const curId = currentTrack && currentTrack.id ? currentTrack.id : '';

  const scored = validTracks.map((tr, idx) => {
    let score = Number(tr.priority) || 1;
    if (tr.id === curId) score += 20;
    if (tr.personaMatched) score += 6;
    if (recentSet.has(tr.id)) score -= 3;
    const tokens = [
      ...(Array.isArray(tr.characters) ? tr.characters : []),
      ...(Array.isArray(tr.moods) ? tr.moods : []),
      tr.title || '',
      tr.note || ''
    ];
    for (const rawTok of tokens) {
      const tok = String(rawTok || '').trim().toLowerCase();
      if (tok.length >= 2 && hay.includes(tok)) {
        score += 4;
      }
    }
    return { tr, score, idx };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  // 다중 캐릭터 봇(고유 등장인물 2명 이상)일 때만 캐릭터당 50곡 균등 쿼터 적용,
  // 1인 캐릭터 봇·공통 플리·오토 DJ는 전체 limit을 제한 없이 사용
  const distinctChars = new Set();
  for (const tr of validTracks) {
    if (Array.isArray(tr.characters)) {
      for (const c of tr.characters) {
        const norm = String(c || '').trim().toLowerCase();
        if (norm) distinctChars.add(norm);
      }
    }
  }
  const useCharQuota = distinctChars.size >= 2;
  const perCharQuota = Math.max(
    1,
    Number(options && options.perCharacterQuota) || MODEL_TRACK_CAPS.PER_CHARACTER_QUOTA
  );
  const perPersonaQuota = Math.max(
    1,
    Number(options && options.perPersonaQuota) || MODEL_TRACK_CAPS.PER_PERSONA_QUOTA
  );

  const selected = [];
  const overflow = [];
  const charCounts = new Map();
  const personaCounts = new Map();

  for (let i = 0; i < scored.length; i += 1) {
    if (selected.length >= limit) break;
    const { tr } = scored[i];
    const normChars = Array.isArray(tr.characters)
      ? tr.characters.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const normPersonas = Array.isArray(tr.personas)
      ? tr.personas.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean)
      : [];

    if (tr.id !== curId) {
      if (useCharQuota && normChars.length > 0) {
        const allCharsFull = normChars.every((c) => (charCounts.get(c) || 0) >= perCharQuota);
        if (allCharsFull) {
          overflow.push(tr);
          continue;
        }
      }
      if (normPersonas.length > 0) {
        const allPersonasFull = normPersonas.every((p) => (personaCounts.get(p) || 0) >= perPersonaQuota);
        if (allPersonasFull) {
          overflow.push(tr);
          continue;
        }
      }
    }

    selected.push(tr);
    for (const c of normChars) {
      charCounts.set(c, (charCounts.get(c) || 0) + 1);
    }
    for (const p of normPersonas) {
      personaCounts.set(p, (personaCounts.get(p) || 0) + 1);
    }
  }

  for (let i = 0; i < overflow.length && selected.length < limit; i += 1) {
    selected.push(overflow[i]);
  }
  return selected;
}

function formatTrackCriteriaForDecision(track) {
  const parts = [];
  if (track.title) parts.push(track.artist ? `${track.title} - ${track.artist}` : track.title);
  if (Array.isArray(track.characters) && track.characters.length) {
    parts.push(`등장인물:${track.characters.join(',')}`);
  }
  if (Array.isArray(track.personas) && track.personas.length) {
    parts.push(`페르소나:${track.personas.join(',')}${track.personaMatched ? '(현재 페르소나 전용)' : ''}`);
  }
  if (Array.isArray(track.moods) && track.moods.length) {
    parts.push(`분위기:${track.moods.join(',')}`);
  }
  if (track.note) parts.push(track.note);
  if (Number(track.priority) >= 3) parts.push('[클라이맥스 우선]');
  return parts.join(' | ').slice(0, 260) || track.id;
}

async function runSingleDecisionChoice({ providerId, hostAdapter, model, apiKey, stateText, instructions, criteria }) {
  const pid = isDecisionOnlyProvider(providerId) ? providerId : 'gemini_decision';
  const meta = LLM_PROVIDERS[pid];
  const resolvedModel = String(model || '').trim() || meta.defaultModel;

  let res;
  if (pid === 'gemini_decision') {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
    }
    res = await hostAdapter.nativeFetch(meta.fixedEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: resolvedModel,
        input: stateText,
        questions: {
          bgm: {
            type: 'choice',
            instructions,
            criteria
          }
        }
      })
    });
    if (!res.ok) {
      throw new Error(`Google AI Studio Gemini Decision 2 API 오류 (HTTP ${res.status})`);
    }
  } else {
    const headers = {
      'Content-Type': 'application/json',
      'X-Title': 'RisuPotify'
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const payload = JSON.stringify({
      model: resolvedModel,
      state: stateText,
      questions: {
        bgm: {
          type: 'choice',
          instructions,
          criteria
        }
      }
    });
    res = await hostAdapter.nativeFetch(meta.fixedEndpoint, {
      method: 'POST',
      headers,
      body: payload
    });
    if (
      !res.ok &&
      (res.status === 404 || res.status === 405) &&
      meta.fallbackEndpoint
    ) {
      res = await hostAdapter.nativeFetch(meta.fallbackEndpoint, {
        method: 'POST',
        headers,
        body: payload
      });
    }
    if (!res.ok) {
      const errLabel = pid === 'openrouter_jev' ? 'OpenRouter Jev' : 'OpenRouter Gemini Decision 2';
      throw new Error(`${errLabel} API 오류 (HTTP ${res.status})`);
    }
  }

  const body = res.json || {};
  const ans = (body.answers && body.answers.bgm) || body.bgm || {};
  const selected = String(ans.choice || ans.selected || '').trim();
  const probabilities =
    ans.probabilities && typeof ans.probabilities === 'object' ? ans.probabilities : {};
  const confidence = Number.isFinite(Number(ans.confidence)) ? Number(ans.confidence) : 0;
  return { selected, probabilities, confidence };
}

/**
 * Decisions API 전용 초고속·초저가 선곡 호출 (Gemini Decision 2 AIS / OpenRouter · OpenRouter Jev 공용)
 * - 선택지 2~255개 제약 자동 준수 (250곡 초과 시 로컬 사전 필터로 압축해 항상 단 1회만 호출)
 * - 확률 분포(probabilities) 상위 1위 곡 재생 + 2~4위 곡 자동 예약(queueTrackIds)
 */
async function callDecisionModelSelection({
  providerId = 'gemini_decision',
  hostAdapter,
  config = {},
  auth = {},
  recentMessages = [],
  currentTrack = null,
  recentTrackIds = [],
  catalogTracks = [],
  activePersona = null
}) {
  const pid = isDecisionOnlyProvider(providerId) ? providerId : 'gemini_decision';
  const meta = LLM_PROVIDERS[pid];
  const apiKey = getProviderApiKey(auth, pid);
  if (!apiKey) {
    if (pid === 'gemini_decision') {
      throw new Error('Google AI Studio API 키가 설정되지 않았습니다. [고급 설정]에서 Google AI Studio API 키를 입력해 주세요.');
    }
    throw new Error('OpenRouter API 키가 설정되지 않았습니다. [고급 설정]에서 OpenRouter API 키를 입력해 주세요.');
  }

  const pCfg = (config && config.llmProviders && config.llmProviders[pid]) || {};
  const model = String(pCfg.model || '').trim() || meta.defaultModel;

  const recentLimit = Math.min(10, Math.max(2, Number(config.recentTurns) || 4));
  const trimmedRecent = recentMessages.slice(-recentLimit).map((m, idx) => {
    const role = m && m.role === 'user' ? 'USER' : 'CHAR';
    const data = stripThinkingBlocks(
      String((m && (m.data ?? m.content)) || '').replace(/\[BGM\s*:\s*[^\]]+\]/gi, '')
    ).slice(0, 900);
    return `[${idx + 1}:${role}] ${data}`;
  });

  const currentLine = currentTrack
    ? `현재 재생 중인 곡: id=${currentTrack.id || 'unknown'} | ${currentTrack.title || ''}${currentTrack.characters && currentTrack.characters.length ? ` | 등장인물:[${currentTrack.characters.join(',')}]` : ''}`
    : '현재 재생 중인 곡: 없음';

  const validTracks = Array.isArray(catalogTracks)
    ? catalogTracks.filter((t) => t && typeof t.id === 'string' && t.id.trim())
    : [];
  if (validTracks.length === 0) {
    return {
      decision: { action: 'keep', trackId: '', queueTrackIds: [], reason: '등록된 곡이 없습니다.' },
      confidence: 0
    };
  }

  const recentSet = new Set(Array.isArray(recentTrackIds) ? recentTrackIds.filter(Boolean) : []);
  const recentListed =
    validTracks.length > 2 && recentSet.size > 0
      ? validTracks
          .filter((t) => recentSet.has(t.id))
          .slice(0, 5)
          .map((t) => `${t.id}(${t.title || t.id})`)
      : [];
  const recentBlock = recentListed.length
    ? `\n[최근 재생 이력 — 새 곡으로 전환 시 반복 회피 권장]\n${recentListed.join(', ')}`
    : '';

  const personaLine =
    activePersona && activePersona.name
      ? `\n현재 플레이어 페르소나: ${activePersona.name}`
      : '';
  const stateText = `${currentLine}${personaLine}${recentBlock}\n\n[최근 대화]\n${trimmedRecent.join('\n\n')}`;

  const priorityRule =
    config.priorityMode === 'character-first'
      ? '특정 등장인물이 장면의 중심이면 해당 캐릭터 전용 테마곡을 최우선으로 고르세요.'
      : config.priorityMode === 'mood-first'
        ? '등장인물보다 현재 장면의 전반적인 분위기·감정선에 가장 잘 맞는 곡을 우선하세요.'
        : '등장인물 테마와 장면 분위기의 균형을 맞춰 가장 자연스러운 곡을 고르세요.';

  const keepRule = config.strictKeepBias
    ? '현재 재생 중인 곡이 여전히 장면에 어울리면 __keep__을 우선 선택하고, 분위기가 크게 바뀔 때만 곡을 바꾸세요.'
    : '장면·감정·등장인물이 바뀌면 가장 어울리는 곡 ID를 적극적으로 선택하세요. 완전히 같은 분위기가 이어질 때만 __keep__을 선택하세요.';

  const diversityRule = recentListed.length
    ? ' 새 곡으로 바꿀 때는 가급적 [최근 재생 이력]에 없는 신선한 곡을 우선 고르세요.'
    : '';

  const instructions = `롤플레잉 대화의 가장 최근 장면에 가장 어울리는 배경음악을 하나 고르세요. ${priorityRule} ${keepRule}${diversityRule}`;

  // Decisions API choice 상한: 2~255개. 250곡 초과 시 다중 API 호출 없이 스마트 균형 로컬 필터로 압축해 항상 1회만 호출
  const MAX_TRACKS_PER_CALL = getTrackSelectionCap(pid);
  const finalists = selectTopTracksLocally(
    validTracks,
    stateText,
    currentTrack,
    recentTrackIds,
    MAX_TRACKS_PER_CALL
  );

  const finalCriteria = {};
  for (const tr of finalists) {
    finalCriteria[tr.id] = formatTrackCriteriaForDecision(tr);
  }
  if (currentTrack && currentTrack.id) {
    finalCriteria.__keep__ = `현재 재생 중인 곡(${currentTrack.title || currentTrack.id})을 그대로 유지`;
  } else if (Object.keys(finalCriteria).length < 2) {
    // 1곡 카탈로그 시 Decisions API 최소 2선택지 제약 충족
    finalCriteria.__keep__ = '지금은 배경음악을 바꾸거나 재생하지 않고 현재 상태 유지';
  }

  const finalRes = await runSingleDecisionChoice({
    providerId: pid,
    hostAdapter,
    model,
    apiKey,
    stateText,
    instructions,
    criteria: finalCriteria
  });

  const confPct = Math.round(Math.max(0, Math.min(1, finalRes.confidence)) * 100);
  const selected = finalRes.selected;
  const modelTag = pid === 'openrouter_jev' ? 'Jev' : 'Gemini Decision 2';

  if (!selected || selected === '__keep__') {
    return {
      decision: {
        action: 'keep',
        trackId: '',
        queueTrackIds: [],
        reason: `${modelTag} 판정: 현재 곡 유지${confPct ? ` (신뢰도 ${confPct}%)` : ''}`
      },
      confidence: finalRes.confidence
    };
  }

  // 확률 분포 상위 2~4위 곡을 다음 곡 자동 예약 리스트로 추출 (최근 재생곡 후순위)
  const rankedRunners = Object.entries(finalRes.probabilities)
    .filter(([id, prob]) => id !== selected && id !== '__keep__' && id !== '__pause__' && Number(prob) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([id]) => id);
  const freshRunners = rankedRunners.filter((id) => !recentSet.has(id));
  const queueTrackIds = (freshRunners.length >= 2 ? freshRunners : [...freshRunners, ...rankedRunners.filter((id) => recentSet.has(id))]).slice(0, 3);

  return {
    decision: {
      action: 'play',
      trackId: selected,
      queueTrackIds,
      reason: `${modelTag} 초고속 선곡${confPct ? ` (적합도 ${confPct}%)` : ''}`
    },
    confidence: finalRes.confidence
  };
}

async function callOpenRouterJevDecision(args = {}) {
  return callDecisionModelSelection({ ...args, providerId: 'openrouter_jev' });
}

/**
 * 지정된 제공자 ID로 통합 LLM 호출
 */
async function callLlmByProvider({
  providerId = 'host',
  messages,
  temperature = 0.25,
  maxTokens = 400,
  config = {},
  auth = {},
  hostAdapter
}) {
  const pid = LLM_PROVIDERS[providerId] ? providerId : 'host';
  if (isDecisionOnlyProvider(pid)) {
    throw new Error(`${getProviderMeta(pid).shortLabel}은(는) 대화 중 자동 선곡 전용 모델입니다. 제작자 스튜디오에서는 내장 보조/메인 모델 또는 일반 생성 AI를 선택해 주세요.`);
  }
  if (pid === 'host' || pid === 'main' || pid === 'manual') {
    return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: false });
  }
  if (pid === 'host_main') {
    return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: true });
  }

  const allProviderCfg = (config && config.llmProviders) || {};
  const pCfg = allProviderCfg[pid] || {};
  const meta = getProviderMeta(pid);
  const model = String(pCfg.model || '').trim() || meta.defaultModel;
  const apiKey = getProviderApiKey(auth, pid);

  if (pid === 'openai') {
    return callOpenAiCompatible({
      hostAdapter,
      url: meta.fixedEndpoint,
      model,
      apiKey,
      messages,
      temperature,
      maxTokens,
      label: '외부 OpenAI 호환'
    });
  }

  if (pid === 'openrouter') {
    return callOpenAiCompatible({
      hostAdapter,
      url: meta.fixedEndpoint,
      model,
      apiKey,
      messages,
      temperature,
      maxTokens,
      extraHeaders: { 'X-Title': 'RisuPotify' },
      label: 'OpenRouter'
    });
  }

  if (pid === 'gemini') {
    const url = resolveProviderEndpoint('gemini', { model });
    return callGeminiLike({
      hostAdapter,
      url,
      apiKey,
      messages,
      temperature,
      maxTokens,
      isVertex: false
    });
  }

  if (pid === 'vertex') {
    const project = String(pCfg.project || '').trim();
    if (!project) {
      throw new Error('Google Vertex AI 프로젝트 ID가 비어 있습니다. 고급 설정에서 프로젝트 ID를 입력해 주세요.');
    }
    const url = resolveProviderEndpoint('vertex', {
      location: pCfg.location,
      project,
      model
    });
    return callGeminiLike({
      hostAdapter,
      url,
      apiKey,
      messages,
      temperature,
      maxTokens,
      isVertex: true
    });
  }

  if (pid === 'anthropic') {
    return callAnthropic({
      hostAdapter,
      url: meta.fixedEndpoint,
      model,
      apiKey,
      messages,
      temperature,
      maxTokens
    });
  }

  if (pid === 'custom') {
    const endpoint = String(pCfg.endpoint || config.auxEndpoint || '').trim();
    return callOpenAiCompatible({
      hostAdapter,
      url: endpoint,
      model,
      apiKey,
      messages,
      temperature,
      maxTokens,
      label: '기타 외부 AI'
    });
  }

  return callHostLlm(hostAdapter.getApi(), messages, { useMainModel: false });
}

module.exports = {
  LLM_PROVIDERS,
  MODEL_TRACK_CAPS,
  EXTERNAL_PROVIDER_IDS,
  AUTO_SELECT_MODEL_IDS,
  CREATOR_MODEL_IDS,
  getProviderMeta,
  getProviderLabel,
  isDecisionOnlyProvider,
  getTrackSelectionCap,
  getTaggingBatchSpec,
  selectTopTracksLocally,
  resolveProviderEndpoint,
  extractResultString,
  hasUnclosedThinkingBlock,
  stripThinkingBlocks,
  callHostLlm,
  getProviderApiKey,
  hasProviderApiKey,
  callDecisionModelSelection,
  callOpenRouterJevDecision,
  callLlmByProvider
};
