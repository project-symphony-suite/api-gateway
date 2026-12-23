import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let serverProcess: ChildProcess | undefined;
let baseUrl = '';
let identityServer: ReturnType<typeof createHttpServer> | undefined;
let forwardedAuthorization = '';

async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('failed to reserve a TCP port');
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  return address.port;
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error(`server did not become ready at ${url}`);
}

describe('API gateway HTTP integration', () => {
  beforeAll(async () => {
    identityServer = createHttpServer((request, response) => {
      forwardedAuthorization = request.headers.authorization ?? '';
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/auth/login')
        response.end(
          JSON.stringify({ access_token: 'test-token', token_type: 'Bearer' }),
        );
      else if (request.url === '/v1/auth/refresh')
        response.end(JSON.stringify({ access_token: 'rotated-token' }));
      else if (request.url === '/v1/auth/logout') {
        response.statusCode = 204;
        response.end();
      } else if (request.url === '/v1/users/me')
        response.end(
          JSON.stringify({ id: 'user-1', email: 'user@example.test' }),
        );
      else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'not_found' }));
      }
    });
    await new Promise<void>((resolve, reject) => {
      identityServer?.once('error', reject);
      identityServer?.listen(0, '127.0.0.1', resolve);
    });
    const identityAddress = identityServer.address();
    if (!identityAddress || typeof identityAddress === 'string')
      throw new Error('identity mock did not bind');
    const port = await reservePort();
    baseUrl = `http://127.0.0.1:${String(port)}`;
    serverProcess = spawn(
      process.execPath,
      ['--import', 'tsx', 'src/server.ts'],
      {
        env: {
          ...process.env,
          PORT: String(port),
          JWT_SECRET: 'local-test-signing-key-with-32-chars-minimum',
          IDENTITY_SERVICE_URL: `http://127.0.0.1:${String(identityAddress.port)}`,
        },
        stdio: 'ignore',
      },
    );
    await waitForServer(`${baseUrl}/health`);
  }, 20_000);

  afterAll(() => {
    serverProcess?.kill('SIGTERM');
    identityServer?.close();
  });

  it('serves health and emits a request ID', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('rejects invalid auth input before proxying', async () => {
    const response = await fetch(`${baseUrl}/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'short' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
  });

  it('proxies refresh and logout with bounded token input', async () => {
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: 'x'.repeat(43) }),
    };
    const refreshed = await fetch(`${baseUrl}/v1/auth/refresh`, options);
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toEqual({ access_token: 'rotated-token' });
    const loggedOut = await fetch(`${baseUrl}/v1/auth/logout`, options);
    expect(loggedOut.status).toBe(204);
    const invalid = await fetch(`${baseUrl}/v1/auth/refresh`, {
      ...options,
      body: JSON.stringify({ refresh_token: 'short' }),
    });
    expect(invalid.status).toBe(400);
  });

  it('proxies login and verifies then forwards a profile token', async () => {
    const login = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'user@example.test',
        password: 'a-long-password',
      }),
    });
    expect(login.status).toBe(200);
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    ).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        sub: 'user-1',
        iat: now,
        exp: now + 60,
        iss: 'identity-service',
      }),
    ).toString('base64url');
    const signature = createHmac(
      'sha256',
      'local-test-signing-key-with-32-chars-minimum',
    )
      .update(`${header}.${claims}`)
      .digest('base64url');
    const authorization = `Bearer ${header}.${claims}.${signature}`;
    const profile = await fetch(`${baseUrl}/v1/users/me`, {
      headers: { authorization },
    });
    expect(profile.status).toBe(200);
    expect(await profile.json()).toMatchObject({ id: 'user-1' });
    expect(forwardedAuthorization).toBe(authorization);
  });
});
