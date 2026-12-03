import React from 'react';

interface HomeScreenProps {
  name: string;
  onNameChange: (val: string) => void;
  roomCodeInput: string;
  onRoomCodeChange: (val: string) => void;
  busyText: string | null;
  errorText: string | null;
  canRetry: boolean;
  onCreateRoom: () => void;
  onJoinRoom: () => void;
  onRetry: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  name,
  onNameChange,
  roomCodeInput,
  onRoomCodeChange,
  busyText,
  errorText,
  canRetry,
  onCreateRoom,
  onJoinRoom,
  onRetry,
}) => {
  const isBusy = busyText !== null;
  const cleanRoom = roomCodeInput.replace(/\D/g, '').slice(0, 4);

  return (
    <div className="screen-scroll-safe home-screen">
      <div className="tavern-card home-card">
        <div className="brand-header">
          <div className="brand-badge">LIAR&apos;S TAVERN · P2P</div>
          <h1 className="brand-title">骗子酒馆</h1>
          <p className="brand-subtitle">2~4 人极简网页直连开黑 · 左轮赌命</p>
        </div>

        <div className="form-group">
          <label className="field-label" htmlFor="nickname-input">
            你的酒桌昵称
          </label>
          <input
            id="nickname-input"
            className="tavern-input"
            type="text"
            maxLength={16}
            placeholder="输入昵称（如：老K）"
            value={name}
            disabled={isBusy}
            onChange={(e) => onNameChange(e.target.value)}
          />
        </div>

        <button
          type="button"
          className="btn btn-gold btn-lg"
          disabled={isBusy}
          onClick={onCreateRoom}
        >
          {busyText === 'CREATING' ? '正在创建房间…' : '创建房间（当房主）'}
        </button>

        <div className="divider-row">
          <span className="divider-line" />
          <span className="divider-text">或输入 4 位房间号加入</span>
          <span className="divider-line" />
        </div>

        <div className="join-row">
          <input
            id="room-code-input"
            className="tavern-input room-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            placeholder="4位数字"
            value={cleanRoom}
            disabled={isBusy}
            onChange={(e) =>
              onRoomCodeChange(e.target.value.replace(/\D/g, '').slice(0, 4))
            }
          />
          <button
            type="button"
            className="btn btn-secondary btn-join"
            disabled={isBusy || cleanRoom.length !== 4}
            onClick={onJoinRoom}
          >
            {busyText === 'JOINING' ? '连接中…' : '加入房间'}
          </button>
        </div>

        {errorText && (
          <div className="alert-banner" role="alert">
            <span>{errorText}</span>
            {canRetry && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={onRetry}
              >
                重试连接
              </button>
            )}
          </div>
        )}

        <div className="rules-mini">
          <div>🃏 共 20 张牌：6A / 6K / 6Q / 2 JOKER（万能）</div>
          <div>🎭 轮流出 1~3 张暗牌，上家可疑就直接「质疑」</div>
          <div>🔫 抓到说谎或误疑者扣动左轮，1/6 实弹淘汰</div>
        </div>
      </div>
    </div>
  );
};
