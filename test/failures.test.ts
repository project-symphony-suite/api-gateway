import { afterEach, expect, it, vi } from 'vitest';
process.env.JWT_SECRET ??= 'gateway-test-secret-with-at-least-32-bytes';
const { buildServer } = await import('../src/server.js');
afterEach(() => {
  vi.unstubAllGlobals();
});
it('rejects invalid configuration and authentication before contacting identity', async () => {
  await expect(buildServer({ rateLimitMax: 0 })).rejects.toThrow(
    'positive integer',
  );
  const app = await buildServer();
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  try {
    expect(
      (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: {} }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          url: '/v1/users/me',
          headers: { authorization: 'Bearer invalid' },
        })
      ).statusCode,
    ).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
it('maps identity timeouts and invalid JSON to controlled errors', async () => {
  const app = await buildServer();
  const upstream = vi
    .fn()
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(new Response('not JSON'))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ name: 'user' }));
  vi.stubGlobal('fetch', upstream);
  try {
    const headers = {
      authorization: 'Bearer ' + app.jwt.sign({ sub: 'user' }),
    };
    for (let i = 0; i < 2; i++) {
      const failure = await app.inject({ url: '/v1/users/me', headers });
      expect(failure.statusCode).toBe(502);
      expect(failure.json<unknown>()).toEqual({
        error: 'upstream_unavailable',
      });
    }
    expect(
      (
        await app.inject({
          url: '/v1/auth/logout',
          method: 'POST',
          payload: { refresh_token: 'a'.repeat(43) },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ url: '/v1/users/me', headers })).statusCode,
    ).toBe(200);
    for (const url of ['/ready', '/health', '/metrics'])
      expect((await app.inject({ url })).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});

it.each([
  ['PORT', '0'],
  ['JWT_SECRET', 'short'],
])('rejects invalid %s at startup', async (key, value) => {
  vi.resetModules();
  vi.stubEnv(key, value);
  try {
    await expect(import('../src/server.js')).rejects.toThrow(key);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('relays valid login JSON and preserves the upstream status', async () => {
  const app = await buildServer();
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(Response.json({ error: 'denied' }, { status: 401 })),
  );
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'test@example.org', password: 'bad' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<unknown>()).toEqual({ error: 'denied' });
  } finally {
    await app.close();
  }
});

it('keeps client errors distinct from upstream failures', async () => {
  const app = await buildServer();
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  try {
    for (const [type, payload, status] of [
      ['application/json', '{', 400],
      ['application/json', 'x'.repeat(8193), 413],
      ['application/xml', '<login/>', 415],
    ] as const) {
      const result = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { 'content-type': type },
        payload,
      });
      expect(result.statusCode).toBe(status);
      expect(result.json<unknown>()).toEqual({ error: 'invalid_request' });
    }
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
