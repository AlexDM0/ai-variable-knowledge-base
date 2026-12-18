/**
 * The page's entry. The stored theme is applied before React renders, so the first frame is already in
 * it; the policy forbids an inline script, so this module is the earliest place.
 */
import { StrictMode }                                      from 'react';
import { createRoot }                                      from 'react-dom/client';
import { App }                                             from './App';
import { RenderErrorBoundary }                             from './RenderErrorBoundary';
import { applyThemePreference, readStoredThemePreference } from './UseTheme';

applyThemePreference(readStoredThemePreference());

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('lib/ui/web/OpenPage.html has no #root element to render into.');

createRoot(rootElement).render(
  <StrictMode>
    {/* For an error outside every tab; each tab has its own. */}
    <RenderErrorBoundary whatFailed="The page" remedy="Reload the page to start it again.">
      <App />
    </RenderErrorBoundary>
  </StrictMode>,
);
