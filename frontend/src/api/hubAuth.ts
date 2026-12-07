/** Body when the BFF needs a hub OpenShift token (GET /api/v1/hub-auth or Perses). */
export type HubAuthRequired = {
  code: 'HUB_AUTH_REQUIRED';
  authorizationUrl: string;
  returnTo?: string;
};

export function isHubAuthRequired(body: unknown): body is HubAuthRequired {
  if (!body || typeof body !== 'object') {
    return false;
  }
  const rec = body as Record<string, unknown>;
  return rec.code === 'HUB_AUTH_REQUIRED' && typeof rec.authorizationUrl === 'string';
}

/** If a Perses/API JSON body is HUB_AUTH_REQUIRED, navigate and return true. */
export function navigateIfHubAuthRequired(body: unknown): boolean {
  if (isHubAuthRequired(body) && body.authorizationUrl) {
    window.location.assign(body.authorizationUrl);
    return true;
  }
  return false;
}
