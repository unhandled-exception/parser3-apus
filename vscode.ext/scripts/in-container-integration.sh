#!/usr/bin/env bash
set -euo pipefail

rm -rf /work
mkdir -p /work
tar -C /src --exclude=.git --exclude=node_modules --exclude=dist-artifacts -cf - . | tar -C /work -xf -
cd /work/vscode.ext
npm ci
npm run build
node scripts/run-integration.mjs
npm run package:vsix
rm -rf /tmp/vsix-ext /tmp/vsix-user
xvfb-run -a /opt/vscode/bin/code \
  --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --user-data-dir /tmp/vsix-user --extensions-dir /tmp/vsix-ext \
  --install-extension dist-artifacts/parser3-apus-code-*.vsix
/opt/vscode/bin/code \
  --no-sandbox --disable-gpu \
  --user-data-dir /tmp/vsix-user --extensions-dir /tmp/vsix-ext \
  --list-extensions --show-versions | grep 'unhandled-exception.parser3-apus-code@'
PARSER3_APUS_TEST_VSIX=1 PARSER3_APUS_VSIX_EXTENSIONS_DIR=/tmp/vsix-ext \
  node scripts/run-integration.mjs
