import React, { useState } from 'react';
import type { RoomView } from '../game/types.ts';

interface LobbyScreenProps {
  view: RoomView;
  isHost: boolean;
  isRelayRoom: boolean;
  inviteUrl: string;
  onStartGame: () => void;
  onKick: (targetId: string) => void;
  onLeave: () => void;
  errorText: string | null;
}

export const LobbyScreen: React.FC<LobbyScreenProps> = ({
  view,
  isHost,
  isRelayRoom,
  inviteUrl,
  onStartGame,
  onKick,
  onLeave,
  errorText,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = inviteUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } finally {
        document.body.removeChild(textarea);
      }
    }
  };

  const canStart = view.players.length >= 2 && view.players.length <= 4;

  return (
    <div className="screen-scroll-safe lobby-screen">
      <div className="tavern-card lobby-card">
        <div className="lobby-top">
          <div className="room-code-box">
            <span className="room-code-label">
              房间号 ·{' '}
              <span data-testid="room-mode-badge">
                {isRelayRoom
                  ? isHost
                    ? '🌐 跨网中继'
                    : '🌐 跨网联机'
                  : '🏠 仅局域网'}
              </span>
            </span>
            <span className="room-code-value" data-testid="room-code">
              {view.roomCode}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            data-testid="copy-invite-btn"
            onClick={handleCopyInvite}
          >
            {copied ? '✓ 已复制邀请链接' : '🔗 复制邀请链接'}
          </button>
        </div>

        <div className="seat-list">
          {[0, 1, 2, 3].map((slot) => {
            const p = view.players[slot];
            if (!p) {
              return (
                <div key={slot} className="seat-row seat-empty">
                  <span className="seat-index">#{slot + 1}</span>
                  <span className="seat-name">等待酒友加入…</span>
                </div>
              );
            }
            const isMe = p.id === view.myId;
            const isRoomHost = p.id === view.hostId;
            return (
              <div
                key={p.id}
                className={`seat-row ${isMe ? 'seat-me' : ''}`}
              >
                <span className="seat-index">#{slot + 1}</span>
                <span className="seat-name">
                  {p.name}
                  {isRoomHost && <span className="tag tag-gold">房主</span>}
                  {isMe && <span className="tag tag-self">我</span>}
                </span>
                <span
                  className={`status-dot ${p.online ? 'online' : 'offline'}`}
                  title={p.online ? '在线' : '离线'}
                >
                  {p.online ? '在线' : '掉线'}
                </span>
                {isHost && p.id !== view.myId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs btn-kick"
                    data-testid={`kick-btn-${p.id}`}
                    onClick={() => onKick(p.id)}
                  >
                    移出
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {errorText && (
          <div className="alert-banner" role="alert">
            <span>{errorText}</span>
          </div>
        )}

        <div className="lobby-actions">
          {isHost ? (
            <button
              type="button"
              className="btn btn-gold btn-lg"
              disabled={!canStart}
              onClick={onStartGame}
            >
              {canStart
                ? `开始对局（${view.players.length}/4 人）`
                : '至少需要 2 名玩家'}
            </button>
          ) : (
            <div className="waiting-host">等待房主点击「开始对局」…</div>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onLeave}
          >
            退出房间
          </button>
        </div>
      </div>
    </div>
  );
};
