export type Card = 'A' | 'K' | 'Q' | 'JOKER';
export type TargetCard = 'A' | 'K' | 'Q';
export type Phase = 'LOBBY' | 'PLAYING' | 'REVEAL' | 'ROULETTE' | 'OVER';

export type SfxType = 'PLAY' | 'REVEAL' | 'CLICK' | 'BANG' | 'WIN';

export interface SfxEvent {
  type: SfxType;
  seq: number;
}

export interface PlayerPublic {
  id: string;
  name: string;
  alive: boolean;
  online: boolean;
  handCount: number;
  shots: number;
}

export interface LastPlayPublic {
  playerId: string;
  playerName: string;
  count: number;
  revealedCards?: Card[];
}

export interface RouletteResult {
  shooterId: string;
  shooterName: string;
  hit: boolean;
  shotsAfter: number;
}

export interface RoomView {
  roomCode: string;
  hostId: string;
  phase: Phase;
  roundNumber: number;
  targetCard: TargetCard | null;
  players: PlayerPublic[];
  myId: string;
  myHand: Card[];
  currentTurnId: string | null;
  lastPlay: LastPlayPublic | null;
  callerId: string | null;
  loserId: string | null;
  rouletteResult: RouletteResult | null;
  winnerId: string | null;
  mustCallLiar: boolean;
  sfx?: SfxEvent;
  lastEventText: string;
}

export type ClientMsg =
  | { type: 'JOIN'; playerId: string; name: string }
  | { type: 'START' }
  | { type: 'PLAY'; cardIndices: number[] }
  | { type: 'CALL_LIAR' }
  | { type: 'PULL_TRIGGER' };

export type ErrorCode = 'GAME_IN_PROGRESS' | 'ROOM_FULL' | 'INVALID_ACTION';

export type ServerMsg =
  | { type: 'STATE'; view: RoomView }
  | { type: 'ERROR'; code: ErrorCode; message: string };
