import { parseProbeOutput } from './media-probe.parser';

const VIDEO_STREAM = {
  codec_type: 'video',
  codec_name: 'h264',
  width: 1920,
  height: 1080,
  avg_frame_rate: '25/1',
  r_frame_rate: '25/1',
};

const AUDIO_STREAM = {
  codec_type: 'audio',
  codec_name: 'aac',
  sample_rate: '48000',
  channels: 2,
};

const FORMAT = {
  duration: '12.480000',
  bit_rate: '1205643',
  format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
};

describe('parseProbeOutput', () => {
  it('should convert the format and stream fields', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [VIDEO_STREAM, AUDIO_STREAM],
    });

    expect(result).toEqual({
      durationSeconds: 12.48,
      hasVideoStream: true,
      metadata: {
        format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
        bit_rate: 1205643,
        video_codec: 'h264',
        width: 1920,
        height: 1080,
        frame_rate: 25,
        audio_codec: 'aac',
        audio_sample_rate: 48000,
        audio_channels: 2,
      },
    });
  });

  it('should convert a fractional frame rate', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [{ ...VIDEO_STREAM, avg_frame_rate: '30000/1001' }],
    });

    expect(result.metadata.frame_rate).toBe(29.97);
  });

  it('should fall back to r_frame_rate when the average frame rate is unknown', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [
        { ...VIDEO_STREAM, avg_frame_rate: '0/0', r_frame_rate: '24/1' },
      ],
    });

    expect(result.metadata.frame_rate).toBe(24);
  });

  it('should leave the audio fields null for a video without audio', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [VIDEO_STREAM],
    });

    expect(result.metadata).toMatchObject({
      audio_codec: null,
      audio_sample_rate: null,
      audio_channels: null,
    });
  });

  it('should report no video stream for an audio-only file', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [AUDIO_STREAM],
    });

    expect({
      hasVideoStream: result.hasVideoStream,
      width: result.metadata.width,
    }).toEqual({ hasVideoStream: false, width: null });
  });

  it('should not count cover art as a video stream', () => {
    const result = parseProbeOutput({
      format: FORMAT,
      streams: [
        AUDIO_STREAM,
        {
          ...VIDEO_STREAM,
          codec_name: 'mjpeg',
          disposition: { attached_pic: 1 },
        },
      ],
    });

    expect(result.hasVideoStream).toBe(false);
  });

  it('should return a null duration when ffprobe does not report one', () => {
    const result = parseProbeOutput({
      format: { format_name: 'mpegts' },
      streams: [VIDEO_STREAM],
    });

    expect({
      duration: result.durationSeconds,
      bitRate: result.metadata.bit_rate,
    }).toEqual({ duration: null, bitRate: null });
  });

  it('should tolerate an empty output', () => {
    const result = parseProbeOutput({});

    expect(result.hasVideoStream).toBe(false);
  });
});
