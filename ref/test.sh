#!/bin/sh
# Runs inside the reference Docker image.
set -eu

cd /src/ref/go
go test -mod=vendor ./...
go build -mod=vendor -o /tmp/p3c-ref .

cd /src/ref/python
/opt/venv/bin/python -m unittest -v

/opt/venv/bin/python /src/ref/python/p3c.py fixtures --out /tmp/py.json
/tmp/p3c-ref fixtures --out /tmp/go.json

/opt/venv/bin/python - /tmp/py.json /tmp/go.json <<'PY'
import base64
import json
import os
import subprocess
import sys

py_path, go_path = sys.argv[1], sys.argv[2]
python = sys.executable
py_cli = ["/src/ref/python/p3c.py"]
go_cli = ["/tmp/p3c-ref"]


def run(command):
    return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


py_cases = {case["name"]: case for case in json.load(open(py_path, encoding="utf-8"))}
go_cases = {case["name"]: case for case in json.load(open(go_path, encoding="utf-8"))}
assert py_cases.keys() == go_cases.keys()

tmp = "/tmp/ref-interop"
os.makedirs(tmp, exist_ok=True)

for name, case in py_cases.items():
    token = case["token"]
    assert token == go_cases[name]["token"], f"token mismatch: {name}"
    expected = base64.b64decode(case["plaintext_b64"])
    token_path = os.path.join(tmp, name + ".token")
    with open(token_path, "w", encoding="ascii") as handle:
        handle.write(token)

    go_out = os.path.join(tmp, name + ".go")
    result = run(go_cli + [
        "decrypt", "--secret", case["secret"],
        "--source-charset", case["source_charset"],
        "--in", token_path, "--out", go_out,
    ])
    assert result.returncode == 0, (name, result.stderr)
    assert open(go_out, "rb").read() == expected, f"go decrypt mismatch: {name}"

    py_out = os.path.join(tmp, name + ".py")
    result = run([python] + py_cli + [
        "decrypt", "--secret", case["secret"],
        "--source-charset", case["source_charset"],
        "--in", token_path, "--out", py_out,
    ])
    assert result.returncode == 0, (name, result.stderr)
    assert open(py_out, "rb").read() == expected, f"python decrypt mismatch: {name}"

# Tampered token must fail in both implementations.
case = py_cases["gcm-256-string"]
raw = bytearray(base64.b64decode(case["token"]))
raw[-1] ^= 0x01
bad_path = os.path.join(tmp, "tampered.token")
with open(bad_path, "w", encoding="ascii") as handle:
    handle.write(base64.b64encode(raw).decode("ascii"))
for cli in (go_cli, [python] + py_cli):
    result = run(cli + ["decrypt", "--secret", case["secret"], "--in", bad_path, "--out", os.devnull])
    assert result.returncode != 0, f"tampered token accepted: {cli[0]}"

# Invalid base64 must fail.
with open(bad_path, "w", encoding="ascii") as handle:
    handle.write("!!!")
for cli in (go_cli, [python] + py_cli):
    result = run(cli + ["decrypt", "--secret", case["secret"], "--in", bad_path, "--out", os.devnull])
    assert result.returncode != 0, f"invalid base64 accepted: {cli[0]}"

print(f"interop OK: {len(py_cases)} fixtures")
PY
