const test = require('node:test');
const assert = require('node:assert/strict');
const { handler } = require('../netlify/functions/notification-delivery-scheduled');

const originalEnv = {
  supabaseUrl: process.env.SUPABASE_URL,
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  fetch: global.fetch,
};

function restoreEnvironment() {
  if (originalEnv.supabaseUrl === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = originalEnv.supabaseUrl;
  if (originalEnv.serviceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalEnv.serviceRoleKey;
  global.fetch = originalEnv.fetch;
}

test('scheduled notification delivery invokes the Edge Function with service-role authorization', async () => {
  let request;
  try {
    process.env.SUPABASE_URL = 'https://project.example/';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    global.fetch = async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, text: async () => '{"processed":0}' };
    };

    const result = await handler();
    assert.equal(request.url, 'https://project.example/functions/v1/notification-delivery');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers.Authorization, 'Bearer test-service-role-key');
    assert.equal(result.statusCode, 200);
    assert.equal(result.body, '{"processed":0}');
  } finally {
    restoreEnvironment();
  }
});

test('scheduled notification delivery fails explicitly when Supabase configuration is missing', async () => {
  try {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    await assert.rejects(handler(), /SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required/);
  } finally {
    restoreEnvironment();
  }
});

test('scheduled notification delivery does not hide Edge Function failures', async () => {
  try {
    process.env.SUPABASE_URL = 'https://project.example';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => '{"error":"Unauthorized"}',
    });

    await assert.rejects(handler(), /returned 401/);
  } finally {
    restoreEnvironment();
  }
});
