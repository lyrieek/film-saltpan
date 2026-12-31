import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Chip } from '@heroui/react';
import { Film, FolderOpen, Sparkles } from 'lucide-react';
import { DropZone } from './components/DropZone';
import { ABPlayer, type PlayerViewMode } from './components/ABPlayer';
import { Timeline } from './components/Timeline';
import { SettingsPanel } from './components/SettingsPanel';
import { JobQueuePanel } from './components/JobQueuePanel';
import { isCropFullFrame, type StageEditMode } from './components/VideoTransformOverlay';
import type {
  CompressOptions,
  CropAspectPreset,
  CropRect,
  EncoderCapabilities,
  FrameABPreview,
  JobQueueConfig,
  JobRecord,
  MaskRegion,
  MediaRecord,
} from './types';
import { CODEC_CONTAINERS, formatBitrate, formatBytes, remapCrfForCodec, resolveSourceVideoCodec } from './utils/format';

const DEFAULT_CONFIG: JobQueueConfig = {
  maxConcurrent: 2,
  runningCount: 0,
  queuedCount: 0,
  cpuCount: 4,
};

export default function App() {
  const [media, setMedia] = useState<MediaRecord | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStage, setUploadStage] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [currentTime, setCurrentTime] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [viewMode, setViewMode] = useState<PlayerViewMode>('original');
  const [framePreview, setFramePreview] = useState<FrameABPreview | null>(null);
  const [framePreviewLoading, setFramePreviewLoading] = useState(false);
  const [segmentSearching, setSegmentSearching] = useState<'prev' | 'next' | null>(null);
  const [segmentNotice, setSegmentNotice] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<StageEditMode>('none');
  const [draftCrop, setDraftCrop] = useState<CropRect | null>(null);
  const [cropAspect, setCropAspect] = useState<CropAspectPreset>('free');
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [detectingCrop, setDetectingCrop] = useState(false);
  const [detectCropNotice, setDetectCropNotice] = useState<string | null>(null);
  const segmentAbortRef = useRef<AbortController | null>(null);
  const segmentNoticeTimerRef = useRef<number | null>(null);

  const [options, setOptions] = useState<CompressOptions>({
    startTime: 0,
    endTime: 10,
    codec: 'h264',
    container: 'mp4',
    crf: 23,
    preset: 'medium',
    resolution: 'original',
    fps: 'original',
    audioBitrate: '128',
    muteAudio: false,
    speed: 1,
    hwAccel: true,
    hwEncoder: null,
    crop: null,
    masks: [],
  });

  const [hwCapabilities, setHwCapabilities] = useState<EncoderCapabilities | null>(null);
  const [hwLoading, setHwLoading] = useState(true);
  const [queueConfig, setQueueConfig] = useState<JobQueueConfig>(DEFAULT_CONFIG);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [logsByJob, setLogsByJob] = useState<Record<string, string[]>>({});
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [compareJobAId, setCompareJobAId] = useState<string | null>(null);
  const [metricsLoadingJobId, setMetricsLoadingJobId] = useState<string | null>(null);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const togglePlayRef = useRef<(() => void) | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const lastSeekAtRef = useRef(0);

  // Probe local GPU hardware encoder capabilities on startup
  useEffect(() => {
    let active = true;
    fetch('/api/capabilities')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.hardware) return;
        setHwCapabilities(data.hardware);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setHwLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Connect to global parallel job queue SSE stream
  useEffect(() => {
    const es = new EventSource('/api/events');

    es.addEventListener('snapshot', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      setQueueConfig(data.config);
      setJobs(data.jobs);
    });

    es.addEventListener('config_updated', (e) => {
      setQueueConfig(JSON.parse((e as MessageEvent).data));
    });

    es.addEventListener('job_created', (e) => {
      const created: JobRecord = JSON.parse((e as MessageEvent).data);
      setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);
    });

    es.addEventListener('job_updated', (e) => {
      const updated: JobRecord = JSON.parse((e as MessageEvent).data);
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      if (updated.status === 'done' && updated.result) {
        setActiveJobId((prevId) => {
          if (!prevId || prevId === updated.id) {
            setViewMode('video-ab');
            return updated.id;
          }
          return prevId;
        });
      }
    });

    es.addEventListener('job_log', (e) => {
      const { jobId, line } = JSON.parse((e as MessageEvent).data);
      setLogsByJob((prev) => ({
        ...prev,
        [jobId]: [...(prev[jobId] || []).slice(-120), line],
      }));
    });

    es.addEventListener('job_removed', (e) => {
      const { id } = JSON.parse((e as MessageEvent).data);
      setJobs((prev) => prev.filter((j) => j.id !== id));
      setActiveJobId((prevId) => (prevId === id ? null : prevId));
      setCompareJobAId((prevId) => (prevId === id ? null : prevId));
    });

    return () => es.close();
  }, []);

  /**
   * 16MB Chunked Streaming Upload so 2GB - 10GB+ files never spike browser or server RAM.
   */
  const handleUpload = async (file: File) => {
    setUploading(true);
    setUploadProgress(0);
    setUploadStage(`正在初始化分片流上传 (${formatBytes(file.size)})…`);
    setUploadError(null);

    try {
      const initRes = await fetch('/api/media/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, size: file.size }),
      });
      if (!initRes.ok) throw new Error('初始化上传会话失败');
      const { uploadId, chunkSize } = await initRes.json();

      const total = file.size;
      let offset = 0;
      const startedAt = performance.now();

      while (offset < total) {
        const end = Math.min(total, offset + chunkSize);
        const slice = file.slice(offset, end);

        const chunkRes = await fetch(`/api/media/upload/${uploadId}/chunk?offset=${offset}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: slice,
        });
        if (!chunkRes.ok) {
          throw new Error(`分片上传失败 (offset=${offset})`);
        }

        offset = end;
        const pct = Math.min(99, Math.round((offset / total) * 100));
        const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const speedBps = offset / elapsedSec;
        setUploadProgress(pct);
        setUploadStage(
          `分片流式上传中 ${formatBytes(offset)} / ${formatBytes(total)} · ${formatBytes(speedBps)}/s`
        );
      }

      setUploadProgress(99);
      setUploadStage('正在通过 FFprobe 解析并提取关键帧雪碧图与流式波形…');

      const completeRes = await fetch(`/api/media/upload/${uploadId}/complete`, {
        method: 'POST',
      });
      if (!completeRes.ok) {
        const err = await completeRes.json().catch(() => ({}));
        throw new Error(err.error || '媒体解析失败');
      }

      const data: MediaRecord = await completeRes.json();
      const { defaultCodec } = resolveSourceVideoCodec(data.meta.video?.codec);
      const allowedContainers = CODEC_CONTAINERS[defaultCodec];
      setMedia(data);
      setCurrentTime(0);
      setViewMode('original');
      setEditMode('none');
      setDraftCrop(null);
      setCropAspect('free');
      setSelectedMaskId(null);
      setDetectCropNotice(null);
      setFramePreview(null);
      setActiveJobId(null);
      setCompareJobAId(null);
      setMetricsError(null);
      setOptions((prev) => ({
        ...prev,
        startTime: 0,
        endTime: data.meta.duration || 10,
        codec: defaultCodec,
        container: allowedContainers.includes(prev.container) ? prev.container : allowedContainers[0],
        crf: remapCrfForCodec(prev.crf, prev.codec, defaultCodec),
        losslessCopy: false,
        crop: null,
        masks: [],
      }));
    } catch (err: any) {
      setUploadError(err.message || '上传失败');
    } finally {
      setUploading(false);
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onSeeked = () => {
      if (pendingSeekRef.current !== null) {
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        lastSeekAtRef.current = performance.now();
        v.currentTime = target;
      }
    };
    v.addEventListener('seeked', onSeeked);
    return () => v.removeEventListener('seeked', onSeeked);
  }, [media?.streamUrl]);

  const handleSeek = useCallback((time: number) => {
    setCurrentTime(time);
    const v = videoRef.current;
    if (!v) return;
    const now = performance.now();
    if (v.seeking || now - lastSeekAtRef.current < 65) {
      pendingSeekRef.current = time;
      return;
    }
    pendingSeekRef.current = null;
    lastSeekAtRef.current = now;
    v.currentTime = time;
  }, []);

  const handleRangeChange = useCallback((start: number, end: number) => {
    setOptions((prev) => ({ ...prev, startTime: start, endTime: end }));
  }, []);

  const handleRequestFramePreview = async () => {
    if (!media) return;
    setFramePreviewLoading(true);
    try {
      const res = await fetch(`/api/media/${media.id}/preview-ab`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timestamp: currentTime, options }),
      });
      if (res.ok) {
        const data: FrameABPreview = await res.json();
        setFramePreview(data);
        setViewMode('frame-ab');
      }
    } finally {
      setFramePreviewLoading(false);
    }
  };

  const handleCreateMask = useCallback(
    (rect: CropRect) => {
      const nextIdx = (options.masks?.length || 0) + 1;
      const newMask: MaskRegion = {
        id: `mask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: `遮挡 #${nextIdx}`,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        style: 'blur',
        intensity: 14,
        color: '#000000',
        enabled: true,
        timeRangeEnabled: false,
        startTime: 0,
        endTime: media?.meta.duration || 10,
      };
      setOptions((prev) => ({ ...prev, masks: [...(prev.masks || []), newMask] }));
      setSelectedMaskId(newMask.id);
      setEditMode('mask');
    },
    [options.masks?.length, media?.meta.duration]
  );

  const handleAddDefaultMask = useCallback(() => {
    setViewMode('original');
    handleCreateMask({ x: 0.35, y: 0.4, w: 0.3, h: 0.14 });
  }, [handleCreateMask]);

  const handleEnterCropMode = useCallback(() => {
    setViewMode('original');
    setDraftCrop(options.crop || { x: 0, y: 0, w: 1, h: 1 });
    setEditMode('crop');
  }, [options.crop]);

  const handleSaveCrop = useCallback(() => {
    setOptions((prev) => ({
      ...prev,
      crop: draftCrop && !isCropFullFrame(draftCrop) ? draftCrop : null,
    }));
    setDraftCrop(null);
    setEditMode('none');
  }, [draftCrop]);

  const handleCancelCrop = useCallback(() => {
    setDraftCrop(null);
    setEditMode('none');
  }, []);

  const handleResetCrop = useCallback(() => {
    setOptions((prev) => ({ ...prev, crop: null }));
    setDraftCrop(null);
    setCropAspect('free');
    setEditMode('none');
  }, []);

  const handleDetectCrop = async () => {
    if (!media) return;
    setDetectingCrop(true);
    setDetectCropNotice(null);
    try {
      const res = await fetch(`/api/media/${media.id}/detect-crop`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.found && data.crop) {
          setCropAspect('free');
          setDraftCrop(data.crop);
          setEditMode('crop');
          setViewMode('original');
          if (data.pixels) {
            setDetectCropNotice(`已识别黑边 ${data.pixels.w}×${data.pixels.h}，请确认后点击「保存剪裁」`);
          }
        } else {
          setDetectCropNotice('未检测到明显黑边');
        }
      }
    } catch {
      setDetectCropNotice('黑边识别失败');
    } finally {
      setDetectingCrop(false);
    }
  };

  const handleStartCompress = async () => {
    if (!media) return;
    const res = await fetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: media.id, options }),
    });
    if (res.ok) {
      const { jobId } = await res.json();
      setActiveJobId(jobId);
    }
  };

  const handleChangeConcurrency = async (maxConcurrent: number) => {
    await fetch('/api/jobs/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrent }),
    });
  };

  const handleCancelJob = async (id: string) => {
    await fetch(`/api/jobs/${id}/cancel`, { method: 'POST' });
  };

  const handleDeleteJob = async (id: string) => {
    await fetch(`/api/jobs/${id}`, { method: 'DELETE' });
  };

  const handleComputeMetrics = async (jobId: string) => {
    setMetricsLoadingJobId(jobId);
    setMetricsError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/metrics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setMetricsError(err.error || '画质评分计算失败');
      }
    } catch {
      setMetricsError('画质评分请求失败');
    } finally {
      setMetricsLoadingJobId((prev) => (prev === jobId ? null : prev));
    }
  };

  const showSegmentNotice = (msg: string) => {
    if (segmentNoticeTimerRef.current) window.clearTimeout(segmentNoticeTimerRef.current);
    setSegmentNotice(msg);
    segmentNoticeTimerRef.current = window.setTimeout(() => {
      setSegmentNotice(null);
      segmentNoticeTimerRef.current = null;
    }, 2500);
  };

  const handleFindSegment = async (direction: 'prev' | 'next') => {
    if (!media) return;
    segmentAbortRef.current?.abort();
    const controller = new AbortController();
    segmentAbortRef.current = controller;
    setSegmentSearching(direction);
    setSegmentNotice(null);
    try {
      const res = await fetch(`/api/media/${media.id}/find-segment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentTime, direction }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        const isLastFrame = direction === 'next' && data.time >= media.meta.duration - 0.15;
        if (data.found && typeof data.time === 'number' && Number.isFinite(data.time) && !isLastFrame) {
          handleSeek(data.time);
        } else {
          showSegmentNotice(direction === 'next' ? '找不到下段' : '找不到上段');
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.error('Find segment failed:', err);
      }
    } finally {
      if (segmentAbortRef.current === controller) {
        setSegmentSearching(null);
      }
    }
  };

  // Studio keyboard shortcuts
  useEffect(() => {
    if (!media) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (togglePlayRef.current) {
          togglePlayRef.current();
        } else {
          const v = videoRef.current;
          if (v) v.paused ? v.play().catch(() => {}) : v.pause();
        }
      } else if (e.key === 'i' || e.key === 'I') {
        handleRangeChange(Math.min(currentTime, options.endTime - 0.1), options.endTime);
      } else if (e.key === 'o' || e.key === 'O') {
        handleRangeChange(options.startTime, Math.max(currentTime, options.startTime + 0.1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSeek(Math.max(0, currentTime - (e.shiftKey ? 0.1 : 1)));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSeek(Math.min(media.meta.duration, currentTime + (e.shiftKey ? 0.1 : 1)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [media, currentTime, options.startTime, options.endTime, handleRangeChange, handleSeek]);

  const activeJob = jobs.find((j) => j.id === activeJobId) || null;
  const activeJobResult = activeJob?.status === 'done' ? activeJob.result : null;
  const completedMediaJobs = media
    ? jobs.filter((j) => j.mediaId === media.id && j.status === 'done' && j.result)
    : [];

  return (
    <div className="min-h-screen flex flex-col saltpan-grid text-slate-100">
      {/* Studio Top Bar */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-salt-950/80 backdrop-blur-xl px-6 py-3">
        <div className="mx-auto flex max-w-[1440px] 2xl:max-w-[1640px] items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-indigo-500 text-salt-950 shadow-lg shadow-sky-500/20">
              <Film className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">Film Saltpan</h1>
                <Chip size="sm" variant="flat" color="primary" className="h-5 text-[11px] font-mono">
                  晒盐场 STUDIO
                </Chip>
              </div>
              <p className="text-xs text-slate-400">
                分片流式大文件 · Fastify + FFmpeg 并行队列 · 实时 SSE 与画质 A/B 对比
              </p>
            </div>
          </div>

          {media && (
            <div className="flex items-center gap-3">
              <div className="hidden md:flex items-center gap-2 text-[13px] font-mono text-slate-300 bg-white/5 border border-white/10 rounded-full px-3.5 py-1.5">
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                <span className="max-w-[200px] truncate">{media.filename}</span>
                <span className="text-slate-500">|</span>
                <span>
                  {media.meta.video?.width}×{media.meta.video?.height} · {media.meta.video?.fps}fps
                </span>
                <span className="text-slate-500">|</span>
                <span>{formatBytes(media.meta.size)}</span>
                <span className="text-slate-500">|</span>
                <span>{formatBitrate(media.meta.bitrate)}</span>
              </div>
              <Button
                size="sm"
                variant="flat"
                className="bg-white/10 hover:bg-white/15 text-[13px]"
                startContent={<FolderOpen className="h-3.5 w-3.5" />}
                onPress={() => {
                  setMedia(null);
                  setActiveJobId(null);
                }}
              >
                更换视频
              </Button>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      {!media ? (
        <DropZone
          onFileSelected={handleUpload}
          uploading={uploading}
          uploadProgress={uploadProgress}
          uploadStage={uploadStage}
          error={uploadError}
        />
      ) : (
        <main className="mx-auto w-full max-w-[1440px] 2xl:max-w-[1640px] flex-1 p-4 lg:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left Stage: Player + Timeline */}
            <div className="lg:col-span-8 space-y-4">
              <ABPlayer
                media={media}
                startTime={options.startTime}
                endTime={options.endTime}
                currentTime={currentTime}
                viewMode={viewMode}
                onViewModeChange={(mode) => {
                  setViewMode(mode);
                  if (mode !== 'original') setEditMode('none');
                }}
                framePreview={framePreview}
                framePreviewLoading={framePreviewLoading}
                onRequestFramePreview={handleRequestFramePreview}
                jobResult={activeJobResult}
                activeJob={activeJob}
                completedJobs={completedMediaJobs}
                compareJobAId={compareJobAId}
                onCompareJobAChange={setCompareJobAId}
                onComputeMetrics={handleComputeMetrics}
                metricsLoadingJobId={metricsLoadingJobId}
                metricsError={metricsError}
                speed={options.speed}
                isScrubbing={isScrubbing}
                onTimeUpdate={setCurrentTime}
                videoRef={videoRef}
                togglePlayRef={togglePlayRef}
                editMode={editMode}
                onEditModeChange={setEditMode}
                crop={options.crop ?? null}
                draftCrop={draftCrop}
                cropAspect={cropAspect}
                onEnterCropMode={handleEnterCropMode}
                onSaveCrop={handleSaveCrop}
                onCancelCrop={handleCancelCrop}
                onDraftCropChange={setDraftCrop}
                masks={options.masks ?? []}
                selectedMaskId={selectedMaskId}
                onSelectMask={setSelectedMaskId}
                onMasksChange={(next) => setOptions((prev) => ({ ...prev, masks: next }))}
                onCreateMask={handleCreateMask}
              />

              <Timeline
                mediaId={media.id}
                duration={media.meta.duration}
                currentTime={currentTime}
                startTime={options.startTime}
                endTime={options.endTime}
                sprite={media.sprite}
                waveform={media.waveform}
                onSeek={handleSeek}
                onRangeChange={handleRangeChange}
                onFindSegment={handleFindSegment}
                segmentSearching={segmentSearching}
                segmentNotice={segmentNotice}
                onScrubStart={() => setIsScrubbing(true)}
                onScrubEnd={() => {
                  setIsScrubbing(false);
                  const v = videoRef.current;
                  if (v && pendingSeekRef.current !== null && !v.seeking) {
                    const target = pendingSeekRef.current;
                    pendingSeekRef.current = null;
                    v.currentTime = target;
                  }
                }}
              />
            </div>

            {/* Right Controls: Settings + Parallel Job Queue */}
            <div className="lg:col-span-4 space-y-4">
              <SettingsPanel
                meta={media.meta}
                options={options}
                onChange={setOptions}
                onStartCompress={handleStartCompress}
                isRunning={queueConfig.runningCount > 0}
                hwCapabilities={hwCapabilities}
                hwLoading={hwLoading}
                currentTime={currentTime}
                editMode={editMode}
                onEditModeChange={(mode) => {
                  if (mode !== 'none') setViewMode('original');
                  setEditMode(mode);
                }}
                draftCrop={draftCrop}
                cropAspect={cropAspect}
                onEnterCropMode={handleEnterCropMode}
                onSaveCrop={handleSaveCrop}
                onCancelCrop={handleCancelCrop}
                onResetCrop={handleResetCrop}
                onDraftCropChange={setDraftCrop}
                onCropAspectChange={setCropAspect}
                onDetectCrop={handleDetectCrop}
                detectingCrop={detectingCrop}
                detectCropNotice={detectCropNotice}
                selectedMaskId={selectedMaskId}
                onSelectMask={setSelectedMaskId}
                onAddDefaultMask={handleAddDefaultMask}
              />

              <JobQueuePanel
                config={queueConfig}
                jobs={jobs}
                activeJobId={activeJobId}
                logsByJob={logsByJob}
                onChangeConcurrency={handleChangeConcurrency}
                onCancelJob={handleCancelJob}
                onDeleteJob={handleDeleteJob}
                onSelectAB={(job) => {
                  setActiveJobId(job.id);
                  if (compareJobAId === job.id) setCompareJobAId(null);
                  setMetricsError(null);
                  setViewMode('video-ab');
                }}
              />
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
