const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const pkgRoot = path.join(__dirname, '..');
const root = path.join(pkgRoot, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const serverPkg = JSON.parse(
  fs.readFileSync(path.join(root, 'packages', 'server', 'package.json'), 'utf8'),
);
const version = process.env.PARSER3_APUS_VERSION || pkg.version;
const outdir = path.join(pkgRoot, 'dist');
fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });

async function main() {
  await esbuild.build({
    entryPoints: [path.join(pkgRoot, 'src', 'extension.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: path.join(outdir, 'extension.js'),
    external: ['vscode'],
    logLevel: 'info',
  });
  await esbuild.build({
    entryPoints: [path.join(root, 'packages', 'server', 'src', 'cli.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: path.join(outdir, 'server.js'),
    define: {
      __PACKAGE_VERSION__: JSON.stringify(version),
    },
    logLevel: 'info',
  });
  const builtinSrc = path.join(root, 'packages', 'catalog', 'src', 'builtin.json');
  if (!fs.existsSync(builtinSrc)) {
    throw new Error('catalog builtin.json is missing; run npm run catalog:generate');
  }
  fs.copyFileSync(builtinSrc, path.join(outdir, 'builtin.json'));
  for (const name of ['parser3-apus', 'parser3-pf2']) {
    const skillSrc = path.join(root, '..', 'skills', name, 'SKILL.md');
    const skillDest = path.join(outdir, 'skills', name, 'SKILL.md');
    fs.mkdirSync(path.dirname(skillDest), { recursive: true });
    fs.copyFileSync(skillSrc, skillDest);
  }
  if (pkg.version !== serverPkg.version) {
    console.warn(`version mismatch: extension ${pkg.version} vs server ${serverPkg.version}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
