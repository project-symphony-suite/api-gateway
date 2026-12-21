# API Gateway

Fastify gateway with bounded request bodies, JWT verification, in-memory request rate limits, and explicit Identity Service routes. The rate limiter is process-local in Phase 3; Redis-backed shared limits are Phase 4 work. Configure `JWT_SECRET` to the same key used by Identity Service and set `IDENTITY_SERVICE_URL` for local topology.

Routes: `GET /health`, `GET /ready`, `GET /metrics`, `POST /v1/auth/register`, `POST /v1/auth/login`, and authenticated `GET /v1/users/me`. Auth routes proxy only to the configured identity upstream; upstream calls time out after three seconds.

Minimal TypeScript/Node.js gateway scaffold. Routing, authentication, rate limiting, and upstream integrations remain future work; this scaffold does not proxy business traffic.

## Requirements and setup

Use Node 22.14.0 and npm 10.9.2. Install dependencies with `npm ci`. Copy `.env.example` to `.env` if desired; `PORT` defaults to `8080`.

## Run and endpoints

Run with `npm run dev` or `npm start` after building. `GET /health`, `/ready`, and `/metrics` return process health, process-only readiness, and a Prometheus text metric. Each response includes `X-Request-ID`; requests are logged as JSON. Shutdown is graceful on SIGTERM.

## Checks

`npm run fmt`, `npm run fmt-check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test-integration`, `npm run build`, `npm run scan`, and `npm run check` provide the required command contract. `npm run scan` uses npm audit and Gitleaks. Install Gitleaks 8.30.1 separately. Run `npm run hooks` to install the repository hooks; do not bypass them with `--no-verify`.

## Container

Build with `docker build -t api-gateway:local .`; run with `docker run --rm -p 8080:8080 api-gateway:local`.
