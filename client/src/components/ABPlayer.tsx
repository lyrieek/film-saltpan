import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  Chip,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectItem,
  Slider,
  Tooltip,
} from '@heroui/react';
import {
  Play,
  Pause,
  Repeat,
  Volume1,
  Volume2,
  VolumeX,
  SplitSquareHorizontal,
  Eye,
  Sparkles,
  Crop,
  Shield,
  Check,
  X,
  ZoomIn,
  Layers,
  Gauge,
  RotateCcw,
} from 'lucide-react';
import type {
  CropAspectPreset,
  CropRect,
  FrameABPreview,
  JobRecord,
  JobResult,
  MaskRegion,
  MediaRecord,
} from '../types';
import { formatBitrate, formatBytes, formatTimecode } from '../utils/format';
import { isCropFullFrame, VideoTransformOverlay, type StageEditMode } from './VideoTransformOverlay';

export type PlayerViewMode = 'original' | 'frame-ab' | 'video-ab';
type ABCompareStyle = 'split' | 'diff';
type ZoomLevel = 1 | 2 | 4 | 8;

const ZOOM_LEVELS: ZoomLevel[] = [1, 2, 4, 8];

function formatJobShortLabel(job: JobRecord): string {
  if (job.encoderInfo?.vendor === 'copy' || job.options.losslessCopy) {
    return `无损直出 · ${(job.options.container || 'mp4').toUpperCase()}`;
  }
  const encTag = job.encoderInfo?.isHardware ? ` ${job.encoderInfo.vendor.toUpperCase()}` : '';
  const qTag = job.encoderInfo?.isHardware ? 'CQ' : 'CRF';
  return `${job.options.codec.toUpperCase()}${encTag} ${qTag}${job.options.crf}`;
}

const NoHonkingIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="12" cy="12" r="9.5" />
    <path d="M7.5 10.5h2l3.5-2.5v8l-3.5-2.5h-2a.8.8 0 0 1-.8-.8v-1.4a.8.8 0 0 1 .8-.8Z" />
    <path d="M15.8 9.8a3.2 3.2 0 0 1 0 4.4" />
    <line x1="5.5" y1="5.5" x2="18.5" y2="18.5" />
  </svg>
);

interface ABPlayerProps {
  media: MediaRecord;
  startTime: number;
  endTime: number;
  currentTime: number;
  viewMode: PlayerViewMode;
  onViewModeChange: (mode: PlayerViewMode) => void;
  framePreview: FrameABPreview | null;
  framePreviewLoading: boolean;
  onRequestFramePreview: () => void;
  jobResult: JobResult | null;
  activeJob?: JobRecord | null;
  completedJobs?: JobRecord[];
  compareJobAId?: string | null;
  onCompareJobAChange?: (id: string | null) => void;
  onComputeMetrics?: (jobId: string) => void;
  metricsLoadingJobId?: string | null;
  metricsError?: string | null;
  speed?: number;
  isScrubbing?: boolean;
  onTimeUpdate: (time: number) => void;
  videoRef: React.RefObject<HTMLVideoElement>;
  togglePlayRef?: React.MutableRefObject<(() => void) | null>;
  editMode?: StageEditMode;
  onEditModeChange?: (mode: StageEditMode) => void;
  crop?: CropRect | null;
  draftCrop?: CropRect | null;
  cropAspect?: CropAspectPreset;
  onEnterCropMode?: () => void;
  onSaveCrop?: () => void;
  onCancelCrop?: () => void;
  onDraftCropChange?: (next: CropRect) => void;
  masks?: MaskRegion[];
  selectedMaskId?: string | null;
  onSelectMask?: (id: string | null) => void;
  onMasksChange?: (next: MaskRegion[]) => void;
  onCreateMask?: (rect: CropRect) => void;
}

export const ABPlayer: React.FC<ABPlayerProps> = ({
  media,
  startTime,
  endTime,
  currentTime,
  viewMode,
  onViewModeChange,
  framePreview,
  framePreviewLoading,
  onRequestFramePreview,
  jobResult,
  activeJob = null,
  completedJobs = [],
  compareJobAId = null,
  onCompareJobAChange,
  onComputeMetrics,
  metricsLoadingJobId = null,
  metricsError = null,
  speed = 1,
  isScrubbing = false,
  onTimeUpdate,
  videoRef,
  togglePlayRef,
  editMode = 'none',
  onEditModeChange,
  crop = null,
  draftCrop = null,
  cropAspect = 'free',
  onEnterCropMode,
  onSaveCrop,
  onCancelCrop,
  onDraftCropChange,
  masks = [],
  selectedMaskId = null,
  onSelectMask,
  onMasksChange,
  onCreateMask,
}) => {
  const compressedRef = useRef<HTMLVideoElement | null>(null);
  const compareARef = useRef<HTMLVideoElement | null>(null);
  const reverseAudioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wasPlayingBeforeScrubRef = useRef(false);
  const prevScrubbingRef = useRef(false);
  const freePlayRef = useRef(false);
  const panDragRef = useRef<{ startX: number; startY: number; origPanX: number; origPanY: number; moved: boolean } | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [reverseAudioUrl, setReverseAudioUrl] = useState<string | null>(null);
  const [splitPct, setSplitPct] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null);
  const [abCompareStyle, setAbCompareStyle] = useState<ABCompareStyle>('split');
  const [diffBoost, setDiffBoost] = useState(true);
  const [zoom, setZoom] = useState<ZoomLevel>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);

  const compareJobA =
    viewMode === 'video-ab' && compareJobAId && compareJobAId !== activeJob?.id
      ? completedJobs.find((j) => j.id === compareJobAId && j.result) || null
      : null;
  const isJobVsJob = Boolean(viewMode === 'video-ab' && compareJobA?.result);
  const abAnchorStart = activeJob?.options.startTime ?? startTime;
  const otherCompletedJobs = completedJobs.filter((j) => j.id !== activeJob?.id && j.result);
  const isABMode = viewMode === 'video-ab' || (viewMode === 'frame-ab' && Boolean(framePreview));

  // Reset zoom/pan when entering crop/mask edit mode or switching media
  useEffect(() => {
    if (editMode !== 'none') {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [editMode, media.id]);

  const clampPan = (nx: number, ny: number, z: number) => {
    if (z <= 1 || !stageSize) return { x: 0, y: 0 };
    const maxX = ((z - 1) * stageSize.width) / 2;
    const maxY = ((z - 1) * stageSize.height) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, nx)),
      y: Math.max(-maxY, Math.min(maxY, ny)),
    };
  };

  const handleSetZoom = (nextZoom: ZoomLevel) => {
    setZoom(nextZoom);
    if (nextZoom === 1) {
      setPan({ x: 0, y: 0 });
    } else {
      setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
    }
  };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setStageSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isReversePreview = speed < 0 && viewMode === 'original';

  // Sync play/pause between Original/JobA and Compressed in video-ab mode, or drive reverse preview
  const togglePlay = () => {
    const vA = videoRef.current;
    const vJobA = compareARef.current;
    const vB = compressedRef.current;
    if (!vA || viewMode === 'frame-ab') return;

    if (isJobVsJob && vJobA && vB) {
      vA.pause();
      if (vB.paused) {
        freePlayRef.current = false;
        if (vB.ended) {
          vB.currentTime = 0;
          vJobA.currentTime = 0;
        } else {
          vJobA.currentTime = vB.currentTime;
        }
        Promise.all([vJobA.play(), vB.play()]).catch(() => {});
        setIsPlaying(true);
      } else {
        vJobA.pause();
        vB.pause();
        setIsPlaying(false);
      }
      return;
    }

    if (isReversePreview) {
      const audio = reverseAudioRef.current;
      if (isPlaying) {
        vA.pause();
        if (audio && !audio.paused) audio.pause();
        setIsPlaying(false);
      } else {
        vA.pause();
        const inRange = vA.currentTime >= startTime - 0.08 && vA.currentTime <= endTime + 0.08;
        freePlayRef.current = !inRange;
        let nextTime = vA.currentTime;
        if (inRange && vA.currentTime <= startTime + 0.05) {
          nextTime = endTime;
          vA.currentTime = endTime;
          onTimeUpdate(endTime);
        }
        if (audio && reverseAudioUrl && inRange) {
          if (audio.readyState >= 1) {
            audio.currentTime = Math.max(0, (endTime - nextTime) / Math.abs(speed));
          }
          audio.play().catch(() => {});
        }
        setIsPlaying(true);
      }
      return;
    }

    if (vA.paused) {
      if (viewMode === 'video-ab' && vB) {
        // Align original to abAnchorStart + vB.currentTime
        freePlayRef.current = false;
        if (vB.ended) vB.currentTime = 0;
        vA.currentTime = abAnchorStart + vB.currentTime;
        Promise.all([vA.play(), vB.play()]).catch(() => {});
      } else {
        const inRange = vA.currentTime >= startTime - 0.08 && vA.currentTime <= endTime + 0.08;
        freePlayRef.current = !inRange;
        if (inRange && vA.currentTime >= endTime - 0.05) {
          vA.currentTime = startTime;
          onTimeUpdate(startTime);
        }
        vA.play().catch(() => {});
      }
      setIsPlaying(true);
    } else {
      vA.pause();
      if (vB) vB.pause();
      if (vJobA) vJobA.pause();
      setIsPlaying(false);
    }
  };

  useEffect(() => {
    if (togglePlayRef) {
      togglePlayRef.current = togglePlay;
    }
  });

  // Constrain playback to selected range unless user manually seeked outside
  const handleTimeUpdate = () => {
    const vA = videoRef.current;
    if (!vA) return;
    const t = vA.currentTime;
    onTimeUpdate(t);

    if (viewMode !== 'video-ab' && !vA.paused && !freePlayRef.current && t >= endTime) {
      if (loopRange) {
        vA.currentTime = startTime;
      } else {
        vA.pause();
        vA.currentTime = endTime;
        onTimeUpdate(endTime);
        setIsPlaying(false);
      }
    }
  };

  // Pause while scrubbing timeline handles/playhead, and restore playback on release ONLY if it was playing beforehand
  useEffect(() => {
    const prev = prevScrubbingRef.current;
    prevScrubbingRef.current = isScrubbing;
    if (prev === isScrubbing) return;

    const vA = videoRef.current;
    const vB = compressedRef.current;
    if (!vA) return;

    if (isScrubbing) {
      const currentlyPlaying = isPlaying || (!vA.paused && !vA.ended);
      wasPlayingBeforeScrubRef.current = currentlyPlaying;
      if (currentlyPlaying) {
        vA.pause();
        if (vB) vB.pause();
        setIsPlaying(false);
      }
    } else if (wasPlayingBeforeScrubRef.current) {
      wasPlayingBeforeScrubRef.current = false;
      if (viewMode === 'frame-ab') return;
      const inRange = vA.currentTime >= startTime - 0.08 && vA.currentTime <= endTime + 0.08;
      freePlayRef.current = !inRange;
      if (!inRange) {
        // User manually dragged outside trim range: do not auto-play
        return;
      }
      if (isReversePreview) {
        vA.pause();
        setIsPlaying(true);
        return;
      }
      if (viewMode === 'video-ab' && vB) {
        const targetB = Math.max(0, Math.min(jobResult?.duration || 0, vA.currentTime - startTime));
        vB.currentTime = targetB;
        Promise.all([vA.play(), vB.play()]).catch(() => {});
      } else {
        vA.play().catch(() => {});
      }
      setIsPlaying(true);
    } else {
      const inRange = vA.currentTime >= startTime - 0.08 && vA.currentTime <= endTime + 0.08;
      if (inRange) {
        freePlayRef.current = false;
      }
    }
  }, [isScrubbing, viewMode, startTime, jobResult, videoRef, isReversePreview, isPlaying]);

  // Apply forward playbackRate preview on original video when speed > 0,
  // and switch seamlessly if speed sign changes while playing
  useEffect(() => {
    const vA = videoRef.current;
    if (!vA) return;
    vA.playbackRate = speed > 0 ? speed : 1;

    if (isReversePreview && !vA.paused) {
      vA.pause();
      setIsPlaying(true);
    } else if (!isReversePreview && isPlaying && viewMode === 'original' && vA.paused) {
      vA.play().catch(() => {});
    }
  }, [speed, videoRef, media.streamUrl, isReversePreview, isPlaying, viewMode]);

  // Sync volume level across original, compressed, compareA, and reverse audio elements
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
    if (compressedRef.current) compressedRef.current.volume = volume;
    if (compareARef.current) compareARef.current.volume = volume;
    if (reverseAudioRef.current) reverseAudioRef.current.volume = volume;
  }, [volume, videoRef, viewMode, jobResult, compareJobA, reverseAudioUrl]);

  // Debounce reverse audio preview URL generation when speed < 0 in original preview
  useEffect(() => {
    const trimDuration = endTime - startTime;
    if (
      speed >= 0 ||
      viewMode !== 'original' ||
      !media.meta.audio ||
      trimDuration <= 0.05 ||
      trimDuration > 600
    ) {
      setReverseAudioUrl(null);
      if (reverseAudioRef.current) {
        reverseAudioRef.current.pause();
      }
      return;
    }

    if (isScrubbing) return;

    const timer = window.setTimeout(() => {
      const absSpd = Math.abs(speed).toFixed(2);
      setReverseAudioUrl(
        `/api/media/${media.id}/reverse-audio?start=${startTime.toFixed(2)}&end=${endTime.toFixed(2)}&speed=${absSpd}`
      );
    }, 150);

    return () => window.clearTimeout(timer);
  }, [media.id, media.meta.audio, startTime, endTime, speed, viewMode, isScrubbing]);

  // Drive reverse playback via requestAnimationFrame when speed < 0 in original preview
  useEffect(() => {
    const audio = reverseAudioRef.current;
    if (!isReversePreview || !isPlaying || isScrubbing) {
      if (audio && !audio.paused) {
        audio.pause();
      }
      return;
    }
    const vA = videoRef.current;
    if (!vA) return;

    vA.pause();
    let rafId = 0;
    let lastTs = performance.now();
    let pendingDt = 0;
    const absSpd = Math.abs(speed);

    if (audio && reverseAudioUrl && !freePlayRef.current) {
      const targetAudioTime = Math.max(0, (endTime - vA.currentTime) / absSpd);
      if (audio.readyState >= 1) {
        audio.currentTime = targetAudioTime;
      }
      audio.play().catch(() => {});
    }

    const step = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      pendingDt += dt;

      if (!vA.seeking && pendingDt > 0) {
        let next = vA.currentTime - pendingDt * absSpd;
        pendingDt = 0;

        const minBound = freePlayRef.current ? 0 : startTime;
        if (next <= minBound) {
          if (loopRange && !freePlayRef.current) {
            next = endTime;
            if (audio && reverseAudioUrl) {
              audio.currentTime = 0;
              if (audio.paused) audio.play().catch(() => {});
            }
          } else {
            vA.currentTime = minBound;
            onTimeUpdate(minBound);
            freePlayRef.current = false;
            if (audio && !audio.paused) audio.pause();
            setIsPlaying(false);
            return;
          }
        }
        vA.currentTime = next;
        onTimeUpdate(next);

        if (audio && reverseAudioUrl) {
          if (freePlayRef.current) {
            if (!audio.paused) audio.pause();
          } else if (audio.readyState >= 2) {
            const expectedAudioTime = Math.max(0, (endTime - next) / absSpd);
            if (Math.abs(audio.currentTime - expectedAudioTime) > 0.2) {
              audio.currentTime = expectedAudioTime;
            }
            if (audio.paused) audio.play().catch(() => {});
          }
        }
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      if (audio && !audio.paused) {
        audio.pause();
      }
    };
  }, [
    isReversePreview,
    isPlaying,
    isScrubbing,
    speed,
    startTime,
    endTime,
    loopRange,
    videoRef,
    onTimeUpdate,
    reverseAudioUrl,
  ]);

  // Keep compressed video (and compareJobA when in B1 vs B2 mode) synced when user seeks in video-ab mode
  useEffect(() => {
    if (viewMode !== 'video-ab') return;
    const vB = compressedRef.current;
    const vJobA = compareARef.current;
    if (!vB) return;

    const targetB = Math.max(0, Math.min(jobResult?.duration || 0, currentTime - abAnchorStart));
    if (Math.abs(vB.currentTime - targetB) > 0.12) {
      vB.currentTime = targetB;
    }
    if (isJobVsJob && vJobA && compareJobA?.result) {
      const targetA = Math.max(0, Math.min(compareJobA.result.duration || 0, currentTime - abAnchorStart));
      if (Math.abs(vJobA.currentTime - targetA) > 0.12) {
        vJobA.currentTime = targetA;
      }
    }
  }, [currentTime, viewMode, abAnchorStart, jobResult, isJobVsJob, compareJobA]);

  // Pause videos cleanly when switching compareJobA source
  useEffect(() => {
    const vA = videoRef.current;
    const vB = compressedRef.current;
    const vJobA = compareARef.current;
    if (vA && !vA.paused) vA.pause();
    if (vB && !vB.paused) vB.pause();
    if (vJobA && !vJobA.paused) vJobA.pause();
    setIsPlaying(false);
  }, [compareJobAId, activeJob?.id]);

  const updateSplitFromPointer = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = Math.min(98, Math.max(2, ((clientX - rect.left) / rect.width) * 100));
    setSplitPct(pct);
  };

  return (
    <div className="flex flex-col rounded-2xl border border-white/10 bg-salt-900/80 backdrop-blur-md overflow-hidden shadow-2xl">
      {/* Top Mode & Stats Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 bg-salt-950/50">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={viewMode === 'original' ? 'solid' : 'flat'}
            color={viewMode === 'original' ? 'primary' : 'default'}
            className="h-7 text-[13px]"
            startContent={<Eye className="h-3.5 w-3.5" />}
            onPress={() => onViewModeChange('original')}
          >
            原始预览
          </Button>
          <Button
            size="sm"
            variant={viewMode === 'frame-ab' ? 'solid' : 'flat'}
            color={viewMode === 'frame-ab' ? 'secondary' : 'default'}
            className="h-7 text-[13px]"
            isLoading={framePreviewLoading}
            startContent={!framePreviewLoading && <Sparkles className="h-3.5 w-3.5" />}
            onPress={onRequestFramePreview}
          >
            当前帧 A/B 预检
          </Button>
          {jobResult && (
            <Button
              size="sm"
              variant={viewMode === 'video-ab' ? 'solid' : 'flat'}
              color={viewMode === 'video-ab' ? 'success' : 'default'}
              className="h-7 text-[13px]"
              startContent={<SplitSquareHorizontal className="h-3.5 w-3.5" />}
              onPress={() => onViewModeChange('video-ab')}
            >
              成片同步 A/B 对比
            </Button>
          )}
          {viewMode === 'original' && onEditModeChange && (
            <>
              <div className="mx-1 h-4 w-px bg-white/15" />
              {editMode === 'crop' ? (
                <>
                  <Button
                    size="sm"
                    variant="solid"
                    color="success"
                    className="h-7 text-[12px] font-medium"
                    startContent={<Check className="h-3.5 w-3.5" />}
                    onPress={onSaveCrop}
                  >
                    保存剪裁
                  </Button>
                  <Button
                    size="sm"
                    variant="flat"
                    color="default"
                    className="h-7 text-[12px]"
                    startContent={<X className="h-3.5 w-3.5" />}
                    onPress={onCancelCrop}
                  >
                    取消剪裁
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="flat"
                  color={crop && !isCropFullFrame(crop) ? 'primary' : 'default'}
                  className="h-7 text-[12px]"
                  startContent={<Crop className="h-3.5 w-3.5" />}
                  onPress={onEnterCropMode}
                >
                  裁剪
                </Button>
              )}
              <Button
                size="sm"
                variant={editMode === 'mask' ? 'solid' : 'flat'}
                color={editMode === 'mask' ? 'warning' : 'default'}
                className="h-7 text-[12px]"
                startContent={<Shield className="h-3.5 w-3.5" />}
                onPress={() => onEditModeChange(editMode === 'mask' ? 'none' : 'mask')}
              >
                遮挡{masks.length > 0 ? ` (${masks.length})` : ''}
              </Button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono">
          <Chip size="sm" variant="flat" className="bg-white/5 text-slate-300 h-6">
            原片 {media.meta.video?.width}×{media.meta.video?.height} · {formatBytes(media.meta.size)}
          </Chip>
          {jobResult && (() => {
            const effPct =
              jobResult.segmentReductionPercent !== undefined
                ? jobResult.segmentReductionPercent
                : jobResult.reductionPercent;
            const isSmaller = effPct >= 0;
            return (
              <Chip size="sm" variant="flat" color={isSmaller ? 'success' : 'warning'} className="h-6">
                压后 {formatBytes(jobResult.outputSize)} (同区间 {isSmaller ? `-${effPct}%` : `+${Math.abs(effPct)}%`})
              </Chip>
            );
          })()}
        </div>
      </div>

      {/* A/B Inspection Toolbar (Zoom Loupe, Diff Heatmap, B1 vs B2, SSIM/PSNR Metrics) */}
      {isABMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-1.5 bg-salt-950/75 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {/* Split vs Difference mode */}
            <div className="flex items-center rounded-lg bg-white/5 p-0.5 border border-white/10">
              <Button
                size="sm"
                variant={abCompareStyle === 'split' ? 'solid' : 'light'}
                color={abCompareStyle === 'split' ? 'primary' : 'default'}
                className="h-6 min-w-0 px-2 text-[11px]"
                startContent={<SplitSquareHorizontal className="h-3 w-3" />}
                onPress={() => setAbCompareStyle('split')}
              >
                拉帘
              </Button>
              <Button
                size="sm"
                variant={abCompareStyle === 'diff' ? 'solid' : 'light'}
                color={abCompareStyle === 'diff' ? 'secondary' : 'default'}
                className="h-6 min-w-0 px-2 text-[11px]"
                startContent={<Layers className="h-3 w-3" />}
                onPress={() => setAbCompareStyle('diff')}
              >
                差值热力
              </Button>
            </div>

            {abCompareStyle === 'diff' && (
              <Button
                size="sm"
                variant={diffBoost ? 'flat' : 'light'}
                color={diffBoost ? 'warning' : 'default'}
                className="h-6 min-w-0 px-2 text-[11px] font-mono"
                onPress={() => setDiffBoost((v) => !v)}
              >
                {diffBoost ? '4x 差异放大: 开' : '4x 差异放大: 关'}
              </Button>
            )}

            {/* Synchronized Pixel Zoom Loupe */}
            <div className="flex items-center gap-1 rounded-lg bg-white/5 p-0.5 border border-white/10">
              <ZoomIn className="h-3 w-3 text-slate-400 ml-1.5 mr-0.5" />
              {ZOOM_LEVELS.map((lvl) => (
                <Button
                  key={lvl}
                  size="sm"
                  variant={zoom === lvl ? 'solid' : 'light'}
                  color={zoom === lvl ? 'primary' : 'default'}
                  className="h-6 min-w-0 px-2 text-[11px] font-mono"
                  onPress={() => handleSetZoom(lvl)}
                >
                  {lvl}x
                </Button>
              ))}
              {zoom > 1 && (
                <Tooltip content="重置缩放与平移">
                  <Button
                    size="sm"
                    isIconOnly
                    aria-label="重置缩放"
                    variant="light"
                    className="h-6 w-6 min-w-0 text-slate-400 hover:text-white"
                    onPress={() => handleSetZoom(1)}
                  >
                    <RotateCcw className="h-3 w-3" />
                  </Button>
                </Tooltip>
              )}
            </div>

            {/* B1 vs B2 selector when multiple completed jobs exist */}
            {viewMode === 'video-ab' && otherCompletedJobs.length > 0 && onCompareJobAChange && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">A 侧:</span>
                <Select
                  aria-label="选择 A 侧对比源"
                  size="sm"
                  variant="bordered"
                  className="w-44"
                  classNames={{ trigger: 'h-6 min-h-6 py-0', value: 'text-[11px] font-mono' }}
                  selectedKeys={[compareJobA ? compareJobA.id : '__original__']}
                  onSelectionChange={(keys) => {
                    const val = Array.from(keys)[0] as string;
                    if (!val || val === '__original__') onCompareJobAChange(null);
                    else onCompareJobAChange(val);
                  }}
                >
                  {[
                    <SelectItem key="__original__" textValue="原片 (Original)">
                      原片 (Original)
                    </SelectItem>,
                    ...otherCompletedJobs.map((j) => (
                      <SelectItem
                        key={j.id}
                        textValue={`${formatJobShortLabel(j)} · ${formatBytes(j.result?.outputSize || 0)}`}
                      >
                        {formatJobShortLabel(j)} · {formatBytes(j.result?.outputSize || 0)}
                      </SelectItem>
                    )),
                  ]}
                </Select>
              </div>
            )}
          </div>

          {/* Objective SSIM / PSNR Metrics */}
          {viewMode === 'video-ab' && activeJob && !isJobVsJob && onComputeMetrics && (
            <div className="flex items-center gap-2">
              {jobResult?.metrics ? (
                <Tooltip
                  content={`抽样区间 ${jobResult.metrics.sampledDurationSec}s / ${jobResult.metrics.fullDurationSec}s · SSIM 越接近 100% 越保真，PSNR > 40 dB 通常肉眼无损`}
                >
                  <Chip size="sm" variant="flat" color="secondary" className="h-6 font-mono text-[11px]">
                    {jobResult.metrics.ssim !== null ? `SSIM ${(jobResult.metrics.ssim * 100).toFixed(2)}%` : ''}
                    {jobResult.metrics.ssim !== null &&
                    (jobResult.metrics.psnr !== null || jobResult.metrics.psnrInfinite)
                      ? ' · '
                      : ''}
                    {jobResult.metrics.psnrInfinite
                      ? 'PSNR ∞ (无损)'
                      : jobResult.metrics.psnr !== null
                        ? `PSNR ${jobResult.metrics.psnr} dB`
                        : ''}
                  </Chip>
                </Tooltip>
              ) : (
                <Button
                  size="sm"
                  variant="flat"
                  color="secondary"
                  className="h-6 text-[11px] font-mono"
                  isLoading={metricsLoadingJobId === activeJob.id}
                  startContent={metricsLoadingJobId !== activeJob.id && <Gauge className="h-3 w-3" />}
                  onPress={() => onComputeMetrics(activeJob.id)}
                >
                  计算 SSIM / PSNR
                </Button>
              )}
              {metricsError && <span className="text-[11px] text-rose-400">{metricsError}</span>}
            </div>
          )}
        </div>
      )}

      {/* Video / Split-Screen Stage */}
      <div
        ref={stageRef}
        onPointerDown={(e) => {
          if (zoom > 1 && editMode === 'none' && !draggingSplit) {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            panDragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origPanX: pan.x,
              origPanY: pan.y,
              moved: false,
            };
            setIsPanning(true);
          }
        }}
        onPointerMove={(e) => {
          if (draggingSplit) {
            updateSplitFromPointer(e.clientX);
            return;
          }
          if (panDragRef.current && zoom > 1) {
            const dx = e.clientX - panDragRef.current.startX;
            const dy = e.clientY - panDragRef.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
              panDragRef.current.moved = true;
            }
            setPan(clampPan(panDragRef.current.origPanX + dx, panDragRef.current.origPanY + dy, zoom));
          }
        }}
        onPointerUp={() => {
          setDraggingSplit(false);
          if (panDragRef.current) {
            panDragRef.current = null;
            setIsPanning(false);
          }
        }}
        className={`relative aspect-video w-full bg-black flex items-center justify-center overflow-hidden select-none ${
          zoom > 1 && editMode === 'none' ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''
        }`}
      >
        {/* Hidden low-bitrate reverse audio preview track */}
        <audio
          ref={reverseAudioRef}
          src={reverseAudioUrl || undefined}
          muted={muted}
          preload="auto"
          onCanPlay={() => {
            const audio = reverseAudioRef.current;
            const vA = videoRef.current;
            if (!audio || !vA) return;
            audio.volume = volume;
            if (isReversePreview && isPlaying && !isScrubbing && !freePlayRef.current && audio.paused) {
              audio.currentTime = Math.max(0, (endTime - vA.currentTime) / Math.abs(speed));
              audio.play().catch(() => {});
            }
          }}
          className="hidden"
        />

        {/* Shared A/B Viewport Container (enables exact diff blending + synchronized pixel zoom) */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={
            isABMode && abCompareStyle === 'diff'
              ? {
                  isolation: 'isolate',
                  filter: diffBoost ? 'brightness(4) contrast(2.2)' : undefined,
                }
              : undefined
          }
        >
          {/* Layer A Wrapper */}
          <div className="absolute inset-0 overflow-hidden">
            <div
              className="relative h-full w-full flex items-center justify-center"
              style={
                zoom > 1 && editMode === 'none'
                  ? {
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      transformOrigin: 'center center',
                    }
                  : undefined
              }
            >
              {/* Original Video (always mounted for smooth timeline scrubbing; crop-aligned in original & video-ab modes) */}
              {(() => {
                const vw = media.meta.video?.width || 0;
                const vh = media.meta.video?.height || 0;
                const effectiveCrop = viewMode === 'video-ab' ? (activeJob?.options.crop ?? crop) : crop;
                const applyCropPreview =
                  editMode !== 'crop' &&
                  !isJobVsJob &&
                  Boolean(effectiveCrop) &&
                  !isCropFullFrame(effectiveCrop) &&
                  stageSize !== null &&
                  vw > 0 &&
                  vh > 0;

                let wrapperStyle: React.CSSProperties | undefined;
                let innerVideoStyle: React.CSSProperties | undefined;

                if (applyCropPreview && effectiveCrop && stageSize) {
                  const { width: cw, height: ch } = stageSize;
                  const croppedAspect = (effectiveCrop.w * vw) / Math.max(1, effectiveCrop.h * vh);
                  const containerAspect = cw / ch;
                  let boxW = cw;
                  let boxH = ch;
                  let boxLeft = 0;
                  let boxTop = 0;
                  if (croppedAspect > containerAspect) {
                    boxW = cw;
                    boxH = cw / croppedAspect;
                    boxTop = (ch - boxH) / 2;
                  } else {
                    boxH = ch;
                    boxW = ch * croppedAspect;
                    boxLeft = (cw - boxW) / 2;
                  }
                  const fullW = boxW / effectiveCrop.w;
                  const fullH = boxH / effectiveCrop.h;
                  wrapperStyle = {
                    position: 'absolute',
                    left: boxLeft,
                    top: boxTop,
                    width: boxW,
                    height: boxH,
                    overflow: 'hidden',
                  };
                  innerVideoStyle = {
                    position: 'absolute',
                    left: -effectiveCrop.x * fullW,
                    top: -effectiveCrop.y * fullH,
                    width: fullW,
                    height: fullH,
                    maxWidth: 'none',
                    maxHeight: 'none',
                  };
                }

                const hideOriginalVideo = viewMode === 'frame-ab' || isJobVsJob;
                const videoEl = (
                  <video
                    ref={videoRef}
                    src={media.streamUrl}
                    muted={muted || viewMode === 'video-ab'}
                    playsInline
                    onTimeUpdate={isJobVsJob ? undefined : handleTimeUpdate}
                    onPlay={() => {
                      if (!isJobVsJob) setIsPlaying(true);
                    }}
                    onPause={() => {
                      if (!isReversePreview && !isJobVsJob) setIsPlaying(false);
                    }}
                    onEnded={() => {
                      if (!isJobVsJob) {
                        freePlayRef.current = false;
                        setIsPlaying(false);
                      }
                    }}
                    onClick={editMode === 'none' && zoom === 1 ? togglePlay : undefined}
                    style={innerVideoStyle}
                    className={`${applyCropPreview ? '' : 'h-full w-full object-contain'} ${
                      editMode === 'none' && zoom === 1 ? 'cursor-pointer' : ''
                    } ${hideOriginalVideo ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
                  />
                );

                return applyCropPreview ? <div style={wrapperStyle}>{videoEl}</div> : videoEl;
              })()}

              {/* Job A Video Layer (for B1 vs B2 comparison) */}
              {isJobVsJob && compareJobA?.result && (
                <video
                  ref={compareARef}
                  src={compareJobA.result.streamUrl}
                  muted
                  playsInline
                  loop={loopRange}
                  onTimeUpdate={() => {
                    const vJobA = compareARef.current;
                    if (vJobA) onTimeUpdate(abAnchorStart + vJobA.currentTime);
                  }}
                  onEnded={() => setIsPlaying(false)}
                  onClick={zoom === 1 ? togglePlay : undefined}
                  className={`absolute inset-0 h-full w-full object-contain ${zoom === 1 ? 'cursor-pointer' : ''}`}
                />
              )}

              {/* Instant Frame A Image */}
              {viewMode === 'frame-ab' && framePreview && (
                <img
                  src={framePreview.originalUrl}
                  alt="Original Frame A"
                  className="absolute inset-0 h-full w-full object-contain"
                  draggable={false}
                />
              )}
            </div>
          </div>

          {/* Layer B Wrapper (clipped on untransformed stage coordinates so split seam matches 100% at any zoom!) */}
          {(viewMode === 'video-ab' && jobResult) || (viewMode === 'frame-ab' && framePreview) ? (
            <div
              className="absolute inset-0 overflow-hidden"
              style={
                abCompareStyle === 'diff'
                  ? { mixBlendMode: 'difference' }
                  : { clipPath: `inset(0 0 0 ${splitPct}%)` }
              }
            >
              <div
                className="relative h-full w-full flex items-center justify-center"
                style={
                  zoom > 1 && editMode === 'none'
                    ? {
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                        transformOrigin: 'center center',
                      }
                    : undefined
                }
              >
                {viewMode === 'video-ab' && jobResult && (
                  <video
                    ref={compressedRef}
                    src={jobResult.streamUrl}
                    muted={muted}
                    playsInline
                    loop={loopRange}
                    onClick={zoom === 1 ? togglePlay : undefined}
                    className={`absolute inset-0 h-full w-full object-contain ${zoom === 1 ? 'cursor-pointer' : ''}`}
                  />
                )}
                {viewMode === 'frame-ab' && framePreview && (
                  <img
                    src={framePreview.compressedUrl}
                    alt="Compressed Frame B"
                    className="absolute inset-0 h-full w-full object-contain"
                    draggable={false}
                  />
                )}
              </div>
            </div>
          ) : null}
        </div>

        {viewMode === 'original' && onDraftCropChange && onMasksChange && onSelectMask && onCreateMask && (
          <VideoTransformOverlay
            stageRef={stageRef}
            videoWidth={media.meta.video?.width || 0}
            videoHeight={media.meta.video?.height || 0}
            currentTime={currentTime}
            editMode={editMode}
            crop={crop}
            draftCrop={draftCrop}
            cropAspect={cropAspect}
            onDraftCropChange={onDraftCropChange}
            masks={masks}
            selectedMaskId={selectedMaskId}
            onSelectMask={onSelectMask}
            onMasksChange={onMasksChange}
            onCreateMask={onCreateMask}
          />
        )}

        {/* Split-Screen Wipe Handle & A/B Badges */}
        {isABMode && (
          <>
            <div className="pointer-events-none absolute top-3 left-3 z-20 rounded-md bg-black/70 backdrop-blur px-2.5 py-1 text-xs font-mono text-sky-300 border border-sky-400/30">
              {isJobVsJob && compareJobA?.result
                ? `A · ${formatJobShortLabel(compareJobA)} (${formatBitrate(compareJobA.result.bitrate)})`
                : `A · 原画 (${formatBitrate(media.meta.bitrate)})`}
            </div>
            <div className="pointer-events-none absolute top-3 right-3 z-20 rounded-md bg-black/70 backdrop-blur px-2.5 py-1 text-xs font-mono text-emerald-300 border border-emerald-400/30">
              {abCompareStyle === 'diff'
                ? `差值热力图 · 越暗越接近原画${diffBoost ? ' (4x)' : ''}`
                : `B · ${activeJob && viewMode === 'video-ab' ? formatJobShortLabel(activeJob) : '压缩后'} ${
                    jobResult && viewMode === 'video-ab' ? `(${formatBitrate(jobResult.bitrate)})` : '(当前参数预检)'
                  }`}
            </div>

            {zoom > 1 && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-20 rounded-md bg-black/70 backdrop-blur px-2 py-0.5 text-[11px] font-mono text-amber-300 border border-amber-400/30">
                放大 {zoom}x · 拖拽画面平移
              </div>
            )}

            {abCompareStyle === 'split' && (
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  setDraggingSplit(true);
                  updateSplitFromPointer(e.clientX);
                }}
                style={{ left: `${splitPct}%` }}
                className="absolute inset-y-0 z-30 -ml-3 w-6 cursor-ew-resize flex items-center justify-center touch-none"
              >
                <div className="h-full w-[2px] bg-white/90 shadow-[0_0_12px_rgba(255,255,255,0.85)]" />
                <div className="absolute h-9 w-9 rounded-full bg-salt-950/90 border-2 border-white flex items-center justify-center shadow-xl">
                  <SplitSquareHorizontal className="h-4 w-4 text-white" />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Transport Bar */}
      <div className="flex items-center justify-between border-t border-white/10 px-4 py-2 bg-salt-950/60">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            isIconOnly
            aria-label={isPlaying ? '暂停播放' : '开始播放'}
            title={isPlaying ? '暂停播放 (Space)' : '开始播放 (Space)'}
            radius="full"
            variant="flat"
            color="primary"
            className="h-8 w-8 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-400/30"
            onPress={togglePlay}
            isDisabled={viewMode === 'frame-ab'}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
          </Button>
          <span className="font-mono text-[13px] text-slate-300 ml-1">
            {formatTimecode(currentTime)}
          </span>
          {speed !== 1 && (
            <Chip
              size="sm"
              variant="flat"
              color={speed < 0 ? 'warning' : 'primary'}
              className="h-5 font-mono text-[11px]"
            >
              {speed < 0 ? `倒放 ${speed}x` : `${speed}x`}
            </Chip>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Tooltip content="区间循环播放">
            <Button
              size="sm"
              isIconOnly
              aria-label={loopRange ? '关闭区间循环播放' : '开启区间循环播放'}
              variant={loopRange ? 'flat' : 'light'}
              color={loopRange ? 'primary' : 'default'}
              className="h-8 w-8"
              onPress={() => setLoopRange((v) => !v)}
            >
              <Repeat className="h-4 w-4" />
            </Button>
          </Tooltip>
          <Popover placement="top-end" backdrop="transparent">
            <PopoverTrigger>
              <Button
                size="sm"
                isIconOnly
                aria-label={muted || volume === 0 ? '音量 (已静音)' : `音量 (${Math.round(volume * 100)}%)`}
                title={muted || volume === 0 ? '音量 · 已静音' : `音量 · ${Math.round(volume * 100)}%`}
                variant={muted ? 'flat' : 'light'}
                color={muted ? 'danger' : 'default'}
                className={`h-8 w-8 ${muted ? '' : 'text-slate-300'}`}
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : volume < 0.5 ? (
                  <Volume1 className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-56 border border-white/15 bg-salt-900/95 px-3 py-2.5 backdrop-blur-xl shadow-2xl">
              <div className="flex w-full items-center gap-2.5">
                <Button
                  size="sm"
                  isIconOnly
                  aria-label={muted ? '取消静音' : '静音'}
                  title={muted ? '取消静音' : '静音'}
                  variant={muted ? 'solid' : 'flat'}
                  color={muted ? 'danger' : 'default'}
                  className="h-7 w-7 shrink-0"
                  onPress={() => setMuted((v) => !v)}
                >
                  <NoHonkingIcon className="h-4 w-4" />
                </Button>
                <Slider
                  aria-label="音量大小"
                  size="sm"
                  step={1}
                  minValue={0}
                  maxValue={100}
                  value={muted ? 0 : Math.round(volume * 100)}
                  color={muted ? 'danger' : 'primary'}
                  className="flex-1"
                  onChange={(val) => {
                    const pct = Number(val);
                    const nextVol = Math.min(1, Math.max(0, pct / 100));
                    setVolume(nextVol);
                    if (nextVol > 0 && muted) setMuted(false);
                    if (nextVol === 0 && !muted) setMuted(true);
                  }}
                />
                <span className="w-9 text-right font-mono text-[11px] text-slate-300">
                  {muted ? 0 : Math.round(volume * 100)}%
                </span>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </div>
  );
};
