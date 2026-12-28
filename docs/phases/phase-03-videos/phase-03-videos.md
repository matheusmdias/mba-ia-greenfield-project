---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-28T10:13:40-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-28T10:13:40-03:00"
  docs/project-plan.md: "2026-12-25T15:00:16-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-28T10:13:20-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-25T15:00:16-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o upload de vídeos de até 10GB direto ao object storage (S3-compatível, MinIO local) com pré-cadastro automático do vídeo como rascunho, o processamento automático em segundo plano (fila BullMQ/Redis consumida por um worker com ffprobe/ffmpeg) que extrai duração e metadados e gera a thumbnail a partir de um frame, a URL única por vídeo e a reprodução via streaming e o download sem que os bytes de vídeo passem pela API — com storage, fila e worker subindo no Docker Compose junto com o backend.

---

## Step Implementations

### SI-03.1 — Sanear o baseline de lint (pré-requisito do DoD)

**Description:** O DoD do projeto (`CLAUDE.md` → Definition of Done) exige `npm run lint` verde, mas o código herdado da Fase 02 tem 150 erros de lint em 11 arquivos (majoritariamente testes com `any` inseguro e `unbound-method`); este SI os corrige sem alterar comportamento, antes de qualquer código novo da fase.

**Technical actions:**

1. Tipar os utilitários de teste compartilhados — `src/test/mailpit.ts` (interfaces para as mensagens do Mailpit em vez de `any`) e `src/test/create-test-data-source.ts` (tipo de `entities` sem `Function`).
2. Corrigir `src/channels/channels.service.ts` — `isPgUniqueViolationOnColumn` lê `code`/`detail` do `driverError` tipado de `QueryFailedError`, sem `as any`.
3. Tipar os specs unitários com mocks (`src/auth/auth.service.spec.ts`, `src/channels/channels.service.spec.ts`, `src/common/filters/domain-exception.filter.spec.ts`, `src/common/filters/validation-exception.filter.spec.ts`) — mocks como `jest.Mock` nomeados (sem `unbound-method`) e retornos/corpos tipados.
4. Tipar os specs de integração (`src/auth/auth.service.integration-spec.ts`, `src/mail/mail.service.integration-spec.ts`, `src/config/env.validation.integration-spec.ts`, `src/users/users.service.integration-spec.ts`) — sem `any` inseguro, imports não usados ou `async` sem `await`.
5. Tipar `test/auth.e2e-spec.ts` — corpos das respostas do supertest com interfaces (tokens e envelope de erro) e helpers sem `async` desnecessário.

**Tests:** _(empty — saneamento sem comportamento novo; gate = lint com 0 erros e suítes existentes sem regressão)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose exec nestjs-api npx eslint "{src,apps,libs,test}/**/*.ts"` reporta 0 erros
- `docker compose exec nestjs-api npx tsc --noEmit` sai com código 0
- As suítes unitária/integração e e2e existentes mantêm o mesmo resultado de antes do SI (nenhum teste passa a falhar)

---

### SI-03.2 — Instalar dependências e declarar a configuração de storage e fila

**Description:** Instala as bibliotecas decididas para fila e storage e cria os namespaces de configuração `storage` e `redis`, fixando o contrato de variáveis de ambiente validado pelo Joi.

**Technical actions:**

1. Instalar `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9.2`, `ioredis@^5.11.1` (per `phase-03-videos/TD-01`, revisão de 2026-12-28) e `@aws-sdk/client-s3@^3.1197.0`, `@aws-sdk/s3-request-presigner@^3.1197.0` (per `phase-03-videos/TD-05`).
2. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` com `endpoint` (`STORAGE_ENDPOINT`), `publicEndpoint` (`STORAGE_PUBLIC_ENDPOINT`, padrão = `endpoint`), `region` (`STORAGE_REGION`), `accessKey` (`STORAGE_ACCESS_KEY`), `secretKey` (`STORAGE_SECRET_KEY`) e `bucket` (`STORAGE_BUCKET`) (per `phase-03-videos/TD-04`, `TD-12`).
3. Criar `src/config/redis.config.ts` — `registerAs('redis', ...)` com `host` (`REDIS_HOST`, padrão `redis`) e `port` (`REDIS_PORT`, padrão `6379`) (per `phase-03-videos/TD-12`).
4. Estender `src/config/env.validation.ts` com as chaves de `phase-03-videos/TD-12` (`STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` obrigatórias; `STORAGE_ENDPOINT` padrão `http://minio:9000`; `STORAGE_PUBLIC_ENDPOINT` padrão = `STORAGE_ENDPOINT`; `STORAGE_REGION` padrão `us-east-1`; `STORAGE_BUCKET` padrão `streamtube-videos`; `REDIS_HOST`/`REDIS_PORT`), carregar `storageConfig`/`redisConfig` no `ConfigModule.forRoot` do `AppModule` e documentar as chaves em `.env.example`.
5. Atualizar `src/config/env.validation.integration-spec.ts` com os casos das novas chaves (o `requiredEnv` do teste passa a incluir as credenciais de storage).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration (arquivo existente): credenciais de storage obrigatórias, defaults de endpoint/região/bucket/Redis, `STORAGE_PUBLIC_ENDPOINT` herda `STORAGE_ENDPOINT` | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 (baseline de lint verde antes de código novo)

**Acceptance criteria:**

- Validar o ambiente sem `STORAGE_ACCESS_KEY` ou sem `STORAGE_SECRET_KEY` produz erro do Joi citando a chave — a aplicação não sobe
- Sem `STORAGE_PUBLIC_ENDPOINT`, o valor validado é igual ao de `STORAGE_ENDPOINT`
- Apenas com as credenciais definidas, endpoint, região, bucket e Redis assumem os padrões que apontam para os serviços do Compose (`minio`, `redis`)
- `.env.example` lista todas as novas chaves com os valores do Compose

---

### SI-03.3 — Subir o object storage e o broker da fila no Compose e instalar o ffmpeg na imagem de dev

**Description:** Adiciona MinIO (com criação idempotente do bucket) e Redis ao `nestjs-project/compose.yaml` e inclui o ffmpeg na imagem de desenvolvimento compartilhada por API e worker.

**Technical actions:**

1. Adicionar o serviço `minio` — `cgr.dev/chainguard/minio:latest`, comando `server /data --console-address :9001`, portas `9000`/`9001`, `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` de desenvolvimento, volume nomeado e healthcheck `mc ready local` (per `phase-03-videos/TD-12`).
2. Adicionar o serviço `minio-init` — `cgr.dev/chainguard/minio-client:latest` com `MC_HOST_local=http://<usuário>:<senha>@minio:9000` e comando `mb --ignore-existing local/streamtube-videos`, dependente de `minio` saudável (per `phase-03-videos/TD-04`, `TD-12`).
3. Adicionar o serviço `redis` — `redis:8.12-alpine` com `redis-server --appendonly yes --maxmemory-policy noeviction`, porta `6379`, volume nomeado e healthcheck `redis-cli ping` (per `phase-03-videos/TD-01`, `TD-12`).
4. Fazer `nestjs-api` depender de `redis` (`service_healthy`) e de `minio-init` (`service_completed_successfully`).
5. Instalar `ffmpeg` no `Dockerfile.dev` (per `phase-03-videos/TD-07`).

**Tests:** _(empty — Infra; smoke-gated pelos critérios de aceite)_

**Dependencies:** SI-03.2

**Acceptance criteria:**

- `docker compose up -d` deixa `minio` e `redis` como `healthy` e `minio-init` termina com código 0
- O bucket `streamtube-videos` existe após o `up`, e um segundo `docker compose up -d` não falha no `minio-init` (idempotente)
- `docker compose exec redis redis-cli ping` responde `PONG` e `redis-cli CONFIG GET appendonly` retorna `yes`
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec nestjs-api ffmpeg -version` executam com sucesso

---

### SI-03.4 — Implementar o módulo de storage S3

**Description:** Cria o `StorageModule` com o `StorageService`, que encapsula o AWS SDK v3 contra MinIO/S3 — multipart upload, URLs pré-assinadas, conferência, gravação e remoção de objetos — e traduz erros do SDK em erros próprios da camada de storage.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` com dois `S3Client` — interno (`STORAGE_ENDPOINT`) e de assinatura para clientes (`STORAGE_PUBLIC_ENDPOINT`) —, ambos com `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-05`, `TD-04`).
2. Implementar no serviço `createMultipartUpload(key, contentType)`, `presignUploadPart(key, uploadId, partNumber, contentLength, expiresIn)`, `listUploadedParts(key, uploadId)` (paginado), `completeMultipartUpload(key, uploadId, parts)` (partes em ordem crescente), `abortMultipartUpload`, `headObject` (`null` em `NotFound`), `putObject`, `deleteObject` e `presignGetObject(key, { expiresIn, audience: 'public' | 'internal', downloadFilename? })` com `ResponseContentDisposition` para download (per `phase-03-videos/TD-02`, `TD-10`).
3. Criar `src/storage/storage.errors.ts` — `StorageUploadNotFoundError` (de `NoSuchUpload`) e `StorageInvalidPartsError` (de `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`), identificados por `name`/`$metadata.httpStatusCode` (per `phase-03-videos/TD-05`).
4. Criar `src/storage/storage.module.ts` — provê e exporta `StorageService`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (MinIO real): multipart completo com `PUT` nas URLs assinadas, `ListParts`, conclusão, `HeadObject`; `GET` com `Range` → 206 e `Content-Disposition` de download; ETag inválido → `StorageInvalidPartsError`; upload inexistente → `StorageUploadNotFoundError`; `Content-Length` divergente rejeitado | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação com `storageConfig` | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.3

**Acceptance criteria:**

- Uma URL de parte emitida aceita `PUT` de um corpo com o tamanho assinado e devolve `ETag`; um corpo de tamanho diferente é rejeitado pelo storage
- Concluir com as partes e ETags corretos cria o objeto com o tamanho esperado
- Concluir com um ETag inválido resulta em `StorageInvalidPartsError`; concluir um upload inexistente resulta em `StorageUploadNotFoundError`
- `GET` com `Range: bytes=0-1023` na URL de leitura retorna `206` com `Content-Range: bytes 0-1023/<tamanho>`
- A URL de download responde com `Content-Disposition: attachment; filename="<nome>"`
- URLs com audiência `public` usam o host de `STORAGE_PUBLIC_ENDPOINT`; as `internal`, o de `STORAGE_ENDPOINT`

---

### SI-03.5 — Criar a entidade Video, a relação com Channel e a migration CreateVideos

**Description:** Modela a tabela `videos` conforme o Data Model (ligada ao canal), adiciona o lado inverso da relação em `Channel`, gera a migration pelo TypeORM CLI e ajusta o teste do executor de migrations e a limpeza compartilhada de tabelas.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — `@Entity('videos')` com as colunas e índices do `### Data Model`, enum `VideoStatus` (`draft`, `processing`, `ready`, `error`), tipo `VideoMetadata`, `@ManyToOne(() => Channel, (channel) => channel.videos)` + `@JoinColumn({ name: 'channel_id' })` e `transformer` de `size_bytes` (per `phase-03-videos/TD-08`, `TD-09`).
2. Adicionar `@OneToMany(() => Video, (video) => video.channel) videos` em `src/channels/entities/channel.entity.ts`.
3. Gerar a migration com `npm run migration:generate -- src/database/migrations/CreateVideos` contra o banco migrado e revisar o SQL (tipo `videos_status_enum`, `UNIQUE(slug)`, índice de `channel_id`, FK para `channels`).
4. Atualizar `src/database/migrations.integration-spec.ts` — incluir `CreateVideos` e a tabela `videos`, e remover também os tipos enum gerenciados (`videos_status_enum`, `verification_tokens_type_enum`) no `beforeAll`, para o teste funcionar sobre um banco já migrado.
5. Atualizar `cleanAllTables` em `src/test/create-test-data-source.ts` para apagar `videos` antes de `channels`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: `slug` único, enum de status rejeita valor inválido, default `draft`, FK de `channel_id`, `size_bytes` acima de 2³¹ lido como `number`, `metadata` jsonb | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: as 3 migrations criam `videos`; `undoLastMigration` remove `videos` e o tipo enum; schema restaurado no `afterAll` | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` cria `videos` com todas as colunas, `UNIQUE(slug)`, índice em `channel_id` e FK para `channels`
- Inserir dois vídeos com o mesmo `slug` falha por violação de unicidade
- Inserir `status` fora de `draft`/`processing`/`ready`/`error` é rejeitado pelo enum
- Um vídeo novo nasce com `status = draft`
- `size_bytes = 10737418240` é persistido e lido como o número `10737418240`
- Reverter a última migration remove `videos` e `videos_status_enum`

---

### SI-03.6 — Implementar o VideosRepository e o gerador de URL única

**Description:** Cria o repositório customizado de vídeos (repository pattern) com a criação de rascunho resistente a colisão de slug, a busca restrita ao dono e as transições condicionais de status, além do gerador do identificador público.

**Technical actions:**

1. Criar `src/videos/video-slug.util.ts` — `generateVideoSlug()` (`randomBytes(8).toString('base64url')`, 11 caracteres) e `VIDEO_SLUG_PATTERN` (`^[A-Za-z0-9_-]{11}$`) (per `phase-03-videos/TD-09`).
2. Criar `src/videos/videos.repository.ts` — `createDraft(data)` com nova tentativa (até 5) em violação `23505` do `slug`, `findOwnedBySlug(slug, userId)` (join com `channels.user_id`) e `findById(id)` (per `phase-03-videos/TD-09`, `TD-11`).
3. Implementar no repositório as transições condicionais `transitionStatus(id, from, to, changes?)`, `markReady(id, result)` e `markError(id, from, message)` — `UPDATE ... WHERE status = :from`, retornando se alguma linha foi afetada (per `phase-03-videos/TD-08`).
4. Criar `src/videos/videos.constants.ts` — `MAX_VIDEO_SIZE_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS`, `MEDIA_URL_TTL_SECONDS`, `VIDEO_SLUG_MAX_ATTEMPTS` e chaves do storage (`videos/{id}/original`, `videos/{id}/thumbnail.jpg`) como constantes `as const` (per `phase-03-videos/TD-02`, `TD-04`, `TD-10`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generateVideoSlug` | Unit: 11 caracteres de `[A-Za-z0-9_-]`, valores distintos entre chamadas | `src/videos/video-slug.util.spec.ts` |
| `VideosRepository` | Integration (Postgres real): `createDraft` persiste; colisão de slug (gerador espionado) é refeita; `findOwnedBySlug` retorna `null` para outro canal; transição com `from` divergente afeta 0 linhas; `markReady`/`markError` gravam os campos | `src/videos/videos.repository.integration-spec.ts` |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- O slug gerado tem 11 caracteres de `[A-Za-z0-9_-]`
- Uma colisão de slug no insert é resolvida com um novo valor sem erro para o chamador (até 5 tentativas)
- Buscar pelo slug com um usuário que não é dono do canal não retorna o vídeo
- A transição `draft → processing` sobre um vídeo que já está em `processing` não altera o registro
- `markReady` grava `duration_seconds`, `metadata`, `thumbnail_key` e `processed_at` e limpa `error_message`

---

### SI-03.7 — Implementar o pré-cadastro do vídeo e a sessão de upload multipart

**Description:** Implementa no `VideosService` o início do upload — pré-cadastro do vídeo como `draft` no canal do usuário, abertura do multipart upload e emissão das URLs pré-assinadas por parte — e a retomada, que lista as partes recebidas e re-assina as pendentes.

**Technical actions:**

1. Adicionar `findByUserId(userId)` ao `ChannelsService` (`src/channels/channels.service.ts`) — o canal pertence ao `ChannelsModule`, que o expõe ao módulo de vídeos.
2. Criar `src/videos/videos.exceptions.ts` — `ChannelNotFoundException`, `VideoNotFoundException`, `InvalidVideoStatusException`, `InvalidUploadPartsException` e `UploadSizeMismatchException`, estendendo `DomainException` com os códigos/HTTP do `### Error Catalog`.
3. Criar `src/videos/upload-plan.util.ts` — `planUpload(sizeBytes)` → tamanho de parte (64 MiB), quantidade de partes e tamanho de cada parte (última menor) (per `phase-03-videos/TD-02`).
4. Criar `src/videos/videos.service.ts` com `createDraft(userId, input)` — canal do usuário → `id = randomUUID()` → `createMultipartUpload('videos/{id}/original', content_type)` → `repository.createDraft` (compensação: `abortMultipartUpload` se o insert falhar, propagando o erro) → `UploadSession` com todas as partes assinadas por 1 hora com `Content-Length` exato (per `phase-03-videos/TD-02`, `TD-04`, `TD-09`).
5. Implementar `getUploadSession(userId, slug)` — dono + `draft` com `upload_id` (senão `InvalidVideoStatusException`) → `listUploadedParts` → `uploaded_parts` e URLs apenas para as partes pendentes (per `phase-03-videos/TD-02`, `TD-11`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `planUpload` | Unit: 1 parte para arquivo pequeno, 160 partes para 10 GiB, tamanho da última parte | `src/videos/upload-plan.util.spec.ts` |
| `VideosService` (criação/retomada) | Unit (repositório/storage/canais mockados): canal ausente → `ChannelNotFoundException`; insert falha → abort chamado e erro propagado; retomada fora de `draft` → `InvalidVideoStatusException`; não-dono → `VideoNotFoundException` | `src/videos/videos.service.spec.ts` |
| `VideosService` (criação/retomada) | Integration (Postgres + MinIO reais): rascunho persistido com `upload_id`; URLs aceitam `PUT`; retomada lista a parte enviada e assina só as pendentes | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: retorna o canal do usuário ou `null` | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** SI-03.4, SI-03.6

**Acceptance criteria:**

- Criar um rascunho persiste o vídeo com `status = draft`, `slug` de 11 caracteres, `video_key = videos/{id}/original` e o `upload_id` devolvido pelo storage
- A sessão retornada tem `part_count = ceil(size_bytes / 67108864)` e uma URL por parte, com `expires_at` 1 hora à frente
- Se o insert falhar depois de aberto o multipart, o multipart é abortado no storage e o erro é propagado
- Usuário sem canal resulta em `CHANNEL_NOT_FOUND`
- A retomada devolve em `uploaded_parts` as partes já enviadas e URLs apenas para as pendentes
- Retomar um vídeo fora de `draft` resulta em `INVALID_VIDEO_STATUS`

---

### SI-03.8 — Implementar a fila de processamento e a conclusão do upload

**Description:** Configura a conexão BullMQ/Redis e implementa a conclusão do upload — fechamento do multipart, conferência do objeto, transição `draft → processing` e enfileiramento do job `process-video` com compensação em caso de falha.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync` com `connection` vinda de `redisConfig` (per `phase-03-videos/TD-01`) e importá-lo no `AppModule`.
2. Definir o contrato do job (fila `video-processing`, job `process-video`, payload `ProcessVideoJobData { videoId }`, opções `attempts: 3`, backoff exponencial de 10s, `removeOnComplete`/`removeOnFail` do `### Events/Messages`) em `src/videos/videos.constants.ts` e `src/videos/videos.types.ts` (per `phase-03-videos/TD-01`, `TD-08`).
3. Implementar `completeUpload(userId, slug, parts)` no `VideosService` — dono + `draft`; `completeMultipartUpload` (tolerando `StorageUploadNotFoundError` quando o objeto já existe; `StorageInvalidPartsError` → `InvalidUploadPartsException`); `headObject` ausente → `InvalidUploadPartsException`; tamanho ≠ `size_bytes` → `deleteObject` + `markError(draft)` + `UploadSizeMismatchException` (per `phase-03-videos/TD-03`).
4. Transicionar `draft → processing` (zerando `upload_id`) e enfileirar com `jobId = videoId`; se a transição não afetar linhas → `InvalidVideoStatusException`; se `queue.add` falhar → reverter `processing → draft` e propagar o erro (per `phase-03-videos/TD-08`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: fora de `draft` → `InvalidVideoStatusException`; partes inválidas → `InvalidUploadPartsException`; tamanho divergente → objeto removido + `error` + `UploadSizeMismatchException`; falha ao enfileirar → reversão para `draft`; `NoSuchUpload` com objeto existente segue o fluxo | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration (Postgres + MinIO + Redis com `prefix` de teste): conclusão real deixa o vídeo em `processing` e o job `process-video` com `jobId = videoId` na fila; segunda conclusão → `InvalidVideoStatusException` | `src/videos/videos.service.integration-spec.ts` |
| `QueueModule` | Unit: compilação com `redisConfig` | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.7

**Acceptance criteria:**

- Concluir com as partes corretas deixa o vídeo em `processing` com `upload_id` nulo e um job `process-video` com payload `{ videoId }` na fila `video-processing`
- Concluir de novo o mesmo vídeo resulta em `INVALID_VIDEO_STATUS`
- Um ETag inválido resulta em `INVALID_UPLOAD_PARTS` e o vídeo permanece em `draft`
- Um objeto com tamanho diferente do declarado é removido do storage, o vídeo vai para `error` e o resultado é `UPLOAD_SIZE_MISMATCH`
- Se o broker recusar o job, o vídeo volta para `draft` e uma nova conclusão funciona

---

### SI-03.9 — Implementar a leitura do vídeo e as URLs de streaming e download

**Description:** Implementa no `VideosService` a representação do vídeo para o dono (com thumbnail assinada) e a emissão das URLs pré-assinadas de streaming e download, servidas com Range/206 pelo próprio storage.

**Technical actions:**

1. Implementar `getVideo(userId, slug)` — vídeo do dono (senão `VideoNotFoundException`) convertido na representação `Video` de `### API Contracts`, com `thumbnail_url` pré-assinada pública (6 horas) quando houver `thumbnail_key` (per `phase-03-videos/TD-10`, `TD-11`).
2. Implementar `getStreamUrl(userId, slug)` — exige `ready` (senão `InvalidVideoStatusException`); `presignGetObject(video_key, { audience: 'public', expiresIn: 6h })` → `{ url, expires_at }` (per `phase-03-videos/TD-10`).
3. Implementar `getDownloadUrl(userId, slug)` — exige `ready`; mesma URL com `ResponseContentDisposition: attachment; filename="<original_filename>"` (per `phase-03-videos/TD-10`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (leitura) | Unit: não-dono → `VideoNotFoundException`; stream/download fora de `ready` → `InvalidVideoStatusException`; sem thumbnail → `thumbnail_url` nulo | `src/videos/videos.service.spec.ts` |
| `VideosService` (leitura) | Integration (MinIO real): URL de stream responde `206` a `Range`; URL de download traz `Content-Disposition: attachment` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.7

**Acceptance criteria:**

- Para um vídeo `ready`, a URL de streaming responde `206 Partial Content` a `Range: bytes=0-1023`, entregando só o trecho pedido
- A URL de download responde com `Content-Disposition: attachment; filename="<original_filename>"`
- `expires_at` das URLs de streaming/download fica 6 horas à frente
- Vídeo de outro canal resulta em `VIDEO_NOT_FOUND`; streaming/download de vídeo que não está `ready` resulta em `INVALID_VIDEO_STATUS`

---

### SI-03.10 — Expor as rotas de vídeo (controller, DTOs, módulo e OpenAPI)

**Description:** Publica as 6 rotas de `### API Contracts` no `VideosController`, com DTOs validados, documentação OpenAPI, limite de requisições próprio e o `VideosModule` registrado no `AppModule`.

**Technical actions:**

1. Criar os DTOs em `src/videos/dto/` — entrada `create-video.dto.ts`, `complete-upload.dto.ts` (com item de parte) e `video-slug-param.dto.ts` (regras de `#### Validation Rules — Vídeos`), e saída `video-response.dto.ts`, `create-video-response.dto.ts`, `upload-session.dto.ts` e `media-url.dto.ts` com `@ApiProperty`.
2. Criar `src/videos/videos.controller.ts` — `POST /videos` (201), `GET /videos/:slug`, `GET /videos/:slug/upload`, `POST /videos/:slug/upload/complete` (202), `GET /videos/:slug/stream` e `GET /videos/:slug/download`, usando `@CurrentUser()`, `@ApiTags('videos')`, `@ApiBearerAuth('access-token')`, `@ApiOperation`/`@ApiResponse` (erros com `ApiErrorEnvelope`) e `@Throttle({ default: { limit: 120, ttl: 60000 } })` (per `phase-03-videos/TD-11`, `TD-14`).
3. Criar `src/videos/videos.module.ts` — imports `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule`, `BullModule.registerQueue({ name: 'video-processing' })`; providers `VideosService`, `VideosRepository`; exporta `VideosRepository`; registrar o módulo no `AppModule`.
4. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`).
5. Executar `test:e2e` com `--runInBand` no `package.json`, como o `nestjs-project/CLAUDE.md` já prescreve (per `phase-03-videos/TD-13`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosModule` | Unit: compilação com TypeORM, storage e fila | `src/videos/videos.module.spec.ts` |
| Rotas de vídeo | E2E (supertest, infraestrutura real): 401 sem token; 400 de validação; 201 com sessão de partes; 404 para outro usuário; 409 em stream de vídeo em `draft`; 400 `INVALID_UPLOAD_PARTS`; polling dentro do limite não recebe 429 | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.8, SI-03.9

**Acceptance criteria:**

- `POST /videos` com corpo válido retorna `201` com o vídeo em `status: "draft"` e `upload.parts` com `part_count` URLs
- `POST /videos` com `size_bytes` acima de `10737418240` ou `content_type` que não seja `video/*` retorna `400` com `error: "VALIDATION_ERROR"`
- Qualquer rota de vídeo sem `Authorization` retorna `401`
- `GET /videos/{slug}` de um vídeo de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `GET /videos/{slug}/stream` de um vídeo em `draft` retorna `409` com `error: "INVALID_VIDEO_STATUS"`
- `POST /videos/{slug}/upload/complete` com ETag inválido retorna `400` com `error: "INVALID_UPLOAD_PARTS"`
- 20 requisições seguidas a `GET /videos/{slug}` dentro de um minuto não recebem `429`
- O `openapi.json` exportado contém as 6 operações sob a tag `videos`, com segurança `access-token`

---

### SI-03.11 — Implementar o serviço de mídia (ffprobe/ffmpeg)

**Description:** Encapsula a execução do ffprobe e do ffmpeg da distro (via `spawn`, sem shell) para extrair metadados e um frame JPEG de uma URL ou arquivo, classificando falhas em permanentes e transitórias.

**Technical actions:**

1. Criar `src/videos/processing/media-probe.service.ts` — `probe(input)` executa `ffprobe -v error -print_format json -show_format -show_streams <input>` e `extractThumbnail(input, atSeconds)` executa `ffmpeg -nostdin -v error -ss <t> -i <input> -frames:v 1 -vf scale='min(1280,iw)':-2 -q:v 3 -f image2pipe -c:v mjpeg pipe:1`, retornando o JPEG em `Buffer`; ambos com timeout e `-tls_verify 1` quando a entrada for `https` (per `phase-03-videos/TD-07`).
2. Criar `src/videos/processing/media-probe.parser.ts` — converte o JSON do ffprobe em `ProbeResult` (`durationSeconds`, `hasVideoStream` e `metadata` com `format_name`, `bit_rate`, `video_codec`, `width`, `height`, `frame_rate`, `audio_codec`, `audio_sample_rate`, `audio_channels`, convertendo strings numéricas e frações como `"25/1"`) (per `phase-03-videos/TD-07`).
3. Criar `src/videos/processing/media-processing.errors.ts` — `InvalidMediaError` (permanente: dado inválido ou sem stream de vídeo) e `MediaToolError` (transitório: timeout/falha de execução).
4. Criar `src/test/sample-video.ts` — gera um vídeo sintético com `ffmpeg -f lavfi -i testsrc=duration=<s>:size=320x240:rate=25 -f lavfi -i sine=... -c:v mpeg4 -c:a aac` para os testes de integração e e2e.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `parseProbeOutput` | Unit: conversão de campos, frame rate fracionário, vídeo sem áudio, arquivo sem stream de vídeo | `src/videos/processing/media-probe.parser.spec.ts` |
| `MediaProbeService` | Integration (ffmpeg real): vídeo sintético de 2s 320x240 → duração ≈ 2s e dimensões corretas; thumbnail JPEG (`FF D8`); arquivo inválido → `InvalidMediaError` | `src/videos/processing/media-probe.service.integration-spec.ts` |

**Dependencies:** SI-03.3

**Acceptance criteria:**

- Para o vídeo sintético de 2s (320x240, 25 fps, com áudio), `probe` retorna duração entre 1,9s e 2,1s, `width = 320`, `height = 240`, `frame_rate = 25` e codec de áudio preenchido
- `extractThumbnail` retorna um JPEG válido (primeiros bytes `FF D8`) de no máximo 1280px de largura
- Um arquivo que não é mídia resulta em `InvalidMediaError`
- Um processo que excede o timeout é encerrado e resulta em `MediaToolError`

---

### SI-03.12 — Implementar o serviço e o consumidor de processamento

**Description:** Implementa o processamento do job `process-video` — leitura do vídeo por URL interna, extração de metadados, geração e gravação da thumbnail e transição para `ready`/`error` — e o consumidor BullMQ que o executa no worker.

**Technical actions:**

1. Criar `src/videos/processing/video-processing.service.ts` — `process(videoId, attempt)`: encerra sem efeito se o vídeo não existe ou não está em `processing`; gera URL interna do `video_key`; `probe`; sem stream de vídeo → falha permanente; thumbnail em 10% da duração (0s se desconhecida) → `putObject('videos/{id}/thumbnail.jpg', 'image/jpeg')`; `markReady` com `duration_seconds`, `metadata`, `thumbnail_key`, `processed_at` (per `phase-03-videos/TD-07`, `TD-08`).
2. Tratar falhas no serviço — falha permanente (`InvalidMediaError`) ou última tentativa (`attemptsMade + 1 >= attempts`) → `markError(id, 'processing', motivo)`; o erro é sempre propagado, com as permanentes como `PermanentProcessingError` (per `phase-03-videos/TD-08`).
3. Criar `src/videos/processing/video-processing.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`; `process(job)` delega ao serviço com `job.attemptsMade`/`job.opts.attempts` e converte `PermanentProcessingError` em `UnrecoverableError`; `@OnWorkerEvent('failed')` registra log (per `phase-03-videos/TD-01`, `TD-06`).
4. Criar `src/videos/processing/video-processing.module.ts` — importa `VideosModule`, `StorageModule` e `BullModule.registerQueue({ name: 'video-processing' })`; providers `VideoProcessingService`, `MediaProbeService` e `VideoProcessingProcessor` (importado apenas pelo worker — per `phase-03-videos/TD-06`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit (repositório/storage/mídia mockados): vídeo ausente ou fora de `processing` → sem efeito; sem stream de vídeo → `error` e `PermanentProcessingError`; falha transitória antes da última tentativa não marca `error`; última tentativa marca `error` | `src/videos/processing/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration (Postgres + MinIO + ffmpeg reais): vídeo válido → `ready` com duração, metadados e thumbnail no storage; arquivo inválido → `error` com `error_message` | `src/videos/processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Unit: repassa `videoId` e tentativas; `PermanentProcessingError` vira `UnrecoverableError` | `src/videos/processing/video-processing.processor.spec.ts` |

**Dependencies:** SI-03.10, SI-03.11

**Acceptance criteria:**

- Processar um vídeo válido em `processing` deixa-o em `ready` com `duration_seconds`, `metadata` e `thumbnail_key`, e a thumbnail existe no storage como `image/jpeg`
- Processar um arquivo inválido deixa o vídeo em `error` com `error_message` preenchido e o job falha sem novas tentativas
- Uma falha transitória antes da última tentativa mantém o vídeo em `processing` para ser retentado
- Um job para vídeo inexistente ou já `ready` termina sem alterar dados

---

### SI-03.13 — Criar o entrypoint do worker e o serviço `video-worker` no Compose

**Description:** Cria o processo separado do worker (application context sem HTTP) que consome a fila, reaproveitando a configuração do banco sem duplicação, e o sobe como container próprio no Compose.

**Technical actions:**

1. Extrair as opções do TypeORM para `src/database/typeorm-options.ts` (factory sobre `databaseConfig` com `autoLoadEntities: true` e `synchronize: false`) e usá-la no `AppModule` e no worker — parâmetros de conexão continuam vindo só de `databaseConfig` (convenção herdada).
2. Criar `src/worker.module.ts` — `ConfigModule.forRoot` (mesma validação Joi), `TypeOrmModule.forRootAsync` com a factory compartilhada, `QueueModule`, `UsersModule` (metadados de `User`/`Channel` exigidos pela relação do `Video`) e `VideoProcessingModule` (per `phase-03-videos/TD-06`).
3. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()`; scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (TypeScript direto, sem build) no `package.json`.
4. Adicionar o serviço `video-worker` ao `compose.yaml` — mesma imagem de desenvolvimento e volume do projeto, comando que aguarda o `npm install` e executa `start:worker:dev`, `depends_on` (`db` saudável, `redis` saudável, `minio-init` concluído), `restart: unless-stopped` e `stop_grace_period` ampliado (per `phase-03-videos/TD-06`, `TD-12`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilação com o consumidor registrado e sem controllers HTTP | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.12

**Acceptance criteria:**

- `docker compose up -d` deixa o `video-worker` em execução e o log registra o início do consumidor da fila `video-processing`
- Um job `process-video` enfileirado pela API é consumido pelo container `video-worker`, não pelo processo da API
- `docker compose stop video-worker` encerra o worker pelos shutdown hooks (fechamento do consumidor registrado no log)
- O `AppModule` continua sem nenhum consumidor da fila registrado

---

### SI-03.14 — Validar ponta a ponta o upload, o processamento, o streaming e o download (E2E)

**Description:** Exercita o fluxo completo da fase com a infraestrutura real do Compose — upload de um vídeo real pelas URLs pré-assinadas, processamento pelo container `video-worker`, thumbnail, streaming com Range/206 e download.

**Technical actions:**

1. Criar `test/videos-flow.e2e-spec.ts` — usuário confirmado e autenticado; vídeo real de 2s gerado com ffmpeg (`testsrc`) via `src/test/sample-video.ts`; `POST /videos`; `PUT` de cada parte nas URLs assinadas; `POST /videos/{slug}/upload/complete` (`202`); polling de `GET /videos/{slug}` até `ready` (timeout de 60s), com o `video-worker` do Compose consumindo o job (per `phase-03-videos/TD-13`).
2. Verificar no mesmo fluxo a thumbnail (`thumbnail_url` → `image/jpeg`), o streaming (`GET /videos/{slug}/stream` → URL; requisição com `Range: bytes=0-1023` → `206` + `Content-Range`) e o download (`GET /videos/{slug}/download` → URL; `200`, `Content-Disposition: attachment` e bytes idênticos ao arquivo enviado) (per `phase-03-videos/TD-10`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo de vídeo | E2E (supertest + worker, MinIO, Redis e Postgres reais do Compose) | `test/videos-flow.e2e-spec.ts` |

**Dependencies:** SI-03.10, SI-03.13

**Acceptance criteria:**

- Um vídeo real enviado pelas URLs pré-assinadas chega a `status: "ready"` em até 60s, com `duration_seconds` ≈ 2 e `metadata.width = 320`
- `thumbnail_url` responde `200` com `Content-Type: image/jpeg`
- A URL de streaming responde `206` com `Content-Range: bytes 0-1023/<size_bytes>` e corpo de 1024 bytes
- A URL de download responde `200` com `Content-Disposition: attachment` e o mesmo conteúdo enviado
- Upload e leitura dos bytes acontecem só nas URLs do storage — a API recebe e devolve apenas JSON de controle

---

### SI-03.15 — Atualizar a documentação de IA e de uso do backend

**Description:** Atualiza os `CLAUDE.md` que documentam o backend (raiz e `nestjs-project/`) e o `api.http` para refletir o estado real do código após a fase: módulo de vídeos, endpoints, fila/worker e storage.

**Technical actions:**

1. Atualizar `nestjs-project/CLAUDE.md` — serviços novos (`minio`, `minio-init`, `redis`, `video-worker`) e suas verificações de prontidão, comandos do worker (logs/restart), e seção de vídeos com módulo, endpoints, fila/worker, storage, variáveis de ambiente e requisitos dos testes (e2e depende do `video-worker`).
2. Atualizar `CLAUDE.md` da raiz — arquitetura com a fila definida (BullMQ + Redis), o worker `video-worker` e o storage MinIO, mais um resumo do módulo de vídeos.
3. Adicionar ao `nestjs-project/api.http` as requisições do fluxo de vídeo (criar, retomar, concluir, consultar, stream, download).

**Tests:** _(empty — documentação; a conferência contra o código é o critério de aceite)_

**Dependencies:** SI-03.14

**Acceptance criteria:**

- Todo arquivo, endpoint, serviço do Compose, variável de ambiente e comando citado nas seções novas existe no código ou na configuração
- O `CLAUDE.md` da raiz não descreve mais a fila como `TBD`
- O `api.http` contém exemplos para as 6 rotas de vídeo

---

## Technical Specifications

### Data Model

#### Video (tabela `videos`)

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK — gerado pela aplicação (`randomUUID()`) antes do insert, pois compõe a chave do storage (`@PrimaryGeneratedColumn('uuid')` aceita valor explícito) |
| slug | varchar(11) | unique, not null — identificador público da URL única: 8 bytes aleatórios em `base64url` (per `phase-03-videos/TD-09`) |
| channel_id | uuid | FK → `channels.id`, not null, index — dono do vídeo (canal do usuário autenticado) |
| title | varchar(100) | not null — padrão: nome do arquivo sem extensão, truncado em 100 |
| original_filename | varchar(255) | not null — usado no `Content-Disposition` do download |
| content_type | varchar(100) | not null — `video/*` (per `phase-03-videos/TD-02`) |
| size_bytes | bigint | not null — tamanho declarado/conferido (≤ 10 GiB); `transformer` converte o `int8` do Postgres para `number` |
| status | enum `videos_status_enum` (`draft`, `processing`, `ready`, `error`) | not null, default `draft` (per `phase-03-videos/TD-08`) |
| video_key | varchar(255) | not null — `videos/{videoId}/original` (per `phase-03-videos/TD-04`) |
| upload_id | varchar(1024) | nullable — id do multipart upload em andamento; `null` após a conclusão (nunca exposto na API) |
| thumbnail_key | varchar(255) | nullable — `videos/{videoId}/thumbnail.jpg` após o processamento (per `phase-03-videos/TD-07`) |
| duration_seconds | double precision | nullable — `format.duration` do ffprobe (per `phase-03-videos/TD-07`) |
| metadata | jsonb | nullable — `{ format_name, bit_rate, video_codec, width, height, frame_rate, audio_codec, audio_sample_rate, audio_channels }` extraído do ffprobe (per `phase-03-videos/TD-07`) |
| error_message | varchar(500) | nullable — motivo da falha definitiva (per `phase-03-videos/TD-08`) |
| processed_at | timestamp | nullable — fim do processamento bem-sucedido |
| created_at | timestamp | not null, default `now()` (`@CreateDateColumn`) |
| updated_at | timestamp | not null, default `now()` (`@UpdateDateColumn`) |

**Relations:** `Video` → `Channel` (many-to-one via `channel_id`); `Channel` → `Video` (one-to-many, novo lado inverso em `channels/entities/channel.entity.ts` — sem mudança de schema em `channels`)
**Indexes:** unique em `slug`; índice em `channel_id`
**Migration:** `<timestamp>-CreateVideos.ts` gerada pelo TypeORM CLI (`npm run migration:generate -- src/database/migrations/CreateVideos`) — cria o tipo `videos_status_enum`, a tabela, os índices e a FK

#### Transições de `status` (per `phase-03-videos/TD-08`)

| De | Para | Quem | Quando |
|----|------|------|--------|
| — | `draft` | API (`POST /videos`) | Pré-cadastro + início do multipart upload |
| `draft` | `processing` | API (`POST /videos/{slug}/upload/complete`) | Multipart concluído e tamanho conferido; job enfileirado em seguida |
| `processing` | `draft` | API | Falha ao enfileirar (compensação; o cliente pode repetir a conclusão) |
| `draft` | `error` | API | Tamanho final do objeto diferente do declarado (objeto removido) |
| `processing` | `ready` | Worker | Metadados extraídos e thumbnail gravada |
| `processing` | `error` | Worker | Falha permanente (mídia inválida/sem stream de vídeo) ou última tentativa falhou |

Toda transição é um `UPDATE ... WHERE id = :id AND status = :esperado` (afeta 0 linhas se outro ator já transicionou).

### API Contracts

Todas as rotas exigem `Authorization: Bearer <access_token>` (guard JWT global herdado de `phase-02-auth/TD-02`), respondem erros no envelope `{ statusCode, error, message }` (`phase-02-auth/TD-07`) e estão sujeitas ao limite de **120 requisições/min por rota/IP** (per `phase-03-videos/TD-14`; excesso → `429` do `ThrottlerGuard`). O parâmetro `{slug}` é o identificador público de 11 caracteres `[A-Za-z0-9_-]` (per `phase-03-videos/TD-09`). Representação comum `Video` (usada nas respostas abaixo):

- id: string (uuid)
- slug: string (11 caracteres)
- title: string
- status: `draft` | `processing` | `ready` | `error` (per `phase-03-videos/TD-08`)
- original_filename: string
- content_type: string
- size_bytes: number
- duration_seconds: number | null
- metadata: object | null — `{ format_name, bit_rate, video_codec, width, height, frame_rate, audio_codec, audio_sample_rate, audio_channels }`
- thumbnail_url: string | null — URL pré-assinada (validade de 6 horas) quando há thumbnail (per `phase-03-videos/TD-10`)
- error_message: string | null
- created_at: string (ISO 8601)
- updated_at: string (ISO 8601)

Representação comum `UploadSession` (per `phase-03-videos/TD-02`):

- part_size: number — 67108864 (64 MiB); a última parte pode ser menor
- part_count: number — `ceil(size_bytes / part_size)` (mínimo 1)
- expires_at: string (ISO 8601) — expiração das URLs emitidas nesta resposta (1 hora)
- uploaded_parts: array de `{ part_number: number, etag: string, size: number }` — partes já recebidas pelo storage
- parts: array de `{ part_number: number, url: string }` — URLs pré-assinadas `PUT` para as partes **pendentes** (cada URL assina o `Content-Length` exato da parte); o `ETag` retornado pelo storage em cada `PUT` deve ser guardado pelo cliente para a conclusão

---

#### POST /videos (SI-03.7, SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- title: string, optional — 1 a 100 caracteres (padrão: `filename` sem extensão)
- filename: string, required — 1 a 255 caracteres
- size_bytes: integer, required — 1 a 10737418240 (10 GiB)
- content_type: string, required — `video/*`, até 100 caracteres

**Response 201:**
- `Video` com `status: "draft"`, `duration_seconds`, `metadata`, `thumbnail_url` e `error_message` nulos
- upload: `UploadSession` com `uploaded_parts: []` e `parts` contendo todas as partes

**Error responses:**
- 400 VALIDATION_ERROR: corpo inválido (campos ausentes, tamanho fora do limite, `content_type` não `video/*`)
- 401: token ausente ou inválido
- 404 CHANNEL_NOT_FOUND: usuário autenticado sem canal

---

#### GET /videos/{slug} (SI-03.9, SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:** `Video`

**Error responses:**
- 400 VALIDATION_ERROR: `slug` fora do formato
- 401: token ausente ou inválido
- 404 VIDEO_NOT_FOUND: vídeo inexistente ou de outro canal (per `phase-03-videos/TD-11`)

---

#### GET /videos/{slug}/upload (SI-03.7, SI-03.10)

Retomada do upload: lista as partes já recebidas e re-assina as pendentes.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:** `UploadSession` (`parts` apenas com as partes pendentes)

**Error responses:**
- 400 VALIDATION_ERROR: `slug` fora do formato
- 401: token ausente ou inválido
- 404 VIDEO_NOT_FOUND: vídeo inexistente ou de outro canal
- 409 INVALID_VIDEO_STATUS: vídeo fora de `draft` ou sem upload multipart aberto

---

#### POST /videos/{slug}/upload/complete (SI-03.8, SI-03.10)

Conclui o multipart, confere o objeto, transiciona `draft → processing` e enfileira o processamento (per `phase-03-videos/TD-03`). Idempotente: se uma tentativa anterior já concluiu o multipart, segue a partir da conferência do objeto.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- parts: array, required — 1 a 10000 itens `{ part_number: integer 1..10000, etag: string não vazia }`

**Response 202:** `Video` com `status: "processing"`

**Error responses:**
- 400 VALIDATION_ERROR: corpo inválido
- 400 INVALID_UPLOAD_PARTS: partes/ETags não correspondem às recebidas pelo storage, parte intermediária menor que 5 MiB, ou objeto inexistente
- 401: token ausente ou inválido
- 404 VIDEO_NOT_FOUND: vídeo inexistente ou de outro canal
- 409 INVALID_VIDEO_STATUS: vídeo fora de `draft`
- 422 UPLOAD_SIZE_MISMATCH: tamanho do objeto final diferente de `size_bytes` (o objeto é removido e o vídeo vai para `error`)

---

#### GET /videos/{slug}/stream (SI-03.9, SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — URL pré-assinada `GET` do arquivo original no storage; o player faz requisições `Range` direto ao storage, que responde `206 Partial Content` (per `phase-03-videos/TD-10`)
- expires_at: string (ISO 8601) — validade de 6 horas

**Error responses:**
- 400 VALIDATION_ERROR: `slug` fora do formato
- 401: token ausente ou inválido
- 404 VIDEO_NOT_FOUND: vídeo inexistente ou de outro canal
- 409 INVALID_VIDEO_STATUS: vídeo ainda não está `ready`

---

#### GET /videos/{slug}/download (SI-03.9, SI-03.10)

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — URL pré-assinada `GET` com `Content-Disposition: attachment; filename="<original_filename>"` (per `phase-03-videos/TD-10`)
- expires_at: string (ISO 8601) — validade de 6 horas

**Error responses:**
- 400 VALIDATION_ERROR: `slug` fora do formato
- 401: token ausente ou inválido
- 404 VIDEO_NOT_FOUND: vídeo inexistente ou de outro canal
- 409 INVALID_VIDEO_STATUS: vídeo ainda não está `ready`

---

#### Validation Rules — Vídeos

| Campo | Regra | Mensagem |
|-------|-------|----------|
| title | opcional; string; 1 a 100 caracteres | title must be shorter than or equal to 100 characters |
| filename | obrigatório; string; 1 a 255 caracteres | filename should not be empty |
| size_bytes | obrigatório; inteiro; 1 a 10737418240 | size_bytes must not be greater than 10737418240 |
| content_type | obrigatório; `^video\/[A-Za-z0-9.+-]+$`; até 100 caracteres | content_type must be a video MIME type (video/*) |
| parts | obrigatório; array 1..10000 | parts must contain at least 1 elements |
| parts[].part_number | inteiro 1..10000 | part_number must not be greater than 10000 |
| parts[].etag | string não vazia | etag should not be empty |
| slug (rota) | `^[A-Za-z0-9_-]{11}$` | slug must be a valid video identifier |

### Authorization Matrix

Per `phase-03-videos/TD-11` (somente o dono; não-dono recebe `404`) sobre o guard JWT global (`phase-02-auth/TD-02`). "Owner" = usuário cujo canal (`channels.user_id = sub` do JWT) é o `channel_id` do vídeo.

| Endpoint | Anonymous | Authenticated (não-dono) | Owner |
|----------|-----------|--------------------------|-------|
| POST /videos | ✗ (401) | ✓ — cria no **próprio** canal (derivado do JWT, sem `channelId` no request) | ✓ |
| GET /videos/{slug} | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/{slug}/upload | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/{slug}/upload/complete | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/{slug}/stream | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/{slug}/download | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |

Nenhuma rota de vídeo usa `@Public()`. As URLs pré-assinadas emitidas (partes, streaming, download, thumbnail) são credenciais de curta duração escopadas a um objeto: quem as possui acessa o objeto até expirar (per `phase-03-videos/TD-10`).

### Error Catalog

Formato herdado de `phase-02-auth/TD-07`: `{ statusCode: number, error: string, message: string }` — `error` carrega o código de domínio abaixo; erros de validação continuam `VALIDATION_ERROR` (400) com `message` em array. Exceções de domínio novas estendem `DomainException` e são mapeadas pelo `DomainExceptionFilter` global existente.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| CHANNEL_NOT_FOUND | 404 | `POST /videos` por usuário autenticado sem canal (inconsistência de dados) |
| VIDEO_NOT_FOUND | 404 | `slug` inexistente **ou** vídeo de outro canal (per `phase-03-videos/TD-11`) |
| INVALID_VIDEO_STATUS | 409 | Operação incompatível com o `status`: retomar/concluir upload fora de `draft` (ou sem multipart aberto); pedir stream/download antes de `ready` |
| INVALID_UPLOAD_PARTS | 400 | `CompleteMultipartUpload` rejeitado pelo storage (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`) ou objeto inexistente após a conclusão |
| UPLOAD_SIZE_MISMATCH | 422 | `HeadObject` após a conclusão retorna tamanho diferente de `size_bytes` (objeto removido; vídeo → `error`) |

**Motivos de falha do processamento** (gravados em `videos.error_message` pelo worker, não são respostas HTTP — per `phase-03-videos/TD-07`, `TD-08`):

| Motivo | Tipo | Efeito |
|--------|------|--------|
| Mídia inválida / ffprobe não reconhece o arquivo | Permanente | `UnrecoverableError` → sem retry → `status = error` |
| Nenhum stream de vídeo no arquivo | Permanente | `UnrecoverableError` → sem retry → `status = error` |
| Falha transitória (storage/banco indisponível, timeout do ffmpeg) | Transitória | Retry com backoff; na última tentativa → `status = error` |

### Events/Messages

#### `process-video` (fila `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService.completeUpload` na API, logo após a transição `draft → processing`, com `jobId = videoId` (per `phase-03-videos/TD-01`, `TD-03`)
**Consumer:** `VideoProcessingProcessor` (`WorkerHost` do `@nestjs/bullmq`) no container `video-worker`, delegando a `VideoProcessingService` (per `phase-03-videos/TD-06`)
**Trigger:** conclusão do upload multipart com tamanho conferido
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`, `TD-08`) — `attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }`, `removeOnComplete: { age: 86400 }`, `removeOnFail: { age: 604800 }`; consumidor idempotente: ignora vídeo inexistente ou fora de `processing` (job duplicado não reprocessa vídeo `ready`); falha permanente lança `UnrecoverableError`; a última tentativa que falha grava `status = error` + `error_message`; concorrência 1 por worker

**Processamento (consumer):**

1. Carrega o vídeo por `videoId`; se ausente ou `status != processing`, encerra sem efeito.
2. Gera URL pré-assinada **interna** (`STORAGE_ENDPOINT`) do `video_key` e executa `ffprobe` JSON sobre ela (HTTP Range, sem baixar o arquivo — per `phase-03-videos/TD-07`).
3. Sem stream de vídeo → falha permanente.
4. Extrai um frame em 10% da duração (0s quando desconhecida) com `ffmpeg`, largura máxima 1280px, JPEG → `PutObject` em `videos/{videoId}/thumbnail.jpg`.
5. `UPDATE` condicional `processing → ready` com `duration_seconds`, `metadata`, `thumbnail_key`, `processed_at`.

---

## Dependency Map

```
SI-03.1 (root — baseline de lint do DoD)
├── SI-03.2 — depends on SI-03.1 (lint verde antes de código novo)
│   └── SI-03.3 — depends on SI-03.2 (serviços usam as chaves de env)
│       ├── SI-03.4 — depends on SI-03.3 (storage exige MinIO + bucket)
│       └── SI-03.11 — depends on SI-03.3 (ffmpeg na imagem)
└── SI-03.5 — depends on SI-03.1 (entidade + migration)
    └── SI-03.6 — depends on SI-03.5 (repositório sobre a entidade)

SI-03.4 + SI-03.6
└── SI-03.7 — pré-cadastro + sessão de upload
    ├── SI-03.8 — conclusão + fila
    └── SI-03.9 — leitura, streaming e download

SI-03.8 + SI-03.9
└── SI-03.10 — controller, DTOs, módulo, OpenAPI

SI-03.10 + SI-03.11
└── SI-03.12 — serviço + consumidor de processamento
    └── SI-03.13 — entrypoint do worker + serviço video-worker

SI-03.10 + SI-03.13
└── SI-03.14 — E2E ponta a ponta
    └── SI-03.15 — documentação (CLAUDE.md, api.http)
```

Linearized implementation order: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14 → SI-03.15 (SI-03.5/SI-03.6 podem andar em paralelo a SI-03.2–SI-03.4, e SI-03.11 a partir de SI-03.3, mas a execução é sequencial).

---

## Deliverables

- [ ] SI-03.1 — Sanear o baseline de lint (pré-requisito do DoD)
- [ ] SI-03.2 — Instalar dependências e declarar a configuração de storage e fila
- [ ] SI-03.3 — Subir o object storage e o broker da fila no Compose e instalar o ffmpeg na imagem de dev
- [ ] SI-03.4 — Implementar o módulo de storage S3
- [ ] SI-03.5 — Criar a entidade Video, a relação com Channel e a migration CreateVideos
- [ ] SI-03.6 — Implementar o VideosRepository e o gerador de URL única
- [ ] SI-03.7 — Implementar o pré-cadastro do vídeo e a sessão de upload multipart
- [ ] SI-03.8 — Implementar a fila de processamento e a conclusão do upload
- [ ] SI-03.9 — Implementar a leitura do vídeo e as URLs de streaming e download
- [ ] SI-03.10 — Expor as rotas de vídeo (controller, DTOs, módulo e OpenAPI)
- [ ] SI-03.11 — Implementar o serviço de mídia (ffprobe/ffmpeg)
- [ ] SI-03.12 — Implementar o serviço e o consumidor de processamento
- [ ] SI-03.13 — Criar o entrypoint do worker e o serviço `video-worker` no Compose
- [ ] SI-03.14 — Validar ponta a ponta o upload, o processamento, o streaming e o download (E2E)
- [ ] SI-03.15 — Atualizar a documentação de IA e de uso do backend

**Entregáveis da fase (`docs/project-plan.md`):**

- [ ] Upload de até 10GB funcional — direto ao storage via multipart pré-assinado, sem bytes na API
- [ ] Processamento automático do vídeo — duração, metadados e thumbnail gerados pelo `video-worker`
- [ ] Streaming funcionando — `Range` → `206 Partial Content` servido pelo storage; download com `Content-Disposition: attachment`
- [ ] URLs únicas geradas — `slug` de 11 caracteres com `UNIQUE` + retry
- [ ] `minio`, `minio-init`, `redis` e `video-worker` sobem com `docker compose up -d` junto com `nestjs-api`, `db` e `mailpit`

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
