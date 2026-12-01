FROM python:3.14-slim-trixie

WORKDIR /app

ENV UV_SYSTEM_PYTHON=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_NO_CACHE=1 \
    PYTHONPATH=/app

COPY pyproject.toml uv.lock README.md manage.py ./

RUN --mount=from=ghcr.io/astral-sh/uv:0.9.17,source=/uv,target=/bin/uv \
    apt-get update \
    && apt-get install --yes --no-install-recommends \
        build-essential git libpq-dev libpq5 \
        curl dnsutils iputils-ping net-tools procps telnet traceroute vim wget \
    && uv export \
        --frozen \
        --no-dev \
        --no-emit-project \
        --output-file /tmp/requirements.txt \
    && uv pip install \
        --system \
        --no-deps \
        --requirement /tmp/requirements.txt \
    && apt-get purge --yes --auto-remove build-essential git libpq-dev \
    && rm --recursive --force /var/lib/apt/lists/* /tmp/requirements.txt

COPY . /app
