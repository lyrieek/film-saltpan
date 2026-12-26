import React, { useEffect, useRef, useState } from 'react';
import { Button, Chip, Popover, PopoverContent, PopoverTrigger, Slider, Tooltip } from '@heroui/react';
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
} from 'lucide-react';
import type { CropAspectPreset, CropRect, FrameABPreview, JobResult, MaskRegion, MediaRecord } from '../types';
import { formatBitrate, formatBytes, formatTimecode } from '../utils/format';
import { isCropFullFrame, VideoTransformOverlay, type StageEditMode } from './VideoTransformOverlay';

export type PlayerViewMode = 'original' | 'frame-ab' | 'video-ab';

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
  const reverseAudioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wasPlayingBeforeScrubRef = useRef(false);
  const prevScrubbingRef = useRef(false);
  const freePlayRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [reverseAudioUrl, setReverseAudioUrl] = useState<string | null>(null);
  const [splitPct, setSplitPct] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null);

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

  // Sync play/pause between Original and Compressed in video-ab mode, or drive reverse preview
  const togglePlay = () => {
    const vA = videoRef.current;
    const vB = compressedRef.current;
    if (!vA || viewMode === 'frame-ab') return;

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
        // Align original to startTime + vB.currentTime
        freePlayRef.current = false;
        if (vB.ended) vB.currentTime = 0;
        vA.currentTime = startTime + vB.currentTime;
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

  // Sync volume level across original, compressed, and reverse audio elements
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
    if (compressedRef.current) compressedRef.current.volume = volume;
    if (reverseAudioRef.current) reverseAudioRef.current.volume = volume;
  }, [volume, videoRef, viewMode, jobResult, reverseAudioUrl]);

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

  // Keep compressed video synced when user seeks in video-ab mode
  useEffect(() => {
    if (viewMode !== 'video-ab') return;
    const vA = videoRef.current;
    const vB = compressedRef.current;
    if (!vA || !vB) return;

    const targetB = Math.max(0, Math.min(jobResult?.duration || 0, currentTime - startTime));
    if (Math.abs(vB.currentTime - targetB) > 0.12) {
      vB.currentTime = targetB;
    }
  }, [currentTime, viewMode, startTime, jobResult]);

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

      {/* Video / Split-Screen Stage */}
      <div
        ref={stageRef}
        onPointerMove={(e) => {
          if (draggingSplit) updateSplitFromPointer(e.clientX);
        }}
        onPointerUp={() => setDraggingSplit(false)}
        className="relative aspect-video w-full bg-black flex items-center justify-center overflow-hidden select-none"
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

        {/* Original Video (always mounted for smooth timeline scrubbing; clipped when crop is saved) */}
        {(() => {
          const vw = media.meta.video?.width || 0;
          const vh = media.meta.video?.height || 0;
          const applyCropPreview =
            editMode !== 'crop' &&
            Boolean(crop) &&
            !isCropFullFrame(crop) &&
            stageSize !== null &&
            vw > 0 &&
            vh > 0;

          let wrapperStyle: React.CSSProperties | undefined;
          let innerVideoStyle: React.CSSProperties | undefined;

          if (applyCropPreview && crop && stageSize) {
            const { width: cw, height: ch } = stageSize;
            const croppedAspect = (crop.w * vw) / Math.max(1, crop.h * vh);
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
            const fullW = boxW / crop.w;
            const fullH = boxH / crop.h;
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
              left: -crop.x * fullW,
              top: -crop.y * fullH,
              width: fullW,
              height: fullH,
              maxWidth: 'none',
              maxHeight: 'none',
            };
          }

          const videoEl = (
            <video
              ref={videoRef}
              src={media.streamUrl}
              muted={muted || viewMode === 'video-ab'}
              playsInline
              onTimeUpdate={handleTimeUpdate}
              onPlay={() => setIsPlaying(true)}
              onPause={() => {
                if (!isReversePreview) setIsPlaying(false);
              }}
              onEnded={() => {
                freePlayRef.current = false;
                setIsPlaying(false);
              }}
              onClick={editMode === 'none' ? togglePlay : undefined}
              style={innerVideoStyle}
              className={`${applyCropPreview ? '' : 'h-full w-full object-contain'} ${
                editMode === 'none' ? 'cursor-pointer' : ''
              } ${viewMode === 'frame-ab' ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
            />
          );

          return applyCropPreview ? <div style={wrapperStyle}>{videoEl}</div> : videoEl;
        })()}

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

        {/* Compressed Video Overlay (clipped right side in video-ab mode) */}
        {viewMode === 'video-ab' && jobResult && (
          <video
            ref={compressedRef}
            src={jobResult.streamUrl}
            muted={muted}
            playsInline
            loop={loopRange}
            onClick={togglePlay}
            style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
            className="absolute inset-0 h-full w-full object-contain cursor-pointer"
          />
        )}

        {/* Instant Frame A/B Overlay */}
        {viewMode === 'frame-ab' && framePreview && (
          <>
            <img
              src={framePreview.originalUrl}
              alt="Original Frame A"
              className="absolute inset-0 h-full w-full object-contain"
              draggable={false}
            />
            <img
              src={framePreview.compressedUrl}
              alt="Compressed Frame B"
              style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
              className="absolute inset-0 h-full w-full object-contain"
              draggable={false}
            />
          </>
        )}

        {/* Split-Screen Wipe Handle & A/B Badges */}
        {(viewMode === 'video-ab' || (viewMode === 'frame-ab' && framePreview)) && (
          <>
            <div className="pointer-events-none absolute top-3 left-3 z-20 rounded-md bg-black/70 backdrop-blur px-2.5 py-1 text-xs font-mono text-sky-300 border border-sky-400/30">
              A · 原画 ({formatBitrate(media.meta.bitrate)})
            </div>
            <div className="pointer-events-none absolute top-3 right-3 z-20 rounded-md bg-black/70 backdrop-blur px-2.5 py-1 text-xs font-mono text-emerald-300 border border-emerald-400/30">
              B · 压缩后 {jobResult ? `(${formatBitrate(jobResult.bitrate)})` : '(当前参数预检)'}
            </div>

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
