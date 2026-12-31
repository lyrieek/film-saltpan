import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

export const FFMPEG_BIN = ffmpegStatic && existsSync(ffmpegStatic) ? ffmpegStatic : 'ffmpeg';
export const FFPROBE_BIN =
  ffprobeStatic?.path && existsSync(ffprobeStatic.path) ? ffprobeStatic.path : 'ffprobe';

function execFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed (${code}): ${stderr}`));
    });
  });
}

/**
 * Run ffprobe on a media file and return normalized metadata.
 */
export function probeMedia(filePath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ];
    const proc = spawn(FFPROBE_BIN, args);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', async (code) => {
      if (code !== 0) {
        return reject(new Error(`ffprobe exited with code ${code}: ${stderr}`));
      }
      try {
        const raw = JSON.parse(stdout);
        const format = raw.format || {};
        const streams = Array.isArray(raw.streams) ? raw.streams : [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');
        const fileStat = await stat(filePath).catch(() => null);

        let fps = 0;
        if (vStream?.avg_frame_rate && vStream.avg_frame_rate !== '0/0') {
          const [num, den] = vStream.avg_frame_rate.split('/').map(Number);
          if (den) fps = Math.round((num / den) * 100) / 100;
        }

        const duration = Number(format.duration) || Number(vStream?.duration) || 0;
        const size = Number(format.size) || fileStat?.size || 0;
        const bitrate =
          Number(format.bit_rate) || (duration > 0 ? Math.round((size * 8) / duration) : 0);

        resolve({
          duration,
          size,
          bitrate,
          formatName: format.format_long_name || format.format_name || 'Unknown',
          video: vStream
            ? {
                codec: vStream.codec_name,
                width: Number(vStream.width) || 0,
                height: Number(vStream.height) || 0,
                fps,
                pixelFormat: vStream.pix_fmt || '',
                bitrate: Number(vStream.bit_rate) || 0,
                colorRange: vStream.color_range || '',
                colorSpace: vStream.color_space || '',
                colorTransfer: vStream.color_transfer || '',
                colorPrimaries: vStream.color_primaries || '',
              }
            : null,
          audio: aStream
            ? {
                codec: aStream.codec_name,
                sampleRate: Number(aStream.sample_rate) || 0,
                channels: Number(aStream.channels) || 0,
                bitrate: Number(aStream.bit_rate) || 0,
              }
            : null,
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

/**
 * Check whether probed metadata represents a valid, decodable video stream.
 */
export function isValidVideoMeta(meta) {
  return Boolean(
    meta?.video &&
      meta.video.width > 0 &&
      meta.video.height > 0 &&
      meta.duration > 0
  );
}

/**
 * Attempt a fast, lossless container/header repair via FFmpeg remuxing
 * (regenerating PTS/DTS and discarding corrupted packets).
 */
export async function repairMediaContainer(inputPath, outDir, ext = '.mp4') {
  const lowerExt = ext.toLowerCase();
  const targetExt = ['.mp4', '.mkv', '.mov', '.webm'].includes(lowerExt) ? lowerExt : '.mkv';
  const repairedPath = join(outDir, `repaired${targetExt}`);

  const args = [
    '-y',
    '-v',
    'error',
    '-fflags',
    '+genpts+igndts+discardcorrupt',
    '-err_detect',
    'ignore_err',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-c',
    'copy',
  ];
  if (targetExt === '.mp4' || targetExt === '.mov') {
    args.push('-movflags', '+faststart');
  }
  args.push(repairedPath);

  try {
    await execFfmpeg(args);
    const meta = await probeMedia(repairedPath);
    if (!isValidVideoMeta(meta)) {
      await rm(repairedPath, { force: true }).catch(() => {});
      return null;
    }
    return { repairedPath, ext: targetExt, meta };
  } catch {
    await rm(repairedPath, { force: true }).catch(() => {});
    return null;
  }
}

/**
 * Translate raw FFmpeg / FFprobe errors into clear, user-friendly messages.
 */
export function formatMediaError(err, meta = null, fileSize = 0) {
  const raw = String(err?.message || err || '');

  if (fileSize === 0) {
    return '上传的文件为空（0 字节），无法解析视频。';
  }

  if (meta && !meta.video && meta.audio) {
    return '该文件仅包含音频流，不包含有效的视频画面。';
  }

  if (
    /nothing was written into output file|received no packets|0 frames/i.test(raw) ||
    (meta?.video && (meta.video.width === 0 || meta.video.height === 0 || meta.duration === 0))
  ) {
    if (fileSize < 1024) {
      return '文件内容无效或体积过小，未检测到任何有效视频帧（文件可能已损坏或并非真实视频）。';
    }
    return '视频数据已损坏，未检测到任何有效视频帧，无法解码播放。';
  }

  if (
    /moov atom not found|ebml header parsing failed|header damaged|cannot determine format|invalid data found when processing input/i.test(
      raw
    )
  ) {
    return '无法识别的视频格式或文件头已损坏（已尝试自动修复但未成功），请检查文件是否完整。';
  }

  if (/decoder .* not found|unsupported codec|decode error rate|operation not permitted/i.test(raw)) {
    return '视频编码格式不受支持或码流严重损坏，无法解码画面。';
  }

  if (meta && !meta.video && !meta.audio) {
    return '文件内容无效，未检测到任何视频或音频流。';
  }

  return '视频解析失败，文件可能已损坏、不完整或格式不受支持。';
}

/**
 * Fast keyframe-seeked sprite sheet generation suitable for 2GB-10GB+ videos.
 * Uses `-ss` before `-i` so FFmpeg jumps directly to keyframes instead of decoding every frame.
 */
export async function generateSpriteSheet(filePath, outDir, meta) {
  const duration = Math.max(meta.duration || 1, 0.5);
  const targetCount = Math.min(14, Math.max(6, Math.ceil(duration * 0.5)));
  const cols = Math.min(7, targetCount);
  const rows = Math.ceil(targetCount / cols);
  const frameWidth = 160;
  const vW = meta.video?.width || 16;
  const vH = meta.video?.height || 9;
  const frameHeight = Math.max(2, Math.round((frameWidth * vH) / vW / 2) * 2);

  const thumbsDir = join(outDir, 'thumbs');
  await mkdir(thumbsDir, { recursive: true });
  const spritePath = join(outDir, 'sprite.jpg');

  const interval = duration / targetCount;
  const scaleVf = `scale=${frameWidth}:${frameHeight}:force_original_aspect_ratio=decrease,pad=${frameWidth}:${frameHeight}:(ow-iw)/2:(oh-ih)/2:color=0b0e14`;

  // Extract frames in bounded parallel batches of 6 using fast keyframe-only seek
  const concurrency = 6;
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < targetCount) {
      const idx = nextIdx++;
      const ts = Math.min(duration - 0.05, Math.max(0, (idx + 0.5) * interval)).toFixed(3);
      const outThumb = join(thumbsDir, `t_${String(idx).padStart(3, '0')}.jpg`);
      await execFfmpeg([
        '-y',
        '-v',
        'error',
        '-noaccurate_seek',
        '-ss',
        ts,
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        scaleVf,
        '-q:v',
        '6',
        outThumb,
      ]);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targetCount) }, worker));

  // Stitch individual thumbnails into a single sprite sheet
  await execFfmpeg([
    '-y',
    '-v',
    'error',
    '-i',
    join(thumbsDir, 't_%03d.jpg'),
    '-vf',
    `tile=${cols}x${rows}`,
    '-frames:v',
    '1',
    '-q:v',
    '5',
    spritePath,
  ]);

  await rm(thumbsDir, { recursive: true, force: true }).catch(() => {});

  return {
    spritePath,
    cols,
    rows,
    count: targetCount,
    frameWidth,
    frameHeight,
    interval,
  };
}

/**
 * Constant-memory streaming audio waveform extraction.
 * Aggregates PCM s16le peaks into a fixed Float32Array on the fly (never buffers full audio in RAM).
 */
export async function extractWaveform(filePath, hasAudio, durationSec = 0, samples = 1200) {
  if (!hasAudio) {
    return { hasAudio: false, peaks: [] };
  }

  const sampleRate = 8000;
  const estimatedTotalSamples = Math.max(samples, Math.ceil(Math.max(1, durationSec) * sampleRate));
  const bucketSize = Math.max(1, Math.floor(estimatedTotalSamples / samples));

  return new Promise((resolve) => {
    const args = [
      '-v',
      'error',
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      's16le',
      'pipe:1',
    ];
    const proc = spawn(FFMPEG_BIN, args);
    const bucketPeaks = new Float32Array(samples);
    let globalMax = 1;
    let sampleIndex = 0;
    let leftoverByte = null;

    proc.stdout.on('data', (chunk) => {
      let buf = chunk;
      if (leftoverByte !== null) {
        buf = Buffer.concat([Buffer.from([leftoverByte]), chunk]);
        leftoverByte = null;
      }
      if (buf.length % 2 === 1) {
        leftoverByte = buf[buf.length - 1];
        buf = buf.subarray(0, buf.length - 1);
      }

      for (let offset = 0; offset + 1 < buf.length; offset += 2) {
        const val = Math.abs(buf.readInt16LE(offset));
        const bucketIdx = Math.min(samples - 1, Math.floor(sampleIndex / bucketSize));
        if (val > bucketPeaks[bucketIdx]) {
          bucketPeaks[bucketIdx] = val;
        }
        if (val > globalMax) {
          globalMax = val;
        }
        sampleIndex++;
      }
    });

    proc.on('error', () => resolve({ hasAudio: false, peaks: [] }));
    proc.on('close', (code) => {
      if (code !== 0 || sampleIndex === 0) {
        return resolve({ hasAudio: false, peaks: [] });
      }
      const peaks = Array.from(bucketPeaks, (p) => Math.round((p / globalMax) * 1000) / 1000);
      resolve({ hasAudio: true, peaks });
    });
  });
}

const AV1_CPU_USED = {
  ultrafast: '8',
  fast: '6',
  medium: '5',
  slow: '3',
};

const SVT_AV1_PRESET = {
  ultrafast: '10',
  fast: '8',
  medium: '6',
  slow: '4',
};

const NVENC_PRESET = {
  ultrafast: 'p1',
  fast: 'p3',
  medium: 'p4',
  slow: 'p6',
};

const QSV_PRESET = {
  ultrafast: 'veryfast',
  fast: 'faster',
  medium: 'medium',
  slow: 'slow',
};

const AMF_QUALITY = {
  ultrafast: 'speed',
  fast: 'speed',
  medium: 'balanced',
  slow: 'quality',
};

const HW_ENCODER_CANDIDATES = {
  h264: [
    { encoder: 'h264_nvenc', vendor: 'nvenc', label: 'NVIDIA NVENC' },
    { encoder: 'h264_qsv', vendor: 'qsv', label: 'Intel QSV' },
    { encoder: 'h264_amf', vendor: 'amf', label: 'AMD AMF' },
    { encoder: 'h264_videotoolbox', vendor: 'videotoolbox', label: 'Apple VideoToolbox' },
  ],
  h265: [
    { encoder: 'hevc_nvenc', vendor: 'nvenc', label: 'NVIDIA NVENC' },
    { encoder: 'hevc_qsv', vendor: 'qsv', label: 'Intel QSV' },
    { encoder: 'hevc_amf', vendor: 'amf', label: 'AMD AMF' },
    { encoder: 'hevc_videotoolbox', vendor: 'videotoolbox', label: 'Apple VideoToolbox' },
  ],
  vp9: [{ encoder: 'vp9_qsv', vendor: 'qsv', label: 'Intel QSV' }],
  av1: [
    { encoder: 'av1_nvenc', vendor: 'nvenc', label: 'NVIDIA NVENC' },
    { encoder: 'av1_qsv', vendor: 'qsv', label: 'Intel QSV' },
    { encoder: 'av1_amf', vendor: 'amf', label: 'AMD AMF' },
  ],
};

let cachedHwCapabilities = null;
let hwProbePromise = null;

function listCompiledEncoders() {
  return new Promise((resolve) => {
    const proc = spawn(FFMPEG_BIN, ['-hide_banner', '-encoders']);
    let stdout = '';
    proc.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    proc.on('error', () => resolve(new Set()));
    proc.on('close', () => {
      const set = new Set();
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*[VAS\.][F\.][S\.][X\.][B\.][D\.]\s+([a-zA-Z0-9_-]+)/);
        if (m) set.add(m[1]);
      }
      resolve(set);
    });
  });
}

function testHardwareEncoder(encoder, vendor, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const pixFmt = vendor === 'qsv' ? 'nv12' : 'yuv420p';
    const args = [
      '-hide_banner',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=256x256:d=0.04:r=25',
      '-frames:v',
      '1',
      '-pix_fmt',
      pixFmt,
      '-c:v',
      encoder,
      '-f',
      'null',
      '-',
    ];

    const proc = spawn(FFMPEG_BIN, args);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      finish(false);
    }, timeoutMs);

    proc.on('error', () => finish(false));
    proc.on('close', (code) => finish(code === 0));
  });
}

function testNvencBFrames(encoder, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=256x256:d=0.12:r=25',
      '-frames:v',
      '3',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      encoder,
      '-bf',
      '2',
      '-f',
      'null',
      '-',
    ];

    const proc = spawn(FFMPEG_BIN, args);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      finish(false);
    }, timeoutMs);

    proc.on('error', () => finish(false));
    proc.on('close', (code) => finish(code === 0));
  });
}

/**
 * Probe available GPU hardware encoders on this machine via real 1-frame test encodes.
 * For NVENC encoders, also probes B-frame support (older Pascal GPUs lack HEVC B-frames,
 * which significantly increases output bitrate at the same CQ value).
 * Cached for the lifetime of the server process.
 */
export async function probeHardwareEncoders({ force = false } = {}) {
  if (!force && cachedHwCapabilities) return cachedHwCapabilities;
  if (!force && hwProbePromise) return hwProbePromise;

  hwProbePromise = (async () => {
    const compiled = await listCompiledEncoders();
    const softwareAv1Encoder = compiled.has('libsvtav1') ? 'libsvtav1' : 'libaom-av1';

    const probeTasks = [];
    for (const [codec, candidates] of Object.entries(HW_ENCODER_CANDIDATES)) {
      for (const cand of candidates) {
        if (compiled.has(cand.encoder)) {
          probeTasks.push(
            testHardwareEncoder(cand.encoder, cand.vendor).then(async (ok) => {
              let supportsBFrames = null;
              if (ok && cand.vendor === 'nvenc' && (codec === 'h264' || codec === 'h265')) {
                supportsBFrames = await testNvencBFrames(cand.encoder);
              }
              return {
                codec,
                ...cand,
                ok,
                supportsBFrames,
              };
            })
          );
        }
      }
    }

    const results = await Promise.all(probeTasks);
    const codecs = {
      h264: { available: [], recommended: null },
      h265: { available: [], recommended: null },
      vp9: { available: [], recommended: null },
      av1: { available: [], recommended: null },
    };

    for (const [codec, candidates] of Object.entries(HW_ENCODER_CANDIDATES)) {
      const working = candidates
        .map((cand) =>
          results.find((r) => r.codec === codec && r.encoder === cand.encoder && r.ok)
        )
        .filter(Boolean)
        .map((r) => ({
          encoder: r.encoder,
          vendor: r.vendor,
          label: r.label,
          supportsBFrames: r.supportsBFrames,
        }));
      codecs[codec] = {
        available: working,
        recommended: working[0]?.encoder || null,
      };
    }

    const hasAnyHardware = Object.values(codecs).some((c) => c.available.length > 0);
    cachedHwCapabilities = {
      probedAt: Date.now(),
      hasAnyHardware,
      softwareAv1Encoder,
      codecs,
    };
    return cachedHwCapabilities;
  })().finally(() => {
    hwProbePromise = null;
  });

  return hwProbePromise;
}

export function getCachedHardwareCapabilities() {
  return cachedHwCapabilities;
}

/**
 * Resolve the effective FFmpeg video encoder for a given codec and hardware acceleration preference.
 */
export function resolveEffectiveEncoder(codec = 'h264', hwAccel = false, preferredHwEncoder = null, capabilities = cachedHwCapabilities) {
  const safeCodec = ['h264', 'h265', 'vp9', 'av1'].includes(codec) ? codec : 'h264';
  const swAv1 = capabilities?.softwareAv1Encoder || 'libaom-av1';

  if (hwAccel && capabilities?.codecs?.[safeCodec]) {
    const avail = capabilities.codecs[safeCodec].available || [];
    if (avail.length > 0) {
      const matched =
        (preferredHwEncoder && avail.find((a) => a.encoder === preferredHwEncoder)) || avail[0];
      return {
        encoder: matched.encoder,
        isHardware: true,
        vendor: matched.vendor,
        label: matched.label,
      };
    }
  }

  if (safeCodec === 'h265') {
    return { encoder: 'libx265', isHardware: false, vendor: 'cpu', label: 'CPU (x265)' };
  }
  if (safeCodec === 'vp9') {
    return { encoder: 'libvpx-vp9', isHardware: false, vendor: 'cpu', label: 'CPU (VP9)' };
  }
  if (safeCodec === 'av1') {
    return {
      encoder: swAv1,
      isHardware: false,
      vendor: 'cpu',
      label: swAv1 === 'libsvtav1' ? 'CPU (SVT-AV1)' : 'CPU (libaom)',
    };
  }
  return { encoder: 'libx264', isHardware: false, vendor: 'cpu', label: 'CPU (x264)' };
}

const VALID_COLOR_SPACES = new Set(['bt709', 'bt470bg', 'smpte170m', 'fcc', 'bt2020nc', 'bt2020c']);
const VALID_COLOR_PRIMARIES = new Set(['bt709', 'bt470m', 'bt470bg', 'smpte170m', 'smpte240m', 'bt2020']);
const VALID_COLOR_TRANSFERS = new Set([
  'bt709',
  'gamma22',
  'gamma28',
  'smpte170m',
  'smpte240m',
  'iec61966-2-1',
  'bt2020-10',
  'bt2020-12',
  'smpte2084',
  'arib-std-b67',
]);

function mapScaleColorMatrix(colorSpace) {
  if (colorSpace === 'bt709') return 'bt709';
  if (colorSpace === 'bt470bg' || colorSpace === 'smpte170m') return 'bt601';
  if (colorSpace === 'fcc') return 'fcc';
  if (colorSpace === 'bt2020nc' || colorSpace === 'bt2020c') return 'bt2020';
  return null;
}

/**
 * Resolve consistent output color range & VUI color metadata to prevent lifted blacks (tv/pc mismatch)
 * and BT.709/BT.601 color shifts across NVENC, QSV, AMF, x264, x265, VP9, and AV1.
 */
function resolveColorConfig(videoMeta = null) {
  const pixFmt = String(videoMeta?.pixelFormat || '').toLowerCase();
  const rawRange = String(videoMeta?.colorRange || '').toLowerCase();
  const isFullRange = rawRange === 'pc' || rawRange === 'jpeg' || pixFmt.startsWith('yuvj');

  const isHd = (Number(videoMeta?.width) || 0) >= 1280 || (Number(videoMeta?.height) || 0) >= 720;
  const rawSpace = String(videoMeta?.colorSpace || '').toLowerCase();
  const rawPrimaries = String(videoMeta?.colorPrimaries || '').toLowerCase();
  const rawTransfer = String(videoMeta?.colorTransfer || '').toLowerCase();

  const colorSpace = VALID_COLOR_SPACES.has(rawSpace) ? rawSpace : isHd ? 'bt709' : null;
  const colorPrimaries = VALID_COLOR_PRIMARIES.has(rawPrimaries)
    ? rawPrimaries
    : colorSpace === 'bt709'
      ? 'bt709'
      : null;
  const colorTransfer = VALID_COLOR_TRANSFERS.has(rawTransfer)
    ? rawTransfer
    : colorSpace === 'bt709'
      ? 'bt709'
      : null;

  const scaleMatrix = mapScaleColorMatrix(colorSpace);
  const scaleOpts = [];
  if (scaleMatrix) {
    scaleOpts.push(`in_color_matrix=${scaleMatrix}`, `out_color_matrix=${scaleMatrix}`);
  }
  scaleOpts.push(`in_range=${isFullRange ? 'pc' : 'tv'}`, 'out_range=tv');

  const outputArgs = ['-color_range', 'tv'];
  if (colorSpace) outputArgs.push('-colorspace', colorSpace);
  if (colorPrimaries) outputArgs.push('-color_primaries', colorPrimaries);
  if (colorTransfer) outputArgs.push('-color_trc', colorTransfer);

  return {
    isFullRange,
    needsRangeNormalization: isFullRange,
    scaleColorOpts: scaleOpts.join(':'),
    outputArgs,
  };
}

function appendVideoCodecArgs(
  args,
  codec,
  crf,
  preset,
  { forPreview = false, resolvedEncoder = null, videoMeta = null } = {}
) {
  const eff = resolvedEncoder || resolveEffectiveEncoder(codec, false);
  const colorCfg = resolveColorConfig(videoMeta);

  if (eff.isHardware) {
    const enc = eff.encoder;
    if (eff.vendor === 'nvenc') {
      const nvPreset = forPreview ? 'p2' : NVENC_PRESET[preset] || 'p4';
      args.push('-c:v', enc, '-rc', 'vbr', '-cq', String(crf), '-b:v', '0', '-preset', nvPreset);
      if (codec === 'h264') {
        args.push('-profile:v', 'high');
      }
      if (!forPreview && (codec === 'h264' || codec === 'h265')) {
        args.push('-spatial-aq', '1');
      }
      if (codec === 'h265' && !forPreview) args.push('-tag:v', 'hvc1');
      args.push('-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
      return;
    }
    if (eff.vendor === 'qsv') {
      const qsvPreset = forPreview ? 'veryfast' : QSV_PRESET[preset] || 'medium';
      args.push('-c:v', enc, '-global_quality', String(crf), '-preset', qsvPreset);
      if (codec === 'h265' && !forPreview) args.push('-tag:v', 'hvc1');
      args.push('-pix_fmt', 'nv12', ...colorCfg.outputArgs);
      return;
    }
    if (eff.vendor === 'amf') {
      const amfQuality = forPreview ? 'speed' : AMF_QUALITY[preset] || 'balanced';
      args.push(
        '-c:v',
        enc,
        '-rc',
        'cqp',
        '-qp_i',
        String(crf),
        '-qp_p',
        String(crf),
        '-quality',
        amfQuality
      );
      if (codec === 'h265' && !forPreview) args.push('-tag:v', 'hvc1');
      args.push('-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
      return;
    }
    if (eff.vendor === 'videotoolbox') {
      // VideoToolbox uses -q:v 1..100 (higher = better quality), map CRF 14..36 inversely
      const vtQ = Math.round(Math.max(25, Math.min(90, 100 - (crf - 10) * 2.5)));
      args.push('-c:v', enc, '-q:v', String(vtQ));
      if (codec === 'h265' && !forPreview) args.push('-tag:v', 'hvc1');
      args.push('-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
      return;
    }
  }

  if (codec === 'h265') {
    args.push('-c:v', 'libx265', '-crf', String(crf), '-preset', preset);
    if (!forPreview) args.push('-tag:v', 'hvc1');
    args.push('-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
  } else if (codec === 'vp9') {
    args.push(
      '-c:v',
      'libvpx-vp9',
      '-crf',
      String(crf),
      '-b:v',
      '0',
      '-deadline',
      'good',
      '-cpu-used',
      forPreview ? '4' : '2',
      '-row-mt',
      '1',
      '-pix_fmt',
      'yuv420p',
      ...colorCfg.outputArgs
    );
  } else if (codec === 'av1') {
    if (eff.encoder === 'libsvtav1') {
      const svtPreset = forPreview ? '8' : SVT_AV1_PRESET[preset] || '6';
      args.push('-c:v', 'libsvtav1', '-crf', String(crf), '-preset', svtPreset, '-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
    } else {
      const cpuUsed = forPreview ? '6' : AV1_CPU_USED[preset] || '5';
      args.push(
        '-c:v',
        'libaom-av1',
        '-crf',
        String(crf),
        '-b:v',
        '0',
        '-cpu-used',
        cpuUsed,
        '-row-mt',
        '1',
        '-pix_fmt',
        'yuv420p',
        ...colorCfg.outputArgs
      );
    }
  } else {
    args.push('-c:v', 'libx264', '-crf', String(crf), '-preset', preset, '-pix_fmt', 'yuv420p', ...colorCfg.outputArgs);
  }
}

function clampEven(val, min, max) {
  const clamped = Math.max(min, Math.min(max, Math.round(val)));
  return Math.max(min, Math.floor(clamped / 2) * 2);
}

function normalizeHexColor(color) {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color.trim())) {
    return `0x${color.trim().slice(1)}`;
  }
  return '0x000000';
}

/**
 * Compute FFmpeg crop filter string (e.g. "crop=1280:720:0:180") if a non-full-frame crop is configured.
 */
export function buildCropFilter(options = {}, videoMeta = null) {
  const srcW = Number(videoMeta?.width) || 0;
  const srcH = Number(videoMeta?.height) || 0;
  if (srcW < 8 || srcH < 8 || !options?.crop) return null;

  const c = options.crop;
  const nx = Math.max(0, Math.min(0.98, Number(c.x) || 0));
  const ny = Math.max(0, Math.min(0.98, Number(c.y) || 0));
  const nw = Math.max(0.02, Math.min(1 - nx, Number(c.w) || 1));
  const nh = Math.max(0.02, Math.min(1 - ny, Number(c.h) || 1));
  const isFullFrame = nx <= 0.002 && ny <= 0.002 && nw >= 0.996 && nh >= 0.996;
  if (isFullFrame) return null;

  const cx = clampEven(nx * srcW, 0, srcW - 2);
  const cy = clampEven(ny * srcH, 0, srcH - 2);
  const cw = clampEven(nw * srcW, 2, srcW - cx);
  const ch = clampEven(nh * srcH, 2, srcH - cy);
  if (cw >= 2 && ch >= 2 && (cw < srcW || ch < srcH)) {
    return `crop=${cw}:${ch}:${cx}:${cy}`;
  }
  return null;
}

/**
 * Check whether the current compress options can run in lossless stream-copy mode (-c copy).
 * Eligible only when no video filters (crop/masks/scale/fps/speed/reverse) are active.
 */
export function isLosslessCopyEligible(options = {}, videoMeta = null) {
  if (buildCropFilter(options, videoMeta)) return false;
  if (Array.isArray(options.masks) && options.masks.some((m) => m && m.enabled !== false && (Number(m.w) || 0) > 0.002 && (Number(m.h) || 0) > 0.002)) {
    return false;
  }
  if (options.resolution && options.resolution !== 'original') return false;
  if (options.fps && options.fps !== 'original') return false;
  const rawSpeed = Number(options.speed);
  const speed = Number.isFinite(rawSpeed) && rawSpeed !== 0 ? rawSpeed : 1;
  if (Math.abs(speed - 1) > 0.001) return false;
  return true;
}

/**
 * Build FFmpeg video filter arguments (-vf or -filter_complex) for masks, crop, scale, reverse, speed, and fps.
 */
export function buildVideoFilterArgs(options = {}, videoMeta = null, config = {}) {
  const {
    clipStartTime = 0,
    trimDuration = 0,
    singleFrameTimestamp = null,
    includeTemporal = true,
  } = config;

  const srcW = Number(videoMeta?.width) || 0;
  const srcH = Number(videoMeta?.height) || 0;
  const isSingleFrame = singleFrameTimestamp !== null && singleFrameTimestamp !== undefined;

  const activeMasks = [];
  if (srcW >= 8 && srcH >= 8 && Array.isArray(options.masks)) {
    for (const m of options.masks) {
      if (!m || m.enabled === false) continue;
      const nw = Number(m.w) || 0;
      const nh = Number(m.h) || 0;
      if (nw <= 0.002 || nh <= 0.002) continue;

      let enableExpr = null;
      if (m.timeRangeEnabled) {
        const mStart = Number(m.startTime) || 0;
        const mEnd = Number(m.endTime) || 0;
        if (mEnd <= mStart) continue;

        if (isSingleFrame) {
          if (singleFrameTimestamp < mStart || singleFrameTimestamp > mEnd) continue;
        } else {
          const relStart = Math.max(0, mStart - clipStartTime);
          const relEnd = trimDuration > 0 ? Math.min(trimDuration, mEnd - clipStartTime) : Math.max(0, mEnd - clipStartTime);
          if (relEnd <= relStart + 0.01) continue;
          enableExpr = `between(t,${relStart.toFixed(3)},${relEnd.toFixed(3)})`;
        }
      }

      const style = ['blur', 'mosaic', 'solid', 'delogo'].includes(m.style) ? m.style : 'blur';
      const minPad = style === 'delogo' ? 1 : 0;
      const mx = Math.max(minPad, Math.min(srcW - 4 - minPad, Math.round((Number(m.x) || 0) * srcW)));
      const my = Math.max(minPad, Math.min(srcH - 4 - minPad, Math.round((Number(m.y) || 0) * srcH)));
      const mw = Math.max(4, Math.min(srcW - mx - minPad, Math.round(nw * srcW)));
      const mh = Math.max(4, Math.min(srcH - my - minPad, Math.round(nh * srcH)));

      if (mw < 4 || mh < 4) continue;
      activeMasks.push({
        style,
        mx,
        my,
        mw,
        mh,
        intensity: Number(m.intensity) || (style === 'mosaic' ? 16 : 14),
        color: normalizeHexColor(m.color),
        enableExpr,
      });
    }
  }

  const cropFilter = buildCropFilter(options, videoMeta);

  const colorCfg = resolveColorConfig(videoMeta);
  const tailFilters = [];
  if (cropFilter) tailFilters.push(cropFilter);
  if (options.resolution && options.resolution !== 'original') {
    tailFilters.push(`scale=-2:${Number(options.resolution)}:${colorCfg.scaleColorOpts}`);
  } else if (colorCfg.needsRangeNormalization) {
    tailFilters.push(`scale=iw:ih:${colorCfg.scaleColorOpts}`);
  }
  if (includeTemporal) {
    const rawSpeed = Number(options.speed);
    const speed = Number.isFinite(rawSpeed) && rawSpeed !== 0 ? rawSpeed : 1;
    const isReverse = speed < 0;
    const absSpeed = Math.min(10, Math.max(0.25, Math.abs(speed)));
    if (isReverse) {
      tailFilters.push('reverse');
    }
    if (Math.abs(absSpeed - 1) > 0.001) {
      tailFilters.push(`setpts=(PTS-STARTPTS)/${absSpeed}`);
    }
    if (options.fps && options.fps !== 'original') {
      tailFilters.push(`fps=${Number(options.fps)}`);
    }
  }

  const needsFilterComplex = activeMasks.some((m) => m.style === 'blur' || m.style === 'mosaic');

  if (!needsFilterComplex) {
    const vf = [];
    for (const m of activeMasks) {
      const enableOpt = m.enableExpr ? `:enable='${m.enableExpr}'` : '';
      if (m.style === 'solid') {
        vf.push(`drawbox=x=${m.mx}:y=${m.my}:w=${m.mw}:h=${m.mh}:color=${m.color}@1:t=fill${enableOpt}`);
      } else if (m.style === 'delogo') {
        vf.push(`delogo=x=${m.mx}:y=${m.my}:w=${m.mw}:h=${m.mh}${enableOpt}`);
      }
    }
    vf.push(...tailFilters);
    if (vf.length === 0) return null;
    return {
      useFilterComplex: false,
      filterFlag: '-vf',
      filterValue: vf.join(','),
      videoMapLabel: null,
    };
  }

  const chains = [];
  let cur = '0:v';
  activeMasks.forEach((m, idx) => {
    const next = `v_m${idx}`;
    const enableOpt = m.enableExpr ? `:enable='${m.enableExpr}'` : '';
    if (m.style === 'solid') {
      chains.push(`[${cur}]drawbox=x=${m.mx}:y=${m.my}:w=${m.mw}:h=${m.mh}:color=${m.color}@1:t=fill${enableOpt}[${next}]`);
    } else if (m.style === 'delogo') {
      chains.push(`[${cur}]delogo=x=${m.mx}:y=${m.my}:w=${m.mw}:h=${m.mh}${enableOpt}[${next}]`);
    } else if (m.style === 'blur') {
      const maxR = Math.max(1, Math.floor(Math.min(m.mw, m.mh) / 2) - 1);
      const lr = Math.max(1, Math.min(Math.round(m.intensity), maxR));
      const base = `b_base_${idx}`;
      const tmp = `b_tmp_${idx}`;
      const fx = `b_fx_${idx}`;
      chains.push(`[${cur}]split=2[${base}][${tmp}]`);
      chains.push(`[${tmp}]crop=${m.mw}:${m.mh}:${m.mx}:${m.my},boxblur=${lr}:1[${fx}]`);
      chains.push(`[${base}][${fx}]overlay=${m.mx}:${m.my}${enableOpt}[${next}]`);
    } else if (m.style === 'mosaic') {
      const blk = Math.max(4, Math.min(64, Math.round(m.intensity)));
      const dw = Math.max(1, Math.round(m.mw / blk));
      const dh = Math.max(1, Math.round(m.mh / blk));
      const base = `p_base_${idx}`;
      const tmp = `p_tmp_${idx}`;
      const fx = `p_fx_${idx}`;
      chains.push(`[${cur}]split=2[${base}][${tmp}]`);
      chains.push(`[${tmp}]crop=${m.mw}:${m.mh}:${m.mx}:${m.my},scale=${dw}:${dh}:flags=neighbor,scale=${m.mw}:${m.mh}:flags=neighbor[${fx}]`);
      chains.push(`[${base}][${fx}]overlay=${m.mx}:${m.my}${enableOpt}[${next}]`);
    }
    cur = next;
  });

  if (tailFilters.length > 0) {
    chains.push(`[${cur}]${tailFilters.join(',')}[vout]`);
    cur = 'vout';
  }

  return {
    useFilterComplex: true,
    filterFlag: '-filter_complex',
    filterValue: chains.join(';'),
    videoMapLabel: `[${cur}]`,
  };
}

/**
 * Sample frames across the video with FFmpeg cropdetect to locate black bars.
 */
export async function detectBlackBars(filePath, duration, videoMeta) {
  const srcW = Number(videoMeta?.width) || 0;
  const srcH = Number(videoMeta?.height) || 0;
  if (srcW < 16 || srcH < 16) {
    throw new Error('Invalid video dimensions for crop detection');
  }

  const safeDur = Math.max(0.5, Number(duration) || 1);
  const sampleRatios = safeDur > 3 ? [0.15, 0.5, 0.85] : [0.25, 0.75];
  const detected = [];

  for (const r of sampleRatios) {
    const ts = Math.max(0, Math.min(safeDur - 0.1, safeDur * r)).toFixed(3);
    const args = [
      '-v',
      'info',
      '-ss',
      ts,
      '-i',
      filePath,
      '-frames:v',
      '6',
      '-vf',
      'cropdetect=24:2:0',
      '-f',
      'null',
      '-',
    ];
    const stderr = await new Promise((resolve) => {
      const proc = spawn(FFMPEG_BIN, args);
      let errOut = '';
      proc.stderr.on('data', (d) => {
        errOut += d.toString();
      });
      proc.on('error', () => resolve(''));
      proc.on('close', () => resolve(errOut));
    });

    const matches = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
    if (matches.length > 0) {
      const last = matches[matches.length - 1];
      const w = Number(last[1]);
      const h = Number(last[2]);
      const x = Number(last[3]);
      const y = Number(last[4]);
      if (w >= 16 && h >= 16 && w <= srcW && h <= srcH) {
        detected.push({ x, y, w, h });
      }
    }
  }

  if (detected.length === 0) {
    return { found: false, crop: { x: 0, y: 0, w: 1, h: 1 } };
  }

  // Use union bounding box so brighter scenes aren't accidentally clipped
  const minX = Math.min(...detected.map((d) => d.x));
  const minY = Math.min(...detected.map((d) => d.y));
  const maxRight = Math.max(...detected.map((d) => d.x + d.w));
  const maxBottom = Math.max(...detected.map((d) => d.y + d.h));

  const cx = clampEven(minX, 0, srcW - 2);
  const cy = clampEven(minY, 0, srcH - 2);
  const cw = clampEven(maxRight - cx, 2, srcW - cx);
  const ch = clampEven(maxBottom - cy, 2, srcH - cy);

  const hasBlackBars = cw < srcW - 4 || ch < srcH - 4;
  return {
    found: hasBlackBars,
    crop: {
      x: cx / srcW,
      y: cy / srcH,
      w: cw / srcW,
      h: ch / srcH,
    },
    pixels: { x: cx, y: cy, w: cw, h: ch },
  };
}

/**
 * Generate an instant single-frame A/B preview at a specific timestamp.
 * Automatically aligns A's viewport to the same crop region as B so split-screen comparison stays pixel-aligned.
 */
export async function generateFramePreview(filePath, outDir, timestamp, options, videoMeta = null) {
  const originalFrame = join(outDir, 'preview_a.png');
  const compressedFrame = join(outDir, 'preview_b.png');
  const tsNum = Math.max(0, Number(timestamp) || 0);
  const ts = tsNum.toFixed(3);

  const cropFilter = buildCropFilter(options, videoMeta);
  const origArgs = ['-y', '-v', 'error', '-ss', ts, '-i', filePath, '-frames:v', '1'];
  if (cropFilter) {
    origArgs.push('-vf', cropFilter);
  }
  origArgs.push(originalFrame);
  await execFfmpeg(origArgs);

  // If lossless copy is active and eligible, B is visually identical to A
  if (options.losslessCopy && isLosslessCopyEligible(options, videoMeta)) {
    await execFfmpeg(['-y', '-v', 'error', '-i', originalFrame, '-frames:v', '1', compressedFrame]);
    return { originalFrame, compressedFrame };
  }

  const codec = options.codec || 'h264';
  const tempExt = codec === 'vp9' ? '.webm' : '.mp4';
  const tempClip = join(outDir, `preview_b_tmp${tempExt}`);
  const clipArgs = ['-y', '-v', 'error', '-ss', ts, '-i', filePath, '-frames:v', '1'];

  const filterGraph = buildVideoFilterArgs(options, videoMeta, {
    singleFrameTimestamp: tsNum,
    includeTemporal: false,
  });
  if (filterGraph) {
    clipArgs.push(filterGraph.filterFlag, filterGraph.filterValue);
    if (filterGraph.useFilterComplex && filterGraph.videoMapLabel) {
      clipArgs.push('-map', filterGraph.videoMapLabel);
    }
  }

  const crf = Number(options.crf ?? 23);
  const caps = options.hwAccel ? await probeHardwareEncoders() : getCachedHardwareCapabilities();
  const resolvedEncoder = resolveEffectiveEncoder(codec, Boolean(options.hwAccel), options.hwEncoder || null, caps);

  const runPreviewEncode = async (enc) => {
    const args = [...clipArgs];
    appendVideoCodecArgs(args, codec, crf, options.preset || 'medium', {
      forPreview: true,
      resolvedEncoder: enc,
      videoMeta,
    });
    args.push('-an', tempClip);
    await execFfmpeg(args);
  };

  try {
    await runPreviewEncode(resolvedEncoder);
  } catch (err) {
    if (resolvedEncoder.isHardware) {
      // Fallback to software encoder for single-frame preview if hardware encode rejects frame dimensions/session
      const swFallback = resolveEffectiveEncoder(codec, false, null, caps);
      await runPreviewEncode(swFallback);
    } else {
      throw err;
    }
  }

  await execFfmpeg(['-y', '-v', 'error', '-i', tempClip, '-frames:v', '1', compressedFrame]);
  await rm(tempClip, { force: true }).catch(() => {});

  return { originalFrame, compressedFrame };
}

function buildAtempoFilters(absSpeed) {
  const filters = [];
  let remaining = absSpeed;
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1.0) > 0.001) {
    filters.push(`atempo=${remaining.toFixed(4)}`);
  }
  return filters;
}

/**
 * Generate a lightweight low-bitrate mono MP3 for reverse audio preview.
 */
export async function generateReverseAudioPreview(filePath, outPath, startTime, endTime, absSpeed = 1) {
  const trimDuration = Math.max(0.1, endTime - startTime);
  const safeSpeed = Math.min(10, Math.max(0.25, absSpeed));
  const af = ['areverse'];
  if (Math.abs(safeSpeed - 1) > 0.001) {
    af.push(...buildAtempoFilters(safeSpeed));
  }

  const args = ['-y', '-v', 'error'];
  if (startTime > 0.01) {
    args.push('-ss', startTime.toFixed(3));
  }
  args.push('-t', trimDuration.toFixed(3), '-i', filePath, '-vn', '-af', af.join(','), '-ac', '1', '-ar', '22050', '-b:a', '48k', '-f', 'mp3', outPath);
  await execFfmpeg(args);
}

/**
 * Spawn FFmpeg compression/trim job with explicit thread budget and structured progress events.
 */
export function runCompressJob({
  inputPath,
  outputPath,
  duration,
  hasAudio = true,
  videoMeta = null,
  options,
  threads,
  onProgress,
  onLog,
  onDone,
  onError,
}) {
  const startTime = Math.max(0, Number(options.startTime) || 0);
  const endTime = Math.min(duration, Number(options.endTime) || duration);
  const trimDuration = Math.max(0.1, endTime - startTime);

  const rawSpeed = Number(options.speed);
  const speed = Number.isFinite(rawSpeed) && rawSpeed !== 0 ? rawSpeed : 1;
  const isReverse = speed < 0;
  const absSpeed = Math.min(10, Math.max(0.25, Math.abs(speed)));
  const expectedOutDuration = Math.max(0.1, trimDuration / absSpeed);

  const args = ['-y'];
  const useLosslessCopy = Boolean(options.losslessCopy) && isLosslessCopyEligible(options, videoMeta);
  const container = options.container || (options.codec === 'vp9' ? 'webm' : 'mp4');

  if (useLosslessCopy) {
    if (startTime > 0.01) {
      args.push('-ss', startTime.toFixed(3));
    }
    args.push('-i', inputPath);
    args.push('-t', trimDuration.toFixed(3));
    args.push('-map', '0:v:0');
    if (options.muteAudio || !hasAudio) {
      args.push('-an');
    } else {
      args.push('-map', '0:a?');
      args.push('-c:a', 'copy');
    }
    args.push('-c:v', 'copy', '-avoid_negative_ts', 'make_zero');
    if (container === 'mp4' || container === 'mov') {
      args.push('-movflags', '+faststart');
    }
    if (onLog) {
      onLog('[Film Saltpan] Mode: Lossless Stream Copy (-c copy) · 极速无损直出（按关键帧对齐切分）');
    }
  } else {
    if (threads && threads > 0) {
      args.push('-threads', String(threads));
    }

    if (startTime > 0.01) {
      args.push('-ss', startTime.toFixed(3));
    }
    args.push('-t', trimDuration.toFixed(3));
    args.push('-i', inputPath);

    const filterGraph = buildVideoFilterArgs(options, videoMeta, {
      clipStartTime: startTime,
      trimDuration,
      includeTemporal: true,
    });
    if (filterGraph) {
      args.push(filterGraph.filterFlag, filterGraph.filterValue);
      if (filterGraph.useFilterComplex && filterGraph.videoMapLabel) {
        args.push('-map', filterGraph.videoMapLabel);
        if (!options.muteAudio && hasAudio) {
          args.push('-map', '0:a?');
        }
      }
    }

    const crf = Number(options.crf ?? 23);
    const preset = options.preset || 'medium';
    const codec = options.codec || 'h264';
    const resolvedEncoder =
      options.resolvedEncoderInfo ||
      resolveEffectiveEncoder(codec, Boolean(options.hwAccel), options.hwEncoder || null);

    appendVideoCodecArgs(args, codec, crf, preset, { resolvedEncoder, videoMeta });
    if (onLog) {
      onLog(
        `[Film Saltpan] Encoder: ${resolvedEncoder.encoder} (${resolvedEncoder.label}) · ${resolvedEncoder.isHardware ? 'GPU 硬件加速' : 'CPU 软件编码'}`
      );
    }

    if (options.muteAudio) {
      args.push('-an');
    } else {
      if (hasAudio) {
        const af = [];
        if (isReverse) {
          af.push('areverse');
        }
        if (Math.abs(absSpeed - 1) > 0.001) {
          af.push(...buildAtempoFilters(absSpeed));
        }
        if (af.length > 0) {
          args.push('-af', af.join(','));
        }
      }
      if (container === 'webm') {
        args.push('-c:a', 'libopus', '-b:a', `${Number(options.audioBitrate) || 128}k`);
      } else {
        args.push('-c:a', 'aac', '-b:a', `${Number(options.audioBitrate) || 128}k`);
      }
    }

    if (container === 'mp4' || container === 'mov') {
      args.push('-movflags', '+faststart');
    }
  }

  args.push('-progress', 'pipe:1', '-nostats', outputPath);

  const proc = spawn(FFMPEG_BIN, args);
  let progressBuffer = '';
  let currentBlock = {};
  let lastPercent = 0;

  proc.stdout.on('data', (chunk) => {
    progressBuffer += chunk.toString();
    const lines = progressBuffer.split(/\r?\n/);
    progressBuffer = lines.pop() || '';

    for (const line of lines) {
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      currentBlock[key] = val;

      if (key === 'progress') {
        const outTimeUs = Number(currentBlock.out_time_us) || 0;
        const outTimeSec = outTimeUs / 1_000_000;
        const rawPct = expectedOutDuration > 0 ? (outTimeSec / expectedOutDuration) * 100 : 0;
        const percent =
          val === 'end' ? 100 : Math.min(99.5, Math.max(lastPercent, Math.round(rawPct * 10) / 10));
        lastPercent = percent;

        const speedStr = currentBlock.speed || '0x';
        const speedNum = parseFloat(speedStr.replace('x', '')) || 0;
        const remainingSec =
          speedNum > 0 ? Math.max(0, (expectedOutDuration - outTimeSec) / speedNum) : null;

        onProgress({
          percent,
          fps: Number(currentBlock.fps) || 0,
          speed: speedStr,
          bitrate: currentBlock.bitrate || 'N/A',
          outTimeSec: Math.round(outTimeSec * 100) / 100,
          totalSize: Number(currentBlock.total_size) || 0,
          etaSec: remainingSec !== null ? Math.round(remainingSec) : null,
        });
        currentBlock = {};
      }
    }
  });

  let stderrTail = '';
  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-4000);
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) onLog(trimmed);
    }
  });

  proc.on('error', (err) => onError(err));
  proc.on('close', (code, signal) => {
    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      return;
    }
    if (code === 0) {
      onDone();
    } else {
      onError(new Error(`FFmpeg exited with code ${code}: ${stderrTail.slice(-400)}`));
    }
  });

  return proc;
}

// --- Fast Segment Boundary Search (Anytime 1s timeout + low-res gray stream) ---
const SEG_W = 64;
const SEG_H = 36;
const SEG_FRAME_BYTES = SEG_W * SEG_H;
const SEG_DIFF_THRESHOLD = 0.11;
const SEG_SOFT_THRESHOLD = 0.04;
const SEG_CACHE_MAX = 600;
const segmentFrameCache = new Map();

function getCachedGrayFrame(filePath, ts) {
  const key = `${filePath}|${Math.round(ts * 10)}`;
  const hit = segmentFrameCache.get(key);
  if (hit) {
    segmentFrameCache.delete(key);
    segmentFrameCache.set(key, hit);
  }
  return hit || null;
}

function setCachedGrayFrame(filePath, ts, buf) {
  const key = `${filePath}|${Math.round(ts * 10)}`;
  if (segmentFrameCache.has(key)) segmentFrameCache.delete(key);
  segmentFrameCache.set(key, buf);
  if (segmentFrameCache.size > SEG_CACHE_MAX) {
    const oldest = segmentFrameCache.keys().next().value;
    if (oldest !== undefined) segmentFrameCache.delete(oldest);
  }
}

/**
 * Compute normalized visual difference [0..1] between two 64x36 gray frames.
 * Combines 4x4 block-mean difference (anti-shake/noise) with pixel MAD.
 */
function computeGrayFrameDiff(bufA, bufB) {
  if (!bufA || !bufB || bufA.length < SEG_FRAME_BYTES || bufB.length < SEG_FRAME_BYTES) return 0;

  let pixelMadSum = 0;
  const blocksA = new Float64Array(16);
  const blocksB = new Float64Array(16);

  for (let y = 0; y < SEG_H; y++) {
    const by = Math.min(3, (y * 4) / SEG_H | 0);
    const rowOff = y * SEG_W;
    for (let x = 0; x < SEG_W; x++) {
      const bx = Math.min(3, (x * 4) / SEG_W | 0);
      const a = bufA[rowOff + x];
      const b = bufB[rowOff + x];
      pixelMadSum += Math.abs(a - b);
      const bIdx = by * 4 + bx;
      blocksA[bIdx] += a;
      blocksB[bIdx] += b;
    }
  }

  const blockPixels = SEG_FRAME_BYTES / 16;
  let blockMadSum = 0;
  for (let i = 0; i < 16; i++) {
    blockMadSum += Math.abs(blocksA[i] - blocksB[i]) / blockPixels;
  }

  const pixelMad = pixelMadSum / SEG_FRAME_BYTES / 255;
  const blockMad = blockMadSum / 16 / 255;
  return 0.65 * blockMad + 0.35 * pixelMad;
}

function extractGraySingle(filePath, ts, signal) {
  const cached = getCachedGrayFrame(filePath, ts);
  if (cached) return Promise.resolve(cached);
  if (signal?.aborted) return Promise.resolve(null);

  return new Promise((resolve) => {
    const args = [
      '-v', 'error',
      '-ss', Math.max(0, ts).toFixed(3),
      '-i', filePath,
      '-frames:v', '1',
      '-vf', `scale=${SEG_W}:${SEG_H},format=gray`,
      '-f', 'rawvideo',
      'pipe:1',
    ];
    const proc = spawn(FFMPEG_BIN, args);
    const chunks = [];
    let total = 0;

    const onAbort = () => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve(null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
    });
    proc.on('error', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(null);
    });
    proc.on('close', () => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted || total < SEG_FRAME_BYTES) {
        resolve(null);
        return;
      }
      const buf = Buffer.concat(chunks, total).subarray(0, SEG_FRAME_BYTES);
      setCachedGrayFrame(filePath, ts, buf);
      resolve(buf);
    });
  });
}

function extractGrayRange(filePath, startSec, spanSec, fps, signal) {
  if (signal?.aborted || spanSec <= 0.05) return Promise.resolve([]);

  return new Promise((resolve) => {
    const args = [
      '-v', 'error',
      '-ss', Math.max(0, startSec).toFixed(3),
      '-t', spanSec.toFixed(3),
      '-i', filePath,
      '-vf', `fps=${fps},scale=${SEG_W}:${SEG_H},format=gray`,
      '-f', 'rawvideo',
      'pipe:1',
    ];
    const proc = spawn(FFMPEG_BIN, args);
    const chunks = [];
    let total = 0;

    const parseFrames = () => {
      const merged = Buffer.concat(chunks, total);
      const count = Math.floor(merged.length / SEG_FRAME_BYTES);
      const frames = [];
      for (let i = 0; i < count; i++) {
        const t = startSec + i / fps;
        const buf = merged.subarray(i * SEG_FRAME_BYTES, (i + 1) * SEG_FRAME_BYTES);
        setCachedGrayFrame(filePath, t, buf);
        frames.push({ time: t, buf });
      }
      return frames;
    };

    const onAbort = () => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve(parseFrames());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
    });
    proc.on('error', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(parseFrames());
    });
    proc.on('close', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(parseFrames());
    });
  });
}

/**
 * Search forward ('next') or backward ('prev') for a sustained (>1s) visual segment boundary.
 * Uses a 1000ms anytime budget: first secures a baseline candidate, then refines the exact cut.
 */
export async function findSegmentBoundary(
  filePath,
  duration,
  currentTime,
  direction = 'next',
  timeoutMs = 1000
) {
  const safeDuration = Math.max(0.1, Number(duration) || 0.1);
  const startTs = Math.min(safeDuration, Math.max(0, Number(currentTime) || 0));

  if (direction === 'prev' && startTs <= 0.15) {
    return { time: 0, found: false, timedOut: false, reason: 'start_of_video' };
  }
  if (direction === 'next' && startTs >= safeDuration - 0.15) {
    return { time: safeDuration, found: false, timedOut: false, reason: 'end_of_video' };
  }

  const controller = new AbortController();
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let refFrame = await extractGraySingle(filePath, startTs, controller.signal);
    if (!refFrame) {
      return { time: startTs, found: false, timedOut, reason: 'decode_failed' };
    }

    let bestHit = null; // { prevTime, time, diff }
    let softBaseline = null; // { time, diff }

    const isSustained = async (candidateTs, framePool, threshold) => {
      const checkOffset = direction === 'next' ? 1.1 : -1.1;
      const checkTs = Math.min(safeDuration - 0.05, Math.max(0.05, candidateTs + checkOffset));
      if (Math.abs(checkTs - candidateTs) < 0.4) return true;

      let checkFrame = null;
      if (framePool) {
        const nearest = framePool.find((f) => Math.abs(f.time - checkTs) <= 0.35);
        if (nearest) checkFrame = nearest.buf;
      }
      if (!checkFrame) {
        checkFrame = await extractGraySingle(filePath, checkTs, controller.signal);
      }
      if (!checkFrame) return false;
      return computeGrayFrameDiff(refFrame, checkFrame) >= threshold;
    };

    if (direction === 'next') {
      // Phase 1: near stream scan (0.25s..14s ahead at 2 fps)
      const nearStart = Math.min(safeDuration, startTs + 0.25);
      const nearSpan = Math.min(14, safeDuration - nearStart);
      if (nearSpan >= 0.5 && !controller.signal.aborted) {
        const frames = await extractGrayRange(filePath, nearStart, nearSpan, 2, controller.signal);
        let prevTime = startTs;
        for (const f of frames) {
          const diff = computeGrayFrameDiff(refFrame, f.buf);
          if (diff >= SEG_SOFT_THRESHOLD && (!softBaseline || diff > softBaseline.diff)) {
            if (await isSustained(f.time, frames, SEG_SOFT_THRESHOLD)) {
              softBaseline = { time: f.time, diff };
            }
          }
          if (diff >= SEG_DIFF_THRESHOLD) {
            if (await isSustained(f.time, frames, SEG_DIFF_THRESHOLD)) {
              bestHit = { prevTime, time: f.time, diff };
              break;
            }
          }
          prevTime = f.time;
        }
      }

      // Phase 2: far jump scan
      if (!bestHit && !controller.signal.aborted) {
        let cursor = startTs + 15;
        let prevTime = startTs + 14;
        while (cursor < safeDuration && !controller.signal.aborted && Date.now() < deadline - 80) {
          const frame = await extractGraySingle(filePath, cursor, controller.signal);
          if (!frame) break;
          const diff = computeGrayFrameDiff(refFrame, frame);
          if (diff >= SEG_SOFT_THRESHOLD && (!softBaseline || diff > softBaseline.diff)) {
            if (await isSustained(cursor, null, SEG_SOFT_THRESHOLD)) {
              softBaseline = { time: cursor, diff };
            }
          }
          if (diff >= SEG_DIFF_THRESHOLD) {
            if (await isSustained(cursor, null, SEG_DIFF_THRESHOLD)) {
              bestHit = { prevTime, time: cursor, diff };
              break;
            }
          }
          prevTime = cursor;
          const elapsedFromStart = cursor - startTs;
          const step = elapsedFromStart > 120 ? 8 : elapsedFromStart > 45 ? 5 : 3;
          cursor += step;
        }
      }

      // Phase 3: fine refinement within remaining budget
      if (bestHit && Date.now() < deadline - 160 && !controller.signal.aborted) {
        const refineStart = Math.max(startTs, bestHit.prevTime);
        const refineSpan = Math.min(5, bestHit.time + 0.3 - refineStart);
        if (refineSpan > 0.25) {
          const fineFrames = await extractGrayRange(filePath, refineStart, refineSpan, 8, controller.signal);
          for (let i = 0; i < fineFrames.length; i++) {
            const d = computeGrayFrameDiff(refFrame, fineFrames[i].buf);
            if (d >= SEG_DIFF_THRESHOLD * 0.9) {
              const nextOk =
                i + 1 >= fineFrames.length ||
                computeGrayFrameDiff(refFrame, fineFrames[i + 1].buf) >= SEG_DIFF_THRESHOLD * 0.85;
              if (nextOk) {
                bestHit.time = fineFrames[i].time;
                break;
              }
            }
          }
        }
      }

      if (bestHit) {
        return {
          time: Math.min(safeDuration, Math.max(0, Number(bestHit.time.toFixed(2)))),
          found: true,
          timedOut,
          confidence: 'high',
        };
      }
      if (softBaseline) {
        return {
          time: Math.min(safeDuration, Math.max(0, Number(softBaseline.time.toFixed(2)))),
          found: true,
          timedOut,
          confidence: 'soft',
        };
      }
      return {
        time: startTs,
        found: false,
        timedOut,
        reason: timedOut ? 'timeout_no_match' : 'end_of_video',
      };
    }

    // --- Direction: 'prev' ---
    // If playhead is right after a cut (within 1.2s), step into the adjacent previous segment
    // and search for where THAT segment started, so repeated clicks walk backward segment by segment.
    let searchEnd = startTs;
    const probeBack = Math.max(0, startTs - 1.2);
    if (startTs - probeBack >= 0.4 && !controller.signal.aborted) {
      const probeFrame = await extractGraySingle(filePath, probeBack, controller.signal);
      if (probeFrame && computeGrayFrameDiff(refFrame, probeFrame) >= SEG_DIFF_THRESHOLD) {
        refFrame = probeFrame;
        searchEnd = probeBack;
      }
    }

    // Phase 1: near backward stream scan (up to 14s before searchEnd at 2 fps)
    const nearStart = Math.max(0, searchEnd - 14);
    const nearSpan = searchEnd - nearStart;
    if (nearSpan >= 0.5 && !controller.signal.aborted) {
      const frames = await extractGrayRange(filePath, nearStart, nearSpan, 2, controller.signal);
      let nextTime = searchEnd;
      for (let i = frames.length - 1; i >= 0; i--) {
        const f = frames[i];
        const diff = computeGrayFrameDiff(refFrame, f.buf);
        if (diff >= SEG_SOFT_THRESHOLD && (!softBaseline || diff > softBaseline.diff)) {
          if (await isSustained(f.time, frames, SEG_SOFT_THRESHOLD)) {
            softBaseline = { time: nextTime, diff };
          }
        }
        if (diff >= SEG_DIFF_THRESHOLD) {
          if (await isSustained(f.time, frames, SEG_DIFF_THRESHOLD)) {
            bestHit = { prevTime: f.time, time: nextTime, diff };
            break;
          }
        }
        nextTime = f.time;
      }
    }

    // Phase 2: far backward jump scan
    if (!bestHit && !controller.signal.aborted) {
      let cursor = Math.max(0, searchEnd - 15);
      let nextTime = Math.max(0, searchEnd - 14);
      while (cursor >= 0 && !controller.signal.aborted && Date.now() < deadline - 80) {
        const frame = await extractGraySingle(filePath, cursor, controller.signal);
        if (!frame) break;
        const diff = computeGrayFrameDiff(refFrame, frame);
        if (diff >= SEG_SOFT_THRESHOLD && (!softBaseline || diff > softBaseline.diff)) {
          if (await isSustained(cursor, null, SEG_SOFT_THRESHOLD)) {
            softBaseline = { time: nextTime, diff };
          }
        }
        if (diff >= SEG_DIFF_THRESHOLD) {
          if (await isSustained(cursor, null, SEG_DIFF_THRESHOLD)) {
            bestHit = { prevTime: cursor, time: nextTime, diff };
            break;
          }
        }
        if (cursor === 0) break;
        nextTime = cursor;
        const elapsedBack = searchEnd - cursor;
        const step = elapsedBack > 120 ? 8 : elapsedBack > 45 ? 5 : 3;
        cursor = Math.max(0, cursor - step);
      }
    }

    // Phase 3: fine refinement for backward cut
    if (bestHit && Date.now() < deadline - 160 && !controller.signal.aborted) {
      const refineStart = Math.max(0, bestHit.prevTime - 0.2);
      const refineSpan = Math.min(5, bestHit.time + 0.2 - refineStart);
      if (refineSpan > 0.25) {
        const fineFrames = await extractGrayRange(filePath, refineStart, refineSpan, 8, controller.signal);
        for (let i = fineFrames.length - 1; i >= 0; i--) {
          const d = computeGrayFrameDiff(refFrame, fineFrames[i].buf);
          if (d >= SEG_DIFF_THRESHOLD * 0.9) {
            const cutTime = i + 1 < fineFrames.length ? fineFrames[i + 1].time : fineFrames[i].time;
            bestHit.time = cutTime;
            break;
          }
        }
      }
    }

    if (bestHit) {
      return {
        time: Math.min(safeDuration, Math.max(0, Number(bestHit.time.toFixed(2)))),
        found: true,
        timedOut,
        confidence: 'high',
      };
    }
    if (softBaseline) {
      return {
        time: Math.min(safeDuration, Math.max(0, Number(softBaseline.time.toFixed(2)))),
        found: true,
        timedOut,
        confidence: 'soft',
      };
    }
    return {
      time: startTs,
      found: false,
      timedOut,
      reason: timedOut ? 'timeout_no_match' : 'start_of_video',
    };
  } finally {
    clearTimeout(timer);
  }
}

// --- On-demand 15s Precision Zoom Strip with Bounded LRU Cache ---
const ZOOM_STRIP_CACHE_MAX = 32;
const zoomStripCache = new Map(); // key -> Buffer (JPEG)
const zoomStripInFlight = new Map(); // key -> Promise<Buffer>

/**
 * Generate a 10x1 tiled JPEG strip for a precision zoom window.
 * Uses a bounded LRU memory cache (max 32 windows) so memory never grows unboundedly.
 */
export async function generateZoomStrip(filePath, meta, startSec, spanSec = 15, count = 10) {
  const duration = Math.max(0.5, Number(meta?.duration) || 1);
  const safeCount = Math.min(16, Math.max(2, Math.round(count)));
  const safeSpan = Math.min(duration, Math.max(0.5, Number(spanSec) || 15));
  const maxStart = Math.max(0, duration - safeSpan);
  // Quantize start to 0.5s grid for high cache hit rate without drifting
  const quantizedStart = Math.min(maxStart, Math.max(0, Math.round(startSec * 2) / 2));

  const cacheKey = `${filePath}|${quantizedStart.toFixed(1)}|${safeSpan.toFixed(1)}|${safeCount}`;
  const cached = zoomStripCache.get(cacheKey);
  if (cached) {
    zoomStripCache.delete(cacheKey);
    zoomStripCache.set(cacheKey, cached);
    return cached;
  }

  const existingTask = zoomStripInFlight.get(cacheKey);
  if (existingTask) return existingTask;

  const task = (async () => {
    const frameWidth = 160;
    const vW = meta?.video?.width || 16;
    const vH = meta?.video?.height || 9;
    const frameHeight = Math.max(2, Math.round((frameWidth * vH) / vW / 2) * 2);
    const fps = (safeCount / safeSpan).toFixed(4);
    const readSpan = Math.min(duration - quantizedStart, safeSpan + 0.25);

    const buf = await new Promise((resolve, reject) => {
      const args = [
        '-v', 'error',
        '-skip_frame', 'nokey',
        '-ss', quantizedStart.toFixed(3),
        '-t', Math.max(0.2, readSpan).toFixed(3),
        '-i', filePath,
        '-vf', `fps=${fps},scale=${frameWidth}:${frameHeight}:force_original_aspect_ratio=decrease,pad=${frameWidth}:${frameHeight}:(ow-iw)/2:(oh-ih)/2:color=0b0e14,tile=${safeCount}x1`,
        '-frames:v', '1',
        '-q:v', '5',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ];
      const proc = spawn(FFMPEG_BIN, args);
      const chunks = [];
      let total = 0;
      let stderr = '';

      proc.stdout.on('data', (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
      });
      proc.stderr.on('data', (d) => {
        stderr = (stderr + d.toString()).slice(-1000);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0 && total > 0) {
          resolve(Buffer.concat(chunks, total));
        } else {
          reject(new Error(`Zoom strip FFmpeg failed (${code}): ${stderr}`));
        }
      });
    });

    if (zoomStripCache.has(cacheKey)) zoomStripCache.delete(cacheKey);
    zoomStripCache.set(cacheKey, buf);
    if (zoomStripCache.size > ZOOM_STRIP_CACHE_MAX) {
      const oldest = zoomStripCache.keys().next().value;
      if (oldest !== undefined) zoomStripCache.delete(oldest);
    }

    return buf;
  })().finally(() => {
    zoomStripInFlight.delete(cacheKey);
  });

  zoomStripInFlight.set(cacheKey, task);
  return task;
}

/**
 * Compute objective SSIM and PSNR quality metrics between reference (original) and distorted (compressed) video.
 * Runs both filters in a single FFmpeg pass with automatic crop/scale alignment.
 */
export async function computeQualityMetrics({
  referencePath,
  distortedPath,
  options = {},
  referenceMeta = null,
  distortedMeta = null,
  maxSampleSec = 45,
}) {
  const rawSpeed = Number(options.speed);
  const speed = Number.isFinite(rawSpeed) && rawSpeed !== 0 ? rawSpeed : 1;
  if (speed < 0) {
    throw new Error('倒放视频暂不支持逐帧画质评分');
  }
  const absSpeed = Math.min(10, Math.max(0.25, Math.abs(speed)));

  const startTime = Math.max(0, Number(options.startTime) || 0);
  const refDuration = Number(referenceMeta?.duration) || 0;
  const distDuration = Number(distortedMeta?.duration) || 0;
  const fullDurationSec = Math.max(0.1, distDuration || Math.max(0.1, (Number(options.endTime) || refDuration) - startTime));
  const sampledDurationSec = Math.min(fullDurationSec, maxSampleSec);
  const refReadDuration = Math.min(
    Math.max(0.1, refDuration - startTime || sampledDurationSec * absSpeed),
    sampledDurationSec * absSpeed + 0.25
  );

  const distW = Number(distortedMeta?.video?.width) || Number(referenceMeta?.video?.width) || 0;
  const distH = Number(distortedMeta?.video?.height) || Number(referenceMeta?.video?.height) || 0;
  if (distW < 2 || distH < 2) {
    throw new Error('无法获取有效视频分辨率，无法计算画质指标');
  }

  const refChain = [];
  const cropFilter = buildCropFilter(options, referenceMeta?.video);
  if (cropFilter) refChain.push(cropFilter);
  refChain.push(`scale=${distW}:${distH}:flags=bicubic`);
  if (Math.abs(absSpeed - 1) > 0.001) {
    refChain.push(`setpts=(PTS-STARTPTS)/${absSpeed}`);
  } else {
    refChain.push('setpts=PTS-STARTPTS');
  }
  if (options.fps && options.fps !== 'original') {
    refChain.push(`fps=${Number(options.fps)}`);
  }
  refChain.push('format=yuv420p');

  const distChain = ['setpts=PTS-STARTPTS', 'format=yuv420p'];

  const filterComplex = [
    `[0:v]${distChain.join(',')}[dist]`,
    `[1:v]${refChain.join(',')}[ref]`,
    '[dist]split=2[d1][d2]',
    '[ref]split=2[r1][r2]',
    '[d1][r1]ssim',
    '[d2][r2]psnr',
  ].join(';');

  const args = ['-hide_banner', '-v', 'info', '-t', sampledDurationSec.toFixed(3), '-i', distortedPath];
  if (startTime > 0.01) {
    args.push('-ss', startTime.toFixed(3));
  }
  args.push('-t', refReadDuration.toFixed(3), '-i', referencePath);
  args.push('-lavfi', filterComplex, '-an', '-f', 'null', '-');

  const stderr = await new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args);
    let errOut = '';
    proc.stderr.on('data', (d) => {
      errOut += d.toString();
      if (errOut.length > 16000) errOut = errOut.slice(-16000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(errOut);
      else reject(new Error(`画质评分计算失败 (${code}): ${errOut.slice(-300)}`));
    });
  });

  const ssimMatch = stderr.match(/SSIM\s+.*?All:([0-9.]+)/i);
  const psnrMatch = stderr.match(/PSNR\s+.*?average:([0-9.]+|inf)/i);

  if (!ssimMatch && !psnrMatch) {
    throw new Error('未能解析到有效的 SSIM/PSNR 指标');
  }

  const ssim = ssimMatch ? Math.round(Number(ssimMatch[1]) * 10000) / 10000 : null;
  const psnrRaw = psnrMatch ? psnrMatch[1].toLowerCase() : null;
  const psnrInfinite = psnrRaw === 'inf';
  const psnr = psnrRaw && !psnrInfinite ? Math.round(Number(psnrRaw) * 100) / 100 : null;

  return {
    ssim,
    psnr,
    psnrInfinite,
    sampledDurationSec: Math.round(sampledDurationSec * 10) / 10,
    fullDurationSec: Math.round(fullDurationSec * 10) / 10,
  };
}
