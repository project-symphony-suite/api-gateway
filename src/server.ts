import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { randomUUID } from 'node:crypto';

const port = Number(process.env.PORT ?? '8080');
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT must be 1..65535');

const server = createServer(
  (request: IncomingMessage, response: ServerResponse) => {
    const requestId = randomUUID();
    const path = new URL(
      request.url ?? '/',
      `http://${request.headers.host ?? 'localhost'}`,
    ).pathname;
    response.setHeader('X-Request-ID', requestId);
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    const result =
      path === '/health'
        ? { status: 'ok' }
        : path === '/ready'
          ? { status: 'ready' }
          : undefined;
    const status = result ? 200 : path === '/metrics' ? 200 : 404;
    response.statusCode = status;
    if (path === '/metrics') {
      response.setHeader('Content-Type', 'text/plain; version=0.0.4');
      response.end('gateway_up 1\n');
    } else
      response.end(
        JSON.stringify(result ?? { error: 'not_found', request_id: requestId }),
      );
    process.stdout.write(
      `${JSON.stringify({ level: 'info', request_id: requestId, method: request.method, path, status })}\n`,
    );
  },
);

server.listen(port, '0.0.0.0');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
