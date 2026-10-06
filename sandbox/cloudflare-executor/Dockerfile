# Pi Studio 沙箱镜像：Node 22 + Python 3，加上 @cloudflare/sandbox 的 Files 需要的 sandbox-shim（版本与 package.json 对齐）
FROM docker.io/cloudflare/sandbox:1.0.0 AS tools
FROM node:22-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv git curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN mkdir -p /workspace
WORKDIR /workspace
