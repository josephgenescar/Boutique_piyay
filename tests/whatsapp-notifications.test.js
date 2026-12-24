const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeE164, sendWhatsAppTemplate } = require("../netlify/functions/_whatsapp");
const { resolveRecipient } = require("../netlify/functions/whatsapp-delivery-scheduled");
const { handler: webhookHandler } = require("../netlify/functions/whatsapp-webhook");

const envNames = [
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_BUSINESS_ACCOUNT_ID",
  "WHATSAPP_GRAPH_API_VERSION",
  "WHATSAPP_UTILITY_TEMPLATE_NAME",
  "WHATSAPP_UTILITY_TEMPLATE_LANGUAGE",
  "WHATSAPP_OTP_TEMPLATE_NAME",
  "WHATSAPP_OTP_TEMPLATE_LANGUAGE",
];
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
const originalFetch = global.fetch;

test.afterEach(() => {
  global.fetch = originalFetch;
  for (const name of envNames) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
});

test("WhatsApp number normalization accepts international format only", () => {
  assert.equal(normalizeE164("+509 1234-5678"), "+50912345678");
  assert.equal(normalizeE164("0050912345678"), "+50912345678");
  assert.equal(normalizeE164("1234-5678"), "");
  assert.equal(normalizeE164("+509abc12345678"), "");
});

test("webhook verification is rejected when its server-side token is not configured", async () => {
  const originalToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  try {
    const response = await webhookHandler({
      httpMethod: "GET",
      queryStringParameters: {
        "hub.mode": "subscribe",
        "hub.verify_token": "",
        "hub.challenge": "challenge",
      },
    });
    assert.equal(response.statusCode, 403);
  } finally {
    if (originalToken === undefined) delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    else process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = originalToken;
  }
});

test("customer notification rows are never eligible for WhatsApp", async () => {
  const result = await resolveRecipient({}, { enabled: true, categories: { order_new: true } }, {
    recipient_role: "customer",
    recipient_user_id: "customer-id",
    category: "order_new",
  }, {
    recipient_role: "customer",
    user_id: "customer-id",
    seller_id: null,
  });
  assert.match(result.skipReason, /administrators or vendors only/i);
});

test("vendor notifications cannot cross the seller ownership boundary", async () => {
  const result = await resolveRecipient({}, { enabled: true, categories: { order_new: true } }, {
    recipient_role: "vendor",
    recipient_user_id: "seller-a",
    category: "order_new",
  }, {
    recipient_role: "vendor",
    user_id: "seller-a",
    seller_id: "seller-b",
  });
  assert.match(result.skipReason, /does not match/i);
});

test("affiliate notifications only reach the matching affiliate account", async () => {
  const result = await resolveRecipient({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: "affiliate-a", role: "affiliate", full_name: "Affiliate A" },
            error: null,
          }),
        }),
      }),
    }),
  }, {
    enabled: true,
    categories: { affiliate_commission: true },
  }, {
    recipient_role: "affiliate",
    recipient_user_id: "affiliate-a",
    category: "affiliate_commission",
  }, {
    recipient_role: "affiliate",
    user_id: "affiliate-b",
    seller_id: null,
  });
  assert.match(result.skipReason, /does not match/i);
});

test("Meta Cloud API sends an approved template without exposing credentials in the payload", async () => {
  Object.assign(process.env, {
    WHATSAPP_ACCESS_TOKEN: "server-side-test-token",
    WHATSAPP_PHONE_NUMBER_ID: "phone-id",
    WHATSAPP_BUSINESS_ACCOUNT_ID: "business-id",
    WHATSAPP_GRAPH_API_VERSION: "v-test",
    WHATSAPP_UTILITY_TEMPLATE_NAME: "boutique_piyay_alert",
    WHATSAPP_UTILITY_TEMPLATE_LANGUAGE: "fr",
  });

  let requestUrl;
  let requestOptions;
  global.fetch = async (url, options) => {
    requestUrl = String(url);
    requestOptions = options;
    return new Response(JSON.stringify({ messages: [{ id: "wamid.test" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await sendWhatsAppTemplate({
    to: "+50912345678",
    templateName: process.env.WHATSAPP_UTILITY_TEMPLATE_NAME,
    language: process.env.WHATSAPP_UTILITY_TEMPLATE_LANGUAGE,
    parameters: ["order", "Test", "Order details", "ref-1", "100 HTG", "https://example.test"],
  });

  assert.equal(result.messageId, "wamid.test");
  assert.match(requestUrl, /phone-id\/messages$/);
  assert.equal(requestOptions.headers.Authorization, "Bearer server-side-test-token");
  assert.equal(requestOptions.body.includes("server-side-test-token"), false);
  const payload = JSON.parse(requestOptions.body);
  assert.equal(payload.messaging_product, "whatsapp");
  assert.equal(payload.to, "50912345678");
  assert.equal(payload.type, "template");
  assert.equal(payload.template.name, "boutique_piyay_alert");
  assert.equal(payload.template.components[0].parameters.length, 6);
});

test("Meta Cloud API includes the OTP in the authentication template body and URL button", async () => {
  Object.assign(process.env, {
    WHATSAPP_ACCESS_TOKEN: "server-side-test-token",
    WHATSAPP_PHONE_NUMBER_ID: "phone-id",
    WHATSAPP_BUSINESS_ACCOUNT_ID: "business-id",
    WHATSAPP_GRAPH_API_VERSION: "v-test",
    WHATSAPP_OTP_TEMPLATE_NAME: "boutique_piyay_verification",
    WHATSAPP_OTP_TEMPLATE_LANGUAGE: "en_US",
  });

  let requestOptions;
  global.fetch = async (_url, options) => {
    requestOptions = options;
    return new Response(JSON.stringify({ messages: [{ id: "wamid.otp-test" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  await sendWhatsAppTemplate({
    to: "+50912345678",
    templateName: process.env.WHATSAPP_OTP_TEMPLATE_NAME,
    language: process.env.WHATSAPP_OTP_TEMPLATE_LANGUAGE,
    parameters: ["123456"],
    purpose: "otp",
  });

  const { template } = JSON.parse(requestOptions.body);
  assert.deepEqual(template.components, [
    { type: "body", parameters: [{ type: "text", text: "123456" }] },
    {
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: "123456" }],
    },
  ]);
});

test("Meta Cloud API rejects invalid OTP template parameters before sending", async () => {
  Object.assign(process.env, {
    WHATSAPP_ACCESS_TOKEN: "server-side-test-token",
    WHATSAPP_PHONE_NUMBER_ID: "phone-id",
    WHATSAPP_BUSINESS_ACCOUNT_ID: "business-id",
    WHATSAPP_GRAPH_API_VERSION: "v-test",
    WHATSAPP_OTP_TEMPLATE_NAME: "boutique_piyay_verification",
    WHATSAPP_OTP_TEMPLATE_LANGUAGE: "en_US",
  });
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    return new Response("{}", { status: 200 });
  };

  await assert.rejects(sendWhatsAppTemplate({
    to: "+50912345678",
    templateName: "verification_code",
    language: "en_US",
    parameters: ["12345"],
    purpose: "otp",
  }), /one six-digit code/);
  assert.equal(fetchCalled, false);
});
