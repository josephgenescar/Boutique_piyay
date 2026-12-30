const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdminTestPushHandler } = require("../netlify/functions/admin-test-push");

function createSupabase({ user = { id: "admin-1" }, role = "admin", subscriptions = [{ endpoint: "https://push.example/device" }] } = {}) {
  return {
    auth: {
      getUser: async (token) => ({
        data: { user: token === "valid-token" ? user : null },
        error: token === "valid-token" ? null : new Error("Invalid token"),
      }),
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: table === "profiles" ? { role } : null,
          error: null,
        }),
        then(resolve) {
          assert.equal(table, "push_subscriptions");
          return Promise.resolve({ data: subscriptions, error: null }).then(resolve);
        },
      };
    },
  };
}

function createEvent(authorization = "Bearer valid-token") {
  return { httpMethod: "POST", headers: { authorization } };
}

async function bodyOf(response) {
  return JSON.parse(response.body);
}

test("admin push test sends a real server push only to the authenticated admin", async () => {
  let delivery;
  const handler = createAdminTestPushHandler({
    supabase: createSupabase(),
    isPushConfigured: () => true,
    sendPushToUserIds: async (...args) => {
      delivery = args;
      return { sent: 1, failed: 0, skipped: false };
    },
  });

  const response = await handler(createEvent());
  assert.equal(response.statusCode, 200);
  assert.equal((await bodyOf(response)).sent, 1);
  assert.equal(delivery[1][0], "admin-1");
  assert.equal(delivery[2].type, "push_test");
  assert.equal(delivery[2].data.click_url, "/admin-stats.html");
});

test("admin push test rejects unauthenticated and non-admin callers", async () => {
  const makeHandler = (supabase) => createAdminTestPushHandler({
    supabase,
    isPushConfigured: () => true,
    sendPushToUserIds: async () => ({ sent: 1, failed: 0 }),
  });

  assert.equal((await makeHandler(createSupabase())(createEvent(""))).statusCode, 401);
  assert.equal((await makeHandler(createSupabase({ role: "seller" }))(createEvent())).statusCode, 403);
});

test("admin push test surfaces missing VAPID keys and missing device subscriptions", async () => {
  const makeHandler = ({ isPushConfigured, subscriptions }) => createAdminTestPushHandler({
    supabase: createSupabase({ subscriptions }),
    isPushConfigured,
    sendPushToUserIds: async () => ({ sent: 1, failed: 0 }),
  });

  assert.equal((await makeHandler({ isPushConfigured: () => false, subscriptions: [{}] })(createEvent())).statusCode, 503);
  assert.equal((await makeHandler({ isPushConfigured: () => true, subscriptions: [] })(createEvent())).statusCode, 409);
});

test("admin push test reports provider delivery failures instead of showing success", async () => {
  const handler = createAdminTestPushHandler({
    supabase: createSupabase(),
    isPushConfigured: () => true,
    sendPushToUserIds: async () => ({ sent: 0, failed: 1, skipped: false }),
  });

  const response = await handler(createEvent());
  assert.equal(response.statusCode, 502);
  assert.equal((await bodyOf(response)).code, "PUSH_DELIVERY_FAILED");
});
