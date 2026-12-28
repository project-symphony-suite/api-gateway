import { generateKeyPairSync, sign } from 'node:crypto';
const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
export const jwks = JSON.stringify({
  keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }],
});
export function bearer(
  fields: Record<string, unknown> = {},
  kid = 'test',
): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const input =
    encode({ alg: 'ES256', typ: 'JWT', kid }) +
    '.' +
    encode({
      sub: '00000000-0000-4000-8000-000000000001',
      role: 'guest',
      iat: now,
      exp: now + 60,
      iss: 'identity-service',
      aud: 'symphony-api',
      ...fields,
    });
  return (
    'Bearer ' +
    input +
    '.' +
    sign('sha256', Buffer.from(input), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')
  );
}
