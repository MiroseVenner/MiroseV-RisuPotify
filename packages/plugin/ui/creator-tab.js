'use strict';

const {
  CATALOG_SCHEMA_ID,
  SAMPLE_CATALOG,
  sanitizeTrackId,
  normalizeCatalogTrack,
  parseCatalogMarkerBlocks,
  serializeCatalogBlock
} = require('../core/catalog-resolver.js');
const { LOREBOOK_META } = require('../meta.js');
const {
  extractSpotifyTrackUri,
  normalizeFirstMessages
} = require('../adapters/playback-interface.js');
const { callLlmByProvider, getProviderLabel } = require('../engine/llm-client.js');
const { runBatchAiTagging } = require('../engine/autodj-tagger.js');
const {
  extractBotProfileFromHost,
  buildCopyableRecommendationPrompt,
  generateOstRecommendations,
  matchRecommendationsWithSpotify
} = require('../engine/ost-recommender.js');
const {
  escapeHtml,
  copyTextReliable,
  openExternalWithFallback
} = require('./dom-helpers.js');

function spotifyUriToWebUrl(uri) {
  const m = String(uri || '').match(/spotify:track:([A-Za-z0-9]{10,40})/i);
  return m ? `https://open.spotify.com/track/${m[1]}` : 'https://open.spotify.com/';
}

function splitTags(csv) {
  return String(csv || '')
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * LEGACY-READ-ONLY (REMOVAL TARGET: 감정 이미지별 BGM 적용 직후 차기 버전에서 완전 삭제)
 * 이전 .json 백업 파일 텍스트 임시 로드 전용 파서
 */
function parseLegacyJsonImport(trimmed) {
  try {
    const parsed = JSON.parse(trimmed);
    const rawTracks = Array.isArray(parsed)
      ? parsed
      : parsed && Array.isArray(parsed.tracks)
        ? parsed.tracks
        : null;
    if (!rawTracks) return null;
    const tracks = rawTracks
      .map((t, idx) => normalizeCatalogTrack({ ...t, id: t && t.id ? t.id : `track_${idx + 1}` }, 1))
      .filter((t) => t && !t.disabled);
    return {
      schema: CATALOG_SCHEMA_ID,
      botTitle: typeof (parsed && parsed.botTitle) === 'string' ? parsed.botTitle.trim() : '',
      defaultPolicy:
        parsed && parsed.defaultPolicy && typeof parsed.defaultPolicy === 'object'
          ? {
              priorityMode: parsed.defaultPolicy.priorityMode || 'balanced',
              cooldownTurns: Number.isFinite(Number(parsed.defaultPolicy.cooldownTurns))
                ? Math.max(0, Math.min(5, Math.round(Number(parsed.defaultPolicy.cooldownTurns))))
                : 0
            }
          : { priorityMode: 'balanced', cooldownTurns: 0 },
      tracks
    };
  } catch (_err) {
    return null;
  }
}

/**
 * 간편 로어북 문법([리스포티파이|...]) 파싱 (구버전 JSON 블록·파일은 임시 로드 전용 폴백)
 */
function parseImportedCatalogText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: '불러올 로어북 간편 목록 텍스트를 붙여넣어 주세요.' };
  }
  const trimmed = rawText.trim();

  // 1) 간편 문법 헤더 블록([리스포티파이|...]) 우선 시도 (구버전 주석 블록 임시 로드 포함)
  const markerBlocks = parseCatalogMarkerBlocks(trimmed, { allowHeaderless: false });
  if (markerBlocks.length > 0) {
    const mergedTracks = [];
    for (const b of markerBlocks) mergedTracks.push(...b.tracks);
    return {
      ok: true,
      catalog: {
        schema: CATALOG_SCHEMA_ID,
        botTitle: markerBlocks[0].botTitle || '',
        defaultPolicy: markerBlocks[0].defaultPolicy || {
          priorityMode: 'balanced',
          cooldownTurns: 0
        },
        tracks: mergedTracks
      }
    };
  }

  // 2) 헤더 없는 간편 문법("- 곡명 | 링크") 시도
  const bareBlocks = parseCatalogMarkerBlocks(trimmed, { allowHeaderless: true });
  if (bareBlocks.length > 0) {
    const mergedTracks = [];
    for (const b of bareBlocks) mergedTracks.push(...b.tracks);
    return {
      ok: true,
      catalog: {
        schema: CATALOG_SCHEMA_ID,
        botTitle: bareBlocks[0].botTitle || '',
        defaultPolicy: bareBlocks[0].defaultPolicy || {
          priorityMode: 'balanced',
          cooldownTurns: 0
        },
        tracks: mergedTracks
      }
    };
  }

  // 3) LEGACY-READ-ONLY: 이전 JSON 파일 임시 로드 전용 (차기 버전 삭제 예정)
  const legacyCatalog = parseLegacyJsonImport(trimmed);
  if (legacyCatalog) {
    return { ok: true, catalog: legacyCatalog };
  }

  return {
    ok: false,
    error: '해석할 수 없는 목록 형식입니다. [리스포티파이|...] 간편 로어북 문법을 확인해 주세요.'
  };
}

/**
 * 실시간 RISUMUSIC-CATALOG-V1 유효성 및 중복 URI/ID 검사
 */
function validateCatalogDraft(draft) {
  const tracks = Array.isArray(draft && draft.tracks) ? draft.tracks : [];
  const errors = [];
  const warnings = [];
  const uriCounts = new Map();
  const idCounts = new Map();

  for (let i = 0; i < tracks.length; i += 1) {
    const t = tracks[i];
    if (!t || !t.uri || !extractSpotifyTrackUri(t.uri)) {
      errors.push(`${i + 1}번 곡: 유효한 Spotify 트랙 URI가 아닙니다.`);
    } else {
      uriCounts.set(t.uri, (uriCounts.get(t.uri) || 0) + 1);
    }
    const id = String((t && t.id) || '').trim();
    if (!id || !/^[a-z0-9_-]+$/.test(id)) {
      errors.push(`${i + 1}번 곡: ID("${id}")는 영문 소문자·숫자·_·-만 허용됩니다.`);
    } else {
      idCounts.set(id, (idCounts.get(id) || 0) + 1);
    }
    if ((!t.moods || t.moods.length === 0) && !t.note) {
      warnings.push(`${i + 1}번 곡(${t.title || id}): 분위기 태그나 설명이 비어 있습니다.`);
    }
  }

  const duplicateUris = [...uriCounts.entries()].filter(([, c]) => c > 1).map(([u]) => u);
  const duplicateIds = [...idCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
  if (duplicateUris.length) {
    warnings.push(`중복된 Spotify URI ${duplicateUris.length}건이 있습니다.`);
  }
  if (duplicateIds.length) {
    errors.push(`중복된 트랙 ID(${duplicateIds.join(', ')})가 있습니다.`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    duplicateUris,
    duplicateIds
  };
}

/**
 * AI 자동 태깅 초안 JSON 배열 내성 파서
 */
function parseAiTaggingResponse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = cleaned.indexOf('[');
  if (start === -1) return [];

  let depth = 0;
  let inStr = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return [];

  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(arr) ? arr.filter((item) => item && typeof item === 'object') : [];
  } catch (_err) {
    return [];
  }
}

/**
 * AI 제안 태그를 기존 트랙 목록에 안전하게 병합 (URI·provider·sources 절대 불변!)
 */
function mergeAiTagDrafts(tracks, suggestions) {
  const byId = new Map();
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (s && typeof s.id === 'string' && s.id.trim()) {
      byId.set(s.id.trim().toLowerCase(), s);
    }
  }
  let updatedCount = 0;
  const nextTracks = tracks.map((t) => {
    const match = byId.get(String(t.id || '').toLowerCase());
    if (!match) return t;
    updatedCount += 1;
    const moods = Array.isArray(match.moods)
      ? match.moods.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
      : t.moods;
    const characters = Array.isArray(match.characters)
      ? match.characters.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
      : t.characters;
    const note =
      typeof match.note === 'string' && match.note.trim() ? match.note.trim().slice(0, 140) : t.note;
    const priority =
      Number.isFinite(Number(match.priority)) && Number(match.priority) >= 1
        ? Math.min(3, Math.round(Number(match.priority)))
        : t.priority;

    return {
      ...t,
      characters,
      moods,
      note,
      priority
    };
  });
  return { tracks: nextTracks, updatedCount };
}

function summarizeCatalogQuotas(tracks) {
  const list = Array.isArray(tracks) ? tracks : [];
  const charCounts = new Map();
  const personaCounts = new Map();
  for (const tr of list) {
    if (!tr || typeof tr !== 'object') continue;
    if (Array.isArray(tr.characters)) {
      for (const rawC of tr.characters) {
        const c = String(rawC || '').trim();
        if (!c) continue;
        charCounts.set(c, (charCounts.get(c) || 0) + 1);
      }
    }
    if (Array.isArray(tr.personas)) {
      for (const rawP of tr.personas) {
        const p = String(rawP || '').trim();
        if (!p) continue;
        personaCounts.set(p, (personaCounts.get(p) || 0) + 1);
      }
    }
  }
  const overCharList = [];
  for (const [name, count] of charCounts.entries()) {
    if (count > 50) overCharList.push({ name, count });
  }
  const overPersonaList = [];
  for (const [name, count] of personaCounts.entries()) {
    if (count > 50) overPersonaList.push({ name, count });
  }
  return {
    total: list.length,
    distinctCharCount: charCounts.size,
    overCharList,
    overPersonaList,
    overJev250: list.length > 250
  };
}

async function generateAiTagsForTracks({
  hostAdapter,
  storage,
  tracks,
  botTitle = '',
  botContext = '',
  forceAll = false,
  onBatchMerged = null,
  onProgress = null,
  shouldAbort = null,
  diagnostics = null
}) {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    throw new Error('태깅할 곡이 목록에 없습니다. 먼저 플레이리스트나 곡을 추가해 주세요.');
  }

  let workingTracks = tracks.slice();
  let totalUpdated = 0;

  const runRes = await runBatchAiTagging({
    hostAdapter,
    storage,
    tracks: workingTracks,
    sourceName: botTitle || '(미지정)',
    botContext,
    includeCharacters: true,
    forceAll,
    delayMs: 400,
    onProgress,
    shouldAbort,
    diagnostics,
    onBatchTagged: async (batchTagged, meta) => {
      const merged = mergeAiTagDrafts(workingTracks, batchTagged);
      workingTracks = merged.tracks;
      totalUpdated += merged.updatedCount;
      if (typeof onBatchMerged === 'function') {
        await onBatchMerged(workingTracks, merged.updatedCount, meta);
      }
      return { savedCount: merged.updatedCount };
    }
  });

  if (totalUpdated === 0 && !runRes.aborted && runRes.totalTargets > 0) {
    throw new Error('AI 응답에서 유효한 태그 초안 JSON 배열을 찾지 못했습니다.');
  }
  if (diagnostics && (totalUpdated > 0 || runRes.aborted)) {
    diagnostics.record(runRes.aborted ? 'WARN' : 'INFO', {
      code: runRes.aborted ? 'CREATOR_AI_TAG_ABORTED' : 'CREATOR_AI_TAGGED',
      source: 'creator',
      message: runRes.aborted
        ? `${runRes.providerLabel} 제작자 자동 태깅 중단 (${totalUpdated}곡 반영 완료)`
        : `${runRes.providerLabel} 자동 태깅 초안 ${totalUpdated}곡 반영 완료 (${runRes.batchSize}곡/배치)`
    });
  }
  return {
    tracks: workingTracks,
    updatedCount: totalUpdated,
    aborted: runRes.aborted,
    batchSize: runRes.batchSize,
    providerLabel: runRes.providerLabel,
    remainingUntagged: runRes.remainingUntagged
  };
}

function triggerTextDownload(doc, filename, content) {
  try {
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return false;
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename;
    doc.body.appendChild(a);
    if (typeof a.click === 'function') a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch (_err) {}
    }, 1000);
    return true;
  } catch (_err) {
    return false;
  }
}

function createCreatorTab({
  hostAdapter,
  storage,
  spotifyConnect,
  catalogResolver,
  diagnostics = null,
  onCatalogApplied = null
}) {
  let draft = {
    schema: CATALOG_SCHEMA_ID,
    botTitle: '',
    defaultPolicy: { priorityMode: 'balanced', cooldownTurns: 0 },
    tracks: []
  };
  let initialized = false;
  let botContext = '';
  let playlistsCache = [];
  let modalView = ''; // '' | 'tracks' | 'recommend'
  let editingTrackIdx = -1;
  let modalSearchQuery = '';
  let compactVisibleLimit = 50;
  let modalPage = 1;
  const MODAL_PAGE_SIZE = 50;
  let aiTaggingRunning = false;
  let aiTagAbortRequested = false;
  let previewFallbackTrack = null;
  let botGreetings = [];
  let personaList = [];
  let activePersona = null;
  let selectedPersonaTarget = '';
  const recState = {
    botDescription: '',
    loreEntries: [],
    selectedLoreUids: new Set(),
    loreSearch: '',
    genres: '',
    referenceWorks: '',
    vocalPref: 'any', // 'any' | 'instrumental' | 'vocal'
    count: 6,
    items: [],
    searchQuery: '',
    searchResults: []
  };

  function ensureUniqueTrackId(baseId) {
    const used = new Set(draft.tracks.map((t) => t.id));
    let cand = sanitizeTrackId(baseId, `track_${draft.tracks.length + 1}`);
    let suffix = 2;
    while (used.has(cand)) {
      cand = `${sanitizeTrackId(baseId, 'track')}_${suffix}`;
      suffix += 1;
    }
    return cand;
  }

  async function syncFromCurrentBot({ overwrite = false } = {}) {
    if (initialized && !overwrite) return;
    if (catalogResolver) {
      const resolved = await catalogResolver.resolveCurrentCatalog({ includeAllPersonas: true });
      const sourceTracks = Array.isArray(resolved.allTracks) ? resolved.allTracks : resolved.tracks;
      if (resolved.activePersona) {
        activePersona = resolved.activePersona;
        if (!selectedPersonaTarget && activePersona.name) {
          selectedPersonaTarget = activePersona.name;
        }
      }
      draft = {
        schema: CATALOG_SCHEMA_ID,
        botTitle: resolved.botTitle || '',
        defaultPolicy: resolved.defaultPolicy || { priorityMode: 'balanced', cooldownTurns: 0 },
        tracks: sourceTracks.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist || '',
          provider: t.provider || 'spotify',
          uri: t.uri,
          sources: t.sources || { spotify: t.uri },
          characters: Array.isArray(t.characters) ? t.characters.slice() : [],
          personas: Array.isArray(t.personas) ? t.personas.slice() : [],
          firstMessages: normalizeFirstMessages(t.firstMessages),
          moods: Array.isArray(t.moods) ? t.moods.slice() : [],
          note: t.note || '',
          priority: t.priority || 1,
          repeat: typeof t.repeat === 'boolean' ? t.repeat : true
        }))
      };
    }
    if (hostAdapter) {
      try {
        const [profile, personas] = await Promise.all([
          !recState.botDescription || recState.loreEntries.length === 0 || botGreetings.length === 0 || overwrite
            ? extractBotProfileFromHost(hostAdapter)
            : Promise.resolve(null),
          typeof hostAdapter.listPersonas === 'function'
            ? hostAdapter.listPersonas().catch(() => [])
            : Promise.resolve([])
        ]);
        if (profile) {
          if (!recState.botDescription && profile.description) recState.botDescription = profile.description;
          if (!draft.botTitle && profile.botTitle) draft.botTitle = profile.botTitle;
          if (Array.isArray(profile.loreEntries) && profile.loreEntries.length > 0) {
            recState.loreEntries = profile.loreEntries;
          }
          if (Array.isArray(profile.greetings)) {
            botGreetings = profile.greetings;
          }
        }
        if (Array.isArray(personas) && personas.length > 0) {
          personaList = personas;
          if (!selectedPersonaTarget) {
            const sel = personas.find((p) => p.isSelected) || personas[0];
            if (sel && sel.name) selectedPersonaTarget = sel.name;
          }
        }
      } catch (_err) {
        // ignore
      }
    }
    initialized = true;
  }

  function renderHtml(catalogInfo) {
    const val = validateCatalogDraft(draft);
    const dupUriSet = new Set(val.duplicateUris);

    const statusBadgeClass = val.ok ? 'rm-status-pill connected' : 'rm-status-pill';
    const statusSummary = val.ok
      ? `● 목록 정상 · 총 ${draft.tracks.length}곡${val.warnings.length ? ` (권장 안내 ${val.warnings.length}건)` : ''}`
      : `○ 확인 필요 ${val.errors.length}건 · ${val.errors[0]}`;

    const playlistsHtml = playlistsCache.length
      ? `<div class="rm-device-list">${playlistsCache
          .map(
            (pl) =>
              `<button type="button" class="rm-btn full" data-rm-cr-import-pl="${escapeHtml(pl.id)}" data-rm-cr-import-name="${escapeHtml(pl.name)}">+ ${escapeHtml(pl.name)} (${pl.total}곡 가져오기)</button>`
          )
          .join('')}</div>`
      : '';

    const checkedRecCount = recState.items.filter((it) => it.checked && it.matched && it.candidates[it.selectedIndex]).length;
    const recItemsInnerHtml = recState.items
      .map((item, idx) => {
        const sug = item.suggestion;
        const cur = item.candidates[item.selectedIndex] || null;
        const tagsLine = [
          sug.characters && sug.characters.length ? `인물: ${sug.characters.join(', ')}` : '',
          sug.moods && sug.moods.length ? `분위기: ${sug.moods.join(', ')}` : '',
          `우선순위 ${sug.priority || 1}`
        ]
          .filter(Boolean)
          .join(' · ');
        return `
          <div class="rm-track-card ${cur ? '' : 'dup'}" data-rm-cr-rec-row="${idx}">
            <div class="rm-row-between">
              <strong>#${idx + 1} AI 추천: ${escapeHtml(sug.title)}${sug.artist ? ` — ${escapeHtml(sug.artist)}` : ''}</strong>
              <div class="rm-row">
                ${
                  cur
                    ? `<button type="button" class="rm-btn ${item.checked ? 'active' : 'ghost'}" data-rm-cr-rec-toggle="${idx}">${item.checked ? '✓ 추가 선택됨' : '○ 제외'}</button>`
                    : '<span class="rm-hint">미발견</span>'
                }
              </div>
            </div>
            <div class="rm-hint">${
              cur
                ? `Spotify 매칭 (${item.selectedIndex + 1}/${item.candidates.length}): <b>${escapeHtml(cur.title)}</b> — ${escapeHtml(cur.artist)}${cur.album ? ` (${escapeHtml(cur.album)})` : ''}`
                : `Spotify에서 정확히 일치하는 곡을 찾지 못했습니다.${item.statusNote ? ` (${escapeHtml(item.statusNote)})` : ''}`
            }</div>
            <div class="rm-hint">${escapeHtml(tagsLine)}${sug.note ? ` · ${escapeHtml(sug.note)}` : ''}</div>
            <div class="rm-row">
              ${cur ? `<button type="button" class="rm-btn ghost" data-rm-cr-rec-preview="${idx}">▶ 미리듣기</button>` : ''}
              ${
                item.candidates.length > 1
                  ? `<button type="button" class="rm-btn ghost" data-rm-cr-rec-cycle="${idx}">다른 후보 (${item.selectedIndex + 1}/${item.candidates.length})</button>`
                  : ''
              }
              <input class="rm-input" style="flex:1;min-width:140px;" type="text" data-rm-cr-rec-requery="${idx}" value="${escapeHtml(sug.searchQuery || `${sug.title} ${sug.artist}`.trim())}" placeholder="재검색 키워드">
              <button type="button" class="rm-btn" data-rm-cr-rec-retry="${idx}">재검색</button>
            </div>
          </div>`;
      })
      .join('');

    const recSummaryBtnHtml = recState.items.length
      ? `<div class="rm-row">
          <button type="button" class="rm-btn primary full" id="rm-cr-open-rec-modal">✨ AI 추천 매칭 결과 창 열기 (${recState.items.length}곡 · 선택 ${checkedRecCount}곡)</button>
        </div>`
      : '';

    const previewFallbackHtml = previewFallbackTrack
      ? `<div class="rm-notice-warn" id="rm-cr-preview-fallback">
          <div><b>모바일 미리듣기 안내:</b> 백그라운드의 Spotify 앱이 대기 상태여서 기기를 찾지 못했습니다. 아래 버튼으로 <b>${escapeHtml(previewFallbackTrack.title)}</b>을(를) Spotify 앱에서 바로 열어 재생해 보세요.</div>
          <div class="rm-row" style="margin-top:8px;">
            <button type="button" class="rm-btn primary" id="rm-cr-preview-open-app">Spotify 앱에서 바로 듣기 ↗</button>
            <button type="button" class="rm-btn ghost" id="rm-cr-preview-copy-url">트랙 주소 복사</button>
            <button type="button" class="rm-btn ghost" id="rm-cr-preview-dismiss">닫기</button>
          </div>
        </div>`
      : '';

    const spSearchHtml = recState.searchResults.length
      ? `<div class="rm-scroll-box" id="rm-cr-sp-search-results">${recState.searchResults
          .map(
            (tr, idx) => `
              <div class="rm-compact-row">
                <div class="rm-compact-meta">
                  <div class="rm-compact-title">${escapeHtml(tr.title)}</div>
                  <div class="rm-hint">${escapeHtml(tr.artist)}${tr.album ? ` · ${escapeHtml(tr.album)}` : ''}</div>
                </div>
                <div class="rm-row">
                  <button type="button" class="rm-btn ghost" data-rm-cr-sp-preview="${idx}">▶ 미리듣기</button>
                  <button type="button" class="rm-btn primary" data-rm-cr-sp-add="${idx}">+ 추가</button>
                </div>
              </div>`
          )
          .join('')}</div>`
      : '';

    const visibleCompactTracks = draft.tracks.slice(0, compactVisibleLimit);
    const compactMoreHtml =
      draft.tracks.length > compactVisibleLimit
        ? `<div class="rm-row" style="margin-top:8px;">
            <button type="button" class="rm-btn full" id="rm-cr-compact-more">+50곡 더 보기 (${visibleCompactTracks.length} / ${draft.tracks.length}곡 표시 중)</button>
          </div>`
        : '';
    const compactTracksHtml =
      draft.tracks.length === 0
        ? `<div class="rm-hint">아직 추가된 곡이 없습니다. 위에서 AI 추천·Spotify 검색·플레이리스트 가져오기 또는 곡 링크를 추가해 보세요.</div>`
        : `<div class="rm-scroll-box" id="rm-cr-compact-list">${visibleCompactTracks
            .map((tr, idx) => {
              const isDup = dupUriSet.has(tr.uri);
              const sub = [
                tr.artist || '',
                tr.firstMessages && tr.firstMessages.length ? `첫메시지:#${tr.firstMessages.join(',#')}` : '',
                tr.personas && tr.personas.length ? `페르소나:${tr.personas.join(',')}` : '',
                tr.characters && tr.characters.length ? `인물:${tr.characters.join(',')}` : '',
                tr.moods && tr.moods.length ? tr.moods.slice(0, 3).join(',') : ''
              ]
                .filter(Boolean)
                .join(' · ');
              return `
                <div class="rm-compact-row ${isDup ? 'dup' : ''}" data-rm-cr-idx="${idx}">
                  <div class="rm-compact-meta">
                    <div class="rm-compact-title">#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복)' : ''}</div>
                    <div class="rm-hint">${escapeHtml(sub || tr.id)}</div>
                  </div>
                  <div class="rm-row">
                    <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶</button>
                    <button type="button" class="rm-btn" data-rm-cr-edit-open="${idx}">편집</button>
                    <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
                  </div>
                </div>`;
            })
            .join('')}</div>${compactMoreHtml}`;

    const buildTrackDetailCard = (tr, idx) => {
      const isDup = dupUriSet.has(tr.uri);
      return `
        <div class="rm-track-card ${isDup ? 'dup' : ''}" data-rm-cr-idx="${idx}">
          <div class="rm-row-between">
            <strong>#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복 URI)' : ''}</strong>
            <div class="rm-row">
              <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶ 미리듣기</button>
              <button type="button" class="rm-btn ghost" data-rm-cr-up="${idx}">↑</button>
              <button type="button" class="rm-btn ghost" data-rm-cr-down="${idx}">↓</button>
              <button type="button" class="rm-btn ghost" data-rm-cr-edit-close="1">접기</button>
              <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
            </div>
          </div>
          <div class="rm-grid-2">
            <div class="rm-field">
              <label>트랙 ID (영문소문자·숫자·_)</label>
              <input class="rm-input" type="text" data-rm-cr-field="id" data-rm-cr-row="${idx}" value="${escapeHtml(tr.id)}">
            </div>
            <div class="rm-field">
              <label>곡 제목</label>
              <input class="rm-input" type="text" data-rm-cr-field="title" data-rm-cr-row="${idx}" value="${escapeHtml(tr.title)}">
            </div>
            <div class="rm-field">
              <label>아티스트</label>
              <input class="rm-input" type="text" data-rm-cr-field="artist" data-rm-cr-row="${idx}" value="${escapeHtml(tr.artist || '')}">
            </div>
            <div class="rm-field">
              <label>전용 등장인물 (쉼표 구분)</label>
              <input class="rm-input" type="text" data-rm-cr-field="characters" data-rm-cr-row="${idx}" value="${escapeHtml((tr.characters || []).join(', '))}" placeholder="예: 엘리나, 주인공">
            </div>
            <div class="rm-field">
              <label>분위기/장면 태그 (쉼표 구분)</label>
              <input class="rm-input" type="text" data-rm-cr-field="moods" data-rm-cr-row="${idx}" value="${escapeHtml((tr.moods || []).join(', '))}" placeholder="예: 긴장, 결투, 위기">
            </div>
            <div class="rm-field">
              <label>재생 타이밍 설명 (AI 선곡 핵심)</label>
              <input class="rm-input" type="text" data-rm-cr-field="note" data-rm-cr-row="${idx}" value="${escapeHtml(tr.note || '')}" placeholder="예: 무기를 들거나 전투가 시작될 때">
            </div>
            <div class="rm-field">
              <label>고정 첫 메시지 번호 (예: 1 또는 1, 2)</label>
              <input class="rm-input" type="text" data-rm-cr-field="firstMessages" data-rm-cr-row="${idx}" value="${escapeHtml((tr.firstMessages || []).join(', '))}" placeholder="비워두면 일반 곡 · 1=기본 첫 메시지">
            </div>
            <div class="rm-field">
              <label>전용 페르소나 (쉼표 구분 · 비우면 모든 페르소나 공용)</label>
              <div class="rm-row">
                <input class="rm-input" style="flex:1;min-width:120px;" type="text" data-rm-cr-field="personas" data-rm-cr-row="${idx}" value="${escapeHtml((tr.personas || []).join(', '))}" placeholder="예: 기사 레온">
                ${activePersona && activePersona.name ? `<button type="button" class="rm-btn ghost" data-rm-cr-fill-persona="${idx}">+ ${escapeHtml(activePersona.name)}</button>` : ''}
              </div>
            </div>
          </div>
          <div class="rm-row">
            <button type="button" class="rm-btn ${tr.priority === 1 ? 'active' : ''}" data-rm-cr-prio="1" data-rm-cr-row="${idx}">우선순위 1(일반)</button>
            <button type="button" class="rm-btn ${tr.priority === 2 ? 'active' : ''}" data-rm-cr-prio="2" data-rm-cr-row="${idx}">2(캐릭터/이벤트)</button>
            <button type="button" class="rm-btn ${tr.priority === 3 ? 'active' : ''}" data-rm-cr-prio="3" data-rm-cr-row="${idx}">3(클라이맥스)</button>
            <button type="button" class="rm-btn ${tr.repeat ? 'active' : ''}" data-rm-cr-repeat="${idx}">${tr.repeat ? '한 곡 반복: ON' : '한 곡 반복: OFF'}</button>
          </div>
        </div>`;
    };

    const filteredModalTracks = draft.tracks
      .map((tr, idx) => ({ tr, idx }))
      .filter(({ tr }) => {
        const q = modalSearchQuery.trim().toLowerCase();
        if (!q) return true;
        return [tr.id, tr.title, tr.artist, (tr.characters || []).join(' '), (tr.moods || []).join(' '), tr.note]
          .join(' ')
          .toLowerCase()
          .includes(q);
      });

    const totalModalPages = Math.max(1, Math.ceil(filteredModalTracks.length / MODAL_PAGE_SIZE));
    if (modalPage > totalModalPages) modalPage = totalModalPages;
    if (modalPage < 1) modalPage = 1;
    const modalPageStart = (modalPage - 1) * MODAL_PAGE_SIZE;
    const pagedModalTracks = filteredModalTracks.slice(modalPageStart, modalPageStart + MODAL_PAGE_SIZE);
    const modalPagerHtml =
      totalModalPages > 1
        ? `<div class="rm-row-between" style="margin:6px 0;">
            <button type="button" class="rm-btn ghost" data-rm-cr-modal-page="prev" ${modalPage <= 1 ? 'disabled' : ''}>◀ 이전 50곡</button>
            <span class="rm-hint">${modalPage} / ${totalModalPages} 페이지 (${modalPageStart + 1}~${Math.min(filteredModalTracks.length, modalPageStart + MODAL_PAGE_SIZE)} / 총 ${filteredModalTracks.length}곡)</span>
            <button type="button" class="rm-btn ghost" data-rm-cr-modal-page="next" ${modalPage >= totalModalPages ? 'disabled' : ''}>다음 50곡 ▶</button>
          </div>`
        : '';

    const tracksModalHtml =
      modalView === 'tracks'
        ? `<div class="rm-submodal-backdrop" id="rm-cr-tracks-modal">
            <div class="rm-submodal">
              <div class="rm-submodal-head">
                <h3>수록곡 전체 관리 · 편집 (${draft.tracks.length}곡)</h3>
                <div class="rm-row">
                  ${draft.tracks.length ? '<button type="button" class="rm-btn danger" id="rm-cr-clear-tracks">목록 비우기</button>' : ''}
                  <button type="button" class="rm-btn primary" id="rm-cr-close-modal">닫기 ✕</button>
                </div>
              </div>
              <div class="rm-submodal-body">
                ${previewFallbackHtml}
                <div class="rm-row">
                  <input id="rm-cr-modal-search" class="rm-input" style="flex:1;min-width:180px;" type="text" value="${escapeHtml(modalSearchQuery)}" placeholder="곡 제목 · 아티스트 · 태그 검색">
                  <button type="button" class="rm-btn" id="rm-cr-modal-search-btn">검색</button>
                </div>
                ${modalPagerHtml}
                ${
                  pagedModalTracks.length === 0
                    ? '<div class="rm-hint">표시할 곡이 없습니다.</div>'
                    : pagedModalTracks
                        .map(({ tr, idx }) => {
                          if (editingTrackIdx === idx) return buildTrackDetailCard(tr, idx);
                          const isDup = dupUriSet.has(tr.uri);
                          return `
                            <div class="rm-compact-row ${isDup ? 'dup' : ''}">
                              <div class="rm-compact-meta">
                                <div class="rm-compact-title">#${idx + 1} · ${escapeHtml(tr.title || tr.id)}${isDup ? ' (중복)' : ''}</div>
                                <div class="rm-hint">${escapeHtml([tr.artist, (tr.moods || []).join(', '), tr.note].filter(Boolean).join(' · ') || tr.id)}</div>
                              </div>
                              <div class="rm-row">
                                <button type="button" class="rm-btn ghost" data-rm-cr-play="${idx}">▶</button>
                                <button type="button" class="rm-btn" data-rm-cr-edit-open="${idx}">편집</button>
                                <button type="button" class="rm-btn danger" data-rm-cr-del="${idx}">삭제</button>
                              </div>
                            </div>`;
                        })
                        .join('')
                }
                ${modalPagerHtml}
              </div>
            </div>
          </div>`
        : '';

    const recModalHtml =
      modalView === 'recommend' && recState.items.length > 0
        ? `<div class="rm-submodal-backdrop" id="rm-cr-rec-modal">
            <div class="rm-submodal">
              <div class="rm-submodal-head">
                <h3>✨ AI 추천 · Spotify 매칭 결과 (${recState.items.length}곡)</h3>
                <button type="button" class="rm-btn ghost" id="rm-cr-close-modal">닫기 ✕</button>
              </div>
              <div class="rm-submodal-body" id="rm-cr-rec-results">
                ${previewFallbackHtml}
                ${recItemsInnerHtml}
                <div class="rm-row">
                  <button type="button" class="rm-btn primary full" id="rm-cr-rec-apply-selected" ${checkedRecCount === 0 ? 'disabled' : ''}>✓ 선택한 ${checkedRecCount}곡 카탈로그에 일괄 추가</button>
                </div>
              </div>
            </div>
          </div>`
        : '';

    const quotaSummary = summarizeCatalogQuotas(draft.tracks);
    const quotaNotes = [];
    if (quotaSummary.overJev250) {
      quotaNotes.push(`총 ${quotaSummary.total}곡 — 보조·외부 생성 모델은 최대 500곡 전수 선곡, Decision 모델(Gemini Decision 2 · Jev)은 250곡 초과 시 스마트 균형 로컬 필터로 250곡 압축 후 1회 판정`);
    }
    if (quotaSummary.distinctCharCount >= 2 && quotaSummary.overCharList.length > 0) {
      const charText = quotaSummary.overCharList.slice(0, 3).map((x) => `${x.name}(${x.count}곡)`).join(', ');
      quotaNotes.push(`다중 캐릭터 50곡 균형 안내: ${charText} — 런타임 필터 개입 시 캐릭터당 최대 50곡 균등 배분`);
    }
    if (quotaSummary.overPersonaList.length > 0) {
      const perText = quotaSummary.overPersonaList.slice(0, 3).map((x) => `${x.name}(${x.count}곡)`).join(', ');
      quotaNotes.push(`페르소나 50곡 균형 안내: ${perText} — 런타임 필터 개입 시 페르소나당 최대 50곡 균등 배분`);
    }
    const quotaHintHtml = quotaNotes.length
      ? `<div class="rm-notice-warn" id="rm-cr-quota-hint" style="margin:8px 0;">${quotaNotes.map((line) => `<div>• ${escapeHtml(line)}</div>`).join('')}</div>`
      : '';
    const untaggedDraftCount = draft.tracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0).length;

    const liveLorePreview = serializeCatalogBlock(draft);

    const loreFilterQuery = recState.loreSearch.trim().toLowerCase();
    const visibleLoreEntries = recState.loreEntries.filter((entry) => {
      if (!loreFilterQuery) return true;
      return `${entry.comment} ${entry.key} ${entry.preview}`.toLowerCase().includes(loreFilterQuery);
    });
    const selectedLoreCount = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid)).length;
    const lorePickerHtml =
      recState.loreEntries.length > 0
        ? `<details class="rm-details" open>
            <summary>로어북 항목 선택 반영 (${selectedLoreCount} / ${recState.loreEntries.length}개 선택됨)</summary>
            <div class="rm-details-body">
              <p class="rm-sub">봇 디스크립션 외에 곡 분위기에 반영할 로어북 항목을 선택하세요. 선택한 항목만 AI 추천에 함께 입력됩니다.</p>
              <div class="rm-row">
                <input id="rm-cr-lore-search" class="rm-input" style="flex:1;min-width:150px;" type="text" value="${escapeHtml(recState.loreSearch)}" placeholder="로어북 제목·키워드 검색">
                <button type="button" class="rm-btn ghost" id="rm-cr-lore-all">전체 선택</button>
                <button type="button" class="rm-btn ghost" id="rm-cr-lore-active">항상 활성만</button>
                <button type="button" class="rm-btn ghost" id="rm-cr-lore-none">선택 해제</button>
              </div>
              <div class="rm-scroll-box" id="rm-cr-lore-list">
                ${
                  visibleLoreEntries.length === 0
                    ? '<div class="rm-hint">검색 조건과 일치하는 로어북 항목이 없습니다.</div>'
                    : visibleLoreEntries
                        .map((entry) => {
                          const checked = recState.selectedLoreUids.has(entry.uid);
                          return `
                            <div class="rm-compact-row">
                              <div class="rm-compact-meta">
                                <div class="rm-compact-title">${escapeHtml(entry.comment)}${entry.alwaysActive ? ' · [항상 활성]' : ''} <span class="rm-hint">(${entry.charCount}자)</span></div>
                                <div class="rm-hint">${escapeHtml(entry.preview)}</div>
                              </div>
                              <div class="rm-row">
                                <button type="button" class="rm-btn ${checked ? 'active' : ''}" data-rm-cr-lore-toggle="${escapeHtml(entry.uid)}">${checked ? '✓ 반영' : '선택'}</button>
                              </div>
                            </div>`;
                        })
                        .join('')
                }
              </div>
            </div>
          </details>`
        : '';

    const greetingAssignHtml =
      botGreetings.length > 0
        ? `<details class="rm-details" open>
            <summary>첫 메시지별 고정 BGM 지정 (${botGreetings.length}개 첫 메시지 · 첫 채팅 전송 시 즉시 재생)</summary>
            <div class="rm-details-body">
              <p class="rm-sub">각 첫 메시지마다 고정 BGM을 지정해 두면, 사용자가 첫 채팅을 보내자마자 AI 추론 대기 없이 지정된 곡이 즉시 재생됩니다.</p>
              <div class="rm-scroll-box">
                ${botGreetings
                  .map((g) => {
                    const assigned = draft.tracks.find(
                      (t) => Array.isArray(t.firstMessages) && t.firstMessages.includes(g.number)
                    );
                    const assignedId = assigned ? assigned.id : '';
                    const opts = [
                      `<option value="">(지정 안 함 — AI 자동 선곡)</option>`,
                      ...draft.tracks.map(
                        (t) =>
                          `<option value="${escapeHtml(t.id)}" ${t.id === assignedId ? 'selected' : ''}>${escapeHtml(
                            t.artist ? `${t.title} - ${t.artist}` : t.title
                          )}</option>`
                      )
                    ].join('');
                    return `
                      <div class="rm-compact-row">
                        <div class="rm-compact-meta">
                          <div class="rm-compact-title">${escapeHtml(g.label)}</div>
                          <div class="rm-hint">${escapeHtml(g.preview)}</div>
                        </div>
                        <div class="rm-row">
                          <select class="rm-select" style="min-width:170px;max-width:240px;" data-rm-cr-greeting-assign="${g.number}">${opts}</select>
                        </div>
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>
          </details>`
        : '';

    const personaQuickBtnsHtml = personaList.length
      ? `<div class="rm-row" style="margin-top:6px;">${personaList
          .slice(0, 8)
          .map(
            (p) =>
              `<button type="button" class="rm-btn ghost ${selectedPersonaTarget === p.name ? 'active' : ''}" data-rm-cr-pick-persona="${escapeHtml(p.name)}">${escapeHtml(p.name)}${p.isSelected ? ' (현재)' : ''}</button>`
          )
          .join('')}</div>`
      : '';

    return `
      <section class="rm-card" id="rm-creator-root" data-rm-creator-tracks="${draft.tracks.length}">
        <h2>제작자 스튜디오 — 봇 배경음악 목록 만들기</h2>
        <p class="rm-sub">아래에서 곡을 추가하고 <b>[봇 로어북에 바로 저장]</b>을 누르면 현재 봇의 로어북에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목으로 직접 저장됩니다. (항상 활성화 OFF 상태이므로 메인 채팅 토큰을 쓰지 않습니다)</p>
        <div class="${statusBadgeClass}" id="rm-cr-validation-badge">${escapeHtml(statusSummary)}</div>

        <div class="rm-grid-2">
          <div class="rm-field">
            <label for="rm-cr-bot-title">봇 / 작품 제목</label>
            <input id="rm-cr-bot-title" class="rm-input" type="text" value="${escapeHtml(draft.botTitle || (catalogInfo && catalogInfo.botTitle) || '')}" placeholder="예: 샘플 시나리오 봇">
          </div>
          <div class="rm-field">
            <label>봇 권장 선곡 기준</label>
            <div class="rm-row">
              <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'balanced' ? 'active' : ''}" data-rm-cr-policy="balanced">균형</button>
              <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'character-first' ? 'active' : ''}" data-rm-cr-policy="character-first">등장인물</button>
              <button type="button" class="rm-btn ${draft.defaultPolicy.priorityMode === 'mood-first' ? 'active' : ''}" data-rm-cr-policy="mood-first">분위기</button>
            </div>
          </div>
        </div>

        <div class="rm-row">
          <button type="button" class="rm-btn primary" id="rm-cr-load-playlists">내 Spotify 플레이리스트에서 가져오기</button>
          <button type="button" class="rm-btn" id="rm-cr-load-current">현재 봇 목록 다시 불러오기</button>
          <button type="button" class="rm-btn ghost" id="rm-cr-load-sample">샘플 불러오기</button>
          ${val.duplicateUris.length ? '<button type="button" class="rm-btn danger" id="rm-cr-dedup-uri">중복 곡 정리</button>' : ''}
        </div>
        ${playlistsHtml}
      </section>

      <section class="rm-card" id="rm-cr-recommend-card">
        <h2>✨ AI OST 추천 &amp; Spotify 실시간 매칭</h2>
        <p class="rm-sub">현재 봇의 디스크립션과 원하는 장르를 바탕으로 AI가 어울리는 곡을 추천하고, <b>Spotify 검색 API</b>로 실제 트랙을 찾아 바로 미리듣기·추가할 수 있습니다.</p>
        <div class="rm-row">
          <button type="button" class="rm-btn" id="rm-cr-rec-load-bot">현재 봇 디스크립션 · 로어북 · 첫 메시지 불러오기</button>
          <button type="button" class="rm-btn ghost" id="rm-cr-rec-copy-prompt">추천 프롬프트 복사</button>
        </div>
        <div class="rm-field">
          <label for="rm-cr-rec-desc">봇 디스크립션 · 세계관 · 등장인물</label>
          <textarea id="rm-cr-rec-desc" class="rm-textarea" placeholder="현재 봇 설명을 자동으로 불러오거나 원하는 세계관·등장인물을 직접 적어 주세요.">${escapeHtml(recState.botDescription)}</textarea>
        </div>
        ${lorePickerHtml}
        <div class="rm-grid-2">
          <div class="rm-field">
            <label for="rm-cr-rec-genres">선호 장르 · 분위기</label>
            <input id="rm-cr-rec-genres" class="rm-input" type="text" value="${escapeHtml(recState.genres)}" placeholder="예: 다크 판타지, 오케스트라, 잔잔한 피아노, 재즈">
          </div>
          <div class="rm-field">
            <label for="rm-cr-rec-ref">참고 작품 · 아티스트 (선택)</label>
            <input id="rm-cr-rec-ref" class="rm-input" type="text" value="${escapeHtml(recState.referenceWorks)}" placeholder="예: 니어 오토마타, 지브리, 사와노 히로유키">
          </div>
        </div>
        <div class="rm-grid-2">
          <div class="rm-field">
            <label>보컬 스타일</label>
            <div class="rm-row">
              <button type="button" class="rm-btn ${recState.vocalPref === 'any' ? 'active' : ''}" data-rm-cr-rec-vocal="any">상관없음</button>
              <button type="button" class="rm-btn ${recState.vocalPref === 'instrumental' ? 'active' : ''}" data-rm-cr-rec-vocal="instrumental">연주곡 위주</button>
              <button type="button" class="rm-btn ${recState.vocalPref === 'vocal' ? 'active' : ''}" data-rm-cr-rec-vocal="vocal">보컬 포함</button>
            </div>
          </div>
          <div class="rm-field">
            <label>추천 곡 수</label>
            <div class="rm-row">
              <button type="button" class="rm-btn ${recState.count === 4 ? 'active' : ''}" data-rm-cr-rec-count="4">4곡</button>
              <button type="button" class="rm-btn ${recState.count === 6 ? 'active' : ''}" data-rm-cr-rec-count="6">6곡</button>
              <button type="button" class="rm-btn ${recState.count === 8 ? 'active' : ''}" data-rm-cr-rec-count="8">8곡</button>
              <button type="button" class="rm-btn ${recState.count === 10 ? 'active' : ''}" data-rm-cr-rec-count="10">10곡</button>
            </div>
          </div>
        </div>
        <div class="rm-row">
          <button type="button" class="rm-btn primary full" id="rm-cr-rec-run">✨ AI 추천 생성 + Spotify 자동 매칭</button>
        </div>
        ${recSummaryBtnHtml}
        ${modalView === '' ? previewFallbackHtml : ''}

        <details class="rm-details" ${recState.searchResults.length ? 'open' : ''}>
          <summary>Spotify 곡 직접 검색해 추가하기 (최대 10곡)</summary>
          <div class="rm-details-body">
            <div class="rm-row">
              <input id="rm-cr-sp-search-q" class="rm-input" style="flex:1;min-width:170px;" type="text" value="${escapeHtml(recState.searchQuery)}" placeholder="곡 제목, 아티스트, 또는 장르 키워드 (예: Joe Hisaishi piano)">
              <button type="button" class="rm-btn primary" id="rm-cr-sp-search-btn">Spotify 검색</button>
            </div>
            ${spSearchHtml}
          </div>
        </details>
      </section>

      <section class="rm-card">
        <div class="rm-row-between">
          <h2>수록곡 목록 &amp; 편집 (${draft.tracks.length}곡)</h2>
          <div class="rm-row">
            <button type="button" class="rm-btn primary" id="rm-cr-open-tracks-modal">전체 수록곡 창에서 보기·편집 (${draft.tracks.length}곡)</button>
            ${draft.tracks.length ? '<button type="button" class="rm-btn danger" id="rm-cr-clear-tracks-main">전체 삭제</button>' : ''}
          </div>
        </div>
        <p class="rm-sub">곡을 추가·수정한 뒤 아래 <b>[봇 로어북에 바로 저장]</b>을 누르면 봇의 로어북 탭에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목으로 즉시 생성·갱신됩니다.</p>
        ${quotaHintHtml}
        ${compactTracksHtml}
        ${greetingAssignHtml}
      </section>

      <section class="rm-card">
        <h2>곡 직접 추가 &amp; AI 자동 태그 채우기</h2>
        <div class="rm-grid-2">
          <div class="rm-field">
            <label for="rm-cr-add-uri">Spotify 곡 공유 링크</label>
            <input id="rm-cr-add-uri" class="rm-input" type="text" placeholder="https://open.spotify.com/track/...">
          </div>
          <div class="rm-field">
            <label for="rm-cr-add-title">곡 제목</label>
            <input id="rm-cr-add-title" class="rm-input" type="text" placeholder="예: Crimson Waltz">
          </div>
        </div>
        <div class="rm-row">
          <input id="rm-cr-add-artist" class="rm-input" style="flex:1;min-width:160px;" type="text" placeholder="아티스트명 (선택)">
          <button type="button" class="rm-btn primary" id="rm-cr-add-btn">+ 곡 추가</button>
        </div>

        <div class="rm-field">
          <label for="rm-cr-bot-context">AI 태그 생성 참고 메모 (선택)</label>
          <textarea id="rm-cr-bot-context" class="rm-textarea" placeholder="예: 엘리나는 냉철한 여기사, 카이토는 유쾌한 길드 동료. 중세 판타지 분위기.">${escapeHtml(botContext)}</textarea>
        </div>
        <div class="rm-row">
          ${
            aiTaggingRunning
              ? '<button type="button" class="rm-btn danger" id="rm-cr-ai-tag-stop">⏹ 태깅 중단</button>'
              : `<button type="button" class="rm-btn primary" id="rm-cr-ai-tag">AI 자동 태그 초안 채우기 (${untaggedDraftCount > 0 ? `미분류 ${untaggedDraftCount}곡` : `전체 ${draft.tracks.length}곡 재태깅`})</button>`
          }
        </div>
        <div class="rm-hint" style="margin-top:6px;">외부 AI는 100곡 단위(maxTokens 16384), RisuAI 호스트 내장 모델은 50곡 단위로 자동 분할해 전체 연속 태깅합니다. (배치마다 즉시 반영 · 중단 가능)</div>
      </section>

      <section class="rm-card">
        <h2>봇 로어북 저장 &amp; 내보내기</h2>
        <p class="rm-sub"><b>[봇 로어북에 바로 저장]</b>은 현재 봇의 로어북에 <code>${escapeHtml(LOREBOOK_META.ENTRY_NAME)}</code> 항목을 직접 만들고 저장합니다. 로어북을 건드리지 않고 내 기기에서만 시험하려면 <b>[이 기기에만 임시 적용]</b>을 사용하세요.</p>
        <div class="rm-row">
          <button type="button" class="rm-btn primary" id="rm-cr-save-lorebook">봇 로어북(${escapeHtml(LOREBOOK_META.ENTRY_NAME)})에 바로 저장</button>
          <button type="button" class="rm-btn" id="rm-cr-apply-bot">이 기기에만 임시 적용</button>
          <button type="button" class="rm-btn" id="rm-cr-copy-lore">로어북 내용 복사</button>
          <button type="button" class="rm-btn ghost" id="rm-cr-download-txt">파일로 저장 (.txt)</button>
        </div>
        <details class="rm-details">
          <summary>페르소나 전용 BGM 따로 저장 (별도 로어북 · 모든 봇 공용 페르소나 저장)</summary>
          <div class="rm-details-body">
            <p class="rm-sub">특정 페르소나에 맞는 BGM을 <b>별도 로어북(<code>${escapeHtml(LOREBOOK_META.PERSONA_ENTRY_NAME)}</code>)</b>으로 분리 저장하거나, <b>내 페르소나 전용 목록(모든 봇 공용)</b>으로 저장할 수 있습니다. 개별 곡 편집에서 <code>전용 페르소나</code>를 지정하면 기본 로어북 안에서도 자동 분기됩니다.</p>
            <div class="rm-field">
              <label for="rm-cr-persona-target">대상 페르소나 이름</label>
              <input id="rm-cr-persona-target" class="rm-input" type="text" value="${escapeHtml(selectedPersonaTarget)}" placeholder="예: 기사 레온">
              ${personaQuickBtnsHtml}
            </div>
            <div class="rm-row">
              <button type="button" class="rm-btn primary" id="rm-cr-save-persona-lorebook">별도 로어북(${escapeHtml(LOREBOOK_META.PERSONA_ENTRY_NAME)})에 저장</button>
              <button type="button" class="rm-btn" id="rm-cr-save-persona-override">내 페르소나에 저장 (모든 봇 공용)</button>
              <button type="button" class="rm-btn ghost" id="rm-cr-load-persona-override">페르소나 저장 목록 불러오기</button>
            </div>
          </div>
        </details>
        <details class="rm-details">
          <summary>생성된 로어북 내용 미리보기 — ${escapeHtml(LOREBOOK_META.ENTRY_NAME)} (${draft.tracks.length}곡)</summary>
          <div class="rm-details-body">
            <textarea id="rm-cr-lore-preview" class="rm-textarea" readonly>${escapeHtml(liveLorePreview)}</textarea>
          </div>
        </details>
        <details class="rm-details">
          <summary>로어북 목록 텍스트 붙여넣어 불러오기</summary>
          <div class="rm-details-body">
            <textarea id="rm-cr-import-text" class="rm-textarea" placeholder="[리스포티파이|...] 간편 로어북 목록을 붙여넣으세요"></textarea>
            <div class="rm-row">
              <button type="button" class="rm-btn primary" id="rm-cr-import-apply">붙여넣은 목록 불러오기</button>
            </div>
          </div>
        </details>
      </section>
      ${tracksModalHtml}
      ${recModalHtml}
    `;
  }

  function flushInputsFromDom(doc) {
    const titleEl = doc.getElementById('rm-cr-bot-title');
    if (titleEl) draft.botTitle = String(titleEl.value || '').trim();
    const ctxEl = doc.getElementById('rm-cr-bot-context');
    if (ctxEl) botContext = String(ctxEl.value || '');
    const recDescEl = doc.getElementById('rm-cr-rec-desc');
    if (recDescEl) recState.botDescription = String(recDescEl.value || '');
    const loreSearchEl = doc.getElementById('rm-cr-lore-search');
    if (loreSearchEl) recState.loreSearch = String(loreSearchEl.value || '');
    const personaTargetEl = doc.getElementById('rm-cr-persona-target');
    if (personaTargetEl) selectedPersonaTarget = String(personaTargetEl.value || '').trim();
    const recGenresEl = doc.getElementById('rm-cr-rec-genres');
    if (recGenresEl) recState.genres = String(recGenresEl.value || '').trim();
    const recRefEl = doc.getElementById('rm-cr-rec-ref');
    if (recRefEl) recState.referenceWorks = String(recRefEl.value || '').trim();
    const spSearchEl = doc.getElementById('rm-cr-sp-search-q');
    if (spSearchEl) recState.searchQuery = String(spSearchEl.value || '').trim();
    const modalSearchEl = doc.getElementById('rm-cr-modal-search');
    if (modalSearchEl) modalSearchQuery = String(modalSearchEl.value || '');

    for (const el of doc.querySelectorAll('[data-rm-cr-field]')) {
      const idx = Number(el.getAttribute('data-rm-cr-row'));
      const field = el.getAttribute('data-rm-cr-field');
      if (!Number.isInteger(idx) || !draft.tracks[idx]) continue;
      const val = String(el.value || '');
      if (field === 'id') draft.tracks[idx].id = sanitizeTrackId(val, `track_${idx + 1}`);
      else if (field === 'title') draft.tracks[idx].title = val.trim() || draft.tracks[idx].title;
      else if (field === 'artist') draft.tracks[idx].artist = val.trim();
      else if (field === 'characters') draft.tracks[idx].characters = splitTags(val);
      else if (field === 'personas') draft.tracks[idx].personas = splitTags(val);
      else if (field === 'firstMessages') draft.tracks[idx].firstMessages = normalizeFirstMessages(val);
      else if (field === 'moods') draft.tracks[idx].moods = splitTags(val);
      else if (field === 'note') draft.tracks[idx].note = val.trim();
    }
  }

  function bindEvents(doc, { catalogInfo, setBanner, rerender, formatErr }) {
    const byId = (id) => doc.getElementById(id);

    async function handlePreviewTrack(tr) {
      if (!tr || !tr.uri) return;
      setBanner(doc, 'ok', `▶ 미리듣기 요청 중: ${tr.title || tr.uri}...`);
      try {
        await spotifyConnect.play(
          { uri: tr.uri, title: tr.title, artist: tr.artist },
          { repeat: true, autoRecoverDevice: true }
        );
        previewFallbackTrack = null;
        setBanner(doc, 'ok', `▶ 미리듣기 재생 중: ${tr.title}${tr.artist ? ` — ${tr.artist}` : ''}`);
      } catch (err) {
        if (err && err.code === 'NO_ACTIVE_DEVICE') {
          previewFallbackTrack = tr;
          await rerender({
            type: 'warn',
            message: `활성 Spotify 기기를 찾지 못했습니다. 모바일에서는 아래 [Spotify 앱에서 바로 듣기 ↗]를 눌러 주세요.`
          });
        } else {
          setBanner(doc, 'error', formatErr(err, '미리듣기 재생 실패'));
        }
      }
    }

    const openTracksModalBtn = byId('rm-cr-open-tracks-modal');
    if (openTracksModalBtn) {
      openTracksModalBtn.onclick = async () => {
        flushInputsFromDom(doc);
        modalView = 'tracks';
        editingTrackIdx = -1;
        await rerender();
      };
    }

    const openRecModalBtn = byId('rm-cr-open-rec-modal');
    if (openRecModalBtn) {
      openRecModalBtn.onclick = async () => {
        flushInputsFromDom(doc);
        modalView = 'recommend';
        await rerender();
      };
    }

    const closeModalBtn = byId('rm-cr-close-modal');
    if (closeModalBtn) {
      closeModalBtn.onclick = async () => {
        flushInputsFromDom(doc);
        modalView = '';
        editingTrackIdx = -1;
        await rerender();
      };
    }

    const modalSearchBtn = byId('rm-cr-modal-search-btn');
    if (modalSearchBtn) {
      modalSearchBtn.onclick = async () => {
        flushInputsFromDom(doc);
        modalPage = 1;
        await rerender();
      };
    }

    const compactMoreBtn = byId('rm-cr-compact-more');
    if (compactMoreBtn) {
      compactMoreBtn.onclick = async () => {
        flushInputsFromDom(doc);
        compactVisibleLimit += 50;
        await rerender();
      };
    }

    for (const prevBtn of doc.querySelectorAll('[data-rm-cr-modal-page="prev"]')) {
      prevBtn.onclick = async () => {
        flushInputsFromDom(doc);
        if (modalPage > 1) {
          modalPage -= 1;
          await rerender();
        }
      };
    }
    for (const nextBtn of doc.querySelectorAll('[data-rm-cr-modal-page="next"]')) {
      nextBtn.onclick = async () => {
        flushInputsFromDom(doc);
        modalPage += 1;
        await rerender();
      };
    }

    const clearTracksHandler = async () => {
      flushInputsFromDom(doc);
      draft.tracks = [];
      editingTrackIdx = -1;
      await rerender({
        type: 'warn',
        message: '편집 목록을 모두 비웠습니다. 현재 봇에도 삭제를 반영하려면 [현재 봇(Tier 3)에 바로 적용]을 눌러 주세요.'
      });
    };
    const clearTracksBtn = byId('rm-cr-clear-tracks');
    if (clearTracksBtn) clearTracksBtn.onclick = clearTracksHandler;
    const clearTracksMainBtn = byId('rm-cr-clear-tracks-main');
    if (clearTracksMainBtn) clearTracksMainBtn.onclick = clearTracksHandler;

    const previewOpenAppBtn = byId('rm-cr-preview-open-app');
    if (previewOpenAppBtn && previewFallbackTrack) {
      previewOpenAppBtn.onclick = async () => {
        const url = spotifyUriToWebUrl(previewFallbackTrack.uri);
        const res = await openExternalWithFallback(hostAdapter.getApi(), url, {
          docRef: doc,
          label: previewFallbackTrack.title || 'Spotify 트랙'
        });
        setBanner(doc, res.type, res.message);
      };
    }

    const previewCopyUrlBtn = byId('rm-cr-preview-copy-url');
    if (previewCopyUrlBtn && previewFallbackTrack) {
      previewCopyUrlBtn.onclick = async () => {
        const url = spotifyUriToWebUrl(previewFallbackTrack.uri);
        const ok = await copyTextReliable(url, null, doc);
        setBanner(doc, ok ? 'ok' : 'warn', ok ? `트랙 주소를 복사했습니다: ${url}` : '클립보드 복사 실패');
      };
    }

    const previewDismissBtn = byId('rm-cr-preview-dismiss');
    if (previewDismissBtn) {
      previewDismissBtn.onclick = async () => {
        previewFallbackTrack = null;
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-edit-open]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        editingTrackIdx = Number(btn.getAttribute('data-rm-cr-edit-open'));
        modalView = 'tracks';
        const q = modalSearchQuery.trim().toLowerCase();
        const filteredIds = draft.tracks
          .map((tr, i) => ({ tr, i }))
          .filter(({ tr }) => {
            if (!q) return true;
            return [tr.id, tr.title, tr.artist, (tr.characters || []).join(' '), (tr.moods || []).join(' '), tr.note]
              .join(' ')
              .toLowerCase()
              .includes(q);
          });
        const pos = filteredIds.findIndex((item) => item.i === editingTrackIdx);
        if (pos >= 0) {
          modalPage = Math.floor(pos / MODAL_PAGE_SIZE) + 1;
        }
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-edit-close]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        editingTrackIdx = -1;
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-play]')) {
      btn.onclick = async () => {
        const idx = Number(btn.getAttribute('data-rm-cr-play'));
        if (draft.tracks[idx]) await handlePreviewTrack(draft.tracks[idx]);
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-policy]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        draft.defaultPolicy.priorityMode = btn.getAttribute('data-rm-cr-policy') || 'balanced';
        await rerender();
      };
    }

    const loadCurBtn = byId('rm-cr-load-current');
    if (loadCurBtn) {
      loadCurBtn.onclick = async () => {
        await syncFromCurrentBot({ overwrite: true });
        await rerender({ type: 'ok', message: `현재 봇 카탈로그(${draft.tracks.length}곡)를 불러왔습니다.` });
      };
    }

    const loadSampleBtn = byId('rm-cr-load-sample');
    if (loadSampleBtn) {
      loadSampleBtn.onclick = async () => {
        draft = JSON.parse(JSON.stringify(SAMPLE_CATALOG));
        await rerender({ type: 'ok', message: '샘플 카탈로그(2곡)를 불러왔습니다.' });
      };
    }

    const dedupBtn = byId('rm-cr-dedup-uri');
    if (dedupBtn) {
      dedupBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const seen = new Set();
        const before = draft.tracks.length;
        draft.tracks = draft.tracks.filter((t) => {
          if (seen.has(t.uri)) return false;
          seen.add(t.uri);
          return true;
        });
        await rerender({ type: 'ok', message: `중복 URI ${before - draft.tracks.length}건을 정리했습니다.` });
      };
    }

    const loadPlBtn = byId('rm-cr-load-playlists');
    if (loadPlBtn) {
      loadPlBtn.onclick = async () => {
        flushInputsFromDom(doc);
        try {
          playlistsCache = await spotifyConnect.getMyPlaylists(50);
          await rerender({
            type: playlistsCache.length ? 'ok' : 'warn',
            message: playlistsCache.length
              ? `내 플레이리스트 ${playlistsCache.length}개를 불러왔습니다. 가져올 목록을 눌러 주세요.`
              : '가져올 본인 소유/협업 플레이리스트가 없습니다.'
          });
        } catch (err) {
          setBanner(doc, 'error', formatErr(err, '플레이리스트 조회 실패'));
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-import-pl]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        try {
          const plId = btn.getAttribute('data-rm-cr-import-pl') || '';
          const plName = btn.getAttribute('data-rm-cr-import-name') || plId;
          setBanner(doc, 'ok', `"${plName}" 곡 목록을 50곡씩 불러오는 중...`);
          const items =
            typeof spotifyConnect.getPlaylistItemsAll === 'function'
              ? await spotifyConnect.getPlaylistItemsAll(plId, 500, {
                  delayMs: 200,
                  onProgress: (p) => {
                    setBanner(doc, 'ok', `"${plName}" 불러오는 중... (${p.loaded}곡 / 최대 ${p.maxItems}곡)`);
                  }
                })
              : await spotifyConnect.getPlaylistItems(plId, 50);
          const existingUris = new Set(draft.tracks.map((t) => t.uri));
          let added = 0;
          for (let i = 0; i < items.length; i += 1) {
            const it = items[i];
            if (existingUris.has(it.uri)) continue;
            existingUris.add(it.uri);
            draft.tracks.push({
              id: sanitizeTrackId(it.title || `pl_${draft.tracks.length + 1}`, `pl_${draft.tracks.length + 1}`),
              title: it.title || it.uri,
              artist: it.artist || '',
              provider: 'spotify',
              uri: it.uri,
              sources: { spotify: it.uri },
              characters: [],
              moods: [],
              note: '',
              priority: 1,
              repeat: true
            });
            added += 1;
          }
          await rerender({ type: 'ok', message: `"${plName}"에서 새 곡 ${added}곡을 추가했습니다.` });
        } catch (err) {
          setBanner(doc, 'error', formatErr(err, '플레이리스트 곡 가져오기 실패'));
        }
      };
    }

    // --- AI OST 추천 & Spotify 실시간 매칭 이벤트 ---
    const loadBotBtn = byId('rm-cr-rec-load-bot');
    if (loadBotBtn) {
      loadBotBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const profile = await extractBotProfileFromHost(hostAdapter);
        if (profile.botTitle && !draft.botTitle) draft.botTitle = profile.botTitle;
        recState.botDescription = profile.description || '';
        recState.loreEntries = Array.isArray(profile.loreEntries) ? profile.loreEntries : [];
        recState.selectedLoreUids = new Set();
        botGreetings = Array.isArray(profile.greetings) ? profile.greetings : [];
        await rerender({
          type: recState.botDescription || recState.loreEntries.length ? 'ok' : 'warn',
          message:
            recState.botDescription || recState.loreEntries.length
              ? `현재 봇("${profile.botTitle || draft.botTitle || '이름 없음'}")의 디스크립션 · 로어북 ${recState.loreEntries.length}개 · 첫 메시지 ${botGreetings.length}개를 불러왔습니다.`
              : '현재 봇에서 읽어올 디스크립션이나 로어북이 비어 있습니다. 아래 칸에 직접 입력해 주세요.'
        });
      };
    }

    const loreSearchInput = byId('rm-cr-lore-search');
    if (loreSearchInput) {
      loreSearchInput.oninput = async () => {
        recState.loreSearch = String(loreSearchInput.value || '');
        await rerender();
        const nextInp = doc.getElementById('rm-cr-lore-search');
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
        }
      };
    }

    const loreAllBtn = byId('rm-cr-lore-all');
    if (loreAllBtn) {
      loreAllBtn.onclick = async () => {
        flushInputsFromDom(doc);
        recState.selectedLoreUids = new Set(recState.loreEntries.map((e) => e.uid));
        await rerender();
      };
    }

    const loreActiveBtn = byId('rm-cr-lore-active');
    if (loreActiveBtn) {
      loreActiveBtn.onclick = async () => {
        flushInputsFromDom(doc);
        recState.selectedLoreUids = new Set(
          recState.loreEntries.filter((e) => e.alwaysActive).map((e) => e.uid)
        );
        await rerender();
      };
    }

    const loreNoneBtn = byId('rm-cr-lore-none');
    if (loreNoneBtn) {
      loreNoneBtn.onclick = async () => {
        flushInputsFromDom(doc);
        recState.selectedLoreUids = new Set();
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-lore-toggle]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const uid = btn.getAttribute('data-rm-cr-lore-toggle') || '';
        if (!uid) return;
        if (recState.selectedLoreUids.has(uid)) {
          recState.selectedLoreUids.delete(uid);
        } else {
          recState.selectedLoreUids.add(uid);
        }
        await rerender();
      };
    }

    for (const sel of doc.querySelectorAll('[data-rm-cr-greeting-assign]')) {
      sel.onchange = async () => {
        flushInputsFromDom(doc);
        const gNum = Number(sel.getAttribute('data-rm-cr-greeting-assign'));
        const targetTrackId = String(sel.value || '').trim();
        if (!Number.isInteger(gNum) || gNum < 1) return;
        for (const tr of draft.tracks) {
          const prev = normalizeFirstMessages(tr.firstMessages);
          const filtered = prev.filter((n) => n !== gNum);
          if (targetTrackId && tr.id === targetTrackId) {
            filtered.push(gNum);
          }
          tr.firstMessages = normalizeFirstMessages(filtered);
        }
        await rerender({
          type: 'ok',
          message: targetTrackId
            ? `첫 메시지 #${gNum}의 고정 BGM을 지정했습니다. 로어북에 저장하면 첫 채팅 전송 시 즉시 재생됩니다.`
            : `첫 메시지 #${gNum}의 고정 BGM 지정을 해제했습니다.`
        });
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-fill-persona]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-fill-persona'));
        if (!draft.tracks[idx] || !activePersona || !activePersona.name) return;
        const next = Array.from(new Set([...(draft.tracks[idx].personas || []), activePersona.name]));
        draft.tracks[idx].personas = next;
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-pick-persona]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        selectedPersonaTarget = btn.getAttribute('data-rm-cr-pick-persona') || '';
        await rerender();
      };
    }

    const savePersonaLoreBtn = byId('rm-cr-save-persona-lorebook');
    if (savePersonaLoreBtn) {
      savePersonaLoreBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const pName = selectedPersonaTarget.trim();
        if (!pName) {
          setBanner(doc, 'error', '먼저 대상 페르소나 이름을 입력하거나 선택해 주세요.');
          return;
        }
        const matchedTracks = draft.tracks.filter(
          (t) => Array.isArray(t.personas) && t.personas.some((p) => p.toLowerCase() === pName.toLowerCase())
        );
        const targetTracks = matchedTracks.length > 0 ? matchedTracks : draft.tracks;
        if (targetTracks.length === 0) {
          setBanner(doc, 'error', '저장할 곡이 목록에 없습니다.');
          return;
        }
        if (catalogResolver && typeof catalogResolver.saveToPersonaLorebook === 'function') {
          const res = await catalogResolver.saveToPersonaLorebook({
            personaName: pName,
            botTitle: draft.botTitle,
            defaultPolicy: draft.defaultPolicy,
            tracks: targetTracks
          });
          if (res && res.ok) {
            if (typeof onCatalogApplied === 'function') await onCatalogApplied();
            await rerender({
              type: 'ok',
              message: `별도 페르소나 로어북("${LOREBOOK_META.PERSONA_ENTRY_NAME}")에 "${pName}" 전용 ${targetTracks.length}곡을 저장했습니다!`
            });
            return;
          }
          const block = serializeCatalogBlock(
            { ...draft, tracks: targetTracks, personaTarget: pName },
            { personaTarget: pName }
          );
          await copyTextReliable(block, null, doc);
          setBanner(
            doc,
            'warn',
            `${(res && res.message) || '로어북 직접 저장 불가'} 대신 페르소나용 간편 목록을 클립보드에 복사했습니다.`
          );
        }
      };
    }

    const savePersonaOverrideBtn = byId('rm-cr-save-persona-override');
    if (savePersonaOverrideBtn) {
      savePersonaOverrideBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const pName = selectedPersonaTarget.trim();
        if (!pName) {
          setBanner(doc, 'error', '먼저 대상 페르소나 이름을 입력하거나 선택해 주세요.');
          return;
        }
        const matchedPersona = personaList.find((p) => p.name === pName) || { name: pName };
        const matchedTracks = draft.tracks.filter(
          (t) => Array.isArray(t.personas) && t.personas.some((p) => p.toLowerCase() === pName.toLowerCase())
        );
        const targetTracks = matchedTracks.length > 0 ? matchedTracks : draft.tracks;
        if (catalogResolver && typeof catalogResolver.savePersonaCatalogOverride === 'function') {
          const res = await catalogResolver.savePersonaCatalogOverride({
            persona: matchedPersona,
            tracks: targetTracks
          });
          if (typeof onCatalogApplied === 'function') await onCatalogApplied();
          await rerender({
            type: 'ok',
            message:
              res.count > 0
                ? `"${res.personaName}" 페르소나에 ${res.count}곡을 저장했습니다! 이제 어떤 봇에서든 이 페르소나를 쓰면 자동 적용됩니다.`
                : `"${res.personaName}" 페르소나의 전용 BGM 목록을 비웠습니다.`
          });
        }
      };
    }

    const loadPersonaOverrideBtn = byId('rm-cr-load-persona-override');
    if (loadPersonaOverrideBtn) {
      loadPersonaOverrideBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const pName = selectedPersonaTarget.trim();
        if (!pName) {
          setBanner(doc, 'error', '먼저 불러올 페르소나 이름을 입력하거나 선택해 주세요.');
          return;
        }
        const matchedPersona = personaList.find((p) => p.name === pName) || { name: pName };
        if (catalogResolver && typeof catalogResolver.getPersonaCatalogOverride === 'function') {
          const res = await catalogResolver.getPersonaCatalogOverride(matchedPersona);
          if (res.tracks.length === 0) {
            setBanner(doc, 'warn', `"${pName}" 페르소나에 저장된 전용 BGM이 아직 없습니다.`);
            return;
          }
          draft.tracks = res.tracks.map((t) => ({ ...t }));
          await rerender({
            type: 'ok',
            message: `"${pName}" 페르소나에 저장된 ${res.tracks.length}곡을 편집 목록으로 불러왔습니다.`
          });
        }
      };
    }

    const copyRecPromptBtn = byId('rm-cr-rec-copy-prompt');
    if (copyRecPromptBtn) {
      copyRecPromptBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const excludeTracks = [
          ...(Array.isArray(draft.tracks) ? draft.tracks : []),
          ...(Array.isArray(recState.items) ? recState.items.map((it) => it && it.suggestion).filter(Boolean) : [])
        ];
        const selectedLoreEntries = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid));
        const promptText = buildCopyableRecommendationPrompt({
          botTitle: draft.botTitle,
          botDescription: recState.botDescription,
          selectedLoreEntries,
          genres: recState.genres,
          referenceWorks: recState.referenceWorks,
          vocalPref: recState.vocalPref,
          count: recState.count,
          excludeTracks
        });
        const ok = await copyTextReliable(promptText, null, doc);
        setBanner(
          doc,
          ok ? 'ok' : 'warn',
          ok
            ? `AI OST 추천용 프롬프트를 복사했습니다${selectedLoreEntries.length > 0 ? ` (선택 로어북 ${selectedLoreEntries.length}개 포함)` : ''}${excludeTracks.length > 0 ? ` (기존 ${excludeTracks.length}곡 블랙리스트 포함)` : ''}.`
            : '클립보드 자동 복사가 제한된 환경입니다.'
        );
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-vocal]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        recState.vocalPref = btn.getAttribute('data-rm-cr-rec-vocal') || 'any';
        await rerender();
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-count]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        recState.count = Number(btn.getAttribute('data-rm-cr-rec-count')) || 6;
        await rerender();
      };
    }

    const runRecBtn = byId('rm-cr-rec-run');
    if (runRecBtn) {
      runRecBtn.onclick = async () => {
        flushInputsFromDom(doc);
        try {
          const excludeTracks = [
            ...(Array.isArray(draft.tracks) ? draft.tracks : []),
            ...(Array.isArray(recState.items) ? recState.items.map((it) => it && it.suggestion).filter(Boolean) : [])
          ];
          const selectedLoreEntries = recState.loreEntries.filter((e) => recState.selectedLoreUids.has(e.uid));
          setBanner(
            doc,
            'ok',
            `1/2단계: 보조 AI가 봇에 어울리는 OST 후보를 추천 중입니다${selectedLoreEntries.length > 0 ? ` (선택 로어북 ${selectedLoreEntries.length}개 반영)` : ''}...`
          );
          const { suggestions } = await generateOstRecommendations({
            hostAdapter,
            storage,
            botTitle: draft.botTitle,
            botDescription: recState.botDescription,
            selectedLoreEntries,
            genres: recState.genres,
            referenceWorks: recState.referenceWorks,
            vocalPref: recState.vocalPref,
            count: recState.count,
            excludeTracks,
            diagnostics
          });

          setBanner(doc, 'ok', `2/2단계: 추천된 ${suggestions.length}곡을 Spotify 검색 API로 실시간 매칭 중입니다...`);
          const matched = await matchRecommendationsWithSpotify({
            spotifyConnect,
            suggestions,
            maxCandidates: 5,
            delayMs: 120,
            diagnostics
          });
          recState.items = matched.items;
          modalView = matched.items.length > 0 ? 'recommend' : '';

          const msg = matched.rateLimited
            ? `일부 매칭 완료(${matched.matchedCount}곡 성공, Spotify 요청 한도 429로 ${matched.retryAfterSec}초 대기 필요). 아래에서 미리듣기 후 추가하세요.`
            : `AI 추천 ${suggestions.length}곡 중 ${matched.matchedCount}곡을 Spotify에서 매칭했습니다! 미리듣기 후 원하는 곡을 카탈로그에 추가하세요.`;
          await rerender({ type: matched.matchedCount > 0 ? 'ok' : 'warn', message: msg });
        } catch (err) {
          setBanner(doc, 'error', formatErr(err, 'AI OST 추천·매칭 실패'));
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-toggle]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-rec-toggle'));
        if (recState.items[idx]) {
          recState.items[idx].checked = !recState.items[idx].checked;
          await rerender();
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-cycle]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-rec-cycle'));
        const item = recState.items[idx];
        if (item && item.candidates.length > 1) {
          item.selectedIndex = (item.selectedIndex + 1) % item.candidates.length;
          await rerender();
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-preview]')) {
      btn.onclick = async () => {
        const idx = Number(btn.getAttribute('data-rm-cr-rec-preview'));
        const item = recState.items[idx];
        const cur = item && item.candidates[item.selectedIndex];
        if (cur) await handlePreviewTrack(cur);
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-rec-retry]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-rec-retry'));
        const item = recState.items[idx];
        if (!item) return;
        let query = item.suggestion.searchQuery;
        for (const inp of doc.querySelectorAll('[data-rm-cr-rec-requery]')) {
          if (Number(inp.getAttribute('data-rm-cr-rec-requery')) === idx) {
            query = String(inp.value || '').trim();
          }
        }
        if (!query) return;
        try {
          const hits = await spotifyConnect.searchTracks(query, 5);
          item.suggestion.searchQuery = query;
          item.candidates = hits;
          item.selectedIndex = 0;
          item.matched = hits.length > 0;
          item.checked = hits.length > 0;
          item.statusNote = hits.length ? '' : '검색 결과 없음';
          await rerender({
            type: hits.length ? 'ok' : 'warn',
            message: hits.length ? `"${query}" 재검색으로 ${hits.length}개 후보를 찾았습니다.` : `"${query}" 검색 결과가 없습니다.`
          });
        } catch (err) {
          setBanner(doc, 'error', formatErr(err, '재검색 실패'));
        }
      };
    }

    const applyRecBtn = byId('rm-cr-rec-apply-selected');
    if (applyRecBtn) {
      applyRecBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const existingUris = new Set(draft.tracks.map((t) => t.uri));
        let added = 0;
        let skippedDup = 0;
        for (const item of recState.items) {
          if (!item.checked || !item.matched) continue;
          const cur = item.candidates[item.selectedIndex];
          if (!cur || !cur.uri) continue;
          if (existingUris.has(cur.uri)) {
            skippedDup += 1;
            continue;
          }
          existingUris.add(cur.uri);
          const sug = item.suggestion;
          draft.tracks.push({
            id: ensureUniqueTrackId(cur.title || sug.title),
            title: cur.title || sug.title,
            artist: cur.artist || sug.artist || '',
            provider: 'spotify',
            uri: cur.uri,
            sources: { spotify: cur.uri },
            characters: Array.isArray(sug.characters) ? sug.characters.slice() : [],
            moods: Array.isArray(sug.moods) ? sug.moods.slice() : [],
            note: sug.note || '',
            priority: sug.priority || 1,
            repeat: true
          });
          added += 1;
        }
        modalView = '';
        await rerender({
          type: added > 0 ? 'ok' : 'warn',
          message:
            added > 0
              ? `추천 곡 ${added}곡을 카탈로그에 추가했습니다!${skippedDup ? ` (이미 있는 곡 ${skippedDup}곡 제외)` : ''} [현재 봇에 바로 적용] 또는 [로어북 블록 복사]로 반영하세요.`
              : '새로 추가할 선택 곡이 없습니다.'
        });
      };
    }

    const spSearchBtn = byId('rm-cr-sp-search-btn');
    if (spSearchBtn) {
      spSearchBtn.onclick = async () => {
        flushInputsFromDom(doc);
        if (!recState.searchQuery) {
          setBanner(doc, 'warn', '검색할 곡 제목, 아티스트 또는 장르 키워드를 입력해 주세요.');
          return;
        }
        try {
          recState.searchResults = await spotifyConnect.searchTracks(recState.searchQuery, 10);
          await rerender({
            type: recState.searchResults.length ? 'ok' : 'warn',
            message: recState.searchResults.length
              ? `"${recState.searchQuery}" 검색 결과 ${recState.searchResults.length}곡을 불러왔습니다.`
              : `"${recState.searchQuery}"에 해당하는 Spotify 곡이 없습니다.`
          });
        } catch (err) {
          setBanner(doc, 'error', formatErr(err, 'Spotify 곡 검색 실패'));
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-sp-preview]')) {
      btn.onclick = async () => {
        const idx = Number(btn.getAttribute('data-rm-cr-sp-preview'));
        const tr = recState.searchResults[idx];
        if (tr) await handlePreviewTrack(tr);
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-sp-add]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-sp-add'));
        const tr = recState.searchResults[idx];
        if (!tr) return;
        if (draft.tracks.some((t) => t.uri === tr.uri)) {
          setBanner(doc, 'warn', `"${tr.title}" 곡은 이미 카탈로그에 포함되어 있습니다.`);
          return;
        }
        draft.tracks.push({
          id: ensureUniqueTrackId(tr.title),
          title: tr.title,
          artist: tr.artist || '',
          provider: 'spotify',
          uri: tr.uri,
          sources: { spotify: tr.uri },
          characters: [],
          moods: [],
          note: '',
          priority: 1,
          repeat: true
        });
        await rerender({ type: 'ok', message: `"${tr.title}" 곡을 카탈로그에 추가했습니다.` });
      };
    }

    const addBtn = byId('rm-cr-add-btn');
    if (addBtn) {
      addBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const rawUri = byId('rm-cr-add-uri')?.value || '';
        const uri = extractSpotifyTrackUri(rawUri);
        if (!uri) {
          setBanner(doc, 'error', '유효한 Spotify 트랙 공유 링크 또는 URI를 입력해 주세요.');
          return;
        }
        const title = (byId('rm-cr-add-title')?.value || '').trim() || `트랙 ${draft.tracks.length + 1}`;
        const artist = (byId('rm-cr-add-artist')?.value || '').trim();
        draft.tracks.push({
          id: sanitizeTrackId(title, `track_${draft.tracks.length + 1}`),
          title,
          artist,
          provider: 'spotify',
          uri,
          sources: { spotify: uri },
          characters: [],
          moods: [],
          note: '',
          priority: 1,
          repeat: true
        });
        await rerender({ type: 'ok', message: `"${title}" 곡을 카탈로그에 추가했습니다.` });
      };
    }

    const aiTagStopBtn = byId('rm-cr-ai-tag-stop');
    if (aiTagStopBtn) {
      aiTagStopBtn.onclick = () => {
        aiTagAbortRequested = true;
        setBanner(doc, 'warn', '현재 배치 반영 후 자동 태깅을 중단합니다...');
      };
    }

    const aiTagBtn = byId('rm-cr-ai-tag');
    if (aiTagBtn) {
      aiTagBtn.onclick = async () => {
        if (aiTaggingRunning) return;
        flushInputsFromDom(doc);
        const untaggedNow = draft.tracks.filter((t) => !Array.isArray(t.moods) || t.moods.length === 0).length;
        const forceAll = untaggedNow === 0;
        aiTaggingRunning = true;
        aiTagAbortRequested = false;
        try {
          await rerender({
            type: 'ok',
            message: '보조 AI로 등장인물·분위기·설명 초안을 연속 생성 중입니다...'
          });
          const res = await generateAiTagsForTracks({
            hostAdapter,
            storage,
            tracks: draft.tracks,
            botTitle: draft.botTitle,
            botContext,
            forceAll,
            diagnostics,
            shouldAbort: () => aiTagAbortRequested,
            onBatchMerged: async (updatedTracks) => {
              draft.tracks = updatedTracks;
            },
            onProgress: (p) => {
              setBanner(
                doc,
                'ok',
                `[${p.batchIndex}/${p.totalBatches}배치 · ${p.batchSize}곡 단위] ${p.providerLabel} 자동 태깅 중... (${p.processedTargets}/${p.totalTargets}곡 처리 · 누적 ${p.taggedNow}곡 반영)`
              );
            }
          });
          draft.tracks = res.tracks;
          aiTaggingRunning = false;
          aiTagAbortRequested = false;
          await rerender({
            type: res.aborted ? 'warn' : 'ok',
            message: res.aborted
              ? `자동 태깅을 중단했습니다. 지금까지 ${res.updatedCount}곡의 초안을 반영했습니다. (남은 미분류 ${res.remainingUntagged}곡은 다시 눌러 이어서 진행 가능)`
              : `${res.providerLabel} 자동 태깅 초안을 ${res.updatedCount}곡에 반영했습니다! (${res.batchSize}곡/배치) 내용을 검토한 뒤 로어북에 저장하세요.`
          });
        } catch (err) {
          aiTaggingRunning = false;
          aiTagAbortRequested = false;
          await rerender({
            type: 'error',
            message: formatErr(err, 'AI 자동 태깅 실패')
          });
        }
      };
    }

    for (const btn of doc.querySelectorAll('[data-rm-cr-up]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-up'));
        if (idx > 0 && draft.tracks[idx]) {
          const tmp = draft.tracks[idx - 1];
          draft.tracks[idx - 1] = draft.tracks[idx];
          draft.tracks[idx] = tmp;
          await rerender();
        }
      };
    }
    for (const btn of doc.querySelectorAll('[data-rm-cr-down]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-down'));
        if (idx >= 0 && idx + 1 < draft.tracks.length) {
          const tmp = draft.tracks[idx + 1];
          draft.tracks[idx + 1] = draft.tracks[idx];
          draft.tracks[idx] = tmp;
          await rerender();
        }
      };
    }
    for (const btn of doc.querySelectorAll('[data-rm-cr-del]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-del'));
        if (idx >= 0 && idx < draft.tracks.length) {
          draft.tracks.splice(idx, 1);
          await rerender();
        }
      };
    }
    for (const btn of doc.querySelectorAll('[data-rm-cr-prio]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-row'));
        const prio = Number(btn.getAttribute('data-rm-cr-prio'));
        if (draft.tracks[idx]) {
          draft.tracks[idx].priority = prio;
          await rerender();
        }
      };
    }
    for (const btn of doc.querySelectorAll('[data-rm-cr-repeat]')) {
      btn.onclick = async () => {
        flushInputsFromDom(doc);
        const idx = Number(btn.getAttribute('data-rm-cr-repeat'));
        if (draft.tracks[idx]) {
          draft.tracks[idx].repeat = !draft.tracks[idx].repeat;
          await rerender();
        }
      };
    }

    const copyLoreBtn = byId('rm-cr-copy-lore');
    if (copyLoreBtn) {
      copyLoreBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const block = serializeCatalogBlock(draft);
        const ok = await copyTextReliable(block, null, doc);
        setBanner(
          doc,
          ok ? 'ok' : 'warn',
          ok
            ? `로어북(${LOREBOOK_META.ENTRY_NAME})용 간편 목록을 복사했습니다! 봇 로어북에 붙여넣어 배포하세요.`
            : '클립보드 자동 복사가 제한된 환경입니다.'
        );
      };
    }

    const dlBtn = byId('rm-cr-download-txt');
    if (dlBtn) {
      dlBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const block = serializeCatalogBlock(draft);
        const safeName = (draft.botTitle || 'risupotify_catalog').replace(/[\\/:*?"<>|\s]+/g, '_');
        const ok = triggerTextDownload(doc, `${safeName}_risupotify.txt`, block);
        setBanner(
          doc,
          ok ? 'ok' : 'warn',
          ok ? `${safeName}_risupotify.txt 다운로드를 시작했습니다.` : '파일 다운로드가 차단된 환경입니다. [로어북 내용 복사]를 사용해 주세요.'
        );
      };
    }

    const saveLorebookBtn = byId('rm-cr-save-lorebook');
    if (saveLorebookBtn) {
      saveLorebookBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const val = validateCatalogDraft(draft);
        if (!val.ok) {
          setBanner(doc, 'error', `저장 불가: ${val.errors[0]}`);
          return;
        }
        const key = (catalogInfo && catalogInfo.botKey) || 'global';
        if (catalogResolver && typeof catalogResolver.saveToBotLorebook === 'function') {
          const res = await catalogResolver.saveToBotLorebook({
            botKey: key,
            botTitle: draft.botTitle,
            defaultPolicy: draft.defaultPolicy,
            tracks: draft.tracks
          });
          if (res && res.ok) {
            if (typeof onCatalogApplied === 'function') await onCatalogApplied();
            await rerender({
              type: 'ok',
              message: res.removed
                ? `봇 로어북에서 "${LOREBOOK_META.ENTRY_NAME}" 항목을 삭제했습니다.`
                : `봇 로어북에 "${LOREBOOK_META.ENTRY_NAME}" (${draft.tracks.length}곡)을 직접 저장했습니다! 이제 봇 로어북 탭에서 바로 확인할 수 있습니다.`
            });
            return;
          }
          // 직접 저장 불가 환경: 로어북 내용을 자동 복사해 안내
          const block = serializeCatalogBlock(draft);
          await copyTextReliable(block, null, doc);
          setBanner(
            doc,
            'warn',
            `${(res && res.message) || '로어북 직접 저장이 지원되지 않는 환경입니다.'} 대신 로어북 내용을 클립보드에 자동 복사했으니, 봇 로어북에 "${LOREBOOK_META.ENTRY_NAME}" 항목으로 붙여넣어 주세요.`
          );
          return;
        }
        setBanner(doc, 'warn', '로어북 직접 저장 기능을 사용할 수 없습니다.');
      };
    }

    const applyBotBtn = byId('rm-cr-apply-bot');
    if (applyBotBtn) {
      applyBotBtn.onclick = async () => {
        flushInputsFromDom(doc);
        const val = validateCatalogDraft(draft);
        if (!val.ok) {
          setBanner(doc, 'error', `적용 불가: ${val.errors[0]}`);
          return;
        }
        const key = (catalogInfo && catalogInfo.botKey) || 'global';
        if (catalogResolver && typeof catalogResolver.saveBotCatalogOverride === 'function') {
          await catalogResolver.saveBotCatalogOverride({
            botKey: key,
            tracks: draft.tracks,
            baseTracks: catalogInfo && catalogInfo.baseTracks
          });
        } else {
          const overrides = await storage.getOverrides();
          await storage.setOverrides({
            ...overrides,
            bots: {
              ...(overrides.bots || {}),
              [key]: {
                ...((overrides.bots && overrides.bots[key]) || {}),
                tracks: draft.tracks.map((t) => ({ ...t }))
              }
            }
          });
        }
        if (typeof onCatalogApplied === 'function') await onCatalogApplied();
        await rerender({
          type: 'ok',
          message: `이 기기에서만 ${draft.tracks.length}곡을 임시 적용했습니다! (봇 로어북 파일 자체에 넣으려면 [봇 로어북에 바로 저장]을 누르세요)`
        });
      };
    }

    const importBtn = byId('rm-cr-import-apply');
    if (importBtn) {
      importBtn.onclick = async () => {
        const raw = byId('rm-cr-import-text')?.value || '';
        const parsed = parseImportedCatalogText(raw);
        if (!parsed.ok) {
          setBanner(doc, 'error', parsed.error);
          return;
        }
        draft = parsed.catalog;
        await rerender({
          type: 'ok',
          message: `카탈로그(${draft.tracks.length}곡)를 성공적으로 불러왔습니다!`
        });
      };
    }
  }

  return {
    syncFromCurrentBot,
    renderHtml,
    bindEvents,
    getDraft() {
      return draft;
    },
    setDraft(next) {
      draft = next;
      initialized = true;
    }
  };
}

module.exports = {
  parseImportedCatalogText,
  validateCatalogDraft,
  parseAiTaggingResponse,
  mergeAiTagDrafts,
  generateAiTagsForTracks,
  createCreatorTab
};
