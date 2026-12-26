import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'www');
const legacyTarget = resolve(root, 'android/app/src/main/assets');
const target = resolve(root, 'android/app/build/generated/assets/web');
const excluded = new Set(['sw.js', 'manifest.webmanifest']);

// Remove any stale legacy src/main/assets copy so Gradle never hits duplicate asset merge errors.
rmSync(legacyTarget, { recursive: true, force: true });
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(src, target, {
  recursive: true,
  filter: (path) => !excluded.has(relative(src, path))
});
console.log('Synchronized Pure Sudoku web assets into android/app/build/generated/assets/web (excluding PWA-only files).');
