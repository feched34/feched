const STORAGE_KEY = 'goccord_participant_volumes';

export const DEFAULT_PARTICIPANT_VOLUME = 100;
export const MAX_PARTICIPANT_VOLUME = 200;

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return DEFAULT_PARTICIPANT_VOLUME;
  return Math.max(0, Math.min(MAX_PARTICIPANT_VOLUME, Math.round(volume)));
}

// Ses öğesi en fazla %100 çalabilir; üstü için ayrı bir kazanç gerekir.
export function playbackLevels(volume: number, deafened: boolean): { element: number; boost: number | null } {
  if (deafened) return { element: 0, boost: null };
  const level = clampVolume(volume);
  return level <= 100 ? { element: level / 100, boost: null } : { element: 1, boost: level / 100 };
}

// Kimlikteki zaman damgası her girişte değişir; ayar kişinin adına bağlı kalsın.
export function volumeKey(identity: string): string {
  const index = identity.lastIndexOf('_');
  return (index > 0 ? identity.slice(0, index) : identity).toLowerCase();
}

export function loadVolumes(): Record<string, number> {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

export function savedVolume(identity: string): number {
  const value = loadVolumes()[volumeKey(identity)];
  return typeof value === 'number' ? clampVolume(value) : DEFAULT_PARTICIPANT_VOLUME;
}

export function saveVolume(identity: string, volume: number): void {
  try {
    const volumes = loadVolumes();
    volumes[volumeKey(identity)] = clampVolume(volume);
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(volumes));
  } catch {
    /* Depolama kapalıysa ayar yalnızca bu oturumda geçerli kalır. */
  }
}
