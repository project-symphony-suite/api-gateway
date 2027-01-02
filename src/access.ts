import { createPublicKey } from 'node:crypto';

const maxAccessLifetimeSeconds = 15 * 60;
const userIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function loadKeys(raw: string | undefined): Map<string, string> {
  try {
    const data: unknown = JSON.parse(raw ?? '');
    if (
      !data ||
      typeof data !== 'object' ||
      !('keys' in data) ||
      !Array.isArray(data.keys) ||
      !data.keys.length
    )
      throw Error();
    const keys = new Map<string, string>();
    const entries: unknown[] = data.keys;
    for (const entry of entries) {
      if (!isRecord(entry)) throw Error();
      const { kid, kty, crv, x, y, d, alg, use } = entry;
      if (
        typeof kid !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(kid) ||
        keys.has(kid) ||
        kty !== 'EC' ||
        crv !== 'P-256' ||
        typeof x !== 'string' ||
        typeof y !== 'string' ||
        d !== undefined ||
        (alg !== undefined && alg !== 'ES256') ||
        (use !== undefined && use !== 'sig')
      )
        throw Error();
      const key = createPublicKey({ format: 'jwk', key: { kty, crv, x, y } });
      keys.set(kid, key.export({ type: 'spki', format: 'pem' }).toString());
    }
    return keys;
  } catch {
    throw new Error('JWT_JWKS must contain unique public P-256 keys');
  }
}

export function profileStatus(
  claims: Record<string, unknown>,
): 401 | 403 | 200 {
  const { iat, exp, sub, role, aud, iss, nbf } = claims;
  const now = Math.floor(Date.now() / 1000);
  if (
    iss !== 'identity-service' ||
    aud !== 'symphony-api' ||
    typeof sub !== 'string' ||
    !userIdPattern.test(sub)
  )
    return 401;
  if (
    !isTimestamp(iat) ||
    !isTimestamp(exp) ||
    iat > now ||
    exp <= now ||
    exp - iat > maxAccessLifetimeSeconds ||
    (nbf !== undefined && (!isTimestamp(nbf) || nbf > now))
  )
    return 401;
  return role === 'driver' || role === 'guest' ? 200 : 403;
}
