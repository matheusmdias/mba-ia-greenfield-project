---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-25
scope_description: "Backend da Fase 03 — object storage S3-compatível (MinIO local, S3 em produção) para vídeos e thumbnails, tecnologia da fila e do worker de vídeo (ffprobe/ffmpeg), protocolo de upload direto de até 10GB com pré-cadastro em rascunho, disparo do processamento, URL única por vídeo, streaming/download sem tráfego de bytes pela API, ciclo de status com política de falha, autorização e rate limiting das rotas de vídeo, infraestrutura local no Compose e estratégia de testes com infraestrutura real."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — subprojeto primário. Recebe o módulo de vídeos (API), o módulo de storage S3, a integração com a fila, o worker de vídeo (processo/container separado com ffprobe/ffmpeg), a migration da tabela `videos` e os novos serviços do `compose.yaml` (object storage, broker da fila e worker). Todos os TDs deste documento incidem aqui.
- `next-frontend/` — **sem decisão aberta neste documento.** Nenhuma capability da Fase 03 em `docs/project-plan.md` descreve tela: as superfícies de vídeo aparecem na Fase 04 (painel de gerenciamento) e na Fase 05 (página de visualização com player). Os TDs marcados `Scope: Cross-layer` (TD-02, TD-03, TD-08, TD-09, TD-10) fixam o contrato HTTP que o frontend consumirá nessas fases.

> Âncoras herdadas (já decididas — **não** reabertas aqui):
> - **Guard JWT global com opt-out `@Public()`**, validação com `class-validator`, envelope de erro `{ statusCode, error, message }` com códigos de domínio e `@nestjs/throttler` — `phase-02-auth/TD-02`, `TD-06`, `TD-07`, `TD-08`.
> - **Configuração** com `@nestjs/config` + `registerAs` por domínio, validação Joi e factory compartilhada com o TypeORM CLI — `phase-01-configuracao-base/TD-01..TD-04`.
> - **OpenAPI**: todo endpoint documentado com `@nestjs/swagger` e `openapi.json` exportado/commitado como contrato — `openapi-docs-nestjs/TD-01..TD-03`.
> - **Object storage é dado do plano**: S3-compatível (MinIO local, S3 em produção), conforme `docs/diagrams/software-arch.mermaid` (`ContainerDb(storage, "Object Storage", "S3 or MinIO")`). Este documento decide **como** usá-lo (organização, acesso, upload), não **qual** storage. A fila aparece no mesmo diagrama como `ContainerQueue(queue, "Message Queue", "TBD")` — é a decisão de stack genuinamente aberta (TD-01).
> - **Usuário ↔ canal 1:1** criado no cadastro (`phase-02-auth`, `ChannelsModule`): os vídeos pertencem ao canal do usuário autenticado.

---

## TD-01: Tecnologia da Fila de Processamento (Message Queue)

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O diagrama de arquitetura deixa a fila como `TBD`. Ela desacopla a API (que recebe a conclusão do upload) do worker de vídeo (que roda ffprobe/ffmpeg). O perfil de carga é de **poucos jobs, porém longos** (segundos a minutos por vídeo, com leitura de até 10GB via HTTP Range), o que torna essenciais: retry com backoff, detecção de job travado (worker que morre no meio), retenção de falhas para diagnóstico e entrega *at-least-once* com consumidor idempotente. O enunciado exige que a fila seja um serviço **real subindo no Compose** e exercitado pelos testes. PostgreSQL 17 já existe no stack; Redis ou um broker AMQP seriam serviços novos.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Fila de jobs sobre Redis com integração oficial do NestJS (`BullModule.forRootAsync`, `registerQueue`, `@InjectQueue`, `@Processor` + `WorkerHost`). Retries com backoff exponencial (`2^(tentativa-1) × delay`), `UnrecoverableError` para falhar sem novas tentativas, `jobId` para deduplicação (duplicata é ignorada enquanto o job existir), retenção configurável (`removeOnComplete`/`removeOnFail` por idade/quantidade), *lock* de 30s renovado automaticamente e recuperação de jobs *stalled*. O consumidor roda em outro processo via `NestFactory.createApplicationContext`. A linha atual é BullMQ 6.x (o `ioredis` virou *peer* opcional e precisa ser instalado explicitamente); `@nestjs/bullmq` 11.0.5 é a versão CommonJS compatível com NestJS 11 e BullMQ 6 (a 12.x é ESM puro). O BullMQ 6 também oferece backend PostgreSQL oficial, mas a documentação mantém Redis como padrão "mais testado".
- **Pros:** Integração de primeira classe com o NestJS 11 (pacote oficial, mesma DI/config do resto do app). Semântica de job pronta para o caso (attempts/backoff/UnrecoverableError/stalled) sem código de infraestrutura próprio; a renovação de *lock* funciona com o ffmpeg rodando em processo filho (event loop livre). Redis é leve em Docker (imagem alpine, healthcheck com `redis-cli ping`) e reaproveitável no futuro (ex.: storage distribuído do throttler). A skill `nestjs-best-practices` (`micro-use-queues`) e o guia de testes do projeto (`references/external-systems.md`) já antecipam BullMQ.
- **Cons:** Serviço novo para operar (Redis ≥ 6.2 com persistência AOF — desligada por padrão na imagem — e `maxmemory-policy noeviction`, que o BullMQ verifica e alerta). Enfileirar não é transacional com o PostgreSQL (dual-write entre `UPDATE videos` e `queue.add`), exigindo compensação explícita. Jobs vivem em Redis, não no banco de negócio. `worker.close()` aguarda o job ativo, então o container do worker precisa de *grace period* de parada maior que os 10s padrão do Docker.

### Option B: RabbitMQ (AMQP)
- Broker de mensagens clássico (série 4.4, imagem oficial `rabbitmq:4-management`) com filas duráveis/quorum, *acks* manuais e *dead-letter exchanges*. Integração via `@nestjs/microservices` (transport RMQ) ou `@golevelup/nestjs-rabbitmq` sobre `amqplib`.
- **Pros:** Broker maduro, roteamento rico (exchanges/bindings), DLX nativo, UI de gestão. Desde a 4.3, filas quorum têm retry com atraso embutido (backoff linear). Bom para *fan-out* de eventos entre muitos serviços.
- **Cons:** No NestJS 11 o transport RMQ usa `noAck: true` por padrão e uma falha do handler não leva a mensagem à DLX; o `@golevelup/nestjs-rabbitmq` re-enfileira por padrão (risco de laço infinito) e declara a estratégia de erro fora do seu escopo — a semântica de job (tentativas, backoff, retenção de falhas) teria de ser construída na aplicação. Backoff exponencial não é nativo (o plugin de *delayed exchange* foi arquivado em 2026). `consumer_timeout` padrão de 30 min nas filas quorum derruba consumidores de processamentos longos se não for ajustado. Mais pesado de operar que Redis para um único tipo de job.

### Option C: pg-boss (fila sobre PostgreSQL)
- Biblioteca de filas (12.x, PostgreSQL ≥ 13, Node ≥ 22.12) que usa o PostgreSQL já existente (`SKIP LOCKED`), com retries, *singleton keys*, fila de *dead letter* e enfileiramento transacional via adaptador `{ db }`.
- **Pros:** Zero infraestrutura nova. Enfileiramento na mesma transação do `UPDATE` de negócio eliminaria o dual-write. Jobs auditáveis por SQL.
- **Cons:** Não há um **serviço de fila** distinto no Compose — o enunciado exige fila real subindo no Compose, e a arquitetura-alvo desenha a fila como container próprio. Sem módulo oficial do NestJS e sem adaptador transacional para TypeORM (só Knex/Kysely/Drizzle/Prisma) — a principal vantagem exigiria adaptador próprio. Defaults pensados para jobs curtos (`expireInSeconds` de 15 min, retry sem backoff) precisam de ajuste/heartbeat. Polling no banco de negócio compete por conexões/IO com a API.

### Option D: Fila compatível com SQS (ElasticMQ local, AWS SQS em produção)
- Emulador SQS no Compose (`softwaremill/elasticmq-native`; o LocalStack passou a exigir token de autenticação em 2026) e SQS gerenciado em produção, consumindo via `@aws-sdk/client-sqs` com *long polling*, *visibility timeout* e *redrive policy* para DLQ.
- **Pros:** Combina com a escolha S3 (mesmo provedor em produção, filas gerenciadas sem operação). DLQ nativa.
- **Cons:** Emuladores locais têm fidelidade parcial. Sem integração oficial NestJS (consumidor manual). *Visibility timeout* (padrão 30s, teto de 12h) precisa ser estendido manualmente durante jobs longos. Retry com backoff exponencial não é nativo. Acopla o desenvolvimento local a um emulador de serviço de nuvem.

**Recommendation:** **Option A (BullMQ + Redis)** — é a única opção que entrega, com módulo oficial do NestJS 11, exatamente a semântica que o worker de vídeo precisa (attempts + backoff exponencial, `UnrecoverableError` para mídia inválida, *lock* renovado e recuperação de jobs *stalled* para processamentos longos, `jobId` para idempotência) e roda como serviço real e leve no Compose. RabbitMQ exigiria construir a semântica de job na aplicação (o transport RMQ do NestJS não faz retry/backoff nem DLX em falha); pg-boss não entrega um serviço de fila distinto exigido pelo enunciado e perde sua vantagem transacional sem adaptador para TypeORM; SQS acopla o dev local a um emulador. Versões: `bullmq` 6.x + `ioredis` (peer explícito) + `@nestjs/bullmq` 11.0.x (CommonJS). O custo do dual-write é mitigado pela transição condicional de status com compensação (TD-08).

**Decision:** A (BullMQ + Redis via `@nestjs/bullmq`)
**Libraries:** @nestjs/bullmq@^11.0.5, bullmq@^6.9.2, ioredis@^5.11.1

**Revisions:**
- 2026-12-28 — `ioredis` fixado em `^5.11.1` (antes `^6.2.0`): o `npm install` falhou com `ERESOLVE` porque `typeorm@0.3.28` declara `peerOptional ioredis@^5.0.4`; o BullMQ 6 aceita `ioredis >= 5.0.0`. Rationale: conflito de peer dependency detectado na implementação (SI-03.2); a opção A não muda.

---

## TD-02: Estratégia de Upload de Arquivos de até 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** Arquivos de até 10GB não podem atravessar a API sem travá-la (memória, conexões longas, timeouts) — o enunciado reprova automaticamente essa abordagem. O plano (`docs/project-plan.md`, Pontos de Atenção) pede ainda que o upload "permita retomar em caso de falha de conexão". O handshake é cross-layer: o cliente (frontend nas Fases 04/05) e a API precisam concordar sobre quem fala com o storage, em que ordem e com que identificadores. O vídeo deve ser pré-cadastrado como rascunho no início do upload.

**Options:**

### Option A: Upload multipart pela API (streaming via `multer`/busboy para o storage)
- O cliente envia `multipart/form-data` para a API, que faz *streaming* do corpo para o S3/MinIO.
- **Pros:** Contrato simples para o cliente (um único POST). API controla tudo (validação, nome de chave).
- **Cons:** Todos os 10GB passam pela API: conexões de horas presas em processos Node, consumo de banda/CPU da API, timeouts de proxy, sem retomada nativa — exatamente o que "sem impacto na performance" proíbe. Escalar uploads significa escalar a API.

### Option B: Upload multipart direto ao storage com URLs pré-assinadas (S3 Multipart Upload)
- A API pré-cadastra o vídeo como `draft`, inicia um *multipart upload* no storage (`CreateMultipartUpload`) e devolve URLs pré-assinadas por parte (`UploadPart`). O cliente envia as partes **direto** ao storage (em paralelo, retentando partes isoladas) e chama a API para concluir; a API executa `CompleteMultipartUpload` e verifica o objeto. Para retomar, a API lista as partes já recebidas (`ListParts`) e re-assina apenas as pendentes.
- **Pros:** Nenhum byte de vídeo passa pela API (apenas JSON de controle). Retomada nativa por parte (falha de conexão perde no máximo uma parte; reenviar o mesmo número de parte sobrescreve). Paralelismo de partes acelera uploads grandes. Mesmo protocolo em MinIO e S3 (produção) — limites S3: partes de 5 MiB a 5 GiB (a última pode ser menor), até 10.000 partes. URLs expiram e são escopadas a uma parte de um upload específico; assinando o `Content-Length` de cada parte, o storage rejeita corpos maiores que o planejado. É o fluxo que bibliotecas de cliente como o `@uppy/aws-s3` já implementam (assinatura de create/part/list/complete pelo servidor, envio direto ao S3, retomada via `ListParts`).
- **Cons:** Handshake em 3 passos (iniciar → enviar partes → concluir) que o cliente precisa implementar (ou usar lib como Uppy). A API precisa validar o tamanho declarado no início e reconferir o tamanho real (`HeadObject`) na conclusão. Navegadores precisam que o storage exponha o header `ETag` via CORS (o MinIO já o expõe por padrão; no S3 exige `ExposeHeaders`).

### Option C: Protocolo tus (resumable upload) com servidor tus + store S3
- Um servidor tus (ex.: `@tus/server` + `@tus/s3-store`) recebe *chunks* via protocolo tus e os grava no S3; cliente usa `tus-js-client`/Uppy.
- **Pros:** Protocolo aberto de upload retomável, clientes prontos, retomada transparente.
- **Cons:** Os bytes passam pelo servidor tus (protocolo 1.0 com `PATCH` + `Upload-Offset`; o `@tus/s3-store` reenvia ao S3 como multipart). Se embutido na API, recai no problema da Option A; se separado, é mais um serviço para operar e escalar (cache/locker em memória por padrão, exigindo store compartilhado com múltiplas instâncias). Dependências extras no backend e um segundo protocolo além do S3 nativo.

### Option D: PUT único pré-assinado
- Uma URL pré-assinada `PutObject` para o arquivo inteiro.
- **Pros:** Mais simples possível.
- **Cons:** Limite de 5GB por PUT único no S3 — **inviável para 10GB**. Sem retomada: falha no meio recomeça do zero.

**Recommendation:** **Option B (S3 Multipart Upload direto ao storage com URLs pré-assinadas)** — é a única opção que cumpre ao mesmo tempo "10GB sem impacto na performance" (zero bytes de vídeo na API) e "retomar em caso de falha de conexão" (retomada por parte via `ListParts` + re-assinatura), usando o protocolo nativo do S3 que funciona igual em MinIO e em produção. Parâmetros recomendados: limite de **10 GiB** (`10 * 1024³` bytes) validado na criação; partes de **64 MiB** (10 GiB → 160 partes, bem abaixo do teto de 10.000; mínimo de 5 MiB exceto a última); cada URL de parte assinada com o `Content-Length` exato daquela parte e expiração de **1 hora**, re-assinável pelo endpoint de retomada; tamanho final reconferido no `HeadObject` da conclusão; `content_type` restrito a `video/*`. O pré-cadastro em rascunho acontece no mesmo request que inicia o multipart. Compatível com o BFF estrito do frontend (herdado de `phase-02-auth-frontend`): as chamadas de controle continuam passando pelo BFF até a API; somente os bytes das partes vão direto do navegador ao storage — a mesma direção "Frontend → Object Storage" do diagrama.

**Decision:** B (S3 Multipart Upload direto ao storage com URLs pré-assinadas)

---

## TD-03: Disparo do Processamento após o Upload

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"

**Context:** Com upload direto ao storage (TD-02), a API não vê os bytes chegarem. É preciso decidir **quem percebe** que o upload terminou e **quem enfileira** o job de processamento. A escolha muda o contrato do cliente (precisa ou não chamar a API ao final) e a infraestrutura (notificações de bucket são específicas do storage).

**Options:**

### Option A: Conclusão explícita via API
- O cliente chama `POST` de conclusão na API com a lista de partes (`part_number` + `ETag`); a API executa `CompleteMultipartUpload`, confere o objeto (`HeadObject`), transiciona o status e enfileira o job.
- **Pros:** Um único ponto de verdade para transições de status (a API). A conclusão do multipart exige credenciais — a API já as possui. Validação de tamanho/consistência antes de enfileirar. Idêntico em MinIO e S3, sem configuração extra de infraestrutura. Testável ponta a ponta com supertest.
- **Cons:** Se o cliente nunca chamar a conclusão, o vídeo fica em `draft` (mitigado pela limpeza automática de uploads incompletos do storage — TD-04 — e pela possibilidade de retomada).

### Option B: Notificação de evento do bucket (MinIO bucket notification / S3 Event Notifications)
- O cliente conclui o multipart com uma URL pré-assinada de `CompleteMultipartUpload`; o storage publica um evento `s3:ObjectCreated:*` em uma fila/webhook e o worker (ou a API) reage.
- **Pros:** Desacopla o cliente da API no fim do upload; reage a qualquer objeto criado.
- **Cons:** Configuração específica por storage (MinIO com alvo Redis/AMQP/webhook; S3 com SNS/SQS/EventBridge) — difere entre dev e produção. Validação de tamanho e transição de status passam a acontecer fora da API, espalhando a regra de negócio. Mais peças para testar.

### Option C: Polling/reconciliação periódica
- Um job periódico verifica no storage quais rascunhos já têm objeto completo e enfileira o processamento.
- **Pros:** Não depende do cliente nem de eventos.
- **Cons:** Latência proporcional ao intervalo; varreduras periódicas custam requisições ao storage; complexidade de agendamento sem ganho real sobre A.

**Recommendation:** **Option A (conclusão explícita via API)** — mantém na API a única máquina de estados do vídeo, valida o objeto antes de enfileirar e funciona igual em MinIO e S3 sem configurar notificações de bucket. O endpoint de conclusão deve ser idempotente (se o multipart já foi concluído numa tentativa anterior, `NoSuchUpload` + `HeadObject` existente seguem o fluxo) e responder `202 Accepted`, pois o processamento é assíncrono.

**Decision:** A (Conclusão explícita via API)

---

## TD-04: Organização e Acesso ao Object Storage

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** O storage S3-compatível é dado (MinIO local, S3 em produção). Falta decidir a organização (buckets e chaves), a política de acesso (público vs privado), como o bucket é provisionado e contra qual *endpoint* as URLs pré-assinadas são geradas — URLs pré-assinadas embutem o host na assinatura, e dentro da rede do Compose o storage responde como `minio` (regra do projeto: nunca `localhost`). O plano pede atenção ao crescimento/custo de armazenamento.

**Options:**

### Option A: Bucket único privado, chaves por vídeo, acesso só por URL pré-assinada
- Um bucket privado (ex.: `streamtube-videos`) com chaves `videos/{videoId}/original` e `videos/{videoId}/thumbnail.jpg`. Nenhum objeto é público; leitura e escrita acontecem por URLs pré-assinadas de curta duração emitidas pela API. O bucket é provisionado por infraestrutura (no Compose, um serviço *init* com o cliente `mc`; em produção, IaC) — a aplicação não cria buckets.
- **Pros:** Uma política de acesso só (privado), sem risco de vazamento por política de bucket mal configurada. Chaves derivadas do `videoId` (imutável) — sem renomeações quando título/canal mudarem; limpeza por prefixo `videos/{videoId}/`. Provisionamento fora da aplicação espelha produção.
- **Cons:** Thumbnails também exigem URL assinada (não cacheáveis por CDN pública sem configuração adicional). Toda leitura passa por um round-trip na API para obter a URL.

### Option B: Dois buckets (originais privados + thumbnails públicos)
- Bucket privado para vídeos e bucket com política `public-read` para thumbnails.
- **Pros:** Thumbnails servidos com URL estável e cacheável.
- **Cons:** Duas políticas de acesso para manter; thumbnails de rascunhos ficariam públicos antes da publicação (Fase 04 decide visibilidade). Mais configuração no provisionamento.

### Option C: Chaves particionadas por canal (`channels/{channelId}/videos/{videoId}/...`)
- Mesma ideia da A, mas com o canal no prefixo.
- **Pros:** Listagem/quotas por canal via prefixo.
- **Cons:** Acopla a chave à posse do vídeo; quotas por canal não são requisito; listagens são feitas pelo banco, não pelo storage.

**Recommendation:** **Option A (bucket único privado, chaves por `videoId`, URLs pré-assinadas)** — mantém um único modelo de acesso privado coerente com rascunhos (Fase 04 decide visibilidade), chaves estáveis e provisionamento como em produção. Endpoints separados por audiência, porque o header `host` faz parte da assinatura SigV4: `STORAGE_ENDPOINT` (rede interna, ex.: `http://minio:9000`) para operações e URLs consumidas pela API/worker, e `STORAGE_PUBLIC_ENDPOINT` (padrão igual ao interno) para assinar as URLs entregues aos clientes — em um navegador fora do Compose basta apontá-lo para o host exposto. CORS: o MinIO aplica CORS global (`MINIO_API_CORS_ALLOW_ORIGIN`, padrão `*`, já expondo `ETag`/`Content-Range`) e não implementa `PutBucketCors`; em S3 configura-se CORS do bucket com `ExposeHeaders: ETag`. Custos: uploads multipart incompletos são removidos automaticamente pelo MinIO (`MINIO_API_STALE_UPLOADS_EXPIRY`, padrão 24h); em S3 o equivalente é a regra de lifecycle `AbortIncompleteMultipartUpload`.

**Decision:** A (Bucket único privado, chaves por `videoId`, acesso só por URL pré-assinada)

---

## TD-05: Biblioteca Cliente do Object Storage

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** API e worker precisam iniciar/concluir/listar multipart uploads, assinar URLs (`UploadPart`, `GetObject` com `Range` e `Content-Disposition`), gravar thumbnails e conferir objetos. O mesmo código deve funcionar contra MinIO (dev/testes) e AWS S3 (produção).

**Options:**

### Option A: AWS SDK for JavaScript v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- SDK oficial modular da AWS; qualquer comando pode ser pré-assinado com `getSignedUrl`. Funciona com MinIO via `endpoint` + `forcePathStyle: true`.
- **Pros:** Alvo de produção é o S3 — usar o SDK oficial elimina divergências. Pré-assinatura genérica de qualquer comando com `getSignedUrl(client, command, { expiresIn })` (segundos; teto de 7 dias), inclusive `UploadPartCommand` e `GetObjectCommand` com `ResponseContentDisposition`/`ResponseContentType`. Paginação de `ListParts` (até 1.000 partes por página). Tipagem completa e manutenção ativa (linha 3.x, `@aws-sdk/client-s3` 3.1197.0).
- **Cons:** Pacotes relativamente pesados. Desde a v3.729 o SDK adiciona checksums CRC32 por padrão: uma URL de `UploadPart` pré-assinada sem corpo carregaria o checksum de um corpo vazio e o upload seria rejeitado — é obrigatório configurar `requestChecksumCalculation`/`responseChecksumValidation` como `WHEN_REQUIRED`. Erros não modelados (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`) chegam como `S3ServiceException` com `name` = código, e `HeadObject` inexistente chega como `NotFound` (ou `403` sem permissão de listagem).

### Option B: MinIO JavaScript SDK (`minio`)
- SDK do MinIO, compatível com S3, com `presignedUrl(method, bucket, object, expiry, reqParams)`.
- **Pros:** API compacta; mantido pelo fornecedor do storage local.
- **Cons:** Produção é S3 — o código passaria a depender do SDK de um fornecedor diferente do alvo. Pré-assinatura de partes depende de montar parâmetros manualmente (`uploadId`, `partNumber`). Comunidade/ecossistema menor que o SDK da AWS.

**Recommendation:** **Option A (AWS SDK v3)** — o alvo de produção é S3, e o SDK oficial assina qualquer comando (partes do multipart, GET com `Range`/`Content-Disposition`) com a mesma API contra MinIO e S3, bastando `endpoint` + `forcePathStyle: true` em dev. Os clientes são criados com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (opt-out documentado pela AWS, necessário para URLs pré-assinadas de partes), e erros do SDK são traduzidos por `name`/`$metadata.httpStatusCode` em erros próprios da camada de storage.

**Decision:** A (AWS SDK for JavaScript v3)
**Libraries:** @aws-sdk/client-s3@^3.1197.0, @aws-sdk/s3-request-presigner@^3.1197.0

---

## TD-06: Execução do Worker de Vídeo

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** A arquitetura desenha o `Video Worker (FFmpeg)` como container próprio que consome a fila, lê/grava no storage e atualiza o banco. É preciso decidir onde vive o código do worker e como ele é empacotado, sem duplicar entidades/configuração e sem deixar o processamento pesado competir com a API.

**Options:**

### Option A: Mesmo código NestJS, entrypoint separado, container dedicado
- `src/worker.ts` inicializa um *application context* (`NestFactory.createApplicationContext(WorkerModule)`) sem servidor HTTP; o `WorkerModule` registra apenas o consumidor da fila, o storage, o TypeORM e o serviço de mídia. No Compose, um serviço `video-worker` usa a mesma imagem de desenvolvimento (com ffmpeg instalado) e outro comando.
- **Pros:** Reaproveita entidades, repositórios, config namespaced e validação de env (TDs herdados) sem duplicação. Isolamento de processo/container: CPU do ffmpeg não afeta a API e o worker escala independentemente. Um único `package.json`, lint, tsc e suíte de testes cobrem API e worker.
- **Cons:** Imagem de dev única passa a conter ffmpeg também no container da API (aceitável em dev; viabiliza testes de integração com ffmpeg real). Deploy separado do worker precisa de um segundo comando/entrypoint.

### Option B: Subprojeto separado (ex.: `video-worker/`) com imagem própria
- Novo pacote Node (ou outra linguagem) com dependências, Dockerfile e testes próprios.
- **Pros:** Isolamento total de dependências e ciclo de release.
- **Cons:** Duplica modelo de dados (entidade `videos`), config e contrato da fila; mais um subprojeto com lint/tsc/testes próprios; divergência de schema entre API e worker vira risco permanente.

### Option C: Processor dentro do processo da API
- O `@Processor` é registrado no `AppModule` e roda no mesmo processo/container da API.
- **Pros:** Zero infraestrutura extra.
- **Cons:** ffprobe/ffmpeg disputam CPU/memória com as requisições HTTP — contraria "sem travar o sistema" e o container separado da arquitetura-alvo. Escala de API e de processamento ficam acopladas.

**Recommendation:** **Option A (mesmo código, entrypoint `src/worker.ts`, container `video-worker`)** — cumpre o container separado da arquitetura sem duplicar o modelo de dados e a configuração já decididos, mantendo um único pipeline de qualidade (lint/tsc/testes). O `AppModule` apenas **produz** jobs; somente o `WorkerModule` registra o consumidor, garantindo que a API nunca processe vídeo. O worker habilita *shutdown hooks* (o `@nestjs/bullmq` fecha os workers no desligamento da aplicação) e o serviço do Compose recebe `stop_grace_period` maior que o padrão de 10s, para que o job ativo termine antes do `SIGKILL`; concorrência de 1 job por worker (padrão do BullMQ), escalando por réplicas.

**Decision:** A (Mesmo código NestJS, entrypoint `src/worker.ts`, container `video-worker`)

---

## TD-07: Extração de Metadados e Geração de Thumbnail (FFmpeg)

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** O worker precisa extrair duração e metadados (formato, codecs, resolução, frame rate, áudio) e gerar uma thumbnail a partir de um frame. Com vídeos de até 10GB, baixar o arquivo inteiro para disco a cada job é caro; ffprobe/ffmpeg conseguem ler entradas HTTP fazendo *seek* via requisições `Range`. Também é preciso escolher como o Node invoca o FFmpeg.

**Options:**

### Option A: Binários do sistema (pacote `ffmpeg` da distro) via `child_process.spawn`, lendo uma URL pré-assinada
- A imagem (`node:25.6.0-slim`, Debian 12 bookworm) instala `ffmpeg` 5.1.x (inclui `ffprobe`) pelo `apt`. O worker executa `ffprobe -v error -print_format json -show_format -show_streams <url>` e `ffmpeg -ss <t> -i <url> -frames:v 1 ...` com `spawn` (sem shell), passando uma URL pré-assinada interna do objeto; a thumbnail sai por `stdout` (`-f image2pipe -c:v mjpeg pipe:1`) e é gravada no storage.
- **Pros:** Sem dependência npm para invocar o FFmpeg; argumentos explícitos e auditáveis; leitura por HTTP Range evita baixar 10GB — o protocolo `http` do FFmpeg detecta servidores com `Accept-Ranges` e faz *seek* por `Range` (inclusive para MP4 com `moov` no fim, ao custo de requisições extras), e `-ss` antes de `-i` pula até o ponto de seek mais próximo em vez de decodificar tudo antes dele. Binário vem do repositório da distro (origem confiável, atualizado com a imagem).
- **Cons:** Parsing do JSON do ffprobe (vários campos numéricos chegam como string, ex.: `duration`, `bit_rate`, `r_frame_rate` = `"25/1"`) e tratamento de erros/timeouts escritos à mão. Leitura remota depende da disponibilidade do storage durante o job (falhas viram retry). No FFmpeg 5.1 `tls_verify` é desligado por padrão: com endpoint `https` (produção) é preciso passar `-tls_verify 1`.

### Option B: `fluent-ffmpeg` (wrapper)
- API fluente sobre os mesmos binários.
- **Pros:** API conveniente e muitos exemplos.
- **Cons:** Repositório arquivado pelo mantenedor em 22/05/2025 e pacote npm marcado como *deprecated* (o README declara que não funciona bem com versões recentes do ffmpeg) — dependência sem manutenção para um componente central.

### Option C: Binários via npm (`ffmpeg-static`/`ffprobe-static`) + download completo para disco temporário
- Binários estáticos baixados por pacotes npm; o worker baixa o objeto inteiro para `/tmp` antes de processar.
- **Pros:** Não depende da distro; processamento sobre arquivo local é previsível.
- **Cons:** Binários obtidos por script de instalação que baixa de terceiros (`ffmpeg-static` 5.3 traz ffmpeg 6.1.1; `ffprobe-static` 3.1 está parado desde 2022 com ffprobe 4.0.2 e ~351 MB); download completo de até 10GB por job (disco e tempo proporcionais ao tamanho) sem necessidade, já que ffprobe/ffmpeg leem por Range.

**Recommendation:** **Option A (ffmpeg da distro via `spawn`, lendo URL pré-assinada interna)** — evita dependência descontinuada e downloads de 10GB, mantendo controle total dos argumentos. Parâmetros: duração e metadados do `ffprobe` JSON (`format.duration`, `format_name`, `bit_rate` e, por stream, `codec_name`, `width`, `height`, `avg_frame_rate`/`r_frame_rate`, `sample_rate`, `channels`) persistidos em `duration_seconds` + `metadata` (jsonb); thumbnail JPEG de **um frame a 10% da duração** (início para vídeos sem duração), largura máxima **1280 px** preservando proporção, gravada em `videos/{videoId}/thumbnail.jpg`. Ausência de stream de vídeo ou dado inválido é falha **permanente** (sem retry — TD-08).

**Decision:** A (ffmpeg/ffprobe da distro via `spawn`, lendo URL pré-assinada interna)
**Libraries:** ffmpeg (pacote Debian bookworm 7:5.1.x — ffmpeg + ffprobe)

---

## TD-08: Ciclo de Status do Vídeo e Comportamento em Falha

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** O vídeo nasce como rascunho no início do upload e só fica disponível depois do processamento. O status é persistido no banco e exposto pela API (o frontend o consultará), portanto é contrato cross-layer. É preciso definir os estados, quem transiciona cada um, como evitar corridas entre API e worker (dual-write com a fila — TD-01) e o que acontece quando o processamento falha. Atenção à fronteira com a Fase 04 ("Fluxo de rascunho → publicação"): publicação/visibilidade é outra dimensão.

**Options:**

### Option A: Enum único `draft → processing → ready | error`, transições condicionais, retry automático e erro terminal persistido
- `draft` (pré-cadastro, upload em andamento) → `processing` (upload concluído e job enfileirado) → `ready` (metadados + thumbnail gravados) ou `error` (falha definitiva, com `error_message`). Toda transição é um `UPDATE ... WHERE status = <esperado>` (atômico, sem corrida). Falhas transitórias são retentadas pela fila (3 tentativas; backoff exponencial com base de 10s, ou seja, novas tentativas após ~10s e ~20s); falhas permanentes (mídia inválida, sem stream de vídeo) vão direto a `error` sem novas tentativas; a última tentativa que falha grava `error` + `error_message`. Se enfileirar falhar após `draft → processing`, a API reverte para `draft` e o cliente pode repetir a conclusão.
- **Pros:** Exatamente os estados pedidos; poucos estados para o cliente tratar; idempotência por transições condicionais (job duplicado não reprocessa vídeo `ready`); falha visível e diagnosticável no próprio registro.
- **Cons:** Não distingue "enfileirado" de "em execução" (ambos `processing`); reprocessamento de vídeos em `error` fica para fase futura.

### Option B: Estados granulares (`draft → uploaded → queued → processing → ready | failed`) + tabela de tentativas
- Mais estados e histórico de tentativas em tabela própria.
- **Pros:** Observabilidade fina do pipeline.
- **Cons:** Mais transições para manter consistentes entre API e worker; tabela extra sem requisito; contrato mais complexo para o frontend.

### Option C: Sem retry — primeira falha vai para `error`
- Qualquer erro do worker marca `error`; reprocessamento manual.
- **Pros:** Simples.
- **Cons:** Falhas transitórias (storage/banco momentaneamente indisponíveis) viram erro definitivo para o usuário; ignora o retry nativo da fila escolhida.

**Recommendation:** **Option A** — cobre o ciclo pedido (rascunho → processando → pronto/erro) com o menor contrato possível, usa o retry nativo da fila para falhas transitórias e transições condicionais para eliminar corridas entre API e worker. `status` representa o ciclo de **upload/processamento**; publicação e visibilidade (Fase 04) serão modeladas em campos próprios, de modo que `ready` não implica publicado. Clientes acompanham o processamento consultando o vídeo (polling do `GET`), sem canal em tempo real nesta fase.

**Decision:** A (Enum `draft → processing → ready/error` com transições condicionais, retry automático e erro terminal persistido)

---

## TD-09: Estratégia de URL Única por Vídeo

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Cada vídeo precisa de um identificador público usado na URL (API agora; rotas de visualização do frontend na Fase 05), "curto e único que nunca conflite" (`docs/project-plan.md`, Pontos de Atenção). O identificador também não deve permitir enumerar vídeos de rascunho/unlisted.

**Options:**

### Option A: UUID v4 (chave primária) na URL
- Usar o `id` uuid já gerado pelo banco.
- **Pros:** Único por construção, nenhum código novo.
- **Cons:** 36 caracteres — não é "curto"; expõe a chave primária interna como identificador público.

### Option B: ID curto aleatório base64url (11 caracteres / 64 bits) + restrição `UNIQUE` + retry
- `crypto.randomBytes(8).toString('base64url')` gera 11 caracteres `[A-Za-z0-9_-]` (estilo YouTube). A coluna `slug` tem índice único; em colisão (violação `23505`) o insert é refeito com novo valor (até 5 tentativas).
- **Pros:** Curto, URL-safe, sem dependência (`Buffer` com encoding `base64url` é nativo do Node e omite padding). Imprevisível (não enumerável). Colisão praticamente impossível — pelo limite do aniversário (P ≈ n²/2⁶⁵): ~2,7·10⁻⁸ com 1 milhão de vídeos e 50% só por volta de 5,1 bilhões — e, mesmo assim, impossível de persistir graças ao `UNIQUE` + retry.
- **Cons:** Exige laço de retry no insert; identificador não carrega semântica (não é SEO-friendly). Alternativas de biblioteca (`nanoid` 6.x) são ESM-only, sem ganho sobre a API nativa num projeto CommonJS.

### Option C: Slug derivado do título + sufixo
- `meu-video-ab12`.
- **Pros:** Legível/SEO.
- **Cons:** O título muda na Fase 04 (edição) — URL instável ou divergente do título; normalização de acentos/Unicode; colisões frequentes exigem sufixos de qualquer forma.

### Option D: Sqids/Hashids sobre ID sequencial
- Codifica um inteiro sequencial em string curta reversível.
- **Pros:** Curto e sem colisão por construção.
- **Cons:** Exige chave sequencial (o projeto usa uuid); a codificação é reversível e revela ordem/volume (enumeração), inadequado para vídeos não publicados; dependência extra.

**Recommendation:** **Option B (ID curto aleatório base64url de 11 caracteres com `UNIQUE` + retry)** — atende "curta e única que nunca conflite" sem dependência, não expõe a chave primária e não é enumerável. A API usa esse identificador nas rotas (`/videos/{slug}`); o `id` uuid permanece interno (FKs, chaves do storage, payload da fila).

**Decision:** B (ID curto aleatório base64url de 11 caracteres + `UNIQUE` + retry)

---

## TD-10: Estratégia de Streaming e Download

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** A reprodução deve começar sem baixar o arquivo inteiro e o usuário deve poder baixar o vídeo. A arquitetura desenha `Frontend → Object Storage: Streams` (o frontend lê direto do storage). Há uma restrição de contrato relevante: o elemento `<video>` do navegador não envia header `Authorization`, e a API autentica por Bearer JWT (`phase-02-auth/TD-02`).

**Options:**

### Option A: URLs pré-assinadas de curta duração emitidas pela API; o storage atende Range/206
- Endpoints autenticados devolvem `{ url, expires_at }`: para streaming, uma URL `GetObject` pré-assinada (o player faz requisições `Range` direto ao storage, que responde `206 Partial Content`); para download, a mesma URL com `ResponseContentDisposition: attachment; filename="..."`.
- **Pros:** Nenhum byte de vídeo passa pela API (simétrico ao upload — TD-02), seguindo a seta "Streams" do diagrama. Range/206 e *seek* são atendidos nativamente por S3/MinIO. Resolve a limitação do `<video>`: o cliente autentica para obter a URL e a usa diretamente no `src`. Mesmo comportamento em MinIO e S3.
- **Cons:** URLs expiram (o player precisa obter nova URL em sessões mais longas que a validade; o teto de URLs SigV4 é de 7 dias). Quem possui a URL a usa até expirar: autorização é verificada na emissão da URL, não a cada byte.

### Option B: Proxy de bytes pela API com suporte a Range
- A API recebe `Range`, repassa ao storage (`GetObject` com `Range`) e devolve `206` com `Content-Range`, fazendo *pipe* do corpo.
- **Pros:** URL estável; autorização a cada requisição.
- **Cons:** Todo o tráfego de vídeo passa pela API (banda/conexões longas) — o mesmo gargalo evitado no upload; o `<video>` não envia Bearer, exigindo cookies/BFF adicionais para autenticar.

### Option C: Streaming adaptativo HLS/DASH
- O worker transcodifica em múltiplas resoluções e segmentos; o player consome manifestos.
- **Pros:** Bitrate adaptativo, experiência de plataforma de vídeo madura.
- **Cons:** Transcodificação é cara (CPU/tempo/armazenamento multiplicado) e não é requisito da fase (o plano pede streaming sem download completo, não adaptatividade); multiplica a complexidade do worker.

**Recommendation:** **Option A (URLs pré-assinadas com Range/206 servido pelo storage)** — cumpre streaming sem download completo e download do arquivo original sem tráfego na API, alinhado ao diagrama e ao upload direto. Contrato: `GET /videos/{slug}/stream` e `GET /videos/{slug}/download` respondem `200 { url, expires_at }` (apenas para vídeos `ready`); validade de **6 horas** para cobrir sessões longas de reprodução; a thumbnail é exposta como URL pré-assinada no próprio recurso do vídeo. Assim como no upload, o BFF do frontend segue como único chamador da API para obter as URLs; o player lê os bytes direto do storage. HLS/DASH fica como evolução futura.

**Decision:** A (URLs pré-assinadas de curta duração; o storage atende Range/206)

---

## TD-11: Autorização de Acesso aos Vídeos nesta Fase

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Todas as rotas são protegidas por padrão (guard JWT global, `phase-02-auth/TD-02`). Os vídeos desta fase são rascunhos por definição ("pré-cadastro ... como rascunho"); publicação/visibilidade (público/unlisted) é capability da Fase 04 e o acesso anônimo à visualização é capability da Fase 05. É preciso decidir quem pode ler (detalhes, streaming, download) e operar (upload) cada vídeo agora, e como responder a quem não pode.

**Options:**

### Option A: Somente o dono (canal do usuário autenticado); não-dono recebe 404
- Criação no canal do próprio usuário (derivado do JWT, sem `channelId` no request). Todas as operações sobre um vídeo exigem que o canal pertença ao usuário; para os demais, `404 VIDEO_NOT_FOUND` (não revela existência).
- **Pros:** Coerente com "rascunho" e com a divisão de fases (publicação na 04, anônimo na 05). Não permite enumerar vídeos de terceiros. Regra simples de testar.
- **Cons:** Ninguém além do dono assiste nesta fase (esperado até a Fase 04/05 abrir a visibilidade).

### Option B: Leitura pública por URL única (unlisted por padrão)
- Detalhes/stream/download marcados `@Public()`; quem tem o slug assiste.
- **Pros:** Compartilhamento imediato.
- **Cons:** Antecipa decisões das Fases 04/05 e expõe rascunhos não publicados.

### Option C: Leitura para qualquer usuário autenticado
- Qualquer usuário logado lê; só o dono faz upload.
- **Pros:** Intermediário.
- **Cons:** Também expõe rascunhos de terceiros; não corresponde a nenhuma regra do plano.

**Recommendation:** **Option A (somente o dono; não-dono recebe 404)** — preserva rascunhos privados e deixa visibilidade/anônimo para as fases que os definem, com a mesma resposta (`404`) para "não existe" e "não é seu".

**Decision:** A (Somente o dono; não-dono recebe 404)

---

## TD-12: Infraestrutura Local no Compose e Contrato de Variáveis de Ambiente

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)"

**Context:** O enunciado exige que storage, fila e worker subam via `docker compose up -d` junto com o backend, usando nomes de serviço como host. As chaves de ambiente são contrato entre `env.validation.ts` (Joi), `.env.example`, `compose.yaml` e o código (`registerAs`) — mudar uma chave afeta todos esses pontos. Restrição verificada em 2026-12-25: a edição comunitária do MinIO passou a ser distribuída apenas como código-fonte (repositórios `minio/minio` e `minio/mc` arquivados) e as imagens `minio/minio`/`minio/mc` não podem mais ser baixadas anonimamente do Docker Hub nem do quay.io; restam imagens mantidas por terceiros — `cgr.dev/chainguard/minio` e `cgr.dev/chainguard/minio-client` (builds atualizados do MinIO, AGPLv3; no plano gratuito só a tag `latest`, imagem do servidor já inclui `bash` e `mc`) — e `bitnamilegacy/minio` (congelada em 2025.7.23, sem atualizações e com advisories de segurança de 2026 sem correção).

**Options:**

### Option A: Um único `compose.yaml` com `minio`, `minio-init`, `redis` e `video-worker`; chaves `STORAGE_*` e `REDIS_*`
- Serviços adicionados ao `compose.yaml` existente, com imagens mantidas (fixadas por tag quando o registro publica tags versionadas), healthchecks e `depends_on` com condições (`service_healthy` / `service_completed_successfully`); o `minio-init` cria o bucket e encerra. Novas chaves: `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, validadas pelo Joi (credenciais obrigatórias, demais com padrão apontando para os serviços do Compose).
- **Pros:** `docker compose up -d` sobe tudo, como hoje; padrão atual do projeto (um compose por subprojeto); contrato de env explícito e validado no bootstrap.
- **Cons:** `compose.yaml` cresce; a imagem de dev passa a incluir ffmpeg (compartilhada por API e worker — TD-06).

### Option B: Compose separado para infraestrutura (`include`) ou serviços em `profiles`
- Infra em arquivo próprio incluído, ou worker/storage atrás de *profiles*.
- **Pros:** Arquivos menores; subir só o necessário.
- **Cons:** *Profiles* não sobem com `docker compose up -d` puro (contraria o requisito); mais arquivos para manter sem ganho real no tamanho atual.

**Recommendation:** **Option A** — mantém o fluxo atual (`docker compose up -d` + `docker compose exec nestjs-api ...`) e fixa um contrato de env pequeno e validado. Redis com imagem oficial fixada (`redis:8.12-alpine`) e `command: ["redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction"]`. MinIO via `cgr.dev/chainguard/minio:latest` (servidor mantido e atualizado; healthcheck `mc ready local`, que vem na própria imagem) e `minio-init` via `cgr.dev/chainguard/minio-client:latest` com `MC_HOST_local` + `mb --ignore-existing` (imagem sem shell, um único comando); a imagem congelada da Bitnami é descartada por não receber correções. O `video-worker` recebe `stop_grace_period` ampliado (TD-06). Credenciais do MinIO no Compose são apenas de desenvolvimento; em produção vêm de segredos/IAM.

**Decision:** A (Compose único com `minio`, `minio-init`, `redis` e `video-worker`; chaves `STORAGE_*` e `REDIS_*`)

---

## TD-13: Estratégia de Testes para Storage, Fila e Worker

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** A pirâmide do projeto (`testing-guide-nestjs-project`) pede integração com sistemas reais e e2e com supertest. O guia antecipava, antes desta fase, um adaptador de filesystem local para storage em testes; com MinIO e Redis no Compose, o enunciado pede explicitamente não mockar o que pode ser testado com a infraestrutura real. A fila é compartilhada com o worker em execução, o que exige isolamento para testes de produtor.

**Options:**

### Option A: Infraestrutura real do Compose em integração e e2e
- Integração: storage contra MinIO real; produtor da fila contra Redis real com `prefix` exclusivo por suíte (o worker em execução não consome esses jobs); worker testado chamando o serviço/processor diretamente com banco, MinIO e ffmpeg reais. E2E: fluxo completo pelo supertest — upload real de um vídeo curto gerado com ffmpeg (`testsrc`) via URLs pré-assinadas, worker do Compose processando até `ready`, `Range` → `206` e download. Unitários apenas para ramificações de serviço (mocks de repositório/storage/fila).
- **Pros:** Prova os contratos reais (assinatura de URL, multipart, Range, ffprobe/ffmpeg, retries) que mocks não capturam; e2e cobre o cenário do enunciado ponta a ponta.
- **Cons:** Testes dependem dos serviços do Compose ativos (inclusive o `video-worker` no e2e); e2e mais lento (aguarda processamento).

### Option B: Adaptador de filesystem local para storage + fila em memória
- Implementações alternativas usadas só em testes.
- **Pros:** Testes rápidos e sem serviços externos.
- **Cons:** Testa caminhos de código que não rodam em dev/produção (S3 multipart/presign não existem no filesystem); contradiz a exigência de exercitar fila/worker/storage reais.

### Option C: Mocks do SDK (ex.: `aws-sdk-client-mock`) e do `Queue`
- **Pros:** Rápidos e determinísticos.
- **Cons:** Verificam chamadas, não comportamento; não detectam erro de assinatura, de compatibilidade MinIO ou de argumentos do ffmpeg.

**Recommendation:** **Option A (infraestrutura real do Compose)** — é a única que prova o comportamento exigido pelo enunciado (upload direto, processamento real, Range/206) e segue a pirâmide do guia de testes, com isolamento por `prefix` de fila para testes de produtor e e2e executado em série (`--runInBand`, regra do `nestjs-project/CLAUDE.md`).

**Decision:** A (Infraestrutura real do Compose em integração e e2e)

---

## TD-14: Rate Limiting das Rotas de Vídeo

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** O `ThrottlerGuard` é registrado como `APP_GUARD` no `AuthModule` (`phase-02-auth/TD-08`, limite `10 req/60s`). Provedores `APP_GUARD` são globais no NestJS — independentemente do módulo que os declara —, por isso o `AppController` já usa `@SkipThrottle()`. O `@nestjs/throttler` 6.5 contabiliza por classe + handler + IP. Sem decisão, as rotas de vídeo herdariam 10 requisições/minuto por rota: o acompanhamento do processamento (polling do `GET`) e a retomada de upload estourariam o limite (429), enquanto as rotas de emissão de URLs assinadas ainda precisam de algum teto contra abuso.

**Options:**

### Option A: Herdar o limite global (10 req/min por rota/IP)
- **Pros:** Nenhuma configuração.
- **Cons:** Quebra o fluxo legítimo (polling de status, retomadas, múltiplas abas) com `429`.

### Option B: `@SkipThrottle()` no controller de vídeos
- **Pros:** Simples; nenhum 429 legítimo.
- **Cons:** Rotas que emitem URLs assinadas e iniciam multipart uploads ficam sem teto de abuso.

### Option C: Override por controller com `@Throttle()` usando o mesmo guard/storage
- `@Throttle({ default: { limit: 120, ttl: 60_000 } })` no `VideosController` (2 req/s por rota/IP).
- **Pros:** Mantém proteção contra abuso com teto compatível com polling (ex.: 1 req/s) e retomadas; reaproveita o guard global existente; uma linha de configuração.
- **Cons:** Limite por IP penaliza usuários atrás do mesmo NAT (aceitável com o teto escolhido); storage em memória não é distribuído (mesma limitação aceita em `phase-02-auth/TD-08`).

**Recommendation:** **Option C (override de 120 req/min por rota/IP no `VideosController`)** — preserva a proteção do throttler herdado sem bloquear o fluxo legítimo de upload, retomada e acompanhamento de status.

**Decision:** C (Override `@Throttle` de 120 req/min por rota/IP no `VideosController`)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Tecnologia da fila de processamento | BullMQ + Redis (`@nestjs/bullmq`) | A (BullMQ + Redis) |
| TD-02 | Cross-layer | Estratégia de upload de até 10GB | S3 Multipart Upload direto com URLs pré-assinadas | B (S3 Multipart direto, URLs pré-assinadas) |
| TD-03 | Cross-layer | Disparo do processamento após o upload | Conclusão explícita via API | A (Conclusão explícita via API) |
| TD-04 | Backend | Organização e acesso ao object storage | Bucket único privado, chaves por `videoId`, URLs pré-assinadas | A (Bucket único privado) |
| TD-05 | Backend | Biblioteca cliente do object storage | AWS SDK v3 | A (AWS SDK v3) |
| TD-06 | Backend | Execução do worker de vídeo | Mesmo código, entrypoint `src/worker.ts`, container `video-worker` | A (Entrypoint `src/worker.ts`, container `video-worker`) |
| TD-07 | Backend | Extração de metadados e thumbnail | ffmpeg da distro via `spawn`, lendo URL pré-assinada | A (ffmpeg da distro via `spawn`) |
| TD-08 | Cross-layer | Ciclo de status e comportamento em falha | `draft → processing → ready \| error` com retry e transições condicionais | A (`draft → processing → ready \| error`) |
| TD-09 | Cross-layer | URL única por vídeo | ID curto base64url (11 chars) + `UNIQUE` + retry | B (ID base64url de 11 chars) |
| TD-10 | Cross-layer | Streaming e download | URLs pré-assinadas; storage atende Range/206 | A (URLs pré-assinadas, Range/206 no storage) |
| TD-11 | Backend | Autorização de acesso aos vídeos | Somente o dono; não-dono recebe 404 | A (Somente o dono, 404) |
| TD-12 | Repo-wide | Infra local no Compose e contrato de env | Compose único com `minio`, `minio-init`, `redis`, `video-worker` | A (Compose único + `STORAGE_*`/`REDIS_*`) |
| TD-13 | Backend | Estratégia de testes para storage/fila/worker | Infraestrutura real do Compose | A (Infra real do Compose) |
| TD-14 | Backend | Rate limiting das rotas de vídeo | `@Throttle` 120 req/min por rota/IP | C (`@Throttle` 120 req/min) |
