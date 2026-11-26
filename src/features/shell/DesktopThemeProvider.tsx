'use client';

import { ThemeProvider } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import { useEffect } from 'react';
import { palette } from '@/shared/design/tokens';
import { desktopTheme } from './desktopTheme';
import { AppearanceContext, useAppearanceOwner } from './useTheme';

type OverlayNavigator = Navigator & {
  windowControlsOverlay?: EventTarget & { getTitlebarAreaRect(): DOMRect };
};

export function DesktopThemeProvider({ children }: { children: React.ReactNode }) {
  const appearance = useAppearanceOwner();
  const titlebarColor = palette[appearance.resolved].raised;

  useEffect(() => {
    const overlay = (navigator as OverlayNavigator).windowControlsOverlay;
    if (!overlay) return;
    const update = () => {
      // Leave room for a full session tab beside a long project name and the header actions.
      document.body.toggleAttribute('data-wide-titlebar', overlay.getTitlebarAreaRect().width >= 880);
    };
    update();
    overlay.addEventListener('geometrychange', update);
    return () => {
      overlay.removeEventListener('geometrychange', update);
      document.body.removeAttribute('data-wide-titlebar');
    };
  }, []);

  useEffect(() => {
    const themeColor = document.createElement('meta');
    themeColor.name = 'theme-color';
    themeColor.media = '(display-mode: window-controls-overlay)';
    themeColor.content = titlebarColor;
    document.head.append(themeColor);
    return () => themeColor.remove();
  }, [titlebarColor]);

  return <AppearanceContext.Provider value={appearance}>
    <ThemeProvider theme={desktopTheme} colorSchemeNode={null} storageManager={null}>
      <CssBaseline />
      {children}
    </ThemeProvider>
  </AppearanceContext.Provider>;
}
