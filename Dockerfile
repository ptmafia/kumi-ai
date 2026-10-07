# syntax=docker/dockerfile:1.7
# Pi Studio 生产镜像（docs/DEPLOY.md）。多阶段：构建阶段装全量依赖、编译 better-sqlite3 等原生模块并打包；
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
RUN --mount=type=cache,id=pi-studio-pnpm,target=/pnpm-store pnpm install --frozen-lockfile
COPY . .
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}
RUN pnpm run build
RUN --mount=type=cache,id=pi-studio-pnpm,target=/pnpm-store pnpm prune --prod --config.ignore-scripts=true

FROM node:24-bookworm-slim AS runtime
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
# 持久化：主密钥（未用 STUDIO_ENCRYPTION_KEY 时）、技能包文件、资产与上传、sqlite / JSONL（单实例形态）
VOLUME ["/data"]
EXPOSE 3008
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3008)+'/api/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.js", "--production"]
