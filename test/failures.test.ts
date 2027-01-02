import { afterEach, expect, it, vi } from 'vitest';
import { jwks, bearer } from './tokens.js';
process.env.JWT_JWKS = jwks;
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
      authorization: bearer(),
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
  ['JWT_JWKS', 'short'],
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

it('enforces the Identity registration policy before forwarding', async () => {
  const app = await buildServer();
  const upstream = vi.fn(() => Response.json({}, { status: 201 }));
  vi.stubGlobal('fetch', upstream);
  let client = 0;
  async function check(
    email: string,
    name: string,
    password: string,
    valid: boolean,
  ) {
    upstream.mockClear();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      remoteAddress: '192.0.2.' + String(++client),
      payload: { email, name, password },
    });
    expect(res.statusCode).toBe(valid ? 201 : 400);
    expect(upstream).toHaveBeenCalledTimes(valid ? 1 : 0);
  }
  try {
    const email = ' A.b+tag@Sub-1.Example.test ';
    const password = 'abcdefghijkl';
    const max = 'a'.repeat(64) + '@' + 'b.'.repeat(93) + 'com';
    await check(max, 'A', password, true);
    for (const bad of [
      '@',
      'a@@b',
      'a@b',
      '.a@x.test',
      'a..b@x.test',
      'a@-x.test',
      'a@x-.test',
      'a@x..test',
      'é@x.test',
      'A <a@x.test>',
      'a'.repeat(65) + '@x.test',
      'a@' + 'x'.repeat(64) + '.test',
      max + 'x',
    ]) {
      await check(bad, 'A', password, false);
    }
    await check(email, '  ', password, false);
    for (const char of ['a', 'é', '😀']) {
      await check(email, ' ' + char.repeat(100) + ' ', char.repeat(12), true);
      await check(email, char, char.repeat(128), true);
      await check(email, char.repeat(101), password, false);
      await check(email, char, char.repeat(11), false);
      await check(email, char, char.repeat(129), false);
    }
  } finally {
    await app.close();
  }
});

it('rejects invalid access tokens before proxying', async () => {
  const app = await buildServer({ rateLimitMax: 100 });
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  try {
    for (const authorization of [
      bearer({ iss: 'other' }),
      bearer({ aud: 'other' }),
      bearer({ exp: 1 }),
      bearer({ iat: undefined }),
      bearer({ exp: undefined }),
      bearer({ iat: Date.now() }),
      bearer({ exp: Date.now() }),
      bearer({ sub: 'bad' }),
      bearer({ nbf: Date.now() }),
      bearer({ nbf: null }),
      bearer({ nbf: 1.5 }),
      bearer({}, 'unknown'),
    ]) {
      expect(
        (await app.inject({ url: '/v1/users/me', headers: { authorization } }))
          .statusCode,
      ).toBe(401);
    }
    expect(
      (
        await app.inject({
          url: '/v1/users/me',
          headers: { authorization: bearer({ role: 'admin' }) },
        })
      ).statusCode,
    ).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
