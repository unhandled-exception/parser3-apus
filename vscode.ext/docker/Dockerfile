FROM node:22-bookworm-slim

ARG VSCODE_VERSION
ENV VSCODE_VERSION=${VSCODE_VERSION}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        libasound2 \
        libgbm1 \
        libgtk-3-0 \
        libnss3 \
        libx11-xcb1 \
        libxss1 \
        libxtst6 \
        xauth \
        xdotool \
        xvfb \
        tar \
    && rm -rf /var/lib/apt/lists/*

RUN test -n "${VSCODE_VERSION}" \
    && case "$(uname -m)" in aarch64|arm64) vscode_arch=linux-arm64 ;; *) vscode_arch=linux-x64 ;; esac \
    && curl -fsSL "https://update.code.visualstudio.com/${VSCODE_VERSION}/${vscode_arch}/stable" -o /tmp/vscode.tar.gz \
    && mkdir -p /opt/vscode \
    && tar -xzf /tmp/vscode.tar.gz --strip-components=1 -C /opt/vscode \
    && rm /tmp/vscode.tar.gz \
    && test -x /opt/vscode/code

ENV VSCODE_EXECUTABLE_PATH=/opt/vscode/code

WORKDIR /work
