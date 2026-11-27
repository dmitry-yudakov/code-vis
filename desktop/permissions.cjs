const { dialog, systemPreferences } = require('electron');
const { isServerPage } = require('./connection.cjs');

function setPermissions(win, getOrigin) {
  const contents = win.webContents;
  const { session } = contents;
  const microphoneAllowed = new Set();
  let microphonePrompt;

  function fromServer(sender, url, isMainFrame) {
    return sender === contents && isMainFrame && isServerPage(url, getOrigin());
  }

  session.setPermissionCheckHandler((sender, permission, origin, details) => {
    if (!fromServer(sender, origin, details.isMainFrame)) return false;
    return permission === 'clipboard-sanitized-write' || permission === 'fullscreen'
      || (permission === 'media' && details.mediaType === 'audio' && microphoneAllowed.has(getOrigin()));
  });
  session.setPermissionRequestHandler((sender, permission, callback, details) => {
    if (!fromServer(sender, details.requestingUrl, details.isMainFrame)) return callback(false);
    if (permission === 'clipboard-sanitized-write' || permission === 'fullscreen') return callback(true);
    if (permission !== 'media' || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== 'audio') {
      return callback(false);
    }

    const origin = getOrigin();
    if (microphoneAllowed.has(origin)) return callback(true);
    if (!microphonePrompt) {
      microphonePrompt = dialog.showMessageBox(win, {
        type: 'question',
        message: 'Allow microphone access for CodeAI?',
        detail: origin,
        buttons: ['Deny', 'Allow'],
        defaultId: 0,
        cancelId: 0,
      }).then(async ({ response }) => {
        if (response !== 1 || win.isDestroyed() || getOrigin() !== origin) return false;
        if (process.platform === 'darwin' && !await systemPreferences.askForMediaAccess('microphone')) return false;
        microphoneAllowed.add(origin);
        return true;
      }).catch(() => false).finally(() => { microphonePrompt = null; });
    }
    void microphonePrompt.then(() => {
      if (!win.isDestroyed()) callback(getOrigin() === origin && microphoneAllowed.has(origin));
    });
  });
  session.setDevicePermissionHandler(() => false);
}

module.exports = { setPermissions };
