FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
	build-essential autoconf automake libtool libltdl-dev bison flex \
	libgc-dev libpcre2-dev libxml2-dev libxslt1-dev \
	pkg-config ca-certificates wget xz-utils git make diffutils \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /work
