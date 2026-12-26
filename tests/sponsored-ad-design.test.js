const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('sponsored ads use the approved green, navy, white, and yellow palette', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(homepage, /#08B52A/);
  assert.match(homepage, /#087A27/);
  assert.match(homepage, /#101D3A/);
  assert.match(homepage, /#FFD600/);
  assert.match(homepage, /#FFFFFF/);
});

test('Konektem sponsored slide keeps the required link and copy', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(homepage, /https:\/\/konektem\.netlify\.app/);
  assert.match(homepage, /KONEKTEM – Votre logiciel de caisse intelligent/);
  assert.match(homepage, /konektem-smart-connected-checkout\.png/);
  assert.doesNotMatch(homepage, /sponsored-ad-konektem/);
});
