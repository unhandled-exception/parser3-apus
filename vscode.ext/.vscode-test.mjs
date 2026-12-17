import fs from 'fs';
import path from 'path';
import { defineConfig } from '@vscode/test-cli';

const version = fs.readFileSync(path.resolve('docker/vscode-version.txt'), 'utf8').trim();
const fromPath = process.env.VSCODE_EXECUTABLE_PATH;
const useInstallation = fromPath && fs.existsSync(fromPath) ? { fromPath } : undefined;
const workspaceFixture = path.resolve('fixtures/integration-workspace');
const base = {
  version,
  ...(useInstallation ? { useInstallation } : {}),
  mocha: {
    timeout: 30000,
  },
};

const vsixMode = process.env.PARSER3_APUS_TEST_VSIX === '1';
const config = vsixMode
  ? {
      ...base,
      files: 'test/integration-vsix/**/*.test.js',
      launchArgs: [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--extensions-dir',
        process.env.PARSER3_APUS_VSIX_EXTENSIONS_DIR || '/tmp/vsix-ext',
        workspaceFixture,
      ],
    }
  : {
      ...base,
      files: 'test/integration/**/*.test.js',
      extensionDevelopmentPath: path.resolve('packages/extension'),
      launchArgs: [
        '--extensions-dir',
        path.resolve('.vscode-test', 'extensions'),
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        workspaceFixture,
      ],
    };

export default defineConfig(config);
