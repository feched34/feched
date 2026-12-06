import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  version: process.versions.electron,
  quit: () => ipcRenderer.send('app-quit'),
  // Oyundayken de çalışan bas-konuş: tuş adı (KeyboardEvent.code) ya da kapatmak için null.
  setGlobalPTT: (code: string | null): Promise<boolean> => ipcRenderer.invoke('ptt:set', code),
  onGlobalPTT: (callback: (pressed: boolean) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, pressed: boolean) => callback(Boolean(pressed));
    ipcRenderer.on('ptt:state', listener);
    return () => { ipcRenderer.removeListener('ptt:state', listener); };
  },
});
