import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tooltip } from '@heroui/react';
import { Scissors, Volume2, VolumeX, RotateCcw, Search, Loader2 } from 'lucide-react';
import type { SpriteInfo, WaveformInfo } from '../types';
import { formatTimecode } from '../utils/format';

interface TimelineProps {
  mediaId?: string;
  duration: number;
  currentTime: number;
  startTime: number;
  endTime: number;
  sprite: SpriteInfo;
  waveform: WaveformInfo;
  onSeek: (time: number) => void;
  onRangeChange: (start: number, end: number) => void;
  onFindSegment?: (direction: 'prev' | 'next') => void;
  segmentSearching?: 'prev' | 'next' | null;
  segmentNotice?: string | null;
  onScrubStart?: () => void;
  onScrubEnd?: () => void;
}

type DragMode = 'playhead' | 'start' | 'end' | 'range' | null;
type ZoomDragMode = 'playhead' | 'start' | 'end' | null;

export const Timeline: React.FC<TimelineProps> = ({
  mediaId,
  duration,
  currentTime,
  startTime,
  endTime,
  sprite,
  waveform,
  onSeek,
  onRangeChange,
  onFindSegment,
  segmentSearching = null,
  segmentNotice = null,
  onScrubStart,
  onScrubEnd,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const zoomTrackRef = useRef<HTMLDivElement>(null);
  const [dragMode, setDragMode] = useState<DragMode>(null);
  const [zoomDragMode, setZoomDragMode] = useState<ZoomDragMode>(null);
  const [hoverInfo, setHoverInfo] = useState<{ xPct: number; time: number; frameIdx: number } | null>(null);
  const dragOriginRef = useRef<{ clientX: number; start: number; end: number }>({
    clientX: 0,
    start: startTime,
    end: endTime,
  });
  const zoomOriginRef = useRef<{ windowStart: number; windowLen: number }>({
    windowStart: 0,
    windowLen: 15,
  });

  const safeDuration = Math.max(duration, 0.1);
  const startPct = (startTime / safeDuration) * 100;
  const endPct = (endTime / safeDuration) * 100;
  const playheadPct = (Math.min(safeDuration, Math.max(0, currentTime)) / safeDuration) * 100;

  // 15-second precision window: stays still while dragging inside 15s track,
  // and gradually centers the playhead as playback advances.
  const zoomWindowLen = Math.min(15, safeDuration);
  const maxZoomStart = Math.max(0, safeDuration - zoomWindowLen);
  const [zoomWindowStart, setZoomWindowStart] = useState(0);
  const [loadedZoomStrip, setLoadedZoomStrip] = useState<{
    url: string;
    start: number;
    span: number;
    count: number;
  } | null>(null);
  const zoomStripStateRef = useRef<{
    sessionId: number;
    inFlight: boolean;
    lastRequestedStart: number | null;
    lastRequestedSpan: number | null;
    settleTimer: number | null;
    latestWanted: { mediaId: string; qStart: number; span: number; active: boolean } | null;
  }>({
    sessionId: 0,
    inFlight: false,
    lastRequestedStart: null,
    lastRequestedSpan: null,
    settleTimer: null,
    latestWanted: null,
  });
  const prevTimeRef = useRef(currentTime);

  useEffect(() => {
    if (safeDuration <= 15) {
      setZoomWindowStart(0);
      prevTimeRef.current = currentTime;
      return;
    }

    // Do not shift the 15s window while the user is actively dragging inside it
    if (zoomDragMode) {
      prevTimeRef.current = currentTime;
      return;
    }

    const prevTime = prevTimeRef.current;
    prevTimeRef.current = currentTime;
    const delta = currentTime - prevTime;
    const idealStart = Math.min(maxZoomStart, Math.max(0, currentTime - 7.5));

    setZoomWindowStart((prevStart) => {
      // If playhead jumped outside the visible 15s window (e.g. main timeline seek or loop), re-center
      if (currentTime < prevStart || currentTime > prevStart + zoomWindowLen) {
        return idealStart;
      }

      // If user is scrubbing on the top main timeline (large jump), re-center
      if (dragMode === 'playhead' || dragMode === 'start' || dragMode === 'end') {
        return idealStart;
      }

      // During normal forward playback (small positive delta), gradually center the playhead
      if (delta > 0 && delta < 1.0) {
        const offset = currentTime - prevStart;
        if (offset < 7.5) {
          // Playhead is left of center: hold window still until it reaches 7.5s
          return prevStart;
        }
        // Playhead is at or right of center: smoothly catch up toward idealStart
        const next = prevStart + (idealStart - prevStart) * 0.28;
        const snapped = Math.abs(idealStart - next) < 0.02 ? idealStart : next;
        return Math.min(maxZoomStart, Math.max(0, snapped));
      }

      // During reverse playback (small negative delta), gradually center the playhead
      if (delta < 0 && delta > -1.0) {
        const offset = currentTime - prevStart;
        if (offset > 7.5) {
          // Playhead is right of center: hold window still until it reaches 7.5s
          return prevStart;
        }
        // Playhead is at or left of center: smoothly catch up toward idealStart
        const next = prevStart + (idealStart - prevStart) * 0.28;
        const snapped = Math.abs(idealStart - next) < 0.02 ? idealStart : next;
        return Math.min(maxZoomStart, Math.max(0, snapped));
      }

      return prevStart;
    });
  }, [currentTime, safeDuration, maxZoomStart, zoomWindowLen, zoomDragMode, dragMode]);

  const zoomWindowEnd = Math.min(safeDuration, zoomWindowStart + zoomWindowLen);
  const zoomPlayheadPct =
    ((Math.min(zoomWindowEnd, Math.max(zoomWindowStart, currentTime)) - zoomWindowStart) /
      Math.max(0.1, zoomWindowLen)) *
    100;
  const hasZoomStart = startTime >= zoomWindowStart && startTime <= zoomWindowEnd;
  const hasZoomEnd = endTime >= zoomWindowStart && endTime <= zoomWindowEnd;
  const zoomStartPct = ((startTime - zoomWindowStart) / Math.max(0.1, zoomWindowLen)) * 100;
  const zoomEndPct = ((endTime - zoomWindowStart) / Math.max(0.1, zoomWindowLen)) * 100;
  const zoomVisStartPct =
    ((Math.max(zoomWindowStart, Math.min(zoomWindowEnd, startTime)) - zoomWindowStart) /
      Math.max(0.1, zoomWindowLen)) *
    100;
  const zoomVisEndPct =
    ((Math.max(zoomWindowStart, Math.min(zoomWindowEnd, endTime)) - zoomWindowStart) /
      Math.max(0.1, zoomWindowLen)) *
    100;

  // Sample ~14 evenly centered thumbnails from the sprite sheet for the strip
  const stripFrames = useMemo(() => {
    const stripCount = Math.min(14, sprite.count);
    const items = [];
    for (let i = 0; i < stripCount; i++) {
      const idx = Math.min(sprite.count - 1, Math.floor(((i + 0.5) / stripCount) * sprite.count));
      const col = idx % sprite.cols;
      const row = Math.floor(idx / sprite.cols);
      items.push({ idx, col, row });
    }
    return items;
  }, [sprite]);

  const timeFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * safeDuration;
  };

  const handlePointerDown = (mode: DragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (!dragMode) onScrubStart?.();
    setDragMode(mode);
    dragOriginRef.current = { clientX: e.clientX, start: startTime, end: endTime };

    if (mode === 'playhead') {
      onSeek(timeFromClientX(e.clientX));
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0) {
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const hoverTime = ratio * safeDuration;
      const frameIdx = Math.min(sprite.count - 1, Math.max(0, Math.floor(hoverTime / sprite.interval)));
      setHoverInfo({ xPct: ratio * 100, time: hoverTime, frameIdx });
    }

    if (!dragMode) return;
    const minGap = Math.min(0.25, safeDuration * 0.05);

    if (dragMode === 'playhead') {
      onSeek(timeFromClientX(e.clientX));
    } else if (dragMode === 'start') {
      const t = Math.min(endTime - minGap, Math.max(0, timeFromClientX(e.clientX)));
      onRangeChange(t, endTime);
      onSeek(t);
    } else if (dragMode === 'end') {
      const t = Math.max(startTime + minGap, Math.min(safeDuration, timeFromClientX(e.clientX)));
      onRangeChange(startTime, t);
      onSeek(t);
    } else if (dragMode === 'range' && rect && rect.width > 0) {
      const deltaSec = ((e.clientX - dragOriginRef.current.clientX) / rect.width) * safeDuration;
      const span = dragOriginRef.current.end - dragOriginRef.current.start;
      let nextStart = dragOriginRef.current.start + deltaSec;
      if (nextStart < 0) nextStart = 0;
      if (nextStart + span > safeDuration) nextStart = safeDuration - span;
      onRangeChange(nextStart, nextStart + span);
    }
  };

  const handlePointerUp = () => {
    if (!dragMode) return;
    setDragMode(null);
    onScrubEnd?.();
  };

  // --- 15s Precision Zoom Track Handlers ---
  const zoomTimeFromClientX = (clientX: number, useOrigin = false): number => {
    const rect = zoomTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return zoomWindowStart;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const wStart = useOrigin ? zoomOriginRef.current.windowStart : zoomWindowStart;
    const wLen = useOrigin ? zoomOriginRef.current.windowLen : zoomWindowLen;
    return Math.min(safeDuration, Math.max(0, wStart + ratio * wLen));
  };

  const handleZoomPointerDown = (mode: ZoomDragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (!zoomDragMode) onScrubStart?.();
    setZoomDragMode(mode);
    zoomOriginRef.current = { windowStart: zoomWindowStart, windowLen: zoomWindowLen };
    if (mode === 'playhead') {
      onSeek(zoomTimeFromClientX(e.clientX, true));
    }
  };

  const handleZoomPointerMove = (e: React.PointerEvent) => {
    if (!zoomDragMode) return;
    const minGap = Math.min(0.25, safeDuration * 0.05);
    const t = zoomTimeFromClientX(e.clientX, true);

    if (zoomDragMode === 'playhead') {
      onSeek(t);
    } else if (zoomDragMode === 'start') {
      const nextStart = Math.min(endTime - minGap, Math.max(0, t));
      onRangeChange(nextStart, endTime);
      onSeek(nextStart);
    } else if (zoomDragMode === 'end') {
      const nextEnd = Math.max(startTime + minGap, Math.min(safeDuration, t));
      onRangeChange(startTime, nextEnd);
      onSeek(nextEnd);
    }
  };

  const handleZoomPointerUp = () => {
    if (!zoomDragMode) return;
    setZoomDragMode(null);
    onScrubEnd?.();
  };

  // Downsample main timeline waveform to <= 200 crisp bars
  const mainPeaks = useMemo(() => {
    if (!waveform.hasAudio || waveform.peaks.length === 0) return [];
    const maxBars = 200;
    if (waveform.peaks.length <= maxBars) return waveform.peaks;
    const step = waveform.peaks.length / maxBars;
    const out: number[] = [];
    for (let i = 0; i < maxBars; i++) {
      const a = Math.floor(i * step);
      const b = Math.min(waveform.peaks.length, Math.max(a + 1, Math.floor((i + 1) * step)));
      let peak = 0;
      for (let j = a; j < b; j++) {
        if (waveform.peaks[j] > peak) peak = waveform.peaks[j];
      }
      out.push(peak);
    }
    return out;
  }, [waveform]);

  // Build smooth mirrored SVG waveform envelope + 1-second ruler ticks for the 15s zoom window
  const zoomWave = useMemo(() => {
    const ticks: Array<{ sec: number; xPct: number; major: boolean }> = [];
    const firstTick = Math.ceil(zoomWindowStart);
    for (let s = firstTick; s <= Math.floor(zoomWindowEnd); s++) {
      const xPct = ((s - zoomWindowStart) / Math.max(0.1, zoomWindowLen)) * 100;
      if (xPct > 1 && xPct < 99) {
        ticks.push({ sec: s, xPct, major: s % 5 === 0 });
      }
    }

    if (!waveform.hasAudio || waveform.peaks.length === 0) {
      return { hasData: false, areaPath: '', topStroke: '', bottomStroke: '', ticks };
    }

    const total = waveform.peaks.length;
    const startIdxFloat = (zoomWindowStart / safeDuration) * (total - 1);
    const endIdxFloat = (zoomWindowEnd / safeDuration) * (total - 1);
    const sampleCount = 120;
    const pts: Array<{ x: number; amp: number }> = [];

    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      const idx = startIdxFloat + t * (endIdxFloat - startIdxFloat);
      const i0 = Math.max(0, Math.min(total - 1, Math.floor(idx)));
      const i1 = Math.max(0, Math.min(total - 1, Math.ceil(idx)));
      const frac = idx - i0;
      const raw = waveform.peaks[i0] * (1 - frac) + waveform.peaks[i1] * frac;
      // Gentle perceptual curve so quiet passages remain legible without clipping loud ones
      const curved = Math.pow(Math.min(1, Math.max(0, raw)), 0.85);
      pts.push({ x: t * 1000, amp: Math.max(2.5, curved * 44) });
    }

    const buildSmoothLine = (sign: -1 | 1) => {
      if (pts.length === 0) return '';
      let d = `M ${pts[0].x.toFixed(1)} ${(50 + sign * pts[0].amp).toFixed(1)}`;
      for (let i = 1; i < pts.length - 1; i++) {
        const cx = pts[i].x;
        const cy = 50 + sign * pts[i].amp;
        const nx = (pts[i].x + pts[i + 1].x) / 2;
        const ny = 50 + sign * ((pts[i].amp + pts[i + 1].amp) / 2);
        d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${nx.toFixed(1)} ${ny.toFixed(1)}`;
      }
      const last = pts[pts.length - 1];
      d += ` L ${last.x.toFixed(1)} ${(50 + sign * last.amp).toFixed(1)}`;
      return d;
    };

    const topStroke = buildSmoothLine(-1);
    const bottomStroke = buildSmoothLine(1);

    // Closed mirrored polygon path
    let areaPath = topStroke;
    for (let i = pts.length - 1; i >= 0; i--) {
      areaPath += ` L ${pts[i].x.toFixed(1)} ${(50 + pts[i].amp).toFixed(1)}`;
    }
    areaPath += ' Z';

    return { hasData: true, areaPath, topStroke, bottomStroke, ticks };
  }, [waveform, zoomWindowStart, zoomWindowEnd, zoomWindowLen, safeDuration]);

  const zoomStripFrames = useMemo(() => {
    const count = 10;
    return Array.from({ length: count }, (_, i) => {
      const t = zoomWindowStart + ((i + 0.5) / count) * zoomWindowLen;
      const idx = Math.min(sprite.count - 1, Math.max(0, Math.floor(t / sprite.interval)));
      return { key: i, idx };
    });
  }, [sprite, zoomWindowStart, zoomWindowLen]);

  const quantizedZoomStart = Math.min(maxZoomStart, Math.max(0, Math.round(zoomWindowStart * 2) / 2));
  const quantizedZoomSpan = Number(zoomWindowLen.toFixed(1));

  // Reset zoom strip state when switching media or unmounting
  useEffect(() => {
    const st = zoomStripStateRef.current;
    st.sessionId += 1;
    st.inFlight = false;
    st.lastRequestedStart = null;
    st.lastRequestedSpan = null;
    st.latestWanted = null;
    if (st.settleTimer !== null) {
      window.clearTimeout(st.settleTimer);
      st.settleTimer = null;
    }
    setLoadedZoomStrip(null);
    return () => {
      st.sessionId += 1;
      if (st.settleTimer !== null) {
        window.clearTimeout(st.settleTimer);
        st.settleTimer = null;
      }
    };
  }, [mediaId]);

  // Fetch dedicated 10-frame strip for current 15s precision window:
  // - Continuous playback triggers every >= 1.5s step without debounce starvation
  // - Never cancels in-flight requests; chains a catch-up fetch if the window moved further
  // - Settles to exact 0.5s alignment shortly after playback pauses or scrubbing stops
  useEffect(() => {
    const st = zoomStripStateRef.current;
    if (!mediaId) return;

    const isDragging = Boolean(dragMode || zoomDragMode);
    st.latestWanted = {
      mediaId,
      qStart: quantizedZoomStart,
      span: quantizedZoomSpan,
      active: !isDragging,
    };

    if (isDragging) {
      if (st.settleTimer !== null) {
        window.clearTimeout(st.settleTimer);
        st.settleTimer = null;
      }
      return;
    }

    const STEP_THRESHOLD = Math.min(1.5, Math.max(0.5, quantizedZoomSpan / 10));
    const SETTLE_MS = 280;

    const scheduleSettle = (sessionId: number) => {
      if (st.settleTimer !== null) {
        window.clearTimeout(st.settleTimer);
      }
      st.settleTimer = window.setTimeout(() => {
        st.settleTimer = null;
        if (st.sessionId !== sessionId || st.inFlight) return;
        const latest = st.latestWanted;
        if (!latest || !latest.active) return;
        if (st.lastRequestedStart !== latest.qStart || st.lastRequestedSpan !== latest.span) {
          triggerFetch(latest.mediaId, latest.qStart, latest.span);
        }
      }, SETTLE_MS);
    };

    const triggerFetch = (reqMediaId: string, reqStart: number, reqSpan: number) => {
      if (st.settleTimer !== null) {
        window.clearTimeout(st.settleTimer);
        st.settleTimer = null;
      }
      const sessionId = st.sessionId;
      const count = 10;
      const url = `/api/media/${reqMediaId}/zoom-strip?start=${reqStart.toFixed(1)}&span=${reqSpan.toFixed(1)}&count=${count}`;
      st.inFlight = true;
      st.lastRequestedStart = reqStart;
      st.lastRequestedSpan = reqSpan;

      const finish = (ok: boolean) => {
        if (st.sessionId !== sessionId) return;
        st.inFlight = false;
        if (ok) {
          setLoadedZoomStrip({ url, start: reqStart, span: reqSpan, count });
        }
        const wanted = st.latestWanted;
        if (!wanted || !wanted.active || wanted.mediaId !== reqMediaId) return;
        const spanChanged = Math.abs(wanted.span - reqSpan) > 0.05;
        const drift = Math.abs(wanted.qStart - reqStart);
        if (spanChanged || drift >= STEP_THRESHOLD) {
          triggerFetch(wanted.mediaId, wanted.qStart, wanted.span);
        } else if (drift > 0.05) {
          scheduleSettle(sessionId);
        }
      };

      const img = new Image();
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    };

    if (st.inFlight) return;

    const isFirst = st.lastRequestedStart === null || st.lastRequestedSpan === null;
    const spanChanged = !isFirst && Math.abs(quantizedZoomSpan - st.lastRequestedSpan!) > 0.05;
    const drift = isFirst ? Infinity : Math.abs(quantizedZoomStart - st.lastRequestedStart!);

    if (isFirst || spanChanged || drift >= STEP_THRESHOLD) {
      triggerFetch(mediaId, quantizedZoomStart, quantizedZoomSpan);
    } else if (drift > 0.05) {
      scheduleSettle(st.sessionId);
    }
  }, [mediaId, quantizedZoomStart, quantizedZoomSpan, dragMode, zoomDragMode]);

  const showLoadedZoomStrip =
    loadedZoomStrip !== null &&
    Math.abs(loadedZoomStrip.span - zoomWindowLen) < 0.25 &&
    Math.abs(loadedZoomStrip.start - zoomWindowStart) < zoomWindowLen;

  const loadedZoomStripOffsetPct =
    showLoadedZoomStrip && loadedZoomStrip
      ? ((loadedZoomStrip.start - zoomWindowStart) / Math.max(0.1, zoomWindowLen)) * 100
      : 0;

  const getSpriteStyle = (frameIdx: number): React.CSSProperties => {
    const col = frameIdx % sprite.cols;
    const row = Math.floor(frameIdx / sprite.cols);
    const posX = sprite.cols > 1 ? (col / (sprite.cols - 1)) * 100 : 0;
    const posY = sprite.rows > 1 ? (row / (sprite.rows - 1)) * 100 : 0;
    return {
      backgroundImage: `url(${sprite.url})`,
      backgroundSize: `${sprite.cols * 100}% ${sprite.rows * 100}%`,
      backgroundPosition: `${posX}% ${posY}%`,
      backgroundRepeat: 'no-repeat',
    };
  };

  const trimDuration = Math.max(0, endTime - startTime);

  return (
    <div className="rounded-2xl border border-white/10 bg-salt-900/80 backdrop-blur-md p-4 select-none shadow-xl">
      {/* Top Timeline Bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-slate-300 font-medium">
            <Scissors className="h-4 w-4 text-sky-400" />
            <span>时间轴与区间选区</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[13px]">
            <span className="rounded-md bg-white/5 px-2 py-0.5 text-sky-300 border border-sky-400/20">
              IN {formatTimecode(startTime)}
            </span>
            <span className="text-slate-500">→</span>
            <span className="rounded-md bg-white/5 px-2 py-0.5 text-purple-300 border border-purple-400/20">
              OUT {formatTimecode(endTime)}
            </span>
            <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-emerald-300 border border-emerald-500/20">
              选区 {formatTimecode(trimDuration)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {segmentNotice && (
            <span className="rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[12px] text-amber-300">
              {segmentNotice}
            </span>
          )}
          {onFindSegment && (
            <div className="flex items-center gap-0">
              <Tooltip content="向前搜索画面变化超过1秒的段落">
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={segmentSearching !== null}
                  className="h-7 min-w-0 px-2.5 text-[13px] bg-white/5 hover:bg-white/10 rounded-l-lg rounded-r-none border-r border-white/10"
                  startContent={
                    segmentSearching === 'prev' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <Search className="h-3.5 w-3.5 text-sky-400" />
                    )
                  }
                  onPress={() => onFindSegment('prev')}
                >
                  找上段
                </Button>
              </Tooltip>
              <Tooltip content="向后搜索画面变化超过1秒的段落">
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={segmentSearching !== null}
                  className="h-7 min-w-0 px-2.5 text-[13px] bg-white/5 hover:bg-white/10 rounded-r-lg rounded-l-none"
                  startContent={
                    segmentSearching === 'next' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <Search className="h-3.5 w-3.5 text-sky-400" />
                    )
                  }
                  onPress={() => onFindSegment('next')}
                >
                  找下段
                </Button>
              </Tooltip>
            </div>
          )}
          <Tooltip content="将当前播放头设为起点 (快捷键 I)">
            <Button
              size="sm"
              variant="flat"
              className="h-7 min-w-0 px-2.5 text-[13px] bg-white/5 hover:bg-white/10"
              onPress={() => {
                const nextStart = Math.min(currentTime, endTime - 0.1);
                onRangeChange(Math.max(0, nextStart), endTime);
              }}
            >
              设起点 [I]
            </Button>
          </Tooltip>
          <Tooltip content="将当前播放头设为终点 (快捷键 O)">
            <Button
              size="sm"
              variant="flat"
              className="h-7 min-w-0 px-2.5 text-[13px] bg-white/5 hover:bg-white/10"
              onPress={() => {
                const nextEnd = Math.max(currentTime, startTime + 0.1);
                onRangeChange(startTime, Math.min(safeDuration, nextEnd));
              }}
            >
              设终点 [O]
            </Button>
          </Tooltip>
          <Tooltip content="重置为完整视频区间">
            <Button
              size="sm"
              variant="light"
              isIconOnly
              aria-label="重置为完整视频区间"
              className="h-7 w-7 text-slate-400 hover:text-white"
              onPress={() => onRangeChange(0, safeDuration)}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* Interactive Track Area */}
      <div
        ref={trackRef}
        onPointerDown={(e) => handlePointerDown('playhead', e)}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (!dragMode) setHoverInfo(null);
        }}
        className="relative mt-6 rounded-xl border border-white/10 bg-salt-950/90 overflow-visible cursor-crosshair touch-none"
      >
        {/* Hover Sprite Thumbnail Tooltip */}
        {hoverInfo && !dragMode && (
          <div
            className="pointer-events-none absolute -top-[122px] z-30 -translate-x-1/2 flex flex-col items-center"
            style={{ left: `${Math.min(92, Math.max(8, hoverInfo.xPct))}%` }}
          >
            <div className="overflow-hidden rounded-lg border border-sky-400/50 bg-salt-950 shadow-2xl">
              <div
                className="w-[128px] h-[72px]"
                style={getSpriteStyle(hoverInfo.frameIdx)}
              />
              <div className="bg-salt-900/95 px-2 py-0.5 text-center font-mono text-xs text-sky-300 border-t border-white/10">
                {formatTimecode(hoverInfo.time)}
              </div>
            </div>
          </div>
        )}

        {/* Sprite Thumbnail Strip */}
        <div className="grid h-14 w-full overflow-hidden rounded-t-xl" style={{ gridTemplateColumns: `repeat(${stripFrames.length}, minmax(0, 1fr))` }}>
          {stripFrames.map((f) => (
            <div
              key={f.idx}
              className="h-full w-full border-r border-white/25 last:border-r-0 opacity-85"
              style={getSpriteStyle(f.idx)}
            />
          ))}
        </div>

        {/* Audio Waveform Track */}
        <div className="relative h-12 w-full bg-salt-950/95 border-t border-white/10 rounded-b-xl px-0.5 flex items-center">
          {waveform.hasAudio && mainPeaks.length > 0 ? (
            <div className="flex h-9 w-full items-center gap-[1px]">
              {mainPeaks.map((peak, i) => {
                const pct = (i / mainPeaks.length) * 100;
                const inRange = pct >= startPct && pct <= endPct;
                const hPct = Math.max(8, Math.round(peak * 100));
                return (
                  <div
                    key={i}
                    className={`flex-1 rounded-full transition-colors ${
                      inRange ? 'bg-sky-400/85' : 'bg-slate-600/35'
                    }`}
                    style={{ height: `${hPct}%` }}
                  />
                );
              })}
            </div>
          ) : (
            <div className="flex w-full items-center justify-center gap-1.5 text-[13px] text-slate-500">
              <VolumeX className="h-3.5 w-3.5" />
              <span>无音轨或静音媒体</span>
            </div>
          )}
          {waveform.hasAudio && (
            <div className="pointer-events-none absolute left-2 top-1 flex items-center gap-1 text-xs text-slate-400/70">
              <Volume2 className="h-3 w-3" />
              <span>AUDIO</span>
            </div>
          )}
        </div>

        {/* Dimmed Out-of-Range Overlays */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 bg-salt-950/70 rounded-l-xl"
          style={{ width: `${startPct}%` }}
        />
        <div
          className="pointer-events-none absolute inset-y-0 right-0 bg-salt-950/70 rounded-r-xl"
          style={{ width: `${100 - endPct}%` }}
        />

        {/* Selected Range Box (draggable middle) */}
        <div
          onPointerDown={(e) => handlePointerDown('range', e)}
          className="absolute inset-y-0 border-y-2 border-sky-400/80 bg-sky-400/5 cursor-grab active:cursor-grabbing"
          style={{ left: `${startPct}%`, width: `${Math.max(0.5, endPct - startPct)}%` }}
        />

        {/* Left In Handle */}
        <div
          onPointerDown={(e) => handlePointerDown('start', e)}
          className="absolute inset-y-0 z-20 -ml-1.5 w-3 cursor-ew-resize flex items-center justify-center group"
          style={{ left: `${startPct}%` }}
        >
          <div className="h-full w-1 bg-sky-400 group-hover:w-1.5 transition-all rounded-l shadow-[0_0_12px_rgba(56,189,248,0.8)]" />
          <div className="absolute top-1/2 -translate-y-1/2 h-6 w-2.5 rounded bg-sky-400 flex items-center justify-center shadow">
            <div className="h-3 w-[1.5px] bg-salt-950" />
          </div>
        </div>

        {/* Right Out Handle */}
        <div
          onPointerDown={(e) => handlePointerDown('end', e)}
          className="absolute inset-y-0 z-20 -mr-1.5 w-3 cursor-ew-resize flex items-center justify-center group"
          style={{ left: `${endPct}%`, transform: 'translateX(-50%)' }}
        >
          <div className="h-full w-1 bg-purple-400 group-hover:w-1.5 transition-all rounded-r shadow-[0_0_12px_rgba(167,139,250,0.8)]" />
          <div className="absolute top-1/2 -translate-y-1/2 h-6 w-2.5 rounded bg-purple-400 flex items-center justify-center shadow">
            <div className="h-3 w-[1.5px] bg-salt-950" />
          </div>
        </div>

        {/* Playhead Needle */}
        <div
          className="pointer-events-none absolute inset-y-0 z-30 w-[2px] bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)]"
          style={{ left: `${playheadPct}%` }}
        >
          <div
            onPointerDown={(e) => handlePointerDown('playhead', e)}
            title="拖动播放指针"
            className="pointer-events-auto cursor-grab active:cursor-grabbing absolute -top-[21px] left-1/2 -translate-x-1/2 flex flex-col items-center group"
          >
            <div className="h-[18px] w-4 rounded-t-md rounded-b-sm bg-white group-hover:bg-sky-300 transition-colors shadow-lg flex items-center justify-center">
              <div className="h-2 w-[2px] rounded-full bg-salt-950/70" />
            </div>
            <div className="h-0 w-0 border-x-[4px] border-x-transparent border-t-[4px] border-t-white group-hover:border-t-sky-300 transition-colors" />
          </div>
        </div>
      </div>

      {/* Bottom Timecode Ruler */}
      <div className="mt-2 flex items-center justify-between font-mono text-[13px] text-slate-500">
        <span>00:00.00</span>
        <span className="text-slate-300 font-medium">
          当前 {formatTimecode(currentTime)} / {formatTimecode(safeDuration)}
        </span>
        <span>{formatTimecode(safeDuration)}</span>
      </div>

      {/* 15-Second Precision Zoom Timeline */}
      <div className="mt-4 pt-3 border-t border-white/10">
        <div className="mb-1 flex items-center justify-between text-[13px]">
          <span className="text-slate-400 font-medium">15 秒精剪放大轴（7.5s 起居中跟随）</span>
          <span className="font-mono text-slate-500">
            窗口 {formatTimecode(zoomWindowStart)} – {formatTimecode(zoomWindowEnd)}
          </span>
        </div>

        <div
          ref={zoomTrackRef}
          onPointerDown={(e) => handleZoomPointerDown('playhead', e)}
          onPointerMove={handleZoomPointerMove}
          onPointerUp={handleZoomPointerUp}
          onPointerCancel={handleZoomPointerUp}
          className="relative mt-6 rounded-xl border border-white/10 bg-salt-950/90 overflow-visible cursor-crosshair touch-none"
        >
          {/* Zoomed Sprite Strip */}
          <div className="relative h-10 w-full overflow-hidden rounded-t-xl">
            {/* Base fallback from global sprite sheet (always aligned with current window) */}
            <div
              className="grid h-full w-full"
              style={{ gridTemplateColumns: `repeat(${zoomStripFrames.length}, minmax(0, 1fr))` }}
            >
              {zoomStripFrames.map((f) => (
                <div
                  key={f.key}
                  className="h-full w-full border-r border-white/25 last:border-r-0 opacity-80"
                  style={getSpriteStyle(f.idx)}
                />
              ))}
            </div>

            {/* Dedicated 10-frame zoom strip overlay, shifted in lockstep with zoomWindowStart */}
            {showLoadedZoomStrip && loadedZoomStrip && (
              <div
                className="pointer-events-none absolute inset-0 grid bg-salt-950 will-change-transform"
                style={{
                  gridTemplateColumns: `repeat(${loadedZoomStrip.count}, minmax(0, 1fr))`,
                  transform: `translateX(${loadedZoomStripOffsetPct}%)`,
                }}
              >
                {Array.from({ length: loadedZoomStrip.count }, (_, i) => {
                  const posX = loadedZoomStrip.count > 1 ? (i / (loadedZoomStrip.count - 1)) * 100 : 0;
                  return (
                    <div
                      key={i}
                      className="h-full w-full border-r border-white/25 last:border-r-0 opacity-80"
                      style={{
                        backgroundImage: `url(${loadedZoomStrip.url})`,
                        backgroundSize: `${loadedZoomStrip.count * 100}% 100%`,
                        backgroundPosition: `${posX}% 0%`,
                        backgroundRepeat: 'no-repeat',
                      }}
                    />
                  );
                })}
              </div>
            )}
          </div>

          {/* Zoomed Audio Waveform (SVG mirrored envelope + 1s precision ticks) */}
          <div className="relative h-11 w-full bg-salt-950/95 border-t border-white/10 rounded-b-xl overflow-hidden flex items-center">
            {/* 1-second tick grid */}
            {zoomWave.ticks.map((tick) => (
              <div
                key={tick.sec}
                className={`pointer-events-none absolute inset-y-0 w-px ${
                  tick.major ? 'bg-white/15' : 'bg-white/[0.06]'
                }`}
                style={{ left: `${tick.xPct}%` }}
              />
            ))}

            {zoomWave.hasData ? (
              <svg
                viewBox="0 0 1000 100"
                preserveAspectRatio="none"
                className="h-full w-full block"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="zoomWaveActiveGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.55" />
                    <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.55" />
                  </linearGradient>
                  <linearGradient id="zoomWaveDimGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#64748b" stopOpacity="0.32" />
                    <stop offset="50%" stopColor="#64748b" stopOpacity="0.08" />
                    <stop offset="100%" stopColor="#64748b" stopOpacity="0.32" />
                  </linearGradient>
                  <clipPath id="zoomWaveActiveClip">
                    <rect
                      x={zoomVisStartPct * 10}
                      y="0"
                      width={Math.max(0, (zoomVisEndPct - zoomVisStartPct) * 10)}
                      height="100"
                    />
                  </clipPath>
                </defs>

                {/* Center 0dB baseline */}
                <line x1="0" y1="50" x2="1000" y2="50" stroke="rgba(148,163,184,0.18)" strokeWidth="1" vectorEffect="non-scaling-stroke" />

                {/* Full-width dimmed envelope */}
                <path d={zoomWave.areaPath} fill="url(#zoomWaveDimGrad)" />
                <path d={zoomWave.topStroke} fill="none" stroke="rgba(148,163,184,0.4)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                <path d={zoomWave.bottomStroke} fill="none" stroke="rgba(148,163,184,0.28)" strokeWidth="1" vectorEffect="non-scaling-stroke" />

                {/* Highlighted selected-range envelope */}
                <g clipPath="url(#zoomWaveActiveClip)">
                  <path d={zoomWave.areaPath} fill="url(#zoomWaveActiveGrad)" />
                  <path d={zoomWave.topStroke} fill="none" stroke="#38bdf8" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
                  <path d={zoomWave.bottomStroke} fill="none" stroke="rgba(56,189,248,0.7)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                </g>
              </svg>
            ) : (
              <div className="flex w-full items-center justify-center gap-1.5 text-xs text-slate-500">
                <VolumeX className="h-3.5 w-3.5" />
                <span>无音轨</span>
              </div>
            )}
          </div>

          {/* Dimmed Out-of-Range Overlays */}
          <div
            className="pointer-events-none absolute inset-y-0 left-0 bg-salt-950/70 rounded-l-xl"
            style={{ width: `${zoomVisStartPct}%` }}
          />
          <div
            className="pointer-events-none absolute inset-y-0 right-0 bg-salt-950/70 rounded-r-xl"
            style={{ width: `${100 - zoomVisEndPct}%` }}
          />

          {/* Selected Range Highlight */}
          <div
            className="pointer-events-none absolute inset-y-0 border-y-2 border-sky-400/70 bg-sky-400/5"
            style={{
              left: `${zoomVisStartPct}%`,
              width: `${Math.max(0, zoomVisEndPct - zoomVisStartPct)}%`,
            }}
          />

          {/* Conditional Left In Handle (only if startTime is inside this 10s window) */}
          {hasZoomStart && (
            <div
              onPointerDown={(e) => handleZoomPointerDown('start', e)}
              className="absolute inset-y-0 z-20 -ml-1.5 w-3 cursor-ew-resize flex items-center justify-center group"
              style={{ left: `${zoomStartPct}%` }}
            >
              <div className="h-full w-1 bg-sky-400 group-hover:w-1.5 transition-all rounded-l shadow-[0_0_12px_rgba(56,189,248,0.8)]" />
              <div className="absolute top-1/2 -translate-y-1/2 h-5 w-2.5 rounded bg-sky-400 flex items-center justify-center shadow">
                <div className="h-2.5 w-[1.5px] bg-salt-950" />
              </div>
            </div>
          )}

          {/* Conditional Right Out Handle (only if endTime is inside this 10s window) */}
          {hasZoomEnd && (
            <div
              onPointerDown={(e) => handleZoomPointerDown('end', e)}
              className="absolute inset-y-0 z-20 -mr-1.5 w-3 cursor-ew-resize flex items-center justify-center group"
              style={{ left: `${zoomEndPct}%`, transform: 'translateX(-50%)' }}
            >
              <div className="h-full w-1 bg-purple-400 group-hover:w-1.5 transition-all rounded-r shadow-[0_0_12px_rgba(167,139,250,0.8)]" />
              <div className="absolute top-1/2 -translate-y-1/2 h-5 w-2.5 rounded bg-purple-400 flex items-center justify-center shadow">
                <div className="h-2.5 w-[1.5px] bg-salt-950" />
              </div>
            </div>
          )}

          {/* Zoom Playhead Needle */}
          <div
            className="pointer-events-none absolute inset-y-0 z-30 w-[2px] bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)]"
            style={{ left: `${zoomPlayheadPct}%` }}
          >
            <div
              onPointerDown={(e) => handleZoomPointerDown('playhead', e)}
              title="拖动精剪播放指针"
              className="pointer-events-auto cursor-grab active:cursor-grabbing absolute -top-[21px] left-1/2 -translate-x-1/2 flex flex-col items-center group"
            >
              <div className="h-[18px] w-4 rounded-t-md rounded-b-sm bg-white group-hover:bg-sky-300 transition-colors shadow-lg flex items-center justify-center">
                <div className="h-2 w-[2px] rounded-full bg-salt-950/70" />
              </div>
              <div className="h-0 w-0 border-x-[4px] border-x-transparent border-t-[4px] border-t-white group-hover:border-t-sky-300 transition-colors" />
            </div>
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between font-mono text-xs text-slate-500">
          <span>{formatTimecode(zoomWindowStart)}</span>
          <span className="text-slate-400">
            {hasZoomStart || hasZoomEnd ? '当前窗口含剪辑边缘（可双向拖动）' : '剪辑边缘在窗口外（以主时间轴为准）'}
          </span>
          <span>{formatTimecode(zoomWindowEnd)}</span>
        </div>
      </div>
    </div>
  );
};
