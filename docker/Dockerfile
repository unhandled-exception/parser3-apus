FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# buildall downloads and builds bundled gc, pcre2, libxml2 and libxslt.
RUN apt-get update && apt-get install -y --no-install-recommends \
	build-essential autoconf automake libtool \
	wget xz-utils bzip2 patch ca-certificates pkg-config \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /work
