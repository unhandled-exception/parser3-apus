#!/usr/bin/env node
import { validateCatalog } from '@parser3-apus/catalog';
import { startServer } from './server';
import { packageVersion } from './version';

export { packageVersion };

export interface CliResult {
  code: number;
}

export async function runCli(argv: string[]): Promise<CliResult> {
  const args = argv.slice(2);
  if (args.includes('--version') || args[0] === 'version') {
    process.stdout.write(packageVersion() + '\n');
    return { code: 0 };
  }
  if (args[0] === 'validate-catalog') {
    let workspace: string | undefined;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--workspace' && args[i + 1]) {
        workspace = args[++i];
      }
    }
    const projectRoots = workspace ? [workspace] : [process.cwd()];
    const result = validateCatalog({ projectRoots });
    process.stdout.write(result.text + '\n');
    return { code: result.ok ? 0 : 1 };
  }
  if (args[0] === '--stdio' || args.length === 0) {
    await startServer();
    return { code: 0 };
  }
  if (args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(
      'Usage: parser3-apus-lsp [--stdio] [--version]\n' +
        '       parser3-apus-lsp validate-catalog [--workspace <dir>]\n',
    );
    return { code: 0 };
  }
  process.stderr.write(`Unknown arguments: ${args.join(' ')}\n`);
  return { code: 2 };
}

if (require.main === module) {
  runCli(process.argv)
    .then((result) => {
      if (result.code !== 0) process.exitCode = result.code;
    })
    .catch((err) => {
      process.stderr.write(((err as Error).stack ?? String(err)) + '\n');
      process.exitCode = 1;
    });
}
