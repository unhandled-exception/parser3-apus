#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(scriptDir, '..');

function packageVersion(packageDir) {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(extRoot, packageDir, 'package.json'), 'utf8'),
  );
  return packageJson.version;
}

const targets = [
  {
    pkg: 'packages/extension',
    displayName: 'parser3-apus-code',
    description: 'бандлы расширения VS Code (dist/extension.js и dist/server.js)',
    bundles: [
      {
        entry: 'packages/extension/src/extension.ts',
        outfile: 'packages/extension/dist/extension.js',
        external: ['vscode'],
      },
      {
        entry: 'packages/server/src/cli.ts',
        outfile: 'packages/extension/dist/server.js',
        define: {
          __PACKAGE_VERSION__: JSON.stringify(packageVersion('packages/extension')),
        },
      },
    ],
  },
  {
    pkg: 'packages/server',
    displayName: 'parser3-apus-lsp',
    description: 'отдельный бандл языкового сервера (dist/parser3-apus-lsp.js)',
    bundles: [
      {
        entry: 'packages/server/src/cli.ts',
        outfile: 'packages/server/dist/parser3-apus-lsp.js',
        define: {
          __PACKAGE_VERSION__: JSON.stringify(packageVersion('packages/server')),
        },
      },
    ],
  },
];

async function collectBundledDependencies(target) {
  const packages = new Map();
  const seenDirs = new Set();
  for (const bundle of target.bundles) {
    const result = await esbuild.build({
      absWorkingDir: extRoot,
      entryPoints: [path.join(extRoot, bundle.entry)],
      outfile: path.join(extRoot, bundle.outfile),
      bundle: true,
      write: false,
      metafile: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: bundle.external ?? [],
      define: bundle.define ?? {},
      logLevel: 'silent',
    });
    for (const input of Object.keys(result.metafile.inputs)) {
      const normalized = path.resolve(extRoot, input).replace(/\\/g, '/');
      const marker = '/node_modules/';
      const markerIndex = normalized.lastIndexOf(marker);
      if (markerIndex < 0) continue;
      const remainder = normalized.slice(markerIndex + marker.length);
      const segments = remainder.split('/');
      const pkgName = segments[0].startsWith('@')
        ? `${segments[0]}/${segments[1]}`
        : segments[0];
      const pkgDir = normalized.slice(0, markerIndex + marker.length) + pkgName;
      if (seenDirs.has(pkgDir)) continue;
      seenDirs.add(pkgDir);
      const info = readPackageInfo(pkgDir);
      const key = `${info.name}@${info.version}`;
      if (!packages.has(key)) packages.set(key, info);
    }
  }
  return [...packages.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

function readPackageInfo(pkgDir) {
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const license = typeof pkgJson.license === 'string' ? pkgJson.license : 'UNKNOWN';
  const licenseFile = fs
    .readdirSync(pkgDir)
    .filter((entry) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry))
    .sort()[0];
  if (!licenseFile) {
    throw new Error(`no license file found for bundled package ${pkgJson.name} in ${pkgDir}`);
  }
  const text = fs
    .readFileSync(path.join(pkgDir, licenseFile), 'utf8')
    .replace(/\r\n/g, '\n')
    .trim();
  return {
    name: pkgJson.name,
    version: pkgJson.version,
    license,
    text,
  };
}

function renderNotices(target, packages) {
  const lines = [
    `# Уведомления о сторонних компонентах — ${target.displayName}`,
    '',
    `Зависимости, упакованные в ${target.description}.`,
    '',
    'Файл сгенерирован `npm run notices:generate` по фактическим esbuild-бандлам.',
    'Не редактируйте вручную: запустите `npm run notices:generate` в `vscode.ext/` и закоммитьте результат.',
    '',
    '## Упакованные пакеты',
    '',
  ];
  for (const pkg of packages) {
    lines.push(`- \`${pkg.name}\` ${pkg.version} — ${pkg.license}`);
  }
  lines.push('');
  for (const pkg of packages) {
    lines.push(`## \`${pkg.name}\` ${pkg.version} — ${pkg.license}`, '', pkg.text, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

async function main() {
  const check = process.argv.includes('--check');
  let drifted = false;
  for (const target of targets) {
    const packages = await collectBundledDependencies(target);
    const content = renderNotices(target, packages);
    const noticesPath = path.join(extRoot, target.pkg, 'THIRD_PARTY_NOTICES.md');
    if (check) {
      const current = fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, 'utf8') : '';
      if (current !== content) {
        console.error(
          `third-party notices drift detected in ${path.relative(extRoot, noticesPath)}: ` +
            'run `npm run notices:generate` in vscode.ext/ and commit the result',
        );
        drifted = true;
      } else {
        console.log(`third-party notices OK: ${path.relative(extRoot, noticesPath)}`);
      }
    } else {
      fs.writeFileSync(noticesPath, content);
      console.log(`wrote ${path.relative(extRoot, noticesPath)}`);
    }
  }
  if (drifted) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
