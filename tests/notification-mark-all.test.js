const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('notification center marks both read flags and refreshes the bell count', () => {
  const source = read('assets/js/notification-center.js');
  const markAll = source.match(/async function markAllRead\(\) \{([\s\S]*?)\n  \}/)?.[1];

  assert.ok(markAll);
  assert.match(markAll, /\.update\(\{ is_read: true, read: true, read_at:/);
  assert.match(markAll, /\.or\(`user_id\.eq\.\$\{user\.id\},seller_id\.eq\.\$\{user\.id\}`\)/);
  assert.match(markAll, /await loadNotifications\(true\)/);
  assert.match(markAll, /Could not mark all notifications as read/);
});

test('seller dashboard mark-all synchronizes the shared notification bell', () => {
  const source = read('dashboard.html');
  const markAll = source.match(/async function markAllAsRead\(\) \{([\s\S]*?)\n    \}/)?.[1];

  assert.ok(markAll);
  assert.match(markAll, /\.update\(\{ is_read: true, read: true, read_at:/);
  assert.match(markAll, /await window\.PiyayNotifications\?\.refresh\?\.\(\)/);
});
