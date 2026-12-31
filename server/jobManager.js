import os from 'node:os';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  getCachedHardwareCapabilities,
  isLosslessCopyEligible,
  probeMedia,
  resolveEffectiveEncoder,
  runCompressJob,
} from './ffmpeg.js';

export class JobManager {
  constructor() {
    this.jobs = new Map();
    this.queue = [];
    this.running = new Set();
    this.maxConcurrent = 2;
    this.globalListeners = new Set();
  }

  getConfig() {
    return {
      maxConcurrent: this.maxConcurrent,
      runningCount: this.running.size,
      queuedCount: this.queue.length,
      cpuCount: os.cpus().length,
    };
  }

  setMaxConcurrent(n) {
    const clamped = Math.min(4, Math.max(1, Number(n) || 1));
    this.maxConcurrent = clamped;
    this.emitGlobal('config_updated', this.getConfig());
    this.pump();
    return this.getConfig();
  }

  serializeJob(job) {
    return {
      id: job.id,
      mediaId: job.mediaId,
      filename: job.filename,
      outputFilename: job.outputFilename,
      options: job.options,
      encoderInfo: job.encoderInfo || null,
      status: job.status,
      queuePosition: job.status === 'queued' ? this.queue.indexOf(job.id) + 1 : 0,
      progress: job.progress,
      result: job.result,
      error: job.error,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  listJobs() {
    return Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((j) => this.serializeJob(j));
  }

  getJob(id) {
    return this.jobs.get(id);
  }

  emitGlobal(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.globalListeners) {
      try {
        res.write(payload);
      } catch {
        this.globalListeners.delete(res);
      }
    }
  }

  emitJob(job, event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of job.listeners) {
      try {
        res.write(payload);
      } catch {
        job.listeners.delete(res);
      }
    }
    if (event === 'progress' || event === 'done' || event === 'error' || event === 'cancelled') {
      this.emitGlobal('job_updated', this.serializeJob(job));
    } else if (event === 'log') {
      this.emitGlobal('job_log', { jobId: job.id, line: data.line });
    }
  }

  subscribeGlobal(res) {
    this.globalListeners.add(res);
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        config: this.getConfig(),
        jobs: this.listJobs(),
      })}\n\n`
    );
    return () => this.globalListeners.delete(res);
  }

  enqueue(record, options, mimeTypeGuess, capabilities = null) {
    const jobId = randomUUID().slice(0, 12);
    const allowedContainers = {
      h264: ['mp4', 'mkv', 'mov'],
      h265: ['mp4', 'mkv', 'mov'],
      vp9: ['webm', 'mkv', 'mp4'],
      av1: ['mp4', 'webm', 'mkv'],
    };
    const codec = options.codec || 'h264';
    const useLosslessCopy =
      Boolean(options.losslessCopy) && isLosslessCopyEligible(options, record.meta?.video);

    let container;
    let outExt;
    let encoderInfo;
    if (useLosslessCopy) {
      const srcExt = (record.ext || '.mp4').toLowerCase();
      outExt = ['.mp4', '.mkv', '.mov', '.webm'].includes(srcExt) ? srcExt : '.mkv';
      container = outExt.slice(1);
      encoderInfo = {
        encoder: 'copy',
        isHardware: false,
        vendor: 'copy',
        label: '无损直出 (Stream Copy)',
      };
    } else {
      const validForCodec = allowedContainers[codec] || allowedContainers.h264;
      container = validForCodec.includes(options.container) ? options.container : validForCodec[0];
      outExt = `.${container}`;
      encoderInfo = resolveEffectiveEncoder(
        codec,
        Boolean(options.hwAccel),
        options.hwEncoder || null,
        capabilities || getCachedHardwareCapabilities()
      );
    }
    const normalizedOptions = { ...options, codec, container, losslessCopy: useLosslessCopy };
    const outputPath = join(record.dir, `output_${jobId}${outExt}`);
    const baseName = record.filename.replace(/\.[^.]+$/, '');
    const outputFilename = `${baseName}_saltpan_${jobId.slice(0, 4)}${outExt}`;

    const job = {
      id: jobId,
      mediaId: record.id,
      filename: record.filename,
      record,
      outputPath,
      outputFilename,
      mimeType: mimeTypeGuess(outExt),
      options: normalizedOptions,
      encoderInfo,
      status: 'queued',
      progress: {
        percent: 0,
        fps: 0,
        speed: '0x',
        bitrate: 'N/A',
        outTimeSec: 0,
        totalSize: 0,
        etaSec: null,
      },
      result: null,
      error: null,
      logs: [],
      listeners: new Set(),
      proc: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    };

    this.jobs.set(jobId, job);
    this.queue.push(jobId);
    this.emitGlobal('job_created', this.serializeJob(job));
    this.emitGlobal('config_updated', this.getConfig());
    this.pump();

    return job;
  }

  pump() {
    while (this.running.size < this.maxConcurrent && this.queue.length > 0) {
      const nextId = this.queue.shift();
      const job = this.jobs.get(nextId);
      if (!job || job.status !== 'queued') continue;
      this.startJob(job);
    }
    // Update queue positions for remaining queued jobs
    for (const qId of this.queue) {
      const qJob = this.jobs.get(qId);
      if (qJob) this.emitGlobal('job_updated', this.serializeJob(qJob));
    }
    this.emitGlobal('config_updated', this.getConfig());
  }

  startJob(job) {
    job.status = 'running';
    job.startedAt = Date.now();
    this.running.add(job.id);
    this.emitGlobal('job_updated', this.serializeJob(job));

    const threadsPerWorker = Math.max(1, Math.floor(os.cpus().length / this.maxConcurrent));

    job.proc = runCompressJob({
      inputPath: job.record.inputPath,
      outputPath: job.outputPath,
      duration: job.record.meta.duration,
      hasAudio: Boolean(job.record.meta.audio),
      videoMeta: job.record.meta.video,
      options: { ...job.options, resolvedEncoderInfo: job.encoderInfo },
      threads: threadsPerWorker,
      onProgress: (prog) => {
        job.progress = prog;
        this.emitJob(job, 'progress', prog);
      },
      onLog: (line) => {
        job.logs.push(line);
        if (job.logs.length > 200) job.logs.shift();
        this.emitJob(job, 'log', { line });
      },
      onDone: async () => {
        this.running.delete(job.id);
        try {
          const outMeta = await probeMedia(job.outputPath);
          const originalSize = job.record.meta.size || 1;
          const originalDuration = Math.max(0.1, job.record.meta.duration || 0.1);
          const outDuration = Math.max(0.1, outMeta.duration || originalDuration);
          const segmentOriginalSize = Math.max(1, originalSize * Math.min(1, outDuration / originalDuration));
          const reductionPercent =
            Math.round(((originalSize - outMeta.size) / originalSize) * 1000) / 10;
          const segmentReductionPercent =
            Math.round(((segmentOriginalSize - outMeta.size) / segmentOriginalSize) * 1000) / 10;
          const originalBitrate = job.record.meta.bitrate || 0;
          const bitrateChangePercent =
            originalBitrate > 0 && outMeta.bitrate > 0
              ? Math.round(((outMeta.bitrate - originalBitrate) / originalBitrate) * 1000) / 10
              : null;
          job.status = 'done';
          job.finishedAt = Date.now();
          job.progress = { ...job.progress, percent: 100 };
          job.result = {
            outputSize: outMeta.size,
            duration: outMeta.duration,
            bitrate: outMeta.bitrate,
            video: outMeta.video,
            audio: outMeta.audio,
            reductionPercent,
            segmentReductionPercent,
            bitrateChangePercent,
            streamUrl: `/api/jobs/${job.id}/stream`,
            downloadUrl: `/api/jobs/${job.id}/download`,
          };
          this.emitJob(job, 'progress', job.progress);
          this.emitJob(job, 'done', job.result);
        } catch (err) {
          job.status = 'error';
          job.finishedAt = Date.now();
          job.error = err.message;
          this.emitJob(job, 'error', { message: err.message });
        } finally {
          this.pump();
        }
      },
      onError: (err) => {
        this.running.delete(job.id);
        if (job.status !== 'cancelled') {
          job.status = 'error';
          job.finishedAt = Date.now();
          job.error = err.message;
          this.emitJob(job, 'error', { message: err.message });
        }
        this.pump();
      },
    });
  }

  setJobMetrics(id, metrics) {
    const job = this.jobs.get(id);
    if (!job || !job.result) return null;
    job.result = { ...job.result, metrics };
    this.emitGlobal('job_updated', this.serializeJob(job));
    return job.result.metrics;
  }

  async cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;

    if (job.status === 'queued') {
      this.queue = this.queue.filter((qid) => qid !== id);
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      this.emitJob(job, 'cancelled', {});
      this.pump();
    } else if (job.status === 'running' && job.proc) {
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      job.proc.kill('SIGTERM');
      this.running.delete(id);
      this.emitJob(job, 'cancelled', {});
      await rm(job.outputPath, { force: true }).catch(() => {});
      this.pump();
    }
    return job;
  }

  async removeJob(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'running' || job.status === 'queued') {
      await this.cancelJob(id);
    }
    await rm(job.outputPath, { force: true }).catch(() => {});
    this.jobs.delete(id);
    this.emitGlobal('job_removed', { id });
    this.emitGlobal('config_updated', this.getConfig());
    return true;
  }
}
