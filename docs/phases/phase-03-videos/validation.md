---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-28T10:13:40-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-28T10:13:20-03:00"
issues:
  - id: OQ-1
    status: resolved
    summary: "phase-03-videos/TD-01 pending — Tecnologia da fila de processamento"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "phase-03-videos/TD-02 pending — Estratégia de upload de até 10GB"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "phase-03-videos/TD-03 pending — Disparo do processamento após o upload"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "phase-03-videos/TD-04 pending — Organização e acesso ao object storage"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "phase-03-videos/TD-05 pending — Biblioteca cliente do object storage"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "phase-03-videos/TD-06 pending — Execução do worker de vídeo"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "phase-03-videos/TD-07 pending — Extração de metadados e thumbnail (FFmpeg)"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "phase-03-videos/TD-08 pending — Ciclo de status do vídeo e falhas"
    resolved_by: phase-03-videos/TD-08
  - id: OQ-9
    status: resolved
    summary: "phase-03-videos/TD-09 pending — URL única por vídeo"
    resolved_by: phase-03-videos/TD-09
  - id: OQ-10
    status: resolved
    summary: "phase-03-videos/TD-10 pending — Streaming e download"
    resolved_by: phase-03-videos/TD-10
  - id: OQ-11
    status: resolved
    summary: "phase-03-videos/TD-11 pending — Autorização de acesso aos vídeos"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-12
    status: resolved
    summary: "phase-03-videos/TD-12 pending — Infra local no Compose e contrato de env"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-13
    status: resolved
    summary: "phase-03-videos/TD-13 pending — Estratégia de testes storage/fila/worker"
    resolved_by: phase-03-videos/TD-13
  - id: OQ-14
    status: resolved
    summary: "phase-03-videos/TD-14 pending — Rate limiting das rotas de vídeo"
    resolved_by: phase-03-videos/TD-14
  - id: ICC-1
    status: resolved
    summary: "TD-14 assume ThrottlerGuard global; phase-02-auth/TD-08 afirma escopo só no AuthModule"
    resolved_by: phase-02-auth/TD-08
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._ Os 14 TDs estão decididos e citam bullets presentes em `## Scope`. Nenhum par de TDs decididos implica comportamentos mutuamente exclusivos: o bucket é provisionado fora da aplicação (`TD-04`) pelo `minio-init` do Compose (`TD-12`); a conclusão idempotente com `202` (`TD-03`) é coerente com a reversão `processing → draft` em falha de enfileiramento (`TD-08`); as rotas por identificador curto (`TD-09`) são as mesmas do contrato de streaming/download (`TD-10`), restritas ao dono (`TD-11`). Nenhum TD é `Scope: Frontend`.

### Ambiguities

_None._ A fronteira com a Fase 04 ficou explícita em `phase-03-videos/TD-08` (`status` é o ciclo de upload/processamento; publicação/visibilidade em campos próprios na Fase 04) e o público de streaming/download em `phase-03-videos/TD-11` (somente o dono nesta fase).

### Missing Decisions

_None._ Todos os bullets seguem cobertos (ver `## Capability Coverage`); bibliotecas novas decididas em `TD-01`, `TD-05` e `TD-07` têm cache em `library-refs.md` (inclusive após a revisão de 2026-12-28 em `TD-01`, que fixou `ioredis@^5.11.1` sem mudar a opção escolhida).

### Dependency Gaps

_None._ Pré-requisitos herdados presentes (guard JWT global, envelope de erro, canal 1:1, config namespaced + Joi + factory do banco, OpenAPI). O worker (`TD-06`) reaproveita `databaseConfig` e as convenções de `TypeOrmModule.forRootAsync` herdadas, sem nova dependência de fase anterior.

### Inherited Constraint Conflicts

_None._ Os TDs decididos foram comparados com `## Inherited Decisions Detail` e `## Inherited Conventions`: config namespaced + Joi para as novas chaves (`TD-12` × `phase-01-configuracao-base/TD-01..TD-03`), reaproveitamento de `databaseConfig`/`TypeOrmModule.forRootAsync` pelo worker (`TD-06` × convenções herdadas), BFF estrito preservado com bytes direto ao storage (`TD-02`/`TD-10` × `phase-02-auth-frontend/TD-01`, `TD-05`), envelope de erro e `404` do dono (`TD-11` × `phase-02-auth/TD-07`), endpoints documentados com OpenAPI (`openapi-docs-nestjs/TD-01..TD-03`). O conflito de premissa do throttler (ICC-1) foi resolvido por revisão de `phase-02-auth/TD-08` e não reaparece.

### Unresolved Open Questions

_None._ OQ-1..OQ-14 foram resolvidas por `/plan-resolve 03` (ver `## Resolved Issues`).

### UI Coverage Gaps

_None._ Fase sem escopo de UI (`## UI Inventory` ausente) — UIG-N não se aplica.

## Resolved Issues

- **OQ-1** _(resolved_by phase-03-videos/TD-01)_ — Tecnologia da fila de processamento — Decision **A (BullMQ + Redis via `@nestjs/bullmq`). Libraries: `@nestjs/bullmq`, `bullmq`, `ioredis`**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — Estratégia de upload de até 10GB — Decision **B (S3 Multipart Upload direto ao storage com URLs pré-assinadas)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-3** _(resolved_by phase-03-videos/TD-03)_ — Disparo do processamento após o upload — Decision **A (Conclusão explícita via API)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-4** _(resolved_by phase-03-videos/TD-04)_ — Organização e acesso ao object storage — Decision **A (Bucket único privado, chaves por `videoId`, acesso só por URL pré-assinada)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-5** _(resolved_by phase-03-videos/TD-05)_ — Biblioteca cliente do object storage — Decision **A (AWS SDK for JavaScript v3). Libraries: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-6** _(resolved_by phase-03-videos/TD-06)_ — Execução do worker de vídeo — Decision **A (Mesmo código NestJS, entrypoint `src/worker.ts`, container `video-worker`)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-7** _(resolved_by phase-03-videos/TD-07)_ — Extração de metadados e thumbnail (FFmpeg) — Decision **A (ffmpeg/ffprobe da distro via `spawn`, lendo URL pré-assinada interna). Libraries: `ffmpeg` (Debian bookworm)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-8** _(resolved_by phase-03-videos/TD-08)_ — Ciclo de status do vídeo e comportamento em falha — Decision **A (Enum `draft → processing → ready/error` com transições condicionais, retry automático e erro terminal persistido)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-9** _(resolved_by phase-03-videos/TD-09)_ — URL única por vídeo — Decision **B (ID curto aleatório base64url de 11 caracteres + `UNIQUE` + retry)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-10** _(resolved_by phase-03-videos/TD-10)_ — Streaming e download — Decision **A (URLs pré-assinadas de curta duração; o storage atende Range/206)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-11** _(resolved_by phase-03-videos/TD-11)_ — Autorização de acesso aos vídeos nesta fase — Decision **A (Somente o dono; não-dono recebe 404)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-12** _(resolved_by phase-03-videos/TD-12)_ — Infraestrutura local no Compose e contrato de variáveis de ambiente — Decision **A (Compose único com `minio`, `minio-init`, `redis` e `video-worker`; chaves `STORAGE_*` e `REDIS_*`)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-13** _(resolved_by phase-03-videos/TD-13)_ — Estratégia de testes para storage, fila e worker — Decision **A (Infraestrutura real do Compose em integração e e2e)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **OQ-14** _(resolved_by phase-03-videos/TD-14)_ — Rate limiting das rotas de vídeo — Decision **C (Override `@Throttle` de 120 req/min por rota/IP no `VideosController`)**. Escolha registrada em `docs/decisions/technical-decisions-phase-03-videos.md`; a decisão segue a recomendação do TD após revisão crítica das opções.
- **ICC-1** _(resolved_by phase-02-auth/TD-08)_ — TD-14 assume `ThrottlerGuard` global; `phase-02-auth/TD-08` afirmava escopo só no `AuthModule`. Resolução: opção (a) — entrada `**Revisions:**` (2026-12-25) anexada a `phase-02-auth/TD-08` em `docs/decisions/technical-decisions-phase-02-auth.md`, corrigindo a premissa (o guard registrado via `APP_GUARD` é global; controllers fora de auth usam `@SkipThrottle()` ou `@Throttle()` próprio). A decisão A (`@nestjs/throttler`) e `phase-03-videos/TD-14` permanecem.
