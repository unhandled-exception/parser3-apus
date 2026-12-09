#!/bin/sh
# Runs inside the linux/arm64 Debian container.
# /src is the read-only working tree, /work is a persistent build volume.
set -eu

mkdir -p /work/src
tar -C /src --exclude=.git --exclude=AGENTS.md --exclude=docs/agents -cf - . \
	| tar -C /work/src -xf -

cd /work/src

autoreconf -fi
./configure --with-included-ltdl --with-xml --with-pcre --with-gc
make -j"$(nproc)"

echo "--- binary ---"
ls -l src/targets/cgi/parser3
size src/targets/cgi/parser3 || true

echo "--- tests ---"
cd tests
make -s tests >/tmp/parser3-make-tests.log 2>&1 || true

known=../docker/known-failures.txt
known_count=0
if [ -f "$known" ]; then
	known_count=$(awk '!/^#/ && NF { print $1 }' "$known" | wc -l)
fi

failed=0
for expected in results/???.processed; do
	name=$(basename "$expected" .processed)
	actual="outputs/$name.processed"
	is_known=0
	if [ -f "$known" ] && grep -q "^$name[[:space:]]" "$known"; then
		is_known=1
	fi

	if [ ! -f "$actual" ]; then
		if [ "$is_known" -eq 1 ]; then
			echo "KNOWN-FAIL $name (missing output)"
		else
			echo "FAIL $name (missing output)"
			failed=1
		fi
	elif ! diff -b "$expected" "$actual" >/dev/null; then
		if [ "$is_known" -eq 1 ]; then
			echo "KNOWN-FAIL $name"
		else
			echo "FAIL $name"
			diff -b "$expected" "$actual" | head -20
			failed=1
		fi
	elif [ "$is_known" -eq 1 ]; then
		echo "FIXED $name"
	fi
done

if [ "$failed" -ne 0 ]; then
	echo "tests: FAILED"
	exit 1
fi
echo "tests: OK (known failures: $known_count)"
