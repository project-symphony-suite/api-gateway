import { registerDomainRoutes } from './domain.js';
import { isRecord, loadKeys, profileStatus } from './access.js';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { Redis } from 'ioredis';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const mailboxPattern =
  "^[A-Za-z0-9!#$%&'*+/=?^_{|}~`-]+([.][A-Za-z0-9!#$%&'*+/=?^_{|}~`-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$";

function normalizeRegistration(body: unknown): void {
  if (!body || typeof body !== 'object') return;
  // Match Go strings.TrimSpace, including U+0085 and excluding U+FEFF.
  const trim = (value: string) =>
    value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if ('name' in body && typeof body.name === 'string')
    body.name = trim(body.name);
  if ('email' in body && typeof body.email === 'string')
    body.email = trim(body.email);
}

const port = Number(process.env.PORT ?? '8080');
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT must be 1..65535');
const keys = loadKeys(process.env.JWT_JWKS);
const identityUrl =
  process.env.IDENTITY_SERVICE_URL ?? 'http://identity-service:8080';

export interface ServerOptions {
  redisUrl?: string;
  rateLimitMax?: number;
  rateLimitTimeWindow?: number | string;
  rateLimitNamespace?: string;
}

export async function buildServer(
  options: ServerOptions = {},
): Promise<FastifyInstance> {
  const rateLimitMax = options.rateLimitMax ?? 60;
  if (!Number.isInteger(rateLimitMax) || rateLimitMax < 1)
    throw new Error('rateLimitMax must be a positive integer');

  const redisUrl = options.redisUrl ?? process.env.REDIS_URL;
  const redis = redisUrl
    ? new Redis(redisUrl, { connectTimeout: 1000, maxRetriesPerRequest: 1 })
    : undefined;
  const app = Fastify({
    logger: true,
    bodyLimit: 8192,
    requestIdHeader: 'x-request-id',
  });
  redis?.on('error', (error: Error) => {
    app.log.error({ err: error }, 'Redis rate-limit store unavailable');
  });
  app.addHook('onReady', async () => {
    await redis?.ping();
  });
  app.addHook('onClose', async () => {
    if (redis?.status === 'ready') await redis.quit();
    else redis?.disconnect();
  });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-ID', request.id);
  });
  app.register(jwt, {
    decode: { complete: true },
    secret: {
      public: (_request, decoded, done) => {
        const header: unknown =
          'header' in decoded ? decoded.header : undefined;
        const kid = isRecord(header) ? header.kid : undefined;
        const key = typeof kid === 'string' ? keys.get(kid) : undefined;
        if (!key) {
          done(new Error('unknown key'), undefined);
          return;
        }
        done(null, key);
      },
    },
    verify: {
      algorithms: ['ES256'],
      allowedIss: 'identity-service',
      allowedAud: 'symphony-api',
    },
  });
  app.register(rateLimit, {
    max: rateLimitMax,
    timeWindow: options.rateLimitTimeWindow ?? '1 minute',
    skipOnError: false,
    ...(redis
      ? {
          redis,
          nameSpace: options.rateLimitNamespace ?? 'ps:api-gateway:rate-limit:',
        }
      : {}),
  });
  await app.after();

  app.get('/health', () => Promise.resolve({ status: 'ok' }));
  app.get('/ready', async () => {
    await redis?.ping();
    return { status: 'ready' };
  });
  app.get('/metrics', async (_request, reply) => {
    reply.type('text/plain; version=0.0.4').send('gateway_up 1\n');
  });

  for (const path of [
    '/v1/auth/register',
    '/v1/auth/login',
    '/v1/auth/refresh',
    '/v1/auth/logout',
  ]) {
    const registration = path.endsWith('/register');
    const tokenRoute = path.endsWith('/refresh') || path.endsWith('/logout');
    app.post(
      path,
      {
        preValidation: (request, _reply, done) => {
          if (registration) normalizeRegistration(request.body);
          done();
        },
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: {
          body: tokenRoute
            ? {
                type: 'object',
                additionalProperties: false,
                required: ['refresh_token'],
                properties: {
                  refresh_token: {
                    type: 'string',
                    minLength: 43,
                    maxLength: 43,
                  },
                },
              }
            : {
                type: 'object',
                additionalProperties: false,
                required: registration
                  ? ['email', 'name', 'password']
                  : ['email', 'password'],
                properties: {
                  email: registration
                    ? {
                        type: 'string',
                        maxLength: 254,
                        pattern: mailboxPattern,
                        allOf: [{ pattern: '^[^@]{1,64}@' }],
                      }
                    : { type: 'string', format: 'email', maxLength: 254 },
                  name: { type: 'string', minLength: 1, maxLength: 100 },
                  password: {
                    type: 'string',
                    minLength: registration ? 12 : 1,
                    maxLength: 128,
                  },
                },
              },
        },
      },
      async (request, reply) => {
        const response = await fetch(`${identityUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request.body),
          signal: AbortSignal.timeout(3000),
        });
        if (response.status === 204) return reply.code(204).send();
        const body: unknown = await response.json();
        return reply.code(response.status).send(body);
      },
    );
  }

  app.get(
    '/v1/users/me',
    {
      preHandler: async (request, reply) => {
        try {
          if (!request.headers.authorization?.startsWith('Bearer '))
            return await reply.code(401).send({ error: 'unauthorized' });
          const claims = await request.jwtVerify<Record<string, unknown>>();
          const status = profileStatus(claims);
          if (status !== 200)
            return await reply
              .code(status)
              .send({ error: status === 401 ? 'unauthorized' : 'forbidden' });
        } catch {
          return reply.code(401).send({ error: 'unauthorized' });
        }
      },
    },
    async (request, reply) => {
      const authorization = request.headers.authorization;
      if (!authorization)
        return reply.code(401).send({ error: 'unauthorized' });
      const response = await fetch(`${identityUrl}/v1/users/me`, {
        headers: { authorization },
        signal: AbortSignal.timeout(3000),
      });
      const body: unknown = await response.json();
      return reply.code(response.status).send(body);
    },
  );

  registerDomainRoutes(app);
  app.setErrorHandler((error, _request, reply) => {
    if (
      error instanceof Error &&
      'statusCode' in error &&
      error.statusCode === 429
    )
      return reply.code(429).send({ error: 'rate_limit_exceeded' });
    if (error instanceof Error && 'statusCode' in error) {
      const status = error.statusCode;
      if (status === 400 || status === 413 || status === 415)
        return reply.code(status).send({ error: 'invalid_request' });
    }
    if (error instanceof Error && 'validation' in error)
      return reply.code(400).send({ error: 'invalid_request' });
    app.log.error({ err: error }, 'request failed');
    return reply.code(502).send({ error: 'upstream_unavailable' });
  });
  return app;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const app = await buildServer();
  await app.listen({ port, host: '0.0.0.0' });
  await new Promise<void>((resolveSignal) => {
    process.once('SIGTERM', resolveSignal);
    process.once('SIGINT', resolveSignal);
  });
  try {
    await app.close();
  } catch (err) {
    app.log.error({ err }, 'shutdown failed');
    process.exitCode = 1;
  }
}
