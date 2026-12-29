const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('PWA splash colors use a clean light background and the brand accent', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const layout = fs.readFileSync(path.join(root, '_layouts/default.html'), 'utf8');

  assert.equal(manifest.background_color, '#ffffff');
  assert.equal(manifest.theme_color, '#f97316');
  assert.match(layout, /<meta name="theme-color" content="#f97316">/);
  assert.match(layout, /<meta name="apple-mobile-web-app-status-bar-style" content="default">/);
});

test('PWA icons have square PNG dimensions matching the manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

  for (const icon of manifest.icons) {
    const imagePath = path.join(root, icon.src.replace(/^\//, ''));
    const image = fs.readFileSync(imagePath);
    assert.equal(image.toString('hex', 0, 8), '89504e470d0a1a0a', `${icon.src} must be a PNG`);

    const width = image.readUInt32BE(16);
    const height = image.readUInt32BE(20);
    const declaredSize = Number(icon.sizes.split('x')[0]);
    assert.equal(width, declaredSize, `${icon.src} width must match its manifest size`);
    assert.equal(height, declaredSize, `${icon.src} height must match its manifest size`);
  }
});
