/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function manifest() {
  const exports = {};
  const source = fs.readFileSync(path.join(process.cwd(), 'app/manifest.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(js, { exports });
  return exports.default();
}

test('installed app keeps its existing identity and has usable Android icons', () => {
  const value = manifest();
  assert.equal(value.start_url, '/dashboard');
  assert.ok(!value.id || value.id === '/dashboard', 'an explicit id must preserve the existing start URL identity');
  assert.equal(value.display, 'standalone');
  for (const size of [192, 512]) {
    const icon = value.icons.find((entry) => entry.sizes === `${size}x${size}` && entry.type === 'image/png');
    assert.ok(icon, `missing ${size}px PNG icon`);
    const bytes = fs.readFileSync(path.join(process.cwd(), 'public', icon.src));
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
  assert.ok(value.icons.some((icon) => (icon.purpose || 'any').split(' ').includes('maskable')));
  assert.ok(value.icons.some((icon) => (icon.purpose || 'any').split(' ').includes('any')));
});

test('the offline-cached SVG icon does not depend on another image URL', () => {
  const icon = fs.readFileSync(path.join(process.cwd(), 'public/icon.svg'), 'utf8');
  assert.doesNotMatch(icon, /(?:href|xlink:href)\s*=\s*["'](?:\/|https?:)/i);
});
