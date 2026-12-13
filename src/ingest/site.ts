// The site's own address, for links people can open. Jira's REST responses
// carry "self" links on api.atlassian.com when an app asks, and
// api.atlassian.com/browse/... is a 404 for everyone.
import api, { route } from '@forge/api';

export const GATEWAY_ORIGIN = 'https://api.atlassian.com';

/** "https://example.atlassian.net", or null when Jira can't say. Never throws. */
export async function jiraSiteUrl(): Promise<string | null> {
  try {
    const response = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { baseUrl } = (await response.json()) as { baseUrl?: string };
    const origin = new URL(baseUrl ?? '').origin;
    return origin.startsWith('https://') && origin !== GATEWAY_ORIGIN ? origin : null;
  } catch (error) {
    console.warn('site: could not read the Jira address', error);
    return null;
  }
}
