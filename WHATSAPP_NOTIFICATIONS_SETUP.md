# Meta WhatsApp Cloud notifications

## Delivery rules

- WhatsApp delivery is disabled until an administrator enables it in the admin dashboard.
- Only the administrator and active vendors with a verified number and explicit consent can receive messages. Customer notification rows are never queued or sent by WhatsApp.
- Vendor delivery rechecks that the notification owner, seller ID, and active profile all match. Order details are loaded with a seller-ID filter; customer email and phone are never included in vendor messages.
- Affiliate delivery is restricted to active `affiliate` profiles and to their own verified, opted-in WhatsApp settings. Affiliates receive only account, commission/referral, and payout notifications.
- Email notifications continue through the existing Supabase/Netlify email paths. WhatsApp has its own queue and logs.
- The queue is idempotent and each message is attempted once. Failed messages are logged, not automatically retried.

## Database migration

Apply `supabase-migration-whatsapp-notifications.sql` in Supabase SQL Editor **after** the marketplace ledger schema and the existing notification-center migrations (`supabase-migration-notification-center.sql`, `supabase-migration-notification-flow-hardening.sql`, and `supabase-migration-order-notification-dedup.sql`).

This is an add-only migration: it creates private WhatsApp settings, verification, and delivery-log tables, an idempotent queue trigger, payment-issue notifications, and a queue-claim RPC. It does not change the existing email or push delivery tables or disable their triggers.

After that migration, apply `supabase-migration-whatsapp-admin-recipient-targeting.sql`. It adds administrator-level affiliate notification categories while preserving existing category choices.

## Meta templates and credentials

Create and get approval for:

1. A **utility** template with six body parameters, in this order:
   `{{1}}` event category, `{{2}}` recipient/name, `{{3}}` event summary and date, `{{4}}` reference, `{{5}}` amount/status, `{{6}}` dashboard link.
2. An **authentication** template using Meta's preset verification-code body and an OTP URL button for vendor verification. The server sends the six-digit code in both the body parameter and button parameter as required by Meta.

Use the exact template names and locale codes shown in Meta. Do not use a marketing template for this notification system.

Set these in **Netlify server-side environment variables**; never put the values in HTML, JavaScript, Git, or a public Supabase table:

```text
WHATSAPP_ACCESS_TOKEN
WHATSAPP_PHONE_NUMBER_ID
WHATSAPP_BUSINESS_ACCOUNT_ID
WHATSAPP_GRAPH_API_VERSION
WHATSAPP_UTILITY_TEMPLATE_NAME
WHATSAPP_UTILITY_TEMPLATE_LANGUAGE
WHATSAPP_OTP_TEMPLATE_NAME
WHATSAPP_OTP_TEMPLATE_LANGUAGE
WHATSAPP_WEBHOOK_VERIFY_TOKEN
WHATSAPP_APP_SECRET
```

The Meta app/token must have the WhatsApp permissions required to read the configured business/phone details, send messages, and receive message status webhooks. `WHATSAPP_GRAPH_API_VERSION` must be a currently supported Graph API version.

In Meta, configure the callback URL as:

```text
https://<your-site-domain>/.netlify/functions/whatsapp-webhook
```

Use the same `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in Meta and Netlify. Subscribe the WhatsApp Business Account to message status notifications. The webhook validates Meta's `X-Hub-Signature-256` using `WHATSAPP_APP_SECRET`.

## Admin and vendor setup

If Supabase reports `create_boutique_notification(...) is not unique`, apply
`supabase-migration-notification-function-overload-repair.sql` once. It removes
the superseded 11-argument notification overload and keeps the canonical
12-argument function used by registration, order, payment, WhatsApp, affiliate,
and payout notification triggers.

1. Deploy the site and functions after applying the SQL migration.
2. Open **Admin → WhatsApp Notification Settings**, set the admin's international number, enter the per-message estimate/currency from Meta billing, choose categories, and save.
3. Confirm the Meta API status is connected. Use **Voye yon mesaj tès reyèl bay admin** to send one actual utility-template message; the UI asks for confirmation first.
4. Each active vendor enters an international number in their dashboard, consents to transactional WhatsApp messages, requests a code, verifies it, then saves their notification preferences.
5. In **Admin → WhatsApp Notification Settings**, enable the wanted vendor and affiliate categories. The recipient list shows saved WhatsApp numbers and eligibility; only active, verified, opted-in recipients with that category enabled can be selected.
6. The admin can create a service notice for selected recipients. It creates the matching in-app notification and queues the same notice for WhatsApp. The admin can also resend a supported existing notification, but only to its original recipient. Manual sends are limited to 50 recipients per request and should not be used for marketing.

The dashboard's monthly cost figure is an estimate using the rate entered by the administrator. Meta pricing varies by destination, template category, and billing terms, so reconcile it against Meta billing. It includes successfully accepted/delivered notification, verification, and test messages.

## Events currently covered

The existing event system supplies new orders, order-status/payment changes, vendor/customer/affiliate registrations, product approval submissions, and vendor account/product updates. Failed, expired, refunded, or manually submitted marketplace payments create administrator alerts.

The project does not currently persist rental/service requests or customer support complaints as Supabase events. Those cannot trigger reliable notifications until the platform has a durable request record and an event trigger for it.

## Validation

Run the focused tests with:

```text
node --test tests/whatsapp-notifications.test.js tests/whatsapp-admin-targeting.test.js
```

Automated tests do not send real messages. A real delivery test requires the Meta account, approved templates, phone number ID, access token, and webhook configuration above.
