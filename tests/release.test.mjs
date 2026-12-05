import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const pkg = JSON.parse(read('package.json'));
const manifest = JSON.parse(read('www/manifest.webmanifest'));

test('Offline PWA is installable with raster PNGs, separate maskable icon, and versioned SW', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#F8F9FF');

  assert.ok(manifest.icons.some((x) => x.sizes === '192x192' && x.type === 'image/png' && x.purpose === 'any'));
  assert.ok(manifest.icons.some((x) => x.sizes === '512x512' && x.type === 'image/png' && x.purpose === 'any'));
  assert.ok(manifest.icons.some((x) => x.sizes === '512x512' && x.type === 'image/png' && x.purpose === 'maskable'));
  assert.ok(manifest.icons.some((x) => x.sizes === 'any' && x.type === 'image/svg+xml' && x.purpose === 'any'));

  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(root, 'www', icon.src)), `Missing manifest icon: ${icon.src}`);
  }
  assert.ok(existsSync(join(root, 'www/icons/apple-touch-icon-180.png')));

  const page = read('www/index.html');
  assert.match(page, /rel="manifest"/);
  assert.match(page, /rel="apple-touch-icon"/);
  assert.match(page, /<script type="module" src="\.\/js\/app\.js"><\/script>/);
  assert.doesNotMatch(page, /\sstyle="/, 'index.html should not contain inline style attributes');

  const sw = read('www/sw.js');
  assert.ok(sw.includes(`'pure-sudoku-v${pkg.version}'`), 'SW CACHE_NAME must match package.json version');
  assert.match(sw, /event\.request\.mode === 'navigate'/);
  assert.match(sw, /ignoreSearch:\s*true/);
  assert.match(sw, /SKIP_WAITING/);
});

test('Android retains app identity, enforces zero permissions, and fixes platform bugs', () => {
  const gradle = read('android/app/build.gradle.kts');
  const mf = read('android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
  const activity = read('android/app/src/main/java/com/puresudoku/material/MainActivity.kt');

  assert.match(gradle, /applicationId = "com\.trishul\.sudoku"/);
  assert.match(gradle, /targetSdk = 36/);
  assert.match(gradle, /versionCode = appVersionCode/);
  assert.match(gradle, /syncWebAssets/);
  assert.match(gradle, /includeInApk = false/);
  assert.match(gradle, /requireSigning/);

  assert.doesNotMatch(mf, /<uses-permission/);
  assert.match(mf, /android:allowBackup="false"/);
  assert.match(mf, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  assert.match(mf, /android:enableOnBackInvokedCallback="true"/);
  assert.match(mf, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(mf, /android:roundIcon="@mipmap\/ic_launcher_round"/);
  assert.doesNotMatch(mf, /android:screenOrientation="portrait"/);
  assert.match(mf, /fontScale/);
  assert.match(mf, /smallestScreenSize/);

  assert.match(activity, /allowFileAccess = false/);
  assert.match(activity, /blockNetworkLoads = true/);
  assert.match(activity, /WindowInsets\.CONSUMED/);
  assert.match(activity, /onRenderProcessGone/);
  assert.match(activity, /WeakReference/);
  assert.match(activity, /appassets\.androidplatform\.net/);
  assert.match(activity, /root\.setBackgroundColor/);

  assert.ok(existsSync(join(root, 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml')));
  assert.ok(existsSync(join(root, 'android/app/src/main/res/drawable/ic_launcher_monochrome.xml')));
  assert.ok(existsSync(join(root, 'android/app/src/main/res/values-night/themes.xml')));
  assert.ok(existsSync(join(root, 'android/app/src/main/res/values-v31/themes.xml')));
  assert.ok(existsSync(join(root, 'android/app/src/main/res/xml/data_extraction_rules.xml')));
});

test('Release workflow requires signing secrets and tags', () => {
  const releaseYaml = read('.github/workflows/release.yml');
  for (const secret of ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) {
    assert.ok(releaseYaml.includes(secret));
  }
  assert.match(releaseYaml, /gh release create/);
  assert.match(releaseYaml, /assembleRelease :app:bundleRelease/);
});
