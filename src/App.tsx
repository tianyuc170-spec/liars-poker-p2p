import React, { useCallback, useEffect, useRef, useState } from 'react';
import { soundManager } from './audio.ts';
import { GameTable } from './components/GameTable.tsx';
import { HomeScreen } from './components/HomeScreen.tsx';
import { LobbyScreen } from './components/LobbyScreen.tsx';
import {
  SPECIAL_PLAYER_NAME,
  type LocalPeekData,
  type RoomView,
} from './game/types.ts';
import { useWakeLock } from './hooks/useWakeLock.ts';
import {
  buildInviteUrl,
  clearGuestSessionRoom,
  consumeInitialInvite,
  getGuestSessionRoom,
  getPlayerId,
  getSavedName,
  saveGuestSessionRoom,
  saveName,
  syncRoomQueryParam,
} from './net/identity.ts';
import {
  GuestSession,
  HostSession,
  type GuestConnectionStatus,
  type GuestDiagnostic,
} from './net/p2p.ts';
import {
  clearHostTurnServers,
  loadHostTurnServers,
  parseIceServersJson,
  resolveGuestIceServers,
  resolveHostIceConfig,
  saveHostTurnServers,
} from './net/relay.ts';

type Role = 'none' | 'host' | 'guest';

const INITIAL_INVITE = consumeInitialInvite();

export const App: React.FC = () => {
  const [playerId] = useState<string>(() => getPlayerId());
  const [name, setName] = useState<string>(() => {
    const saved = getSavedName(playerId);
    if (saved) return saved;
    const suffix = playerId.slice(-3).toUpperCase();
    return `酒客${suffix}`;
  });
  const [roomCodeInput, setRoomCodeInput] = useState<string>(
    () => INITIAL_INVITE.roomCode,
  );

  const [hostTurnServers, setHostTurnServers] = useState<RTCIceServer[] | null>(
    () => loadHostTurnServers(),
  );
  const [hostRelayEnabled, setHostRelayEnabled] = useState<boolean>(false);
  const [hostForceRelay, setHostForceRelay] = useState<boolean>(false);

  const [role, setRole] = useState<Role>('none');
  const [view, setView] = useState<RoomView | null>(null);
  const [isRelayRoom, setIsRelayRoom] = useState<boolean>(false);
  const [busyText, setBusyText] = useState<'CREATING' | 'JOINING' | null>(null);
  const [guestStatus, setGuestStatus] =
    useState<GuestConnectionStatus>('CONNECTING');
  const [guestDiag, setGuestDiag] = useState<GuestDiagnostic | null>(null);
  const [guestForceRelay, setGuestForceRelay] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [muted, setMuted] = useState<boolean>(() => soundManager.isMuted());
  const [bangFx, setBangFx] = useState(false);
  const [localPeek, setLocalPeek] = useState<LocalPeekData | null>(null);
  const [peekEnabled, setPeekEnabled] = useState<boolean>(false);

  const hostRef = useRef<HostSession | null>(null);
  const guestRef = useRef<GuestSession | null>(null);
  const lanFromUrlRef = useRef<boolean>(INITIAL_INVITE.lanFromUrl);
  const lastSfxSeqRef = useRef<number>(0);
  const bangTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearUrlLanFlag = useCallback(() => {
    lanFromUrlRef.current = false;
  }, []);

  // Keep screen awake while in a room
  useWakeLock(view !== null);

  // Unlock Web Audio on first user interaction (iOS Safari compatible)
  useEffect(() => {
    const unlock = () => soundManager.unlock();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Host beforeunload guard once game has started
  useEffect(() => {
    if (role !== 'host' || !view || view.phase === 'LOBBY') return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [role, view?.phase]);

  // Play SFX & trigger gunshot shake/flash exactly once per seq
  useEffect(() => {
    const sfx = view?.sfx;
    if (!sfx || sfx.seq <= lastSfxSeqRef.current) return;
    lastSfxSeqRef.current = sfx.seq;
    soundManager.play(sfx.type);

    if (sfx.type === 'BANG') {
      setBangFx(true);
      if (bangTimerRef.current) clearTimeout(bangTimerRef.current);
      bangTimerRef.current = setTimeout(() => {
        setBangFx(false);
        bangTimerRef.current = null;
      }, 650);
    }
  }, [view?.sfx]);

  const teardownSessions = useCallback(() => {
    hostRef.current?.destroy();
    hostRef.current = null;
    guestRef.current?.destroy();
    guestRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      teardownSessions();
      if (bangTimerRef.current) clearTimeout(bangTimerRef.current);
    };
  }, [teardownSessions]);

  const handleNameChange = (val: string) => {
    setName(val);
    saveName(playerId, val);
  };

  const handleRoomCodeChange = (val: string) => {
    const clean = val.replace(/\D/g, '').slice(0, 4);
    if (clean !== INITIAL_INVITE.roomCode) {
      clearUrlLanFlag();
    }
    setRoomCodeInput(clean);
  };

  const handleSaveHostTurnJson = (
    raw: string,
  ): { ok: boolean; message: string } => {
    const parsed = parseIceServersJson(raw);
    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }
    saveHostTurnServers(parsed.servers);
    setHostTurnServers(parsed.servers);
    return {
      ok: true,
      message: `校验通过，已保存 ${parsed.servers.length} 条 ICE 配置到本机`,
    };
  };

  const handleClearHostTurn = () => {
    clearHostTurnServers();
    setHostTurnServers(null);
  };

  const handleCreateRoom = () => {
    soundManager.unlock();
    saveName(playerId, name);
    teardownSessions();
    clearGuestSessionRoom(playerId);
    clearUrlLanFlag();

    const ownTurn = loadHostTurnServers();
    setHostTurnServers(ownTurn);
    const { isRelayMode, iceServers } = resolveHostIceConfig(
      hostRelayEnabled,
      ownTurn,
    );

    setIsRelayRoom(isRelayMode);
    setErrorText(null);
    setCanRetry(false);
    setGuestDiag(null);
    setLocalPeek(null);
    setPeekEnabled(false);
    setBusyText('CREATING');
    setRole('host');

    hostRef.current = new HostSession(
      playerId,
      name,
      {
        onReady: (roomCode, initialView) => {
          setBusyText(null);
          setView(initialView);
          setLocalPeek(hostRef.current?.getLocalPeekData() ?? null);
          syncRoomQueryParam(roomCode, !isRelayMode);
        },
        onView: (nextView) => {
          setView(nextView);
          setLocalPeek(hostRef.current?.getLocalPeekData() ?? null);
          if (nextView.phase === 'LOBBY') {
            setPeekEnabled(false);
          }
        },
        onError: (msg) => {
          setBusyText(null);
          setRole('none');
          setErrorText(msg);
        },
      },
      iceServers,
      isRelayMode && hostForceRelay,
    );
  };

  const connectAsGuest = useCallback(
    (code: string, displayName: string, relayOverride?: boolean) => {
      const ownTurn = loadHostTurnServers();
      const hasOwnTurn = Boolean(ownTurn && ownTurn.length > 0);
      const requestedRelay =
        typeof relayOverride === 'boolean' ? relayOverride : guestForceRelay;
      const effectiveForceRelay =
        !lanFromUrlRef.current && hasOwnTurn && requestedRelay;

      teardownSessions();

      const guestIceServers = resolveGuestIceServers(
        lanFromUrlRef.current,
        ownTurn,
      );
      const isCrossNet = guestIceServers.length > 0;

      setIsRelayRoom(isCrossNet);
      setErrorText(null);
      setCanRetry(false);
      setLocalPeek(null);
      setPeekEnabled(false);
      setGuestDiag({ stage: '正在连接信令服务器…', iceState: 'new' });
      setBusyText('JOINING');
      setRole('guest');
      setRoomCodeInput(code);

      guestRef.current = new GuestSession(
        code,
        playerId,
        displayName,
        {
          onStatus: (status) => {
            setGuestStatus(status);
            if (status === 'CONNECTED') {
              setBusyText(null);
              setErrorText(null);
              setCanRetry(false);
              saveGuestSessionRoom(playerId, code);
              syncRoomQueryParam(code, !isCrossNet);
            }
          },
          onDiagnostic: (diag) => {
            setGuestDiag(diag);
          },
          onView: (nextView) => {
            setView(nextView);
          },
          onError: (msg, fatal, errCode) => {
            setBusyText(null);
            setErrorText(msg);
            setCanRetry(!fatal);
            if (fatal) {
              clearGuestSessionRoom(playerId);
            }
            if (errCode === 'KICKED') {
              guestRef.current?.destroy();
              guestRef.current = null;
              clearUrlLanFlag();
              syncRoomQueryParam(null);
              setRole('none');
              setView(null);
              setIsRelayRoom(false);
              setGuestDiag(null);
            }
          },
        },
        guestIceServers,
        effectiveForceRelay,
      );
    },
    [guestForceRelay, playerId, teardownSessions],
  );

  // Auto-rejoin previous room after accidental guest page refresh
  useEffect(() => {
    const savedRoom = getGuestSessionRoom(playerId);
    const urlRoom = INITIAL_INVITE.roomCode;
    const targetRoom = savedRoom || '';
    if (
      targetRoom &&
      /^\d{4}$/.test(targetRoom) &&
      (!urlRoom || urlRoom === targetRoom)
    ) {
      connectAsGuest(targetRoom, name);
    }
    // Run only once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleJoinRoom = () => {
    soundManager.unlock();
    const cleanCode = roomCodeInput.replace(/\D/g, '').slice(0, 4);
    if (cleanCode.length !== 4) {
      setErrorText('请输入 4 位数字房间号');
      return;
    }
    saveName(playerId, name);
    connectAsGuest(cleanCode, name);
  };

  const handleRetry = () => {
    soundManager.unlock();
    setErrorText(null);
    if (guestRef.current) {
      const ownTurn = loadHostTurnServers();
      const canForceRelay =
        isRelayRoom && Boolean(ownTurn && ownTurn.length > 0) && guestForceRelay;
      setBusyText('JOINING');
      guestRef.current.retry(canForceRelay);
    } else {
      handleJoinRoom();
    }
  };

  const handleLeave = () => {
    if (role === 'guest' && guestRef.current) {
      guestRef.current.leave();
      guestRef.current = null;
    }
    teardownSessions();
    clearGuestSessionRoom(playerId);
    clearUrlLanFlag();
    syncRoomQueryParam(null);
    setRole('none');
    setView(null);
    setLocalPeek(null);
    setPeekEnabled(false);
    setIsRelayRoom(false);
    setBusyText(null);
    setGuestDiag(null);
    setErrorText(null);
    setCanRetry(false);
  };

  const dispatchAction = (
    msg:
      | { type: 'START' }
      | { type: 'PLAY'; cardIndices: number[] }
      | { type: 'CALL_LIAR' }
      | { type: 'PULL_TRIGGER' }
      | { type: 'RETURN_TO_LOBBY' }
      | { type: 'KICK'; targetId: string },
  ) => {
    soundManager.unlock();
    setErrorText(null);
    if (role === 'host' && hostRef.current) {
      const err = hostRef.current.dispatchLocal(msg);
      if (err) setErrorText(err);
    } else if (role === 'guest' && guestRef.current) {
      const sent = guestRef.current.send(msg);
      if (!sent) {
        setErrorText('连接暂时断开，正在自动重连房主…');
      }
    }
  };

  const handleSetBulletIndex = (targetPlayerId: string, newIndex: number) => {
    if (role !== 'host' || !hostRef.current) return;
    const err = hostRef.current.setPlayerBulletIndex(targetPlayerId, newIndex);
    if (err) setErrorText(err);
  };

  const toggleMute = () => {
    soundManager.unlock();
    const next = !muted;
    soundManager.setMuted(next);
    setMuted(next);
  };

  const lobbyInviteUrl = view
    ? buildInviteUrl(view.roomCode, !isRelayRoom)
    : '';

  const meInView = view?.players.find((p) => p.id === view.myId);
  const canShowPeekToggle =
    role === 'host' &&
    Boolean(view && view.phase !== 'LOBBY') &&
    meInView?.name === SPECIAL_PLAYER_NAME &&
    localPeek !== null;

  return (
    <div className={`app-viewport ${bangFx ? 'bang-shake' : ''}`}>
      {bangFx && <div className="bang-flash" />}

      {/* Persistent top-right mute toggle & subtle host tip */}
      <div className="floating-controls">
        {role === 'host' && view && (
          <span className="host-guard-tip">
            你是房主，对局中请勿刷新或切后台
          </span>
        )}
        {canShowPeekToggle && (
          <button
            type="button"
            className={`peek-dot-btn ${peekEnabled ? 'active' : ''}`}
            aria-label="辅助显示开关"
            data-testid="peek-toggle"
            onClick={() => setPeekEnabled((prev) => !prev)}
          />
        )}
        <button
          type="button"
          className="mute-btn"
          aria-label={muted ? '取消静音' : '静音'}
          title={muted ? '取消静音' : '静音'}
          onClick={toggleMute}
        >
          {muted ? '🔇' : '🔊'}
        </button>
      </div>

      {!view ? (
        <HomeScreen
          name={name}
          onNameChange={handleNameChange}
          roomCodeInput={roomCodeInput}
          onRoomCodeChange={handleRoomCodeChange}
          hostRelayEnabled={hostRelayEnabled}
          onHostRelayEnabledChange={setHostRelayEnabled}
          hasHostTurnConfig={Boolean(hostTurnServers && hostTurnServers.length > 0)}
          hostTurnCount={hostTurnServers?.length ?? 0}
          hostTurnInitialJson={
            hostTurnServers ? JSON.stringify(hostTurnServers, null, 2) : ''
          }
          onSaveHostTurnJson={handleSaveHostTurnJson}
          onClearHostTurn={handleClearHostTurn}
          hostForceRelay={hostForceRelay}
          onHostForceRelayChange={setHostForceRelay}
          guestForceRelay={guestForceRelay}
          onGuestForceRelayChange={setGuestForceRelay}
          guestDiag={guestDiag}
          busyText={busyText}
          errorText={errorText}
          canRetry={canRetry}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onRetry={handleRetry}
        />
      ) : view.phase === 'LOBBY' ? (
        <LobbyScreen
          view={view}
          isHost={role === 'host'}
          isRelayRoom={isRelayRoom}
          inviteUrl={lobbyInviteUrl}
          onStartGame={() => dispatchAction({ type: 'START' })}
          onKick={(targetId) => dispatchAction({ type: 'KICK', targetId })}
          onLeave={handleLeave}
          errorText={errorText}
        />
      ) : (
        <GameTable
          view={view}
          isHost={role === 'host'}
          reconnecting={role === 'guest' && guestStatus === 'RECONNECTING'}
          errorText={errorText}
          peekData={canShowPeekToggle && peekEnabled ? localPeek : null}
          onPlayCards={(indices) =>
            dispatchAction({ type: 'PLAY', cardIndices: indices })
          }
          onCallLiar={() => dispatchAction({ type: 'CALL_LIAR' })}
          onPullTrigger={() => dispatchAction({ type: 'PULL_TRIGGER' })}
          onRematch={() => dispatchAction({ type: 'START' })}
          onReturnToLobby={() => dispatchAction({ type: 'RETURN_TO_LOBBY' })}
          onSetBulletIndex={handleSetBulletIndex}
          onLeave={handleLeave}
        />
      )}
    </div>
  );
};

export default App;
