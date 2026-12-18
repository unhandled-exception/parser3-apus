const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const pkgRoot = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const version = process.env.PARSER3_APUS_VERSION || pkg.version;
const outdir = path.join(pkgRoot, 'dist');
fs.mkdirSync(outdir, { recursive: true });

esbuild
  .build({
    entryPoints: [path.join(pkgRoot, 'src', 'cli.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: path.join(outdir, 'parser3-apus-lsp.js'),
    define: {
      __PACKAGE_VERSION__: JSON.stringify(version),
    },
    logLevel: 'info',
  })
  .then(() => {
    const builtinSrc = path.join(pkgRoot, '..', 'catalog', 'src', 'builtin.json');
    if (fs.existsSync(builtinSrc)) {
      fs.copyFileSync(builtinSrc, path.join(outdir, 'builtin.json'));
    }
    fs.chmodSync(path.join(outdir, 'parser3-apus-lsp.js'), 0o755);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
