/**
 * Which tab is showing: the URL hash when it names a tab, else the one this browser last showed, else
 * the first. Choosing a tab replaces the hash rather than pushing history, so Back leaves the page.
 */
import { useCallback, useEffect, useState }                       from 'react';
import { OPEN_TAB_NAMES, type OpenTabName, type SessionResponse } from '../Contracts';

export const TAB_STORAGE_KEY = 'vkb.open.tab';

export const TAB_LABELS: Record<OpenTabName, string> = {
  corpus:   'Corpus',
  search:   'Search',
  worklist: 'Worklist',
  quality:  'Quality',
  coverage: 'Coverage',
  glossary: 'Glossary',
  labels:   'Labels',
  sources:  'Sources',
  config:   'Config',
};

export interface TabProps {
  /** Null until `GET /api/session` has answered. */
  session: SessionResponse | null;
  /** For a notice whose remedy lives in another tab. */
  showTab(tab: OpenTabName): void;
}

export function isTabName(value: unknown): value is OpenTabName {
  return typeof value === 'string' && (OPEN_TAB_NAMES as readonly string[]).includes(value);
}

function tabNamedByHash(): OpenTabName | null {
  let hashValue: string;
  try {
    hashValue = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  } catch {
    // A malformed escape such as `#%` names no tab.
    return null;
  }
  return isTabName(hashValue) ? hashValue : null;
}

function storedTab(): OpenTabName | null {
  try {
    const stored = window.localStorage.getItem(TAB_STORAGE_KEY);
    return isTabName(stored) ? stored : null;
  } catch {
    return null;
  }
}

function rememberTab(tab: OpenTabName): void {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    // The hash still carries it for this page view.
  }
}

function initialTab(availableTabs: readonly OpenTabName[]): OpenTabName {
  const candidates = [tabNamedByHash(), storedTab()];
  for (const candidate of candidates) {
    if (candidate !== null && availableTabs.includes(candidate)) return candidate;
  }
  return availableTabs[0] ?? 'corpus';
}

/** `availableTabs` is the session's list, or every tab before it arrives. */
export function useActiveTab(availableTabs: readonly OpenTabName[]): [OpenTabName, (tab: OpenTabName) => void] {
  const [activeTab, setActiveTabState] = useState<OpenTabName>(() => initialTab(availableTabs));

  const setActiveTab = useCallback((tab: OpenTabName) => {
    setActiveTabState(tab);
    rememberTab(tab);
    if (window.location.hash !== `#${tab}`) window.history.replaceState(null, '', `#${tab}`);
  }, []);

  useEffect(() => {
    const followHash = (): void => {
      const tab = tabNamedByHash();
      if (tab !== null && availableTabs.includes(tab)) {
        setActiveTabState(tab);
        rememberTab(tab);
      }
    };
    window.addEventListener('hashchange', followHash);
    return () => window.removeEventListener('hashchange', followHash);
  }, [availableTabs]);

  // A tab the session does not offer is not left showing.
  useEffect(() => {
    if (!availableTabs.includes(activeTab) && availableTabs[0] !== undefined) setActiveTabState(availableTabs[0]);
  }, [availableTabs, activeTab]);

  return [activeTab, setActiveTab];
}
