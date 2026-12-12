#!/bin/sh
# Запускается внутри Docker-образа reference.
set -eu

cd /src/ref/go
go test -mod=vendor ./...
go build -mod=vendor -o /tmp/p3c-ref ./cmd/p3c-ref

cd /src/ref/python
/opt/venv/bin/python -m unittest -v

/opt/venv/bin/python /src/tools/gen-unit-vectors.py --out /tmp/unit-vectors.h
if ! cmp -s /tmp/unit-vectors.h /src/unit/vectors.h; then
	echo "ERROR: unit/vectors.h drifted from reference fixtures" >&2
	exit 1
fi

/opt/venv/bin/python /src/ref/python/cli.py fixtures --out /tmp/py.json
/tmp/p3c-ref fixtures --out /tmp/go.json

/opt/venv/bin/python - /tmp/py.json /tmp/go.json /src/ref/fixtures/vectors.json <<'PY'
import base64
import json
import os
import subprocess
import sys

py_path, go_path, committed_path = sys.argv[1], sys.argv[2], sys.argv[3]
python = sys.executable
py_cli = ["/src/ref/python/cli.py"]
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

# Argon2id: Python, Go and the committed fixture must agree on the PHC string.
argon2 = load("/src/ref/fixtures/argon2.json")
for case in argon2:
    args = ["argon2", "--password", case["password"], "--template", case["template"]]
    py = run([python] + py_cli + args)
    go = run(go_cli + args)
    assert py.returncode == 0, (case["name"], py.stderr)
    assert go.returncode == 0, (case["name"], go.stderr)
    assert py.stdout.strip().decode() == case["phc"], f"python argon2 mismatch: {case['name']}"
    assert go.stdout.strip().decode() == case["phc"], f"go argon2 mismatch: {case['name']}"

# Полный диапазон charset (0x20..0xFF) для поддерживаемых однобайтовых кодировок.
full_range = bytes(range(0x20, 0x100))
charset_ranges = ("WINDOWS-1251", "KOI8-R", "CP866", "X-MAC-CYRILLIC")
for charset in charset_ranges:
    data_path = os.path.join(tmp, "charset-" + charset + ".bin")
    with open(data_path, "wb") as handle:
        handle.write(full_range)
    py_token = os.path.join(tmp, "charset-" + charset + ".py.token")
    go_token = os.path.join(tmp, "charset-" + charset + ".go.token")
    common = ["--mode", "gcm", "--bits", "256", "--charset", "UTF-8",
              "--source-charset", charset, "--dtype", "text",
              "--secret", "test-secret", "--iv", "000102030405060708090a0b",
              "--in", data_path]
    result = run([python] + py_cli + ["encrypt"] + common + ["--out", py_token])
    assert result.returncode == 0, (charset, result.stderr)
    result = run(go_cli + ["encrypt"] + common + ["--out", go_token])
    assert result.returncode == 0, (charset, result.stderr)
    assert open(py_token, "rb").read() == open(go_token, "rb").read(), f"charset token mismatch: {charset}"

    py_out = os.path.join(tmp, "charset-" + charset + ".py.out")
    go_out = os.path.join(tmp, "charset-" + charset + ".go.out")
    result = run([python] + py_cli + [
        "decrypt", "--secret", "test-secret", "--source-charset", charset,
        "--in", go_token, "--out", py_out,
    ])
    assert result.returncode == 0, (charset, result.stderr)
    result = run(go_cli + [
        "decrypt", "--secret", "test-secret", "--source-charset", charset,
        "--in", py_token, "--out", go_out,
    ])
    assert result.returncode == 0, (charset, result.stderr)
    py_decoded = open(py_out, "rb").read()
    assert py_decoded == open(go_out, "rb").read(), f"charset decrypt mismatch: {charset}"

    # Кодирование: UTF-8-текст (получен выше) -> charset.
    py_enc_token = os.path.join(tmp, "charset-" + charset + ".py.enc.token")
    go_enc_token = os.path.join(tmp, "charset-" + charset + ".go.enc.token")
    encode_common = ["--mode", "gcm", "--bits", "256", "--charset", charset,
                     "--source-charset", "UTF-8", "--dtype", "text",
                     "--secret", "test-secret", "--iv", "000102030405060708090a0b",
                     "--in", py_out]
    result = run([python] + py_cli + ["encrypt"] + encode_common + ["--out", py_enc_token])
    assert result.returncode == 0, (charset, result.stderr)
    result = run(go_cli + ["encrypt"] + encode_common + ["--out", go_enc_token])
    assert result.returncode == 0, (charset, result.stderr)
    assert open(py_enc_token, "rb").read() == open(go_enc_token, "rb").read(), f"charset encode token mismatch: {charset}"

    py_enc_out = os.path.join(tmp, "charset-" + charset + ".py.enc.out")
    go_enc_out = os.path.join(tmp, "charset-" + charset + ".go.enc.out")
    result = run([python] + py_cli + [
        "decrypt", "--secret", "test-secret", "--source-charset", "UTF-8",
        "--in", go_enc_token, "--out", py_enc_out,
    ])
    assert result.returncode == 0, (charset, result.stderr)
    result = run(go_cli + [
        "decrypt", "--secret", "test-secret", "--source-charset", "UTF-8",
        "--in", py_enc_token, "--out", go_enc_out,
    ])
    assert result.returncode == 0, (charset, result.stderr)
    assert open(py_enc_out, "rb").read() == open(go_enc_out, "rb").read(), f"charset encode decrypt mismatch: {charset}"

print(f"interop OK: {len(positives)} positives, {len(negatives)} negatives, {len(charset_ranges)} charset ranges")
PY
