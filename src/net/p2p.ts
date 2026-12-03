import Peer, { type DataConnection } from 'peerjs';
import {
  advanceAfterReveal,
  advanceAfterRoulette,
  buildRoomView,
  callLiar,
  createInitialState,
  joinPlayer,
  playCards,
  pullTrigger,
  setPlayerOnline,
  startGame,
  type EngineResult,
  type EngineState,
  type ScheduledTransition,
} from '../game/engine.ts';
import type { ClientMsg, RoomView, ServerMsg } from '../game/types.ts';

export const PEER_PREFIX = 'liars-poker-v1-';

export const ICE_SERVERS: RTCIceServer[] = [
  // 国内可直连 STUN
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  // Metered STUN + TURN 中继（含 TCP/443 穿透）
  {
    urls: 'stun:stun.relay.metered.ca:80',
  },
  {
    urls: 'turn:global.relay.metered.ca:80',
    username: '3158e14b3546a9fab33ea3da',
    credential: 'MT809iqRCdRi7cJK',
  },
  {
    urls: 'turn:global.relay.metered.ca:80?transport=tcp',
    username: '3158e14b3546a9fab33ea3da',
    credential: 'MT809iqRCdRi7cJK',
  },
  {
    urls: 'turn:global.relay.metered.ca:443',
    username: '3158e14b3546a9fab33ea3da',
    credential: 'MT809iqRCdRi7cJK',
  },
  {
    urls: 'turns:global.relay.metered.ca:443?transport=tcp',
    username: '3158e14b3546a9fab33ea3da',
    credential: 'MT809iqRCdRi7cJK',
  },
];

export const CONNECT_TIMEOUT_MS = 15_000;
const MAX_HOST_RETRIES = 8;

export function buildRtcConfig(forceRelay = false): RTCConfiguration {
  return {
    iceServers: ICE_SERVERS,
    iceCandidatePoolSize: 10,
    ...(forceRelay ? { iceTransportPolicy: 'relay' as const } : {}),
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
    forceRelay = false,
  ) {
    this.hostId = hostId;
    this.hostName = hostName;
    this.callbacks = callbacks;
    this.forceRelay = forceRelay;
    this.attemptCreatePeer();
  }

  private attemptCreatePeer(): void {
    if (this.destroyed) return;
    const roomCode = randomRoomCode();
    const peer = new Peer(`${PEER_PREFIX}${roomCode}`, {
      config: buildRtcConfig(this.forceRelay),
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
    this.commitResult(res);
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
    }
  }

  private commitResult(res: Extract<EngineResult, { ok: true }>): void {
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
  onError: (message: string, fatal: boolean) => void;
}

export class GuestSession {
  private roomCode: string;
  private playerId: string;
  private playerName: string;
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
    forceRelay = false,
  ) {
    this.roomCode = roomCode;
    this.playerId = playerId;
    this.playerName = playerName;
    this.callbacks = callbacks;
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
      config: buildRtcConfig(this.forceRelay),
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
            msg.code === 'GAME_IN_PROGRESS' || msg.code === 'ROOM_FULL';
          if (fatal) {
            this.autoReconnect = false;
            this.clearTimers();
            this.callbacks.onStatus('FAILED');
          }
          this.callbacks.onError(msg.message, fatal);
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

  public destroy(): void {
    this.destroyed = true;
    this.autoReconnect = false;
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.clearTimers();
    this.cleanupPeer();
  }
}
