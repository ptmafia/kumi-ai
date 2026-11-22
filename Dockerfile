# syntax=docker/dockerfile:1.7
# Kumi 生产镜像（docs/DEPLOY.md）。多阶段：构建阶段装全量依赖、编译 better-sqlite3 等原生模块并打包；
# 运行阶段只带生产依赖与 dist/，以非 root 用户运行。服务自己处理 SIGTERM / SIGINT（两阶段排空），生产不起子进程，
# 直接作为 PID 1 运行即可（不需要 tini）。

# 构建阶段用完整镜像：自带 python3 / make / g++，编译 better-sqlite3 不需要再 apt 安装
FROM node:24-bookworm AS build
WORKDIR /app
# pnpm-workspace.yaml 用 SITES_PNPM_SHARED_STORE 指定 store 位置：镜像里放到可缓存的固定目录
ENV SITES_PNPM_SHARED_STORE=/pnpm-store
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# 安装时要用到：pnpm 的依赖补丁（patchedDependencies）与本地包（@sentry/node 的空实现，file: 依赖）
COPY patches ./patches
COPY vendor ./vendor
RUN --mount=type=cache,id=kumi-pnpm,target=/pnpm-store pnpm install --frozen-lockfile
COPY . .
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}
RUN pnpm run build
RUN --mount=type=cache,id=kumi-pnpm,target=/pnpm-store pnpm prune --prod --config.ignore-scripts=true

# 运行阶段分两个目标（docs/DEPLOY.md「多节点与按角色部署」）：
#   web —— 只跑 web / public 角色的节点用（KUMI_ROLES=web,public 等），不带浏览器；
#   full（默认，最后一个阶段）—— 有 worker 角色的节点用（含缺省 all）：多一个 Chromium（chromium-headless-shell 与系统依赖），
#         给落地页顶层区块的坐标测量（heavy 种类 lp_block_measure，server/landing-pages/block-measure.ts）。
FROM node:24-bookworm-slim AS web
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3008 \
    DATA_DIR=/data \
    LOG_FORMAT=json
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
# 持久化：主密钥（未用 KUMI_ENCRYPTION_KEY 时）、技能包文件、资产与上传、sqlite / JSONL（单实例形态）
VOLUME ["/data"]
EXPOSE 3008
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3008)+'/api/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.js", "--production"]

FROM web AS full
USER root
# chromium-headless-shell 装到固定目录（与 playwright-core 的版本对应），不用 --with-deps（它连 X 桌面字体与工具一起装，多约 300MB）：
# 只装 ldd 核对出来缺的 20 个共享库对应的 17 个包（libx11-6 … libnss3，见 docs/DEPLOY.md；最后再用 ldd 核一遍，缺库就构建失败），外加 fontconfig 与字体——
# fonts-liberation（与 Arial / Times 等宽的西文字体）、fonts-noto-cjk（中日韩字形，与安卓 / Chrome 默认的思源同一套），没有字体时文字高度会量错。
# 一起下载的 ffmpeg 测量用不到，删掉。装完给 node 用户只读。
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN node node_modules/playwright-core/cli.js install --only-shell chromium \
 && rm -rf /ms-playwright/ffmpeg-* \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxcb1 libxkbcommon0 \
      libasound2 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3 \
      fontconfig fonts-liberation fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 && ! find /ms-playwright -type f \( -name headless_shell -o -name chrome-headless-shell \) -exec ldd {} \; | grep "not found" \
 && chmod -R a+rX /ms-playwright
USER node
