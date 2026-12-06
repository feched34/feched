import { app, BrowserWindow, shell, session, ipcMain, Tray, Menu, nativeImage, desktopCapturer, dialog, Notification } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
import { setGlobalPTT, stopGlobalPTT } from './global-ptt';
import { setupAutoUpdate, checkForUpdates } from './updater';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Uygulama canlı siteyi açar; böylece sunucu, veritabanı ya da gizli anahtar
// kullanıcının bilgisayarına hiç gelmez ve site güncellenince uygulama da güncellenir.
const APP_URL = process.env.GOCCORD_URL || 'https://feched.onrender.com';
const APP_ORIGIN = new URL(APP_URL).origin;
const ICON_PATH = path.join(__dirname, '..', 'client', 'public', 'logo.png');
// Windows ile açılışta pencere gösterilmeden tepsiye yerleşir.
const START_HIDDEN = process.argv.includes('--hidden');
// Microsoft Store sürümü: güncellemeleri ve imzayı mağaza yönetir.
const IS_STORE = process.windowsStore === true;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let trayHintShown = false;

// İkinci kez açılırsa yeni pencere yerine mevcut olan öne gelir.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
}

// Windows bildirimlerinin uygulama adıyla görünmesi için. Mağaza sürümünde bu kimliği paket verir.
if (!IS_STORE) app.setAppUserModelId('com.goccord.app');

function showWindow(): void {
  if (!mainWindow) {
    createWindow(true);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(show = !START_HIDDEN): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'Goccord',
    icon: ICON_PATH,
    backgroundColor: '#0d0f1e',
    autoHideMenuBar: true,
    show,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Arka plandayken (oyun açıkken) ses ve zamanlayıcılar yavaşlatılmasın.
      backgroundThrottling: false,
    },
  });

  // Dış linkleri tarayıcıda aç
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // Pencere yalnızca Goccord'u gösterir; başka bir siteye gidilirse tarayıcıda açılır.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== APP_ORIGIN) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });

  void mainWindow.loadURL(APP_URL);

  // Kapat düğmesi uygulamayı kapatmaz, tepsiye indirir; görüşme sürer.
  mainWindow.on('close', (event) => {
    if (quitting || !tray) return;
    event.preventDefault();
    mainWindow?.hide();
    if (!trayHintShown && Notification.isSupported()) {
      trayHintShown = true;
      new Notification({ title: 'Goccord arka planda', body: 'Görüşme sürüyor. Tamamen kapatmak için tepsideki simgeden Çıkış\'ı seç.', icon: ICON_PATH }).show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function autoStartEnabled(): boolean {
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}

function setAutoStart(enabled: boolean): void {
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    { label: 'Goccord\'u aç', click: () => showWindow() },
    { type: 'separator' },
    // Mağaza paketlerinde açılışta başlatma Windows Ayarlar > Uygulamalar > Başlangıç'tan yönetilir.
    ...(IS_STORE ? [] : [{
      label: 'Bilgisayar açılınca başlat',
      type: 'checkbox',
      checked: autoStartEnabled(),
      enabled: app.isPackaged,
      click: (item: Electron.MenuItem) => { setAutoStart(item.checked); tray?.setContextMenu(buildTrayMenu()); },
    } as Electron.MenuItemConstructorOptions,
    { label: 'Güncellemeleri denetle', enabled: app.isPackaged, click: () => void checkForUpdates(true) }]),
    { label: `Sürüm ${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    { label: 'Çıkış', click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray(): void {
  const image = nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip('Goccord');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => showWindow());
}

// Ekran paylaşımı: Electron'da tarayıcının seçim penceresi yok; ekran ve pencereler
// listelenip kullanıcıya sorulur. Sistem sesi de (Windows) paylaşılır.
function setupScreenShare(): void {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const origin = new URL(request.frame?.url ?? '').origin;
      if (origin !== APP_ORIGIN) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const choices = sources.filter(s => s.name && s.name !== 'Goccord').slice(0, 10);
      if (choices.length === 0) return callback({});
      const parent = mainWindow ?? undefined;
      const options = {
        type: 'question' as const,
        title: 'Ekran paylaş',
        message: 'Neyi paylaşmak istiyorsun?',
        buttons: [...choices.map(s => (s.id.startsWith('screen:') ? `Ekran: ${s.name}` : s.name.slice(0, 60))), 'Vazgeç'],
        cancelId: choices.length,
        noLink: true,
      };
      const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      const picked = choices[response];
      if (!picked) return callback({});
      callback({ video: picked, ...(process.platform === 'win32' && request.audioRequested ? { audio: 'loopback' as const } : {}) });
    } catch (error) {
      console.error('Ekran paylaşımı başlatılamadı:', error);
      callback({});
    }
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  // Mikrofon, kamera ve bildirim izinleri yalnızca Goccord'a verilir.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const origin = new URL(webContents.getURL()).origin;
    callback(origin === APP_ORIGIN && ['media', 'display-capture', 'clipboard-sanitized-write', 'notifications', 'fullscreen'].includes(permission));
  });

  // Bas-konuş tuşu sayfadan gelir; pencere odaktayken sayfanın kendi dinleyicisi
  // çalıştığı için global olaylar yalnızca pencere arka plandayken iletilir.
  ipcMain.handle('ptt:set', (event, code: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    if (new URL(event.sender.getURL()).origin !== APP_ORIGIN) return false;
    const key = typeof code === 'string' && /^[A-Za-z0-9]{1,24}$/.test(code) ? code : null;
    return setGlobalPTT(key, (pressed) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (pressed && mainWindow.isFocused()) return;
      mainWindow.webContents.send('ptt:state', pressed);
    });
  });

  // Bildirime tıklanınca ya da sayfa isteyince pencere öne gelir.
  ipcMain.on('app:show', (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) showWindow();
  });

  ipcMain.on('app-quit', (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) {
      quitting = true;
      app.quit();
    }
  });

  setupScreenShare();
  createWindow();
  createTray();
  if (app.isPackaged && !IS_STORE) setupAutoUpdate(() => mainWindow);

  app.on('activate', () => showWindow());
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  stopGlobalPTT();
  tray?.destroy();
  tray = null;
});
