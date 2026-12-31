import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  computeQualityMetrics,
  detectBlackBars,
  extractWaveform,
  findSegmentBoundary,
  formatMediaError,
  generateFramePreview,
  generateReverseAudioPreview,
  generateSpriteSheet,
  generateZoomStrip,
  getCachedHardwareCapabilities,
  isValidVideoMeta,
  probeHardwareEncoders,
  probeMedia,
  repairMediaContainer,
} from './ffmpeg.js';
import { JobManager } from './jobManager.js';

const WORK_DIR = resolve(import.meta.dirname, '..', '.saltpan-tmp');
const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB chunks

/**
 * Stream a video file with HTTP Range support (capped at 2MB per chunk)
 * so seeking in 2GB-10GB+ videos never pushes huge payloads to the browser.
 */
async function streamWithRange(req, reply, filePath, mimeType = 'video/mp4') {
  if (!existsSync(filePath)) {
    return reply.code(404).send({ error: 'File not found' });
  }
  const fileStat = await stat(filePath);
  const fileSize = fileStat.size;
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const maxChunk = 8 * 1024 * 1024;
    const requestedEnd = parts[1] ? parseInt(parts[1], 10) : start + maxChunk - 1;
    const end = Math.min(requestedEnd, start + maxChunk - 1, fileSize - 1);

    if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
      return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
    }

    const chunkSize = end - start + 1;
    reply
      .code(206)
      .header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
      .header('Accept-Ranges', 'bytes')
      .header('Content-Length', chunkSize)
      .header('Content-Type', mimeType);

    return reply.send(createReadStream(filePath, { start, end }));
  }

  reply
    .code(200)
    .header('Content-Length', fileSize)
    .header('Accept-Ranges', 'bytes')
    .header('Content-Type', mimeType);
  return reply.send(createReadStream(filePath));
}

function guessMime(ext) {
  const lower = ext.toLowerCase();
  if (lower === '.webm') return 'video/webm';
  if (lower === '.mov') return 'video/quicktime';
  if (lower === '.mkv') return 'video/x-matroska';
  return 'video/mp4';
}

async function finalizeMediaRecord(mediaId, filename, ext, mediaDir, inputPath, mediaStore) {
  const fileStat = await stat(inputPath).catch(() => null);
  const fileSize = fileStat?.size || 0;
  if (fileSize === 0) {
    throw new Error(formatMediaError(null, null, 0));
  }

  let activePath = inputPath;
  let activeExt = ext;
  let meta = null;
  let probeErr = null;
  let wasRepaired = false;

  try {
    meta = await probeMedia(activePath);
  } catch (err) {
    probeErr = err;
  }

  if (!isValidVideoMeta(meta)) {
    const repaired = await repairMediaContainer(activePath, mediaDir, activeExt);
    if (repaired) {
      await rm(activePath, { force: true }).catch(() => {});
      activePath = repaired.repairedPath;
      activeExt = repaired.ext;
      meta = repaired.meta;
      wasRepaired = true;
    } else {
      if (probeErr) console.error('[probe-error]', probeErr);
      throw new Error(formatMediaError(probeErr, meta, fileSize));
    }
  }

  let sprite;
  let waveform;
  try {
    [sprite, waveform] = await Promise.all([
      generateSpriteSheet(activePath, mediaDir, meta),
      extractWaveform(activePath, Boolean(meta.audio), meta.duration, 320),
    ]);
  } catch (err) {
    if (!wasRepaired) {
      const repaired = await repairMediaContainer(activePath, mediaDir, activeExt);
      if (repaired) {
        await rm(activePath, { force: true }).catch(() => {});
        activePath = repaired.repairedPath;
        activeExt = repaired.ext;
        meta = repaired.meta;
        wasRepaired = true;
        try {
          [sprite, waveform] = await Promise.all([
            generateSpriteSheet(activePath, mediaDir, meta),
            extractWaveform(activePath, Boolean(meta.audio), meta.duration, 320),
          ]);
        } catch (retryErr) {
          console.error('[sprite-retry-error]', retryErr);
          throw new Error(formatMediaError(retryErr, meta, fileSize));
        }
      } else {
        console.error('[sprite-error]', err);
        throw new Error(formatMediaError(err, meta, fileSize));
      }
    } else {
      console.error('[sprite-error]', err);
      throw new Error(formatMediaError(err, meta, fileSize));
    }
  }

  const record = {
    id: mediaId,
    filename,
    ext: activeExt,
    mimeType: guessMime(activeExt),
    dir: mediaDir,
    inputPath: activePath,
    meta,
    sprite,
    waveform,
    repaired: wasRepaired,
    createdAt: Date.now(),
  };
  mediaStore.set(mediaId, record);

  return {
    id: record.id,
    filename: record.filename,
    meta: record.meta,
    repaired: wasRepaired,
    sprite: {
      url: `/api/media/${mediaId}/sprite`,
      cols: sprite.cols,
      rows: sprite.rows,
      count: sprite.count,
      frameWidth: sprite.frameWidth,
      frameHeight: sprite.frameHeight,
      interval: sprite.interval,
    },
    waveform: record.waveform,
    streamUrl: `/api/media/${mediaId}/stream`,
  };
}

export async function registerApiRoutes(fastify) {
  await mkdir(WORK_DIR, { recursive: true });

  const mediaStore = new Map();
  const uploadSessions = new Map();
  const pendingReverseAudio = new Map();
  const pendingMetrics = new Map();
  const jobManager = new JobManager();

  // Pre-warm hardware encoder detection on startup (non-blocking)
  probeHardwareEncoders()
    .then((caps) => {
      const summary = Object.entries(caps.codecs)
        .filter(([, c]) => c.available.length > 0)
        .map(
          ([k, c]) =>
            `${k}: ${c.available
              .map((a) => `${a.encoder}${a.supportsBFrames === false ? ' (no B-frames)' : ''}`)
              .join(',')}`
        )
        .join(' | ');
      if (summary) {
        console.log(`  [GPU] Detected hardware encoders -> ${summary}`);
      } else {
        console.log('  [GPU] No hardware video encoders detected, using CPU software encoding');
      }
    })
    .catch((err) => {
      console.warn('  [GPU] Hardware encoder probe failed:', err.message);
    });

  fastify.get('/api/health', async () => ({
    ok: true,
    app: 'Film Saltpan',
    jobs: jobManager.getConfig(),
    hardware: getCachedHardwareCapabilities(),
  }));

  fastify.get('/api/capabilities', async (req) => {
    const force = req.query?.refresh === '1' || req.query?.refresh === 'true';
    const hardware = await probeHardwareEncoders({ force });
    return { hardware };
  });

  // --- Chunked Streaming Upload (for 2GB - 10GB+ files) ---
  fastify.post('/api/media/upload/init', async (req, reply) => {
    const { filename = 'video.mp4', size = 0 } = req.body || {};
    const uploadId = randomUUID().slice(0, 12);
    const mediaId = randomUUID().slice(0, 12);
    const mediaDir = join(WORK_DIR, mediaId);
    await mkdir(mediaDir, { recursive: true });

    const ext = extname(filename) || '.mp4';
    const inputPath = join(mediaDir, `input${ext}`);

    // Pre-create empty file
    const fh = await open(inputPath, 'w');
    await fh.close();

    uploadSessions.set(uploadId, {
      uploadId,
      mediaId,
      filename,
      ext,
      mediaDir,
      inputPath,
      expectedSize: Number(size) || 0,
      receivedBytes: 0,
    });

    return { uploadId, mediaId, chunkSize: CHUNK_SIZE };
  });

  fastify.put('/api/media/upload/:uploadId/chunk', async (req, reply) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      return reply.code(404).send({ error: 'Upload session not found' });
    }
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const writeStream = createWriteStream(session.inputPath, { flags: 'r+', start: offset });
    await pipeline(req.body, writeStream);

    const fileStat = await stat(session.inputPath);
    session.receivedBytes = fileStat.size;
    return { ok: true, receivedBytes: session.receivedBytes };
  });

  fastify.post('/api/media/upload/:uploadId/complete', async (req, reply) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      return reply.code(404).send({ error: 'Upload session not found' });
    }
    uploadSessions.delete(session.uploadId);

    try {
      return await finalizeMediaRecord(
        session.mediaId,
        session.filename,
        session.ext,
        session.mediaDir,
        session.inputPath,
        mediaStore
      );
    } catch (err) {
      await rm(session.mediaDir, { recursive: true, force: true }).catch(() => {});
      return reply.code(400).send({ error: err.message });
    }
  });

  // --- Single-stream Multipart Upload (kept for compatibility) ---
  fastify.post('/api/media/upload', async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'No video file uploaded' });
    }

    const mediaId = randomUUID().slice(0, 12);
    const mediaDir = join(WORK_DIR, mediaId);
    await mkdir(mediaDir, { recursive: true });

    const ext = extname(file.filename || '') || '.mp4';
    const inputPath = join(mediaDir, `input${ext}`);
    await pipeline(file.file, createWriteStream(inputPath));

    try {
      return await finalizeMediaRecord(
        mediaId,
        file.filename || `video${ext}`,
        ext,
        mediaDir,
        inputPath,
        mediaStore
      );
    } catch (err) {
      await rm(mediaDir, { recursive: true, force: true }).catch(() => {});
      return reply.code(400).send({ error: err.message });
    }
  });

  // Stream original video (Range 206)
  fastify.get('/api/media/:id/stream', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });
    return streamWithRange(req, reply, record.inputPath, record.mimeType);
  });

  // Serve timeline sprite sheet
  fastify.get('/api/media/:id/sprite', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record || !existsSync(record.sprite.spritePath)) {
      return reply.code(404).send({ error: 'Sprite not found' });
    }
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.send(createReadStream(record.sprite.spritePath));
  });

  // Serve on-demand precision zoom strip (10 frames for current 15s window, LRU-cached)
  fastify.get('/api/media/:id/zoom-strip', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });

    const start = Math.max(0, Number(req.query.start) || 0);
    const span = Math.min(record.meta.duration || 15, Math.max(0.5, Number(req.query.span) || 15));
    const count = Math.min(16, Math.max(2, Number(req.query.count) || 10));

    const jpegBuf = await generateZoomStrip(record.inputPath, record.meta, start, span, count);
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'public, max-age=300');
    return reply.send(jpegBuf);
  });

  // Low-bitrate reversed audio preview for trimmed range
  fastify.get('/api/media/:id/reverse-audio', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });
    if (!record.meta.audio) return reply.code(204).send();

    const startTime = Math.max(0, Number(req.query.start) || 0);
    const endTime = Math.min(record.meta.duration, Number(req.query.end) || record.meta.duration);
    const trimDuration = endTime - startTime;
    if (trimDuration <= 0.05 || trimDuration > 600) {
      return reply.code(204).send();
    }

    const absSpeed = Math.min(10, Math.max(0.25, Math.abs(Number(req.query.speed) || 1)));
    const cacheName = `rev_${startTime.toFixed(2)}_${endTime.toFixed(2)}_${absSpeed.toFixed(2)}.mp3`;
    const outPath = join(record.dir, cacheName);

    if (!existsSync(outPath)) {
      let task = pendingReverseAudio.get(outPath);
      if (!task) {
        task = generateReverseAudioPreview(record.inputPath, outPath, startTime, endTime, absSpeed).finally(
          () => pendingReverseAudio.delete(outPath)
        );
        pendingReverseAudio.set(outPath, task);
      }
      await task;
    }

    return streamWithRange(req, reply, outPath, 'audio/mpeg');
  });

  // Instant A/B frame preview at playhead
  fastify.post('/api/media/:id/preview-ab', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });

    const { timestamp = 0, options = {} } = req.body || {};
    await generateFramePreview(record.inputPath, record.dir, timestamp, options, record.meta.video);
    const bust = Date.now();
    return {
      originalUrl: `/api/media/${record.id}/preview-file/preview_a.png?t=${bust}`,
      compressedUrl: `/api/media/${record.id}/preview-file/preview_b.png?t=${bust}`,
      timestamp,
    };
  });

  // Auto-detect black bars using FFmpeg cropdetect
  fastify.post('/api/media/:id/detect-crop', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });
    return detectBlackBars(record.inputPath, record.meta.duration, record.meta.video);
  });

  fastify.get('/api/media/:id/preview-file/:name', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });
    const name = req.params.name;
    if (name !== 'preview_a.png' && name !== 'preview_b.png') {
      return reply.code(400).send({ error: 'Invalid preview file' });
    }
    const filePath = join(record.dir, name);
    if (!existsSync(filePath)) return reply.code(404).send({ error: 'Preview not found' });
    reply.header('Content-Type', name.endsWith('.png') ? 'image/png' : 'image/jpeg');
    reply.header('Cache-Control', 'no-store');
    return reply.send(createReadStream(filePath));
  });

  // Search forward/backward for a sustained (>1s) visual segment boundary (1s timeout)
  fastify.post('/api/media/:id/find-segment', async (req, reply) => {
    const record = mediaStore.get(req.params.id);
    if (!record) return reply.code(404).send({ error: 'Media not found' });

    const { currentTime = 0, direction = 'next' } = req.body || {};
    const dir = direction === 'prev' ? 'prev' : 'next';
    const result = await findSegmentBoundary(
      record.inputPath,
      record.meta.duration,
      Number(currentTime) || 0,
      dir,
      1000
    );
    return result;
  });

  // --- Parallel Job Queue & SSE ---
  fastify.get('/api/events', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const unsubscribe = jobManager.subscribeGlobal(reply.raw);
    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 15000);

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    return reply;
  });

  fastify.get('/api/jobs', async () => ({
    config: jobManager.getConfig(),
    jobs: jobManager.listJobs(),
  }));

  fastify.patch('/api/jobs/config', async (req) => {
    const { maxConcurrent } = req.body || {};
    return jobManager.setMaxConcurrent(maxConcurrent);
  });

  fastify.post('/api/jobs', async (req, reply) => {
    const { mediaId, options = {} } = req.body || {};
    const record = mediaStore.get(mediaId);
    if (!record) {
      return reply.code(404).send({ error: 'Media not found' });
    }
    const caps = options.hwAccel ? await probeHardwareEncoders() : getCachedHardwareCapabilities();
    const job = jobManager.enqueue(record, options, guessMime, caps);
    return { jobId: job.id, job: jobManager.serializeJob(job) };
  });

  fastify.get('/api/jobs/:id/events', async (req, reply) => {
    const job = jobManager.getJob(req.params.id);
    if (!job) {
      return reply.code(404).send({ error: 'Job not found' });
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (event, data) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent('progress', job.progress);
    if (job.status === 'done' && job.result) {
      writeEvent('done', job.result);
    } else if (job.status === 'error') {
      writeEvent('error', { message: job.error || 'Unknown error' });
    } else if (job.status === 'cancelled') {
      writeEvent('cancelled', {});
    }

    job.listeners.add(reply.raw);
    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 15000);

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      job.listeners.delete(reply.raw);
    });

    return reply;
  });

  fastify.post('/api/jobs/:id/cancel', async (req, reply) => {
    const job = await jobManager.cancelJob(req.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found' });
    return { ok: true, status: job.status };
  });

  fastify.delete('/api/jobs/:id', async (req, reply) => {
    const ok = await jobManager.removeJob(req.params.id);
    if (!ok) return reply.code(404).send({ error: 'Job not found' });
    return { ok: true };
  });

  fastify.post('/api/jobs/:id/metrics', async (req, reply) => {
    const job = jobManager.getJob(req.params.id);
    if (!job || job.status !== 'done' || !job.result || !existsSync(job.outputPath)) {
      return reply.code(404).send({ error: 'Job output not ready for quality metrics' });
    }
    const force = Boolean(req.body?.force);
    if (!force && job.result.metrics) {
      return { metrics: job.result.metrics };
    }

    let task = pendingMetrics.get(job.id);
    if (!task) {
      task = computeQualityMetrics({
        referencePath: job.record.inputPath,
        distortedPath: job.outputPath,
        options: job.options,
        referenceMeta: job.record.meta,
        distortedMeta: {
          duration: job.result.duration,
          video: job.result.video,
        },
      })
        .then((metrics) => {
          jobManager.setJobMetrics(job.id, metrics);
          return metrics;
        })
        .finally(() => {
          pendingMetrics.delete(job.id);
        });
      pendingMetrics.set(job.id, task);
    }

    try {
      const metrics = await task;
      return { metrics };
    } catch (err) {
      return reply.code(400).send({ error: err.message || '画质评分计算失败' });
    }
  });

  fastify.get('/api/jobs/:id/stream', async (req, reply) => {
    const job = jobManager.getJob(req.params.id);
    if (!job || job.status !== 'done') {
      return reply.code(404).send({ error: 'Compressed video not ready' });
    }
    return streamWithRange(req, reply, job.outputPath, job.mimeType);
  });

  fastify.get('/api/jobs/:id/download', async (req, reply) => {
    const job = jobManager.getJob(req.params.id);
    if (!job || job.status !== 'done' || !existsSync(job.outputPath)) {
      return reply.code(404).send({ error: 'Output file not found' });
    }
    const fileStat = await stat(job.outputPath);
    reply
      .header('Content-Type', job.mimeType)
      .header('Content-Length', fileStat.size)
      .header('Content-Disposition', `attachment; filename="${encodeURIComponent(job.outputFilename)}"`);
    return reply.send(createReadStream(job.outputPath));
  });
}
