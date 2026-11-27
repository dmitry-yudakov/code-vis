const { contextBridge, ipcRenderer } = require('electron');

const onConnectionPage = location.protocol === 'codeai-desktop:' &&
  location.host === 'connect' && location.pathname === '/';
if (process.isMainFrame && onConnectionPage) {
  contextBridge.exposeInMainWorld('connection', {
    connect: (address) => ipcRenderer.invoke('codeai:connect', address),
    cancel: () => ipcRenderer.send('codeai:cancel-connect'),
  });
} else if (process.isMainFrame) {
  // Open real link clicks in the system browser or mail app. Renderer-created windows stay disabled.
  function openLink(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button > 1) return;
    const link = event.target instanceof Element && event.target.closest('a[href]');
    if (!link || link.hasAttribute('download')) return;
    if (link.target !== '_blank' && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button !== 1) return;
    event.preventDefault();
    ipcRenderer.send('codeai:open-link', link.href);
  }
  window.addEventListener('click', openLink);
  window.addEventListener('auxclick', openLink);
}

if (process.isMainFrame && process.platform !== 'darwin') {
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
    function updateTitlebar() {
      const style = getComputedStyle(root);
      const appearance = root.dataset.appearance;
      ipcRenderer.send('codeai:titlebar-color', style.getPropertyValue('--raised').trim(),
        appearance ? appearance === 'dark' : systemDark.matches);
    }
    new MutationObserver(updateTitlebar).observe(root, { attributes: true, attributeFilter: ['data-appearance'] });
    systemDark.addEventListener('change', updateTitlebar);
    updateTitlebar();
  }, { once: true });
}
