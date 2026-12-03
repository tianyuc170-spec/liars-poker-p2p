import {
  decodeRelayPayload,
  encodeRelayPayload,
  extractRelayParamFromHash,
  type BoundRelayConfig,
} from './relay.ts';

const UID_STORAGE_KEY = 'liars_poker_uid';
const NAME_STORAGE_PREFIX = 'liars_poker_name_';
const GUEST_SESSION_PREFIX = 'liars_poker_guest_room_';

export interface InitialInviteContext {
  roomCode: string;
  lanFromUrl: boolean;
  boundRelay: BoundRelayConfig | null;
}

function createRandomUid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `u-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function getPlayerId(): string {
  const params = new URLSearchParams(window.location.search);
  const urlUid = params.get('uid')?.trim();
  if (urlUid && urlUid.length > 0) {
    return urlUid.slice(0, 32);
  }

  try {
    const existing = window.localStorage.getItem(UID_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing.trim();
    }
    const created = createRandomUid();
    window.localStorage.setItem(UID_STORAGE_KEY, created);
    return created;
  } catch {
    return createRandomUid();
  }
}

export function getInitialRoomFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room')?.trim() ?? '';
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length === 4 ? digits : '';
}

export function consumeInitialInvite(): InitialInviteContext {
  const params = new URLSearchParams(window.location.search);
  const roomRaw = params.get('room')?.trim() ?? '';
  const digits = roomRaw.replace(/\D/g, '').slice(0, 4);
  const roomCode = digits.length === 4 ? digits : '';
  const lanFromUrl = params.get('lan') === '1';

  const rawRelay = extractRelayParamFromHash(window.location.hash);
  if (rawRelay !== null || window.location.hash.includes('relay=')) {
    try {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search,
      );
    } catch {
      // ignore history errors
    }
  }

  let boundRelay: BoundRelayConfig | null = null;
  if (roomCode && !lanFromUrl && rawRelay) {
    const decoded = decodeRelayPayload(rawRelay);
    if (decoded && decoded.length > 0) {
      boundRelay = {
        boundRoomId: roomCode,
        iceServers: decoded,
      };
    }
  }

  return {
    roomCode,
    lanFromUrl,
    boundRelay,
  };
}

export function getSavedName(uid: string): string {
  try {
    return window.localStorage.getItem(`${NAME_STORAGE_PREFIX}${uid}`) ?? '';
  } catch {
    return '';
  }
}

export function saveName(uid: string, name: string): void {
  try {
    const trimmed = name.trim().slice(0, 16);
    if (trimmed) {
      window.localStorage.setItem(`${NAME_STORAGE_PREFIX}${uid}`, trimmed);
    }
  } catch {
    // ignore storage errors
  }
}

export function getGuestSessionRoom(uid: string): string {
  try {
    return window.sessionStorage.getItem(`${GUEST_SESSION_PREFIX}${uid}`) ?? '';
  } catch {
    return '';
  }
}

export function saveGuestSessionRoom(uid: string, roomCode: string): void {
  try {
    window.sessionStorage.setItem(`${GUEST_SESSION_PREFIX}${uid}`, roomCode);
  } catch {
    // ignore storage errors
  }
}

export function clearGuestSessionRoom(uid: string): void {
  try {
    window.sessionStorage.removeItem(`${GUEST_SESSION_PREFIX}${uid}`);
  } catch {
    // ignore storage errors
  }
}

export function syncRoomQueryParam(
  roomCode: string | null,
  lanMode?: boolean,
): void {
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    if (roomCode && /^\d{4}$/.test(roomCode)) {
      url.searchParams.set('room', roomCode);
      if (lanMode === true) {
        url.searchParams.set('lan', '1');
      } else if (lanMode === false) {
        url.searchParams.delete('lan');
      }
    } else {
      url.searchParams.delete('room');
      url.searchParams.delete('lan');
    }
    window.history.replaceState(null, '', url.pathname + url.search);
  } catch {
    // ignore history errors
  }
}

export function buildInviteUrl(
  roomCode: string,
  relayTurnServers: RTCIceServer[] | null = null,
): string {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set('room', roomCode);
  if (relayTurnServers && relayTurnServers.length > 0) {
    url.hash = `relay=${encodeRelayPayload(relayTurnServers)}`;
  } else {
    url.searchParams.set('lan', '1');
  }
  return url.toString();
}
