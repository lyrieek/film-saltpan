import React from 'react';
import { Button, Chip, Divider, Slider, Switch } from '@heroui/react';
import {
  ArrowLeftRight,
  Clock,
  Crop,
  Plus,
  RotateCcw,
  ScanLine,
  Shield,
  Trash2,
} from 'lucide-react';
import type { CropAspectPreset, CropRect, MaskRegion, MaskStyle } from '../types';
import { formatTimecode } from '../utils/format';
import { getAspectRatioValue, isCropFullFrame, type StageEditMode } from './VideoTransformOverlay';

interface TransformPanelProps {
  videoWidth: number;
  videoHeight: number;
  duration: number;
  currentTime: number;
  editMode: StageEditMode;
  onEditModeChange: (mode: StageEditMode) => void;
  crop: CropRect | null;
  draftCrop: CropRect | null;
  cropAspect: CropAspectPreset;
  onEnterCropMode: () => void;
  onSaveCrop: () => void;
  onCancelCrop: () => void;
  onResetCrop: () => void;
  onDraftCropChange: (next: CropRect) => void;
  onCropAspectChange: (aspect: CropAspectPreset) => void;
  onDetectCrop: () => void;
  detectingCrop: boolean;
  detectCropNotice: string | null;
  masks: MaskRegion[];
  selectedMaskId: string | null;
  onSelectMask: (id: string | null) => void;
  onMasksChange: (next: MaskRegion[]) => void;
  onAddDefaultMask: () => void;
}

const ASPECT_PRESETS: { key: CropAspectPreset; label: string }[] = [
  { key: 'free', label: '自由' },
  { key: 'original', label: '原比例' },
  { key: '16:9', label: '16:9' },
  { key: '9:16', label: '9:16' },
  { key: '1:1', label: '1:1' },
  { key: '4:3', label: '4:3' },
  { key: '4:5', label: '4:5' },
];

const MASK_STYLES: { key: MaskStyle; label: string }[] = [
  { key: 'blur', label: '模糊' },
  { key: 'mosaic', label: '马赛克' },
  { key: 'solid', label: '纯色' },
  { key: 'delogo', label: '去水印' },
];

const SOLID_COLORS = ['#000000', '#ffffff', '#0f172a', '#ef4444'];

function buildCenteredCropForRatio(ratio: number, vw: number, vh: number): CropRect {
  const safeW = vw > 0 ? vw : 16;
  const safeH = vh > 0 ? vh : 9;
  const normRatio = ratio * (safeH / safeW);
  let w = 0.85;
  let h = w / normRatio;
  if (h > 0.85) {
    h = 0.85;
    w = h * normRatio;
  }
  w = Math.min(1, Math.max(0.05, w));
  h = Math.min(1, Math.max(0.05, h));
  return {
    x: (1 - w) / 2,
    y: (1 - h) / 2,
    w,
    h,
  };
}

export const TransformPanel: React.FC<TransformPanelProps> = ({
  videoWidth,
  videoHeight,
  duration,
  currentTime,
  editMode,
  onEditModeChange,
  crop,
  draftCrop,
  cropAspect,
  onEnterCropMode,
  onSaveCrop,
  onCancelCrop,
  onResetCrop,
  onDraftCropChange,
  onCropAspectChange,
  onDetectCrop,
  detectingCrop,
  detectCropNotice,
  masks,
  selectedMaskId,
  onSelectMask,
  onMasksChange,
  onAddDefaultMask,
}) => {
  const activeCrop = (editMode === 'crop' ? draftCrop : crop) || crop || { x: 0, y: 0, w: 1, h: 1 };
  const isCropped = !isCropFullFrame(crop);
  const cropW = Math.max(2, Math.floor((activeCrop.w * videoWidth) / 2) * 2);
  const cropH = Math.max(2, Math.floor((activeCrop.h * videoHeight) / 2) * 2);

  const handleSelectAspect = (preset: CropAspectPreset) => {
    onCropAspectChange(preset);
    const ratio = getAspectRatioValue(preset, videoWidth, videoHeight);
    if (editMode !== 'crop') {
      onEnterCropMode();
    }
    if (ratio) {
      onDraftCropChange(buildCenteredCropForRatio(ratio, videoWidth, videoHeight));
    } else if (!draftCrop && !crop) {
      onDraftCropChange({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    }
  };

  const handleSwapOrientation = () => {
    const currentRatio =
      videoWidth > 0 && videoHeight > 0
        ? (activeCrop.w * videoWidth) / Math.max(1, activeCrop.h * videoHeight)
        : 16 / 9;
    const inverted = 1 / Math.max(0.1, currentRatio);
    onCropAspectChange('free');
    if (editMode !== 'crop') {
      onEnterCropMode();
    }
    onDraftCropChange(buildCenteredCropForRatio(inverted, videoWidth, videoHeight));
  };

  const updateMask = (id: string, patch: Partial<MaskRegion>) => {
    onMasksChange(masks.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  return (
    <div className="space-y-3 rounded-xl border border-white/10 bg-salt-950/60 p-3">
      {/* Crop Section */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Crop className="h-4 w-4 text-sky-400 shrink-0" />
            <span className="text-[13px] font-medium text-slate-200">画面剪裁</span>
            <Chip size="sm" variant="flat" className="h-5 text-[11px] font-mono bg-white/5 text-slate-300">
              {editMode === 'crop' || isCropped ? `${cropW}×${cropH}` : '未裁剪'}
            </Chip>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {editMode === 'crop' ? (
              <>
                <Button
                  size="sm"
                  variant="solid"
                  color="success"
                  className="h-6 min-w-0 px-2 text-[11px] font-medium"
                  onPress={onSaveCrop}
                >
                  保存剪裁
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  color="default"
                  className="h-6 min-w-0 px-2 text-[11px]"
                  onPress={onCancelCrop}
                >
                  取消剪裁
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="flat"
                  color="default"
                  className="h-6 min-w-0 px-2 text-[11px]"
                  onPress={onEnterCropMode}
                >
                  裁剪
                </Button>
                {isCropped && (
                  <Button
                    size="sm"
                    variant="light"
                    color="danger"
                    className="h-6 min-w-0 px-1.5 text-[11px]"
                    onPress={onResetCrop}
                    title="重置裁剪"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1">
          {ASPECT_PRESETS.map((p) => (
            <Button
              key={p.key}
              size="sm"
              variant={cropAspect === p.key ? 'solid' : 'flat'}
              color={cropAspect === p.key ? 'primary' : 'default'}
              className="h-6 min-w-0 px-2 text-[11px] font-mono"
              onPress={() => handleSelectAspect(p.key)}
            >
              {p.label}
            </Button>
          ))}
          <Button
            size="sm"
            variant="flat"
            className="h-6 min-w-0 px-2 text-[11px]"
            startContent={<ArrowLeftRight className="h-3 w-3" />}
            onPress={handleSwapOrientation}
            title="横竖屏互换"
          >
            横竖
          </Button>
          <Button
            size="sm"
            variant="flat"
            color="secondary"
            isLoading={detectingCrop}
            className="h-6 min-w-0 px-2 text-[11px]"
            startContent={!detectingCrop && <ScanLine className="h-3 w-3" />}
            onPress={onDetectCrop}
          >
            去黑边
          </Button>
        </div>

        {detectCropNotice && (
          <p className="text-[11px] text-sky-300">{detectCropNotice}</p>
        )}
      </div>

      <Divider className="bg-white/10" />

      {/* Mask Section */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Shield className="h-4 w-4 text-amber-400 shrink-0" />
            <span className="text-[13px] font-medium text-slate-200">画面遮挡</span>
            {masks.length > 0 && (
              <Chip size="sm" variant="flat" color="warning" className="h-5 text-[11px] font-mono">
                {masks.filter((m) => m.enabled).length}/{masks.length}
              </Chip>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={editMode === 'mask' ? 'solid' : 'flat'}
              color={editMode === 'mask' ? 'warning' : 'default'}
              className="h-6 min-w-0 px-2 text-[11px]"
              onPress={() => onEditModeChange(editMode === 'mask' ? 'none' : 'mask')}
            >
              {editMode === 'mask' ? '完成' : '画框'}
            </Button>
            <Button
              size="sm"
              variant="flat"
              color="warning"
              className="h-6 min-w-0 px-2 text-[11px]"
              startContent={<Plus className="h-3 w-3" />}
              onPress={onAddDefaultMask}
            >
              添加
            </Button>
          </div>
        </div>

        {masks.length === 0 ? (
          <p className="text-[11px] text-slate-400">
            点击「画框」直接在画面上拖拽打码，或点「添加」生成遮挡块（支持模糊/马赛克/纯色/去水印与分时段生效）。
          </p>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {masks.map((m) => {
              const isSelected = m.id === selectedMaskId;
              return (
                <div
                  key={m.id}
                  onClick={() => onSelectMask(m.id)}
                  className={`rounded-lg border p-2 space-y-2 transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-amber-400/60 bg-amber-500/10'
                      : 'border-white/10 bg-white/5 hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Switch
                        size="sm"
                        aria-label="启用遮挡"
                        isSelected={m.enabled}
                        onValueChange={(val) => updateMask(m.id, { enabled: val })}
                      />
                      <span className="text-xs font-mono text-slate-200 truncate">{m.label}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {MASK_STYLES.map((st) => (
                        <button
                          key={st.key}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateMask(m.id, { style: st.key });
                          }}
                          className={`rounded px-1.5 py-0.5 text-[10px] transition-colors ${
                            m.style === st.key
                              ? 'bg-amber-400 text-slate-950 font-semibold'
                              : 'bg-white/10 text-slate-300 hover:bg-white/20'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onMasksChange(masks.filter((item) => item.id !== m.id));
                          if (isSelected) onSelectMask(null);
                        }}
                        className="ml-1 text-slate-400 hover:text-rose-400"
                        title="删除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {isSelected && (
                    <div className="space-y-2 pt-1 border-t border-white/10" onClick={(e) => e.stopPropagation()}>
                      {(m.style === 'blur' || m.style === 'mosaic') && (
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-400 shrink-0">
                            {m.style === 'blur' ? '模糊强度' : '马赛克块'}
                          </span>
                          <Slider
                            aria-label="遮挡强度"
                            size="sm"
                            minValue={4}
                            maxValue={40}
                            step={2}
                            value={m.intensity}
                            color="warning"
                            onChange={(val) => updateMask(m.id, { intensity: Number(val) })}
                            className="flex-1"
                          />
                          <span className="text-[11px] font-mono text-amber-300 w-6 text-right">
                            {m.intensity}
                          </span>
                        </div>
                      )}

                      {m.style === 'solid' && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-400">填充颜色</span>
                          <div className="flex items-center gap-1.5">
                            {SOLID_COLORS.map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                onClick={() => updateMask(m.id, { color: hex })}
                                style={{ backgroundColor: hex }}
                                className={`h-4 w-4 rounded-full border ${
                                  m.color === hex ? 'border-amber-400 scale-110' : 'border-white/30'
                                }`}
                              />
                            ))}
                            <input
                              type="color"
                              value={m.color || '#000000'}
                              onChange={(e) => updateMask(m.id, { color: e.target.value })}
                              className="h-5 w-6 cursor-pointer rounded border border-white/20 bg-transparent p-0"
                            />
                          </div>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1 text-[11px] text-slate-300">
                            <Clock className="h-3 w-3 text-amber-400" />
                            <span>仅在指定时段生效</span>
                          </div>
                          <Switch
                            size="sm"
                            aria-label="指定时段"
                            isSelected={m.timeRangeEnabled}
                            onValueChange={(val) =>
                              updateMask(m.id, {
                                timeRangeEnabled: val,
                                startTime: m.startTime || 0,
                                endTime: m.endTime > 0 ? m.endTime : Math.max(0.5, duration),
                              })
                            }
                          />
                        </div>

                        {m.timeRangeEnabled && (
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                            <button
                              type="button"
                              onClick={() =>
                                updateMask(m.id, {
                                  startTime: Math.min(currentTime, Math.max(0, m.endTime - 0.1)),
                                })
                              }
                              className="rounded bg-white/10 hover:bg-white/20 px-2 py-1 text-slate-200"
                              title="点击将开始时间设为当前播放位置"
                            >
                              起 {formatTimecode(m.startTime)} (设为当前)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateMask(m.id, {
                                  endTime: Math.max(currentTime, Math.min(duration, m.startTime + 0.1)),
                                })
                              }
                              className="rounded bg-white/10 hover:bg-white/20 px-2 py-1 text-slate-200"
                              title="点击将结束时间设为当前播放位置"
                            >
                              止 {formatTimecode(m.endTime)} (设为当前)
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
