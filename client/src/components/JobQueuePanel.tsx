import React, { useState } from 'react';
import { Button, Card, CardBody, CardHeader, Chip, Progress, Select, SelectItem } from '@heroui/react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  SplitSquareHorizontal,
  Terminal,
  Trash2,
  XCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { JobQueueConfig, JobRecord } from '../types';
import { formatBytes } from '../utils/format';

interface JobQueuePanelProps {
  config: JobQueueConfig;
  jobs: JobRecord[];
  activeJobId: string | null;
  logsByJob: Record<string, string[]>;
  onChangeConcurrency: (maxConcurrent: number) => void;
  onCancelJob: (id: string) => void;
  onDeleteJob: (id: string) => void;
  onSelectAB: (job: JobRecord) => void;
}

export const JobQueuePanel: React.FC<JobQueuePanelProps> = ({
  config,
  jobs,
  activeJobId,
  logsByJob,
  onChangeConcurrency,
  onCancelJob,
  onDeleteJob,
  onSelectAB,
}) => {
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);

  return (
    <Card className="border border-white/10 bg-salt-900/85 backdrop-blur-md shadow-xl">
      <CardHeader className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2 border-b border-white/10">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-sky-400" />
          <span className="text-[15px] font-semibold text-white">并行任务队列</span>
          <Chip size="sm" variant="flat" className="h-5 text-[11px] font-mono bg-white/5 text-slate-300">
            运行 {config.runningCount} · 排队 {config.queuedCount}
          </Chip>
        </div>

        <Select
          aria-label="Parallel Workers"
          size="sm"
          variant="bordered"
          className="w-28"
          selectedKeys={[String(config.maxConcurrent)]}
          onSelectionChange={(keys) => {
            const val = Number(Array.from(keys)[0]);
            if (val) onChangeConcurrency(val);
          }}
        >
          <SelectItem key="1">1 路并发</SelectItem>
          <SelectItem key="2">2 路并发</SelectItem>
          <SelectItem key="3">3 路并发</SelectItem>
          <SelectItem key="4">4 路并发</SelectItem>
        </Select>
      </CardHeader>

      <CardBody className="p-3 space-y-2.5 max-h-[420px] overflow-y-auto">
        {jobs.length === 0 ? (
          <div className="py-6 text-center text-[13px] text-slate-500">
            暂无任务，点击上方「开始剪辑与压缩」可向并行队列提交多个压制任务。
          </div>
        ) : (
          jobs.map((job) => {
            const logs = logsByJob[job.id] || [];
            const showLogs = expandedLogsId === job.id;
            const isSelectedAB = activeJobId === job.id;

            return (
              <div
                key={job.id}
                className={`rounded-xl border p-3 space-y-2 transition-colors ${
                  isSelectedAB
                    ? 'border-emerald-400/40 bg-emerald-500/5'
                    : 'border-white/10 bg-salt-950/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {job.status === 'running' && (
                      <Activity className="h-3.5 w-3.5 shrink-0 text-sky-400 animate-pulse" />
                    )}
                    {job.status === 'queued' && (
                      <Clock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    )}
                    {job.status === 'done' && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                    {(job.status === 'error' || job.status === 'cancelled') && (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <span className="text-[13px] font-medium text-white truncate">
                      {job.encoderInfo?.vendor === 'copy' || job.options.losslessCopy
                        ? `无损直出 · ${(job.options.container || 'mp4').toUpperCase()}${job.options.muteAudio ? ' · 静音' : ''}`
                        : `${job.options.codec.toUpperCase()} · ${(job.options.container || (job.options.codec === 'vp9' ? 'webm' : 'mp4')).toUpperCase()} · ${job.encoderInfo?.isHardware ? 'CQ' : 'CRF'} ${job.options.crf}${job.options.resolution !== 'original' ? ` · ${job.options.resolution}p` : ''}${
                            job.options.speed && job.options.speed !== 1
                              ? job.options.speed < 0
                                ? ` · 倒放 ${Math.abs(job.options.speed)}x`
                                : ` · ${job.options.speed}x`
                              : ''
                          }`}
                    </span>
                    {job.encoderInfo && (
                      <Chip
                        size="sm"
                        variant="flat"
                        color={
                          job.encoderInfo.vendor === 'copy'
                            ? 'warning'
                            : job.encoderInfo.isHardware
                              ? 'success'
                              : 'default'
                        }
                        className="h-5 px-1.5 text-[10px] font-mono shrink-0"
                        title={`${job.encoderInfo.label} (${job.encoderInfo.encoder})`}
                      >
                        {job.encoderInfo.vendor === 'copy'
                          ? 'COPY'
                          : job.encoderInfo.isHardware
                            ? job.encoderInfo.vendor.toUpperCase()
                            : 'CPU'}
                      </Chip>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {job.status === 'queued' && (
                      <Chip size="sm" color="warning" variant="flat" className="h-5 text-[11px] font-mono">
                        排队 #{job.queuePosition}
                      </Chip>
                    )}
                    {(job.status === 'running' || job.status === 'queued') && (
                      <Button
                        size="sm"
                        color="danger"
                        variant="light"
                        className="h-6 min-w-0 px-2 text-xs"
                        onPress={() => onCancelJob(job.id)}
                      >
                        取消
                      </Button>
                    )}
                    {job.status !== 'running' && job.status !== 'queued' && (
                      <Button
                        size="sm"
                        isIconOnly
                        aria-label="删除任务"
                        title="删除任务"
                        variant="light"
                        className="h-6 w-6 text-slate-500 hover:text-rose-400"
                        onPress={() => onDeleteJob(job.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                {job.status === 'running' && (
                  <>
                    <Progress
                      aria-label={`Job ${job.id}`}
                      value={job.progress.percent}
                      color="primary"
                      size="sm"
                      showValueLabel
                      classNames={{ value: 'text-xs font-mono text-sky-300' }}
                    />
                    <div className="grid grid-cols-4 gap-1.5 text-[11px] font-mono text-slate-400">
                      <span>FPS {job.progress.fps || '—'}</span>
                      <span className="text-sky-300">{job.progress.speed}</span>
                      <span>{job.progress.bitrate}</span>
                      <span className="text-right">
                        {job.progress.etaSec !== null ? `剩余 ${job.progress.etaSec}s` : '—'}
                      </span>
                    </div>
                  </>
                )}

                {job.status === 'done' && job.result && (() => {
                  const effPct =
                    job.result.segmentReductionPercent !== undefined
                      ? job.result.segmentReductionPercent
                      : job.result.reductionPercent;
                  const isSmaller = effPct >= 0;
                  return (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex items-center gap-1.5 text-xs font-mono">
                      <Chip size="sm" color="success" variant="flat" className="h-5 text-[11px]">
                        {formatBytes(job.result.outputSize)}
                      </Chip>
                      <Chip
                        size="sm"
                        color={isSmaller ? 'primary' : 'warning'}
                        variant="flat"
                        className="h-5 text-[11px]"
                        title={`相对整片原体积: ${job.result.reductionPercent > 0 ? '-' : '+'}${Math.abs(job.result.reductionPercent)}%`}
                      >
                        同区间 {isSmaller ? `-${effPct}%` : `+${Math.abs(effPct)}%`}
                      </Chip>
                      {job.result.metrics && (
                        <Chip
                          size="sm"
                          color="secondary"
                          variant="flat"
                          className="h-5 text-[11px]"
                          title={`抽样时长 ${job.result.metrics.sampledDurationSec}s / ${job.result.metrics.fullDurationSec}s`}
                        >
                          {job.result.metrics.ssim !== null ? `SSIM ${(job.result.metrics.ssim * 100).toFixed(2)}%` : ''}
                          {job.result.metrics.ssim !== null && (job.result.metrics.psnr !== null || job.result.metrics.psnrInfinite) ? ' · ' : ''}
                          {job.result.metrics.psnrInfinite
                            ? 'PSNR ∞'
                            : job.result.metrics.psnr !== null
                              ? `${job.result.metrics.psnr} dB`
                              : ''}
                        </Chip>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        color="success"
                        variant={isSelectedAB ? 'solid' : 'flat'}
                        className="h-6 min-w-0 px-2 text-xs"
                        startContent={<SplitSquareHorizontal className="h-3 w-3" />}
                        onPress={() => onSelectAB(job)}
                      >
                        A/B 对比
                      </Button>
                      <Button
                        as="a"
                        href={job.result.downloadUrl}
                        download
                        size="sm"
                        color="primary"
                        variant="flat"
                        className="h-6 min-w-0 px-2 text-xs"
                        startContent={<Download className="h-3 w-3" />}
                      >
                        下载
                      </Button>
                    </div>
                  </div>
                  );
                })()}

                {job.error && (
                  <div className="text-xs text-rose-300 font-mono break-all">{job.error}</div>
                )}

                {logs.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setExpandedLogsId(showLogs ? null : job.id)}
                      className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-300"
                    >
                      <Terminal className="h-3 w-3" />
                      <span>日志 ({logs.length})</span>
                      {showLogs ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    </button>
                    {showLogs && (
                      <div className="mt-1.5 max-h-28 overflow-y-auto rounded-lg bg-black/70 p-2 font-mono text-[11px] text-slate-400 space-y-0.5">
                        {logs.map((line, i) => (
                          <div key={i}>{line}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </CardBody>
    </Card>
  );
};
