const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'src');
const dist = path.join(__dirname, '..', 'dist');
for (const file of ['builtin.json', 'builtin-meta.json']) {
  const from = path.join(src, file);
  if (fs.existsSync(from)) {
    fs.mkdirSync(dist, { recursive: true });
    fs.copyFileSync(from, path.join(dist, file));
  }
}
