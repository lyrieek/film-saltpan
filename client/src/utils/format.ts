import type { HwVendor, MediaMeta, VideoCodec, VideoContainer } from '../types';

export const CODEC_CONTAINERS: Record<VideoCodec, VideoContainer[]> = {
  h264: ['mp4', 'mkv', 'mov'],
  h265: ['mp4', 'mkv', 'mov'],
  vp9: ['webm', 'mkv', 'mp4'],
  av1: ['mp4', 'webm', 'mkv'],
};

export interface CodecCrfConfig {
  min: number;
  max: number;
  sweetSpot: number;
  highQualityMax: number;
  balancedMax: number;
  compactMax: number;
  /** Baseline CRF/CQ where crfFactor === 1.0 */
  anchorCrf: number;
  /** Approximate CRF steps to halve/double video bitrate */
  stepsPerDouble: number;
  /** Scale note shown on the slider ticks */
  scaleHint: string;
}

export const CODEC_CRF_CONFIG: Record<VideoCodec, CodecCrfConfig> = {
  h264: {
    min: 14,
    max: 36,
    sweetSpot: 23,
    highQualityMax: 18,
    balancedMax: 24,
    compactMax: 30,
    anchorCrf: 23,
    stepsPerDouble: 6.5,
    scaleHint: '0–51',
  },
  h265: {
    min: 18,
    max: 42,
    sweetSpot: 28,
    highQualityMax: 22,
    balancedMax: 29,
    compactMax: 34,
    anchorCrf: 23,
    stepsPerDouble: 6.5,
    scaleHint: '0–51',
  },
  vp9: {
    min: 20,
    max: 50,
    sweetSpot: 32,
    highQualityMax: 26,
    balancedMax: 34,
    compactMax: 42,
    anchorCrf: 32,
    stepsPerDouble: 11.3,
    scaleHint: '0–63',
  },
  av1: {
    min: 20,
    max: 50,
    sweetSpot: 32,
    highQualityMax: 26,
    balancedMax: 35,
    compactMax: 42,
    anchorCrf: 32,
    stepsPerDouble: 10.0,
    scaleHint: '0–63',
  },
};

export function remapCrfForCodec(crf: number, fromCodec: VideoCodec, toCodec: VideoCodec): number {
  if (fromCodec === toCodec) return crf;
  const fromCfg = CODEC_CRF_CONFIG[fromCodec] || CODEC_CRF_CONFIG.h264;
  const toCfg = CODEC_CRF_CONFIG[toCodec] || CODEC_CRF_CONFIG.h264;
  const offset = crf - fromCfg.sweetSpot;
  const mapped = Math.round(toCfg.sweetSpot + offset);
  return Math.max(toCfg.min, Math.min(toCfg.max, mapped));
}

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
  isHardware?: boolean;
  hwVendor?: HwVendor | null;
  supportsBFrames?: boolean | null;
  preset?: 'ultrafast' | 'fast' | 'medium' | 'slow';
}

function getSourceCodecEfficiency(codec?: string | null): number {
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

/**
 * Multiplier at each codec's own anchor CRF (H.264/H.265: CRF 23, VP9/AV1: CRF 32),
 * relative to CPU libx264 CRF 23 = 1.0.
 * Accounts for:
 *  - Codec CRF scale differences (H.265 CRF 23 ≈ 1.05–1.10× x264 CRF 23; VP9 CRF 32 ≈ 1.0× x264 CRF 23).
 *  - Hardware encoders (NVENC/QSV/AMF/VT) needing noticeably higher bitrate than x264/x265 at the same CQ/QP.
 *  - Missing B-frame support (e.g. Pascal GTX 10-series hevc_nvenc), which heavily inflates bitrate.
 */
function getTargetEncoderMultiplier(codec: string, video?: VideoEstimateOptions): number {
  const normalized = (codec || 'h264').trim().toLowerCase();
  const preset = video?.preset || 'medium';
  const noBFrames = video?.supportsBFrames === false;

  if (video?.isHardware) {
    let base: number;
    if (video.hwVendor === 'nvenc') {
      if (normalized === 'h265' || normalized === 'hevc') {
        base = noBFrames ? 2.15 : 1.25;
      } else if (normalized === 'h264' || normalized === 'avc') {
        base = noBFrames ? 2.0 : 1.5;
      } else {
        base = 1.3;
      }
    } else if (normalized === 'h265' || normalized === 'hevc') {
      base = noBFrames ? 1.9 : 1.2;
    } else if (normalized === 'h264' || normalized === 'avc') {
      base = noBFrames ? 1.85 : 1.45;
    } else {
      base = 1.2;
    }

    const hwPresetMul =
      preset === 'ultrafast' ? 1.06 : preset === 'fast' ? 1.02 : preset === 'slow' ? 0.97 : 1.0;
    return base * hwPresetMul;
  }

  let swBase = 1.0;
  if (normalized === 'h265' || normalized === 'hevc') swBase = 1.06;
  else if (normalized === 'vp9') swBase = 1.02; // anchored at VP9 CRF 32 ≈ libx264 CRF 23
  else if (normalized === 'av1') swBase = 0.72; // anchored at AV1 CRF 32

  const swPresetMul =
    preset === 'ultrafast' ? 1.25 : preset === 'fast' ? 1.08 : preset === 'slow' ? 0.9 : 1.0;
  return swBase * swPresetMul;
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
  // doesn't falsely claim additional codec savings.
  const sourceCodecFactor = getSourceCodecEfficiency(video?.sourceCodec);
  const targetEncoderMul = getTargetEncoderMultiplier(codec, video);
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

  // Codec-specific empirical CRF/CQ curve (VP9/AV1 use 0-63 scale anchored around 32)
  const crfCfg =
    CODEC_CRF_CONFIG[(codec as VideoCodec)] || CODEC_CRF_CONFIG.h264;
  const crfFactor = Math.pow(2, (crfCfg.anchorCrf - crf) / crfCfg.stepsPerDouble);

  // Resolution-based libx264 CRF 23 reference (~1.2 Mbps at 720p).
  // For low-bitrate / low-motion sources (e.g. 1440p screen recordings at ~1.2 Mbps),
  // CRF adapts to content complexity rather than inflating to the resolution baseline.
  const baselineBpsAtCrf23 = 1_200_000 * Math.pow(targetH / 720, 1.65);
  const scaledSourceBps = equivH264Bps * resFactor * fpsFactor;
  const blendedBaseBps =
    scaledSourceBps <= baselineBpsAtCrf23
      ? scaledSourceBps * 0.65
      : baselineBpsAtCrf23 * 0.65 * Math.pow(scaledSourceBps / baselineBpsAtCrf23, 0.55);

  const estVideoBps = blendedBaseBps * crfFactor * targetEncoderMul * Math.pow(safeCropRatio, 0.85);
  const estAudioBps =
    audio && audio.hasAudio && !audio.muteAudio ? (audio.audioBitrateKbps || 128) * 1000 : 0;
  const estBitrateBps = estVideoBps + estAudioBps;
  const estimated = (estBitrateBps * safeTrim) / 8;
  return Math.max(10_000, Math.round(estimated));
}
