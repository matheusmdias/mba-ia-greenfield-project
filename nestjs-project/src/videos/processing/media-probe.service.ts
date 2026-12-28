import { spawn } from 'child_process';
import { Injectable } from '@nestjs/common';
import { InvalidMediaError, MediaToolError } from './media-processing.errors';
import { parseProbeOutput, type ProbeResult } from './media-probe.parser';

export interface MediaToolOptions {
  timeoutMs?: number;
}

interface ToolOutput {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}

type MediaTool = 'ffprobe' | 'ffmpeg';

const PROBE_TIMEOUT_MS = 60_000;
const THUMBNAIL_TIMEOUT_MS = 120_000;
const THUMBNAIL_MAX_WIDTH = 1280;
const STDERR_MAX_LENGTH = 4_000;

/** ffmpeg/ffprobe report undecodable input with this message (e.g. text files, truncated MP4). */
const INVALID_MEDIA_PATTERN = /Invalid data found when processing input/i;

/**
 * Runs the distro ffprobe/ffmpeg with `spawn` (argument array, no shell)
 * against a presigned URL or a local file (phase-03-videos/TD-07).
 */
@Injectable()
export class MediaProbeService {
  async probe(
    input: string,
    options: MediaToolOptions = {},
  ): Promise<ProbeResult> {
    const output = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        ...tlsArgs(input),
        input,
      ],
      options.timeoutMs ?? PROBE_TIMEOUT_MS,
    );

    let parsed: unknown;
    try {
      parsed = JSON.parse(output.stdout.toString('utf8'));
    } catch {
      throw new MediaToolError('ffprobe returned output that is not JSON');
    }
    return parseProbeOutput(parsed);
  }

  /** Extracts one frame as JPEG, at most 1280 px wide, keeping the aspect ratio. */
  async extractThumbnail(
    input: string,
    atSeconds: number,
    options: MediaToolOptions = {},
  ): Promise<Buffer> {
    const output = await this.run(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-ss',
        atSeconds.toFixed(3),
        ...tlsArgs(input),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-2`,
        '-q:v',
        '3',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      options.timeoutMs ?? THUMBNAIL_TIMEOUT_MS,
    );

    if (output.stdout.length === 0) {
      throw new InvalidMediaError(
        'No video frame could be decoded for the thumbnail',
      );
    }
    return output.stdout;
  }

  private async run(
    tool: MediaTool,
    args: string[],
    timeoutMs: number,
  ): Promise<ToolOutput> {
    const output = await spawnTool(tool, args, timeoutMs);
    if (output.exitCode !== 0) {
      const detail = lastLine(output.stderr) ?? `exit code ${output.exitCode}`;
      throw INVALID_MEDIA_PATTERN.test(output.stderr)
        ? new InvalidMediaError(`${tool}: ${detail}`)
        : new MediaToolError(`${tool} failed: ${detail}`);
    }
    return output;
  }
}

/** FFmpeg 5.1 does not verify TLS certificates by default. */
function tlsArgs(input: string): string[] {
  return input.startsWith('https://') ? ['-tls_verify', '1'] : [];
}

function lastLine(text: string): string | undefined {
  return text
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .pop();
}

function spawnTool(
  tool: MediaTool,
  args: string[],
  timeoutMs: number,
): Promise<ToolOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_MAX_LENGTH);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new MediaToolError(`${tool} could not start: ${error.message}`));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new MediaToolError(`${tool} timed out after ${timeoutMs} ms`));
        return;
      }
      resolve({ exitCode, stdout: Buffer.concat(stdout), stderr });
    });
  });
}
