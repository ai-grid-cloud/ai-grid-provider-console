import { afterEach, describe, expect, it, vi } from 'vitest';
import { isHubAuthRequired, navigateIfHubAuthRequired } from '../api/hubAuth';
import { ensureHubAuth } from './ensureHubAuth';

describe('ensureHubAuth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns true when hub auth is ok', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    await expect(ensureHubAuth('https://ui/plugins/ai-grid', fetchFn)).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalled();
  });

  it('navigates on HUB_AUTH_REQUIRED', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, href: 'https://ui/plugins/ai-grid' });
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        code: 'HUB_AUTH_REQUIRED',
        authorizationUrl: 'https://oauth.example/authorize',
      }),
    });
    await expect(ensureHubAuth('https://ui/plugins/ai-grid', fetchFn)).resolves.toBe(false);
    expect(assign).toHaveBeenCalledWith('https://oauth.example/authorize');
  });

  it('isHubAuthRequired / navigateIfHubAuthRequired', () => {
    expect(isHubAuthRequired({ code: 'HUB_AUTH_REQUIRED', authorizationUrl: 'https://x' })).toBe(true);
    expect(isHubAuthRequired({ ok: true })).toBe(false);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    expect(navigateIfHubAuthRequired({ code: 'HUB_AUTH_REQUIRED', authorizationUrl: 'https://x' })).toBe(
      true,
    );
    expect(assign).toHaveBeenCalledWith('https://x');
  });
});
