'use strict';

/**
 * Immersion Guard & 화이트리스트 검증 (SPEC 5.3)
 * 1) 화이트리스트 100% 검증 (카탈로그 외 환각 ID 차단)
 * 2) 수동 잠금(Lock) 우선
 * 3) 전환 쿨다운 (priority === 3 클라이맥스 또는 character-first 캐릭터 급전환 시 예외 허용)
 * 4) 동일 곡 재시작 방지 (이미 재생 중인 URI면 PUT /play 미전송)
 * 5) 채팅방별 상태 기억 (risumusic.chatState.v1)
 */

function findWhitelistedTrack(rawTrackId, catalogTracks) {
  if (typeof rawTrackId !== 'string' || !rawTrackId.trim()) return null;
  if (!Array.isArray(catalogTracks) || catalogTracks.length === 0) return null;

  const trimmed = rawTrackId.trim();
  const exact = catalogTracks.find((t) => t && t.id === trimmed);
  if (exact) return exact;

  const lower = trimmed.toLowerCase();
  const normalized = catalogTracks.find(
    (t) => t && typeof t.id === 'string' && t.id.trim().toLowerCase() === lower
  );
  return normalized || null;
}

function hasSharpCharacterSwitch(nextTrack, currentTrack) {
  if (!nextTrack || !Array.isArray(nextTrack.characters) || nextTrack.characters.length === 0) {
    return false;
  }
  const prevChars =
    currentTrack && Array.isArray(currentTrack.characters) ? currentTrack.characters : [];
  if (prevChars.length === 0) return true;
  const prevSet = new Set(prevChars.map((c) => String(c).trim().toLowerCase()));
  return !nextTrack.characters.some((c) => prevSet.has(String(c).trim().toLowerCase()));
}

function evaluateDecision({
  decision,
  catalogTracks = [],
  chatState = {},
  config = {},
  turnNumber = 0
}) {
  const safeDecision = decision && typeof decision === 'object' ? decision : { action: 'keep' };
  const action = String(safeDecision.action || 'keep').trim().toLowerCase();
  const reason = typeof safeDecision.reason === 'string' ? safeDecision.reason.trim() : '';

  // 1) 수동 잠금(Lock) 상태면 모든 자동 변경 차단
  if (chatState && chatState.locked) {
    return {
      execute: false,
      action: 'keep',
      code: 'LOCKED',
      reason: '사용자가 현재 곡을 고정(Lock)해 두었습니다.'
    };
  }

  // 2) keep 유지
  if (action === 'keep') {
    return {
      execute: false,
      action: 'keep',
      code: 'KEEP',
      reason: reason || '현재 분위기 유지'
    };
  }

  // 3) pause 요청
  if (action === 'pause') {
    if (!chatState || !chatState.isPlaying) {
      return {
        execute: false,
        action: 'keep',
        code: 'ALREADY_PAUSED',
        reason: '이미 일시정지 상태입니다.'
      };
    }
    return {
      execute: true,
      action: 'pause',
      code: 'PAUSE_ALLOWED',
      reason: reason || '장면 전환으로 일시정지'
    };
  }

  // 4) play 요청 -> 엄격한 화이트리스트 검증 (환각 차단)
  if (action !== 'play') {
    return {
      execute: false,
      action: 'keep',
      code: 'INVALID_ACTION',
      reason: `허용되지 않은 액션(${action})`
    };
  }

  const matched = findWhitelistedTrack(safeDecision.trackId, catalogTracks);
  if (!matched) {
    return {
      execute: false,
      action: 'keep',
      code: 'HALLUCINATION_BLOCKED',
      hallucinatedId: String(safeDecision.trackId || ''),
      reason: `카탈로그에 없는 트랙 ID("${String(safeDecision.trackId || '')}")를 차단했습니다.`
    };
  }

  // 5) 동일 곡 재시작 방지
  if (
    chatState &&
    chatState.isPlaying &&
    chatState.currentUri &&
    chatState.currentUri === matched.uri
  ) {
    return {
      execute: false,
      action: 'keep',
      code: 'ALREADY_PLAYING',
      track: matched,
      reason: '이미 재생 중인 곡이므로 처음부터 재시작하지 않고 유지합니다.'
    };
  }

  // 5.5) 다음 곡 예약 모드에서 동일 곡 중복 예약 방지
  const switchMode = config && config.autoSwitchMode === 'immediate' ? 'immediate' : 'queue';
  if (
    switchMode === 'queue' &&
    chatState &&
    chatState.isPlaying &&
    chatState.lastQueuedUri &&
    chatState.lastQueuedUri === matched.uri
  ) {
    return {
      execute: false,
      action: 'keep',
      code: 'ALREADY_QUEUED',
      track: matched,
      reason: '이미 다음 곡으로 예약된 트랙이므로 중복 예약하지 않습니다.'
    };
  }

  // 6) 전환 쿨다운 (기본값 0 = 비활성화; 사용자가 1~5턴 설정 시에만 제한)
  const cooldownTurns =
    Number.isFinite(Number(config.cooldownTurns)) ? Math.max(0, Number(config.cooldownTurns)) : 0;
  const lastSwitchTurn =
    chatState && Number.isFinite(Number(chatState.lastSwitchTurn))
      ? Number(chatState.lastSwitchTurn)
      : -999;
  const hasPreviousTrack = Boolean(chatState && chatState.currentUri);
  const turnsElapsed = Number(turnNumber) - lastSwitchTurn;

  if (hasPreviousTrack && cooldownTurns > 0 && turnsElapsed < cooldownTurns) {
    const currentTrack = findWhitelistedTrack(chatState.currentTrackId || '', catalogTracks);
    const isClimax = (matched.priority || 1) >= 3;
    const isCharPriorityBypass =
      config.priorityMode === 'character-first' && hasSharpCharacterSwitch(matched, currentTrack);

    if (!isClimax && !isCharPriorityBypass) {
      return {
        execute: false,
        action: 'keep',
        code: 'COOLDOWN_ACTIVE',
        track: matched,
        reason: `전환 쿨다운 중(${turnsElapsed}/${cooldownTurns}턴)이라 현재 곡을 유지합니다.`
      };
    }
  }

  // 다곡 예약(queueTrackIds) 화이트리스트 검증 (카탈로그 외 환각 ID 전부 제거)
  const queueTracks = [];
  const usedUris = new Set([matched.uri]);
  if (Array.isArray(safeDecision.queueTrackIds)) {
    for (const qId of safeDecision.queueTrackIds) {
      const qMatch = findWhitelistedTrack(qId, catalogTracks);
      if (qMatch && !usedUris.has(qMatch.uri)) {
        usedUris.add(qMatch.uri);
        queueTracks.push(qMatch);
        if (queueTracks.length >= 3) break;
      }
    }
  }

  return {
    execute: true,
    action: 'play',
    code: 'PLAY_ALLOWED',
    track: matched,
    queueTracks,
    reason: reason || '장면에 맞는 트랙으로 전환'
  };
}

function pushRecentTrackId(prevList, trackId, maxLen = 5) {
  const id = typeof trackId === 'string' ? trackId.trim() : '';
  const base = Array.isArray(prevList)
    ? prevList.filter((x) => typeof x === 'string' && x.trim() && x.trim() !== id)
    : [];
  if (!id) return base.slice(0, maxLen);
  return [id, ...base].slice(0, maxLen);
}

function createImmersionGuard({ storage, diagnostics = null }) {
  async function getChatPlaybackState(chatKey) {
    if (!chatKey) {
      return {
        currentTrackId: '',
        currentUri: '',
        currentTitle: '',
        currentArtist: '',
        isPlaying: false,
        locked: false,
        lastSwitchTurn: -999,
        lastQueuedTrackId: '',
        lastQueuedUri: '',
        lastQueuedTitle: '',
        firstMsgSeeded: false,
        openingSeedUserTurn: 0,
        recentTrackIds: []
      };
    }
    const all = await storage.getChatState();
    const entry = (all.entries && all.entries[chatKey]) || {};
    return {
      currentTrackId: String(entry.currentTrackId || ''),
      currentUri: String(entry.currentUri || ''),
      currentTitle: String(entry.currentTitle || ''),
      currentArtist: String(entry.currentArtist || ''),
      isPlaying: Boolean(entry.isPlaying),
      locked: Boolean(entry.locked),
      lastSwitchTurn: Number.isFinite(Number(entry.lastSwitchTurn))
        ? Number(entry.lastSwitchTurn)
        : -999,
      lastQueuedTrackId: String(entry.lastQueuedTrackId || ''),
      lastQueuedUri: String(entry.lastQueuedUri || ''),
      lastQueuedTitle: String(entry.lastQueuedTitle || ''),
      firstMsgSeeded: Boolean(entry.firstMsgSeeded),
      openingSeedUserTurn: Number.isFinite(Number(entry.openingSeedUserTurn))
        ? Number(entry.openingSeedUserTurn)
        : 0,
      recentTrackIds: Array.isArray(entry.recentTrackIds)
        ? entry.recentTrackIds.filter((x) => typeof x === 'string' && x.trim()).slice(0, 5)
        : []
    };
  }

  async function saveChatPlaybackState(chatKey, patch) {
    if (!chatKey) return null;
    return storage.setChatStateEntry(chatKey, patch);
  }

  async function evaluateAndRecord({ chatKey, decision, catalogTracks, config, turnNumber }) {
    const chatState = await getChatPlaybackState(chatKey);
    const verdict = evaluateDecision({
      decision,
      catalogTracks,
      chatState,
      config,
      turnNumber
    });

    if (diagnostics) {
      const level = verdict.code === 'HALLUCINATION_BLOCKED' ? 'WARN' : 'INFO';
      diagnostics.record(level, {
        code: verdict.code,
        source: 'guard',
        message: verdict.reason,
        detail: verdict.track ? { trackId: verdict.track.id } : null
      });
    }

    return { verdict, chatState };
  }

  return {
    getChatPlaybackState,
    saveChatPlaybackState,
    evaluateAndRecord
  };
}

module.exports = {
  findWhitelistedTrack,
  hasSharpCharacterSwitch,
  evaluateDecision,
  pushRecentTrackId,
  createImmersionGuard
};
