import { isHubAuthRequired, navigateIfHubAuthRequired } from '../api/hubAuth';
import { PLUGIN_API_PREFIX } from './pluginConsoleService';

export type { HubAuthRequired } from '../api/hubAuth';
export { isHubAuthRequired, navigateIfHubAuthRequired };

/**
 * Asks the BFF whether a hub OpenShift token is cached for this OSAC session.
 * On HUB_AUTH_REQUIRED, navigates the browser to authorizationUrl (no token
 * handling in React). Resolves true when hub auth is ready or disabled.
 */
export async function ensureHubAuth(
  returnTo: string = window.location.href,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const url = `${PLUGIN_API_PREFIX}/api/v1/hub-auth?returnTo=${encodeURIComponent(returnTo)}`;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  } catch {
    return false;
  }
  if (response.ok) {
    return true;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return false;
  }
  if (navigateIfHubAuthRequired(body)) {
    return false;
  }
  return false;
}
