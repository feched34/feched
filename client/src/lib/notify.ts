// Sohbet bildirimleri. Pencere arka plandayken gelen mesajlar için işletim sisteminin
// bildirimi gösterilir. Masaüstü uygulamasında da aynı Notification API çalışır.
export type NotifyLevel = 'all' | 'mentions' | 'off';

const KEY = 'goccord.notify';

export function savedNotifyLevel(): NotifyLevel {
  try {
    const value = localStorage.getItem(KEY);
    if (value === 'all' || value === 'mentions' || value === 'off') return value;
  } catch {}
  return 'mentions';
}

export async function setNotifyLevel(level: NotifyLevel): Promise<NotifyLevel> {
  try { localStorage.setItem(KEY, level); } catch {}
  if (level !== 'off' && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    await Notification.requestPermission().catch(() => 'denied');
  }
  return level;
}

export function notificationsBlocked(): boolean {
  return typeof Notification === 'undefined' || Notification.permission === 'denied';
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function mentions(content: string, name: string): boolean {
  if (!name) return false;
  return new RegExp(`(^|\\s)@(${escapeRegExp(name)}|herkes|everyone)(?=$|[\\s.,!?:;])`, 'iu').test(content);
}

export function notifyMessage(options: { from: string; body: string; mentioned: boolean; room: string }): void {
  const level = savedNotifyLevel();
  if (level === 'off' || (level === 'mentions' && !options.mentioned)) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  try {
    const notification = new Notification(options.mentioned ? `${options.from} senden bahsetti` : options.from, {
      body: options.body.slice(0, 200),
      icon: '/logo.png',
      tag: `goccord-${options.room}`,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch {
    // Bazı tarayıcılar sayfadan doğrudan bildirime izin vermez; sessizce geçilir.
  }
}
