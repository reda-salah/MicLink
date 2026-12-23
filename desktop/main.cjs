const { app, BrowserWindow, ipcMain, Menu, shell, Tray } = require('electron');
const { execFile } = require('node:child_process');
const path = require('node:path');

// Prevent Chromium autoplay policies from silently blocking incoming WebRTC mic audio
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Keep audio timers running cleanly when minimized to the system tray
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const DEFAULT_SERVER_URL = process.env.MICLINK_SERVER_URL || 'http://localhost:3000/desktop';

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let isQuitting = false;

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getPreferredVirtualDeviceRegex() {
  // Matches a custom branded SysVAD/WaveRT endpoint or a licensed OEM virtual cable
  return /miclink.*(virtual|input|mic|cable)|vb-audio|cable input/i;
}

function checkWindowsVirtualAudioDriver() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({
        platform: process.platform,
        driverInstalled: false,
        deviceName: null,
        detail: 'Virtual microphone driver check is only available on Windows.',
      });
      return;
    }

    const psScript = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$devices = Get-PnpDevice -Class 'MEDIA' -Status 'OK' | Select-Object -ExpandProperty FriendlyName",
      '$devices | ConvertTo-Json -Compress',
    ].join('; ');

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 5000, windowsHide: true },
      (error, stdout) => {
        if (error || !stdout) {
          resolve({
            platform: 'win32',
            driverInstalled: false,
            deviceName: null,
            detail: 'Could not query Windows audio devices.',
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const re = getPreferredVirtualDeviceRegex();
          const match = list.find((name) => typeof name === 'string' && re.test(name)) || null;
          resolve({
            platform: 'win32',
            driverInstalled: Boolean(match),
            deviceName: match,
            detail: match
              ? `Detected virtual audio driver: ${match}`
              : 'No bundled virtual microphone driver detected on this PC.',
          });
        } catch {
          resolve({
            platform: 'win32',
            driverInstalled: false,
            deviceName: null,
            detail: 'Failed to parse Windows audio device list.',
          });
        }
      }
    );
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0A0B0C',
    title: 'MicLink',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  // Restrict external links to https: opened in default system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Prevent navigation away from the configured MicLink origin
  const allowedOrigin = (() => {
    try {
      return new URL(DEFAULT_SERVER_URL).origin;
    } catch {
      return null;
    }
  })();

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!allowedOrigin) return;
    try {
      if (new URL(targetUrl).origin !== allowedOrigin) {
        event.preventDefault();
        if (isSafeExternalUrl(targetUrl)) {
          void shell.openExternal(targetUrl);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  void mainWindow.loadURL(DEFAULT_SERVER_URL);
}

function createTray() {
  // Optional tray icon; skip gracefully if no build/icon.ico is placed yet
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  try {
    tray = new Tray(iconPath);
  } catch {
    tray = null;
    return;
  }

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open MicLink',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit MicLink',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip('MicLink — Wireless Microphone');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

// Single-instance lock so duplicate background audio sinks don't conflict
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    ipcMain.handle('miclink:get-app-info', () => ({
      isDesktopApp: true,
      version: app.getVersion(),
      platform: process.platform,
      serverUrl: DEFAULT_SERVER_URL,
    }));

    ipcMain.handle('miclink:check-driver-status', async () => {
      return checkWindowsVirtualAudioDriver();
    });

    ipcMain.handle('miclink:open-sound-settings', async () => {
      if (process.platform === 'win32') {
        await shell.openExternal('ms-settings:sound');
        return true;
      }
      return false;
    });

    createTray();
    createWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
