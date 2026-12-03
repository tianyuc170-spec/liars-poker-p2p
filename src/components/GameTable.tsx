import React, { useEffect, useState } from 'react';
import type { Card, RoomView } from '../game/types.ts';

interface GameTableProps {
  view: RoomView;
  isHost: boolean;
  reconnecting: boolean;
  errorText: string | null;
  onPlayCards: (indices: number[]) => void;
  onCallLiar: () => void;
  onPullTrigger: () => void;
  onRematch: () => void;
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
  onPlayCards,
  onCallLiar,
  onPullTrigger,
  onRematch,
  onLeave,
}) => {
  const [selected, setSelected] = useState<number[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [view.roundNumber, view.myHand.length, view.phase]);

  const me = view.players.find((p) => p.id === view.myId);
  const opponents = view.players.filter((p) => p.id !== view.myId);
  const isMyTurn =
    view.phase === 'PLAYING' && view.currentTurnId === view.myId;
  const isMyRoulette =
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

  return (
    <div className="game-table">
      {/* Top Opponents Bar */}
      <header className="opponents-bar">
        {opponents.map((opp) => {
          const isTurn =
            view.phase === 'PLAYING' && view.currentTurnId === opp.id;
          const isShooter =
            (view.phase === 'REVEAL' || view.phase === 'ROULETTE') &&
            view.loserId === opp.id;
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
            </div>
          );
        })}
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
                    <button
                      type="button"
                      className="btn btn-gold btn-lg"
                      onClick={onRematch}
                    >
                      再来一局
                    </button>
                  ) : (
                    <div className="waiting-host">等待房主开启下一局…</div>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={onLeave}
                  >
                    离开牌桌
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
              {me?.alive ? me.name : `💀 ${me?.name ?? ''}（已淘汰）`}
            </span>
            <span className="my-shots">🔫 {me?.shots ?? 0}/6</span>
          </div>
          <div className="turn-indicator">
            {!me?.alive ? (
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
        ) : (
          view.phase === 'PLAYING' &&
          me?.alive && (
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
          )
        )}
      </footer>
    </div>
  );
};
