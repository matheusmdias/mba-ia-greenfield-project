# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis (queue broker):** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO (object storage):** `docker compose exec minio mc ready local` — expect `The cluster 'local' is ready`
- **Bucket provisioning:** `docker compose ps -a minio-init` — expect `Exited (0)` (one-shot job that creates the `streamtube-videos` bucket; idempotent)
- **Video worker:** `docker compose logs video-worker` — expect `Consuming queue "video-processing"` (it waits for `node_modules` before starting, so run `npm install` first on a fresh clone)

`docker compose up -d` also starts `video-worker`, the queue consumer — it is part of the environment (the e2e suite depends on it), unlike the API dev server.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000` (the container idles; the dev server runs only when started explicitly)
- `video-worker` — queue consumer (`src/worker.ts`), same image and bind mount as `nestjs-api`, runs `npm run start:worker:dev`; no HTTP port
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, web UI `8025`
- `minio` — S3-compatible object storage, API `9000`, console `9001`, credentials `streamtube` / `streamtube-secret`
- `minio-init` — one-shot job that creates the private bucket `streamtube-videos`, then exits
- `redis` — BullMQ broker, port `6379` (AOF persistence, `maxmemory-policy noeviction`)

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db
docker compose logs -f video-worker

# The worker has no watch mode: restart it after changing worker-side code
docker compose restart video-worker

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker                     # Run the compiled worker (dist/worker)
npm run migration:run                    # Apply pending migrations
npm run openapi:export                   # Regenerate openapi.json

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

`npm run start:worker:dev` (TypeScript worker, no build) is the command of the `video-worker` service — do not start a second worker inside `nestjs-api`.

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose logs video-worker
docker compose exec db pg_isready -U streamtube
docker compose exec redis redis-cli ping
docker compose exec minio mc ready local
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

Infrastructure required by the suites (all from `docker compose up -d`): integration tests use the real `db`, `minio`, `redis` and the `ffmpeg`/`ffprobe` installed in the dev image; the e2e suite also needs the `video-worker` container running — `test/videos-flow.e2e-spec.ts` uploads a real video and waits up to 60s for the worker to mark it `ready`. Queue integration tests use a unique BullMQ `prefix`, so the running worker never consumes their jobs.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos (upload, processing and streaming)

Code lives in `src/videos/` (`VideosModule`, API side) and `src/videos/processing/` (`VideoProcessingModule`, worker side). Decisions: `docs/decisions/technical-decisions-phase-03-videos.md`; plan and contracts: `docs/phases/phase-03-videos/phase-03-videos.md`.

**Flow** — the API never receives or serves video bytes; it only returns JSON with presigned storage URLs:

1. `POST /videos` → creates the video as `draft` in the user's channel, opens an S3 multipart upload and returns `upload.parts` (presigned `PUT` URLs, 64 MiB parts, each URL signs its exact `Content-Length`, valid 1h). Max size 10 GiB, `content_type` must be `video/*`.
2. The client `PUT`s each part straight to the storage and keeps the `ETag` of each response. `GET /videos/{slug}/upload` resumes: lists the parts already received and re-signs only the pending ones.
3. `POST /videos/{slug}/upload/complete` (`202`) → completes the multipart upload, checks the stored size, moves `draft → processing` and enqueues `process-video` (`jobId = videoId`). Retrying after a partial failure is safe.
4. `video-worker` consumes the job: `ffprobe` (duration + metadata) and `ffmpeg` (JPEG thumbnail at 10% of the duration, max 1280 px wide) read the original through an internal presigned URL; the thumbnail goes to `videos/{id}/thumbnail.jpg`; the video becomes `ready`.
5. `GET /videos/{slug}` returns status, metadata and `thumbnail_url`; `GET /videos/{slug}/stream` and `GET /videos/{slug}/download` return `{ url, expires_at }` (presigned `GET`, valid 6h). The storage answers `Range` requests with `206 Partial Content`; the download URL forces `Content-Disposition: attachment`.

**Endpoints** — all require `Authorization: Bearer <access_token>`, are owner-only (another user's video → `404 VIDEO_NOT_FOUND`) and are limited to 120 requests/min per route and IP (`@Throttle` on `VideosController`). `{slug}` is the 11-character public id (`[A-Za-z0-9_-]`).

| Route | Success | Domain errors |
|-------|---------|---------------|
| `POST /videos` | `201` video + `upload` session | `404 CHANNEL_NOT_FOUND` |
| `GET /videos/{slug}` | `200` video | `404 VIDEO_NOT_FOUND` |
| `GET /videos/{slug}/upload` | `200` upload session | `404`, `409 INVALID_VIDEO_STATUS` |
| `POST /videos/{slug}/upload/complete` | `202` video (`processing`) | `400 INVALID_UPLOAD_PARTS`, `404`, `409`, `422 UPLOAD_SIZE_MISMATCH` |
| `GET /videos/{slug}/stream` | `200 { url, expires_at }` | `404`, `409` (not `ready`) |
| `GET /videos/{slug}/download` | `200 { url, expires_at }` | `404`, `409` (not `ready`) |

**Status** (`videos.status`): `draft → processing → ready | error`. Every transition is a conditional `UPDATE ... WHERE status = :expected` in `VideosRepository`. Failures: size mismatch on completion → object removed, `error`; broker refusing the job → back to `draft` (complete again); invalid media or no video stream → `UnrecoverableError`, `error` + `error_message`; transient failures (storage, database, ffmpeg timeout) → 3 attempts with exponential backoff from 10s, the last one sets `error`.

**Queue** — BullMQ on Redis (`QueueModule`, shared connection from `redisConfig`): queue `video-processing`, job `process-video`, payload `{ videoId }`, `attempts: 3`, completed jobs kept 24h and failed jobs 7 days. Only `WorkerModule` (`src/worker.module.ts`, entry `src/worker.ts`, application context without HTTP) registers the consumer (`VideoProcessingProcessor`, concurrency 1); `AppModule` only produces. The worker closes the consumer on `SIGTERM` (shutdown hooks; the npm scripts use `exec` so the signal reaches Node) and the service has `stop_grace_period: 2m`.

**Storage** — `StorageModule` (`src/storage/`, AWS SDK v3, path-style, checksums `WHEN_REQUIRED`) over one private bucket: `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. URLs handed to clients are signed against `STORAGE_PUBLIC_ENDPOINT`; the worker reads through `STORAGE_ENDPOINT`. The SigV4 signature covers the host, so a client outside the Compose network needs `STORAGE_PUBLIC_ENDPOINT` set to a host it can reach (e.g. `http://localhost:9000`).

**Environment variables** (`.env.example`): `STORAGE_ENDPOINT` (`http://minio:9000`), `STORAGE_PUBLIC_ENDPOINT` (defaults to `STORAGE_ENDPOINT`), `STORAGE_REGION` (`us-east-1`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` (required), `STORAGE_BUCKET` (`streamtube-videos`), `REDIS_HOST` (`redis`), `REDIS_PORT` (`6379`). Validated by Joi in `src/config/env.validation.ts`.

**Database** — table `videos` (migration `1798464195769-CreateVideos.ts`): unique `slug`, FK `channel_id → channels`, enum `videos_status_enum`, `size_bytes` as `bigint` read as `number`, `metadata` as `jsonb`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
