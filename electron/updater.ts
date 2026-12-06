import { app, dialog, type BrowserWindow } from 'electron';
import electronUpdater from 'electron-updater';

// Masaüstü kabuğunun güncellemesi: GitHub Releases'teki latest.yml denetlenir,
// yeni sürüm arka planda indirilir ve kullanıcı onaylayınca kurulur.
// Site (arayüz) zaten her açılışta canlı sunucudan geldiği için bu yalnızca kabuk içindir.
const { autoUpdater } = electronUpdater;

let getWindow: () => BrowserWindow | null = () => null;
let manualCheck = false;

async function ask(options: Electron.MessageBoxOptions) {
  const win = getWindow();
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

export function setupAutoUpdate(windowGetter: () => BrowserWindow | null): void {
  getWindow = windowGetter;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', async (info) => {
    const { response } = await ask({
      type: 'info',
      title: 'Güncelleme hazır',
      message: `Goccord ${info.version} indirildi.`,
      detail: 'Şimdi yeniden başlatıp kurabilirsin. Sonra dersen uygulamayı kapatınca kurulur.',
      buttons: ['Yeniden başlat', 'Sonra'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) setImmediate(() => autoUpdater.quitAndInstall());
  });

  autoUpdater.on('update-not-available', () => {
    if (!manualCheck) return;
    manualCheck = false;
    void ask({ type: 'info', title: 'Güncelleme', message: `En son sürümü kullanıyorsun (${app.getVersion()}).` });
  });

  autoUpdater.on('error', (error) => {
    console.error('Güncelleme denetlenemedi:', error);
    if (!manualCheck) return;
    manualCheck = false;
    void ask({ type: 'warning', title: 'Güncelleme', message: 'Güncelleme denetlenemedi.', detail: String(error?.message ?? error) });
  });

  void checkForUpdates(false);
  // Uygulama günlerce açık kalabilir; 6 saatte bir yeniden bakılır.
  setInterval(() => void checkForUpdates(false), 6 * 60 * 60 * 1000);
}

export async function checkForUpdates(manual: boolean): Promise<void> {
  manualCheck = manual;
  try {
    await autoUpdater.checkForUpdates();
  } catch {
    // Hata 'error' olayında ele alınır.
  }
}
