---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "n/a — docs oficiais via WebFetch (https://docs.nestjs.com/techniques/queues → content/application/queues.md)"
    fetched_at: "2026-12-25T16:06:00-03:00"
  bullmq:
    version: "^6.9.2"
    context7_id: "n/a — docs oficiais via WebFetch (https://docs.bullmq.io)"
    fetched_at: "2026-12-25T16:06:00-03:00"
  ioredis:
    version: "^5.11.1"
    context7_id: "n/a — registro npm + https://docs.bullmq.io/guide/connections"
    fetched_at: "2026-12-25T16:06:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1197.0"
    context7_id: "n/a — docs oficiais via WebFetch (https://docs.aws.amazon.com/AmazonS3/latest/API/)"
    fetched_at: "2026-12-25T16:06:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1197.0"
    context7_id: "n/a — README oficial via WebFetch (aws-sdk-js-v3/packages/s3-request-presigner)"
    fetched_at: "2026-12-25T16:06:00-03:00"
  ffmpeg:
    version: "7:5.1.x (Debian bookworm, apt)"
    context7_id: "n/a — docs oficiais via WebFetch (https://ffmpeg.org/ffprobe.html, https://ffmpeg.org/ffmpeg.html, https://ffmpeg.org/ffmpeg-protocols.html#http)"
    fetched_at: "2026-12-25T16:06:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-28T10:13:20-03:00"
---

# phase-03-videos — Library References

Documentação destilada das bibliotecas decididas nesta fase (`phase-03-videos/TD-01`, `TD-05`, `TD-07`). O MCP **context7 não está disponível neste ambiente**; por isso cada biblioteca foi conferida na **documentação oficial** (WebFetch/WebSearch) e nos metadados do registro npm para a versão que será instalada — fonte, versão e APIs confirmadas estão registradas por seção. Re-buscar quando o TD correspondente mudar.

Versões de referência confirmadas no registro npm em 2026-12-25/28: `@nestjs/bullmq` 11.0.5 (linha CommonJS; a 12.x é ESM puro), `bullmq` 6.9.x (v6 lançada em 2026-07-30), `ioredis` 5.11.1 (revisão de `phase-03-videos/TD-01` em 2026-12-28), `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` 3.1197.0. Projeto: NestJS 11.1.16, TypeScript 5.9, Node 25 (container).

## @nestjs/bullmq

**Fonte:** https://docs.nestjs.com/techniques/queues (redireciona para `/application/queues`; conteúdo lido do repositório oficial `nestjs/docs.nestjs.com`, arquivo `content/application/queues.md`) + registro npm (`@nestjs/bullmq@11.0.5`: peers `bullmq ^3||^4||^5||^6`, `@nestjs/core ^10||^11`). Usado por `phase-03-videos/TD-01`, `TD-06`.

**Instalação (doc oficial):** `npm install --save @nestjs/bullmq bullmq ioredis`.

**Raiz (conexão compartilhada) — `forRootAsync` com config namespaced:**

```typescript
import { BullModule } from '@nestjs/bullmq';

BullModule.forRootAsync({
  inject: [redisConfig.KEY],
  useFactory: (cfg: ConfigType<typeof redisConfig>) => ({
    connection: { host: cfg.host, port: cfg.port },
    // prefix: 'bull' (padrão) — namespace das chaves no Redis
  }),
});
```

Opções confirmadas: `connection` (opções do ioredis), `prefix` (padrão `bull`), `defaultJobOptions`.

**Registro da fila e produtor:**

```typescript
BullModule.registerQueue({ name: 'video-processing' });

@Injectable()
export class VideosService {
  constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}
}
```

`Queue` vem de `bullmq`. `getQueueToken(name)` (re-exportado de `@nestjs/bull-shared`) serve para obter a fila em testes.

**Consumidor:** precisa ser **provider** do módulo; estende `WorkerHost` e implementa `process(job)`:

```typescript
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('video-processing', { concurrency: 1 })
export class VideoProcessingProcessor extends WorkerHost {
  async process(job: Job<{ videoId: string }>): Promise<void> { /* ... */ }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void { /* log */ }
}
```

**Processo separado:** `NestFactory.createApplicationContext(WorkerModule)` inicializa os módulos (os workers são registrados no `onModuleInit`) sem servidor HTTP; com `app.enableShutdownHooks()` o `@nestjs/bullmq` 11.0.5 fecha os workers no `onApplicationShutdown`. Importante para a API: só o módulo do worker declara o `@Processor`; a API apenas registra a fila (produtor).

## bullmq

**Fonte:** https://docs.bullmq.io — release notes v6.0.0 (https://github.com/taskforcesh/bullmq/releases/tag/v6.0.0), guias `connections`, `retrying-failing-jobs`, `patterns/stop-retrying-jobs`, `workers/graceful-shutdown`, API `v6.Job`. Usado por `phase-03-videos/TD-01`, `TD-08`.

- **v6 / ioredis:** "ioredis is no longer installed as a direct dependency and is now an optional peer dependency. Redis users must install ioredis explicitly." O v6 removeu APIs de repeatable jobs legados, `debounce` e o estado `paused` — nenhuma delas é usada aqui.
- **Conexão:** passar opções (`connection: { host, port }`) faz o BullMQ criar as conexões com os ajustes corretos; ao passar uma instância própria do ioredis para workers, `maxRetriesPerRequest: null` é obrigatório. Usar `prefix` do BullMQ, nunca `keyPrefix` do ioredis.
- **Enfileirar (`Queue.add(name, data, opts)`):**

```typescript
await queue.add('process-video', { videoId }, {
  jobId: videoId,                                  // duplicata ignorada enquanto o job existir
  attempts: 3,                                     // 1 tentativa inicial + 2 retries
  backoff: { type: 'exponential', delay: 10_000 }, // espera 2^(tentativa-1) * delay
  removeOnComplete: { age: 86_400 },               // segundos
  removeOnFail: { age: 604_800 },
});
```

- **Falha permanente:** `import { UnrecoverableError } from 'bullmq'` — "BullMQ will just move the job to the failed set without performing any retries, overriding any `attempts` settings".
- **`job.attemptsMade`:** "Number of attempts that have finished, whether the job completed or failed" (padrão 0). Dentro de `process()` é o número de tentativas anteriores; a tentativa corrente é a última quando `job.attemptsMade + 1 >= (job.opts.attempts ?? 1)`.
- **Jobs longos:** *lock* do job (padrão 30s) renovado automaticamente enquanto o event loop está livre (ffmpeg em processo filho não bloqueia); jobs de worker morto voltam como *stalled*.
- **Shutdown:** `worker.close()` aguarda os jobs ativos terminarem (sem timeout embutido); se o processo for morto antes, o job é recuperado como *stalled* por outro worker.
- **Requisitos do Redis:** versão ≥ 6.2 e `maxmemory-policy noeviction`.
- **Testes:** usar um `prefix` exclusivo por suíte isola os jobs do worker em execução; ao final, `queue.obliterate({ force: true })` remove a fila de teste e `queue.close()` encerra a conexão.

## ioredis

**Fonte:** registro npm (`ioredis@5.11.1`, `engines.node >= 12.22`; peers: `bullmq@6.x` exige `ioredis >= 5.0.0`, `typeorm@0.3.28` declara `peerOptional ioredis@^5.0.4`) + https://docs.bullmq.io/guide/connections. Usado por `phase-03-videos/TD-01` apenas como *peer* do BullMQ — o código da aplicação **não** instancia o ioredis diretamente (as conexões são criadas pelo BullMQ a partir de `connection: { host, port }`). A linha 6.x foi descartada na implementação: o npm recusa (`ERESOLVE`) por causa do peer opcional do TypeORM (revisão de 2026-12-28 em `TD-01`).

## @aws-sdk/client-s3

**Fonte:** S3 API Reference (https://docs.aws.amazon.com/AmazonS3/latest/API/ — `API_CompleteMultipartUpload`, `API_ListParts`, `API_UploadPart`, `API_GetObject`, `API_HeadObject`), guia de checksums do SDK JS v3 (https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/s3-checksums.html), referência de integridade (https://docs.aws.amazon.com/sdkref/latest/guide/feature-dataintegrity.html), limites (https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html), tratamento de erros (`supplemental-docs/ERROR_HANDLING.md` do aws-sdk-js-v3). Usado por `phase-03-videos/TD-04`, `TD-05`, `TD-10`.

**Cliente (MinIO em dev, S3 em produção):**

```typescript
import { S3Client } from '@aws-sdk/client-s3';

new S3Client({
  region: cfg.region,
  endpoint: cfg.endpoint,          // http://minio:9000 (interno) | STORAGE_PUBLIC_ENDPOINT (assinatura p/ clientes)
  forcePathStyle: true,            // MinIO usa path-style
  credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
```

**Checksums:** desde a 3.729.0 o SDK calcula CRC32 por padrão (`WHEN_SUPPORTED`); `WHEN_REQUIRED` restringe ao exigido pela operação. Necessário para URLs pré-assinadas de `UploadPart` (sem corpo no momento da assinatura).

**Comandos usados:**

- `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId` (o `Content-Type` do objeto é definido aqui; as partes não o definem).
- `UploadPartCommand({ Bucket, Key, UploadId, PartNumber, ContentLength })` — apenas pré-assinado; reenviar o mesmo `PartNumber` sobrescreve; o `ETag` volta no header da resposta.
- `ListPartsCommand({ Bucket, Key, UploadId, MaxParts, PartNumberMarker })` → `Parts[{ PartNumber, ETag, Size }]`, `IsTruncated`, `NextPartNumberMarker` (até 1.000 partes por página).
- `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ ETag, PartNumber }] } })` — partes em ordem crescente.
- `AbortMultipartUploadCommand`, `HeadObjectCommand` (→ `ContentLength`, `ContentType`), `PutObjectCommand({ Body, ContentType })`, `DeleteObjectCommand`.
- `GetObjectCommand({ Bucket, Key, ResponseContentDisposition, ResponseContentType })` — apenas pré-assinado (overrides viram parâmetros assinados).

**Erros:** o `name` vem do `<Code>` XML. `NoSuchUpload` (404) é modelado; `InvalidPart`, `InvalidPartOrder`, `EntityTooSmall` (400) chegam como `S3ServiceException` com `name` = código; `HeadObject` sem objeto chega como `NotFound` (404) — conferir `name` e `$metadata.httpStatusCode`.

**Limites S3:** partes de 5 MiB a 5 GiB (última sem mínimo), até 10.000 partes; `PUT` único até 5 GB.

## @aws-sdk/s3-request-presigner

**Fonte:** README oficial (https://raw.githubusercontent.com/aws/aws-sdk-js-v3/main/packages/s3-request-presigner/README.md) + SigV4 query auth (https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html). Usado por `phase-03-videos/TD-02`, `TD-05`, `TD-10`.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const url = await getSignedUrl(client, new UploadPartCommand({ ... }), { expiresIn: 3600 });
```

- `expiresIn` em segundos (padrão 900; máximo 604.800 = 7 dias no SigV4).
- Headers presentes na assinatura são assinados (exceto `content-type`; `x-amz-*` vão para a query). Com `ContentLength` no `UploadPartCommand`, o `content-length` entra na assinatura e o storage recusa corpo de tamanho diferente.
- O header `host` é sempre assinado: o cliente que assina URLs para consumidores externos precisa usar o endpoint que esses consumidores enxergam (`STORAGE_PUBLIC_ENDPOINT`).
- Um header `Range` adicionado pelo cliente **não** faz parte da assinatura → o player pode fazer requisições `Range` (206) na mesma URL.

## ffmpeg

**Fonte:** https://ffmpeg.org/ffprobe.html, https://ffmpeg.org/ffmpeg.html, https://ffmpeg.org/ffmpeg-protocols.html#http, https://ffmpeg.org/ffmpeg-codecs.html, pacote Debian (https://packages.debian.org/bookworm/ffmpeg — `7:5.1.x`), referência de saída JSON do ffprobe 5.1 (`tests/ref/fate/ffprobe_json`). Instalado via `apt` na imagem `node:25.6.0-slim` (Debian 12 bookworm). Usado por `phase-03-videos/TD-07`.

**Metadados:**

```bash
ffprobe -v error -print_format json -show_format -show_streams <url|arquivo>
```

- `format`: `duration` (string, segundos), `size` (string), `bit_rate` (string), `format_name`.
- `streams[]`: `codec_type` (`video`/`audio`), `codec_name`, `width`/`height` (números), `avg_frame_rate`/`r_frame_rate` (fração em string, ex.: `"25/1"`), `sample_rate` (string), `channels` (número).

**Thumbnail (um frame, saída em stdout):**

```bash
ffmpeg -nostdin -v error -ss <segundos> -i <url|arquivo> -frames:v 1 \
  -vf "scale='min(1280,iw)':-2" -q:v 3 -f image2pipe -c:v mjpeg pipe:1
```

- `-ss` antes de `-i` busca o ponto de seek mais próximo (com `accurate_seek` padrão); depois de `-i` decodificaria tudo até o instante.
- `-frames:v 1` (o antigo `-vframes` é obsoleto); `-q:v` menor = melhor qualidade (faixa 2–31 para mjpeg); `scale=W:-2` preserva proporção com lado par.

**Entrada HTTP:** o protocolo `http` detecta servidor com `Accept-Ranges`/`Content-Range` e faz *seek* por `Range` (inclusive MP4 com `moov` no fim, com requisições extras). No FFmpeg 5.1 `tls_verify` é **0** por padrão — para URLs `https` passar `-tls_verify 1`.

**Vídeo sintético para testes (fontes `lavfi`):**

```bash
ffmpeg -v error -f lavfi -i testsrc=duration=2:size=320x240:rate=25 \
  -f lavfi -i sine=frequency=440:duration=2 -c:v mpeg4 -c:a aac -shortest sample.mp4
```
