# JAVPACO 迷你媒体服务 —— 零构建依赖，直接用官方 Node 镜像
# 精简版：头像库不进镜像（server.js 头像在线兜底按需抓取，落盘 cache/actors/）；
# cache/ 单层整拷（多目录 COPY 会拍平互相覆盖，见下）。
FROM node:22-alpine

# ffmpeg/ffprobe：进度条缩略图抽帧用
RUN apk add --no-cache ffmpeg

WORKDIR /app

# 只拷贝需要的文件（媒体目录通过卷挂载，不进镜像）
COPY index.html server.js mdcng.js hls.light.min.js package.json package-lock.json ./
# v0.5.0 新增：内置站点库（137 站，server.js 启动必读）+ 女优重名合并表（可选，缺失有兜底）
COPY sites-builtin.json actor-merge.json ./
COPY rules ./rules
COPY covers ./covers
COPY manifest.webmanifest sw.js icon-192.png icon-512.png apple-touch-icon.png favicon.ico ./

# 刮削规则引擎的 npm 依赖（js-yaml/jsdom/xpath/jpeg-js，见 package.json）
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force

# 女优名册 actresses.json（约 16MB）已移出 git 与镜像：运行时缺失则由 server.js 写入空 []，
# 可通过 ROSTER_URL 环境变量在首次启动时拉取（见 README）。其余女优相关元数据仍随镜像分发。
COPY name-map.json name-alias.json rankings.json tags-zh.json actresses-extra.json ./

# 头像库（actresses/，957MB）已改为在线按需抓取，不再 COPY 进镜像。
# 示例影片包（sample-cache/movies/<番号>/：meta.json + 竖版海报，118 部 / 117MB）：
# ⚠ v0.5.4 起**不再打进镜像、也不再进仓库**——它是第三方影片的封面与元数据，
#   随公开仓库和 DockerHub 镜像分发既撞 GitHub AUP 也撞 DMCA；顺带镜像少 117MB、
#   仓库少 117MB，且 `docker build` 不再因为缺这个目录而直接失败（2026-10-01 就栽过）。
# 需要演示数据的人：把自备的种子包挂到 /seed（结构同 sample-cache：movies/<番号>/ + SEED_VER），
# 首次启动且离线缓存为空时会自动播进去；不挂则启动后是空库，功能完全正常。
# 见 README「示例数据」一节。
ENV JP_SEED_DIR=/seed
RUN mkdir -p /seed
# 个人数据（server-config.json / watch.json / userdata.json / media-path.txt）已被 .dockerignore 排除。

ENV PORT=8090
# 离线数据文件夹挂载点：用户把任意宿主文件夹挂到 /app/cache，
# 缓存自动建在其下 cache/ 子目录（宿主机上是 <挂载文件夹>/cache/），无需手动创建
ENV JP_CACHE=/app/cache
EXPOSE 8090

# 媒体目录可选：不挂载也能跑（展示示例/离线缓存条目），要用时再挂任意路径并在网页里添加媒体库
VOLUME ["/media", "/app/cache"]

# 容器内媒体固定挂载在 /media
CMD ["node", "server.js", "/media", "8090"]
