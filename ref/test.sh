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

/opt/venv/bin/python - /tmp/py.json /tmp/go.json /src/ref/fixtures/vectors.json <<'PY'
import base64
import json
import os
import subprocess
import sys

py_path, go_path, committed_path = sys.argv[1], sys.argv[2], sys.argv[3]
python = sys.executable
py_cli = ["/src/ref/python/p3c.py"]
go_cli = ["/tmp/p3c-ref"]


def run(command):
    return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def load(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


py_cases = {case["name"]: case for case in load(py_path)}
go_cases = {case["name"]: case for case in load(go_path)}
committed = load(committed_path)

assert committed == load(py_path), "committed fixtures drifted from Python generator"
assert committed == load(go_path), "committed fixtures drifted from Go generator"
assert py_cases.keys() == go_cases.keys()
for name, case in py_cases.items():
    assert case["token"] == go_cases[name]["token"], f"token mismatch: {name}"
    assert case.get("error", False) == go_cases[name].get("error", False), f"error flag mismatch: {name}"

tmp = "/tmp/ref-interop"
os.makedirs(tmp, exist_ok=True)
positives = [case for case in py_cases.values() if not case.get("error")]
negatives = [case for case in py_cases.values() if case.get("error")]

for case in positives:
    name = case["name"]
    expected = base64.b64decode(case["plaintext_b64"])
    py_token = case["token"]
    go_token = go_cases[name]["token"]
    py_token_path = os.path.join(tmp, name + ".py.token")
    go_token_path = os.path.join(tmp, name + ".go.token")
    with open(py_token_path, "w", encoding="ascii") as handle:
        handle.write(py_token)
    with open(go_token_path, "w", encoding="ascii") as handle:
        handle.write(go_token)

    go_out = os.path.join(tmp, name + ".go")
    result = run(go_cli + [
        "decrypt", "--secret", case["secret"],
        "--source-charset", case["source_charset"],
        "--in", py_token_path, "--out", go_out,
    ])
    assert result.returncode == 0, (name, result.stderr)
    assert open(go_out, "rb").read() == expected, f"go decrypt mismatch: {name}"

    py_out = os.path.join(tmp, name + ".py")
    result = run([python] + py_cli + [
        "decrypt", "--secret", case["secret"],
        "--source-charset", case["source_charset"],
        "--in", go_token_path, "--out", py_out,
    ])
    assert result.returncode == 0, (name, result.stderr)
    assert open(py_out, "rb").read() == expected, f"python decrypt mismatch: {name}"

for case in negatives:
    name = case["name"]
    token_path = os.path.join(tmp, name + ".token")
    with open(token_path, "w", encoding="ascii") as handle:
        handle.write(case["token"])
    for cli in (go_cli, [python] + py_cli):
        result = run(cli + [
            "decrypt", "--secret", case["secret"],
            "--in", token_path, "--out", os.devnull,
        ])
        assert result.returncode != 0, f"negative fixture accepted: {name} by {cli[0]}"

print(f"interop OK: {len(positives)} positives, {len(negatives)} negatives")
PY
