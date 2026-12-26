# Film Saltpan

本地视频剪辑、压制与 A/B 画质对比工作台（Video trimming, compression, and A/B quality comparison studio）。

## 主要功能

- **大文件分片上传与流式播放**：支持最高 20 GB 视频分片上传、自动容器修复、媒体信息探测（`ffprobe`）以及 HTTP Range 流式播放。
- **可视化时间轴**：生成缩略图雪碧图（sprite sheet）、局部缩放条与音频波形，支持精准起止时间裁剪。
- **画面裁剪与遮罩**：支持黑边自动检测、自由/预设比例裁剪，以及自定义遮罩区域。
- **灵活压制参数**：支持编码器、封装格式、CRF、预设、分辨率、帧率、音频码率/静音与倍速调整。
- **A/B 画质对比**：支持单帧与成片 A/B 对比预览，直观检查压缩画质。
- **并发任务队列**：基于 SSE 实时推送转码进度与 FFmpeg 日志，支持可配置的并发任务数。

## 技术栈

- **后端**：Node.js、Fastify 5、`@fastify/vite`、`@fastify/multipart`、`ffmpeg-static`、`ffprobe-static`
- **前端**：React 18、TypeScript、Vite 6、HeroUI、Tailwind CSS、Framer Motion

## 快速开始

### 环境要求

- Node.js（推荐 20+）
- pnpm

### 安装依赖

```bash
pnpm install
```

### 开发模式

```bash
pnpm dev
```

默认监听 `http://127.0.0.1:3000`（可通过环境变量 `HOST` 和 `PORT` 覆盖）。

### 构建与生产运行

```bash
pnpm build
pnpm start
```

## 目录结构

```text
film-saltpan/
├── client/          # React + Vite 前端
├── server/          # Fastify 服务、FFmpeg 封装与并发任务管理
├── .saltpan-tmp/    # 运行时临时媒体与任务目录（已忽略）
├── package.json
└── LICENSE
```

## 许可证

本项目采用 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 许可协议。
