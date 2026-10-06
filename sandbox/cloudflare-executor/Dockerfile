# Pi Studio 沙箱镜像：Python 3.12（含 pip / venv）+ Node 22，加上 @cloudflare/sandbox 的 Files 需要的 sandbox-shim（版本与 package.json 对齐）。
# 不用 apt：Node 直接从官方 node 镜像复制，构建只需要拉 Docker Hub 镜像（git / curl 在 python:bookworm 里已有）。
FROM docker.io/cloudflare/sandbox:1.0.0 AS tools
FROM docker.io/library/node:22-bookworm AS node
FROM docker.io/library/python:3.12-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && node --version && npm --version && python3 -m venv /tmp/v && rm -rf /tmp/v
COPY --from=tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN mkdir -p /workspace
WORKDIR /workspace
# 主进程常驻：容器的生命周期跟随主进程，python / node 镜像默认的交互解释器没有 stdin 会立刻退出
CMD ["sleep", "infinity"]
