import React, { useEffect, useState, useRef } from 'react';
import { Trash2 } from 'lucide-react';
import type { CropAspectPreset, CropRect, MaskRegion } from '../types';

export type StageEditMode = 'none' | 'crop' | 'mask';

interface RenderRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface VideoTransformOverlayProps {
  stageRef: React.RefObject<HTMLDivElement>;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  editMode: StageEditMode;
  crop: CropRect | null;
  draftCrop: CropRect | null;
  cropAspect: CropAspectPreset;
  onDraftCropChange: (next: CropRect) => void;
  masks: MaskRegion[];
  selectedMaskId: string | null;
  onSelectMask: (id: string | null) => void;
  onMasksChange: (next: MaskRegion[]) => void;
  onCreateMask: (rect: CropRect) => void;
}

type DragHandle = 'move' | 'nw' | 'n' | 'ne' | 'w' | 'e' | 'sw' | 's' | 'se' | 'draw';

interface DragState {
  kind: 'crop' | 'mask' | 'new-mask';
  handle: DragHandle;
  maskId?: string;
  startClientX: number;
  startClientY: number;
  originRect: CropRect;
}

const MIN_NORM = 0.03;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function getAspectRatioValue(
  preset: CropAspectPreset,
  videoWidth: number,
  videoHeight: number
): number | null {
  if (preset === 'free') return null;
  if (preset === 'original') {
    return videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : 16 / 9;
  }
  const [w, h] = preset.split(':').map(Number);
  return w && h ? w / h : null;
}

export function isCropFullFrame(crop: CropRect | null | undefined): boolean {
  if (!crop) return true;
  return crop.x <= 0.002 && crop.y <= 0.002 && crop.w >= 0.996 && crop.h >= 0.996;
}

function getMaskVisualStyle(m: MaskRegion): React.CSSProperties {
  if (m.style === 'solid') {
    return { backgroundColor: m.color || '#000000' };
  }
  if (m.style === 'mosaic') {
    const px = Math.max(4, Math.round((m.intensity || 16) * 0.5));
    return {
      backdropFilter: `blur(${Math.max(3, Math.round(px * 0.6))}px) contrast(1.08)`,
      WebkitBackdropFilter: `blur(${Math.max(3, Math.round(px * 0.6))}px) contrast(1.08)`,
      backgroundImage:
        'linear-gradient(45deg, rgba(255,255,255,0.08) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.08) 75%), linear-gradient(45deg, rgba(255,255,255,0.08) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.08) 75%)',
      backgroundSize: `${px * 2}px ${px * 2}px`,
      backgroundPosition: `0 0, ${px}px ${px}px`,
      backgroundColor: 'rgba(15, 23, 42, 0.25)',
    };
  }
  if (m.style === 'delogo') {
    return {
      backdropFilter: 'blur(8px) saturate(1.1)',
      WebkitBackdropFilter: 'blur(8px) saturate(1.1)',
      backgroundColor: 'rgba(255, 255, 255, 0.06)',
    };
  }
  const blurPx = Math.max(3, Math.round((m.intensity || 14) * 0.75));
  return {
    backdropFilter: `blur(${blurPx}px)`,
    WebkitBackdropFilter: `blur(${blurPx}px)`,
    backgroundColor: 'rgba(15, 23, 42, 0.12)',
  };
}

export const VideoTransformOverlay: React.FC<VideoTransformOverlayProps> = ({
  stageRef,
  videoWidth,
  videoHeight,
  currentTime,
  editMode,
  crop,
  draftCrop,
  cropAspect,
  onDraftCropChange,
  masks,
  selectedMaskId,
  onSelectMask,
  onMasksChange,
  onCreateMask,
}) => {
  const [stageSize, setStageSize] = useState<{ width: number; height: number } | null>(null);
  const [draftMask, setDraftMask] = useState<CropRect | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Measure stage dimensions
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const measure = () => {
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      setStageSize({ width: cw, height: ch });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageRef]);

  const savedCropActive = editMode !== 'crop' && !isCropFullFrame(crop);
  const effectiveCrop: CropRect =
    editMode === 'crop'
      ? draftCrop || crop || { x: 0, y: 0, w: 1, h: 1 }
      : crop || { x: 0, y: 0, w: 1, h: 1 };

  // Compute viewport clip box and full video rect inside stage
  let clipBox: RenderRect | null = null;
  let rect: RenderRect | null = null;

  if (stageSize) {
    const { width: cw, height: ch } = stageSize;
    const vw = videoWidth > 0 ? videoWidth : cw;
    const vh = videoHeight > 0 ? videoHeight : ch;

    if (savedCropActive && crop) {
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
      clipBox = { left: boxLeft, top: boxTop, width: boxW, height: boxH };
      const fullW = boxW / crop.w;
      const fullH = boxH / crop.h;
      rect = {
        left: -crop.x * fullW,
        top: -crop.y * fullH,
        width: fullW,
        height: fullH,
      };
    } else {
      const videoAspect = vw / vh;
      const containerAspect = cw / ch;
      let width = cw;
      let height = ch;
      let left = 0;
      let top = 0;
      if (videoAspect > containerAspect) {
        width = cw;
        height = cw / videoAspect;
        top = (ch - height) / 2;
      } else {
        height = ch;
        width = ch * videoAspect;
        left = (cw - width) / 2;
      }
      clipBox = { left, top, width, height };
      rect = { left: 0, top: 0, width, height };
    }
  }

  const activeCrop: CropRect = effectiveCrop;
  const lockedRatio = getAspectRatioValue(cropAspect, videoWidth, videoHeight);

  // Global pointer move/up for smooth dragging outside handle bounds
  useEffect(() => {
    if (editMode === 'none' || !rect) return;

    const applyRectDrag = (
      origin: CropRect,
      handle: DragHandle,
      dx: number,
      dy: number,
      aspectRatio: number | null
    ): CropRect => {
      if (handle === 'move') {
        return {
          x: clamp(origin.x + dx, 0, 1 - origin.w),
          y: clamp(origin.y + dy, 0, 1 - origin.h),
          w: origin.w,
          h: origin.h,
        };
      }

      let left = origin.x;
      let top = origin.y;
      let right = origin.x + origin.w;
      let bottom = origin.y + origin.h;

      if (handle.includes('w')) left = clamp(origin.x + dx, 0, right - MIN_NORM);
      if (handle.includes('e')) right = clamp(origin.x + origin.w + dx, left + MIN_NORM, 1);
      if (handle.includes('n')) top = clamp(origin.y + dy, 0, bottom - MIN_NORM);
      if (handle.includes('s')) bottom = clamp(origin.y + origin.h + dy, top + MIN_NORM, 1);

      let w = right - left;
      let h = bottom - top;

      if (aspectRatio && videoWidth > 0 && videoHeight > 0) {
        // Convert normalized aspect ratio: (w * videoWidth) / (h * videoHeight) = aspectRatio
        const normRatio = aspectRatio * (videoHeight / videoWidth);
        if (handle === 'n' || handle === 's') {
          w = h * normRatio;
          if (left + w > 1) {
            w = 1 - left;
            h = w / normRatio;
            if (handle === 'n') top = bottom - h;
          }
        } else {
          h = w / normRatio;
          if (handle.includes('n')) {
            top = bottom - h;
            if (top < 0) {
              top = 0;
              h = bottom;
              w = h * normRatio;
              if (handle.includes('w')) left = right - w;
            }
          } else if (top + h > 1) {
            h = 1 - top;
            w = h * normRatio;
            if (handle.includes('w')) left = right - w;
          }
        }
      }

      return {
        x: clamp(left, 0, 1 - MIN_NORM),
        y: clamp(top, 0, 1 - MIN_NORM),
        w: clamp(w, MIN_NORM, 1 - clamp(left, 0, 1 - MIN_NORM)),
        h: clamp(h, MIN_NORM, 1 - clamp(top, 0, 1 - MIN_NORM)),
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startClientX) / Math.max(1, rect.width);
      const dy = (e.clientY - drag.startClientY) / Math.max(1, rect.height);

      if (drag.kind === 'new-mask') {
        const x1 = clamp(drag.originRect.x, 0, 1);
        const y1 = clamp(drag.originRect.y, 0, 1);
        const x2 = clamp(x1 + dx, 0, 1);
        const y2 = clamp(y1 + dy, 0, 1);
        setDraftMask({
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          w: Math.abs(x2 - x1),
          h: Math.abs(y2 - y1),
        });
        return;
      }

      if (drag.kind === 'crop') {
        onDraftCropChange(applyRectDrag(drag.originRect, drag.handle, dx, dy, lockedRatio));
      } else if (drag.kind === 'mask' && drag.maskId) {
        const nextBox = applyRectDrag(drag.originRect, drag.handle, dx, dy, null);
        onMasksChange(
          masks.map((m) => (m.id === drag.maskId ? { ...m, ...nextBox } : m))
        );
      }
    };

    const onPointerUp = () => {
      const drag = dragRef.current;
      if (drag?.kind === 'new-mask' && draftMask && draftMask.w >= 0.02 && draftMask.h >= 0.02) {
        onCreateMask(draftMask);
      }
      setDraftMask(null);
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [editMode, rect, lockedRatio, videoWidth, videoHeight, masks, draftMask, onDraftCropChange, onMasksChange, onCreateMask]);

  if (!rect || !clipBox) return null;

  const startDrag = (
    e: React.PointerEvent,
    kind: DragState['kind'],
    handle: DragHandle,
    originRect: CropRect,
    maskId?: string
  ) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = {
      kind,
      handle,
      maskId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originRect,
    };
  };

  const handleBackgroundPointerDown = (e: React.PointerEvent) => {
    if (editMode !== 'mask') return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const nx = clamp((e.clientX - bounds.left) / Math.max(1, bounds.width), 0, 1);
    const ny = clamp((e.clientY - bounds.top) / Math.max(1, bounds.height), 0, 1);
    onSelectMask(null);
    const origin = { x: nx, y: ny, w: 0, h: 0 };
    setDraftMask(origin);
    startDrag(e, 'new-mask', 'draw', origin);
  };

  const cropPixelW = Math.max(2, Math.floor((activeCrop.w * videoWidth) / 2) * 2);
  const cropPixelH = Math.max(2, Math.floor((activeCrop.h * videoHeight) / 2) * 2);

  const visibleMasks = masks.filter((m) => {
    if (!m.enabled) return false;
    if (editMode === 'mask') return true;
    if (!m.timeRangeEnabled) return true;
    return currentTime >= m.startTime && currentTime <= m.endTime;
  });

  const handles: { id: DragHandle; cls: string }[] = [
    { id: 'nw', cls: '-top-1.5 -left-1.5 cursor-nwse-resize' },
    { id: 'n', cls: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
    { id: 'ne', cls: '-top-1.5 -right-1.5 cursor-nesw-resize' },
    { id: 'w', cls: 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize' },
    { id: 'e', cls: 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize' },
    { id: 'sw', cls: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
    { id: 's', cls: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
    { id: 'se', cls: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
  ];

  return (
    <div
      className="absolute overflow-hidden pointer-events-none"
      style={{
        left: clipBox.left,
        top: clipBox.top,
        width: clipBox.width,
        height: clipBox.height,
        zIndex: 15,
      }}
    >
      <div
        className={`absolute select-none ${editMode === 'mask' ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'}`}
        style={{
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        }}
        onPointerDown={handleBackgroundPointerDown}
      >
      {/* Live Mask Layers */}
      {visibleMasks.map((m) => {
        const isSelected = editMode === 'mask' && m.id === selectedMaskId;
        const isTimedHiddenNow =
          editMode === 'mask' && m.timeRangeEnabled && (currentTime < m.startTime || currentTime > m.endTime);

        return (
          <div
            key={m.id}
            style={{
              left: `${m.x * 100}%`,
              top: `${m.y * 100}%`,
              width: `${m.w * 100}%`,
              height: `${m.h * 100}%`,
              ...getMaskVisualStyle(m),
            }}
            className={`absolute rounded-sm transition-shadow ${
              editMode === 'mask' ? 'pointer-events-auto cursor-move' : 'pointer-events-none'
            } ${
              isSelected
                ? 'ring-2 ring-amber-400 shadow-lg shadow-amber-500/20'
                : editMode === 'mask'
                ? 'ring-1 ring-white/60 hover:ring-amber-300'
                : ''
            } ${isTimedHiddenNow ? 'opacity-40 border border-dashed border-amber-300/70' : ''}`}
            onPointerDown={(e) => {
              if (editMode !== 'mask') return;
              onSelectMask(m.id);
              startDrag(e, 'mask', 'move', { x: m.x, y: m.y, w: m.w, h: m.h }, m.id);
            }}
          >
            {editMode === 'mask' && (
              <>
                <div className="absolute -top-6 left-0 flex items-center gap-1 rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-mono text-amber-300 border border-white/15 whitespace-nowrap">
                  <span>{m.label}</span>
                  {isSelected && (
                    <button
                      type="button"
                      className="ml-1 text-rose-400 hover:text-rose-300"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onMasksChange(masks.filter((item) => item.id !== m.id));
                        onSelectMask(null);
                      }}
                      title="删除遮挡"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
                {isSelected &&
                  handles.map((h) => (
                    <div
                      key={h.id}
                      className={`absolute h-3 w-3 rounded-full bg-amber-400 border border-slate-950 shadow ${h.cls}`}
                      onPointerDown={(e) =>
                        startDrag(e, 'mask', h.id, { x: m.x, y: m.y, w: m.w, h: m.h }, m.id)
                      }
                    />
                  ))}
              </>
            )}
          </div>
        );
      })}

      {/* Draft Mask while drawing */}
      {editMode === 'mask' && draftMask && draftMask.w > 0.005 && draftMask.h > 0.005 && (
        <div
          style={{
            left: `${draftMask.x * 100}%`,
            top: `${draftMask.y * 100}%`,
            width: `${draftMask.w * 100}%`,
            height: `${draftMask.h * 100}%`,
          }}
          className="absolute border-2 border-dashed border-amber-400 bg-amber-400/15 pointer-events-none"
        />
      )}

      {/* Interactive Crop Box */}
      {editMode === 'crop' && (
        <div
          style={{
            left: `${activeCrop.x * 100}%`,
            top: `${activeCrop.y * 100}%`,
            width: `${activeCrop.w * 100}%`,
            height: `${activeCrop.h * 100}%`,
            boxShadow: '0 0 0 9999px rgba(4, 7, 13, 0.68)',
          }}
          className="absolute border-2 border-sky-400 pointer-events-auto cursor-move"
          onPointerDown={(e) => startDrag(e, 'crop', 'move', activeCrop)}
        >
          {/* Rule of thirds grid */}
          <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
            <div className="border-r border-b border-white/20" />
            <div className="border-r border-b border-white/20" />
            <div className="border-b border-white/20" />
            <div className="border-r border-b border-white/20" />
            <div className="border-r border-b border-white/20" />
            <div className="border-b border-white/20" />
            <div className="border-r border-white/20" />
            <div className="border-r border-white/20" />
            <div />
          </div>

          {/* Live pixel dimensions badge */}
          <div className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 rounded-md bg-slate-950/90 border border-sky-400/40 px-2 py-0.5 text-[11px] font-mono text-sky-300 whitespace-nowrap shadow">
            {cropPixelW} × {cropPixelH}
          </div>

          {/* 8 Resize Handles */}
          {handles.map((h) => (
            <div
              key={h.id}
              className={`absolute h-3.5 w-3.5 rounded-sm bg-sky-400 border border-slate-950 shadow ${h.cls}`}
              onPointerDown={(e) => startDrag(e, 'crop', h.id, activeCrop)}
            />
          ))}
        </div>
      )}
      </div>
    </div>
  );
};
