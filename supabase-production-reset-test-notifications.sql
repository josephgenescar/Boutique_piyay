-- Targeted production reset for test notifications only.
-- This does not delete real users, sellers, products, orders, payments,
-- newsletter subscriptions, push subscriptions, or ledger entries.
BEGIN;

-- Preview test notification rows before deleting them.
SELECT id, event_key, type, title, created_at
FROM public.admin_notifications
WHERE type = 'notification_test'
   OR event_key LIKE 'notification-test:%'
   OR event_key LIKE 'admin-test:%';

SELECT id, event_key, recipient_role, type, title, created_at
FROM public.notifications
WHERE type = 'notification_test'
   OR event_key LIKE 'notification-test:%';

SELECT id, event_key, recipient_role, category, status, created_at
FROM public.whatsapp_notification_logs
WHERE category = 'test'
   OR event_key LIKE 'admin-test:%';

-- Remove test notification delivery logs first.
DELETE FROM public.notification_delivery_logs
WHERE event_key LIKE 'notification-test:%';

-- Remove test WhatsApp delivery logs.
DELETE FROM public.whatsapp_notification_logs
WHERE category = 'test'
   OR event_key LIKE 'admin-test:%';

-- Remove test rows from the in-app notification center.
DELETE FROM public.notifications
WHERE type = 'notification_test'
   OR event_key LIKE 'notification-test:%';

DELETE FROM public.admin_notifications
WHERE type = 'notification_test'
   OR event_key LIKE 'notification-test:%'
   OR event_key LIKE 'admin-test:%';

COMMIT;
