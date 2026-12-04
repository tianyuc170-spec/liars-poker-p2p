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
  kickPlayer,
  leavePlayer,
  playCards,
  pullTrigger,
  returnToLobby,
  setPlayerBulletIndex,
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

test('joinPlayer allows mid-game join as waiting spectator, enforces max 4, and allows reconnect', () => {
  let state = createInitialState('4829', 'p1', '房主');
  let res = joinPlayer(state, 'p2', '客人A');
  assert.equal(res.ok, true);
  if (!res.ok) return;
  state = res.state;

  const started = startGame(state, 'p1', fixedRng([0.1, 0.2, 0.3]));
  assert.equal(started.ok, true);
  if (!started.ok) return;
  state = started.state;

  // Mid-game join succeeds as waiting spectator
  const lateJoin = joinPlayer(state, 'p3', '观战者');
  assert.equal(lateJoin.ok, true);
  if (!lateJoin.ok) return;
  state = lateJoin.state;
  const spectator = state.players.find((p) => p.id === 'p3');
  assert.equal(spectator?.waiting, true);
  assert.equal(spectator?.hand.length, 0);

  // 4th mid-game join also succeeds
  const fourthJoin = joinPlayer(state, 'p4', '四号');
  assert.equal(fourthJoin.ok, true);
  if (!fourthJoin.ok) return;
  state = fourthJoin.state;

  // 5th player rejected with ROOM_FULL
  const fifthJoin = joinPlayer(state, 'p5', '五号');
  assert.equal(fifthJoin.ok, false);
  if (!fifthJoin.ok) {
    assert.equal(fifthJoin.code, 'ROOM_FULL');
  }

  // Reconnect preserves existing hand and state
  state = setPlayerOnline(state, 'p2', false);
  assert.equal(state.players[1].online, false);

  const rejoined = joinPlayer(state, 'p2', '改名无效');
  assert.equal(rejoined.ok, true);
  if (!rejoined.ok) return;
  assert.equal(rejoined.state.players[1].online, true);
  assert.equal(rejoined.state.players[1].name, '客人A');
  assert.equal(rejoined.state.players[1].hand.length, 5);
  assert.equal(rejoined.state.players[1].waiting, false);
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
      { id: 'p1', name: 'A君', alive: true, online: true, waiting: false, hand: ['A', 'K'], bulletIndex: 2, shots: 0 },
      { id: 'p2', name: 'B君', alive: true, online: true, waiting: false, hand: ['A'], bulletIndex: 3, shots: 0 },
      { id: 'p3', name: 'C君', alive: true, online: true, waiting: false, hand: ['Q'], bulletIndex: 4, shots: 0 },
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
      { id: 'p1', name: '出牌者', alive: true, online: true, waiting: false, hand: ['K', 'JOKER', 'A'], bulletIndex: 0, shots: 0 },
      { id: 'p2', name: '质疑者', alive: true, online: true, waiting: false, hand: ['Q'], bulletIndex: 0, shots: 0 },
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
      { id: 'p1', name: '甲', alive: true, online: true, waiting: false, hand: ['Q'], bulletIndex: 1, shots: 0 },
      { id: 'p2', name: '乙', alive: true, online: true, waiting: false, hand: ['A'], bulletIndex: 5, shots: 0 },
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

test('waiting spectator is isolated from mustCallLiar, actions, and winner check, and promoted on rematch/returnToLobby', () => {
  let state: EngineState = {
    roomCode: '6666',
    hostId: 'p1',
    phase: 'PLAYING',
    roundNumber: 1,
    targetCard: 'A',
    players: [
      { id: 'p1', name: '房主', alive: true, online: true, waiting: false, hand: ['A'], bulletIndex: 0, shots: 0 },
      { id: 'p2', name: '对家', alive: true, online: true, waiting: false, hand: ['K'], bulletIndex: 0, shots: 0 },
      { id: 'p3', name: '候场甲', alive: true, online: true, waiting: true, hand: [], bulletIndex: 0, shots: 0 },
    ],
    currentTurnId: 'p1',
    lastPlay: { playerId: 'p2', cards: ['K'] },
    callerId: null,
    loserId: null,
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 0,
    lastEventText: '',
  };

  // p2 empties hand -> turn goes to p1, skipping p3 (waiting)
  state = {
    ...state,
    players: [
      state.players[0],
      { ...state.players[1], hand: [] },
      state.players[2],
    ],
  };
  assert.equal(computeMustCallLiar(state), true);

  // Waiting player cannot play, callLiar, or pullTrigger
  assert.equal(playCards(state, 'p3', [0]).ok, false);
  assert.equal(callLiar(state, 'p3').ok, false);

  // RoomView for waiting spectator has empty hand and no debugCards
  const specView = buildRoomView(state, 'p3');
  assert.deepEqual(specView.myHand, []);
  assert.equal('debugCards' in (specView as unknown as Record<string, unknown>), false);
  assert.equal(specView.players[2].waiting, true);

  // Roulette hit on p2 leaves only p1 alive among active players -> OVER even with p3 waiting
  const rouletteState: EngineState = {
    ...state,
    phase: 'ROULETTE',
    loserId: 'p2',
    currentTurnId: null,
  };
  const hitRes = pullTrigger(rouletteState, 'p2');
  assert.equal(hitRes.ok, true);
  if (!hitRes.ok) return;
  const overRes = advanceAfterRoulette(hitRes.state);
  assert.equal(overRes.ok, true);
  if (!overRes.ok) return;
  assert.equal(overRes.state.phase, 'OVER');
  assert.equal(overRes.state.winnerId, 'p1');

  // Rematch promotes waiting p3 and deals 5 cards
  const rematchRes = startGame(overRes.state, 'p1', fixedRng([0.1, 0.2, 0.3]));
  assert.equal(rematchRes.ok, true);
  if (!rematchRes.ok) return;
  assert.equal(rematchRes.state.players[2].waiting, false);
  assert.equal(rematchRes.state.players[2].hand.length, 5);

  // returnToLobby resets state and promotes any waiting player
  const withLate = joinPlayer(rematchRes.state, 'p4', '候场乙');
  assert.equal(withLate.ok, true);
  if (!withLate.ok) return;
  assert.equal(returnToLobby(withLate.state, 'p2').ok, false); // non-host rejected

  const lobbyRes = returnToLobby(withLate.state, 'p1');
  assert.equal(lobbyRes.ok, true);
  if (!lobbyRes.ok) return;
  const lState = lobbyRes.state;
  assert.equal(lState.phase, 'LOBBY');
  assert.equal(lState.roundNumber, 0);
  assert.equal(lState.targetCard, null);
  assert.equal(lState.lastPlay, null);
  assert.equal(lState.winnerId, null);
  assert.equal(lState.lastSfx, undefined);
  for (const p of lState.players) {
    assert.equal(p.waiting, false);
    assert.equal(p.alive, true);
    assert.equal(p.hand.length, 0);
    assert.equal(p.shots, 0);
    assert.equal(p.bulletIndex, 0);
  }
});

test('kickPlayer and leavePlayer enforce permissions and phases', () => {
  let state = createInitialState('3333', 'p1', '房主');
  const j2 = joinPlayer(state, 'p2', '客人A');
  assert.equal(j2.ok, true);
  if (!j2.ok) return;
  state = j2.state;

  const j3 = joinPlayer(state, 'p3', '客人B');
  assert.equal(j3.ok, true);
  if (!j3.ok) return;
  state = j3.state;

  // Non-host cannot kick, host cannot kick self
  assert.equal(kickPlayer(state, 'p2', 'p3').ok, false);
  assert.equal(kickPlayer(state, 'p1', 'p1').ok, false);

  // Host kicks p3 in LOBBY
  const kicked = kickPlayer(state, 'p1', 'p3');
  assert.equal(kicked.ok, true);
  if (!kicked.ok) return;
  state = kicked.state;
  assert.equal(state.players.length, 2);

  // Start game -> kick blocked outside LOBBY, active p2 cannot leave, waiting p4 can leave
  const started = startGame(state, 'p1', fixedRng([0.2, 0.4]));
  assert.equal(started.ok, true);
  if (!started.ok) return;
  state = started.state;

  assert.equal(kickPlayer(state, 'p1', 'p2').ok, false);
  assert.equal(leavePlayer(state, 'p2', 'p2').ok, false);

  const j4 = joinPlayer(state, 'p4', '观战D');
  assert.equal(j4.ok, true);
  if (!j4.ok) return;
  state = j4.state;

  const specLeft = leavePlayer(state, 'p4', 'p4');
  assert.equal(specLeft.ok, true);
  if (!specLeft.ok) return;
  assert.equal(specLeft.state.players.length, 2);

  // Guest can leave in LOBBY
  const back = returnToLobby(specLeft.state, 'p1');
  assert.equal(back.ok, true);
  if (!back.ok) return;
  const lobbyLeft = leavePlayer(back.state, 'p2', 'p2');
  assert.equal(lobbyLeft.ok, true);
  if (!lobbyLeft.ok) return;
  assert.equal(lobbyLeft.state.players.length, 1);
});

test('setPlayerBulletIndex validates bounds, excludes waiting/dead/LOBBY/OVER, and keeps RoomView isolated', () => {
  let state: EngineState = {
    roomCode: '8888',
    hostId: 'p1',
    phase: 'PLAYING',
    roundNumber: 1,
    targetCard: 'A',
    players: [
      { id: 'p1', name: 'x', alive: true, online: true, waiting: false, hand: ['A'], bulletIndex: 0, shots: 2 },
      { id: 'p2', name: '客机', alive: true, online: true, waiting: false, hand: ['K'], bulletIndex: 4, shots: 1 },
      { id: 'p3', name: '候场', alive: true, online: true, waiting: true, hand: [], bulletIndex: 0, shots: 0 },
      { id: 'p4', name: '阵亡', alive: false, online: true, waiting: false, hand: [], bulletIndex: 0, shots: 1 },
    ],
    currentTurnId: 'p1',
    lastPlay: null,
    callerId: null,
    loserId: null,
    rouletteResult: null,
    winnerId: null,
    sfxSeq: 5,
    lastSfx: { type: 'PLAY', seq: 5 },
    lastEventText: '原战报',
  };

  // Rejects index < shots, > 5, non-integer, waiting, dead
  assert.equal(setPlayerBulletIndex(state, 'p1', 1).ok, false);
  assert.equal(setPlayerBulletIndex(state, 'p1', 6).ok, false);
  assert.equal(setPlayerBulletIndex(state, 'p1', 2.5).ok, false);
  assert.equal(setPlayerBulletIndex(state, 'p3', 0).ok, false);
  assert.equal(setPlayerBulletIndex(state, 'p4', 2).ok, false);

  // Move p2 bulletIndex from 4 to shots (1) -> next trigger hits
  const movedP2 = setPlayerBulletIndex(state, 'p2', 1);
  assert.equal(movedP2.ok, true);
  if (!movedP2.ok) return;
  state = movedP2.state;
  assert.equal(state.players[1].bulletIndex, 1);
  assert.equal(state.sfxSeq, 5);
  assert.equal(state.lastEventText, '原战报');

  // RoomView for guest still never contains bulletIndex
  const guestView = buildRoomView(state, 'p2');
  for (const pub of guestView.players) {
    assert.equal('bulletIndex' in pub, false);
  }

  // Move p1 bulletIndex to 5 -> shot at shots=2 misses
  const movedP1 = setPlayerBulletIndex(state, 'p1', 5);
  assert.equal(movedP1.ok, true);
  if (!movedP1.ok) return;
  state = { ...movedP1.state, phase: 'ROULETTE', loserId: 'p1' };
  const p1Miss = pullTrigger(state, 'p1');
  assert.equal(p1Miss.ok, true);
  if (!p1Miss.ok) return;
  assert.equal(p1Miss.state.rouletteResult?.hit, false);

  // p2 pulls trigger with bulletIndex === shots === 1 -> hits
  const p2Roulette: EngineState = { ...movedP2.state, phase: 'ROULETTE', loserId: 'p2' };
  const p2Hit = pullTrigger(p2Roulette, 'p2');
  assert.equal(p2Hit.ok, true);
  if (!p2Hit.ok) return;
  assert.equal(p2Hit.state.rouletteResult?.hit, true);

  // Rejects LOBBY and OVER
  assert.equal(setPlayerBulletIndex({ ...state, phase: 'LOBBY' }, 'p1', 5).ok, false);
  assert.equal(setPlayerBulletIndex({ ...state, phase: 'OVER' }, 'p1', 5).ok, false);
});
