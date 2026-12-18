const { spawnSync } = require('child_process');
const path = require('path');

const workspaceRoot = path.join(__dirname, '..', '..', '..');
const result = spawnSync(process.execPath, [path.join(workspaceRoot, 'scripts', 'package-vsix.mjs')], {
  cwd: workspaceRoot,
  stdio: 'inherit',
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
