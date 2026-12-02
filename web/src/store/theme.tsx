import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type ThemeMode = 'dark' | 'light';
export type ThemePreference = 'system' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'ym_car_theme_v2';

function getSystemTheme(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readInitialPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'system' || saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

function applyThemeToDocument(theme: ThemeMode, themeColorOverride?: string | null): void {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', themeColorOverride || (theme === 'dark' ? '#111318' : '#ECEEF2'));
  }
}

interface ThemeContextValue {
  /** Currently effective theme (after applying any one-time session override). */
  theme: ThemeMode;
  isDark: boolean;
  /** Persistent preference saved in settings ('system' | 'light' | 'dark'). */
  themePreference: ThemePreference;
  /** Current OS / device color scheme. */
  systemTheme: ThemeMode;
  /** True when the external toggle button temporarily overrides the saved preference. */
  hasSessionOverride: boolean;
  /** Persist a fixed preference from settings and clear any temporary override. */
  setThemePreference: (next: ThemePreference) => void;
  /** Backward-compatible alias for persisting light/dark preference. */
  setTheme: (next: ThemeMode) => void;
  /** One-time session override triggered from outside quick toggles (does not persist). */
  toggleTheme: () => void;
  /** Clear temporary session override and revert to saved preference immediately. */
  clearSessionOverride: () => void;
  /** Temporarily override `<meta name="theme-color">` (e.g. while full-screen player is open). */
  setThemeColorOverride: (source: string, color: string | null) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themePreference, setThemePreferenceState] =
    useState<ThemePreference>(readInitialPreference);
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(getSystemTheme);
  // Session-only override (never persisted): external toggle flips theme for current visit only
  const [sessionOverride, setSessionOverride] = useState<ThemeMode | null>(null);
  const [themeColorOverrides, setThemeColorOverrides] = useState<Array<{ source: string; color: string }>>([]);

  const setThemeColorOverride = useCallback((source: string, color: string | null) => {
    setThemeColorOverrides((prev) => {
      const idx = prev.findIndex((item) => item.source === source);
      if (!color) {
        if (idx === -1) return prev;
        return [...prev.slice(0, idx), ...prev.slice(idx + 1)];
      }
      if (idx !== -1 && prev[idx].color === color && idx === prev.length - 1) {
        return prev;
      }
      const filtered = idx === -1 ? prev : [...prev.slice(0, idx), ...prev.slice(idx + 1)];
      return [...filtered, { source, color }];
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? 'dark' : 'light');
    };
    setSystemTheme(mql.matches ? 'dark' : 'light');

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    // Legacy Safari / embedded WebView fallback
    mql.addListener(handleChange);
    return () => mql.removeListener(handleChange);
  }, []);

  const baseTheme: ThemeMode =
    themePreference === 'system' ? systemTheme : themePreference;
  const theme: ThemeMode = sessionOverride ?? baseTheme;

  const activeThemeColorOverride =
    themeColorOverrides.length > 0
      ? themeColorOverrides[themeColorOverrides.length - 1].color
      : null;

  useEffect(() => {
    applyThemeToDocument(theme, activeThemeColorOverride);
  }, [theme, activeThemeColorOverride]);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch {
      // Ignore storage quota errors
    }
  }, [themePreference]);

  const setThemePreference = useCallback((next: ThemePreference) => {
    setThemePreferenceState(next);
    setSessionOverride(null);
  }, []);

  const setTheme = useCallback(
    (next: ThemeMode) => {
      setThemePreference(next);
    },
    [setThemePreference]
  );

  const toggleTheme = useCallback(() => {
    setSessionOverride((prevOverride) => {
      const effective = prevOverride ?? baseTheme;
      const flipped: ThemeMode = effective === 'dark' ? 'light' : 'dark';
      return flipped === baseTheme ? null : flipped;
    });
  }, [baseTheme]);

  const clearSessionOverride = useCallback(() => {
    setSessionOverride(null);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isDark: theme === 'dark',
      themePreference,
      systemTheme,
      hasSessionOverride: sessionOverride !== null,
      setThemePreference,
      setTheme,
      toggleTheme,
      clearSessionOverride,
      setThemeColorOverride,
    }),
    [
      theme,
      themePreference,
      systemTheme,
      sessionOverride,
      setThemePreference,
      setTheme,
      toggleTheme,
      clearSessionOverride,
      setThemeColorOverride,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return ctx;
}
