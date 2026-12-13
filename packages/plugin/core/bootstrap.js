'use strict';

const { PLUGIN_META } = require('../meta.js');
const { createDiagnostics } = require('./diagnostics.js');
const { createHostAdapter } = require('./host-adapter.js');
const { createStorage } = require('./storage.js');
const { createCatalogResolver } = require('./catalog-resolver.js');
const {
  resolveActiveTheme,
  buildThemedLogoSvg
} = require('./theme-sync.js');
const { createSpotifyAuth } = require('../adapters/spotify-auth.js');
const { SpotifyConnectAdapter } = require('../adapters/spotify-connect.js');
const { createImmersionGuard, pushRecentTrackId } = require('../engine/immersion-guard.js');
const { createAuxSelector } = require('../engine/aux-selector.js');
const {
  getProviderLabel,
  hasUnclosedThinkingBlock,
  stripThinkingBlocks
} = require('../engine/llm-client.js');
const { extractBgmTag, stripBgmTagsForDisplay } = require('../engine/main-tag-selector.js');
const { createOnboardingWizard } = require('../ui/onboarding-wizard.js');
const { createSettingsModal } = require('../ui/settings-modal.js');
const { createMiniPlayer } = require('../ui/mini-player.js');
const { createMenuStatusBadgeController, tagMenuIconHtml } = require('../ui/menu-badge.js');

function simpleTextHash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * RisuMusic 플러그인 진입점 초기화 (Phase 2 v0.2.0)
 * - 설정 메뉴: API.registerSetting(label, callback, MENU_ICON_HTML, 'html', PLUGIN_META.menuId)
 * - 설정/마법사: 플러그인 자체 iframe document.body + API.showContainer('fullscreen') / hideContainer()
 * - 플로팅 미니 플레이어: 호스트 API.getRootDocument() + SafeElement (x- 속성 전용)
 * - 선곡 엔진: 하이브리드 3단 카탈로그 + 보조/메인 LLM 선택 + Immersion Guard 화이트리스트
 */
async function bootstrap(options = {}) {
  const now = options.now || (() => Date.now());
  const diagnostics = createDiagnostics({ now });
  const hostAdapter = createHostAdapter(options.api, { env: options.env, diagnostics });
  const api = hostAdapter.getApi();
  if (!api) {
    return {
      ok: false,
      code: 'NO_HOST_API',
      message: 'RisuAI / PocketRisu API를 찾을 수 없습니다.'
    };
  }

  const runtimeEnv = options.env || (typeof globalThis !== 'undefined' ? globalThis : {});
  const getDocument =
    options.getDocument ||
    (() => (runtimeEnv.document ? runtimeEnv.document : typeof document !== 'undefined' ? document : null));

  const storage = createStorage(api);
  const spotifyAuth = createSpotifyAuth({ hostAdapter, storage, now });
  const spotifyConnect = new SpotifyConnectAdapter({
    hostAdapter,
    storage,
    spotifyAuth,
    diagnostics,
    now
  });
  const catalogResolver = createCatalogResolver({ hostAdapter, storage, diagnostics });
  const immersionGuard = createImmersionGuard({ storage, diagnostics });
  const auxSelector = createAuxSelector({ hostAdapter, storage, diagnostics });

  // 동일 출처 리다이렉트 콜백 자동 감지
  let autoCallbackCompleted = false;
  try {
    const href = runtimeEnv && runtimeEnv.location ? String(runtimeEnv.location.href || '') : '';
    const autoRes = await spotifyAuth.tryAutoCompletePendingCallback(href);
    if (autoRes && autoRes.completed) {
      autoCallbackCompleted = true;
      if (
        runtimeEnv.history &&
        typeof runtimeEnv.history.replaceState === 'function' &&
        runtimeEnv.location &&
        runtimeEnv.location.pathname
      ) {
        try {
          runtimeEnv.history.replaceState(null, '', runtimeEnv.location.pathname);
        } catch (_err) {
          // ignore
        }
      }
    }
  } catch (_err) {
    // ignore
  }

  let settingsModal = null;
  let onboardingWizard = null;
  let miniPlayer = null;
  const menuBadge = createMenuStatusBadgeController({
    hostAdapter,
    label: PLUGIN_META.displayName
  });
  const uiPartIds = [];
  let lastMenuLabel = '';
  let lastChatKey = '';
  let lastCharIdx = -1;
  let lastMainTagSig = '';
  let hasBodyObserver = false;
  let pollTimer = null;
  let observerTimer = null;
  let outputSettleTimer = null;
  let openingSeedTimer = null;
  let pendingOutputText = '';
  let pendingInputText = '';
  let lastObservedOutputText = '';
  let pendingOutputRetries = 0;
  let turnSelectInflight = false;
  let openingSeedInflight = false;
  let lastSettledTurnSig = '';
  const openingSeedDoneChats = new Set();
  let rootObserver = null;
  let scriptHandlersRegistered = false;
  let unloaded = false;

  async function ensureScriptHandlers() {
    if (scriptHandlersRegistered) return true;
    const [okDisplay, okInput, okOutput] = await Promise.all([
      hostAdapter.addRisuScriptHandler('display', displayHandler),
      hostAdapter.addRisuScriptHandler('input', inputHandler),
      hostAdapter.addRisuScriptHandler('output', outputHandler)
    ]);
    scriptHandlersRegistered = Boolean(okDisplay || okInput || okOutput);
    return scriptHandlersRegistered;
  }
  const OUTPUT_SETTLE_MS = Number.isFinite(Number(options.outputSettleMs))
    ? Math.max(0, Number(options.outputSettleMs))
    : 1400;

  async function isHostGenerating() {
    if (!api || typeof api.isDoingChat !== 'function') return false;
    try {
      return Boolean(await api.isDoingChat());
    } catch (_err) {
      return false;
    }
  }

  async function getActiveFirstMessage(chat) {
    try {
      const ch = await hostAdapter.getCharacter();
      if (!ch || typeof ch !== 'object') return '';
      const fmIndex = chat && Number.isFinite(Number(chat.fmIndex)) ? Number(chat.fmIndex) : -1;
      if (
        fmIndex >= 0 &&
        Array.isArray(ch.alternateGreetings) &&
        typeof ch.alternateGreetings[fmIndex] === 'string' &&
        ch.alternateGreetings[fmIndex].trim()
      ) {
        return ch.alternateGreetings[fmIndex].trim();
      }
      if (typeof ch.firstMessage === 'string' && ch.firstMessage.trim()) {
        return ch.firstMessage.trim();
      }
      if (typeof ch.first_mes === 'string' && ch.first_mes.trim()) {
        return ch.first_mes.trim();
      }
    } catch (_err) {
      // ignore
    }
    return '';
  }

  function getActiveGreetingNumber(chat) {
    if (chat && typeof chat.fmIndex === 'number' && chat.fmIndex >= 0) {
      return chat.fmIndex + 2;
    }
    return 1;
  }

  function isPluginModalOpen() {
    return Boolean(
      (settingsModal && typeof settingsModal.isOpen === 'function' && settingsModal.isOpen()) ||
        (onboardingWizard && typeof onboardingWizard.isOpen === 'function' && onboardingWizard.isOpen())
    );
  }

  async function getCurrentChatCoord() {
    const charIdx = await hostAdapter.getCurrentCharacterIndex();
    const chatIdx = charIdx >= 0 ? await hostAdapter.getCurrentChatIndex() : -1;
    const chatKey = charIdx >= 0 && chatIdx >= 0 ? `${charIdx}:${chatIdx}` : 'global';
    return { charIdx, chatIdx, chatKey };
  }

  async function getCurrentChatContext(
    latestOutputText = '',
    { includeFirstMessage = false, latestInputText = '' } = {}
  ) {
    const { charIdx, chatIdx, chatKey } = await getCurrentChatCoord();
    const chat = charIdx >= 0 && chatIdx >= 0 ? await hostAdapter.getChatFromIndex(charIdx, chatIdx) : null;
    const rawMsgs = chat && Array.isArray(chat.message) ? chat.message.slice() : [];
    let firstMessageText = '';

    if (includeFirstMessage && rawMsgs.length <= 4) {
      const firstIsChar =
        rawMsgs.length > 0 &&
        rawMsgs[0] &&
        rawMsgs[0].role !== 'user' &&
        typeof rawMsgs[0].data === 'string' &&
        rawMsgs[0].data.trim();
      if (firstIsChar) {
        firstMessageText = rawMsgs[0].data.trim();
      } else {
        firstMessageText = await getActiveFirstMessage(chat);
        if (firstMessageText) {
          rawMsgs.unshift({ role: 'char', data: firstMessageText });
        }
      }
    }

    if (latestInputText && String(latestInputText).trim()) {
      const trimmedIn = String(latestInputText).trim();
      const last = rawMsgs[rawMsgs.length - 1];
      if (!last || String(last.data || '').trim() !== trimmedIn) {
        rawMsgs.push({ role: 'user', data: trimmedIn });
      }
    }

    if (latestOutputText) {
      const last = rawMsgs[rawMsgs.length - 1];
      if (!last || String(last.data || '') !== String(latestOutputText)) {
        rawMsgs.push({ role: 'char', data: String(latestOutputText) });
      }
    }

    const turnNumber = rawMsgs.length;
    const userTurnCount = rawMsgs.filter((m) => m && m.role === 'user').length;
    const lastData = turnNumber > 0 ? String(rawMsgs[turnNumber - 1]?.data || '') : '';
    const messageSig = `${turnNumber}:${simpleTextHash(lastData)}`;
    return {
      charIdx,
      chatIdx,
      chatKey,
      chat,
      messages: rawMsgs,
      turnNumber,
      userTurnCount,
      messageSig,
      firstMessageText
    };
  }

  async function syncMiniPlayer(statusNote = '') {
    if (!miniPlayer || unloaded) return;
    const [config, conn, coord] = await Promise.all([
      storage.getConfig(),
      spotifyAuth.getConnectionStatus(),
      getCurrentChatCoord()
    ]);
    const [catalog, chatState] = await Promise.all([
      catalogResolver.resolveCurrentCatalog({ charIdx: coord.charIdx }),
      immersionGuard.getChatPlaybackState(coord.chatKey)
    ]);

    const currentTrack =
      (chatState.currentTrackId &&
        catalog.tracks.find((t) => t.id === chatState.currentTrackId)) ||
      (chatState.currentUri
        ? {
            id: chatState.currentTrackId || '',
            uri: chatState.currentUri,
            title: chatState.currentTitle || '재생 중',
            artist: chatState.currentArtist || '',
            characters: [],
            moods: []
          }
        : null);

    await miniPlayer.render({
      connected: conn.connected,
      isPlaying: chatState.isPlaying,
      locked: chatState.locked,
      currentTrack,
      catalogTracks: catalog.tracks,
      preferredDeviceName: config.preferredDeviceName || '',
      nextQueuedTitle: chatState.lastQueuedTitle || '',
      statusNote
    });
  }

  async function executeDecision({
    chatKey,
    decision,
    catalog,
    turnNumber,
    openingSeed = false,
    openingSeedUserTurn = 0,
    forceImmediate = false,
    fixedOpeningGreetingNum = 0
  }) {
    const config = await storage.getConfig();
    const { verdict, chatState } = await immersionGuard.evaluateAndRecord({
      chatKey,
      decision,
      catalogTracks: catalog.tracks,
      config,
      turnNumber
    });

    if (!verdict.execute) {
      await syncMiniPlayer(verdict.code === 'HALLUCINATION_BLOCKED' ? verdict.reason : '');
      return { ok: true, executed: false, verdict, message: verdict.reason };
    }

    const ready = await spotifyConnect.isReady();
    if (!ready) {
      const msg = 'Spotify가 아직 연결되지 않아 재생 명령을 실행하지 못했습니다.';
      await syncMiniPlayer(msg);
      return { ok: false, executed: false, verdict, message: msg };
    }

    if (verdict.action === 'pause') {
      await spotifyConnect.pause(config.preferredDeviceId || undefined);
      await immersionGuard.saveChatPlaybackState(chatKey, { isPlaying: false });
      await syncMiniPlayer('일시정지됨');
      return { ok: true, executed: true, verdict, message: '재생을 일시정지했습니다.' };
    }

    if (verdict.action === 'play' && verdict.track) {
      const track = verdict.track;
      const switchMode = config.autoSwitchMode === 'immediate' ? 'immediate' : 'queue';

      // 다곡 예약 리스트 구성: 오프닝 시드는 정확히 2곡(주곡 1 + 예비 1), 일반 모드는 설정값(autoQueueCount) 준수
      const desiredQueue = openingSeed
        ? 1
        : Math.max(0, Math.min(4, Number(config.autoQueueCount ?? 2)));
      const queueList = [];
      const usedUris = new Set([track.uri]);
      if (Array.isArray(verdict.queueTracks)) {
        for (const qt of verdict.queueTracks) {
          if (queueList.length >= desiredQueue) break;
          if (qt && qt.uri && !usedUris.has(qt.uri)) {
            usedUris.add(qt.uri);
            queueList.push(qt);
          }
        }
      }
      if (desiredQueue > 0 && queueList.length < desiredQueue && Array.isArray(catalog.tracks)) {
        const targetMoods = new Set((track.moods || []).map((m) => String(m).toLowerCase()));
        const others = catalog.tracks
          .filter((t) => t && t.uri && !usedUris.has(t.uri))
          .sort((a, b) => {
            const sa = (a.moods || []).filter((m) => targetMoods.has(String(m).toLowerCase())).length;
            const sb = (b.moods || []).filter((m) => targetMoods.has(String(m).toLowerCase())).length;
            return sb - sa;
          });
        for (const cand of others) {
          if (queueList.length >= desiredQueue) break;
          usedUris.add(cand.uri);
          queueList.push(cand);
        }
      }

      // 재생 중인 곡이 있을 때 끊지 않고 다음 곡(대기열)에 예약하는 모드 (첫 메시지 고정 BGM은 즉시 재생)
      if (switchMode === 'queue' && !forceImmediate) {
        const playerState = await spotifyConnect.getState().catch(() => null);
        const isActivelyPlaying = playerState
          ? Boolean(playerState.isPlaying)
          : Boolean(chatState && chatState.isPlaying && chatState.currentUri);

        // Spotify에서 이미 정확히 이 곡이 재생 중이라면 중복 예약·재시작 없이 동기화만 수행
        if (!openingSeed && playerState && playerState.isPlaying && playerState.trackUri && playerState.trackUri === track.uri) {
          const prevSt = await immersionGuard.getChatPlaybackState(chatKey);
          await immersionGuard.saveChatPlaybackState(chatKey, {
            currentTrackId: track.id,
            currentUri: track.uri,
            currentTitle: track.title,
            currentArtist: track.artist || '',
            isPlaying: true,
            lastQueuedTrackId: '',
            lastQueuedUri: '',
            lastQueuedTitle: '',
            recentTrackIds: pushRecentTrackId(prevSt.recentTrackIds, track.id)
          });
          await syncMiniPlayer('');
          return {
            ok: true,
            executed: false,
            verdict,
            track,
            message: '이미 Spotify에서 재생 중인 곡이므로 유지합니다.'
          };
        }

        if (isActivelyPlaying) {
          const targetDeviceId = (playerState && playerState.deviceId) || config.preferredDeviceId || undefined;
          const tracksToEnqueue = openingSeed && queueList[0] ? [track, queueList[0]] : [track];
          const enqueuedTracks = [];
          try {
            await spotifyConnect.enqueue(tracksToEnqueue[0], targetDeviceId);
            enqueuedTracks.push(tracksToEnqueue[0]);
          } catch (err) {
            if (!err || err.code !== 'NO_ACTIVE_DEVICE') {
              throw err;
            }
            // 활성 기기 없음(404)이면 아래 즉시 재생 + 기기 자동 복구 경로로 자연 폴백
          }

          if (enqueuedTracks.length > 0) {
            if (tracksToEnqueue.length > 1) {
              try {
                await spotifyConnect.enqueue(tracksToEnqueue[1], targetDeviceId);
                enqueuedTracks.push(tracksToEnqueue[1]);
              } catch (_err2) {
                // 2번째 곡 예약 실패 시 1번째 곡 예약 성공은 유지
              }
            }

            // 한 곡 반복(track)이 켜져 있으면 대기열 다음 곡으로 넘어가지 않으므로 반복을 해제
            if (!playerState || playerState.repeatState === 'track') {
              await spotifyConnect.setRepeatState('off', targetDeviceId).catch(() => {});
            }

            const prevState = await immersionGuard.getChatPlaybackState(chatKey);
            let nextRecentIds = prevState.recentTrackIds;
            for (const et of enqueuedTracks) {
              nextRecentIds = pushRecentTrackId(nextRecentIds, et.id);
            }
            const lastEnq = enqueuedTracks[enqueuedTracks.length - 1];
            const queuedDisplayTitle =
              enqueuedTracks.length > 1 ? `${enqueuedTracks[0].title} 외 1곡` : enqueuedTracks[0].title;
            const statePatch = {
              isPlaying: true,
              lastSwitchTurn: turnNumber,
              lastQueuedTrackId: lastEnq.id,
              lastQueuedUri: lastEnq.uri,
              lastQueuedTitle: queuedDisplayTitle,
              recentTrackIds: nextRecentIds
            };
            if (openingSeed) {
              statePatch.firstMsgSeeded = true;
              statePatch.openingSeedUserTurn = openingSeedUserTurn;
            }
            if (playerState && playerState.trackUri && playerState.trackUri !== prevState.currentUri) {
              const matchedPlaying = (catalog.tracks || []).find((t) => t && t.uri === playerState.trackUri);
              statePatch.currentTrackId = matchedPlaying ? matchedPlaying.id : '';
              statePatch.currentUri = playerState.trackUri;
              statePatch.currentTitle = matchedPlaying ? matchedPlaying.title : (playerState.trackName || prevState.currentTitle);
              statePatch.currentArtist = matchedPlaying ? (matchedPlaying.artist || '') : (playerState.artistName || prevState.currentArtist);
            }
            await immersionGuard.saveChatPlaybackState(chatKey, statePatch);

            if (miniPlayer) {
              if (openingSeed) {
                await miniPlayer.showToast(
                  `첫 메시지 오프닝 ${enqueuedTracks.length}곡 예약`,
                  enqueuedTracks.length > 1
                    ? `${enqueuedTracks[0].title} → ${enqueuedTracks[1].title}`
                    : `${enqueuedTracks[0].title} (현재 곡 종료 후 재생)`
                );
              } else {
                await miniPlayer.showToast(
                  `다음 곡 예약: ${track.title}`,
                  `${track.artist || verdict.reason || '현재 곡 종료 후 재생'}`
                );
              }
              await miniPlayer.render({ queuedCount: enqueuedTracks.length, nextQueuedTitle: queuedDisplayTitle });
            }
            await syncMiniPlayer('');
            return {
              ok: true,
              executed: true,
              queued: true,
              openingSeed,
              verdict,
              track,
              queueTracks: enqueuedTracks.slice(1),
              message: openingSeed
                ? `⏭ 첫 메시지 오프닝 ${enqueuedTracks.length}곡 예약: ${enqueuedTracks.map((t) => t.title).join(' → ')}`
                : `⏭ 다음 곡 예약: ${track.title} (현재 곡 종료 후 재생)`
            };
          }
        }
      }

      const usePlaylistShuffle = Boolean(
        config.playlistShuffleContinue &&
          catalog.playbackContextUri &&
          String(catalog.playbackContextUri).startsWith('spotify:playlist:')
      );

      try {
        await spotifyConnect.play(track, {
          deviceId: config.preferredDeviceId || undefined,
          queueUris: usePlaylistShuffle ? [] : queueList.map((t) => t.uri),
          contextUri: usePlaylistShuffle ? catalog.playbackContextUri : undefined,
          shuffle: usePlaylistShuffle,
          // 오프닝 2곡 시드 시 1곡 반복(track) 대신 context/off로 2곡이 자연스럽게 이어지도록 설정
          repeat: usePlaylistShuffle ? false : config.defaultRepeat !== false,
          repeatState: openingSeed
            ? usePlaylistShuffle
              ? 'off'
              : config.defaultRepeat !== false
                ? queueList.length > 0
                  ? 'context'
                  : 'track'
                : 'off'
            : undefined
        });
      } catch (err) {
        if (err && err.code === 'NO_ACTIVE_DEVICE' && miniPlayer) {
          await miniPlayer.openDevicesDrawer('활성 기기가 없습니다. 아래에서 Spotify 기기를 선택해 주세요.');
        }
        throw err;
      }

      const prevState = await immersionGuard.getChatPlaybackState(chatKey);
      let nextRecentIds = pushRecentTrackId(prevState.recentTrackIds, track.id);
      if (openingSeed && queueList[0]) {
        nextRecentIds = pushRecentTrackId(nextRecentIds, queueList[0].id);
      }
      const nextQueuedTitle = openingSeed && queueList[0] ? queueList[0].title : '';
      const playStatePatch = {
        currentTrackId: track.id,
        currentUri: track.uri,
        currentTitle: track.title,
        currentArtist: track.artist || '',
        isPlaying: true,
        lastSwitchTurn: turnNumber,
        lastQueuedTrackId: openingSeed && queueList[0] ? queueList[0].id : '',
        lastQueuedUri: openingSeed && queueList[0] ? queueList[0].uri : '',
        lastQueuedTitle: nextQueuedTitle,
        recentTrackIds: nextRecentIds
      };
      if (openingSeed) {
        playStatePatch.firstMsgSeeded = true;
        playStatePatch.openingSeedUserTurn = openingSeedUserTurn;
      }
      await immersionGuard.saveChatPlaybackState(chatKey, playStatePatch);
      const qSuffix = usePlaylistShuffle
        ? ' (플리 셔플 이어듣기)'
        : queueList.length > 0
          ? ` (+${queueList.length}곡 예약)`
          : '';
      if (miniPlayer) {
        if (fixedOpeningGreetingNum > 0) {
          await miniPlayer.showToast(
            `첫 메시지 #${fixedOpeningGreetingNum} 고정 BGM`,
            queueList[0] ? `${track.title} → ${queueList[0].title}` : track.title
          );
        } else if (openingSeed) {
          await miniPlayer.showToast(
            '첫 메시지 오프닝 시작',
            queueList[0] ? `${track.title} → ${queueList[0].title}` : track.title
          );
        } else {
          await miniPlayer.showToast(track.title, `${track.artist || verdict.reason || 'BGM 전환'}${qSuffix}`);
        }
      }
      await miniPlayer.render({ queuedCount: queueList.length, nextQueuedTitle });
      await syncMiniPlayer('');
      return {
        ok: true,
        executed: true,
        openingSeed,
        verdict,
        track,
        queueTracks: queueList,
        message:
          fixedOpeningGreetingNum > 0
            ? `♪ 첫 메시지 #${fixedOpeningGreetingNum} 고정 BGM 재생: ${track.title}${queueList[0] ? ` (+다음 곡: ${queueList[0].title})` : ''}`
            : openingSeed
              ? `♪ 첫 메시지 오프닝 시작: ${track.title}${queueList[0] ? ` (+다음 곡: ${queueList[0].title})` : ''}`
              : `♪ ${track.title} 재생 시작${qSuffix} (${verdict.reason || '자동 선곡'})`
      };
    }

    return { ok: true, executed: false, verdict, message: verdict.reason };
  }

  async function runAutoSelectNow({ force = false, latestOutputText = '' } = {}) {
    const config = await storage.getConfig();
    const ctx = await getCurrentChatContext(latestOutputText, { includeFirstMessage: true });
    const catalog = await catalogResolver.resolveCurrentCatalog({
      charIdx: ctx.charIdx,
      chat: ctx.chat
    });

    if (catalog.tracks.length === 0) {
      const msg = '현재 봇에 등록된 BGM 카탈로그가 없습니다. 설정에서 내 플레이리스트를 연결하거나 로어북 카탈로그를 추가해 주세요.';
      await syncMiniPlayer(msg);
      return { ok: false, skipped: true, message: msg };
    }

    const chatState = await immersionGuard.getChatPlaybackState(ctx.chatKey);
    const currentTrack =
      catalog.tracks.find((t) => t.id === chatState.currentTrackId) ||
      (chatState.currentUri
        ? { id: chatState.currentTrackId, title: chatState.currentTitle, uri: chatState.currentUri }
        : null);

    const auxRes = await auxSelector.selectTrack({
      chatKey: ctx.chatKey,
      messageSig: ctx.messageSig,
      recentMessages: ctx.messages,
      currentTrack,
      recentTrackIds: chatState.recentTrackIds,
      catalogTracks: catalog.tracks,
      activePersona: catalog.activePersona,
      force
    });

    if (auxRes.skipped) {
      return { ok: true, skipped: true, message: auxRes.decision.reason };
    }
    if (auxRes.error) {
      const errMsg = diagnostics.formatErrorForUser(auxRes.error, '보조 AI 선곡 실패');
      await syncMiniPlayer(errMsg);
      return { ok: false, skipped: false, message: errMsg };
    }

    return executeDecision({
      chatKey: ctx.chatKey,
      decision: auxRes.decision,
      catalog,
      turnNumber: force ? ctx.turnNumber + config.cooldownTurns + 1 : ctx.turnNumber
    });
  }

  async function handleAiOutputAsync(outputText) {
    if (unloaded) return;
    try {
      const config = await storage.getConfig();
      if (config.selectionMode === 'manual') return;

      if (config.selectionMode === 'main') {
        const decision = extractBgmTag(outputText);
        if (!decision) return;
        const ctx = await getCurrentChatContext(outputText);
        const tagSig = `${ctx.chatKey}::${ctx.messageSig}::${decision.action}:${decision.trackId}`;
        if (tagSig === lastMainTagSig) return;
        lastMainTagSig = tagSig;
        const catalog = await catalogResolver.resolveCurrentCatalog();
        await executeDecision({
          chatKey: ctx.chatKey,
          decision,
          catalog,
          turnNumber: ctx.turnNumber
        });
        return;
      }

      if (config.selectionMode === 'aux') {
        const ctx = await getCurrentChatContext(outputText);
        const chatState = await immersionGuard.getChatPlaybackState(ctx.chatKey);
        if (
          chatState.firstMsgSeeded &&
          chatState.openingSeedUserTurn > 0 &&
          ctx.userTurnCount <= chatState.openingSeedUserTurn
        ) {
          await immersionGuard.saveChatPlaybackState(ctx.chatKey, { openingSeedUserTurn: 0 });
          return;
        }
        await runAutoSelectNow({ force: false, latestOutputText: outputText });
      }
    } catch (err) {
      diagnostics.recordError('output', err, 'OUTPUT_HOOK_ERR');
      await syncMiniPlayer(diagnostics.formatErrorForUser(err, '자동 선곡 오류'));
    }
  }

  async function flushPendingOutputSelection() {
    outputSettleTimer = null;
    if (unloaded) return;
    if (turnSelectInflight) {
      if (pendingOutputRetries < 15) {
        pendingOutputRetries += 1;
        outputSettleTimer = setTimeout(() => {
          flushPendingOutputSelection().catch(() => {});
        }, 600);
      }
      return;
    }

    try {
      if (OUTPUT_SETTLE_MS > 0 && (await isHostGenerating()) && pendingOutputRetries < 15) {
        pendingOutputRetries += 1;
        outputSettleTimer = setTimeout(() => {
          flushPendingOutputSelection().catch(() => {});
        }, 900);
        return;
      }

      const ctx = await getCurrentChatContext();
      const lastMsg = ctx.messages[ctx.messages.length - 1];
      const storedCharText =
        lastMsg && lastMsg.role !== 'user' && typeof lastMsg.data === 'string' && lastMsg.data.trim()
          ? lastMsg.data
          : '';
      const candidateText = storedCharText || pendingOutputText;
      if (!candidateText || !candidateText.trim()) return;

      // 아직 <Thoughts>/<think>/<thinking> 추론 블록이 닫히지 않았거나 실제 본문이 없으면 대기
      const narrativeText = stripThinkingBlocks(candidateText);
      if ((hasUnclosedThinkingBlock(candidateText) || !narrativeText) && pendingOutputRetries < 15) {
        pendingOutputRetries += 1;
        lastObservedOutputText = candidateText;
        outputSettleTimer = setTimeout(() => {
          flushPendingOutputSelection().catch(() => {});
        }, OUTPUT_SETTLE_MS > 0 ? 1000 : 10);
        return;
      }

      // 스트리밍 완료 안정성 확인: 직전 관찰 시점보다 텍스트가 계속 변하고 있으면 1회 더 대기
      if (OUTPUT_SETTLE_MS > 0 && candidateText !== lastObservedOutputText && pendingOutputRetries < 6) {
        lastObservedOutputText = candidateText;
        pendingOutputRetries += 1;
        outputSettleTimer = setTimeout(() => {
          flushPendingOutputSelection().catch(() => {});
        }, 800);
        return;
      }

      const settledSig = `${ctx.chatKey}::${ctx.turnNumber}::${simpleTextHash(narrativeText)}`;
      if (settledSig === lastSettledTurnSig) {
        pendingOutputRetries = 0;
        return;
      }

      turnSelectInflight = true;
      pendingOutputRetries = 0;
      lastObservedOutputText = candidateText;
      try {
        await handleAiOutputAsync(candidateText);
        lastSettledTurnSig = settledSig;
      } finally {
        turnSelectInflight = false;
      }
    } catch (err) {
      diagnostics.recordError('output', err, 'OUTPUT_SETTLE_ERR');
    }
  }

  function scheduleOutputSelection(content) {
    if (unloaded) return;
    if (typeof content === 'string' && content.trim()) {
      pendingOutputText = content;
    }
    if (outputSettleTimer) {
      clearTimeout(outputSettleTimer);
      outputSettleTimer = null;
    }
    pendingOutputRetries = 0;
    if (OUTPUT_SETTLE_MS === 0) {
      Promise.resolve()
        .then(() => flushPendingOutputSelection())
        .catch(() => {});
      return;
    }
    outputSettleTimer = setTimeout(() => {
      flushPendingOutputSelection().catch(() => {});
    }, OUTPUT_SETTLE_MS);
  }

  async function flushOpeningSeed() {
    openingSeedTimer = null;
    if (unloaded || openingSeedInflight || turnSelectInflight) return;
    try {
      const config = await storage.getConfig();
      if (config.selectionMode === 'manual') return;

      const baseCtx = await getCurrentChatContext('');
      if (openingSeedDoneChats.has(baseCtx.chatKey)) return;

      const chatState = await immersionGuard.getChatPlaybackState(baseCtx.chatKey);
      if (chatState.firstMsgSeeded || chatState.locked) {
        openingSeedDoneChats.add(baseCtx.chatKey);
        return;
      }

      const rawMsgs = baseCtx.messages || [];
      const userCount = rawMsgs.filter((m) => m && m.role === 'user').length;
      const charCount = rawMsgs.filter((m) => m && m.role !== 'user').length;
      const trimmedIn = String(pendingInputText || '').trim();
      const lastData = rawMsgs.length > 0 ? String(rawMsgs[rawMsgs.length - 1]?.data || '').trim() : '';
      const effectiveUserTurn =
        trimmedIn && trimmedIn !== lastData ? userCount + 1 : Math.max(1, userCount);

      // 첫 메시지 직후 1~2턴 입력 시에만 오프닝 재생/예약 수행
      if (effectiveUserTurn > 2 || charCount > 2) return;

      const ready = await spotifyConnect.isReady();
      if (!ready) return;

      const catalog = await catalogResolver.resolveCurrentCatalog({
        charIdx: baseCtx.charIdx,
        chat: baseCtx.chat
      });
      if (!catalog.tracks || catalog.tracks.length === 0) return;

      // 1순위: 첫 메시지 번호별 고정 BGM 지정이 있으면 AI 호출 없이 즉시 재생
      const activeGreetingNum = getActiveGreetingNumber(baseCtx.chat);
      const matchedFixed = catalog.tracks
        .filter((t) => Array.isArray(t.firstMessages) && t.firstMessages.includes(activeGreetingNum))
        .sort((a, b) => Number(Boolean(b.personaMatched)) - Number(Boolean(a.personaMatched)));

      if (matchedFixed.length > 0) {
        openingSeedInflight = true;
        turnSelectInflight = true;
        try {
          const primary = matchedFixed[0];
          const queueTrackIds = matchedFixed.slice(1, 3).map((t) => t.id);
          const res = await executeDecision({
            chatKey: baseCtx.chatKey,
            decision: {
              action: 'play',
              trackId: primary.id,
              queueTrackIds,
              reason: `첫 메시지 #${activeGreetingNum} 고정 BGM`
            },
            catalog,
            turnNumber: effectiveUserTurn,
            openingSeed: true,
            openingSeedUserTurn: effectiveUserTurn,
            forceImmediate: true,
            fixedOpeningGreetingNum: activeGreetingNum
          });
          if (res && res.ok && res.executed) {
            openingSeedDoneChats.add(baseCtx.chatKey);
          }
        } finally {
          openingSeedInflight = false;
          turnSelectInflight = false;
        }
        return;
      }

      // 2순위: 고정 BGM이 없으면 기존 보조 LLM 기반 첫 메시지 오프닝 2곡 자동 예약 폴백
      if (config.selectionMode !== 'aux' || config.firstMessageAutoSeed === false) return;

      const ctx = await getCurrentChatContext('', {
        includeFirstMessage: true,
        latestInputText: trimmedIn
      });
      if (!ctx.messages || ctx.messages.length === 0) return;

      openingSeedInflight = true;
      turnSelectInflight = true;
      try {
        const auxRes = await auxSelector.selectTrack({
          chatKey: ctx.chatKey,
          messageSig: `opening:${ctx.messageSig}`,
          recentMessages: ctx.messages,
          currentTrack: null,
          recentTrackIds: chatState.recentTrackIds,
          catalogTracks: catalog.tracks,
          activePersona: catalog.activePersona,
          force: true
        });
        if (auxRes && !auxRes.error && !auxRes.skipped && auxRes.decision) {
          const res = await executeDecision({
            chatKey: ctx.chatKey,
            decision: auxRes.decision,
            catalog,
            turnNumber: ctx.turnNumber,
            openingSeed: true,
            openingSeedUserTurn: effectiveUserTurn
          });
          if (res && res.ok && res.executed) {
            openingSeedDoneChats.add(ctx.chatKey);
          }
        }
      } finally {
        openingSeedInflight = false;
        turnSelectInflight = false;
      }
    } catch (err) {
      diagnostics.recordError('input', err, 'OPENING_SEED_ERR');
    }
  }

  function scheduleOpeningSeed(content) {
    if (unloaded) return;
    if (typeof content === 'string' && content.trim()) {
      pendingInputText = content.trim();
    }
    if (openingSeedTimer) {
      clearTimeout(openingSeedTimer);
      openingSeedTimer = null;
    }
    if (OUTPUT_SETTLE_MS === 0) {
      Promise.resolve()
        .then(() => flushOpeningSeed())
        .catch(() => {});
      return;
    }
    openingSeedTimer = setTimeout(() => {
      flushOpeningSeed().catch(() => {});
    }, 150);
  }

  // RisuAI 스크립트 핸들러: display(숨김 태그 제거), input(첫 메시지 1~2턴 오프닝 2곡 즉시 예약), output(생성 완료 안정화 후 1회 선곡 트리거)
  const displayHandler = (content) => {
    try {
      return stripBgmTagsForDisplay(content);
    } catch (_err) {
      return content;
    }
  };

  const inputHandler = (content) => {
    if (typeof content === 'string' && content.trim()) {
      scheduleOpeningSeed(content);
    }
    return content;
  };

  const outputHandler = (content) => {
    if (typeof content === 'string' && content.trim()) {
      scheduleOutputSelection(content);
    }
    return content;
  };

  async function openPrimaryUi() {
    try {
      const config = await storage.getConfig();
      const conn = await spotifyAuth.getConnectionStatus();
      if (!config.onboardingCompleted && !conn.connected) {
        await onboardingWizard.open(conn.hasClientId ? 2 : 1);
      } else {
        await settingsModal.open(null, { tab: 'general' });
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error('[RisuMusic] 설정 창 열기 오류:', err);
      }
      const d = getDocument();
      if (d && d.body) {
        d.body.innerHTML = `<div style="padding:20px;background:#0E1312;color:#EAF2EE;font-family:sans-serif;min-height:100vh;">
          <h2 style="margin:0 0 8px;">RisuMusic 설정 창 열기 오류</h2>
          <p style="color:#F9C4C4;">${String(err && err.message ? err.message : err)}</p>
          <button type="button" id="rm-err-close" style="min-height:44px;padding:10px 16px;border-radius:10px;border:1px solid #2D3A36;background:#212A27;color:#EAF2EE;cursor:pointer;">닫기</button>
        </div>`;
        const btn = d.getElementById('rm-err-close');
        if (btn) btn.onclick = () => hostAdapter.hideContainer();
        await hostAdapter.showContainer('fullscreen');
      }
    }
  }

  async function refreshMenuLabel() {
    const conn = await spotifyAuth.getConnectionStatus();
    const cfg = await storage.getConfig();
    const activeTheme = resolveActiveTheme(cfg);
    const label = PLUGIN_META.displayName;
    const statusKey = conn.connected ? 'connected' : 'needed';
    const iconHtml = tagMenuIconHtml(buildThemedLogoSvg(activeTheme, 18));
    const menuSig = `${label}::${activeTheme.id}`;
    let registered = Boolean(lastMenuLabel);
    if (menuSig !== lastMenuLabel) {
      const handle = await hostAdapter.registerSetting(
        label,
        openPrimaryUi,
        iconHtml,
        'html',
        PLUGIN_META.menuId
      );
      if (handle) {
        lastMenuLabel = menuSig;
        registered = true;
        if (handle.id && !uiPartIds.includes(handle.id)) {
          uiPartIds.push(handle.id);
        }
      }
    }
    menuBadge.setStatus(statusKey, label);
    await menuBadge.sync();
    menuBadge.scheduleSync();
    return registered;
  }

  miniPlayer = createMiniPlayer({
    hostAdapter,
    storage,
    onTogglePlayPause: async () => {
      try {
        const config = await storage.getConfig();
        const ctx = await getCurrentChatContext();
        const st = await immersionGuard.getChatPlaybackState(ctx.chatKey);
        if (st.isPlaying) {
          await spotifyConnect.pause(config.preferredDeviceId || undefined);
          await immersionGuard.saveChatPlaybackState(ctx.chatKey, { isPlaying: false });
        } else if (st.currentUri) {
          await spotifyConnect.resume(config.preferredDeviceId || undefined);
          await immersionGuard.saveChatPlaybackState(ctx.chatKey, { isPlaying: true });
        } else {
          const catalog = await catalogResolver.resolveCurrentCatalog();
          if (catalog.tracks[0]) {
            await spotifyConnect.play(catalog.tracks[0], {
              deviceId: config.preferredDeviceId || undefined,
              repeat: catalog.tracks[0].repeat
            });
            const prevSt = await immersionGuard.getChatPlaybackState(ctx.chatKey);
            await immersionGuard.saveChatPlaybackState(ctx.chatKey, {
              currentTrackId: catalog.tracks[0].id,
              currentUri: catalog.tracks[0].uri,
              currentTitle: catalog.tracks[0].title,
              currentArtist: catalog.tracks[0].artist || '',
              isPlaying: true,
              lastSwitchTurn: ctx.turnNumber,
              lastQueuedTrackId: '',
              lastQueuedUri: '',
              lastQueuedTitle: '',
              recentTrackIds: pushRecentTrackId(prevSt.recentTrackIds, catalog.tracks[0].id)
            });
          } else {
            await syncMiniPlayer('재생할 곡이 없습니다. 설정에서 플레이리스트를 연결해 주세요.');
            return;
          }
        }
        await syncMiniPlayer('');
      } catch (err) {
        await syncMiniPlayer(diagnostics.formatErrorForUser(err, '재생 제어 실패'));
      }
    },
    onToggleLock: async () => {
      const ctx = await getCurrentChatContext();
      const st = await immersionGuard.getChatPlaybackState(ctx.chatKey);
      const nextLock = !st.locked;
      await immersionGuard.saveChatPlaybackState(ctx.chatKey, { locked: nextLock });
      await syncMiniPlayer(nextLock ? '현재 곡을 고정했습니다.' : '곡 고정을 해제했습니다.');
    },
    onSelectTrack: async (track) => {
      try {
        const config = await storage.getConfig();
        const ctx = await getCurrentChatContext();
        const catalog = await catalogResolver.resolveCurrentCatalog();
        const extraUris = (catalog.tracks || [])
          .filter((t) => t && t.uri && t.uri !== track.uri)
          .slice(0, Math.max(0, Math.min(4, Number(config.autoQueueCount ?? 2))))
          .map((t) => t.uri);
        const usePlaylistShuffle = Boolean(
          config.playlistShuffleContinue &&
            catalog.playbackContextUri &&
            String(catalog.playbackContextUri).startsWith('spotify:playlist:')
        );
        await spotifyConnect.play(track, {
          deviceId: config.preferredDeviceId || undefined,
          queueUris: usePlaylistShuffle ? [] : extraUris,
          contextUri: usePlaylistShuffle ? catalog.playbackContextUri : undefined,
          shuffle: usePlaylistShuffle,
          repeat: usePlaylistShuffle ? false : config.defaultRepeat !== false
        });
        const prevManualSt = await immersionGuard.getChatPlaybackState(ctx.chatKey);
        await immersionGuard.saveChatPlaybackState(ctx.chatKey, {
          currentTrackId: track.id,
          currentUri: track.uri,
          currentTitle: track.title,
          currentArtist: track.artist || '',
          isPlaying: true,
          lastSwitchTurn: ctx.turnNumber,
          lastQueuedTrackId: '',
          lastQueuedUri: '',
          lastQueuedTitle: '',
          recentTrackIds: pushRecentTrackId(prevManualSt.recentTrackIds, track.id)
        });
        await miniPlayer.showToast(track.title, track.artist || '수동 선택');
        await miniPlayer.render({ queuedCount: extraUris.length, nextQueuedTitle: '' });
        await syncMiniPlayer('');
      } catch (err) {
        if (err && err.code === 'NO_ACTIVE_DEVICE') {
          await miniPlayer.openDevicesDrawer('활성 기기가 없습니다. 아래에서 Spotify 기기를 선택해 주세요.');
        } else {
          await syncMiniPlayer(diagnostics.formatErrorForUser(err, '트랙 재생 실패'));
        }
      }
    },
    onRefreshDevices: async () => {
      try {
        return await spotifyConnect.getDevices();
      } catch (err) {
        await syncMiniPlayer(diagnostics.formatErrorForUser(err, '기기 조회 실패'));
        return [];
      }
    },
    onSelectDevice: async (dev) => {
      await storage.setConfig({
        preferredDeviceId: dev.id,
        preferredDeviceName: dev.name
      });
      try {
        await spotifyConnect.transferPlayback(dev.id, false);
      } catch (_err) {
        // 대기 중인 기기는 다음 play 시 device_id로 즉시 활성화됨
      }
      await syncMiniPlayer(`기기 선택 완료: ${dev.name}`);
    },
    onSelectLlmModel: async (providerId) => {
      await storage.setConfig({ autoSelectModel: providerId });
      await syncMiniPlayer(`AI 선곡 모델 변경: ${getProviderLabel(providerId, { short: true })}`);
    },
    onAutoSelectNow: async () => {
      await syncMiniPlayer('장면에 맞는 배경음악 분석 중...');
      const res = await runAutoSelectNow({ force: true });
      await syncMiniPlayer(res.message || '');
    },
    onOpenCreator: async () => {
      await settingsModal.open(null, { tab: 'creator' });
    },
    onOpenAdvanced: async () => {
      await settingsModal.open(null, { tab: 'advanced' });
    },
    onOpenSettings: async () => {
      await openPrimaryUi();
    }
  });

  onboardingWizard = createOnboardingWizard({
    hostAdapter,
    storage,
    spotifyAuth,
    spotifyConnect,
    diagnostics,
    getDocument,
    onAuthChanged: async () => {
      await refreshMenuLabel();
      await syncMiniPlayer('');
    },
    onComplete: async () => {
      await refreshMenuLabel();
      await syncMiniPlayer('');
      await settingsModal.open({
        type: 'ok',
        message: '초기 설정이 완료되었습니다. 아래에서 플레이리스트 연결 및 자동 선곡을 제어할 수 있습니다.'
      });
    },
    onOpenChange: (isOpen) => {
      if (!isOpen && !unloaded) menuBadge.scheduleSync();
    }
  });

  settingsModal = createSettingsModal({
    hostAdapter,
    storage,
    spotifyAuth,
    spotifyConnect,
    catalogResolver,
    diagnostics,
    getDocument,
    onAuthChanged: async () => {
      await refreshMenuLabel();
      await syncMiniPlayer('');
    },
    onConfigChanged: async () => {
      await refreshMenuLabel();
      await syncMiniPlayer('');
    },
    onRunAutoSelect: runAutoSelectNow,
    onOpenWizard: async (step) => {
      await onboardingWizard.open(step || 1);
    },
    onRequestPermissions: async ({ forceHide = true } = {}) => {
      const currentCfg = await storage.getConfig();
      return hostAdapter.requestAllPermissions('권한 4종 사전 확인', {
        requireDbWrite: false,
        forceHide,
        registerHandlers: true,
        registerScriptHandlers: ensureScriptHandlers,
        hostOverride: currentCfg.hostOverride
      });
    },
    onOpenChange: (isOpen) => {
      if (!isOpen && !unloaded) menuBadge.scheduleSync();
    }
  });

  if (typeof hostAdapter.setContainerLifecycle === 'function') {
    hostAdapter.setContainerLifecycle({
      isContainerOpen: isPluginModalOpen,
      isUnloaded: () => unloaded
    });
  }

  const settingRegistered = await refreshMenuLabel();
  const cfgInit = await storage.getConfig();
  const initPerms =
    typeof hostAdapter.requestAllPermissions === 'function'
      ? await hostAdapter.requestAllPermissions('초기 설치 · 업데이트 권한 확인', {
          requireDbWrite: false,
          registerHandlers: true,
          registerScriptHandlers: ensureScriptHandlers,
          hostOverride: cfgInit.hostOverride
        })
      : null;
  await ensureScriptHandlers();
  await hostAdapter.addRisuChatListener('input', async (ev) => {
    const txt = typeof ev === 'string' ? ev : ev && typeof ev.data === 'string' ? ev.data : '';
    scheduleOpeningSeed(txt);
  });
  await hostAdapter.addRisuChatListener('output', async () => {
    const ctx = await getCurrentChatContext();
    const lastMsg = ctx.messages[ctx.messages.length - 1];
    if (lastMsg && lastMsg.role !== 'user' && lastMsg.data) {
      scheduleOutputSelection(String(lastMsg.data));
    }
  });

  // 초기 미니 플레이어 마운트 & RisuAI 설정창 열림 감지 (ARCHEIA Zero-Flicker 패턴 · 얕은 옵저버)
  const initialCoord = await getCurrentChatCoord();
  lastCharIdx = initialCoord.charIdx;
  lastChatKey = initialCoord.chatKey;
  await syncMiniPlayer('');
  try {
    const rootDoc = await hostAdapter.getRootDocument();
    const bodyEl = rootDoc ? await rootDoc.querySelector('body') : null;
    if (bodyEl) {
      rootObserver = await hostAdapter.createMutationObserver(() => {
        if (unloaded || isPluginModalOpen() || (miniPlayer && (miniPlayer.isMutatingDom() || miniPlayer.isDragging()))) {
          return;
        }
        menuBadge.scheduleSync();
        if (observerTimer) clearTimeout(observerTimer);
        observerTimer = setTimeout(() => {
          if (!unloaded && !isPluginModalOpen() && miniPlayer && !miniPlayer.isDragging()) {
            miniPlayer.refreshSettingsVisibility({ checkDockAttr: true }).catch(() => {});
          }
        }, 120);
      });
      if (rootObserver && typeof rootObserver.observe === 'function') {
        await rootObserver.observe(bodyEl, {
          childList: true,
          attributes: true,
          attributeFilter: ['x-dock-hide']
        });
        hasBodyObserver = true;
      }
    }
  } catch (_err) {
    // ignore
  }

  // 채팅방 전환 감지 (경량 4초 간격 · 좌표 전용 IPC · 모달/백그라운드 탭 시 0 IPC 일시정지)
  if (!options.disablePolling && typeof setInterval === 'function') {
    pollTimer = setInterval(async () => {
      if (unloaded || isPluginModalOpen()) return;
      const d = getDocument();
      if (d && d.hidden) return;
      try {
        const coord = await getCurrentChatCoord();
        if (coord.charIdx !== lastCharIdx) {
          lastCharIdx = coord.charIdx;
          if (typeof catalogResolver.invalidateTier1Cache === 'function') {
            catalogResolver.invalidateTier1Cache();
          }
        }
        if (coord.chatKey !== lastChatKey) {
          lastChatKey = coord.chatKey;
          const config = await storage.getConfig();
          if (config.autoResumeOnChatSwitch) {
            const st = await immersionGuard.getChatPlaybackState(coord.chatKey);
            if (st.currentUri && (await spotifyConnect.isReady())) {
              await spotifyConnect.play(st.currentUri, {
                deviceId: config.preferredDeviceId || undefined,
                repeat: config.defaultRepeat
              }).catch(() => {});
            }
          }
          await syncMiniPlayer('');
        } else if (miniPlayer && !miniPlayer.isDragging()) {
          await miniPlayer.refreshSettingsVisibility({ checkDockAttr: !hasBodyObserver });
          if (miniPlayer.isHostSettingsVisible()) {
            menuBadge.sync().catch(() => {});
          } else {
            const cfgForMenu = await storage.getConfig();
            if (!cfgForMenu.showMiniPlayer) {
              menuBadge.sync().catch(() => {});
            }
          }
        }
      } catch (_err) {
        // ignore
      }
    }, 4000);
  }

  const doc = getDocument();
  const onKeyDown = async (ev) => {
    if (ev && String(ev.key || '').toLowerCase() === 'escape') {
      if (settingsModal && typeof settingsModal.isChangelogOpen === 'function' && settingsModal.isChangelogOpen()) {
        await settingsModal.closeChangelog();
      } else if (settingsModal && typeof settingsModal.isOpen === 'function' && settingsModal.isOpen()) {
        await settingsModal.close();
      } else if (onboardingWizard && typeof onboardingWizard.isOpen === 'function' && onboardingWizard.isOpen()) {
        await onboardingWizard.close();
      } else {
        await hostAdapter.hideContainer();
      }
    }
  };
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', onKeyDown);
  }

  async function cleanup() {
    unloaded = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (observerTimer) {
      clearTimeout(observerTimer);
      observerTimer = null;
    }
    if (outputSettleTimer) {
      clearTimeout(outputSettleTimer);
      outputSettleTimer = null;
    }
    if (openingSeedTimer) {
      clearTimeout(openingSeedTimer);
      openingSeedTimer = null;
    }
    pendingOutputText = '';
    pendingInputText = '';
    lastObservedOutputText = '';
    pendingOutputRetries = 0;
    if (rootObserver && typeof rootObserver.disconnect === 'function') {
      try {
        await rootObserver.disconnect();
      } catch (_err) {
        // ignore
      }
      rootObserver = null;
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      try {
        doc.removeEventListener('keydown', onKeyDown);
      } catch (_err) {
        // ignore
      }
    }
    await hostAdapter.removeRisuScriptHandler('display', displayHandler);
    await hostAdapter.removeRisuScriptHandler('input', inputHandler);
    await hostAdapter.removeRisuScriptHandler('output', outputHandler);
    scriptHandlersRegistered = false;
    if (typeof hostAdapter.resetPermissionCache === 'function') {
      hostAdapter.resetPermissionCache();
    }
    if (miniPlayer) await miniPlayer.destroy();
    await menuBadge.destroy();
    await hostAdapter.hideContainer();
    for (const id of uiPartIds) {
      await hostAdapter.unregisterUIPart(id);
    }
  }

  await hostAdapter.registerUnload(cleanup);

  const cfg = await storage.getConfig();
  const hostInfo = await hostAdapter.detectHost(cfg.hostOverride);
  diagnostics.record('INFO', {
    code: 'INIT_OK',
    source: 'bootstrap',
    message: `플러그인 초기화 완료 (v${PLUGIN_META.version}, 호스트: ${hostInfo.label})`
  });
  hostAdapter.logDebug(cfg.debugLogging, '초기화 완료', {
    version: PLUGIN_META.version,
    host: hostInfo.effectiveHost,
    settingRegistered
  });

  return {
    ok: true,
    meta: PLUGIN_META,
    settingRegistered,
    initPerms,
    autoCallbackCompleted,
    diagnostics,
    hostAdapter,
    storage,
    catalogResolver,
    immersionGuard,
    auxSelector,
    spotifyAuth,
    spotifyConnect,
    onboardingWizard,
    settingsModal,
    miniPlayer,
    displayHandler,
    inputHandler,
    outputHandler,
    runAutoSelectNow,
    syncMiniPlayer,
    openPrimaryUi,
    refreshMenuLabel,
    cleanup
  };
}

module.exports = {
  bootstrap
};
