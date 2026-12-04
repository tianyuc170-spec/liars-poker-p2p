import type {
  Card,
  ErrorCode,
  Phase,
  RoomView,
  RouletteResult,
  SfxEvent,
  SfxType,
  TargetCard,
} from './types.ts';

export interface InternalPlayer {
  id: string;
  name: string;
  alive: boolean;
  online: boolean;
  waiting: boolean;
  hand: Card[];
  bulletIndex: number;
  shots: number;
}

export interface LastPlayInternal {
  playerId: string;
  cards: Card[];
}

export interface EngineState {
  roomCode: string;
  hostId: string;
  phase: Phase;
  roundNumber: number;
  targetCard: TargetCard | null;
  players: InternalPlayer[];
  currentTurnId: string | null;
  lastPlay: LastPlayInternal | null;
  callerId: string | null;
  loserId: string | null;
  rouletteResult: RouletteResult | null;
  winnerId: string | null;
  sfxSeq: number;
  lastSfx?: SfxEvent;
  lastEventText: string;
}

export interface ScheduledTransition {
  kind: 'ADVANCE_REVEAL' | 'ADVANCE_ROULETTE';
  delayMs: number;
}

export type EngineResult =
  | { ok: true; state: EngineState; scheduled?: ScheduledTransition }
  | { ok: false; code: ErrorCode; message: string };

const TARGET_CARDS: readonly TargetCard[] = ['A', 'K', 'Q'];
const CARD_ORDER: Record<Card, number> = { A: 0, K: 1, Q: 2, JOKER: 3 };

function fail(code: ErrorCode, message: string): EngineResult {
  return { ok: false, code, message };
}

function nextSfx(state: EngineState, type: SfxType): { sfxSeq: number; lastSfx: SfxEvent } {
  const sfxSeq = state.sfxSeq + 1;
  return { sfxSeq, lastSfx: { type, seq: sfxSeq } };
}

export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (let i = 0; i < 6; i++) deck.push('A');
  for (let i = 0; i < 6; i++) deck.push('K');
  for (let i = 0; i < 6; i++) deck.push('Q');
  for (let i = 0; i < 2; i++) deck.push('JOKER');
  return deck;
}

export function shuffle<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function sortHand(hand: Card[]): Card[] {
  return [...hand].sort((a, b) => CARD_ORDER[a] - CARD_ORDER[b]);
}

function sanitizeName(name: string, fallbackIndex: number): string {
  const trimmed = name.trim().slice(0, 16);
  return trimmed.length > 0 ? trimmed : `酒客${fallbackIndex + 1}`;
}

export function createInitialState(
  roomCode: string,
  hostId: string,
  hostName: string,
): EngineState {
  return {
    roomCode,
    hostId,
    phase: 'LOBBY',
    roundNumber: 0,
    targetCard: null,
    players: [
      {
        id: hostId,
        name: sanitizeName(hostName, 0),
        alive: true,
        online: true,
        waiting: false,
        hand: [],
        bulletIndex: 0,
        shots: 0,
      },
    ],
    currentTurnId: null,
    lastPlay: null,
    callerId: null,
    loserId: null,
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 0,
    lastEventText: '房间已创建，等待酒友入座…',
  };
}

export function joinPlayer(
  state: EngineState,
  playerId: string,
  name: string,
): EngineResult {
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx !== -1) {
    const existing = state.players[idx];
    const nextName =
      state.phase === 'LOBBY' && name.trim().length > 0
        ? sanitizeName(name, idx)
        : existing.name;
    const players = state.players.map((p, i) =>
      i === idx ? { ...p, online: true, name: nextName } : p,
    );
    return {
      ok: true,
      state: {
        ...state,
        players,
        lastEventText:
          state.phase === 'LOBBY'
            ? `${nextName} 已入座`
            : existing.waiting
              ? `${nextName} 重新连回观战席`
              : `${nextName} 重新连回牌桌`,
      },
    };
  }

  if (state.players.length >= 4) {
    return fail('ROOM_FULL', '房间已满（最多 4 人）');
  }

  const isWaiting = state.phase !== 'LOBBY';
  const playerName = sanitizeName(name, state.players.length);
  const newPlayer: InternalPlayer = {
    id: playerId,
    name: playerName,
    alive: true,
    online: true,
    waiting: isWaiting,
    hand: [],
    bulletIndex: 0,
    shots: 0,
  };

  return {
    ok: true,
    state: {
      ...state,
      players: [...state.players, newPlayer],
      lastEventText: isWaiting
        ? `${playerName} 加入房间（观战候场中）`
        : `${playerName} 加入了酒馆`,
    },
  };
}

export function setPlayerOnline(
  state: EngineState,
  playerId: string,
  online: boolean,
): EngineState {
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return state;
  const target = state.players[idx];
  if (target.online === online) return state;

  const players = state.players.map((p, i) =>
    i === idx ? { ...p, online } : p,
  );
  return {
    ...state,
    players,
    lastEventText: online
      ? `${target.name} 已恢复连接`
      : `${target.name} 暂时掉线`,
  };
}

export function computeMustCallLiar(state: EngineState): boolean {
  if (state.phase !== 'PLAYING' || state.lastPlay === null) {
    return false;
  }
  const playersWithCards = state.players.filter(
    (p) => !p.waiting && p.alive && p.hand.length > 0,
  );
  return (
    playersWithCards.length === 1 &&
    playersWithCards[0].id === state.currentTurnId
  );
}

function findNextActivePlayerId(
  players: readonly InternalPlayer[],
  fromPlayerId: string,
  includeFrom: boolean,
): string | null {
  const len = players.length;
  if (len === 0) return null;
  const startIdx = players.findIndex((p) => p.id === fromPlayerId);
  if (startIdx === -1) {
    const first = players.find((p) => !p.waiting && p.alive && p.hand.length > 0);
    return first ? first.id : null;
  }

  const offsetStart = includeFrom ? 0 : 1;
  for (let step = offsetStart; step < len + offsetStart; step++) {
    const candidate = players[(startIdx + step) % len];
    if (!candidate.waiting && candidate.alive && candidate.hand.length > 0) {
      return candidate.id;
    }
  }
  return null;
}

function findNextAlivePlayerId(
  players: readonly InternalPlayer[],
  fromPlayerId: string,
  includeFrom: boolean,
): string | null {
  const len = players.length;
  if (len === 0) return null;
  const startIdx = players.findIndex((p) => p.id === fromPlayerId);
  if (startIdx === -1) {
    const first = players.find((p) => !p.waiting && p.alive);
    return first ? first.id : null;
  }
  const offsetStart = includeFrom ? 0 : 1;
  for (let step = offsetStart; step < len + offsetStart; step++) {
    const candidate = players[(startIdx + step) % len];
    if (!candidate.waiting && candidate.alive) {
      return candidate.id;
    }
  }
  return null;
}

export function startNewRound(
  state: EngineState,
  preferredStarterId: string | null,
  rng: () => number = Math.random,
): EngineState {
  const targetCard = TARGET_CARDS[Math.floor(rng() * TARGET_CARDS.length)];
  const deck = shuffle(createDeck(), rng);
  let cursor = 0;

  const players = state.players.map((p) => {
    if (p.waiting || !p.alive) {
      return { ...p, hand: [] };
    }
    const hand = sortHand(deck.slice(cursor, cursor + 5));
    cursor += 5;
    return { ...p, hand };
  });

  const starterId = preferredStarterId
    ? findNextActivePlayerId(players, preferredStarterId, true)
    : players.find((p) => !p.waiting && p.alive && p.hand.length > 0)?.id ?? null;

  const starterName =
    players.find((p) => p.id === starterId)?.name ?? '未知玩家';
  const roundNumber = state.roundNumber + 1;

  return {
    ...state,
    phase: 'PLAYING',
    roundNumber,
    targetCard,
    players,
    currentTurnId: starterId,
    lastPlay: null,
    callerId: null,
    loserId: null,
    rouletteResult: null,
    lastEventText: `第 ${roundNumber} 轮开始！本轮真牌「${targetCard}」，由 ${starterName} 先手`,
  };
}

export function startGame(
  state: EngineState,
  actorId: string,
  rng: () => number = Math.random,
): EngineResult {
  if (actorId !== state.hostId) {
    return fail('INVALID_ACTION', '只有房主可以开始游戏');
  }
  if (state.phase !== 'LOBBY' && state.phase !== 'OVER') {
    return fail('INVALID_ACTION', '当前阶段无法开始新对局');
  }
  if (state.players.length < 2 || state.players.length > 4) {
    return fail('INVALID_ACTION', '需要 2~4 名玩家才能开始游戏');
  }

  const resetPlayers: InternalPlayer[] = state.players.map((p) => ({
    ...p,
    alive: true,
    waiting: false,
    shots: 0,
    bulletIndex: Math.floor(rng() * 6),
    hand: [],
  }));

  const randomStarter =
    resetPlayers[Math.floor(rng() * resetPlayers.length)].id;

  const baseState: EngineState = {
    ...state,
    roundNumber: 0,
    winnerId: null,
    players: resetPlayers,
  };

  return {
    ok: true,
    state: startNewRound(baseState, randomStarter, rng),
  };
}

export function playCards(
  state: EngineState,
  playerId: string,
  cardIndices: readonly number[],
): EngineResult {
  if (state.phase !== 'PLAYING') {
    return fail('INVALID_ACTION', '当前不是出牌阶段');
  }
  if (state.currentTurnId !== playerId) {
    return fail('INVALID_ACTION', '还没轮到你行动');
  }
  if (computeMustCallLiar(state)) {
    return fail('INVALID_ACTION', '场上只剩你持有手牌，必须点击「质疑」');
  }
  if (cardIndices.length < 1 || cardIndices.length > 3) {
    return fail('INVALID_ACTION', '每次只能出 1~3 张牌');
  }

  const playerIdx = state.players.findIndex((p) => p.id === playerId);
  if (playerIdx === -1) {
    return fail('INVALID_ACTION', '玩家不存在');
  }
  const player = state.players[playerIdx];
  if (player.waiting) {
    return fail('INVALID_ACTION', '观战候场中，无法出牌');
  }
  if (!player.alive) {
    return fail('INVALID_ACTION', '已淘汰玩家无法出牌');
  }

  const uniqueIndices = new Set(cardIndices);
  if (uniqueIndices.size !== cardIndices.length) {
    return fail('INVALID_ACTION', '不能重复选择同一张手牌');
  }
  for (const idx of cardIndices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= player.hand.length) {
      return fail('INVALID_ACTION', '手牌索引无效');
    }
  }

  const playedCards = cardIndices.map((idx) => player.hand[idx]);
  const remainingHand = player.hand.filter((_, idx) => !uniqueIndices.has(idx));

  const players = state.players.map((p, idx) =>
    idx === playerIdx ? { ...p, hand: remainingHand } : p,
  );

  const nextTurnId = findNextActivePlayerId(players, playerId, false);
  const nextTurnName =
    players.find((p) => p.id === nextTurnId)?.name ?? '下一位';
  const sfx = nextSfx(state, 'PLAY');

  return {
    ok: true,
    state: {
      ...state,
      players,
      lastPlay: { playerId, cards: playedCards },
      currentTurnId: nextTurnId,
      ...sfx,
      lastEventText: `${player.name} 扣下了 ${playedCards.length} 张「${state.targetCard}」，轮到 ${nextTurnName}`,
    },
  };
}

export function callLiar(state: EngineState, playerId: string): EngineResult {
  if (state.phase !== 'PLAYING') {
    return fail('INVALID_ACTION', '当前阶段无法质疑');
  }
  if (state.currentTurnId !== playerId) {
    return fail('INVALID_ACTION', '还没轮到你行动');
  }
  if (state.lastPlay === null || state.targetCard === null) {
    return fail('INVALID_ACTION', '场上还没有可质疑的出牌');
  }

  const caller = state.players.find((p) => p.id === playerId);
  const accused = state.players.find((p) => p.id === state.lastPlay?.playerId);
  if (!caller || caller.waiting || !caller.alive || !accused) {
    return fail('INVALID_ACTION', caller?.waiting ? '观战候场中，无法质疑' : '玩家状态异常');
  }

  const target = state.targetCard;
  const isLiar = state.lastPlay.cards.some(
    (card) => card !== target && card !== 'JOKER',
  );
  const loserId = isLiar ? accused.id : caller.id;
  const sfx = nextSfx(state, 'REVEAL');

  const eventText = isLiar
    ? `${caller.name} 质疑成功！${accused.name} 虚张声势，必须受罚！`
    : `${caller.name} 质疑失败！${accused.name} 出的全是真牌，${caller.name} 必须受罚！`;

  return {
    ok: true,
    state: {
      ...state,
      phase: 'REVEAL',
      callerId: caller.id,
      loserId,
      currentTurnId: null,
      rouletteResult: null,
      ...sfx,
      lastEventText: eventText,
    },
    scheduled: { kind: 'ADVANCE_REVEAL', delayMs: 2500 },
  };
}

export function advanceAfterReveal(state: EngineState): EngineResult {
  if (state.phase !== 'REVEAL') {
    return fail('INVALID_ACTION', '当前不在亮牌阶段');
  }
  const loser = state.players.find((p) => p.id === state.loserId);
  const loserName = loser?.name ?? '受罚者';

  return {
    ok: true,
    state: {
      ...state,
      phase: 'ROULETTE',
      rouletteResult: null,
      lastEventText: `轮到 ${loserName} 拿起左轮手枪，扣动扳机…`,
    },
  };
}

export function pullTrigger(state: EngineState, playerId: string): EngineResult {
  if (state.phase !== 'ROULETTE') {
    return fail('INVALID_ACTION', '当前不在左轮惩罚阶段');
  }
  if (state.loserId !== playerId) {
    return fail('INVALID_ACTION', '只有受罚玩家才能扣动扳机');
  }
  if (state.rouletteResult !== null) {
    return fail('INVALID_ACTION', '本轮扳机已扣动，请等待结果');
  }

  const loserIdx = state.players.findIndex((p) => p.id === playerId);
  if (loserIdx === -1) {
    return fail('INVALID_ACTION', '受罚玩家不存在');
  }

  const loser = state.players[loserIdx];
  if (loser.waiting || !loser.alive) {
    return fail('INVALID_ACTION', '当前状态无法扣动扳机');
  }
  const hit = loser.shots === loser.bulletIndex;
  const shotsAfter = loser.shots + 1;

  const players = state.players.map((p, idx) =>
    idx === loserIdx
      ? { ...p, shots: shotsAfter, alive: hit ? false : p.alive }
      : p,
  );

  const rouletteResult: RouletteResult = {
    shooterId: loser.id,
    shooterName: loser.name,
    hit,
    shotsAfter,
  };

  const sfx = nextSfx(state, hit ? 'BANG' : 'CLICK');
  const lastEventText = hit
    ? `💥 砰！${loser.name} 中弹倒下！`
    : `🔫 咔哒！${loser.name} 逃过一劫（${shotsAfter}/6）`;

  return {
    ok: true,
    state: {
      ...state,
      players,
      rouletteResult,
      ...sfx,
      lastEventText,
    },
    scheduled: {
      kind: 'ADVANCE_ROULETTE',
      delayMs: hit ? 2500 : 2000,
    },
  };
}

export function advanceAfterRoulette(
  state: EngineState,
  rng: () => number = Math.random,
): EngineResult {
  if (state.phase !== 'ROULETTE' || state.rouletteResult === null) {
    return fail('INVALID_ACTION', '左轮结果尚未产生');
  }

  const alivePlayers = state.players.filter((p) => !p.waiting && p.alive);
  if (alivePlayers.length <= 1) {
    const winner = alivePlayers[0] ?? null;
    const sfx = nextSfx(state, 'WIN');
    return {
      ok: true,
      state: {
        ...state,
        phase: 'OVER',
        winnerId: winner ? winner.id : null,
        currentTurnId: null,
        targetCard: null,
        lastPlay: null,
        ...sfx,
        lastEventText: winner
          ? `🏆 终局揭晓！${winner.name} 活到了最后，成为酒馆赢家！`
          : '游戏结束',
      },
    };
  }

  const shooterId = state.rouletteResult.shooterId;
  const nextStarterId = state.rouletteResult.hit
    ? findNextAlivePlayerId(state.players, shooterId, false)
    : shooterId;

  return {
    ok: true,
    state: startNewRound(state, nextStarterId, rng),
  };
}

export function returnToLobby(
  state: EngineState,
  actorId: string,
): EngineResult {
  if (actorId !== state.hostId) {
    return fail('INVALID_ACTION', '只有房主可以返回组队大厅');
  }
  if (state.phase === 'LOBBY') {
    return fail('INVALID_ACTION', '当前已在组队大厅');
  }

  const players: InternalPlayer[] = state.players.map((p) => ({
    ...p,
    alive: true,
    waiting: false,
    hand: [],
    bulletIndex: 0,
    shots: 0,
  }));

  return {
    ok: true,
    state: {
      ...state,
      phase: 'LOBBY',
      roundNumber: 0,
      targetCard: null,
      players,
      currentTurnId: null,
      lastPlay: null,
      callerId: null,
      loserId: null,
      rouletteResult: null,
      winnerId: null,
      lastSfx: undefined,
      lastEventText: '房主已将大家带回组队大厅，等待开启新局…',
    },
  };
}

export function kickPlayer(
  state: EngineState,
  actorId: string,
  targetId: string,
): EngineResult {
  if (actorId !== state.hostId) {
    return fail('INVALID_ACTION', '只有房主可以移出玩家');
  }
  if (state.phase !== 'LOBBY') {
    return fail('INVALID_ACTION', '只能在组队大厅移出玩家');
  }
  if (targetId === state.hostId) {
    return fail('INVALID_ACTION', '房主不能移出自己');
  }
  const target = state.players.find((p) => p.id === targetId);
  if (!target) {
    return fail('INVALID_ACTION', '目标玩家不在房间内');
  }

  return {
    ok: true,
    state: {
      ...state,
      players: state.players.filter((p) => p.id !== targetId),
      lastEventText: `房主已将 ${target.name} 移出房间`,
    },
  };
}

export function leavePlayer(
  state: EngineState,
  actorId: string,
  playerId: string,
): EngineResult {
  if (actorId !== playerId) {
    return fail('INVALID_ACTION', '只能退出自己的席位');
  }
  if (playerId === state.hostId) {
    return fail('INVALID_ACTION', '房主无法作为访客退房');
  }
  const target = state.players.find((p) => p.id === playerId);
  if (!target) {
    return fail('INVALID_ACTION', '玩家不在房间内');
  }
  if (
    state.phase !== 'LOBBY' &&
    state.phase !== 'OVER' &&
    !target.waiting &&
    target.alive
  ) {
    return fail('INVALID_ACTION', '对局进行中，暂无法主动退出');
  }

  return {
    ok: true,
    state: {
      ...state,
      players: state.players.filter((p) => p.id !== playerId),
      lastEventText: `${target.name} 离开了房间`,
    },
  };
}

export function setPlayerBulletIndex(
  state: EngineState,
  playerId: string,
  newIndex: number,
): EngineResult {
  if (state.phase === 'LOBBY' || state.phase === 'OVER') {
    return fail('INVALID_ACTION', '当前阶段无法调整实弹位置');
  }
  if (!Number.isInteger(newIndex)) {
    return fail('INVALID_ACTION', '实弹位置必须为整数');
  }
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1) {
    return fail('INVALID_ACTION', '玩家不存在');
  }
  const player = state.players[idx];
  if (!player.alive || player.waiting) {
    return fail('INVALID_ACTION', '仅对存活且非候场玩家生效');
  }
  if (newIndex < player.shots || newIndex > 5) {
    return fail('INVALID_ACTION', '实弹位置必须在未发射弹孔范围内');
  }

  const players = state.players.map((p, i) =>
    i === idx ? { ...p, bulletIndex: newIndex } : p,
  );
  return {
    ok: true,
    state: {
      ...state,
      players,
    },
  };
}

export function buildRoomView(state: EngineState, viewerId: string): RoomView {
  const viewer = state.players.find((p) => p.id === viewerId);
  const players = state.players.map((p) => ({
    id: p.id,
    name: p.name,
    alive: p.alive,
    online: p.online,
    waiting: p.waiting,
    handCount: p.hand.length,
    shots: p.shots,
  }));

  const lastPlayAuthor = state.lastPlay
    ? state.players.find((p) => p.id === state.lastPlay?.playerId)
    : undefined;

  const lastPlay = state.lastPlay
    ? {
        playerId: state.lastPlay.playerId,
        playerName: lastPlayAuthor?.name ?? '未知玩家',
        count: state.lastPlay.cards.length,
        ...(state.phase === 'REVEAL'
          ? { revealedCards: [...state.lastPlay.cards] }
          : {}),
      }
    : null;

  return {
    roomCode: state.roomCode,
    hostId: state.hostId,
    phase: state.phase,
    roundNumber: state.roundNumber,
    targetCard: state.targetCard,
    players,
    myId: viewerId,
    myHand: viewer && !viewer.waiting ? [...viewer.hand] : [],
    currentTurnId: state.currentTurnId,
    lastPlay,
    callerId: state.callerId,
    loserId: state.loserId,
    rouletteResult: state.rouletteResult ? { ...state.rouletteResult } : null,
    winnerId: state.winnerId,
    mustCallLiar: computeMustCallLiar(state),
    sfx: state.lastSfx ? { ...state.lastSfx } : undefined,
    lastEventText: state.lastEventText,
  };
}
