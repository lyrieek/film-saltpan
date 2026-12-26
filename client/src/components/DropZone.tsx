import React, { useRef, useState } from 'react';
import { Button, Progress } from '@heroui/react';
import { Film, UploadCloud, Sparkles, SlidersHorizontal, SplitSquareHorizontal } from 'lucide-react';

interface DropZoneProps {
  onFileSelected: (file: File) => void;
  uploading: boolean;
  uploadProgress: number;
  uploadStage: string;
  error: string | null;
}

export const DropZone: React.FC<DropZoneProps> = ({
  onFileSelected,
  uploading,
  uploadProgress,
  uploadStage,
  error,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onFileSelected(files[0]);
  };

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!uploading) handleFiles(e.dataTransfer.files);
        }}
        className={`relative w-full max-w-4xl rounded-3xl border transition-all duration-300 px-10 py-12 sm:px-14 text-center backdrop-blur-xl ${
          dragOver
            ? 'border-sky-400 bg-sky-500/10 shadow-[0_0_50px_-12px_rgba(56,189,248,0.45)] scale-[1.01]'
            : 'border-white/10 bg-salt-900/75 hover:border-white/20 shadow-2xl'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="video/*,.mkv,.mov,.mp4,.webm,.avi"
          className="hidden"
          onChange={(e) => handleFiles(e.target.files)}
        />

        <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400/20 via-indigo-400/15 to-purple-400/20 border border-sky-400/30 shadow-inner">
          {uploading ? (
            <Film className="h-9 w-9 text-sky-400 animate-pulse" />
          ) : (
            <UploadCloud className="h-9 w-9 text-sky-400" />
          )}
        </div>

        <h2 className="text-2xl font-semibold tracking-tight text-white">
          {uploading ? '正在结晶解析视频…' : '拖入视频文件，开始精准剪辑与压缩'}
        </h2>
        <p className="mt-3 text-[15px] text-slate-400 max-w-xl mx-auto leading-relaxed">
          Film Saltpan 支持 2GB–10GB+ 超大视频分片流式上传（16MB/片，零内存爆栈）、雪碧图、流式波形与多路并行 FFmpeg SSE 压制。
        </p>

        {uploading ? (
          <div className="mt-8 max-w-xl mx-auto space-y-3">
            <Progress
              aria-label="Upload progress"
              value={uploadProgress}
              color="primary"
              size="sm"
              className="w-full"
              isIndeterminate={uploadProgress >= 99}
            />
            <div className="flex items-center justify-between gap-4 text-[13px] font-mono text-slate-400">
              <span className="truncate">{uploadStage}</span>
              <span className="shrink-0">{uploadProgress < 99 ? `${uploadProgress}%` : 'FFprobe / 雪碧图 / 波形提取中'}</span>
            </div>
          </div>
        ) : (
          <div className="mt-8 flex flex-col items-center gap-6">
            <Button
              color="primary"
              size="lg"
              radius="full"
              className="font-medium px-10 shadow-lg shadow-sky-500/20"
              startContent={<UploadCloud className="h-5 w-5 shrink-0" />}
              onPress={() => inputRef.current?.click()}
            >
              选择本地视频文件
            </Button>

            <div className="flex flex-wrap items-center justify-center gap-2.5 text-[13px] text-slate-300">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 whitespace-nowrap">
                MP4 / MOV / MKV / WebM
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 whitespace-nowrap">
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span>区间裁剪 &amp; CRF 压缩</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 whitespace-nowrap">
                <SplitSquareHorizontal className="h-3.5 w-3.5 shrink-0 text-purple-400" />
                <span>压缩前后 A/B 卷帘对比</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 whitespace-nowrap">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>SSE 实时推流</span>
              </span>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[13px] text-rose-300">
            {error}
          </div>
        )}
      </div>
    </div>
  );
};
