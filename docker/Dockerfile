ARG BASE_IMAGE=debian:bookworm-slim
FROM ${BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive

# Optional apt mirror for local builds; CI keeps the official default.
ARG APT_MIRROR=http://deb.debian.org

# apus build compiles the vendored sources from lib_src/ (no network);
# cmake is needed for rabbitmq-c (AMQP); libssl-dev provides headers/libcrypto
# for opt-in --with-system-openssl; clang-tidy and bear are used by the
# optional LINT_APUS=1 adapter lint step.
RUN APT_MIRROR=${APT_MIRROR%/}; \
	[ -n "$APT_MIRROR" ] || { echo "APT_MIRROR is empty" >&2; exit 1; }; \
	case "$APT_MIRROR" in *'&'*|*'|'*) echo "invalid APT_MIRROR" >&2; exit 1 ;; esac; \
	sed -i "s|http://deb.debian.org|$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; \
	grep -qF "$APT_MIRROR" /etc/apt/sources.list.d/debian.sources || { echo "APT_MIRROR was not applied" >&2; exit 1; }; \
	apt-get update && apt-get install -y --no-install-recommends \
	build-essential autoconf automake libtool cmake clang-tidy bear \
	xz-utils bzip2 patch ca-certificates pkg-config libssl-dev \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /work
