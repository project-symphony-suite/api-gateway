# API Gateway

Fastify gateway with bounded request bodies, JWT verification, rate limits, and explicit Identity Service routes. When `REDIS_URL` is configured, rate limits are shared through Redis under `ps:api-gateway:rate-limit:`; Redis errors fail closed for requests and `/ready` checks Redis connectivity. Without `REDIS_URL`, the in-memory limiter is for isolated development and tests. Configure `JWT_JWKS` with Identity’s public P-256 verification keys and set `IDENTITY_SERVICE_URL` for local topology.

Routes: `GET /health`, `GET /ready`, `GET /metrics`, `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/refresh`, `POST /v1/auth/logout`, and authenticated `GET /v1/users/me`. Auth routes proxy only to the configured identity upstream; upstream calls time out after three seconds.

## Requirements and setup

Use Node 22.14.0 and npm 10.9.2. Install dependencies with `npm ci`. Copy `.env.example` to `.env` if desired; `PORT` defaults to `8080`.

## Run and endpoints

Run with `npm run dev` or `npm start` after building. `GET /health`, `/ready`, and `/metrics` return process health, dependency readiness, and a Prometheus text metric. Each response includes `X-Request-ID`; requests are logged as JSON. Shutdown is graceful on SIGTERM. For local Redis, start the platform's `core` Compose profile.

## Checks

`npm run fmt`, `npm run fmt-check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test-integration`, `npm run build`, `npm run scan`, and `npm run check` provide the required command contract. The integration test requires Redis at `REDIS_URL` (default `redis://127.0.0.1:6379`) and verifies shared rate limits and TTL expiry across two gateway instances. `npm run scan` uses npm audit and Gitleaks. Install Gitleaks 8.30.1 separately. Run `npm run hooks` to install the repository hooks; do not bypass them with `--no-verify`.

## Container

Build with `docker build -t api-gateway:local .`; run with `docker run --rm -p 8080:8080 api-gateway:local`.

## Pull request checks

GitHub runs `Required quality` on pull requests and merge groups using `npm run check` with disposable service containers. Locally, run the same checks with the dependencies above, then run `bash scripts/scan-image.sh` with Docker running. Docker pulls Trivy 0.69.3 automatically. A high or critical image vulnerability or a scan failure blocks this check. Fix the underlying issue and rerun the checks before merging.

## Required quality checks

Run `npm run check` before pushing. The GitHub **Required quality** job runs
the same checks, followed by the image scan. TypeScript and type-aware ESLint
check source, tests and Vitest configs, including unsafe operations and
unhandled promises. Use `async` and `await` with `try/catch/finally` in place of promise chains. `npm run test:quality` runs unit and integration tests
together with strict rejection handling. V8 coverage must reach 80% of lines
and 75% of branches across all source files.

## Registration policy

Gateway and Identity trim surrounding Unicode whitespace from names and email
addresses. Names must contain 1–100 Unicode code points after trimming.
Passwords use 12–128 code points and are never trimmed or normalized. Login
retains support for existing shorter passwords.

Registration accepts ASCII dot-atom mailboxes with a dotted DNS domain.
The local part allows letters, digits and standard atom punctuation, with
single dots between atoms. It is limited to 64 characters. Each domain label
allows 1–63 letters, digits or interior hyphens. The full address is limited
to 254 characters. Identity lowercases the entire validated address for storage.
Quoted addresses, display names and internationalized mailbox text are unsupported.

## Protected domain routing

Configure trusted origins with `BOOKING_SERVICE_URL`, `MATCHING_SERVICE_URL`, `PAYMENT_SERVICE_URL` and `LOCATION_SERVICE_URL` only after the destination enforces its own access policy. Leaving an origin unset keeps those routes disabled. The gateway forwards bearer credentials and booking creation idempotency keys only to the configured destinations. Redirects are disabled. Payment intent creation, location lookups and internal writers have no public proxy routes.
