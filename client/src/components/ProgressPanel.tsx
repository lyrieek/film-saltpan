import React, { useState } from 'react';
import { Button, Card, CardBody, Chip, Progress } from '@heroui/react';
import {
  Activity,
  CheckCircle2,
  Download,
  SplitSquareHorizontal,
  Terminal,
  XCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { JobProgress, JobResult } from '../types';
import { formatBytes } from '../utils/format';

interface ProgressPanelProps {
  status: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
  progress: JobProgress;
  logs: string[];
  result: JobResult | null;
  error: string | null;
  onCancel: () => void;
  onOpenAB: () => void;
}

export const ProgressPanel: React.FC<ProgressPanelProps> = ({
  status,
  progress,
  logs,
  result,
  error,
  onCancel,
  onOpenAB,
}) => {
  const [showLogs, setShowLogs] = useState(false);

  if (status === 'idle') return null;

  return (
    <Card className="border border-white/10 bg-salt-900/85 backdrop-blur-md shadow-xl">
      <CardBody className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {status === 'running' && <Activity className="h-4 w-4 text-sky-400 animate-pulse" />}
            {status === 'done' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
            {(status === 'error' || status === 'cancelled') && (
              <XCircle className="h-4 w-4 text-rose-400" />
            )}
            <span className="text-sm font-semibold text-white">
              {status === 'running' && 'SSE 实时压制推流中'}
              {status === 'done' && '压制完成'}
              {status === 'cancelled' && '任务已取消'}
              {status === 'error' && '压制失败'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {status === 'running' && (
              <Button size="sm" color="danger" variant="flat" className="h-7 text-xs" onPress={onCancel}>
                取消
              </Button>
            )}
            <Button
              size="sm"
              variant="light"
              className="h-7 text-xs text-slate-400"
              startContent={<Terminal className="h-3.5 w-3.5" />}
              endContent={showLogs ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              onPress={() => setShowLogs((v) => !v)}
            >
              日志 ({logs.length})
            </Button>
          </div>
        </div>

        <Progress
          aria-label="FFmpeg Progress"
          value={progress.percent}
          color={status === 'done' ? 'success' : status === 'error' ? 'danger' : 'primary'}
          size="sm"
          showValueLabel
          classNames={{
            label: 'text-xs font-mono',
            value: 'text-xs font-mono text-sky-300',
          }}
        />

        {status === 'running' && (
          <div className="grid grid-cols-4 gap-2 text-[11px] font-mono text-slate-400 bg-salt-950/60 rounded-xl p-2.5 border border-white/5">
            <div>
              <span className="block text-[10px] text-slate-500">FPS</span>
              <span className="text-slate-200">{progress.fps || '—'}</span>
            </div>
            <div>
              <span className="block text-[10px] text-slate-500">速度</span>
              <span className="text-sky-300">{progress.speed}</span>
            </div>
            <div>
              <span className="block text-[10px] text-slate-500">码率</span>
              <span className="text-slate-200">{progress.bitrate}</span>
            </div>
            <div>
              <span className="block text-[10px] text-slate-500">预计剩余</span>
              <span className="text-slate-200">
                {progress.etaSec !== null ? `${progress.etaSec}s` : '计算中'}
              </span>
            </div>
          </div>
        )}

        {status === 'done' && result && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <Chip size="sm" color="success" variant="flat">
                体积 {formatBytes(result.outputSize)}
              </Chip>
              <Chip size="sm" color="primary" variant="flat">
                压缩率 {result.reductionPercent > 0 ? `-${result.reductionPercent}%` : `+${Math.abs(result.reductionPercent)}%`}
              </Chip>
              <Chip size="sm" variant="flat" className="bg-white/5 text-slate-300">
                时长 {result.duration.toFixed(2)}s
              </Chip>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                color="success"
                variant="flat"
                size="sm"
                className="font-medium"
                startContent={<SplitSquareHorizontal className="h-4 w-4" />}
                onPress={onOpenAB}
              >
                打开 A/B 对比
              </Button>
              <Button
                as="a"
                href={result.downloadUrl}
                download
                color="primary"
                size="sm"
                className="font-medium"
                startContent={<Download className="h-4 w-4" />}
              >
                下载成片
              </Button>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300 font-mono break-all">
            {error}
          </div>
        )}

        {showLogs && (
          <div className="max-h-36 overflow-y-auto rounded-xl border border-white/10 bg-black/70 p-2.5 font-mono text-[10px] text-slate-400 space-y-0.5">
            {logs.length === 0 ? (
              <div>等待 FFmpeg 输出…</div>
            ) : (
              logs.map((line, idx) => <div key={idx}>{line}</div>)
            )}
          </div>
        )}
      </CardBody>
    </Card>
  );
};
