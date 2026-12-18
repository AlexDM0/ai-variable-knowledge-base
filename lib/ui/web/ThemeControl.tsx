/**
 * One button cycling system → light → dark. Its accessible name says what `system` resolves to and what
 * the next press does, which a glyph cannot.
 */
import { nextThemePreference, useTheme, type ThemePreference } from './UseTheme';

const PREFERENCE_LABELS: Record<ThemePreference, string> = {
  system: 'System',
  light:  'Light',
  dark:   'Dark',
};

const PREFERENCE_GLYPHS: Record<ThemePreference, string> = {
  system: '◐',
  light:  '☀',
  dark:   '☾',
};

export function ThemeControl() {
  const { preference, resolvedTheme, cycleTheme } = useTheme();
  const next = nextThemePreference(preference);
  const current = preference === 'system' ? `follows the system, currently ${resolvedTheme}` : preference;
  const accessibleName = `Theme: ${current}. Switch to ${PREFERENCE_LABELS[next].toLowerCase()}.`;
  return (
    <button type="button" className="theme-control" onClick={cycleTheme} aria-label={accessibleName} title={accessibleName}>
      <span className="theme-control-glyph" aria-hidden="true">{PREFERENCE_GLYPHS[preference]}</span>
      <span aria-hidden="true">{PREFERENCE_LABELS[preference]}</span>
    </button>
  );
}
