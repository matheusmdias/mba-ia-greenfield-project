import type { VideoMetadata } from '../entities/video.entity';

export interface ProbeResult {
  durationSeconds: number | null;
  hasVideoStream: boolean;
  metadata: VideoMetadata;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  format?: { duration?: string; bit_rate?: string; format_name?: string };
  streams?: FfprobeStream[];
}

/**
 * Converts `ffprobe -print_format json -show_format -show_streams` output.
 * ffprobe reports most numbers as strings and frame rates as fractions
 * (`"25/1"`, `"30000/1001"`) (phase-03-videos/TD-07).
 */
export function parseProbeOutput(output: unknown): ProbeResult {
  const data = (output ?? {}) as FfprobeOutput;
  const streams = data.streams ?? [];
  // Cover art (e.g. in audio files) is reported as a video stream.
  const video = streams.find(
    (stream) =>
      stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((stream) => stream.codec_type === 'audio');

  return {
    durationSeconds: toNumber(data.format?.duration),
    hasVideoStream: video !== undefined,
    metadata: {
      format_name: data.format?.format_name ?? null,
      bit_rate: toNumber(data.format?.bit_rate),
      video_codec: video?.codec_name ?? null,
      width: video?.width ?? null,
      height: video?.height ?? null,
      frame_rate:
        parseFrameRate(video?.avg_frame_rate) ??
        parseFrameRate(video?.r_frame_rate),
      audio_codec: audio?.codec_name ?? null,
      audio_sample_rate: toNumber(audio?.sample_rate),
      audio_channels: audio?.channels ?? null,
    },
  };
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `"30000/1001"` → 29.97; `"0/0"` (unknown) → null. */
function parseFrameRate(value: string | undefined): number | null {
  if (value === undefined) return null;
  const [numerator, denominator = '1'] = value.split('/');
  const rate = Number(numerator) / Number(denominator);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return Math.round(rate * 1000) / 1000;
}
