const LIMIT_MS = 3000;

const hasColours = () => getComputedStyle(document.documentElement).getPropertyValue('--ds-surface') !== '';

/**
 * Enabling the theme resolves before its colours have loaded. Showing the page
 * then flashes white in dark mode, so wait for them, but never for long.
 */
export async function themeReady(isReady: () => boolean = hasColours, limit = LIMIT_MS): Promise<void> {
  const end = Date.now() + limit;
  while (!isReady() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 30));
}
