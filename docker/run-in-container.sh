#!/bin/sh
# Runs inside the linux/arm64 Debian container.
# /src is the read-only working tree, /work is a build volume.
set -eu

rm -rf /work/src
mkdir -p /work/src
# docker/ is kept: check-tests.sh and known-failures.txt run inside the build.
tar -C /src \
	--exclude=.git \
	--exclude=AGENTS.md \
	--exclude=docs/agents \
	--exclude=docs/plan \
	--exclude=docs/adr \
	--exclude=UPSTREAM_PATCH.md \
	--exclude=CLAUDE.md \
	--exclude=GLOSSARY.md \
	--exclude=.github \
	-cf - . \
	| tar -C /work/src -xf -

cd /work/src

autoreconf -fi
./configure --with-included-ltdl --with-xml --with-pcre --with-gc
make -j"$(nproc)"

echo "--- binary ---"
ls -l src/targets/cgi/parser3
size src/targets/cgi/parser3 || true

echo "--- summary ---"
stat -c 'parser3_bytes: %s' src/targets/cgi/parser3
size src/targets/cgi/parser3 | awk 'NR==2 { print "size_text: "$1; print "size_data: "$2; print "size_bss: "$3 }'

echo "--- tests ---"
cd tests
make -s tests
../docker/check-tests.sh
