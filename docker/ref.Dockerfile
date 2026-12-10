ARG GO_IMAGE=golang:1.27.5-bookworm
ARG PYTHON_IMAGE=python:3.15-slim-bookworm

FROM ${GO_IMAGE} AS go

FROM ${PYTHON_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
	&& rm -rf /var/lib/apt/lists/*

COPY --from=go /usr/local/go /usr/local/go
ENV PATH="/usr/local/go/bin:${PATH}" \
	GOPATH=/tmp/go \
	GOCACHE=/tmp/go-cache

COPY ref/python/requirements.txt /tmp/requirements.txt
RUN python -m venv /opt/venv \
	&& /opt/venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt

WORKDIR /work
