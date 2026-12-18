/**
 * Which of system, light and dark the reader chose, written onto `<html data-theme>`. `system` writes
 * no attribute, so the stylesheet's media query follows the OS. Every storage access is wrapped, since
 * a browser blocking site data throws; `system` is stored as the absence of the key.
 */
import { useCallback, useEffect, useState } from 'react';

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = 'light' | 'dark';

/** Named for whose it is: a loopback origin may serve other pages that keep a theme too. */
export const THEME_STORAGE_KEY = 'vkb.open.theme';

const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';

export function readStoredThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function storeThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Still applied for this page view.
  }
}

/** `lib/ui/web/Main.tsx` calls it before React renders, so the first frame is already in the chosen theme. */
export function applyThemePreference(preference: ThemePreference): void {
  if (preference === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', preference);
}

function operatingSystemTheme(): ResolvedTheme {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_SCHEME_QUERY).matches ? 'dark' : 'light';
}

export function nextThemePreference(preference: ThemePreference): ThemePreference {
  const nextIndex = (THEME_PREFERENCES.indexOf(preference) + 1) % THEME_PREFERENCES.length;
  return THEME_PREFERENCES[nextIndex] ?? 'system';
}

export interface ThemeState {
  preference:    ThemePreference;
  /** Under `system`, what the operating system asks for. */
  resolvedTheme: ResolvedTheme;
  cycleTheme():  void;
}

export function useTheme(): ThemeState {
  const [preference, setPreference] = useState<ThemePreference>(readStoredThemePreference);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(operatingSystemTheme);

  useEffect(() => {
    applyThemePreference(preference);
  }, [preference]);

  // Tracked always, so the control can say what `system` currently resolves to.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const darkSchemeQuery = window.matchMedia(DARK_SCHEME_QUERY);
    const followOperatingSystem = (schemeChange: MediaQueryListEvent): void => setSystemTheme(schemeChange.matches ? 'dark' : 'light');
    darkSchemeQuery.addEventListener('change', followOperatingSystem);
    return () => darkSchemeQuery.removeEventListener('change', followOperatingSystem);
  }, []);

  // Another tab of this page changing the preference.
  useEffect(() => {
    const followOtherTab = (storageEvent: StorageEvent): void => {
      if (storageEvent.key === THEME_STORAGE_KEY || storageEvent.key === null) setPreference(readStoredThemePreference());
    };
    window.addEventListener('storage', followOtherTab);
    return () => window.removeEventListener('storage', followOtherTab);
  }, []);

  const cycleTheme = useCallback(() => {
    const next = nextThemePreference(preference);
    storeThemePreference(next);
    setPreference(next);
  }, [preference]);

  return { preference, resolvedTheme: preference === 'system' ? systemTheme : preference, cycleTheme };
}
