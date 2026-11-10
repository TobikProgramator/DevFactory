# DevFactory sandbox image: the only place generated code ever runs.
# Built inside the isolated Docker-in-Docker daemon by the runner service.
FROM mcr.microsoft.com/playwright/python:v1.55.0-noble

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep postgresql-client build-essential libpq-dev jq procps \
 && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir --break-system-packages playwright==1.55.0 pytest

# Non-root user that owns the workspace. UID must match the runner's SANDBOX_UID.
RUN useradd --uid 10001 --create-home --shell /bin/bash dev \
 && mkdir -p /workspace /artifacts /opt/devfactory \
 && chown -R dev:dev /workspace /artifacts

COPY browser_check.py /opt/devfactory/browser_check.py

ENV HOME=/home/dev \
    PATH=/home/dev/.local/bin:/workspace/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    PIP_USER=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NEXT_TELEMETRY_DISABLED=1 \
    CI=1

USER dev
WORKDIR /workspace
CMD ["sleep", "infinity"]
