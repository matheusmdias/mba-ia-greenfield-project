import { spawn } from 'child_process';

export interface SampleVideoOptions {
  durationSeconds?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  withAudio?: boolean;
}

/**
 * Writes a synthetic MP4 (lavfi `testsrc` video + `sine` audio, MPEG-4/AAC)
 * to `outputPath` with the ffmpeg installed in the dev image.
 */
export async function generateSampleVideo(
  outputPath: string,
  options: SampleVideoOptions = {},
): Promise<void> {
  const {
    durationSeconds = 2,
    width = 320,
    height = 240,
    frameRate = 25,
    withAudio = true,
  } = options;
  const audioInput = withAudio
    ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${durationSeconds}`]
    : [];
  const audioCodec = withAudio ? ['-c:a', 'aac'] : [];

  await runFfmpeg([
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${durationSeconds}:size=${width}x${height}:rate=${frameRate}`,
    ...audioInput,
    '-c:v',
    'mpeg4',
    ...audioCodec,
    '-shortest',
    outputPath,
  ]);
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`));
    });
  });
}
