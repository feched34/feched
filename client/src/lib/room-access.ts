// Oda sahibi anahtarı ve oda şifresi bu cihazda saklanır; tekrar girerken sorulmaz.
const KEY = 'goccord_room_access';

type Access = { ownerKey?: string; password?: string };

function readAll(): Record<string, Access> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export function roomAccess(room: string): Access {
  return readAll()[room.trim().toLowerCase()] ?? {};
}

export function saveRoomAccess(room: string, access: Access): void {
  const all = readAll();
  const id = room.trim().toLowerCase();
  const next = { ...all[id], ...access };
  if (!next.password) delete next.password;
  all[id] = next;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
}

export function forgetRoomPassword(room: string): void {
  const all = readAll();
  const id = room.trim().toLowerCase();
  if (all[id]) {
    delete all[id].password;
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
  }
}
