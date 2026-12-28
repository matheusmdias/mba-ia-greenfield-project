---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-25T15:00:16-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-28T10:13:20-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-25T15:00:16-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-25T15:00:16-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-25T15:00:16-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-25T15:00:16-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-25T15:00:16-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — nenhuma capability da Fase 03 descreve tela; as superfícies de vídeo do frontend aparecem na Fase 04 (painel de gerenciamento) e na Fase 05 (página de visualização, player, botão de download).

**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — Depende de: Fase 01
- **Phase 04:** Gerenciamento de Vídeos e Canal — Depende de: Fase 02, Fase 03

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Tecnologia da Fila de Processamento (Message Queue) | decided | A (BullMQ + Redis via `@nestjs/bullmq`) | @nestjs/bullmq@^11.0.5, bullmq@^6.9.2, ioredis@^5.11.1 |
|     └─ Last revision: 2026-12-28 — `ioredis` fixado em `^5.11.1` (antes `^6.2.0`): o `npm install`… | | | | | | |
| phase-03-videos/TD-02 | phase | Cross-layer | Estratégia de Upload de Arquivos de até 10GB | decided | B (S3 Multipart Upload direto ao storage com URLs pré-assinadas) | — |
| phase-03-videos/TD-03 | phase | Cross-layer | Disparo do Processamento após o Upload | decided | A (Conclusão explícita via API) | — |
| phase-03-videos/TD-04 | phase | Backend | Organização e Acesso ao Object Storage | decided | A (Bucket único privado, chaves por `videoId`, acesso só por URL pré-assinada) | — |
| phase-03-videos/TD-05 | phase | Backend | Biblioteca Cliente do Object Storage | decided | A (AWS SDK for JavaScript v3) | @aws-sdk/client-s3@^3.1197.0, @aws-sdk/s3-request-presigner@^3.1197.0 |
| phase-03-videos/TD-06 | phase | Backend | Execução do Worker de Vídeo | decided | A (Mesmo código NestJS, entrypoint `src/worker.ts`, container `video-worker`) | — |
| phase-03-videos/TD-07 | phase | Backend | Extração de Metadados e Geração de Thumbnail (FFmpeg) | decided | A (ffmpeg/ffprobe da distro via `spawn`, lendo URL pré-assinada interna) | ffmpeg (pacote Debian bookworm 7:5.1.x — ffmpeg + ffprobe) |
| phase-03-videos/TD-08 | phase | Cross-layer | Ciclo de Status do Vídeo e Comportamento em Falha | decided | A (Enum `draft → processing → ready/error` com transições condicionais, retry automático e erro terminal persistido) | — |
| phase-03-videos/TD-09 | phase | Cross-layer | Estratégia de URL Única por Vídeo | decided | B (ID curto aleatório base64url de 11 caracteres + `UNIQUE` + retry) | — |
| phase-03-videos/TD-10 | phase | Cross-layer | Estratégia de Streaming e Download | decided | A (URLs pré-assinadas de curta duração; o storage atende Range/206) | — |
| phase-03-videos/TD-11 | phase | Backend | Autorização de Acesso aos Vídeos nesta Fase | decided | A (Somente o dono; não-dono recebe 404) | — |
| phase-03-videos/TD-12 | phase | Repo-wide | Infraestrutura Local no Compose e Contrato de Variáveis… | decided | A (Compose único com `minio`, `minio-init`, `redis` e `video-worker`; chaves `STORAGE_*` e `REDIS_*`) | — |
| phase-03-videos/TD-13 | phase | Backend | Estratégia de Testes para Storage, Fila e Worker | decided | A (Infraestrutura real do Compose em integração e e2e) | — |
| phase-03-videos/TD-14 | phase | Backend | Rate Limiting das Rotas de Vídeo | decided | C (Override `@Throttle` de 120 req/min por rota/IP no `VideosController`) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-12, phase-03-videos/TD-13 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-06, phase-03-videos/TD-12, phase-03-videos/TD-13 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-11, phase-03-videos/TD-14 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-08, phase-03-videos/TD-13 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-13 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-09 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-14 |
| Download do vídeo pelo usuário | phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-14 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** é a única opção que entrega, com módulo oficial do NestJS 11, exatamente a semântica que o worker de vídeo precisa (attempts + backoff exponencial, `UnrecoverableError` para mídia inválida, *lock* renovado e recuperação de jobs *stalled* para processamentos longos, `jobId` para idempotência) e roda como serviço real e leve no Compose. RabbitMQ exigiria construir a semântica de job na aplicação (o transport RMQ do NestJS não faz retry/backoff nem DLX em falha); pg-boss não entrega um serviço de fila distinto exigido pelo enunciado e perde sua vantagem transacional sem adaptador para TypeORM; SQS acopla o dev local a um emulador. Versões: `bullmq` 6.x + `ioredis` (peer explícito) + `@nestjs/bullmq` 11.0.x (CommonJS). O custo do dual-write é mitigado pela transição condicional de status com compensação (TD-08).
**Libraries:** @nestjs/bullmq@^11.0.5, bullmq@^6.9.2, ioredis@^5.11.1

**Revisions:**
- 2026-12-28 — `ioredis` fixado em `^5.11.1` (antes `^6.2.0`): o `npm install` falhou com `ERESOLVE` porque `typeorm@0.3.28` declara `peerOptional ioredis@^5.0.4`; o BullMQ 6 aceita `ioredis >= 5.0.0`. Rationale: conflito de peer dependency detectado na implementação (SI-03.2); a opção A não muda.

### phase-03-videos/TD-02

**Recommendation:** é a única opção que cumpre ao mesmo tempo "10GB sem impacto na performance" (zero bytes de vídeo na API) e "retomar em caso de falha de conexão" (retomada por parte via `ListParts` + re-assinatura), usando o protocolo nativo do S3 que funciona igual em MinIO e em produção. Parâmetros recomendados: limite de **10 GiB** (`10 * 1024³` bytes) validado na criação; partes de **64 MiB** (10 GiB → 160 partes, bem abaixo do teto de 10.000; mínimo de 5 MiB exceto a última); cada URL de parte assinada com o `Content-Length` exato daquela parte e expiração de **1 hora**, re-assinável pelo endpoint de retomada; tamanho final reconferido no `HeadObject` da conclusão; `content_type` restrito a `video/*`. O pré-cadastro em rascunho acontece no mesmo request que inicia o multipart. Compatível com o BFF estrito do frontend (herdado de `phase-02-auth-frontend`): as chamadas de controle continuam passando pelo BFF até a API; somente os bytes das partes vão direto do navegador ao storage — a mesma direção "Frontend → Object Storage" do diagrama.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** mantém na API a única máquina de estados do vídeo, valida o objeto antes de enfileirar e funciona igual em MinIO e S3 sem configurar notificações de bucket. O endpoint de conclusão deve ser idempotente (se o multipart já foi concluído numa tentativa anterior, `NoSuchUpload` + `HeadObject` existente seguem o fluxo) e responder `202 Accepted`, pois o processamento é assíncrono.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** mantém um único modelo de acesso privado coerente com rascunhos (Fase 04 decide visibilidade), chaves estáveis e provisionamento como em produção. Endpoints separados por audiência, porque o header `host` faz parte da assinatura SigV4: `STORAGE_ENDPOINT` (rede interna, ex.: `http://minio:9000`) para operações e URLs consumidas pela API/worker, e `STORAGE_PUBLIC_ENDPOINT` (padrão igual ao interno) para assinar as URLs entregues aos clientes — em um navegador fora do Compose basta apontá-lo para o host exposto. CORS: o MinIO aplica CORS global (`MINIO_API_CORS_ALLOW_ORIGIN`, padrão `*`, já expondo `ETag`/`Content-Range`) e não implementa `PutBucketCors`; em S3 configura-se CORS do bucket com `ExposeHeaders: ETag`. Custos: uploads multipart incompletos são removidos automaticamente pelo MinIO (`MINIO_API_STALE_UPLOADS_EXPIRY`, padrão 24h); em S3 o equivalente é a regra de lifecycle `AbortIncompleteMultipartUpload`.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** o alvo de produção é S3, e o SDK oficial assina qualquer comando (partes do multipart, GET com `Range`/`Content-Disposition`) com a mesma API contra MinIO e S3, bastando `endpoint` + `forcePathStyle: true` em dev. Os clientes são criados com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (opt-out documentado pela AWS, necessário para URLs pré-assinadas de partes), e erros do SDK são traduzidos por `name`/`$metadata.httpStatusCode` em erros próprios da camada de storage.
**Libraries:** @aws-sdk/client-s3@^3.1197.0, @aws-sdk/s3-request-presigner@^3.1197.0

### phase-03-videos/TD-06

**Recommendation:** cumpre o container separado da arquitetura sem duplicar o modelo de dados e a configuração já decididos, mantendo um único pipeline de qualidade (lint/tsc/testes). O `AppModule` apenas **produz** jobs; somente o `WorkerModule` registra o consumidor, garantindo que a API nunca processe vídeo. O worker habilita *shutdown hooks* (o `@nestjs/bullmq` fecha os workers no desligamento da aplicação) e o serviço do Compose recebe `stop_grace_period` maior que o padrão de 10s, para que o job ativo termine antes do `SIGKILL`; concorrência de 1 job por worker (padrão do BullMQ), escalando por réplicas.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** evita dependência descontinuada e downloads de 10GB, mantendo controle total dos argumentos. Parâmetros: duração e metadados do `ffprobe` JSON (`format.duration`, `format_name`, `bit_rate` e, por stream, `codec_name`, `width`, `height`, `avg_frame_rate`/`r_frame_rate`, `sample_rate`, `channels`) persistidos em `duration_seconds` + `metadata` (jsonb); thumbnail JPEG de **um frame a 10% da duração** (início para vídeos sem duração), largura máxima **1280 px** preservando proporção, gravada em `videos/{videoId}/thumbnail.jpg`. Ausência de stream de vídeo ou dado inválido é falha **permanente** (sem retry — TD-08).
**Libraries:** ffmpeg (pacote Debian bookworm 7:5.1.x — ffmpeg + ffprobe)

### phase-03-videos/TD-08

**Recommendation:** cobre o ciclo pedido (rascunho → processando → pronto/erro) com o menor contrato possível, usa o retry nativo da fila para falhas transitórias e transições condicionais para eliminar corridas entre API e worker. `status` representa o ciclo de **upload/processamento**; publicação e visibilidade (Fase 04) serão modeladas em campos próprios, de modo que `ready` não implica publicado. Clientes acompanham o processamento consultando o vídeo (polling do `GET`), sem canal em tempo real nesta fase.
**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** atende "curta e única que nunca conflite" sem dependência, não expõe a chave primária e não é enumerável. A API usa esse identificador nas rotas (`/videos/{slug}`); o `id` uuid permanece interno (FKs, chaves do storage, payload da fila).
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** cumpre streaming sem download completo e download do arquivo original sem tráfego na API, alinhado ao diagrama e ao upload direto. Contrato: `GET /videos/{slug}/stream` e `GET /videos/{slug}/download` respondem `200 { url, expires_at }` (apenas para vídeos `ready`); validade de **6 horas** para cobrir sessões longas de reprodução; a thumbnail é exposta como URL pré-assinada no próprio recurso do vídeo. Assim como no upload, o BFF do frontend segue como único chamador da API para obter as URLs; o player lê os bytes direto do storage. HLS/DASH fica como evolução futura.
**Libraries:** —

### phase-03-videos/TD-11

**Recommendation:** preserva rascunhos privados e deixa visibilidade/anônimo para as fases que os definem, com a mesma resposta (`404`) para "não existe" e "não é seu".
**Libraries:** —

### phase-03-videos/TD-12

**Recommendation:** mantém o fluxo atual (`docker compose up -d` + `docker compose exec nestjs-api ...`) e fixa um contrato de env pequeno e validado. Redis com imagem oficial fixada (`redis:8.12-alpine`) e `command: ["redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction"]`. MinIO via `cgr.dev/chainguard/minio:latest` (servidor mantido e atualizado; healthcheck `mc ready local`, que vem na própria imagem) e `minio-init` via `cgr.dev/chainguard/minio-client:latest` com `MC_HOST_local` + `mb --ignore-existing` (imagem sem shell, um único comando); a imagem congelada da Bitnami é descartada por não receber correções. O `video-worker` recebe `stop_grace_period` ampliado (TD-06). Credenciais do MinIO no Compose são apenas de desenvolvimento; em produção vêm de segredos/IAM.
**Libraries:** —

### phase-03-videos/TD-13

**Recommendation:** é a única que prova o comportamento exigido pelo enunciado (upload direto, processamento real, Range/206) e segue a pirâmide do guia de testes, com isolamento por `prefix` de fila para testes de produtor e e2e executado em série (`--runInBand`, regra do `nestjs-project/CLAUDE.md`).
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** preserva a proteção do throttler herdado sem bloquear o fluxo legítimo de upload, retomada e acompanhamento de status.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger

**Revisions:**
- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

_(from `testing-guide-nestjs-project` § 3 — Feature Implementation Checklist)_

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |

Queue consumers/processors (`testing-guide-nestjs-project` → `artifacts/future-types.md`): processor with business logic → Unit (mock deps) + Integration (real DB/storage); processor with only external calls → Integration.

### next-frontend

_Deferred subproject — no frontend work in this phase; testing requirements will be defined when the video screens are planned (Phases 04/05)._
