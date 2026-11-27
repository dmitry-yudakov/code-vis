const fs = require('node:fs');

const DEFAULT_SERVER = 'http://localhost:3023';
const CONNECTION_PAGE = 'codeai-desktop://connect/';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function webAddress(value) {
  if (typeof value !== 'string') return null;
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  return url;
}

function serverOrigin(value) {
  const url = webAddress(value);
  if (!url || url.href !== `${url.origin}/`) return null;
  if (url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

function isServerPage(value, origin) {
  return Boolean(origin && webAddress(value)?.origin === origin);
}

function isConnectionPage(value) {
  return value.split('?')[0] === CONNECTION_PAGE;
}

function externalAddress(value) {
  const web = webAddress(value);
  if (web) return web.href;
  const url = typeof value === 'string' && URL.parse(value);
  return url && url.protocol === 'mailto:' && url.pathname ? url.href : null;
}

function readServer(file) {
  try {
    const origin = serverOrigin(JSON.parse(fs.readFileSync(file, 'utf8'))?.origin);
    if (!origin) throw new Error('Invalid saved server address');
    return origin;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function saveServer(file, origin) {
  const pending = `${file}.tmp`;
  fs.writeFileSync(pending, JSON.stringify({ origin }) + '\n', { mode: 0o600 });
  fs.renameSync(pending, file);
}

module.exports = {
  CONNECTION_PAGE, DEFAULT_SERVER, externalAddress, isConnectionPage, isServerPage, readServer,
  saveServer, serverOrigin,
};
