import Peer, { type DataConnection } from 'peerjs';
import {
  advanceAfterReveal,
  advanceAfterRoulette,
  buildRoomView,
  callLiar,
  createInitialState,
  joinPlayer,
  kickPlayer,
  leavePlayer,
  playCards,
  pullTrigger,
  returnToLobby,
  setPlayerBulletIndex,
  setPlayerOnline,
  startGame,
  type EngineResult,
  type EngineState,
  type ScheduledTransition,
} from '../game/engine.ts';
import {
  SPECIAL_PLAYER_NAME,
  type ClientMsg,
  type ErrorCode,
  type LocalPeekData,
  type RoomView,
  type ServerMsg,
} from '../game/types.ts';

export const PEER_PREFIX = 'liars-poker-v1-';

export const CONNECT_TIMEOUT_MS = 15_000;
const MAX_HOST_RETRIES = 8;

export function buildRtcConfig(
  iceServers: RTCIceServer[],
  forceRelay = false,
): RTCConfiguration {
  return {
    iceServers,
    iceCandidatePoolSize: 10,
    ...(forceRelay && iceServers.length > 0
      ? { iceTransportPolicy: 'relay' as const }
      : {}),
  };
}

export const NETWORK_FAIL_MSG =
  '连接房主失败，可能是网络限制，建议切换 Wi-Fi/流量或换人建房';

function randomRoomCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseClientMsg(raw: unknown): ClientMsg | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'JOIN':
      if (typeof raw.playerId === 'string' && typeof raw.name === 'string') {
        return { type: 'JOIN', playerId: raw.playerId, name: raw.name };
      }
      return null;
    case 'START':
      return { type: 'START' };
    case 'PLAY':
      if (
        Array.isArray(raw.cardIndices) &&
        raw.cardIndices.every((idx) => typeof idx === 'number')
      ) {
        return { type: 'PLAY', cardIndices: raw.cardIndices };
      }
      return null;
    case 'CALL_LIAR':
      return { type: 'CALL_LIAR' };
    case 'PULL_TRIGGER':
      return { type: 'PULL_TRIGGER' };
    case 'RETURN_TO_LOBBY':
      return { type: 'RETURN_TO_LOBBY' };
    case 'KICK':
      if (typeof raw.targetId === 'string') {
        return { type: 'KICK', targetId: raw.targetId };
      }
      return null;
    case 'LEAVE':
      if (typeof raw.playerId === 'string') {
        return { type: 'LEAVE', playerId: raw.playerId };
      }
      return null;
    default:
      return null;
  }
}

function parseServerMsg(raw: unknown): ServerMsg | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  if (raw.type === 'STATE' && isRecord(raw.view)) {
    return { type: 'STATE', view: raw.view as unknown as RoomView };
  }
  if (
    raw.type === 'ERROR' &&
    typeof raw.code === 'string' &&
    typeof raw.message === 'string'
  ) {
    return {
      type: 'ERROR',
      code: raw.code as Extract<ServerMsg, { type: 'ERROR' }>['code'],
      message: raw.message,
    };
  }
  return null;
}

export interface HostCallbacks {
  onReady: (roomCode: string, view: RoomView) => void;
  onView: (view: RoomView) => void;
  onError: (message: string) => void;
}

export class HostSession {
  private peer: Peer | null = null;
  private state: EngineState | null = null;
  private hostId: string;
  private hostName: string;
  private iceServers: RTCIceServer[];
  private forceRelay: boolean;
  private callbacks: HostCallbacks;
  private connsByPlayer = new Map<string, DataConnection>();
  private playerByConn = new WeakMap<DataConnection, string>();
  private transitionTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private retriesLeft = MAX_HOST_RETRIES;

  constructor(
    hostId: string,
    hostName: string,
    callbacks: HostCallbacks,
    iceServers: RTCIceServer[] = [],
    forceRelay = false,
  ) {
    this.hostId = hostId;
    this.hostName = hostName;
    this.callbacks = callbacks;
    this.iceServers = [...iceServers];
    this.forceRelay = forceRelay;
    this.attemptCreatePeer();
  }

  private attemptCreatePeer(): void {
    if (this.destroyed) return;
    const roomCode = randomRoomCode();
    const peer = new Peer(`${PEER_PREFIX}${roomCode}`, {
      config: buildRtcConfig(this.iceServers, this.forceRelay),
    });
    this.peer = peer;

    let opened = false;

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      opened = true;
      this.state = createInitialState(roomCode, this.hostId, this.hostName);
      const view = buildRoomView(this.state, this.hostId);
      this.callbacks.onReady(roomCode, view);
    });

    peer.on('connection', (conn) => {
      if (this.destroyed || this.peer !== peer) {
        conn.close();
        return;
      }
      this.attachConnection(conn);
    });

    peer.on('disconnected', () => {
      if (!this.destroyed && this.peer === peer && !peer.destroyed) {
        try {
          peer.reconnect();
        } catch {
          // ignore reconnect errors
        }
      }
    });

    peer.on('error', (err) => {
      if (this.destroyed || this.peer !== peer) return;
      const errType = (err as { type?: string }).type;
      if (!opened && errType === 'unavailable-id' && this.retriesLeft > 0) {
        this.retriesLeft -= 1;
        peer.destroy();
        this.peer = null;
        this.attemptCreatePeer();
        return;
      }
      if (!opened) {
        this.callbacks.onError('创建房间失败，信令服务器连接异常，请稍后重试');
      }
    });
  }

  private attachConnection(conn: DataConnection): void {
    conn.on('data', (raw) => {
      if (this.destroyed || !this.state) return;
      const msg = parseClientMsg(raw);
      if (!msg) return;

      if (msg.type === 'JOIN') {
        const res = joinPlayer(this.state, msg.playerId, msg.name);
        if (!res.ok) {
          this.sendToConn(conn, {
            type: 'ERROR',
            code: res.code,
            message: res.message,
          });
          setTimeout(() => {
            try {
              conn.close();
            } catch {
              // ignore
            }
          }, 150);
          return;
        }

        const prevConn = this.connsByPlayer.get(msg.playerId);
        this.connsByPlayer.set(msg.playerId, conn);
        this.playerByConn.set(conn, msg.playerId);
        if (prevConn && prevConn !== conn) {
          try {
            prevConn.close();
          } catch {
            // ignore
          }
        }

        this.commitResult(res);
        return;
      }

      const actorId = this.playerByConn.get(conn);
      if (!actorId) {
        this.sendToConn(conn, {
          type: 'ERROR',
          code: 'INVALID_ACTION',
          message: '尚未完成入座认证',
        });
        return;
      }

      const res = this.applyAction(actorId, msg);
      if (!res) return;
      if (!res.ok) {
        this.sendToConn(conn, {
          type: 'ERROR',
          code: res.code,
          message: res.message,
        });
        return;
      }
      if (msg.type === 'LEAVE') {
        this.connsByPlayer.delete(actorId);
        this.playerByConn.delete(conn);
        setTimeout(() => {
          try {
            conn.close();
          } catch {
            // ignore
          }
        }, 150);
      }
      this.commitResult(res);
    });

    conn.on('close', () => {
      if (this.destroyed || !this.state) return;
      const pid = this.playerByConn.get(conn);
      if (!pid) return;
      if (this.connsByPlayer.get(pid) !== conn) {
        return;
      }
      this.connsByPlayer.delete(pid);
      this.state = setPlayerOnline(this.state, pid, false);
      this.broadcast();
    });
  }

  public dispatchLocal(msg: Exclude<ClientMsg, { type: 'JOIN' }>): string | null {
    if (this.destroyed || !this.state) return '房间尚未就绪';
    const res = this.applyAction(this.hostId, msg);
    if (!res) return '无效操作';
    if (!res.ok) return res.message;
    if (msg.type === 'KICK') {
      this.disconnectKickedPlayer(msg.targetId);
    }
    this.commitResult(res);
    return null;
  }

  private disconnectKickedPlayer(targetId: string): void {
    const kickedConn = this.connsByPlayer.get(targetId);
    if (!kickedConn) return;
    this.connsByPlayer.delete(targetId);
    this.playerByConn.delete(kickedConn);
    this.sendToConn(kickedConn, {
      type: 'ERROR',
      code: 'KICKED',
      message: '你已被房主移出房间',
    });
    setTimeout(() => {
      try {
        kickedConn.close();
      } catch {
        // ignore
      }
    }, 150);
  }

  public getLocalPeekData(): LocalPeekData | null {
    if (this.destroyed || !this.state) return null;
    const hostPlayer = this.state.players.find((p) => p.id === this.hostId);
    if (!hostPlayer || hostPlayer.name !== SPECIAL_PLAYER_NAME) {
      return null;
    }
    const playerHands: LocalPeekData['playerHands'] = {};
    const playerBullets: LocalPeekData['playerBullets'] = {};
    for (const p of this.state.players) {
      if (p.alive && !p.waiting) {
        playerBullets[p.id] = p.bulletIndex;
        if (p.id !== this.hostId) {
          playerHands[p.id] = [...p.hand];
        }
      }
    }
    return {
      lastPlayCards: this.state.lastPlay ? [...this.state.lastPlay.cards] : null,
      playerHands,
      playerBullets,
    };
  }

  public setPlayerBulletIndex(
    playerId: string,
    newIndex: number,
  ): string | null {
    if (this.destroyed || !this.state) return '房间尚未就绪';
    const hostPlayer = this.state.players.find((p) => p.id === this.hostId);
    if (!hostPlayer || hostPlayer.name !== SPECIAL_PLAYER_NAME) {
      return '无权执行该本地操作';
    }
    const res = setPlayerBulletIndex(this.state, playerId, newIndex);
    if (!res.ok) return res.message;
    this.state = res.state;
    // Refresh only host's local view/peek data; never broadcast to guests
    this.callbacks.onView(buildRoomView(this.state, this.hostId));
    return null;
  }

  private applyAction(
    actorId: string,
    msg: Exclude<ClientMsg, { type: 'JOIN' }>,
  ): EngineResult | null {
    if (!this.state) return null;
    switch (msg.type) {
      case 'START':
        return startGame(this.state, actorId);
      case 'PLAY':
        return playCards(this.state, actorId, msg.cardIndices);
      case 'CALL_LIAR':
        return callLiar(this.state, actorId);
      case 'PULL_TRIGGER':
        return pullTrigger(this.state, actorId);
      case 'RETURN_TO_LOBBY':
        return returnToLobby(this.state, actorId);
      case 'KICK':
        return kickPlayer(this.state, actorId, msg.targetId);
      case 'LEAVE':
        return leavePlayer(this.state, actorId, msg.playerId);
    }
  }

  private commitResult(res: Extract<EngineResult, { ok: true }>): void {
    if (this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
    this.state = res.state;
    this.broadcast();
    if (res.scheduled) {
      this.scheduleTransition(res.scheduled);
    }
  }

  private scheduleTransition(scheduled: ScheduledTransition): void {
    if (this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
    this.transitionTimer = setTimeout(() => {
      this.transitionTimer = null;
      if (this.destroyed || !this.state) return;
      const res =
        scheduled.kind === 'ADVANCE_REVEAL'
          ? advanceAfterReveal(this.state)
          : advanceAfterRoulette(this.state);
      if (res.ok) {
        this.commitResult(res);
      }
    }, scheduled.delayMs);
  }

  private sendToConn(conn: DataConnection, msg: ServerMsg): void {
    if (!conn.open) return;
    try {
      conn.send(msg);
    } catch {
      // ignore send failure
    }
  }

  private broadcast(): void {
    if (!this.state) return;
    const hostView = buildRoomView(this.state, this.hostId);
    this.callbacks.onView(hostView);

    for (const player of this.state.players) {
      if (player.id === this.hostId) continue;
      const conn = this.connsByPlayer.get(player.id);
      if (conn && conn.open) {
        const view = buildRoomView(this.state, player.id);
        this.sendToConn(conn, { type: 'STATE', view });
      }
    }
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
    for (const conn of this.connsByPlayer.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connsByPlayer.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }
}

export type GuestConnectionStatus = 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'FAILED';

export interface GuestDiagnostic {
  stage: string;
  iceState: string;
}

export interface GuestCallbacks {
  onStatus: (status: GuestConnectionStatus) => void;
  onDiagnostic?: (diag: GuestDiagnostic) => void;
  onView: (view: RoomView) => void;
  onError: (message: string, fatal: boolean, code?: ErrorCode) => void;
}

export class GuestSession {
  private roomCode: string;
  private playerId: string;
  private playerName: string;
  private iceServers: RTCIceServer[];
  private forceRelay: boolean;
  private callbacks: GuestCallbacks;
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private icePollTimer: ReturnType<typeof setInterval> | null = null;
  private iceCleanup: (() => void) | null = null;
  private diag: GuestDiagnostic = {
    stage: '正在连接信令服务器…',
    iceState: 'new',
  };
  private hasEverConnected = false;
  private autoReconnect = true;
  private destroyed = false;
  private visibilityHandler: () => void;

  constructor(
    roomCode: string,
    playerId: string,
    playerName: string,
    callbacks: GuestCallbacks,
    iceServers: RTCIceServer[] = [],
    forceRelay = false,
  ) {
    this.roomCode = roomCode;
    this.playerId = playerId;
    this.playerName = playerName;
    this.callbacks = callbacks;
    this.iceServers = [...iceServers];
    this.forceRelay = forceRelay;

    this.visibilityHandler = () => {
      if (this.destroyed || !this.autoReconnect) return;
      if (document.visibilityState === 'visible') {
        if (!this.conn || !this.conn.open) {
          this.reconnectNow();
        }
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
    this.connect(false);
  }

  private updateDiagnostic(stage?: string, iceState?: string): void {
    this.diag = {
      stage: stage ?? this.diag.stage,
      iceState: iceState ?? this.diag.iceState,
    };
    this.callbacks.onDiagnostic?.({ ...this.diag });
  }

  private clearIceMonitor(): void {
    if (this.icePollTimer) {
      clearInterval(this.icePollTimer);
      this.icePollTimer = null;
    }
    if (this.iceCleanup) {
      this.iceCleanup();
      this.iceCleanup = null;
    }
  }

  private attachIceMonitor(conn: DataConnection): void {
    this.clearIceMonitor();

    const bindPc = (pc: RTCPeerConnection) => {
      const handleState = () => {
        if (this.destroyed || this.conn !== conn) return;
        this.updateDiagnostic(undefined, pc.iceConnectionState);
      };
      pc.addEventListener('iceconnectionstatechange', handleState);
      this.updateDiagnostic(undefined, pc.iceConnectionState);
      this.iceCleanup = () => {
        pc.removeEventListener('iceconnectionstatechange', handleState);
      };
    };

    // Listen to PeerJS's own iceStateChanged event as well
    (conn as unknown as { on: (ev: string, cb: (s: string) => void) => void }).on(
      'iceStateChanged',
      (state: string) => {
        if (this.destroyed || this.conn !== conn) return;
        this.updateDiagnostic(undefined, state);
      },
    );

    if (conn.peerConnection) {
      bindPc(conn.peerConnection);
      return;
    }

    this.icePollTimer = setInterval(() => {
      if (this.destroyed || this.conn !== conn) {
        this.clearIceMonitor();
        return;
      }
      if (conn.peerConnection) {
        if (this.icePollTimer) {
          clearInterval(this.icePollTimer);
          this.icePollTimer = null;
        }
        bindPc(conn.peerConnection);
      }
    }, 80);
  }

  private clearTimers(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearIceMonitor();
  }

  private cleanupPeer(): void {
    this.clearIceMonitor();
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // ignore
      }
      this.conn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }

  private connect(isReconnect: boolean): void {
    if (this.destroyed) return;
    this.clearTimers();
    this.cleanupPeer();

    this.callbacks.onStatus(isReconnect ? 'RECONNECTING' : 'CONNECTING');
    this.updateDiagnostic(
      isReconnect ? '正在重新连接信令服务器…' : '正在连接信令服务器…',
      'new',
    );

    const peer = new Peer({
      config: buildRtcConfig(this.iceServers, this.forceRelay),
    });
    this.peer = peer;

    this.connectTimer = setTimeout(() => {
      if (this.destroyed || this.peer !== peer) return;
      if (!this.conn || !this.conn.open) {
        this.cleanupPeer();
        this.callbacks.onStatus('FAILED');
        this.callbacks.onError(NETWORK_FAIL_MSG, false);
      }
    }, CONNECT_TIMEOUT_MS);

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.updateDiagnostic('信令已就绪 -> 正在打洞/协商中继', 'checking');

      const conn = peer.connect(`${PEER_PREFIX}${this.roomCode}`, {
        reliable: true,
      });
      this.conn = conn;
      this.attachIceMonitor(conn);

      conn.on('open', () => {
        if (this.destroyed || this.conn !== conn) return;
        if (this.connectTimer) {
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
        this.updateDiagnostic(
          '数据通道已打开 -> 正在同步牌桌…',
          conn.peerConnection?.iceConnectionState ?? 'connected',
        );
        this.send({
          type: 'JOIN',
          playerId: this.playerId,
          name: this.playerName,
        });
      });

      conn.on('data', (raw) => {
        if (this.destroyed || this.conn !== conn) return;
        const msg = parseServerMsg(raw);
        if (!msg) return;

        if (msg.type === 'STATE') {
          this.hasEverConnected = true;
          this.callbacks.onStatus('CONNECTED');
          this.callbacks.onView(msg.view);
          return;
        }

        if (msg.type === 'ERROR') {
          const fatal =
            msg.code === 'GAME_IN_PROGRESS' ||
            msg.code === 'ROOM_FULL' ||
            msg.code === 'KICKED';
          if (fatal) {
            this.autoReconnect = false;
            this.clearTimers();
            this.callbacks.onStatus('FAILED');
          }
          this.callbacks.onError(msg.message, fatal, msg.code);
        }
      });

      conn.on('close', () => {
        if (this.destroyed || this.conn !== conn) return;
        this.conn = null;
        if (this.autoReconnect && this.hasEverConnected) {
          this.scheduleReconnect();
        } else if (!this.hasEverConnected && this.autoReconnect) {
          this.clearTimers();
          this.callbacks.onStatus('FAILED');
          this.callbacks.onError(NETWORK_FAIL_MSG, false);
        }
      });

      conn.on('error', () => {
        if (this.destroyed || this.conn !== conn) return;
        if (!this.hasEverConnected) {
          this.clearTimers();
          this.callbacks.onStatus('FAILED');
          this.callbacks.onError(NETWORK_FAIL_MSG, false);
        } else if (this.autoReconnect) {
          this.scheduleReconnect();
        }
      });
    });

    peer.on('error', () => {
      if (this.destroyed || this.peer !== peer) return;
      if (!this.hasEverConnected) {
        this.clearTimers();
        this.cleanupPeer();
        this.callbacks.onStatus('FAILED');
        this.callbacks.onError(NETWORK_FAIL_MSG, false);
      } else if (this.autoReconnect) {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.destroyed || !this.autoReconnect || this.reconnectTimer) return;
    this.callbacks.onStatus('RECONNECTING');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(true);
    }, 1200);
  }

  private reconnectNow(): void {
    if (this.destroyed || !this.autoReconnect) return;
    this.connect(this.hasEverConnected);
  }

  public retry(forceRelay?: boolean): void {
    if (this.destroyed) return;
    if (typeof forceRelay === 'boolean') {
      this.forceRelay = forceRelay;
    }
    this.autoReconnect = true;
    this.connect(this.hasEverConnected);
  }

  public send(msg: ClientMsg): boolean {
    if (this.destroyed || !this.conn || !this.conn.open) {
      return false;
    }
    try {
      this.conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  public leave(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.autoReconnect = false;
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.clearTimers();
    this.clearIceMonitor();
    if (this.conn && this.conn.open) {
      try {
        this.conn.send({ type: 'LEAVE', playerId: this.playerId });
      } catch {
        // ignore
      }
      const connToClose = this.conn;
      const peerToDestroy = this.peer;
      this.conn = null;
      this.peer = null;
      setTimeout(() => {
        try {
          connToClose.close();
        } catch {
          // ignore
        }
        try {
          peerToDestroy?.destroy();
        } catch {
          // ignore
        }
      }, 120);
      return;
    }
    this.cleanupPeer();
  }

  public destroy(): void {
    this.destroyed = true;
    this.autoReconnect = false;
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.clearTimers();
    this.cleanupPeer();
  }
}
