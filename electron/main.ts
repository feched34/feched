import { app, BrowserWindow, shell, session } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Uygulama canlı siteyi açar; böylece sunucu, veritabanı ya da gizli anahtar
// kullanıcının bilgisayarına hiç gelmez ve site güncellenince uygulama da güncellenir.
const APP_URL = process.env.GOCCORD_URL || 'https://feched.onrender.com';
const APP_ORIGIN = new URL(APP_URL).origin;

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'Goccord',
    icon: path.join(__dirname, '..', 'client', 'public', 'logo.png'),
    backgroundColor: '#0d0f1e',
    autoHideMenuBar: true,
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

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  // Mikrofon gibi izinler yalnızca Goccord'a verilir.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const origin = new URL(webContents.getURL()).origin;
    callback(origin === APP_ORIGIN && ['media', 'clipboard-sanitized-write', 'notifications', 'fullscreen'].includes(permission));
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
