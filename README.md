# API Gateway

Minimal TypeScript/Node.js gateway scaffold. Routing, authentication, rate limiting, and upstream integrations remain future work; this scaffold does not proxy business traffic.

## Requirements and setup

Use Node 22.14.0 and npm 10.9.2. Install dependencies with `npm ci`. Copy `.env.example` to `.env` if desired; `PORT` defaults to `8080`.

## Run and endpoints

Run with `npm run dev` or `npm start` after building. `GET /health`, `/ready`, and `/metrics` return process health, process-only readiness, and a Prometheus text metric. Each response includes `X-Request-ID`; requests are logged as JSON. Shutdown is graceful on SIGTERM.

## Checks

`npm run fmt`, `npm run fmt-check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test-integration`, `npm run build`, `npm run scan`, and `npm run check` provide the required command contract. `npm run scan` uses npm audit and Gitleaks. Install Gitleaks 8.30.1 separately. Run `npm run hooks` to install the repository hooks; do not bypass them with `--no-verify`.

## Container

Build with `docker build -t api-gateway:local .`; run with `docker run --rm -p 8080:8080 api-gateway:local`.
