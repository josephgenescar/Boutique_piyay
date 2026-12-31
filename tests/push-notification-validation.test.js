const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeBroadcast } = require('../netlify/functions/_push-validation');
const { sendTransactionalEmail } = require('../netlify/functions/_transactional-email');

const siteOrigin = 'https://boutiquepiyay.com';

test('service worker build version clears old app caches and claims existing tabs', async () => {
  const listeners = {};
  const openedCaches = [];
  const deletedCaches = [];
  let claimed = false;
  const source = fs.readFileSync(path.resolve(__dirname, '../sw.js'), 'utf8')
    .replace(/^---\r?\n---\r?\n/, '')
    .replace('{{ site.time | date: "%Y%m%d%H%M%S" }}', '20261231180000');
  vm.runInNewContext(source, {
    self: {
      addEventListener: (eventName, listener) => { listeners[eventName] = listener; },
      skipWaiting: async () => {},
      registration: { showNotification: async () => {} },
      location: { origin: siteOrigin },
    },
    caches: {
      open: async (name) => {
        openedCaches.push(name);
        return { addAll: async () => {} };
      },
      keys: async () => ['piyay-v5', 'unrelated-cache'],
      delete: async (name) => { deletedCaches.push(name); },
    },
    clients: { claim: async () => { claimed = true; } },
    URL,
    Response,
    Date,
  });

  let installWait;
  listeners.install({ waitUntil: (promise) => { installWait = promise; } });
  await installWait;
  let activateWait;
  listeners.activate({ waitUntil: (promise) => { activateWait = promise; } });
  await activateWait;

  assert.deepEqual(openedCaches, ['piyay-20261231180000']);
  assert.deepEqual(deletedCaches, ['piyay-v5']);
  assert.equal(claimed, true);
});

test('service worker uses a stable, silent-replacement tag for duplicate push events', async () => {
  const listeners = {};
  const shown = [];
  const source = fs.readFileSync(path.resolve(__dirname, '../sw.js'), 'utf8')
    .replace(/^---\r?\n---\r?\n/, '')
    .replace('{{ site.time | date: "%Y%m%d%H%M%S" }}', '20261231180000');
  const serviceWorker = {
    addEventListener: (eventName, listener) => { listeners[eventName] = listener; },
    skipWaiting: async () => {},
    registration: {
      showNotification: async (title, options) => { shown.push({ title, options }); },
    },
    location: { origin: siteOrigin },
  };
  vm.runInNewContext(source, {
    self: serviceWorker,
    caches: { open: async () => ({ addAll: async () => {} }), keys: async () => [] },
    clients: {},
    URL,
    Response,
    Date,
  });

  const sendPush = async (id) => {
    let delivery;
    listeners.push({
      data: { json: () => ({
        title: 'Nouvo kòmand',
        type: 'new_order',
        data: { notification_id: id },
      }) },
      waitUntil: (promise) => { delivery = promise; },
    });
    await delivery;
  };

  await sendPush('same-notification');
  await sendPush('same-notification');
  await sendPush('different-notification');
  assert.equal(shown.length, 3);
  assert.equal(shown[0].options.tag, shown[1].options.tag);
  assert.equal(shown[0].options.renotify, false);
  assert.notEqual(shown[0].options.tag, shown[2].options.tag);
});

test('push test button calls the authenticated server endpoint instead of displaying a local notification', () => {
  const pushClient = fs.readFileSync(path.resolve(__dirname, '../assets/js/push-init.js'), 'utf8');
  assert.match(pushClient, /PUSH_TEST_URL = "\/\.netlify\/functions\/admin-test-push"/);
  assert.match(pushClient, /fetch\(PUSH_TEST_URL/);
  assert.doesNotMatch(pushClient, /registration\.showNotification/);
  assert.match(pushClient, /navigator\.serviceWorker\.register\("\/sw\.js"/);
});

test('notification scheduler reports a missing or failed Web Push bridge as an Edge Function failure', () => {
  const deliveryFunction = fs.readFileSync(
    path.resolve(__dirname, '../supabase/functions/notification-delivery/index.ts'),
    'utf8'
  );
  assert.match(deliveryFunction, /if \(!netlifyDeliveryUrl \|\| !internalSecret\)/);
  assert.match(deliveryFunction, /push: pushResult,\s*\}, pushFailed \? 502 : 200/);
});

test('Netlify push functions pass the WebSocket transport through Supabase Realtime options', () => {
  const functions = [
    'push-registration.js',
    'broadcast-notification.js',
    'admin-broadcast-notification.js',
  ];

  for (const functionName of functions) {
    const functionPath = path.resolve(__dirname, '../netlify/functions', functionName);
    const result = spawnSync(process.execPath, ['-e', `global.WebSocket = undefined; require(${JSON.stringify(functionPath)});`], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      },
    });

    assert.equal(result.status, 0, `${functionName}: ${result.stderr}`);
  }
});

test('notification flow hardening disables registration email queue but keeps in-app and push', () => {
  const migration = fs.readFileSync(
    path.resolve(__dirname, '../supabase-migration-notification-flow-hardening.sql'),
    'utf8'
  );
  assert.match(migration, /p_email_delivery boolean DEFAULT true/);
  assert.match(migration, /WHEN NEW\.role = 'affiliate' THEN 'affiliate'/);
  assert.match(migration, /'profile:registered:' \|\| NEW\.id::text,[\s\S]*?false/);
});

test('affiliate commission and payout notification migrations queue email delivery', () => {
  const migrationPaths = [
    '../supabase-migration-whatsapp-notifications.sql',
    '../supabase-migration-affiliate-email-notifications.sql',
  ];

  for (const migrationPath of migrationPaths) {
    const migration = fs.readFileSync(path.resolve(__dirname, migrationPath), 'utf8');
    assert.match(migration, /'affiliate:commission:' \|\| NEW\.id::text\s*\n\s*\)/);
    assert.match(migration, /jsonb_build_object\([\s\S]*?'payment_reference', NEW\.payment_reference[\s\S]*?\),\s*\n\s*event_key\s*\n\s*\)/);
  }
});

test('transactional emails send one recipient per Brevo request', async () => {
  const previous = {
    apiKey: process.env.BREVO_API_KEY,
    senderEmail: process.env.BREVO_SENDER_EMAIL,
    fetch: global.fetch,
  };
  const requests = [];
  try {
    process.env.BREVO_API_KEY = 'test-brevo-key';
    process.env.BREVO_SENDER_EMAIL = 'orders@example.test';
    global.fetch = async (url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ messageId: `message-${requests.length}` }) };
    };

    await sendTransactionalEmail({
      to: ['customer@example.test', 'seller@example.test', 'customer@example.test'],
      subject: 'Kòmand',
      html: '<p>Detay prive</p>',
    });
    assert.deepEqual(requests.map((request) => request.to), [
      [{ email: 'customer@example.test' }],
      [{ email: 'seller@example.test' }],
    ]);
  } finally {
    if (previous.apiKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = previous.apiKey;
    if (previous.senderEmail === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = previous.senderEmail;
    global.fetch = previous.fetch;
  }
});

test('admin push broadcasts accept short messages and same-site links', () => {
  assert.deepEqual(normalizeBroadcast({
    title: 'Nouvo pwodwi',
    message: 'Gade dènye pwodwi yo nan boutik la.',
    audience: 'clients',
    url: '/shop/?category=mode',
  }, siteOrigin), {
    title: 'Nouvo pwodwi',
    message: 'Gade dènye pwodwi yo nan boutik la.',
    audience: 'clients',
    url: '/shop/?category=mode',
  });
});

test('admin push broadcasts reject external destinations and unknown audiences', () => {
  const request = {
    title: 'Enfòmasyon',
    message: 'Li mesaj la.',
    audience: 'all',
    url: 'https://example.com/',
  };
  assert.throws(() => normalizeBroadcast(request, siteOrigin), /Boutique Piyay/);
  assert.throws(() => normalizeBroadcast({ ...request, url: '/', audience: 'everyone' }, siteOrigin), /Gwoup/);
});

test('admin push broadcasts enforce concise title and message lengths', () => {
  assert.throws(() => normalizeBroadcast({
    title: 't'.repeat(81),
    message: 'Mesaj',
    audience: 'all',
  }, siteOrigin), /80 karaktè/);
  assert.throws(() => normalizeBroadcast({
    title: 'Tit',
    message: 'm'.repeat(241),
    audience: 'all',
  }, siteOrigin), /240 karaktè/);
});

test('transactional order email uses Brevo when configured', async () => {
  const previous = {
    apiKey: process.env.BREVO_API_KEY,
    senderEmail: process.env.BREVO_SENDER_EMAIL,
    senderName: process.env.BREVO_SENDER_NAME,
    resendKey: process.env.RESEND_API_KEY,
    fetch: global.fetch,
  };
  let request;
  try {
    process.env.BREVO_API_KEY = 'test-brevo-key';
    process.env.BREVO_SENDER_EMAIL = 'orders@example.test';
    process.env.BREVO_SENDER_NAME = 'Boutique Piyay';
    process.env.RESEND_API_KEY = 'test-resend-key';
    global.fetch = async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ messageId: 'test-message-id' }) };
    };

    const result = await sendTransactionalEmail({
      to: 'seller@example.test',
      subject: 'Nouvo kòmand',
      html: '<p>Nouvo kòmand</p>',
    });
    assert.equal(result.provider, 'brevo');
    assert.equal(request.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(request.options.headers['api-key'], 'test-brevo-key');
    assert.deepEqual(JSON.parse(request.options.body).to, [{ email: 'seller@example.test' }]);
  } finally {
    if (previous.apiKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = previous.apiKey;
    if (previous.senderEmail === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = previous.senderEmail;
    if (previous.senderName === undefined) delete process.env.BREVO_SENDER_NAME;
    else process.env.BREVO_SENDER_NAME = previous.senderName;
    if (previous.resendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous.resendKey;
    global.fetch = previous.fetch;
  }
});
