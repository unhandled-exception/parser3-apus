ARG BASE_IMAGE=debian:bookworm-slim
FROM ${BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive

# Optional apt mirror for local builds; CI keeps the official default.
ARG APT_MIRROR=http://deb.debian.org

# buildall downloads and builds bundled gc, pcre2, libxml2, libxslt;
# cmake is needed for the optional rabbitmq-c (AMQP) build.
RUN sed -i "s|http://deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
	&& apt-get update && apt-get install -y --no-install-recommends \
	build-essential autoconf automake libtool cmake \
	wget xz-utils bzip2 patch ca-certificates pkg-config \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /work
