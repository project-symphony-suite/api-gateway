import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.JWT_SECRET ??= 'integration-test-secret-with-at-least-32-bytes';

const { buildServer } = await import('../src/server.js');
const servers: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('Redis-backed gateway rate limits', () => {
  it('shares counters across instances and expires them at the window boundary', async () => {
    const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
    const namespace = `ps:api-gateway:test:${crypto.randomUUID()}:`;
    const windowMs = 1500;
    const first = await buildServer({
      redisUrl,
      rateLimitMax: 2,
      rateLimitTimeWindow: windowMs,
      rateLimitNamespace: namespace,
    });
    const second = await buildServer({
      redisUrl,
      rateLimitMax: 2,
      rateLimitTimeWindow: windowMs,
      rateLimitNamespace: namespace,
    });
    servers.push(first, second);
    await Promise.all([first.ready(), second.ready()]);

    expect((await first.inject('/health')).statusCode).toBe(200);
    expect((await second.inject('/health')).statusCode).toBe(200);
    expect((await first.inject('/health')).statusCode).toBe(429);

    await new Promise((resolve) => setTimeout(resolve, windowMs + 100));
    expect((await second.inject('/health')).statusCode).toBe(200);
  });
});
