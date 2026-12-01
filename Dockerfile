# World Out Loud server + dashboard + mobile web app in one image (CPU).
# The GPU vision model (llama.cpp, Vulkan on Windows) stays on the host; see docs/setup/DOCKER.md.

# ---------- 1. web apps (dashboard + mobile PWA) ----------
FROM node:24-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/ui/package.json packages/ui/
COPY packages/shared-types/package.json packages/shared-types/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/mobile-pwa/package.json apps/mobile-pwa/
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY packages packages
COPY apps/dashboard apps/dashboard
COPY apps/mobile-pwa apps/mobile-pwa
RUN npm run build

# ---------- 2. Python server ----------
FROM python:3.11-slim-bookworm AS server
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libglib2.0-0 libgomp1 curl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
# CPU-only PyTorch first (the default index would pull multi-GB CUDA wheels)
RUN pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu
COPY backend/pyproject.toml ./
# dependencies first, from pyproject only (a placeholder package), so a code change does not reinstall them;
# the server runs from /app/backend, where the real code is copied next
RUN mkdir app && touch app/__init__.py \
 && pip install ".[ml]" \
 && pip uninstall -y world-out-loud-backend \
 && rm -rf app build *.egg-info
COPY backend/app app
COPY backend/alembic alembic
COPY backend/alembic.ini ./

# the server finds the web apps at <repo>/apps/*/dist (REPO_ROOT = /app)
COPY --from=web /src/apps/dashboard/dist /app/apps/dashboard/dist
COPY --from=web /src/apps/mobile-pwa/dist /app/apps/mobile-pwa/dist
COPY docker/entrypoint.sh /usr/local/bin/wol-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/wol-entrypoint && chmod +x /usr/local/bin/wol-entrypoint \
 && useradd --create-home --uid 10001 wol \
 && mkdir -p /data /models /certs && chown -R wol:wol /data /models

USER wol
ENV WOL_DATA_DIR=/data \
    HF_HOME=/models \
    EASYOCR_MODULE_PATH=/models/easyocr \
    WOL_ENV=demo \
    WOL_PORT=8443
VOLUME ["/data", "/models"]
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsk "https://localhost:${WOL_PORT}/health" || curl -fs "http://localhost:${WOL_PORT}/health" || exit 1
ENTRYPOINT ["wol-entrypoint"]
