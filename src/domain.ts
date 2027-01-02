import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { isRecord, profileStatus } from './access.js';

type Role = 'driver' | 'guest';
interface RoutePolicy {
  service: 'booking' | 'matching' | 'payment' | 'location';
  method: 'GET' | 'POST';
  path: string;
  role?: Role;
  ownerField?: 'userId' | 'driverId';
}
const policies: RoutePolicy[] = [
  {
    service: 'booking',
    method: 'POST',
    path: '/v1/bookings',
    role: 'guest',
    ownerField: 'userId',
  },
  {
    service: 'booking',
    method: 'GET',
    path: '/v1/bookings/:id',
    role: 'guest',
  },
  {
    service: 'booking',
    method: 'POST',
    path: '/v1/bookings/:id/cancel',
    role: 'guest',
  },
  {
    service: 'matching',
    method: 'POST',
    path: '/v1/rides/request',
    role: 'guest',
    ownerField: 'userId',
  },
  { service: 'matching', method: 'GET', path: '/v1/rides/:id' },
  {
    service: 'matching',
    method: 'POST',
    path: '/v1/rides/:id/accept',
    role: 'driver',
  },
  {
    service: 'matching',
    method: 'POST',
    path: '/v1/rides/:id/cancel',
    role: 'guest',
  },
  {
    service: 'payment',
    method: 'GET',
    path: '/v1/payments/:id',
    role: 'guest',
  },
  {
    service: 'location',
    method: 'POST',
    path: '/v1/location/update',
    role: 'driver',
    ownerField: 'driverId',
  },
];

async function authorize(
  request: FastifyRequest,
  policy: RoutePolicy,
): Promise<number> {
  try {
    const claims = await request.jwtVerify<Record<string, unknown>>();
    const status = profileStatus(claims);
    if (status !== 200) return status;
    if (policy.role && policy.role !== claims.role) return 403;
    if (policy.ownerField) {
      if (!isRecord(request.body)) return 400;
      const owner = request.body[policy.ownerField];
      if (typeof owner !== 'string') return 400;
      if (owner !== claims.sub) return 403;
    }
    return 200;
  } catch {
    return 401;
  }
}

function targetPath(policy: RoutePolicy, params: unknown): string | undefined {
  if (!policy.path.includes(':id')) return policy.path;
  if (
    !isRecord(params) ||
    typeof params.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(params.id) ||
    params.id === 'intents'
  )
    return undefined;
  return policy.path.replace(':id', params.id);
}

async function proxy(
  policy: RoutePolicy,
  origin: string,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer '))
    return reply.code(401).send({ error: 'unauthorized' });
  const status = await authorize(request, policy);
  if (status !== 200)
    return reply.code(status).send({
      error:
        status === 401
          ? 'unauthorized'
          : status === 403
            ? 'forbidden'
            : 'invalid_request',
    });
  const path = targetPath(policy, request.params);
  if (!path) return reply.code(404).send({ error: 'not_found' });
  const headers: Record<string, string> = { authorization };
  const key = request.headers['idempotency-key'];
  if (typeof key === 'string' && path === '/v1/bookings')
    headers['idempotency-key'] = key;
  const options: RequestInit = {
    method: policy.method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  };
  if (policy.ownerField) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(request.body);
  }
  try {
    const response = await fetch(origin + path, options);
    const body: unknown = await response.json();
    return await reply.code(response.status).send(body);
  } catch {
    return reply.code(502).send({ error: 'upstream_unavailable' });
  }
}

export function registerDomainRoutes(app: FastifyInstance) {
  for (const policy of policies) {
    const address = process.env[policy.service.toUpperCase() + '_SERVICE_URL'];
    if (!address) continue;
    const upstream = new URL(address);
    if (
      !['http:', 'https:'].includes(upstream.protocol) ||
      upstream.pathname !== '/' ||
      upstream.username ||
      upstream.password ||
      upstream.search ||
      upstream.hash
    )
      throw new Error('Invalid service origin');
    app.route({
      method: policy.method,
      url: policy.path,
      handler: async (request, reply) =>
        proxy(policy, upstream.origin, request, reply),
    });
  }
}
