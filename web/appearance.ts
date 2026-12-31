import { t as appText } from '../desktop/renderer/locales/app';
import { useEffect, useLayoutEffect, useState } from 'react';
import {
  activeDesktopTheme,
  dialogueThemeKey,
  exportCodexTheme,
  isThemeMode,
  isThemePreset,
  isThemeVariant,
  normalizeDesktopTheme,
  type ThemeChange,
  type ThemePreferences,
  type ThemeVariant,
  type DesktopTheme,
} from '../desktop/shared/theme';
import { readChatLayout, type ChatLayout } from '../desktop/renderer/shared/lib/chat-layout';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { applyPortalTheme } from '../desktop/renderer/shared/desktop-theme';
import {
  CHAT_HISTORY_LIMIT_KEY,
  DEFAULT_CHAT_HISTORY_LIMIT,
  validChatHistoryLimit,
} from '../desktop/shared/chat/history';

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function loadTheme(): ThemePreferences {
  const mode = read('town-web:theme');
  const prefs: ThemePreferences = {
    mode: isThemeMode(mode) ? mode : 'system',
    themes: {},
    presets: {},
  };
  try {
    const saved = JSON.parse(read('town-web:palette') || 'null');
    if (isThemeVariant(saved?.customVariant)) prefs.customVariant = saved.customVariant;
    for (const scheme of ['dark', 'light'] as const) {
      const theme = normalizeDesktopTheme(saved?.themes?.[scheme]);
      if (theme) prefs.themes[scheme] = theme;
      const preset = saved?.presets?.[scheme];
      if (preset !== undefined)
        prefs.presets![scheme] = isThemePreset(preset, scheme) ? preset : 'portal';
    }
  } catch {
    /* Ignore malformed preferences from browser storage. */
  }
  return prefs;
}

function applyWebTheme(scheme: ThemeVariant, palette: DesktopTheme) {
  applyPortalTheme(scheme, palette);
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = palette.surface;
  }
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  const key = dialogueThemeKey(palette) ?? scheme;
  const href = `./manifest.${key}.webmanifest`;
  if (manifest && manifest.getAttribute('href') !== href) manifest.href = href;
}

// Paint both documents before deployment discovery and the first frame handshake.
export function applyInitialWebTheme() {
  const prefs = loadTheme();
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const scheme = prefs.mode === 'system' ? system : prefs.mode;
  applyWebTheme(scheme, activeDesktopTheme(prefs, scheme));
}

export function useWebAppearance(notify: (text: string) => void) {
  const [themePreferences, setPreferences] = useState(loadTheme);
  const [systemDark, setSystemDark] = useState(
    () => matchMedia('(prefers-color-scheme: dark)').matches,
  );
  const [chatLayout, setChatLayout] = useState(() => readChatLayout('town-web:chat-layout'));
  const [readingSize, setReadingSize] = useState(() => {
    const size = Number(read('town-web:reading'));
    return Number.isInteger(size) && size >= 13 && size <= 21 ? size : 16;
  });
  const [showReasoning, setShowReasoning] = useState(
    // Older Web builds wrote false on first render, even without a user choice.
    () => read('town-web:activity-details') !== 'false',
  );
  const [sceneCreationEnabled, setCreation] = useState(
    () => read('beings:scene-creation') === 'true',
  );
  const [chatHistoryLimit, setChatHistoryLimit] = useState(() => {
    const limit = Number(read(CHAT_HISTORY_LIMIT_KEY));
    return validChatHistoryLimit(limit) ? limit : DEFAULT_CHAT_HISTORY_LIMIT;
  });
  const colorScheme: ThemeVariant =
    themePreferences.mode === 'system' ? (systemDark ? 'dark' : 'light') : themePreferences.mode;
  const desktopPalette = activeDesktopTheme(themePreferences, colorScheme);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setSystemDark(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  useLayoutEffect(() => {
    applyWebTheme(colorScheme, desktopPalette);
  }, [colorScheme, desktopPalette]);
  useEffect(() => {
    document.documentElement.style.setProperty('--reading-size', readingSize + 'px');
  }, [readingSize]);
  useEffect(() => {
    try {
      localStorage.setItem('town-web:theme', themePreferences.mode);
      localStorage.setItem('town-web:palette', JSON.stringify(themePreferences));
      localStorage.setItem('town-web:reading', String(readingSize));
      localStorage.setItem('town-web:activity-details', String(showReasoning));
      localStorage.setItem(CHAT_HISTORY_LIMIT_KEY, String(chatHistoryLimit));
    } catch {
      /* Session preferences still work with storage disabled. */
    }
  }, [themePreferences, readingSize, showReasoning, chatHistoryLimit]);
  function change(change: ThemeChange) {
    setPreferences((previous) => {
      if ('mode' in change) {
        const variant = change.mode === 'system' ? (systemDark ? 'dark' : 'light') : change.mode;
        return {
          ...previous,
          mode: change.mode,
          presets: !change.preset
            ? previous.presets
            : change.mode === 'system'
              ? ({ light: 'portal', dark: 'portal' } as const)
              : { ...previous.presets, [variant]: change.preset },
        };
      }
      const { variant } = change;
      const next = {
        ...previous,
        mode: change.activate ? variant : previous.mode,
        presets: { ...previous.presets },
      };
      if ('theme' in change) {
        next.themes = { ...previous.themes, [variant]: change.theme ?? undefined };
        next.customVariant = variant;
        next.presets[variant] = change.theme ? 'custom' : 'portal';
      } else next.presets[variant] = change.preset;
      return next;
    });
  }
  const toast = (error: unknown) => notify(error instanceof Error ? error.message : String(error));
  return {
    colorScheme,
    desktopPalette,
    themePreferences,
    chatLayout,
    setChatLayout(layout: ChatLayout) {
      try {
        localStorage.setItem('town-web:chat-layout', layout);
      } catch {
        notify(commonText('messageLayoutSaveFailed'));
        return;
      }
      setChatLayout(layout);
    },
    readingSize,
    setReadingSize,
    showReasoning,
    setShowReasoning,
    chatHistoryLimit,
    setChatHistoryLimit,
    sceneCreationEnabled,
    setSceneCreationEnabled(enabled: boolean) {
      try {
        localStorage.setItem('beings:scene-creation', String(enabled));
        setCreation(enabled);
      } catch {
        notify(appText('couldntSaveNewChatSettingsTry'));
      }
    },
    toast,
    toastError: toast,
    themeSaving: false,
    api: {
      platform: /Win/.test(navigator.platform) ? 'win32' : 'web',
      desktopTheme: true as const,
      async exportDesktopTheme(variant: ThemeVariant, palette: DesktopTheme) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(
          new Blob([exportCodexTheme(variant, palette)], { type: 'text/plain' }),
        );
        link.download = 'being-' + variant + '.codex-theme';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        return true;
      },
    },
    async changeDesktopTheme(update: ThemeChange) {
      change(update);
      return true;
    },
    editDesktopTheme(variant: ThemeVariant, theme: DesktopTheme) {
      change({ variant, theme });
    },
    async setTheme(mode: ThemeVariant) {
      change({ mode });
      return true;
    },
  };
}
