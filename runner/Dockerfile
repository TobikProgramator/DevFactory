FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ripgrep ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Docker CLI only (talks to the isolated DinD daemon over mutual TLS).
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker

RUN useradd --uid 10001 --create-home dev
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY sandbox ./sandbox

ENV PYTHONUNBUFFERED=1
EXPOSE 8100
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8100", "--loop", "asyncio"]
