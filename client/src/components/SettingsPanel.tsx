import React from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Chip,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectItem,
  Slider,
  Switch,
  Divider,
} from '@heroui/react';
import { Sliders, Zap, Film, VolumeX, Volume2, Gauge, RotateCcw, Cpu, Scissors, AlertTriangle } from 'lucide-react';
import type {
  CompressOptions,
  CropAspectPreset,
  CropRect,
  EncoderCapabilities,
  MaskRegion,
  MediaMeta,
  VideoCodec,
  VideoContainer,
} from '../types';
import {
  CODEC_CONTAINERS,
  CODEC_CRF_CONFIG,
  estimateOutputBytes,
  estimateSourceAudioBitrateBps,
  estimateSourceAudioBytes,
  formatBytes,
  remapCrfForCodec,
  resolveSourceVideoCodec,
} from '../utils/format';
import { TransformPanel } from './TransformPanel';
import { isCropFullFrame, type StageEditMode } from './VideoTransformOverlay';

interface SettingsPanelProps {
  meta: MediaMeta;
  options: CompressOptions;
  onChange: (next: CompressOptions) => void;
  onStartCompress: () => void;
  isRunning: boolean;
  hwCapabilities?: EncoderCapabilities | null;
  hwLoading?: boolean;
  currentTime: number;
  editMode: StageEditMode;
  onEditModeChange: (mode: StageEditMode) => void;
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
  selectedMaskId: string | null;
  onSelectMask: (id: string | null) => void;
  onAddDefaultMask: () => void;
}

type PresetId = 'balanced' | 'quality' | 'compact' | 'custom';

const ALL_CODECS: { key: VideoCodec; label: string }[] = [
  { key: 'h264', label: 'H.264 (通用)' },
  { key: 'h265', label: 'H.265 / HEVC (高压缩)' },
  { key: 'vp9', label: 'VP9 (开源网页)' },
  { key: 'av1', label: 'AV1 (极致压缩)' },
];

const UNSUPPORTED_SOURCE_CODEC_KEY = '__source_unsupported__';

const ALL_CONTAINERS: { key: VideoContainer; label: string }[] = [
  { key: 'mp4', label: 'MP4 (通用兼容)' },
  { key: 'webm', label: 'WebM (网页轻量)' },
  { key: 'mkv', label: 'MKV (全能封装)' },
  { key: 'mov', label: 'MOV (Apple/剪辑)' },
];

const FORWARD_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3] as const;
const REVERSE_SPEEDS = [-1, -1.5, -3] as const;

const PRESETS: Record<Exclude<PresetId, 'custom'>, Partial<CompressOptions>> = {
  balanced: { codec: 'h264', container: 'mp4', crf: 23, preset: 'medium', resolution: 'original', fps: 'original', audioBitrate: '128' },
  quality: { codec: 'h264', container: 'mp4', crf: 18, preset: 'slow', resolution: 'original', fps: 'original', audioBitrate: '192' },
  compact: { codec: 'h265', container: 'mp4', crf: 28, preset: 'medium', resolution: '720', fps: '30', audioBitrate: '96' },
};

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  meta,
  options,
  onChange,
  onStartCompress,
  isRunning,
  hwCapabilities = null,
  hwLoading = false,
  currentTime,
  editMode,
  onEditModeChange,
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
  selectedMaskId,
  onSelectMask,
  onAddDefaultMask,
}) => {
  const [rateOpen, setRateOpen] = React.useState(false);
  const currentSpeed = options.speed || 1;
  const absSpeed = Math.abs(currentSpeed) || 1;
  const trimDuration = Math.max(0.1, options.endTime - options.startTime);
  const effectiveDuration = Math.max(0.1, trimDuration / absSpeed);
  const isTrimmed = meta.duration > 0 && trimDuration < meta.duration - 0.5;
  const sourceCodecInfo = resolveSourceVideoCodec(meta.video?.codec);
  const losslessBlockReasons: string[] = [];
  if (options.crop && !isCropFullFrame(options.crop)) losslessBlockReasons.push('画面裁剪');
  if ((options.masks || []).some((m) => m.enabled !== false && m.w > 0.002 && m.h > 0.002)) {
    losslessBlockReasons.push('区域遮挡');
  }
  if (options.resolution !== 'original') losslessBlockReasons.push('分辨率缩放');
  if (options.fps !== 'original') losslessBlockReasons.push('帧率限制');
  if (Math.abs(currentSpeed - 1) > 0.001) losslessBlockReasons.push('倍速/倒放');
  const losslessEligible = losslessBlockReasons.length === 0;
  const isLosslessActive = Boolean(options.losslessCopy) && losslessEligible;

  const codecHwList = hwCapabilities?.codecs?.[options.codec]?.available || [];
  const hasHwForCodec = codecHwList.length > 0;
  const hwEnabled = options.hwAccel !== false;
  const activeHwEncoder =
    hwEnabled && hasHwForCodec
      ? codecHwList.find((item) => item.encoder === options.hwEncoder) || codecHwList[0]
      : null;

  const codecItems = [
    ...ALL_CODECS.map((c) => {
      const gpuList = hwCapabilities?.codecs?.[c.key]?.available || [];
      const hasGpu = gpuList.length > 0;
      const gpuNoBFrames = hasGpu && gpuList.every((item) => item.supportsBFrames === false);
      const isOrig = sourceCodecInfo.matchedCodec === c.key;
      const tags: string[] = [];
      if (isOrig) tags.push('原片');
      if (hasGpu) tags.push(gpuNoBFrames ? 'GPU·无B帧' : 'GPU');
      return {
        key: c.key as string,
        label: tags.length > 0 ? `${c.label} · ${tags.join(' / ')}` : c.label,
        isOriginal: isOrig,
      };
    }),
    ...(!sourceCodecInfo.isSupported
      ? [
          {
            key: UNSUPPORTED_SOURCE_CODEC_KEY,
            label: sourceCodecInfo.displayLabel,
            isOriginal: true,
          },
        ]
      : []),
  ];

  const hasAudio = Boolean(meta.audio);
  const origAudioBps = estimateSourceAudioBitrateBps(meta);
  const origAudioBytes = estimateSourceAudioBytes(meta, trimDuration);
  const isExactAudioBitrate = Boolean(meta.audio?.bitrate && meta.audio.bitrate > 0);
  const segmentOrigBytes =
    meta.duration > 0 ? Math.max(1, meta.size * Math.min(1, trimDuration / meta.duration)) : meta.size;
  const cropAreaRatio =
    options.crop && !isCropFullFrame(options.crop)
      ? Math.max(0.05, Math.min(1, options.crop.w * options.crop.h))
      : 1;
  const estBytes = isLosslessActive
    ? Math.max(10_000, Math.round(segmentOrigBytes - (options.muteAudio && hasAudio ? origAudioBytes : 0)))
    : estimateOutputBytes(
        meta.size,
        meta.duration,
        effectiveDuration,
        options.crf,
        options.codec,
        options.resolution,
        meta.video?.height || 1080,
        {
          hasAudio,
          muteAudio: options.muteAudio,
          audioBitrateKbps: Number(options.audioBitrate) || 128,
          origAudioBps,
        },
        cropAreaRatio,
        {
          sourceCodec: meta.video?.codec,
          origFps: meta.video?.fps,
          targetFps: options.fps,
          isHardware: Boolean(activeHwEncoder),
          hwVendor: activeHwEncoder?.vendor ?? null,
          supportsBFrames: activeHwEncoder?.supportsBFrames ?? null,
          preset: options.preset,
        }
      );
  const estDeltaPct =
    segmentOrigBytes > 0 ? Math.round(((estBytes - segmentOrigBytes) / segmentOrigBytes) * 100) : 0;

  const activePreset: PresetId = (() => {
    if (isLosslessActive) return 'custom';
    for (const [id, cfg] of Object.entries(PRESETS)) {
      const match = Object.entries(cfg).every(
        ([k, v]) => options[k as keyof CompressOptions] === v
      );
      if (match) return id as PresetId;
    }
    return 'custom';
  })();

  const applyPreset = (id: Exclude<PresetId, 'custom'>) => {
    onChange({ ...options, ...PRESETS[id], losslessCopy: false });
  };

  const crfCfg = CODEC_CRF_CONFIG[options.codec] || CODEC_CRF_CONFIG.h264;
  const crfLabel =
    options.crf <= crfCfg.highQualityMax
      ? '极高画质'
      : options.crf <= crfCfg.balancedMax
        ? '均衡画质'
        : options.crf <= crfCfg.compactMax
          ? '高压缩率'
          : '极限体积';

  return (
    <Card className="border border-white/10 bg-salt-900/80 backdrop-blur-md shadow-xl">
      <CardHeader className="flex items-center justify-between px-5 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-sky-400" />
          <span className="text-[15px] font-semibold text-white">压制参数与预设</span>
        </div>
        <Chip
          size="sm"
          variant="flat"
          color={isLosslessActive ? 'warning' : activeHwEncoder ? 'success' : 'primary'}
          className="font-mono text-xs"
        >
          {isLosslessActive
            ? '无损直出 · -c copy'
            : `${options.codec.toUpperCase()}${activeHwEncoder ? ` (${activeHwEncoder.vendor.toUpperCase()})` : ''} · ${options.container.toUpperCase()} · ${activeHwEncoder ? 'CQ' : 'CRF'} ${options.crf}`}
        </Chip>
      </CardHeader>

      <CardBody className="space-y-4 px-5 pb-5 pt-2">
        {/* Quick Presets */}
        <div className="grid grid-cols-3 gap-2">
          <Button
            size="sm"
            variant={activePreset === 'balanced' ? 'solid' : 'flat'}
            color={activePreset === 'balanced' ? 'primary' : 'default'}
            className="text-[13px] h-8"
            onPress={() => applyPreset('balanced')}
          >
            均衡网络
          </Button>
          <Button
            size="sm"
            variant={activePreset === 'quality' ? 'solid' : 'flat'}
            color={activePreset === 'quality' ? 'secondary' : 'default'}
            className="text-[13px] h-8"
            onPress={() => applyPreset('quality')}
          >
            无损感存档
          </Button>
          <Button
            size="sm"
            variant={activePreset === 'compact' ? 'solid' : 'flat'}
            color={activePreset === 'compact' ? 'success' : 'default'}
            className="text-[13px] h-8"
            onPress={() => applyPreset('compact')}
          >
            极限瘦身
          </Button>
        </div>

        <Divider className="bg-white/10" />

        {/* Smart Stream Copy (Lossless Instant Trim) */}
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors ${
            isLosslessActive
              ? 'border-amber-400/40 bg-amber-500/10'
              : 'border-white/10 bg-salt-950/60'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Scissors
              className={`h-4 w-4 shrink-0 ${isLosslessActive ? 'text-amber-300' : 'text-slate-400'}`}
            />
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[13px] text-slate-200 truncate">无损极速直出</span>
                {isLosslessActive && (
                  <Chip size="sm" variant="flat" color="warning" className="h-4 px-1 text-[10px] font-mono">
                    -c copy
                  </Chip>
                )}
              </div>
              <span className="text-[11px] text-slate-400 truncate">
                {isLosslessActive
                  ? '不重编码，秒级直出原画质（按关键帧对齐切分）'
                  : !losslessEligible
                    ? `已启用${losslessBlockReasons.slice(0, 2).join(' / ')}，需重编码`
                    : '仅裁剪时长或静音时可用，1 秒内无损切分'}
              </span>
            </div>
          </div>
          <Switch
            aria-label="启用无损极速直出"
            size="sm"
            color="warning"
            isDisabled={!losslessEligible}
            isSelected={isLosslessActive}
            onValueChange={(val) => onChange({ ...options, losslessCopy: val })}
          />
        </div>

        {/* Codec & Container */}
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="视频编码器"
            labelPlacement="outside-top"
            size="sm"
            variant="bordered"
            isDisabled={isLosslessActive}
            selectedKeys={[options.codec]}
            disabledKeys={sourceCodecInfo.isSupported ? undefined : [UNSUPPORTED_SOURCE_CODEC_KEY]}
            onSelectionChange={(keys) => {
              const raw = Array.from(keys)[0] as string;
              if (!raw || raw === UNSUPPORTED_SOURCE_CODEC_KEY) return;
              const val = raw as VideoCodec;
              const allowed = CODEC_CONTAINERS[val];
              const nextContainer = allowed.includes(options.container) ? options.container : allowed[0];
              const nextCrf = remapCrfForCodec(options.crf, options.codec, val);
              onChange({ ...options, codec: val, container: nextContainer, crf: nextCrf, hwEncoder: null });
            }}
          >
            {codecItems.map((item) => (
              <SelectItem
                key={item.key}
                textValue={item.label}
                className={
                  item.isOriginal
                    ? 'text-amber-400 font-medium data-[hover=true]:text-amber-300 data-[selectable=true]:focus:text-amber-300'
                    : undefined
                }
              >
                {item.label}
              </SelectItem>
            ))}
          </Select>

          <Select
            label="封装容器"
            labelPlacement="outside-top"
            size="sm"
            variant="bordered"
            isDisabled={isLosslessActive}
            selectedKeys={[options.container]}
            disabledKeys={ALL_CONTAINERS.filter((c) => !CODEC_CONTAINERS[options.codec].includes(c.key)).map(
              (c) => c.key
            )}
            onSelectionChange={(keys) => {
              const val = Array.from(keys)[0] as VideoContainer;
              if (val) onChange({ ...options, container: val });
            }}
          >
            {ALL_CONTAINERS.map((c) => (
              <SelectItem key={c.key}>{c.label}</SelectItem>
            ))}
          </Select>
        </div>

        {/* GPU Hardware Acceleration */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-salt-950/60 px-3 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            {activeHwEncoder ? (
              <Zap className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Cpu className="h-4 w-4 shrink-0 text-slate-400" />
            )}
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[13px] text-slate-200 truncate">GPU 硬件加速</span>
                {activeHwEncoder && (
                  <Chip size="sm" variant="flat" color="success" className="h-4 px-1 text-[10px] font-mono">
                    {activeHwEncoder.vendor.toUpperCase()}
                  </Chip>
                )}
              </div>
              <span className="text-[11px] text-slate-400 truncate">
                {hwLoading
                  ? '正在探测本机 GPU 编码器…'
                  : activeHwEncoder
                    ? `${activeHwEncoder.label} · ${activeHwEncoder.encoder}${activeHwEncoder.supportsBFrames === false ? ' (不支持 B 帧)' : ''}`
                    : !hwEnabled && hasHwForCodec
                      ? '已关闭 · 当前使用 CPU 软编'
                      : hwCapabilities?.hasAnyHardware && !hasHwForCodec
                        ? `${options.codec.toUpperCase()} 无可用 GPU，自动使用 CPU 软编`
                        : '未检测到可用 GPU 编码器 (CPU 软编)'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hwEnabled && codecHwList.length > 1 && (
              <Select
                aria-label="GPU Encoder"
                size="sm"
                variant="flat"
                className="w-32"
                selectedKeys={[activeHwEncoder?.encoder || codecHwList[0].encoder]}
                onSelectionChange={(keys) => {
                  const val = Array.from(keys)[0] as string;
                  if (val) onChange({ ...options, hwEncoder: val });
                }}
              >
                {codecHwList.map((item) => (
                  <SelectItem key={item.encoder} textValue={item.label}>
                    {item.label}
                  </SelectItem>
                ))}
              </Select>
            )}
            <Switch
              aria-label="启用 GPU 硬件加速"
              size="sm"
              color="success"
              isDisabled={isLosslessActive || hwLoading || !hwCapabilities?.hasAnyHardware}
              isSelected={Boolean(!isLosslessActive && hwCapabilities?.hasAnyHardware && hwEnabled)}
              onValueChange={(val) => onChange({ ...options, hwAccel: val })}
            />
          </div>
        </div>

        {/* Warning when active GPU encoder lacks B-frame support (e.g. Pascal hevc_nvenc) */}
        {!isLosslessActive && activeHwEncoder?.supportsBFrames === false && (
          <div className="flex items-start justify-between gap-2.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-snug text-amber-200/95">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                当前 GPU 编码器 <span className="font-mono">{activeHwEncoder.encoder}</span> 不支持 B 帧，相同 CQ 下体积可能显著偏大（甚至超过原片）。建议切换 CPU 软编，或将 CQ 调高至 28+。
              </span>
            </div>
            <Button
              size="sm"
              variant="flat"
              color="warning"
              className="h-6 shrink-0 px-2 text-[11px]"
              onPress={() => onChange({ ...options, hwAccel: false })}
            >
              切到 CPU
            </Button>
          </div>
        )}

        {/* Speed Preset */}
        <Select
          label="编码速度"
          labelPlacement="outside-top"
          size="sm"
          variant="bordered"
          isDisabled={isLosslessActive || (options.codec === 'vp9' && !activeHwEncoder)}
          selectedKeys={[options.preset]}
          onSelectionChange={(keys) => {
            const val = Array.from(keys)[0] as CompressOptions['preset'];
            if (val) onChange({ ...options, preset: val });
          }}
        >
          <SelectItem key="ultrafast">Ultrafast (极速)</SelectItem>
          <SelectItem key="fast">Fast (较快)</SelectItem>
          <SelectItem key="medium">Medium (推荐)</SelectItem>
          <SelectItem key="slow">Slow (高压缩比)</SelectItem>
        </Select>

        {/* Playback Speed & Reverse Popover */}
        <div className="flex items-center justify-between rounded-xl border border-white/10 bg-salt-950/60 px-3 py-2">
          <div className="flex items-center gap-2">
            {currentSpeed < 0 ? (
              <RotateCcw className="h-4 w-4 text-amber-400" />
            ) : (
              <Gauge className="h-4 w-4 text-sky-400" />
            )}
            <span className="text-[13px] text-slate-200">输出速率</span>
          </div>
          <Popover
            isOpen={rateOpen}
            onOpenChange={setRateOpen}
            placement="bottom-end"
            backdrop="transparent"
          >
            <PopoverTrigger>
              <Button
                size="sm"
                variant="flat"
                color={currentSpeed < 0 ? 'warning' : currentSpeed !== 1 ? 'primary' : 'default'}
                className="h-7 min-w-[96px] font-mono text-xs"
                startContent={
                  currentSpeed < 0 ? <RotateCcw className="h-3.5 w-3.5" /> : <Gauge className="h-3.5 w-3.5" />
                }
              >
                {currentSpeed < 0 ? `倒放 ${currentSpeed}x` : currentSpeed === 1 ? '1x (原速)' : `${currentSpeed}x`}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 border border-white/15 bg-salt-900/95 p-3 backdrop-blur-xl shadow-2xl">
              <div className="w-full space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">倍速设置</span>
                  {currentSpeed !== 1 && (
                    <Button
                      size="sm"
                      variant="light"
                      color="primary"
                      className="h-6 px-2 text-[11px]"
                      onPress={() => {
                        onChange({ ...options, speed: 1 });
                        setRateOpen(false);
                      }}
                    >
                      恢复 1x
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {FORWARD_SPEEDS.map((spd) => {
                    const active = currentSpeed === spd;
                    return (
                      <Button
                        key={spd}
                        size="sm"
                        variant={active ? 'solid' : 'flat'}
                        color={active ? 'primary' : 'default'}
                        className="h-7 min-w-0 px-1 font-mono text-xs"
                        onPress={() => {
                          onChange({ ...options, speed: spd });
                          setRateOpen(false);
                        }}
                      >
                        {spd}x
                      </Button>
                    );
                  })}
                </div>

                <Divider className="bg-white/10" />

                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>倒放设置</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {REVERSE_SPEEDS.map((spd) => {
                      const active = currentSpeed === spd;
                      return (
                        <Button
                          key={spd}
                          size="sm"
                          variant={active ? 'solid' : 'flat'}
                          color={active ? 'warning' : 'default'}
                          className="h-7 min-w-0 px-1 font-mono text-xs"
                          onPress={() => {
                            onChange({ ...options, speed: spd });
                            setRateOpen(false);
                          }}
                        >
                          {spd === -1 ? '-1x (原速)' : `${spd}x`}
                        </Button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] leading-snug text-slate-400">
                    -1x 为正常速度倒放，-1.5x / -3x 为加速倒放。预览倒放音频经低码率压缩仅供对位参考，最终导出将保留设置音质。
                  </p>
                </div>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {/* CRF Slider */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-slate-300">
              {activeHwEncoder ? '画质因子 (CQ / QP)' : '画质因子 (CRF)'}
            </span>
            <span className="font-mono text-sky-300">
              {options.crf} · {crfLabel}
            </span>
          </div>
          <Slider
            aria-label="CRF Quality"
            size="sm"
            step={1}
            minValue={crfCfg.min}
            maxValue={crfCfg.max}
            value={Math.max(crfCfg.min, Math.min(crfCfg.max, options.crf))}
            color="primary"
            isDisabled={isLosslessActive}
            onChange={(val) => onChange({ ...options, crf: Number(val) })}
          />
          <div className="flex justify-between text-[11px] text-slate-500">
            <span>{crfCfg.min} 画质优先</span>
            <span>{crfCfg.sweetSpot} 甜点区</span>
            <span>{crfCfg.max} 体积最小</span>
          </div>
        </div>

        {/* Resolution & FPS */}
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="分辨率"
            labelPlacement="outside-top"
            size="sm"
            variant="bordered"
            selectedKeys={[options.resolution]}
            onSelectionChange={(keys) => {
              const val = Array.from(keys)[0] as CompressOptions['resolution'];
              if (val) onChange({ ...options, resolution: val });
            }}
          >
            <SelectItem key="original">保持原分辨率</SelectItem>
            <SelectItem key="1080">1080p (Full HD)</SelectItem>
            <SelectItem key="720">720p (HD)</SelectItem>
            <SelectItem key="480">480p (SD)</SelectItem>
          </Select>

          <Select
            label="帧率限制"
            labelPlacement="outside-top"
            size="sm"
            variant="bordered"
            selectedKeys={[options.fps]}
            onSelectionChange={(keys) => {
              const val = Array.from(keys)[0] as CompressOptions['fps'];
              if (val) onChange({ ...options, fps: val });
            }}
          >
            <SelectItem key="original">保持原帧率</SelectItem>
            <SelectItem key="60">60 fps</SelectItem>
            <SelectItem key="30">30 fps</SelectItem>
            <SelectItem key="24">24 fps (电影感)</SelectItem>
          </Select>
        </div>

        {/* Audio */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-salt-950/60 px-3 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            {!hasAudio || options.muteAudio ? (
              <VolumeX className="h-4 w-4 shrink-0 text-slate-400" />
            ) : (
              <Volume2 className="h-4 w-4 shrink-0 text-sky-400" />
            )}
            <div className="flex flex-col min-w-0">
              <span className="text-[13px] text-slate-200 truncate">
                {!hasAudio
                  ? '原片无音轨'
                  : options.muteAudio
                    ? '移除音轨 (静音)'
                    : isLosslessActive
                      ? '原音轨无损拷贝'
                      : `保留音频 (${options.audioBitrate}k)`}
              </span>
              <span className="text-[11px] text-slate-400 truncate">
                {hasAudio
                  ? `${isTrimmed ? '选区原音频' : '原音频'}${isExactAudioBitrate ? '约' : '估算'} ${formatBytes(origAudioBytes)}${
                      isExactAudioBitrate ? ` · ${Math.round(origAudioBps / 1000)}k` : ''
                    }`
                  : '当前视频不包含音频流'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hasAudio && !options.muteAudio && !isLosslessActive && (
              <Select
                aria-label="Audio Bitrate"
                size="sm"
                variant="flat"
                className="w-24"
                selectedKeys={[options.audioBitrate]}
                onSelectionChange={(keys) => {
                  const val = Array.from(keys)[0] as CompressOptions['audioBitrate'];
                  if (val) onChange({ ...options, audioBitrate: val });
                }}
              >
                <SelectItem key="192">192k</SelectItem>
                <SelectItem key="128">128k</SelectItem>
                <SelectItem key="96">96k</SelectItem>
              </Select>
            )}
            <Switch
              aria-label="保留音频"
              size="sm"
              isDisabled={!hasAudio}
              isSelected={hasAudio && !options.muteAudio}
              onValueChange={(val) => onChange({ ...options, muteAudio: !val })}
            />
          </div>
        </div>

        {/* Crop & Mask Transform Panel */}
        <TransformPanel
          videoWidth={meta.video?.width || 0}
          videoHeight={meta.video?.height || 0}
          duration={meta.duration}
          currentTime={currentTime}
          editMode={editMode}
          onEditModeChange={onEditModeChange}
          crop={options.crop ?? null}
          draftCrop={draftCrop}
          cropAspect={cropAspect}
          onEnterCropMode={onEnterCropMode}
          onSaveCrop={onSaveCrop}
          onCancelCrop={onCancelCrop}
          onResetCrop={onResetCrop}
          onDraftCropChange={onDraftCropChange}
          onCropAspectChange={onCropAspectChange}
          onDetectCrop={onDetectCrop}
          detectingCrop={detectingCrop}
          detectCropNotice={detectCropNotice}
          masks={options.masks ?? []}
          selectedMaskId={selectedMaskId}
          onSelectMask={onSelectMask}
          onMasksChange={(next: MaskRegion[]) => onChange({ ...options, masks: next })}
          onAddDefaultMask={onAddDefaultMask}
        />

        {/* Estimated Size & Start CTA */}
        <div className="rounded-xl border border-sky-400/20 bg-sky-500/5 p-3 flex items-center justify-between text-[13px]">
          <div className="flex items-center gap-2 text-slate-300">
            <Film className="h-4 w-4 text-sky-400" />
            <span>{isTrimmed ? '选区预估体积' : '预估输出体积'}</span>
          </div>
          <div className="font-mono text-right">
            <span className="text-white font-semibold">~{formatBytes(estBytes)}</span>
            <span
              className={`ml-2 text-xs ${
                estDeltaPct <= 0 ? 'text-emerald-400' : 'text-amber-400'
              }`}
              title={isTrimmed ? '相对同长度原片段估算' : '相对原片体积估算'}
            >
              ({isTrimmed ? '同区间 ' : ''}
              {estDeltaPct <= 0 ? `${estDeltaPct}%` : `+${estDeltaPct}%`})
            </span>
          </div>
        </div>

        <Button
          color={isLosslessActive ? 'warning' : 'primary'}
          size="lg"
          className="w-full font-semibold shadow-lg shadow-sky-500/20"
          startContent={isLosslessActive ? <Scissors className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
          onPress={onStartCompress}
        >
          {isRunning
            ? '加入并行压制队列'
            : isLosslessActive
              ? '无损极速切分导出'
              : '开始剪辑与压缩'}
        </Button>
      </CardBody>
    </Card>
  );
};
