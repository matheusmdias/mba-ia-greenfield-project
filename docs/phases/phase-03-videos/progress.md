# phase-03-videos — Progress

**Status:** completed
**SIs:** 15/15 completed

### SI-03.1 — Sanear o baseline de lint (pré-requisito do DoD)
- **Status:** completed
- **Tests:** no tests (empty form) — `npm run lint`: 0 errors (150 → 0; restam 23 warnings `no-unsafe-argument`, configurados como warning); `npx tsc --noEmit` exit 0; regressão: unit+integration 143/144 (mesmo resultado do baseline — a única falha é a pré-existente de `migrations.integration-spec.ts`, tratada no SI-03.5) e e2e 52/52
- **Observations:**
  - Baseline medido antes do SI: `eslint` com 150 erros em 11 arquivos (testes com `any` inseguro, `unbound-method`, `require-await`, import não usado) — o DoD (`npm run lint`) já falhava antes da fase.
  - `unbound-method` em asserts do Jest resolvido trocando `expect(mock.metodo).toHaveBeenCalledWith(...)` por `expect(mock.metodo.mock.calls).toContainEqual([...])` (mesma semântica), sem adicionar dependências nem relaxar regras do ESLint.
  - `migrations.integration-spec.ts` falha de forma pré-existente quando o banco já foi migrado (`type "verification_tokens_type_enum" already exists`) e deixa o Jest sem encerrar; corrigido no SI-03.5, que precisa alterar esse teste de qualquer forma.

### SI-03.2 — Instalar dependências e declarar a configuração de storage e fila
- **Status:** completed
- **Tests:** 10 passing (`env.validation.integration-spec.ts`: 4 existentes + 6 novos de storage/fila); smoke `test/app.e2e-spec.ts` 1/1 com o `AppModule` carregando `storageConfig`/`redisConfig`; `npx tsc --noEmit` exit 0
- **Observations:**
  - `npm install` com `ioredis@^6.2.0` falhou com `ERESOLVE` (`typeorm@0.3.28` declara `peerOptional ioredis@^5.0.4`). Registrada revisão em `phase-03-videos/TD-01` (2026-12-28, `ioredis@^5.11.1`, BullMQ 6 aceita `>= 5.0.0`), propagada a `context.md`, `library-refs.md`, `validation.md` (revalidado: `clean`) e, em append-mode, ao SI-03.2 do plano.
  - Versões instaladas: `@nestjs/bullmq` 11.0.5, `bullmq` 6.9.3 (o npm gravou `^6.9.3`, compatível com `^6.9.2`), `ioredis` 5.11.1, `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` 3.1197.0.
  - `STORAGE_PUBLIC_ENDPOINT` usa `Joi.ref('STORAGE_ENDPOINT')` como padrão no schema e o mesmo fallback no `registerAs`.

### SI-03.3 — Subir o object storage e o broker da fila no Compose e instalar o ffmpeg na imagem de dev
- **Status:** completed
- **Tests:** no tests (Infra) — ACs verificados: `minio` e `redis` `healthy`; `minio-init` `Exited (0)` com `Bucket created successfully local/streamtube-videos` e de novo `Exited (0)` no segundo `up` (idempotente); `redis-cli ping` → `PONG`, `CONFIG GET appendonly` → `yes`, `maxmemory-policy` → `noeviction`; `ffprobe`/`ffmpeg` 5.1.9-0+deb12u1 disponíveis no `nestjs-api`
- **Observations:**
  - As imagens `minio/minio` e `minio/mc` não são mais baixáveis anonimamente (Docker Hub negado, quay.io sem manifest); usadas `cgr.dev/chainguard/minio:latest` (MinIO RELEASE.2026-12-21, já traz `mc` para o healthcheck `mc ready local`) e `cgr.dev/chainguard/minio-client:latest` (sem shell: bucket criado com `MC_HOST_local` + um único `mb --ignore-existing`), conforme `phase-03-videos/TD-12`.
  - Volumes nomeados `minio-data` e `redis-data` preservam objetos e jobs entre recriações.
  - Override local (fora do repositório) remapeia portas do host e usa `build.network: host`; o `compose.yaml` entregue mantém as portas padrão (`9000/9001`, `6379`).

### SI-03.4 — Implementar o módulo de storage S3
- **Status:** completed
- **Tests:** 8 passing (`storage.service.integration-spec.ts`: 7 contra MinIO real — multipart com 2 partes via URLs assinadas + `ListParts` + conclusão + `HeadObject`; corpo com tamanho diferente do `Content-Length` assinado rejeitado; ETag inválido → `StorageInvalidPartsError`; upload inexistente → `StorageUploadNotFoundError`; `Range` → `206` + `Content-Range`; download com `Content-Disposition: attachment`; `headObject` nulo após remoção; host público vs interno das URLs — e `storage.module.spec.ts`: 1)
- **Observations:**
  - `fetch` do Node com `Buffer` não tipa como `BodyInit` (TS 5.9 + `@types/node` 22): os testes enviam `new Uint8Array(buffer)`.
  - `Content-Disposition` gerado com `filename="..."` ASCII + `filename*=UTF-8''...` (RFC 6266/5987) para nomes com acentos.

### SI-03.5 — Criar a entidade Video, a relação com Channel e a migration CreateVideos
- **Status:** completed
- **Tests:** 9 passing (`video.entity.integration-spec.ts`: 7 — default `draft`, `slug` único, enum rejeita `published`, FK de `channel_id`, `size_bytes = 10737418240` lido como número, `metadata` jsonb, relação com o canal; `migrations.integration-spec.ts`: 2 — 3 migrations criam as 5 tabelas, `undoLastMigration` remove `videos` e `videos_status_enum`); regressão unit+integration 165/165 (26 suítes), incluindo a falha pré-existente de migrations agora corrigida
- **Observations:**
  - Migration `1798464195769-CreateVideos.ts` gerada pelo TypeORM CLI contra o banco migrado (tipo `videos_status_enum`, `UNIQUE(slug)`, índice em `channel_id`, FK para `channels`) e aplicada com `npm run migration:run`; formatação ajustada pelo `eslint --fix`.
  - Como o `AppModule` usa `autoLoadEntities` e `Channel` passou a ter `@OneToMany` para `Video`, o `VideosModule` foi criado já neste SI com `TypeOrmModule.forFeature([Video])` e registrado no `AppModule` (sem isso a API não sobe: metadados de `Channel#videos` ausentes); o SI-03.10 completa o módulo.
  - `Video` adicionado às listas de entidades dos 10 testes que montam `DataSource`/`TypeOrmModule` com `Channel`.

### SI-03.6 — Implementar o VideosRepository e o gerador de URL única
- **Status:** completed
- **Tests:** 16 passing (`video-slug.util.spec.ts`: 6 — formato de 11 caracteres, 1000 valores distintos, 4 formatos rejeitados pelo padrão; `videos.repository.integration-spec.ts`: 10 contra Postgres real — rascunho persistido, colisão de slug refeita com gerador espionado, colisão persistente após 5 tentativas propagada, busca do dono vs. outro usuário, transição aplicada e transição com `from` divergente sem efeito, `markReady` grava resultado e limpa `error_message`, `markReady` fora de `processing` sem efeito, `markError` trunca em 500 e zera `upload_id`); regressão de `src/channels` 48/48 com `src/videos`; `npx tsc --noEmit` exit 0
- **Observations:**
  - A detecção de violação de unicidade (`23505` + coluna no `detail`) saiu de `channels.service.ts` para `src/common/database/postgres-errors.ts` (`isUniqueViolationOnColumn`) e passou a ser reutilizada pelo repositório de vídeos, evitando duplicar o literal (convenção de constantes); o `ChannelsService` mantém o mesmo comportamento (testes inalterados e verdes).
  - `createDraft` usa inserts independentes (sem transação), então não precisa de `SAVEPOINT`; `processed_at` usa o relógio do banco (`CURRENT_TIMESTAMP`), como `created_at`/`updated_at`.
  - Constantes adicionais além das previstas: `VIDEO_ERROR_MESSAGE_MAX_LENGTH` (500, tamanho da coluna) e `THUMBNAIL_CONTENT_TYPE`.

### SI-03.7 — Implementar o pré-cadastro do vídeo e a sessão de upload multipart
- **Status:** completed
- **Tests:** 21 passing (`upload-plan.util.spec.ts`: 5 — 1 parte para arquivo pequeno, parte exata, 160 partes de 64 MiB para 10 GiB, só a última menor, soma igual ao declarado; `videos.service.spec.ts`: 11 — canal ausente → `ChannelNotFoundException` sem abrir multipart, insert falho → abort + erro original (também quando o abort falha), chave `videos/{id}/original` e título padrão, uma URL por parte assinada com o tamanho exato, `expires_at` +1h, não-dono → `VideoNotFoundException`, fora de `draft` → `InvalidVideoStatusException`, multipart inexistente → `InvalidVideoStatusException`, retomada assina só as pendentes; `videos.service.integration-spec.ts`: 3 contra Postgres + MinIO reais — rascunho com `upload_id`, URL de parte aceita `PUT` com o tamanho exato, retomada lista a parte 2 enviada e assina só a parte 1; `channels.service.integration-spec.ts`: +2 de `findByUserId`); `src/videos` + `src/channels` 69/69; smoke `test/app.e2e-spec.ts` 1/1; `npx tsc --noEmit` exit 0
- **Observations:**
  - O serviço devolve as representações da API (`VideoView`, `UploadSessionView`, `CreatedVideoView` em `videos.types.ts`) e recebe `CreateVideoInput` com os nomes do contrato (`size_bytes`, `content_type`), para os DTOs do SI-03.10 os implementarem.
  - A retomada mapeia `StorageUploadNotFoundError` para `INVALID_VIDEO_STATUS` (caso "sem upload multipart aberto" do contrato); a compensação do insert registra em log uma falha do abort e propaga o erro original (o MinIO expira uploads incompletos — TD-04).
  - `VideosModule` passou a importar `ChannelsModule` e `StorageModule` e a prover `VideosService`/`VideosRepository`.

### SI-03.8 — Implementar a fila de processamento e a conclusão do upload
- **Status:** completed
- **Tests:** 13 passing (`videos.service.spec.ts`: +8 de `completeUpload` — fora de `draft`, partes rejeitadas mantêm o rascunho, objeto ausente, tamanho divergente remove o objeto + `markError(draft)` + `UploadSizeMismatchException`, falha ao enfileirar reverte para `draft` restaurando o `upload_id`, `NoSuchUpload` com objeto existente segue o fluxo, transição concorrente, job `process-video` com `jobId = videoId` e opções do contrato; `videos.service.integration-spec.ts`: +4 contra Postgres + MinIO + Redis com `prefix` de teste — conclusão real deixa `processing`/`upload_id` nulo e o job na fila, segunda conclusão → `INVALID_VIDEO_STATUS`, ETag inválido mantém `draft`, broker recusando o job volta a `draft` e a nova conclusão funciona; `queue.module.spec.ts`: 1); regressão unit+integration 215/215 (32 suítes) e e2e 52/52; `npx tsc --noEmit` exit 0
- **Observations:**
  - A reversão `processing → draft` restaura o `upload_id`: a nova conclusão recebe `NoSuchUpload` do storage (multipart já fechado), confere o objeto e segue — o caminho idempotente do TD-03 foi exercitado de ponta a ponta no teste de integração.
  - A resposta da conclusão é lida do banco logo após a transição e antes do enfileiramento, então sempre reflete `processing` sem corrida com o worker.
  - `QueueModule` registrado no `AppModule` e `BullModule.registerQueue({ name: 'video-processing' })` já no `VideosModule` (a API só produz; nenhum `@Processor` no `AppModule`).

### SI-03.9 — Implementar a leitura do vídeo e as URLs de streaming e download
- **Status:** completed
- **Tests:** 11 passing (`videos.service.spec.ts`: +9 — não-dono → `VideoNotFoundException`, sem thumbnail → `thumbnail_url` nulo sem assinar, thumbnail assinada por 6h, stream recusado em `draft`/`processing`/`error`, download recusado fora de `ready`, stream público com `expires_at` +6h, download assinado com o nome original (com acento); `videos.service.integration-spec.ts`: +2 contra MinIO real — URL de stream responde `206` com `Content-Range: bytes 0-1023/4096` e 1024 bytes, URL de download responde `200` com `Content-Disposition: attachment; filename="sample.mp4"`); `src/videos` 65/65; `npx tsc --noEmit` exit 0
- **Observations:**
  - No teste de integração o `ready` é aplicado direto no banco no lugar do worker (dono da transição `processing → ready`), para isolar a emissão das URLs; o fluxo real com o worker fica no e2e do SI-03.14.
  - A mensagem de `INVALID_VIDEO_STATUS` informa o status atual (`The video is not ready (current status: processing)`).

### SI-03.10 — Expor as rotas de vídeo (controller, DTOs, módulo e OpenAPI)
- **Status:** completed
- **Tests:** 23 passing (`videos.module.spec.ts`: 1; `test/videos.e2e-spec.ts`: 22 com infraestrutura real — 401 sem token nas 6 rotas, 201 com rascunho e uma URL por parte, 400 `VALIDATION_ERROR` para `size_bytes` > 10 GiB / `content_type` não `video/*` / `filename` vazio / slug malformado / `parts` vazio, 404 `CHANNEL_NOT_FOUND`, 200 para o dono e 404 `VIDEO_NOT_FOUND` para outro usuário, 20 polls sem `429` e o 121º com `429`, retomada lista a parte enviada, conclusão `202` com `processing`, 400 `INVALID_UPLOAD_PARTS`, 409 `INVALID_VIDEO_STATUS` em stream/download de rascunho); regressão unit+integration 227/227 (33 suítes) e `npm run test:e2e` 74/74 (4 suítes); `npx tsc --noEmit` exit 0
- **Observations:**
  - `openapi.json` regenerado com `npm run openapi:export`: 6 operações sob a tag `videos`, todas com `security: access-token`, respostas de erro referenciando `ApiErrorEnvelope` e os schemas de resposta (`VideoResponseDto`, `CreateVideoResponseDto`, `UploadSessionDto`, `MediaUrlDto`, `VideoMetadataDto`, enum `VideoStatus`).
  - O export roda via `ts-node`, sem o CLI plugin do Swagger; por isso os DTOs de entrada saem com `properties` vazias — limitação pré-existente (o `RegisterDto` já sai assim). Para o parâmetro de rota não sumir do contrato, `VideoSlugParamDto.slug` recebeu `@ApiProperty` explícito (caso previsto na regra de DTOs: identificador formatado).
  - `test:e2e` passou a usar `--runInBand`; helpers compartilhados dos e2e de vídeo em `test/support/e2e-app.ts` (app com pipe/filtros de `main.ts` e registro → confirmação → login).
  - O `429` não foi documentado no OpenAPI, como no `AuthController` canônico: o corpo do `ThrottlerException` não segue o `ApiErrorEnvelope`.

### SI-03.11 — Implementar o serviço de mídia (ffprobe/ffmpeg)
- **Status:** completed
- **Tests:** 14 passing (`media-probe.parser.spec.ts`: 8 — conversão dos campos, `"30000/1001"` → 29.97, fallback para `r_frame_rate` com `"0/0"`, vídeo sem áudio, arquivo só de áudio, capa (`attached_pic`) não conta como vídeo, duração ausente, saída vazia; `media-probe.service.integration-spec.ts`: 6 com ffmpeg 5.1 real — vídeo sintético de 2s 320x240 25 fps com AAC (duração entre 1,9 e 2,1s), arquivo texto → `InvalidMediaError` no probe e na thumbnail, servidor HTTP que nunca responde → processo morto e `MediaToolError('ffprobe timed out after 500 ms')`, thumbnail começa com `FF D8`, vídeo 1920x1080 gera thumbnail 1280x720); `npx tsc --noEmit` exit 0
- **Observations:**
  - Classificação de falhas: saída diferente de zero com `Invalid data found when processing input` (inclui MP4 truncado/`moov atom not found`, arquivo vazio e bytes aleatórios, conferidos no container) → `InvalidMediaError`; demais falhas (403/404 do storage, conexão recusada, timeout, `spawn` falho) → `MediaToolError`; thumbnail vazia com saída 0 → `InvalidMediaError`.
  - `probe`/`extractThumbnail` aceitam `{ timeoutMs }` opcional (padrões 60s e 120s) para o teste do timeout; o processo é encerrado com `SIGKILL`.
  - `src/test/sample-video.ts` expõe `generateSampleVideo(outputPath, options)` (lavfi `testsrc` + `sine`, MPEG-4/AAC), usado também pelo e2e do SI-03.14.

### SI-03.12 — Implementar o serviço e o consumidor de processamento
- **Status:** completed
- **Tests:** 15 passing (`video-processing.service.spec.ts`: 10 — vídeo ausente/`ready`/`draft` sem efeito, leitura por URL interna, thumbnail em 10% da duração + `putObject` `image/jpeg` + `markReady`, thumbnail em 0s sem duração, sem stream de vídeo → `markError` + `PermanentProcessingError`, mídia inválida permanente já na 1ª tentativa, falha transitória antes da última tentativa mantém `processing`, última tentativa transitória marca `error`; `video-processing.service.integration-spec.ts`: 2 com Postgres + MinIO + ffmpeg reais — vídeo sintético vira `ready` com duração ≈ 2s, 320x240 e thumbnail `image/jpeg` no storage, arquivo texto vira `error` com `Invalid data found when processing input`; `video-processing.processor.spec.ts`: 3 — repasse de `videoId`/tentativas, `PermanentProcessingError` → `UnrecoverableError`, falha transitória repassada); regressão unit+integration 256/256 (38 suítes) e e2e 74/74; `npx tsc --noEmit` exit 0
- **Observations:**
  - **Desvio do plano (ação 4):** o `VideoProcessingModule` registra `TypeOrmModule.forFeature([Video])` e provê o próprio `VideosRepository` em vez de importar o `VideosModule`. Importar o `VideosModule` levaria o `VideosController`, o `VideosService` e o `ChannelsModule` para o worker, contrariando o `phase-03-videos/TD-06` ("o WorkerModule registra apenas o consumidor da fila, o storage, o TypeORM e o serviço de mídia") e o teste do SI-03.13 ("sem controllers HTTP"). Com isso, o `exports: [VideosRepository]` do `VideosModule`, que só existia para esse import, foi removido.
  - O consumidor registra em log os eventos `ready` ("Consuming queue"), `completed`, `failed`, `error` (evita `error` sem listener no `EventEmitter` do BullMQ) e `closed` ("Stopped consuming queue"), usados como evidência no SI-03.13.

### SI-03.13 — Criar o entrypoint do worker e o serviço `video-worker` no Compose
- **Status:** completed
- **Tests:** 2 passing (`worker.module.spec.ts`: o `WorkerModule` resolve o `VideoProcessingProcessor` e nenhum módulo do grafo registra controller; o `AppModule` não resolve o consumidor); regressão unit+integration 258/258 (39 suítes) e e2e 74/74; `npx tsc --noEmit` exit 0 — ACs de infraestrutura verificados: `video-worker` sobe com o `up -d` e registra `Consuming queue "video-processing"`; jobs `process-video` enfileirados pelos e2e (processo da API, no `nestjs-api`) aparecem consumidos no log do `video-worker`; `docker compose stop video-worker` registra `Stopped consuming queue "video-processing"` (fechamento pelos shutdown hooks)
- **Observations:**
  - No primeiro teste de parada o consumidor não fechava: a árvore era `docker-init → npm → sh → node` e o `sh` do `npm run` não repassa o `SIGTERM` ao `node`. Os scripts passaram a usar `exec` (`start:worker:dev`: `exec ts-node -r tsconfig-paths/register src/worker.ts`; `start:worker`: `exec node dist/worker`), deixando `npm → node`; o npm repassa o sinal e o Nest executa os shutdown hooks (saída 143 = sinal re-emitido pelo Nest após o fechamento).
  - O serviço usa `init: true` (reaper para os processos `ffprobe`/`ffmpeg`), `restart: unless-stopped`, `stop_grace_period: 2m` e espera `node_modules/.bin/ts-node` existir antes de iniciar (o `npm install` continua sendo feito no `nestjs-api`).
  - `typeOrmOptionsFactory` (`src/database/typeorm-options.ts`) e `envValidationOptions` (`src/config/env.validation.ts`) agora são compartilhados por `AppModule` e `WorkerModule`.
  - O override local (fora do repositório) ganhou `video-worker` com `build.network: host`, `user: 1001:1001` e `HOME=/tmp`, como o `nestjs-api`; o `compose.yaml` entregue não tem nada disso.

### SI-03.14 — Validar ponta a ponta o upload, o processamento, o streaming e o download (E2E)
- **Status:** completed
- **Tests:** 5 passing (`test/videos-flow.e2e-spec.ts` com Postgres, MinIO, Redis e o container `video-worker` reais — vídeo MP4 real de 2s gerado com ffmpeg enviado pelas URLs pré-assinadas, conclusão `202`, polling até `ready` (≈ 1–2s) com `duration_seconds` ≈ 2 e `metadata` 320x240; `thumbnail_url` → `200` `image/jpeg` (`FF D8`); URL de stream com `Range: bytes=0-1023` → `206`, `Content-Range: bytes 0-1023/<size_bytes>` e os mesmos 1024 bytes; URL de download → `200`, `Content-Disposition: attachment; filename="flow-sample.mp4"` e bytes idênticos ao enviado; todas as URLs de bytes no host do storage e todas as respostas da API em `application/json`); `npm run test:e2e` 79/79 (5 suítes)
- **Observations:**
  - O log do `video-worker` registra o job do fluxo como `completed`, comprovando que o processamento ocorreu no container do worker e não no processo da API.
  - O polling usa intervalo de 1s (máximo de 60 requisições no timeout de 60s), abaixo do limite de 120/min do `VideosController`; se o worker não estiver no ar, o teste falha com mensagem explícita.

### SI-03.15 — Atualizar a documentação de IA e de uso do backend
- **Status:** completed
- **Tests:** no tests (documentação) — conferência contra o código: comandos de prontidão executados no ambiente (`redis-cli ping` → `PONG`, `mc ready local` → `The cluster 'local' is ready`, `minio-init` → `Exited (0)`, log do worker com `Consuming queue "video-processing"`); arquivos, scripts (`start:worker`, `start:worker:dev`, `migration:run`, `openapi:export`), serviços do Compose, variáveis de ambiente, rotas, TTLs, limites e chaves citados conferidos no código e na configuração
- **Observations:**
  - `nestjs-project/CLAUDE.md`: verificações de prontidão de `redis`, `minio`, `minio-init` e `video-worker`; lista de serviços com portas; comandos do worker (logs, restart — sem watch mode); requisitos de infraestrutura das suítes (e2e depende do `video-worker`); nova seção "Videos" (fluxo, rotas, status/falhas, fila, storage, variáveis, tabela).
  - `CLAUDE.md` da raiz: fila definida como BullMQ + Redis (sem `TBD`), `video-worker` com entrypoint próprio, MinIO + `minio-init`, a API emitindo URLs pré-assinadas em vez de enviar bytes, e um resumo do módulo de vídeos.
  - `nestjs-project/api.http`: requisições 10–16 cobrindo as 6 rotas de vídeo e o `PUT` da parte na URL pré-assinada, com a nota de `STORAGE_PUBLIC_ENDPOINT=http://localhost:9000` para clientes fora do Compose.
  - `next-frontend/CLAUDE.md` ainda diz que o streaming do Object Storage é `TBD`; não foi alterado porque o frontend está fora do escopo da fase (capacidade adiada no plano).
