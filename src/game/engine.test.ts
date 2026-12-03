import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceAfterReveal,
  advanceAfterRoulette,
  buildRoomView,
  callLiar,
  computeMustCallLiar,
  createDeck,
  createInitialState,
  joinPlayer,
  playCards,
  pullTrigger,
  setPlayerOnline,
  startGame,
  type EngineState,
} from './engine.ts';

function fixedRng(values: number[]): () => number {
  let i = 0;
  return () => {
    const val = values[i % values.length];
    i += 1;
    return val;
  };
}

test('deck composition has 6A, 6K, 6Q, 2 JOKER', () => {
  const deck = createDeck();
  assert.equal(deck.length, 20);
  const counts = deck.reduce<Record<string, number>>((acc, c) => {
    acc[c] = (acc[c] ?? 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(counts, { A: 6, K: 6, Q: 6, JOKER: 2 });
});

test('joinPlayer blocks new players outside LOBBY and allows reconnect', () => {
  let state = createInitialState('4829', 'p1', '房主');
  let res = joinPlayer(state, 'p2', '客人A');
  assert.equal(res.ok, true);
  if (!res.ok) return;
  state = res.state;

  const started = startGame(state, 'p1', fixedRng([0.1, 0.2, 0.3]));
  assert.equal(started.ok, true);
  if (!started.ok) return;
  state = started.state;

  const lateJoin = joinPlayer(state, 'p3', '迟到者');
  assert.equal(lateJoin.ok, false);
  if (!lateJoin.ok) {
    assert.equal(lateJoin.code, 'GAME_IN_PROGRESS');
    assert.equal(lateJoin.message, '对局进行中，请等待本局结束');
  }

  state = setPlayerOnline(state, 'p2', false);
  assert.equal(state.players[1].online, false);

  const rejoined = joinPlayer(state, 'p2', '改名无效');
  assert.equal(rejoined.ok, true);
  if (!rejoined.ok) return;
  assert.equal(rejoined.state.players[1].online, true);
  assert.equal(rejoined.state.players[1].name, '客人A');
  assert.equal(rejoined.state.players[1].hand.length, 5);
});

test('buildRoomView isolates hands, bulletIndex, and revealedCards', () => {
  let state = createInitialState('1234', 'p1', '房主');
  const j2 = joinPlayer(state, 'p2', '乙');
  assert.equal(j2.ok, true);
  if (!j2.ok) return;
  state = j2.state;

  const started = startGame(state, 'p1', fixedRng([0.4, 0.5, 0.1]));
  assert.equal(started.ok, true);
  if (!started.ok) return;
  state = started.state;

  const view1 = buildRoomView(state, 'p1');
  const view2 = buildRoomView(state, 'p2');

  assert.equal(view1.myHand.length, 5);
  assert.equal(view2.myHand.length, 5);
  assert.notDeepEqual(view1.myHand, view2.myHand);

  for (const pub of view1.players) {
    assert.equal('hand' in pub, false);
    assert.equal('bulletIndex' in pub, false);
    assert.equal(pub.handCount, 5);
  }

  const turnId = state.currentTurnId!;
  const played = playCards(state, turnId, [0]);
  assert.equal(played.ok, true);
  if (!played.ok) return;
  state = played.state;

  const viewDuringPlay = buildRoomView(state, 'p1');
  assert.equal(viewDuringPlay.lastPlay?.count, 1);
  assert.equal(viewDuringPlay.lastPlay?.revealedCards, undefined);
});

test('auto-skips empty hand players and enforces mustCallLiar anti-deadlock rule', () => {
  const state: EngineState = {
    roomCode: '9999',
    hostId: 'p1',
    phase: 'PLAYING',
    roundNumber: 1,
    targetCard: 'A',
    players: [
      { id: 'p1', name: 'A君', alive: true, online: true, hand: ['A', 'K'], bulletIndex: 2, shots: 0 },
      { id: 'p2', name: 'B君', alive: true, online: true, hand: ['A'], bulletIndex: 3, shots: 0 },
      { id: 'p3', name: 'C君', alive: true, online: true, hand: ['Q'], bulletIndex: 4, shots: 0 },
    ],
    currentTurnId: 'p2',
    lastPlay: { playerId: 'p1', cards: ['A'] },
    callerId: null,
    loserId: null,
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 0,
    lastEventText: '',
  };

  // p2 empties hand
  const r1 = playCards(state, 'p2', [0]);
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  let next = r1.state;
  assert.equal(next.currentTurnId, 'p3');

  // p3 empties hand -> should skip p2 (empty) and land on p1
  const r2 = playCards(next, 'p3', [0]);
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  next = r2.state;
  assert.equal(next.currentTurnId, 'p1');

  // Now only p1 has cards -> mustCallLiar must be true, PLAY must be rejected
  assert.equal(computeMustCallLiar(next), true);
  const blockedPlay = playCards(next, 'p1', [0]);
  assert.equal(blockedPlay.ok, false);
  if (!blockedPlay.ok) {
    assert.equal(blockedPlay.code, 'INVALID_ACTION');
  }

  // CALL_LIAR must succeed
  const called = callLiar(next, 'p1');
  assert.equal(called.ok, true);
  if (!called.ok) return;
  assert.equal(called.state.phase, 'REVEAL');
  assert.equal(called.scheduled?.kind, 'ADVANCE_REVEAL');
  assert.equal(called.scheduled?.delayMs, 2500);
});

test('lie detection treats JOKER as wildcard and non-target as lie', () => {
  const base: EngineState = {
    roomCode: '5555',
    hostId: 'p1',
    phase: 'PLAYING',
    roundNumber: 1,
    targetCard: 'K',
    players: [
      { id: 'p1', name: '出牌者', alive: true, online: true, hand: ['K', 'JOKER', 'A'], bulletIndex: 0, shots: 0 },
      { id: 'p2', name: '质疑者', alive: true, online: true, hand: ['Q'], bulletIndex: 0, shots: 0 },
    ],
    currentTurnId: 'p1',
    lastPlay: null,
    callerId: null,
    loserId: null,
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 0,
    lastEventText: '',
  };

  // Truthful play with K + JOKER -> caller loses
  const playTruth = playCards(base, 'p1', [0, 1]);
  assert.equal(playTruth.ok, true);
  if (!playTruth.ok) return;
  const callTruth = callLiar(playTruth.state, 'p2');
  assert.equal(callTruth.ok, true);
  if (!callTruth.ok) return;
  assert.equal(callTruth.state.loserId, 'p2');
  const viewReveal = buildRoomView(callTruth.state, 'p2');
  assert.deepEqual(viewReveal.lastPlay?.revealedCards, ['K', 'JOKER']);

  // Bluff play with A when target is K -> accused loses
  const playLie = playCards(base, 'p1', [0, 2]);
  assert.equal(playLie.ok, true);
  if (!playLie.ok) return;
  const callLie = callLiar(playLie.state, 'p2');
  assert.equal(callLie.ok, true);
  if (!callLie.ok) return;
  assert.equal(callLie.state.loserId, 'p1');
});

test('roulette miss, hit, OVER winner, and rematch reset', () => {
  let state: EngineState = {
    roomCode: '7777',
    hostId: 'p1',
    phase: 'REVEAL',
    roundNumber: 1,
    targetCard: 'Q',
    players: [
      { id: 'p1', name: '甲', alive: true, online: true, hand: ['Q'], bulletIndex: 1, shots: 0 },
      { id: 'p2', name: '乙', alive: true, online: true, hand: ['A'], bulletIndex: 5, shots: 0 },
    ],
    currentTurnId: null,
    lastPlay: { playerId: 'p1', cards: ['A'] },
    callerId: 'p2',
    loserId: 'p1',
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 0,
    lastEventText: '',
  };

  // Reveal -> Roulette
  const rev = advanceAfterReveal(state);
  assert.equal(rev.ok, true);
  if (!rev.ok) return;
  state = rev.state;
  assert.equal(state.phase, 'ROULETTE');

  // Non-loser cannot pull trigger
  const wrongShooter = pullTrigger(state, 'p2');
  assert.equal(wrongShooter.ok, false);

  // First shot (shots 0 !== bulletIndex 1) -> miss, 2000ms delay
  const miss = pullTrigger(state, 'p1');
  assert.equal(miss.ok, true);
  if (!miss.ok) return;
  state = miss.state;
  assert.equal(state.rouletteResult?.hit, false);
  assert.equal(state.players[0].shots, 1);
  assert.equal(state.players[0].alive, true);
  assert.equal(miss.scheduled?.delayMs, 2000);

  // Advance to next round, survivor p1 starts
  const nextRound = advanceAfterRoulette(state, fixedRng([0.2]));
  assert.equal(nextRound.ok, true);
  if (!nextRound.ok) return;
  state = nextRound.state;
  assert.equal(state.phase, 'PLAYING');
  assert.equal(state.roundNumber, 2);
  assert.equal(state.currentTurnId, 'p1');

  // Force another ROULETTE on p1 where shots === 1 === bulletIndex -> HIT!
  state = {
    ...state,
    phase: 'ROULETTE',
    loserId: 'p1',
    rouletteResult: null,
  };
  const hit = pullTrigger(state, 'p1');
  assert.equal(hit.ok, true);
  if (!hit.ok) return;
  state = hit.state;
  assert.equal(state.rouletteResult?.hit, true);
  assert.equal(state.players[0].alive, false);
  assert.equal(hit.scheduled?.delayMs, 2500);

  const over = advanceAfterRoulette(state);
  assert.equal(over.ok, true);
  if (!over.ok) return;
  state = over.state;
  assert.equal(state.phase, 'OVER');
  assert.equal(state.winnerId, 'p2');

  // Rematch resets alive, shots, roundNumber
  const rematch = startGame(state, 'p1', fixedRng([0.5, 0.2, 0.3]));
  assert.equal(rematch.ok, true);
  if (!rematch.ok) return;
  state = rematch.state;
  assert.equal(state.phase, 'PLAYING');
  assert.equal(state.roundNumber, 1);
  assert.equal(state.winnerId, null);
  assert.equal(state.players[0].alive, true);
  assert.equal(state.players[0].shots, 0);
  assert.equal(state.players[1].alive, true);
  assert.equal(state.players[1].shots, 0);
});
