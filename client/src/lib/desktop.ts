// Masaüstü uygulamasının (Electron) sayfaya açtığı özellikler; tarayıcıda undefined'dır.
export interface DesktopAPI {
  platform: string;
  version: string;
  setGlobalPTT?: (code: string | null) => Promise<boolean>;
  onGlobalPTT?: (callback: (pressed: boolean) => void) => () => void;
}

export function desktopAPI(): DesktopAPI | undefined {
  return typeof window === 'undefined' ? undefined : (window as unknown as { electronAPI?: DesktopAPI }).electronAPI;
}

export const isDesktopApp = (): boolean => desktopAPI() !== undefined;
