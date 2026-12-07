const { app, BrowserWindow, Menu, nativeTheme, protocol, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  CONNECTION_PAGE, DEFAULT_SERVER, externalAddress, isConnectionPage, isServerPage, readServer,
  saveServer, serverOrigin,
} = require('./connection.cjs');
const { setPermissions } = require('./permissions.cjs');

const isMac = process.platform === 'darwin';
const CONNECTION_TIMEOUT_MS = 10_000;
const connectionAssets = {
  '/': ['connection.html', 'text/html'],
  '/connection.css': ['connection.css', 'text/css'],
  '/connection.js': ['connection.js', 'text/javascript'],
  '/icon.png': ['assets/codeai.png', 'image/png'],
};

protocol.registerSchemesAsPrivileged([{
  scheme: 'codeai-desktop',
  privileges: { standard: true, secure: true },
}]);

function serveConnectionPage(request) {
  const url = new URL(request.url);
  const asset = url.host === 'connect' && Object.hasOwn(connectionAssets, url.pathname)
    && connectionAssets[url.pathname];
  if (!asset) return new Response(null, { status: 404 });
  const [file, contentType] = asset;
  return new Response(fs.readFileSync(path.join(__dirname, file)), {
    headers: {
      'Content-Type': contentType,
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

let window;
let showConnection;
let reloadWindow;

function createWindow() {
  let activeOrigin = null;
  let connectionTimer;
  const settings = path.join(app.getPath('userData'), 'server.json');
  let savedOrigin;
  let settingsError;
  try {
    savedOrigin = readServer(settings);
  } catch {
    settingsError = 'Could not read the saved server address. Enter it again to reconnect.';
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 390,
    minHeight: 440,
    title: 'CodeAI',
    icon: path.join(__dirname, 'assets', 'codeai.png'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: isMac ? true : { height: 47, symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#171c24' },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171c24' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const contents = win.webContents;
  contents.on('context-menu', (_event, { pageURL, selectionText, editFlags, frame, x, y, menuSourceType }) => {
    if (isServerPage(pageURL, activeOrigin) && selectionText && editFlags.canCopy) {
      Menu.buildFromTemplate([{ role: 'copy' }]).popup({ window: win, frame, x, y, sourceType: menuSourceType });
    }
  });
  window = win;
  win.on('closed', () => {
    clearConnectionTimer();
    window = null;
  });

  function clearConnectionTimer() {
    clearTimeout(connectionTimer);
    connectionTimer = undefined;
  }

  showConnection = (error, autoConnect = false) => {
    clearConnectionTimer();
    activeOrigin = null;
    const url = new URL(CONNECTION_PAGE);
    url.searchParams.set('server', savedOrigin || DEFAULT_SERVER);
    if (error) url.searchParams.set('error', error);
    if (autoConnect) url.searchParams.set('auto', '1');
    void win.loadURL(url.href).then(() => {
      if (!win.isDestroyed() && isConnectionPage(contents.getURL())) contents.navigationHistory.clear();
    }).catch(() => {});
  };
  reloadWindow = () => {
    if (connectionTimer) showConnection(undefined, true);
    else contents.reload();
  };

  function loadServer(origin) {
    const timer = setTimeout(() => {
      showConnection('Connection timed out. Check the address and that the server is reachable, then try again.');
    }, CONNECTION_TIMEOUT_MS);
    connectionTimer = timer;
    activeOrigin = origin;
    void win.loadURL(origin).catch(() => {
      // An aborted navigation can report back after the user has already started another attempt.
      if (connectionTimer === timer && !win.isDestroyed()) {
        showConnection('Could not open CodeAI. Check the server address and connection, then try again.');
      }
    });
  }

  contents.on('dom-ready', () => {
    // The server document is usable while images and other subresources continue to load.
    if (connectionTimer && isServerPage(contents.getURL(), activeOrigin)) {
      clearConnectionTimer();
      contents.navigationHistory.clear();
    }
  });

  function fromConnectionPage(event) {
    return event.senderFrame && event.senderFrame === contents.mainFrame && isConnectionPage(event.senderFrame.url);
  }

  contents.ipc.handle('codeai:connect', (event, address) => {
    if (activeOrigin || !fromConnectionPage(event)) {
      return 'Open Connection → Change server to connect.';
    }
    const origin = serverOrigin(address);
    if (!origin) return 'Enter an HTTPS server address, or an HTTP address on this computer, with no path.';
    if (origin !== savedOrigin) {
      try {
        saveServer(settings, origin);
      } catch {
        return 'Could not save the server address. Check that CodeAI can write to its desktop profile.';
      }
      savedOrigin = origin;
    }
    loadServer(origin);
    return '';
  });
  contents.ipc.on('codeai:cancel-connect', (event) => {
    if (connectionTimer && fromConnectionPage(event)) showConnection();
  });
  contents.ipc.on('codeai:titlebar-color', (event, color, dark) => {
    if (isMac || event.senderFrame !== contents.mainFrame || typeof color !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(color) || typeof dark !== 'boolean') return;
    const url = event.senderFrame.url;
    if (isConnectionPage(url) || isServerPage(url, activeOrigin)) {
      win.setTitleBarOverlay({ color, symbolColor: dark ? '#ffffff' : '#171c24' });
    }
  });
  contents.ipc.on('codeai:open-link', (event, url) => {
    if (event.senderFrame !== contents.mainFrame || !isServerPage(event.senderFrame.url, activeOrigin)) return;
    const external = externalAddress(url);
    if (external) void shell.openExternal(external).catch(() => {});
  });

  contents.on('will-navigate', (event) => {
    if (!isServerPage(event.url, activeOrigin)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!event.isMainFrame || isServerPage(event.url, activeOrigin)) return;
    event.preventDefault();
    showConnection('The server redirected to a different address. Enter the final server origin to continue.');
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isServerPage(url, activeOrigin)) {
      let error = 'Could not reach CodeAI. Check that the server is running, then try again.';
      if (description.startsWith('ERR_CERT_')) {
        error = 'The server certificate could not be verified. Check the address and certificate trust on this computer.';
      } else if (activeOrigin.startsWith('http:')) {
        error += ' For an HTTPS server, enter its configured HTTPS address.';
      }
      showConnection(error);
    }
  });
  contents.on('render-process-gone', () => {
    if (activeOrigin) showConnection('The CodeAI page closed unexpectedly. Connect to reopen it.');
  });

  setPermissions(win, () => activeOrigin);
  showConnection(settingsError, Boolean(savedOrigin));
}

function focusWindow() {
  if (!window) createWindow();
  if (window.isMinimized()) window.restore();
  window.focus();
}

function handleSquirrelEvent() {
  if (process.platform !== 'win32' || !app.isPackaged) return false;
  const event = process.argv[1];
  if (event === '--squirrel-obsolete') {
    app.quit();
    return true;
  }
  const action = {
    '--squirrel-install': '--createShortcut',
    '--squirrel-updated': '--createShortcut',
    '--squirrel-uninstall': '--removeShortcut',
  }[event];
  if (typeof action !== 'string') return false;
  const installer = path.resolve(path.dirname(process.execPath), '..', 'Update.exe');
  const child = spawn(installer, [action, path.basename(process.execPath)], { stdio: 'ignore', windowsHide: true });
  child.once('error', () => app.quit());
  child.once('exit', () => app.quit());
  return true;
}

function start() {
  if (handleSquirrelEvent()) return;
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.squirrel.CodeAIDesktop.CodeAI');
    protocol.handle('codeai-desktop', serveConnectionPage);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { label: 'Connection', submenu: [
        { label: 'Change server…', accelerator: 'CmdOrCtrl+Shift+L', click: () => { focusWindow(); showConnection(); } },
        ...(!isMac ? [{ role: 'quit' }] : []),
      ] },
      { role: 'editMenu' },
      { label: 'View', submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { if (window) reloadWindow(); } },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' },
      ] },
      { role: 'windowMenu' },
    ]));
    focusWindow();
    app.on('second-instance', focusWindow);
    app.on('activate', focusWindow);
  });
}

start();
