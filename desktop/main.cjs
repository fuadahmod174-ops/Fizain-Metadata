const { app, BrowserWindow, ipcMain, shell, net, session } = require('electron');
const http = require('http');
const path = require('path');

const APP_URL = 'https://fizainmetadata.pages.dev';

let mainWindow = null;
let authServer = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 920,
    minHeight: 640,
    title: 'Fizain Metadata',
    backgroundColor: '#08080a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      partition: 'persist:fizainmetadata',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Open external API-key & docs links in the user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Never show Chromium's raw ERR_INTERNET_DISCONNECTED page — show clean Wi-Fi disconnected UI
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (validatedURL && !validatedURL.startsWith('file://')) {
      if (errorCode !== -3) {
        mainWindow?.loadFile(path.join(__dirname, 'offline.html'));
      }
    }
  });

  loadAppOrOffline();
}

function loadAppOrOffline() {
  if (!mainWindow) return;
  if (!net.isOnline()) {
    mainWindow.loadFile(path.join(__dirname, 'offline.html'));
    return;
  }
  mainWindow.loadURL(APP_URL).catch(() => {
    mainWindow?.loadFile(path.join(__dirname, 'offline.html'));
  });
}

ipcMain.handle('retry-load', async () => {
  loadAppOrOffline();
});

ipcMain.handle('desktop-google-login', async () => {
  if (!net.isOnline()) {
    return { ok: false, error: 'Wi-Fi / network is disconnected.' };
  }

  if (authServer) {
    try {
      authServer.close();
    } catch {
      // ignore
    }
    authServer = null;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (authServer) {
        try {
          authServer.close();
        } catch {
          // ignore
        }
        authServer = null;
      }
      resolve(res);
    };

    authServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/auth-callback') {
          const idToken = reqUrl.searchParams.get('idToken') || '';
          const accessToken = reqUrl.searchParams.get('accessToken') || '';

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<!DOCTYPE html><html><body style="background:#08080a;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;"><div style="text-align:center;"><h2>Signed in to Fizain Metadata!</h2><p style="color:#a1a1aa;">You can close this browser tab and return to the app.</p></div></body></html>'
          );

          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
            const safePayload = JSON.stringify({ idToken, accessToken });
            await mainWindow.webContents.executeJavaScript(
              `window.__fizainReceiveDesktopGoogleAuth && window.__fizainReceiveDesktopGoogleAuth(${safePayload});`
            );
          }

          finish({ ok: true });
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : 'Auth callback error' });
      }
    });

    authServer.listen(0, '127.0.0.1', () => {
      const addr = authServer.address();
      if (!addr || typeof addr === 'string') {
        finish({ ok: false, error: 'Could not start local auth listener.' });
        return;
      }
      const loginUrl = `${APP_URL}/?desktop_auth_port=${addr.port}`;
      shell.openExternal(loginUrl);
    });

    // Clean timeout if user closes browser without completing sign-in
    setTimeout(() => {
      finish({ ok: false });
    }, 180000);
  });
});

app.whenReady().then(() => {
  // Ensure persistent storage permissions for fast startup & cached assets
  const ses = session.fromPartition('persist:fizainmetadata');
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(true);
  });
  createMainWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  }
});
