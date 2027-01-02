import { expect, it, vi } from 'vitest';
import { bearer, jwks } from './tokens.js';
process.env.JWT_JWKS = jwks;
const { buildServer } = await import('../src/server.js');
const subject = '00000000-0000-4000-8000-000000000001';

it('routes only authenticated operations to configured origins', async () => {
  for (const service of ['BOOKING', 'MATCHING', 'PAYMENT', 'LOCATION'])
    vi.stubEnv(
      service + '_SERVICE_URL',
      'http://' + service.toLowerCase() + '.test',
    );
  const app = await buildServer({ rateLimitMax: 100 });
  const upstream = vi.fn(() => Promise.resolve(Response.json({ ok: true })));
  vi.stubGlobal('fetch', upstream);
  try {
    const guest = { authorization: bearer() };
    const driver = { authorization: bearer({ role: 'driver' }) };
    const booking = { userId: subject };
    expect((await app.inject('/v1/bookings/id')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url: '/v1/payments/id',
          headers: { authorization: 'Bearer garbage' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: '/v1/payments/id',
          headers: { authorization: bearer({ role: 'admin' }) },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/rides/id/accept',
          headers: guest,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/bookings',
          headers: guest,
          payload: { userId: 'other' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/bookings',
          headers: guest,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/bookings',
          headers: guest,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ url: '/v1/payments/intents', headers: guest }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: '/v1/bookings/a%2Fb', headers: guest }))
        .statusCode,
    ).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/bookings',
          headers: { ...guest, 'idempotency-key': 'abc', 'x-user-id': 'other' },
          payload: booking,
        })
      ).statusCode,
    ).toBe(200);
    expect(upstream).toHaveBeenCalledWith(
      'http://booking.test/v1/bookings',
      expect.objectContaining({
        redirect: 'error',
        headers: {
          ...guest,
          'idempotency-key': 'abc',
          'content-type': 'application/json',
        },
      }),
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/location/update',
          headers: driver,
          payload: { driverId: subject },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/rides/id/accept',
          headers: driver,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: '/v1/rides/id', headers: driver })).statusCode,
    ).toBe(200);
    upstream.mockResolvedValueOnce(
      Response.json({ error: 'not_found' }, { status: 404 }),
    );
    expect(
      (await app.inject({ url: '/v1/payments/id', headers: guest })).statusCode,
    ).toBe(404);
    upstream.mockRejectedValueOnce(new Error('timeout'));
    expect(
      (await app.inject({ url: '/v1/bookings/id', headers: guest })).statusCode,
    ).toBe(502);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
