#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nextVersion = process.argv[2];

if (!nextVersion || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(nextVersion)) {
  console.error('Usage: node scripts/set-version.mjs <MAJOR.MINOR.PATCH>');
  process.exit(1);
}

const [major, minor, patch] = nextVersion.split('.').map(Number);
if (major > 2000 || minor > 999 || patch > 999) {
  console.error(`Version ${nextVersion} exceeds Android versionCode bounds (major<=2000, minor<=999, patch<=999)`);
  process.exit(1);
}

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

try {
  const tags = execFileSync('git', ['tag', '--list', 'v*.*.*', '--sort=-v:refname'], {
    cwd: root,
    encoding: 'utf8'
  }).trim().split('\n').filter(Boolean);
  if (tags.length > 0) {
    const latest = tags[0].replace(/^v/, '');
    if (compareSemver(nextVersion, latest) < 0) {
      console.error(`Refusing version downgrade: ${nextVersion} < latest git tag ${latest}`);
      process.exit(1);
    }
  }
} catch (_) {}

const pkgPath = resolve(root, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.version = nextVersion;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

const swPath = resolve(root, 'www/sw.js');
const sw = readFileSync(swPath, 'utf8');
const updatedSw = sw.replace(/const CACHE_NAME = 'pure-sudoku-v[^']+';/, `const CACHE_NAME = 'pure-sudoku-v${nextVersion}';`);
if (updatedSw === sw && !sw.includes(`pure-sudoku-v${nextVersion}`)) {
  console.error('Could not find CACHE_NAME in www/sw.js');
  process.exit(1);
}
writeFileSync(swPath, updatedSw, 'utf8');

const reqPath = resolve(root, '.github/release-request.json');
if (existsSync(reqPath)) {
  const req = JSON.parse(readFileSync(reqPath, 'utf8'));
  req.tag = `v${nextVersion}`;
  writeFileSync(reqPath, JSON.stringify(req, null, 2) + '\n', 'utf8');
}

console.log(`Updated Pure Sudoku version atomically to ${nextVersion}`);
