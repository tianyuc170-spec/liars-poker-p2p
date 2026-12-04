import React, { useEffect, useState } from 'react';
import type { Card, LocalPeekData, RoomView } from '../game/types.ts';

interface GameTableProps {
  view: RoomView;
  isHost: boolean;
  reconnecting: boolean;
  errorText: string | null;
  peekData: LocalPeekData | null;
  onPlayCards: (indices: number[]) => void;
  onCallLiar: () => void;
  onPullTrigger: () => void;
  onRematch: () => void;
  onReturnToLobby: () => void;
  onSetBulletIndex: (playerId: string, newIndex: number) => void;
  onLeave: () => void;
}

function cardLabel(card: Card): string {
  return card === 'JOKER' ? '🃏' : card;
}

function cardSub(card: Card): string {
  return card === 'JOKER' ? 'JOKER' : 'CARD';
}

export const GameTable: React.FC<GameTableProps> = ({
  view,
  isHost,
  reconnecting,
  errorText,
  peekData,
  onPlayCards,
  onCallLiar,
  onPullTrigger,
  onRematch,
  onReturnToLobby,
  onSetBulletIndex,
  onLeave,
}) => {
  const [selected, setSelected] = useState<number[]>([]);
  const [confirmReturnOpen, setConfirmReturnOpen] = useState(false);

  useEffect(() => {
    setSelected([]);
  }, [view.roundNumber, view.myHand.length, view.phase]);

  useEffect(() => {
    if (view.phase === 'LOBBY' || view.phase === 'OVER') {
      setConfirmReturnOpen(false);
    }
  }, [view.phase]);

  const me = view.players.find((p) => p.id === view.myId);
  const isWaiting = Boolean(me?.waiting);
  const activeOpponents = view.players.filter(
    (p) => p.id !== view.myId && !p.waiting,
  );
  const waitingPlayers = view.players.filter((p) => p.waiting);
  const isMyTurn =
    !isWaiting && view.phase === 'PLAYING' && view.currentTurnId === view.myId;
  const isMyRoulette =
    !isWaiting &&
    view.phase === 'ROULETTE' &&
    view.loserId === view.myId &&
    view.rouletteResult === null;

  const canPlay =
    isMyTurn &&
    !view.mustCallLiar &&
    selected.length >= 1 &&
    selected.length <= 3;

  const canCallLiar = isMyTurn && view.lastPlay !== null;

  const toggleCard = (idx: number) => {
    if (!isMyTurn || view.mustCallLiar) return;
    setSelected((prev) => {
      if (prev.includes(idx)) {
        return prev.filter((i) => i !== idx);
      }
      if (prev.length >= 3) {
        return [...prev.slice(1), idx];
      }
      return [...prev, idx];
    });
  };

  const winner = view.winnerId
    ? view.players.find((p) => p.id === view.winnerId)
    : null;
  const loser = view.loserId
    ? view.players.find((p) => p.id === view.loserId)
    : null;

  const renderPeekChambers = (playerId: string, shots: number) => {
    if (!peekData || view.phase === 'OVER') return null;
    const bulletIdx = peekData.playerBullets[playerId];
    if (typeof bulletIdx !== 'number') return null;
    const lockedAfterShot =
      view.phase === 'ROULETTE' &&
      view.loserId === playerId &&
      view.rouletteResult !== null;

    return (
      <div className="peek-chambers" data-testid={`peek-chambers-${playerId}`}>
        {[0, 1, 2, 3, 4, 5].map((idx) => {
          const isFired = idx < shots;
          const isLive = idx === bulletIdx;
          const disabled = isFired || lockedAfterShot;
          return (
            <button
              key={idx}
              type="button"
              disabled={disabled}
              data-testid={`peek-chamber-${playerId}-${idx}`}
              className={[
                'peek-chamber',
                isFired
                  ? 'peek-chamber-fired'
                  : isLive
                    ? 'peek-chamber-live'
                    : 'peek-chamber-open',
              ].join(' ')}
              onClick={() => {
                if (!disabled) {
                  onSetBulletIndex(playerId, idx);
                }
              }}
            >
              {idx + 1}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="game-table">
      {isHost && view.phase !== 'OVER' && (
        <div className="host-corner-actions">
          <button
            type="button"
            className="btn-corner-return"
            data-testid="return-lobby-corner-btn"
            onClick={() => setConfirmReturnOpen(true)}
          >
            返回大厅
          </button>
        </div>
      )}

      {confirmReturnOpen && (
        <div className="confirm-backdrop" role="dialog" aria-modal="true">
          <div className="confirm-card">
            <div className="confirm-title">确认返回组队大厅？</div>
            <div className="confirm-desc">
              将结束当前牌局并重置手牌与左轮弹巢，所有玩家保持房间连接。
            </div>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setConfirmReturnOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                data-testid="confirm-return-lobby-btn"
                onClick={() => {
                  setConfirmReturnOpen(false);
                  onReturnToLobby();
                }}
              >
                确认返回
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Opponents Bar */}
      <header className="top-status-area">
        <div className="opponents-bar">
          {activeOpponents.map((opp) => {
            const isTurn =
              view.phase === 'PLAYING' && view.currentTurnId === opp.id;
            const isShooter =
              (view.phase === 'REVEAL' || view.phase === 'ROULETTE') &&
              view.loserId === opp.id;
            const oppPeekHand =
              peekData && opp.alive && view.phase !== 'OVER'
                ? peekData.playerHands[opp.id]
                : undefined;
            return (
              <div
                key={opp.id}
                className={[
                  'opp-chip',
                  isTurn ? 'opp-turn' : '',
                  isShooter ? 'opp-danger' : '',
                  !opp.alive ? 'opp-dead' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="opp-head">
                  <span
                    className={`mini-dot ${opp.online ? 'online' : 'offline'}`}
                  />
                  <span className="opp-name">
                    {opp.alive ? opp.name : `💀 ${opp.name}`}
                  </span>
                </div>
                <div className="opp-stats">
                  <span>🃏 {opp.handCount}</span>
                  <span>🔫 {opp.shots}/6</span>
                </div>
                {oppPeekHand && (
                  <div className="opp-peek-hand" data-testid={`peek-hand-${opp.id}`}>
                    {oppPeekHand.length > 0
                      ? oppPeekHand.map((card, idx) => {
                          const isLie =
                            view.targetCard !== null &&
                            card !== view.targetCard &&
                            card !== 'JOKER';
                          return (
                            <span
                              key={idx}
                              className={isLie ? 'peek-card peek-lie' : 'peek-card'}
                            >
                              {cardLabel(card)}
                            </span>
                          );
                        })
                      : <span className="peek-card">空</span>}
                  </div>
                )}
                {opp.alive && renderPeekChambers(opp.id, opp.shots)}
              </div>
            );
          })}
        </div>
        {waitingPlayers.length > 0 && (
          <div className="waiting-strip" data-testid="waiting-strip">
            {waitingPlayers.map((wp) => (
              <span key={wp.id} className="waiting-pill">
                👀 候场: {wp.name}
              </span>
            ))}
          </div>
        )}
      </header>

      {/* Center Felt Stage */}
      <main className="table-center">
        <div className="center-meta">
          <span className="round-pill">
            房 {view.roomCode} · 第 {view.roundNumber} 轮
          </span>
          {reconnecting && (
            <span className="reconnect-pill">正在重连房主…</span>
          )}
        </div>

        {errorText && (
          <div className="inline-toast" role="alert">
            {errorText}
          </div>
        )}

        <div className="center-stage-row">
          {/* Target Card */}
          {view.targetCard && view.phase !== 'OVER' && (
            <div className="target-box">
              <span className="target-label">本轮真牌</span>
              <div className="poker-card poker-card-target" data-testid="target-card">
                <span className="card-rank">{view.targetCard}</span>
                <span className="card-sub">TARGET</span>
              </div>
            </div>
          )}

          {/* Dynamic Table Zone */}
          <div className="stage-zone">
            {view.phase === 'PLAYING' && (
              <div className="table-pile">
                {view.lastPlay ? (
                  <>
                    <div className="pile-caption">
                      {view.lastPlay.playerName} 扣出 {view.lastPlay.count} 张
                    </div>
                    <div className="card-row-tight">
                      {Array.from({ length: view.lastPlay.count }).map((_, i) => (
                        <div key={i} className="poker-card poker-card-back">
                          <span>?</span>
                        </div>
                      ))}
                    </div>
                    {peekData?.lastPlayCards && (
                      <div className="table-peek-row" data-testid="peek-last-play">
                        {peekData.lastPlayCards.map((card, idx) => {
                          const isLie =
                            view.targetCard !== null &&
                            card !== view.targetCard &&
                            card !== 'JOKER';
                          return (
                            <span
                              key={idx}
                              className={isLie ? 'peek-card peek-lie' : 'peek-card'}
                            >
                              {cardLabel(card)}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="pile-empty">牌桌空置，等待先手出牌</div>
                )}
              </div>
            )}

            {view.phase === 'REVEAL' && view.lastPlay && (
              <div className="reveal-box" data-testid="reveal-box">
                <div className="pile-caption">
                  亮牌验真（{view.lastPlay.playerName}）
                </div>
                <div className="card-row-tight">
                  {(view.lastPlay.revealedCards ?? []).map((card, i) => {
                    const isReal =
                      card === view.targetCard || card === 'JOKER';
                    return (
                      <div
                        key={i}
                        className={`poker-card poker-card-reveal ${
                          isReal ? 'card-truth' : 'card-lie'
                        }`}
                      >
                        <span className="card-rank">{cardLabel(card)}</span>
                        <span className="card-verdict">
                          {isReal ? '真' : '假'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {view.phase === 'ROULETTE' && (
              <div className="roulette-box" data-testid="roulette-box">
                <div className="revolver-icon">
                  {view.rouletteResult?.hit ? '💥' : '🔫'}
                </div>
                <div className="chamber-dots">
                  {Array.from({ length: 6 }).map((_, idx) => {
                    const firedCount =
                      view.rouletteResult?.shotsAfter ?? loser?.shots ?? 0;
                    const fired = idx < firedCount;
                    const isBang =
                      view.rouletteResult?.hit && idx === firedCount - 1;
                    return (
                      <span
                        key={idx}
                        className={[
                          'chamber',
                          fired ? 'chamber-fired' : '',
                          isBang ? 'chamber-bang' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      />
                    );
                  })}
                </div>
                <div className="roulette-caption">
                  {view.rouletteResult
                    ? view.rouletteResult.hit
                      ? `${view.rouletteResult.shooterName} 中弹淘汰！`
                      : `${view.rouletteResult.shooterName} 咔哒空枪，逃过一劫！`
                    : `等待 ${loser?.name ?? '受罚者'} 扣动扳机…`}
                </div>
              </div>
            )}

            {view.phase === 'OVER' && (
              <div className="over-box" data-testid="over-box">
                <div className="trophy-icon">🏆</div>
                <div className="winner-title">
                  {winner
                    ? `${winner.id === view.myId ? '你' : winner.name} 赢得酒局！`
                    : '对局结束'}
                </div>
                <div className="over-actions">
                  {isHost ? (
                    <div className="over-primary-row">
                      <button
                        type="button"
                        className="btn btn-gold btn-over-half"
                        disabled={view.players.length < 2}
                        onClick={onRematch}
                      >
                        再来一局
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-over-half"
                        data-testid="return-lobby-over-btn"
                        onClick={onReturnToLobby}
                      >
                        返回大厅
                      </button>
                    </div>
                  ) : (
                    <div className="waiting-host">等待房主开启下一局…</div>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={onLeave}
                  >
                    {isHost ? '离开牌桌' : '退出房间'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="battle-ticker" data-testid="battle-ticker">
          {view.lastEventText}
        </div>
      </main>

      {/* Bottom Self Hand & Action Panel */}
      <footer className="my-panel">
        <div className="my-status-bar">
          <div className="my-identity">
            <span className="my-name">
              {isWaiting
                ? `${me?.name ?? ''}（候场）`
                : me?.alive
                  ? me.name
                  : `💀 ${me?.name ?? ''}（已淘汰）`}
            </span>
            {!isWaiting && <span className="my-shots">🔫 {me?.shots ?? 0}/6</span>}
            {me && !isWaiting && me.alive && renderPeekChambers(me.id, me.shots)}
          </div>
          <div className="turn-indicator">
            {isWaiting ? (
              <span className="badge-gold">观战候场</span>
            ) : !me?.alive ? (
              <span className="badge-muted">观战中</span>
            ) : isMyRoulette ? (
              <span className="badge-danger">轮到你扣扳机！</span>
            ) : isMyTurn ? (
              view.mustCallLiar ? (
                <span className="badge-danger">只剩你持牌 · 必须质疑</span>
              ) : (
                <span className="badge-gold">轮到你行动</span>
              )
            ) : (
              <span className="badge-muted">
                {view.phase === 'PLAYING'
                  ? `等待 ${
                      view.players.find((p) => p.id === view.currentTurnId)
                        ?.name ?? ''
                    }`
                  : view.phase === 'OVER'
                    ? '本局已结束'
                    : '等待结算…'}
              </span>
            )}
          </div>
        </div>

        {/* Spectator Waiting Banner */}
        {isWaiting ? (
          <div className="spectator-waiting-banner" data-testid="waiting-banner">
            <span>观战候场中 · 下一局或房主返回大厅后自动加入</span>
            {!isHost && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                data-testid="spectator-leave-btn"
                onClick={onLeave}
              >
                退出房间
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Hand cards */}
            {me?.alive && view.phase !== 'OVER' && (
              <div className="hand-row" data-testid="my-hand">
                {view.myHand.length === 0 ? (
                  <div className="hand-empty">你已出完手牌，等待本轮结算</div>
                ) : (
                  view.myHand.map((card, idx) => {
                    const isSelected = selected.includes(idx);
                    const isMatch =
                      card === view.targetCard || card === 'JOKER';
                    return (
                      <button
                        key={`${idx}-${card}`}
                        type="button"
                        disabled={!isMyTurn || view.mustCallLiar}
                        onClick={() => toggleCard(idx)}
                        className={[
                          'poker-card poker-card-hand',
                          isSelected ? 'card-selected' : '',
                          isMatch ? 'card-match' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <span className="card-rank">{cardLabel(card)}</span>
                        <span className="card-sub">{cardSub(card)}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {/* Action Buttons */}
            {isMyRoulette ? (
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-trigger"
                  data-testid="pull-trigger-btn"
                  onClick={onPullTrigger}
                >
                  🔫 扣动扳机（第 {(me?.shots ?? 0) + 1}/6 枪）
                </button>
              </div>
            ) : view.phase === 'PLAYING' && me?.alive ? (
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-gold btn-action"
                  data-testid="play-btn"
                  disabled={!canPlay}
                  onClick={() => {
                    if (canPlay) {
                      onPlayCards([...selected].sort((a, b) => a - b));
                    }
                  }}
                >
                  {view.mustCallLiar
                    ? '禁止出牌'
                    : `出牌${selected.length > 0 ? ` (${selected.length})` : ''}`}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-action"
                  data-testid="call-liar-btn"
                  disabled={!canCallLiar}
                  onClick={onCallLiar}
                >
                  质疑！
                </button>
              </div>
            ) : (
              !me?.alive &&
              !isHost &&
              view.phase !== 'OVER' && (
                <div className="spectator-leave-row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    data-testid="eliminated-leave-btn"
                    onClick={onLeave}
                  >
                    退出房间
                  </button>
                </div>
              )
            )}
          </>
        )}
      </footer>
    </div>
  );
};
