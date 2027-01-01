const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeBroadcast } = require('../netlify/functions/_push-validation');
const { sendTransactionalEmail } = require('../netlify/functions/_transactional-email');
const { getPublicPushSubscriptions } = require('../netlify/functions/process-notification-delivery');
const { buildNewProductPush } = require('../netlify/functions/broadcast-notification');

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

test('new product push highlights product details without naming the seller shop', () => {
  const notification = buildNewProductPush({
    title: '  Maillot 2026\nAyiti  ',
    category: 'Rad',
    price: 2500,
    seller_name: 'Boutik Seller',
  });

  assert.equal(notification.title, 'Nouvo pwodwi disponib');
  assert.match(notification.body, /Maillot 2026 Ayiti/);
  assert.match(notification.body, /Rad/);
  assert.match(notification.body, /HTG/);
  assert.match(notification.body, /Dekouvri l kounye a!/);
  assert.doesNotMatch(notification.body, /Boutik Seller/);
  assert.doesNotMatch(buildNewProductPush({ title: 'Soulye', price: null }).body, /0 HTG/);
});

test('opening a notification marks it read before navigating and refreshes the dashboard script', () => {
  const notificationCenter = fs.readFileSync(
    path.resolve(__dirname, '../assets/js/notification-center.js'),
    'utf8'
  );
  const dashboard = fs.readFileSync(path.resolve(__dirname, '../dashboard.html'), 'utf8');

  assert.match(notificationCenter, /event\.preventDefault\(\);[\s\S]*await markRead\(openLink\.dataset\.openNotification\);[\s\S]*window\.location\.assign\(openLink\.href\)/);
  assert.match(dashboard, /notification-center\.js\?v=3/);
});

test('floating push activation is available until the device is subscribed', () => {
  const pushClient = fs.readFileSync(path.resolve(__dirname, '../assets/js/push-init.js'), 'utf8');
  assert.match(pushClient, /id = "piyay-push-floating"/);
  assert.match(pushClient, /togglePushNotifications\(true\)/);
  assert.match(pushClient, /active \|\| Notification\.permission === "denied"/);
  assert.match(pushClient, /top: 150px/);
  assert.match(pushClient, /if \(subscription\) await savePushSubscription\(subscription\)/);
  assert.doesNotMatch(pushClient, /activationOnly && !pushUserSignedIn/);
  assert.doesNotMatch(pushClient, /window\.location\.href = `\/login\.html\?redirect=/);
  assert.doesNotMatch(pushClient, /piyay_push_prompt_dismissed_until/);
});

test('push registration supports guest opt-in and unsubscribe while validating supplied sessions', async () => {
  const registrationPath = path.resolve(__dirname, '../netlify/functions/push-registration.js');
  const registrationSource = fs.readFileSync(registrationPath, 'utf8');
  let savedSubscription;
  let authCalls = 0;
  const deleteFilters = [];
  const fakeSupabase = {
    auth: {
      async getUser(token) {
        authCalls += 1;
        return token === 'valid-token'
          ? { data: { user: { id: 'account-1' } }, error: null }
          : { data: { user: null }, error: new Error('Invalid token') };
      },
    },
    from(tableName) {
      assert.equal(tableName, 'push_subscriptions');
      return {
        async upsert(subscription) {
          savedSubscription = subscription;
          return { error: null };
        },
        delete() {
          const query = {
            eq(column, value) {
              deleteFilters.push([column, value]);
              return query;
            },
            then(resolve, reject) {
              return Promise.resolve({ error: null }).then(resolve, reject);
            },
          };
          return query;
        },
      };
    },
  };
  const moduleExports = {};
  vm.runInNewContext(registrationSource, {
    exports: moduleExports,
    require: (name) => {
      if (name === '@supabase/supabase-js') return { createClient: () => fakeSupabase };
      if (name === 'ws') return {};
      throw new Error(`Unexpected dependency: ${name}`);
    },
    process: { env: { SUPABASE_SERVICE_ROLE_KEY: 'service-key', SITE_ORIGIN: siteOrigin } },
    URL,
    console,
    Date,
  });

  const baseEvent = {
    headers: { origin: siteOrigin },
    body: JSON.stringify({
      subscription: {
        endpoint: 'https://push.example.test/device',
        keys: { p256dh: 'public-key', auth: 'auth-key' },
      },
    }),
  };
  const guestResponse = await moduleExports.handler({ ...baseEvent, httpMethod: 'POST' });
  assert.equal(guestResponse.statusCode, 200);
  assert.equal(savedSubscription.user_id, null);
  assert.equal(authCalls, 0);

  const accountResponse = await moduleExports.handler({
    ...baseEvent,
    httpMethod: 'POST',
    headers: { ...baseEvent.headers, authorization: 'Bearer valid-token' },
  });
  assert.equal(accountResponse.statusCode, 200);
  assert.equal(savedSubscription.user_id, 'account-1');
  assert.equal(authCalls, 1);

  const invalidSessionResponse = await moduleExports.handler({
    ...baseEvent,
    httpMethod: 'POST',
    headers: { ...baseEvent.headers, authorization: 'Bearer invalid-token' },
  });
  assert.equal(invalidSessionResponse.statusCode, 401);

  const guestDeleteResponse = await moduleExports.handler({
    ...baseEvent,
    httpMethod: 'DELETE',
    headers: { ...baseEvent.headers, authorization: 'Bearer invalid-token' },
  });
  assert.equal(guestDeleteResponse.statusCode, 200);
  assert.deepEqual(deleteFilters, [
    ['endpoint', 'https://push.example.test/device'],
    ['p256dh', 'public-key'],
    ['auth', 'auth-key'],
  ]);
});

test('welcome toast appears once per session and waits for other prompts or toasts', () => {
  const layout = fs.readFileSync(path.resolve(__dirname, '../_layouts/default.html'), 'utf8');
  assert.match(layout, /piyay-welcome-notice-session:v1/);
  assert.match(layout, /installBannerVisible \|\| otherToastVisible/);
  assert.match(layout, /}, 4500\)/);
  assert.match(layout, /top: 84px; left: 50%; transform: translateX\(-50%\)/);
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

test('public push recipients are paginated and subscriptions with push disabled are excluded', async () => {
  const subscriptions = Array.from({ length: 501 }, (_, index) => ({
    user_id: `user-${index}`,
    endpoint: `https://push.example.test/${index}`,
    p256dh: 'public-key',
    auth: 'auth-key',
  }));
  subscriptions.push({
    user_id: null,
    endpoint: 'https://push.example.test/anonymous',
    p256dh: 'public-key',
    auth: 'auth-key',
  });
  const disabledUserIds = new Set(['user-0']);
  const ranges = [];
  const preferenceBatches = [];
  const client = {
    from(tableName) {
      const query = {
        select() { return query; },
        order() { return query; },
        range(start, end) {
          ranges.push([start, end]);
          return Promise.resolve({ data: subscriptions.slice(start, end + 1), error: null });
        },
        in(_column, userIds) {
          preferenceBatches.push(userIds);
          return Promise.resolve({
            data: userIds
              .filter((userId) => disabledUserIds.has(userId))
              .map((user_id) => ({ user_id, push_enabled: false })),
            error: null,
          });
        },
      };
      assert.ok(['push_subscriptions', 'notification_preferences'].includes(tableName));
      return query;
    },
  };

  const eligible = await getPublicPushSubscriptions(client);
  assert.deepEqual(ranges, [[0, 499], [500, 999]]);
  assert.deepEqual(preferenceBatches.map((batch) => batch.length), [500, 1]);
  assert.equal(eligible.length, 501);
  assert.ok(eligible.some((subscription) => subscription.user_id === null));
  assert.ok(eligible.every((subscription) => subscription.user_id !== 'user-0'));
});

test('automatic push migration queues public products without email and adds missing event triggers', () => {
  const migration = fs.readFileSync(
    path.resolve(__dirname, '../supabase-migration-automatic-push-events.sql'),
    'utf8'
  );
  assert.match(migration, /'public_subscribers', 'new_product'/);
  assert.match(migration, /'product:public:' \|\| NEW\.id::text,\s*false/);
  assert.match(migration, /NEW\.category/);
  assert.match(migration, /NEW\.price/);
  assert.match(migration, /Dekouvri l kounye a!/);
  assert.match(migration, /NEW\.is_approved IS NOT TRUE/);
  assert.match(migration, /trigger_marketplace_payment_status_push/);
  assert.match(migration, /trigger_vendor_subscription_payment_push/);
  assert.match(migration, /trigger_product_promotion_payment_push/);
  assert.match(migration, /trigger_supplier_payout_status_push/);
  assert.match(migration, /trigger_affiliate_payout_status_push/);
  assert.match(migration, /trigger_affiliate_commission_status_push/);
  assert.match(migration, /trigger_affiliate_commission_available_push/);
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
