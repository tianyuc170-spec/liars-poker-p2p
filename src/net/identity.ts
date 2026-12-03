const UID_STORAGE_KEY = 'liars_poker_uid';
const NAME_STORAGE_PREFIX = 'liars_poker_name_';
const GUEST_SESSION_PREFIX = 'liars_poker_guest_room_';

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

export function syncRoomQueryParam(roomCode: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (roomCode && /^\d{4}$/.test(roomCode)) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // ignore history errors
  }
}

export function buildInviteUrl(roomCode: string): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('uid');
  url.searchParams.set('room', roomCode);
  return url.toString();
}
