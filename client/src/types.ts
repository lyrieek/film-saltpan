export interface VideoStreamMeta {
  codec: string;
  width: number;
  height: number;
  fps: number;
  pixelFormat: string;
  bitrate: number;
  colorRange?: string;
  colorSpace?: string;
  colorTransfer?: string;
  colorPrimaries?: string;
}

export interface AudioStreamMeta {
  codec: string;
  sampleRate: number;
  channels: number;
  bitrate: number;
}

export interface MediaMeta {
  duration: number;
  size: number;
  bitrate: number;
  formatName: string;
  video: VideoStreamMeta | null;
  audio: AudioStreamMeta | null;
}

export interface SpriteInfo {
  url: string;
  cols: number;
  rows: number;
  count: number;
  frameWidth: number;
  frameHeight: number;
  interval: number;
}

export interface WaveformInfo {
  hasAudio: boolean;
  peaks: number[];
}

export interface MediaRecord {
  id: string;
  filename: string;
  meta: MediaMeta;
  sprite: SpriteInfo;
  waveform: WaveformInfo;
  streamUrl: string;
}

export type VideoCodec = 'h264' | 'h265' | 'vp9' | 'av1';
export type VideoContainer = 'mp4' | 'webm' | 'mkv' | 'mov';
export type PlaybackSpeed = 0.5 | 0.75 | 1 | 1.25 | 1.5 | 1.75 | 2 | 3 | -1 | -1.5 | -3;

export type HwVendor = 'nvenc' | 'qsv' | 'amf' | 'videotoolbox';

export interface HwEncoderInfo {
  encoder: string;
  vendor: HwVendor;
  label: string;
  supportsBFrames?: boolean | null;
}

export interface CodecHwCapability {
  available: HwEncoderInfo[];
  recommended: string | null;
}

export interface EncoderCapabilities {
  probedAt: number;
  hasAnyHardware: boolean;
  softwareAv1Encoder: 'libsvtav1' | 'libaom-av1';
  codecs: Record<VideoCodec, CodecHwCapability>;
}

export interface ResolvedEncoderInfo {
  encoder: string;
  isHardware: boolean;
  vendor: HwVendor | 'cpu' | 'copy';
  label: string;
}

export interface QualityMetrics {
  ssim: number | null;
  psnr: number | null;
  psnrInfinite: boolean;
  sampledDurationSec: number;
  fullDurationSec: number;
}

export interface CropRect {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number; // 0..1 normalized
  h: number; // 0..1 normalized
}

export type CropAspectPreset = 'free' | 'original' | '16:9' | '9:16' | '1:1' | '4:3' | '4:5';

export type MaskStyle = 'blur' | 'mosaic' | 'solid' | 'delogo';

export interface MaskRegion {
  id: string;
  label: string;
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number; // 0..1 normalized
  h: number; // 0..1 normalized
  style: MaskStyle;
  intensity: number; // blur radius (4..40) or mosaic block size (8..48)
  color: string; // hex color for solid fill
  enabled: boolean;
  timeRangeEnabled: boolean;
  startTime: number;
  endTime: number;
}

export interface CompressOptions {
  startTime: number;
  endTime: number;
  codec: VideoCodec;
  container: VideoContainer;
  crf: number;
  preset: 'ultrafast' | 'fast' | 'medium' | 'slow';
  resolution: 'original' | '1080' | '720' | '480';
  fps: 'original' | '60' | '30' | '24';
  audioBitrate: '192' | '128' | '96';
  muteAudio: boolean;
  speed: number;
  losslessCopy?: boolean;
  hwAccel?: boolean;
  hwEncoder?: string | null;
  crop?: CropRect | null;
  masks?: MaskRegion[];
}

export interface JobProgress {
  percent: number;
  fps: number;
  speed: string;
  bitrate: string;
  outTimeSec: number;
  totalSize: number;
  etaSec: number | null;
}

export interface JobResult {
  outputSize: number;
  duration: number;
  bitrate: number;
  video: VideoStreamMeta | null;
  audio: AudioStreamMeta | null;
  reductionPercent: number;
  segmentReductionPercent?: number;
  bitrateChangePercent?: number | null;
  streamUrl: string;
  downloadUrl: string;
  metrics?: QualityMetrics | null;
}

export interface JobRecord {
  id: string;
  mediaId: string;
  filename: string;
  outputFilename: string;
  options: CompressOptions;
  encoderInfo?: ResolvedEncoderInfo | null;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  queuePosition: number;
  progress: JobProgress;
  result: JobResult | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface JobQueueConfig {
  maxConcurrent: number;
  runningCount: number;
  queuedCount: number;
  cpuCount: number;
}

export interface FrameABPreview {
  originalUrl: string;
  compressedUrl: string;
  timestamp: number;
}
