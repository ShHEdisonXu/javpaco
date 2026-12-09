# JAVPACO 迷你媒体服务 —— 零构建依赖，直接用官方 Node 镜像
# 精简版：头像库不进镜像（server.js 头像在线兜底按需抓取，落盘 cache/actors/）；
# cache/ 单层整拷（多目录 COPY 会拍平互相覆盖，见下）。
FROM node:22-alpine

# ffmpeg/ffprobe：进度条缩略图抽帧用（amd64 / arm64 都有官方包，双架构构建不受影响）
RUN apk add --no-cache ffmpeg

WORKDIR /app

# ⚠ 依赖层必须单独在源码之前：npm ci 只依赖这两个文件。
#   以前 package.json 和全部源码一起 COPY，改一行 server.js 就会让 npm ci 整层失效 ——
#   每次构建都要重装一遍 jsdom（几十秒 + 网络），这是纯浪费。
COPY package.json package-lock.json ./
# 刮削规则引擎的 npm 依赖（js-yaml/jsdom/xpath/jpeg-js，见 package.json）
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force

# 源码与静态资源（媒体目录通过卷挂载，不进镜像）
COPY index.html server.js mdcng.js hls.light.min.js ./
# v0.5.0 新增：内置站点库（137 站，server.js 启动必读）+ 女优重名合并表（可选，缺失有兜底）
COPY sites-builtin.json actor-merge.json ./
COPY rules ./rules
COPY covers ./covers
COPY manifest.webmanifest sw.js icon-192.png icon-512.png apple-touch-icon.png favicon.ico ./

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

ENV NODE_ENV=production
ENV PORT=8090
# 离线数据文件夹挂载点：用户把任意宿主文件夹挂到 /app/cache，
# 缓存自动建在其下 cache/ 子目录（宿主机上是 <挂载文件夹>/cache/），无需手动创建
ENV JP_CACHE=/app/cache

# OCI 标签：GHCR 会拿 source 反链到仓库，`docker inspect` 也能看出这是谁构建的
LABEL org.opencontainers.image.title="javpaco" \
      org.opencontainers.image.description="自托管影片库浏览器（本地 / 115 / WebDAV / 光鸭）" \
      org.opencontainers.image.source="https://github.com/ShHEdisonXu/javpaco" \
      org.opencontainers.image.licenses="MIT"

# 健康检查：不依赖 curl（alpine 镜像里没有），用 node 自带的 fetch。
# 只要求「HTTP 有响应且不是 5xx」—— 开了访问口令时 / 会 302 到登录页，那也是健康。
# start-period 给足 30s：首次启动要载入站点库与离线缓存，别让它一上来就被判死。
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8090)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"

EXPOSE 8090

# 媒体目录可选：不挂载也能跑（空库也是正常状态），要用时再挂任意路径并在网页里添加媒体库
VOLUME ["/media", "/app/cache"]

# 容器内媒体固定挂载在 /media
CMD ["node", "server.js", "/media", "8090"]
