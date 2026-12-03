export const PUBLIC_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.relay.metered.ca:80' },
];

const HOST_TURN_STORAGE_KEY = 'liars_poker_host_turn_servers';


export type ParseIceResult =
  | { ok: true; servers: RTCIceServer[] }
  | { ok: false; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidIceUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('stun:') ||
    trimmed.startsWith('turn:') ||
    trimmed.startsWith('turns:')
  );
}

export function validateIceServersArray(raw: unknown): ParseIceResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, message: '请输入非空的 iceServers JSON 数组' };
  }

  const normalized: RTCIceServer[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { ok: false, message: `第 ${i + 1} 项必须是对象` };
    }

    let urls: string | string[];
    if (typeof item.urls === 'string' && isValidIceUrl(item.urls)) {
      urls = item.urls.trim();
    } else if (
      Array.isArray(item.urls) &&
      item.urls.length > 0 &&
      item.urls.every(isValidIceUrl)
    ) {
      urls = item.urls.map((u) => u.trim());
    } else {
      return {
        ok: false,
        message: `第 ${i + 1} 项缺少有效的 stun:/turn:/turns: urls`,
      };
    }

    if (item.username !== undefined && typeof item.username !== 'string') {
      return { ok: false, message: `第 ${i + 1} 项 username 必须是字符串` };
    }
    if (item.credential !== undefined && typeof item.credential !== 'string') {
      return { ok: false, message: `第 ${i + 1} 项 credential 必须是字符串` };
    }

    const entry: RTCIceServer = { urls };
    if (typeof item.username === 'string' && item.username.length > 0) {
      entry.username = item.username;
    }
    if (typeof item.credential === 'string' && item.credential.length > 0) {
      entry.credential = item.credential;
    }
    normalized.push(entry);
  }

  return { ok: true, servers: normalized };
}

export function parseIceServersJson(input: string): ParseIceResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, message: '请先粘贴 iceServers JSON 数组' };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return validateIceServersArray(parsed);
  } catch {
    return { ok: false, message: 'JSON 格式无效，请粘贴标准 JSON 数组' };
  }
}

export function loadHostTurnServers(): RTCIceServer[] | null {
  try {
    const raw = window.localStorage.getItem(HOST_TURN_STORAGE_KEY);
    if (!raw) return null;
    const res = parseIceServersJson(raw);
    return res.ok ? res.servers : null;
  } catch {
    return null;
  }
}

export function saveHostTurnServers(servers: RTCIceServer[]): void {
  try {
    window.localStorage.setItem(HOST_TURN_STORAGE_KEY, JSON.stringify(servers));
  } catch {
    // ignore storage errors
  }
}

export function clearHostTurnServers(): void {
  try {
    window.localStorage.removeItem(HOST_TURN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function resolveHostIceConfig(
  relayEnabled: boolean,
  hostTurnServers: RTCIceServer[] | null,
): { isRelayMode: boolean; iceServers: RTCIceServer[] } {
  if (relayEnabled && hostTurnServers && hostTurnServers.length > 0) {
    return {
      isRelayMode: true,
      iceServers: [...PUBLIC_STUN_SERVERS, ...hostTurnServers],
    };
  }
  return {
    isRelayMode: false,
    iceServers: [],
  };
}

export function resolveGuestIceServers(
  lanOnly = false,
  ownTurnServers: RTCIceServer[] | null = null,
): RTCIceServer[] {
  if (lanOnly) {
    return [];
  }
  if (ownTurnServers && ownTurnServers.length > 0) {
    return [...PUBLIC_STUN_SERVERS, ...ownTurnServers];
  }
  return [...PUBLIC_STUN_SERVERS];
}
