const test = require("node:test");
const assert = require("node:assert/strict");
const {
  categoryForExistingNotification,
  manualCategoryForRole,
  normalizeNoticeText,
  resendExistingNotification,
  sendManualNotice,
} = require("../netlify/functions/whatsapp-admin");

const recipientId = "11111111-1111-4111-8111-111111111111";
const notificationId = "22222222-2222-4222-8222-222222222222";
const profile = {
  id: recipientId,
  role: "seller",
  full_name: "Seller Name",
  shop_name: "Seller Shop",
  is_active_seller: true,
  whatsapp_number: "+50940223344",
};
const preferences = {
  user_id: recipientId,
  phone_e164: "+50940223344",
  verified_at: "2026-01-01T00:00:00.000Z",
  enabled: true,
  consented_at: "2026-01-01T00:00:00.000Z",
  categories: { vendor_account: true, order_new: true },
};

const originalEnv = {};
const configuredEnv = {
  WHATSAPP_ACCESS_TOKEN: "test-access-token",
  WHATSAPP_PHONE_NUMBER_ID: "test-phone-number-id",
  WHATSAPP_BUSINESS_ACCOUNT_ID: "test-business-account-id",
  WHATSAPP_GRAPH_API_VERSION: "v99.0",
  WHATSAPP_UTILITY_TEMPLATE_NAME: "test_utility",
  WHATSAPP_UTILITY_TEMPLATE_LANGUAGE: "fr",
};

test.before(() => {
  for (const [key, value] of Object.entries(configuredEnv)) {
    originalEnv[key] = process.env[key];
    process.env[key] = value;
  }
});

test.after(() => {
  for (const key of Object.keys(configuredEnv)) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test("manual admin notices use account categories only for vendors and affiliates", () => {
  assert.equal(manualCategoryForRole("seller"), "vendor_account");
  assert.equal(manualCategoryForRole("affiliate"), "affiliate_account");
  assert.equal(manualCategoryForRole("customer"), null);
});

test("existing notification forwarding maps only supported vendor and affiliate events", () => {
  assert.equal(categoryForExistingNotification("vendor", "new_order"), "order_new");
  assert.equal(categoryForExistingNotification("vendor", "order_status", { status: "paid" }), "payment");
  assert.equal(categoryForExistingNotification("vendor", "order_status", { status: "shipped" }), "order_status");
  assert.equal(categoryForExistingNotification("affiliate", "affiliate_commission"), "affiliate_commission");
  assert.equal(categoryForExistingNotification("customer", "order_status"), null);
  assert.equal(categoryForExistingNotification("affiliate", "unrecognized_event"), null);
});

test("manual notice text is trimmed, bounded, and rejects markup", () => {
  assert.equal(normalizeNoticeText("  Avi enpòtan  ", 20), "Avi enpòtan");
  assert.equal(normalizeNoticeText("", 20), "");
  assert.equal(normalizeNoticeText("a".repeat(21), 20), "");
  assert.equal(normalizeNoticeText("<b>pa HTML</b>", 30), "");
});

test("manual notice creates matching in-app notification and WhatsApp queue for eligible recipient", async () => {
  const fake = createSupabaseMock({ profile, preferences });
  const response = await sendManualNotice(fake.client, "admin-user-id", {
    recipientIds: [recipientId],
    title: "Mizajou sou kont ou",
    message: "Tanpri verifye enfòmasyon kont vandè ou.",
  });
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);
  assert.equal(body.created, 1);
  assert.equal(body.queued, 1);
  assert.equal(fake.rpcCalls[0].name, "create_boutique_notification");
  assert.equal(fake.rpcCalls[0].args.p_recipient_role, "vendor");
  assert.equal(fake.rpcCalls[0].args.p_type, "vendor_account_update");
  assert.equal(fake.rpcCalls[0].args.p_user_id, recipientId);
});

test("manual notice refuses recipients who have not explicitly opted in", async () => {
  const fake = createSupabaseMock({
    profile,
    preferences: { ...preferences, consented_at: null },
  });
  const response = await sendManualNotice(fake.client, "admin-user-id", {
    recipientIds: [recipientId],
    title: "Mizajou",
    message: "Tanpri tcheke kont ou.",
  });

  assert.equal(response.statusCode, 409);
  assert.equal(fake.rpcCalls.length, 0);
});

test("manual notice supports opted-in affiliates with their affiliate account category enabled", async () => {
  const affiliateProfile = {
    ...profile,
    role: "affiliate",
    is_active_seller: false,
  };
  const affiliatePreferences = {
    ...preferences,
    categories: { affiliate_account: true },
  };
  const fake = createSupabaseMock({ profile: affiliateProfile, preferences: affiliatePreferences });
  const response = await sendManualNotice(fake.client, "admin-user-id", {
    recipientIds: [recipientId],
    title: "Mizajou sou kont afilye ou",
    message: "Tcheke enfòmasyon afilye ou.",
  });
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);
  assert.equal(body.queued, 1);
  assert.equal(fake.rpcCalls[0].args.p_recipient_role, "affiliate");
  assert.equal(fake.rpcCalls[0].args.p_type, "affiliate_account_update");
  assert.equal(fake.rpcCalls[0].args.p_seller_id, null);
});

test("resending an existing vendor notification queues it only for its owner", async () => {
  const notification = {
    id: notificationId,
    user_id: recipientId,
    seller_id: recipientId,
    recipient_role: "vendor",
    type: "new_order",
    title: "Nouvo kòmand",
    message: "Ou resevwa yon kòmand.",
    metadata: {},
  };
  const fake = createSupabaseMock({ profile, preferences, notification });
  const response = await resendExistingNotification(fake.client, { notificationId });

  assert.equal(response.statusCode, 202);
  assert.equal(fake.insertedLog.notification_id, notificationId);
  assert.equal(fake.insertedLog.recipient_user_id, recipientId);
  assert.equal(fake.insertedLog.recipient_role, "vendor");
  assert.equal(fake.insertedLog.category, "order_new");
});

test("resending rejects a vendor notification whose seller owner does not match", async () => {
  const notification = {
    id: notificationId,
    user_id: recipientId,
    seller_id: "33333333-3333-4333-8333-333333333333",
    recipient_role: "vendor",
    type: "new_order",
    title: "Nouvo kòmand",
    message: "Lòt detay.",
    metadata: {},
  };
  const fake = createSupabaseMock({ profile, preferences, notification });
  const response = await resendExistingNotification(fake.client, { notificationId });

  assert.equal(response.statusCode, 404);
  assert.equal(fake.insertedLog, null);
});

function createSupabaseMock({ profile: profileRow, preferences: preferenceRow, notification }) {
  const rpcCalls = [];
  let insertedLog = null;
  const globalSettings = {
    enabled: true,
    categories: { vendor_account: true, affiliate_account: true, order_new: true },
  };
  const client = {
    from(table) {
      let isInsert = false;
      const builder = {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        insert(row) {
          isInsert = true;
          if (table === "whatsapp_notification_logs") insertedLog = row;
          return this;
        },
        async maybeSingle() {
          if (table === "whatsapp_notification_settings") return { data: globalSettings, error: null };
          if (table === "notifications") return { data: notification || null, error: null };
          if (table === "whatsapp_notification_logs") return { data: { id: "log-id", status: "pending" }, error: null };
          return { data: null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(isInsert
            ? { data: null, error: null }
            : {
              data: table === "profiles" ? [profileRow]
                : table === "whatsapp_vendor_notification_settings" ? [preferenceRow]
                  : null,
              error: null,
            }).then(resolve, reject);
        },
      };
      return builder;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      return { data: notificationId, error: null };
    },
  };
  return { client, rpcCalls, get insertedLog() { return insertedLog; } };
}
