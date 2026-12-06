// Oyun ya da başka bir pencere öndeyken de bas-konuş tuşunu yakalar.
// Tarayıcı odak dışındayken tuş olaylarını göremez; bu yüzden işletim sistemi düzeyinde
// bir klavye kancası (uiohook) kullanılır. Yalnızca bas-konuş açıkken çalışır ve yalnızca
// seçilen tuşun basılıp bırakıldığını bildirir, başka hiçbir tuş kaydedilmez.

type Hook = {
  uIOhook: {
    on(event: 'keydown' | 'keyup', fn: (e: { keycode: number }) => void): unknown;
    removeAllListeners(event?: string): unknown;
    start(): void;
    stop(): void;
  };
  UiohookKey: Record<string, number>;
};

let hook: Hook | null = null;
let running = false;
let targetKey: number | null = null;
let pressed = false;

// Tarayıcının KeyboardEvent.code adını uiohook tuş koduna çevirir.
export function domCodeToKeycode(code: string, keys: Record<string, number>): number | null {
  const aliases: Record<string, string> = {
    ControlLeft: 'Ctrl', ControlRight: 'CtrlRight',
    AltLeft: 'Alt', AltRight: 'AltRight',
    ShiftLeft: 'Shift', ShiftRight: 'ShiftRight',
    MetaLeft: 'Meta', MetaRight: 'MetaRight',
  };
  const name = aliases[code]
    ?? code.replace(/^Key([A-Z])$/, '$1').replace(/^Digit(\d)$/, '$1');
  const value = keys[name];
  return typeof value === 'number' ? value : null;
}

async function loadHook(): Promise<Hook> {
  if (hook) return hook;
  const mod = (await import('uiohook-napi')) as unknown as Hook & { default?: Hook };
  hook = mod.default ?? mod;
  return hook;
}

/**
 * code null ise kanca durdurulur. onChange yalnızca durum değişince çağrılır.
 * Kanca yüklenemezse (ör. desteklenmeyen sistem) false döner; uygulama normal çalışmaya devam eder.
 */
export async function setGlobalPTT(code: string | null, onChange: (pressed: boolean) => void): Promise<boolean> {
  try {
    const h = await loadHook();
    h.uIOhook.removeAllListeners('keydown');
    h.uIOhook.removeAllListeners('keyup');
    if (pressed) { pressed = false; onChange(false); }

    targetKey = code ? domCodeToKeycode(code, h.UiohookKey) : null;
    if (targetKey === null) {
      if (running) { h.uIOhook.stop(); running = false; }
      return code === null;
    }

    h.uIOhook.on('keydown', (e) => {
      if (e.keycode === targetKey && !pressed) { pressed = true; onChange(true); }
    });
    h.uIOhook.on('keyup', (e) => {
      if (e.keycode === targetKey && pressed) { pressed = false; onChange(false); }
    });
    if (!running) { h.uIOhook.start(); running = true; }
    return true;
  } catch (err) {
    console.error('[Electron] Global bas-konuş başlatılamadı:', err);
    return false;
  }
}

export function stopGlobalPTT(): void {
  if (hook && running) {
    hook.uIOhook.stop();
    running = false;
  }
}
