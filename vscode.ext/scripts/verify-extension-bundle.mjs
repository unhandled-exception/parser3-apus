#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const MIN_BUNDLE_BYTES = 100_000;
const EXTERNAL_CLIENT_REQUIRE = /\brequire\s*\(\s*['"]vscode-languageclient(?:\/[^'"]*)?['"]\s*\)/;

export function verifyExtensionBundle(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`extension bundle is missing: ${filePath}; run npm run build`);
  }
  const source = fs.readFileSync(filePath, 'utf8');
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes < MIN_BUNDLE_BYTES || EXTERNAL_CLIENT_REQUIRE.test(source)) {
    throw new Error(
      `extension bundle is not self-contained: ${filePath} (${bytes} bytes); ` +
        'typecheck must not overwrite dist/extension.js after esbuild',
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    verifyExtensionBundle(path.resolve(process.argv[2] ?? 'packages/extension/dist/extension.js'));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
