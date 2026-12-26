import type { MediaMeta, VideoCodec, VideoContainer } from '../types';

export const CODEC_CONTAINERS: Record<VideoCodec, VideoContainer[]> = {
  h264: ['mp4', 'mkv', 'mov'],
  h265: ['mp4', 'mkv', 'mov'],
  vp9: ['webm', 'mkv', 'mp4'],
  av1: ['mp4', 'webm', 'mkv'],
};

export interface SourceVideoCodecInfo {
  matchedCodec: VideoCodec | null;
  defaultCodec: VideoCodec;
  displayLabel: string;
  isSupported: boolean;
}

export function resolveSourceVideoCodec(rawCodec?: string | null): SourceVideoCodecInfo {
  const trimmed = (rawCodec || '').trim();
  const normalized = trimmed.toLowerCase();

  let matchedCodec: VideoCodec | null = null;
  if (normalized === 'h264' || normalized === 'avc' || normalized === 'avc1' || normalized === 'x264') {
    matchedCodec = 'h264';
  } else if (
    normalized === 'hevc' ||
    normalized === 'h265' ||
    normalized === 'hev1' ||
    normalized === 'hvc1' ||
    normalized === 'x265'
  ) {
    matchedCodec = 'h265';
  } else if (normalized === 'vp9' || normalized === 'vp09') {
    matchedCodec = 'vp9';
  } else if (
    normalized === 'av1' ||
    normalized === 'av01' ||
    normalized === 'libaom-av1' ||
    normalized === 'svt-av1'
  ) {
    matchedCodec = 'av1';
  }

  if (matchedCodec) {
    return {
      matchedCodec,
      defaultCodec: matchedCodec,
      displayLabel: trimmed.toUpperCase(),
      isSupported: true,
    };
  }

  return {
    matchedCodec: null,
    defaultCodec: 'av1',
    displayLabel: trimmed && normalized !== 'unknown' ? `${trimmed.toUpperCase()} (原片·不支持)` : '未知编码器 (原片)',
    isSupported: false,
  };
}

export interface AudioEstimateOptions {
  hasAudio: boolean;
  muteAudio: boolean;
  audioBitrateKbps: number;
  origAudioBps?: number;
}

export function estimateSourceAudioBitrateBps(meta: MediaMeta): number {
  if (!meta.audio) return 0;
  if (meta.audio.bitrate > 0) return meta.audio.bitrate;
  if (meta.bitrate > 0 && meta.video?.bitrate && meta.video.bitrate > 0 && meta.bitrate > meta.video.bitrate) {
    return Math.max(32_000, meta.bitrate - meta.video.bitrate);
  }
  return 128_000;
}

export function estimateSourceAudioBytes(meta: MediaMeta, durationSec?: number): number {
  const bps = estimateSourceAudioBitrateBps(meta);
  if (!bps) return 0;
  const dur = durationSec ?? meta.duration;
  if (!dur || dur <= 0) return 0;
  return Math.round((bps * dur) / 8);
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 100);

  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  const cc = String(ms).padStart(2, '0');

  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}.${cc}`;
  }
  return `${mm}:${ss}.${cc}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val.toFixed(exp === 0 ? 0 : 2)} ${units[exp]}`;
}

export function formatBitrate(bps: number): string {
  if (!bps || bps <= 0) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export interface VideoEstimateOptions {
  sourceCodec?: string | null;
  origFps?: number;
  targetFps?: string;
}

function getCodecEfficiency(codec?: string | null): number {
  const normalized = (codec || '').trim().toLowerCase();
  if (normalized === 'av1' || normalized === 'av01' || normalized === 'libaom-av1' || normalized === 'svt-av1') {
    return 0.58;
  }
  if (normalized === 'hevc' || normalized === 'h265' || normalized === 'hev1' || normalized === 'hvc1' || normalized === 'x265') {
    return 0.68;
  }
  if (normalized === 'vp9' || normalized === 'vp09') {
    return 0.72;
  }
  if (normalized === 'h264' || normalized === 'avc' || normalized === 'avc1' || normalized === 'x264') {
    return 1.0;
  }
  if (normalized === 'mpeg4' || normalized === 'vp8' || normalized === 'mpeg2video' || normalized === 'wmv3') {
    return 1.35;
  }
  if (normalized === 'mjpeg' || normalized === 'prores') {
    return 2.5;
  }
  return 1.0;
}

export function estimateOutputBytes(
  metaSize: number,
  totalDuration: number,
  trimDuration: number,
  crf: number,
  codec: string,
  resolution: string,
  origHeight: number,
  audio?: AudioEstimateOptions,
  cropAreaRatio = 1,
  video?: VideoEstimateOptions
): number {
  if (!totalDuration || !metaSize) return 0;
  const safeTrim = Math.min(totalDuration, Math.max(0.1, trimDuration));
  const safeCropRatio = Math.min(1, Math.max(0.05, cropAreaRatio || 1));
  const origTotalBps = (metaSize * 8) / totalDuration;
  const origAudioBps = audio?.hasAudio
    ? Math.min(origTotalBps * 0.5, Math.max(0, audio.origAudioBps ?? 128_000))
    : 0;
  const origVideoBps = Math.max(10_000, origTotalBps - origAudioBps);

  // Normalize source bitrate to H.264-equivalent complexity so re-encoding H.265->H.265
  // doesn't falsely claim another 32% codec savings.
  const sourceCodecFactor = getCodecEfficiency(video?.sourceCodec);
  const targetCodecFactor = getCodecEfficiency(codec);
  const equivH264Bps = origVideoBps / sourceCodecFactor;

  const targetH =
    resolution !== 'original' && origHeight > 0 ? Math.min(origHeight, Number(resolution)) : origHeight || 720;
  const resFactor = origHeight > 0 && targetH < origHeight ? Math.pow(targetH / origHeight, 1.65) : 1;

  const origFps = video?.origFps && video.origFps > 0 ? video.origFps : 0;
  const parsedTargetFps =
    video?.targetFps && video.targetFps !== 'original' ? Number(video.targetFps) : 0;
  const fpsFactor =
    origFps > 0 && parsedTargetFps > 0 && parsedTargetFps < origFps
      ? Math.pow(parsedTargetFps / origFps, 0.75)
      : 1;

  // Heuristic CRF factor around baseline CRF 23
  const crfFactor = Math.pow(2, (23 - crf) / 6);

  // Resolution-based CRF 23 reference (~1.2 Mbps at 720p).
  // For low-bitrate / low-motion sources (e.g. 1440p screen recordings at ~1.2 Mbps),
  // CRF adapts to content complexity rather than inflating to the resolution baseline.
  const baselineBpsAtCrf23 = 1_200_000 * Math.pow(targetH / 720, 1.65);
  const scaledSourceBps = equivH264Bps * resFactor * fpsFactor;
  const blendedBaseBps =
    scaledSourceBps <= baselineBpsAtCrf23
      ? scaledSourceBps * 0.78
      : baselineBpsAtCrf23 * 0.78 * Math.pow(scaledSourceBps / baselineBpsAtCrf23, 0.45);

  const estVideoBps = blendedBaseBps * crfFactor * targetCodecFactor * Math.pow(safeCropRatio, 0.85);
  const estAudioBps =
    audio && audio.hasAudio && !audio.muteAudio ? (audio.audioBitrateKbps || 128) * 1000 : 0;
  const estBitrateBps = estVideoBps + estAudioBps;
  const estimated = (estBitrateBps * safeTrim) / 8;
  return Math.max(10_000, Math.round(estimated));
}
