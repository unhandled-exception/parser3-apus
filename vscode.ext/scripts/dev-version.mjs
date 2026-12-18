#!/usr/bin/env node
// Вычисляет эффективную версию сборки для локальных пакетов расширения и сервера.
// Закоммиченная версия с суффиксом -dev превращается в
// <base>.YYYYMMDDHHMM.g<sha>[.dirty]; чистая релизная версия не меняется.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExtRoot = path.resolve(scriptDir, '..');

export function formatTimestamp(date) {
  return date.toISOString().replace(/\D/g, '').slice(0, 12);
}

export function formatDevVersion(base, { timestamp, sha, dirty = false }) {
  if (!base.endsWith('-dev')) return base;
  if (!/^\d{12}$/.test(timestamp)) throw new Error(`invalid timestamp: ${timestamp}`);
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`invalid short sha: ${sha}`);
  return `${base}.${timestamp}.g${sha}${dirty ? '.dirty' : ''}`;
}

function gitShortSha(extRoot) {
  try {
    return execFileSync('git', ['-C', extRoot, 'rev-parse', '--short=7', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    return process.env.GITHUB_SHA?.slice(0, 7) || '0000000';
  }
}

function isDirty(extRoot) {
  const repoRoot = path.resolve(extRoot, '..');
  try {
    const status = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '--', 'vscode.ext'], {
      encoding: 'utf8',
    }).trim();
    return status.length > 0;
  } catch {
    return false;
  }
}

export function computeDevVersion(extRoot, options = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
  if (!pkg.version.endsWith('-dev')) return pkg.version;
  return formatDevVersion(pkg.version, {
    timestamp: options.timestamp ?? formatTimestamp(options.now ?? new Date()),
    sha: options.sha ?? gitShortSha(extRoot),
    dirty: options.dirty ?? isDirty(extRoot),
  });
}

export function buildVersion(extRoot = defaultExtRoot) {
  return process.env.PARSER3_APUS_VERSION || computeDevVersion(extRoot);
}

function parseFormatArgs(argv) {
  const options = { dirty: false };
  let base;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--format') base = argv[++i];
    else if (arg === '--timestamp') options.timestamp = argv[++i];
    else if (arg === '--sha') options.sha = argv[++i];
    else if (arg === '--dirty') options.dirty = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!base) throw new Error('--format requires a base version');
  return { base, options };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--format')) {
      const { base, options } = parseFormatArgs(process.argv.slice(2));
      process.stdout.write(`${formatDevVersion(base, options)}\n`);
    } else {
      process.stdout.write(`${buildVersion()}\n`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
