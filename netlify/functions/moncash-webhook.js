const axios = require('axios');
const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');

const SUPABASE_URL = "https://letyferfjpxmstohvgcj.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { transport: ws } }) : null;

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") {
        return { statusCode: 405, body: "Method Not Allowed" };
    }

    try {
        const rawBody = event.body || '';
        const payload = JSON.parse(rawBody);
        const fourPochSecret = String(process.env.FOURPOCH_SECRET_KEY || '').trim();
        if (fourPochSecret && payload.signature) {
            const expectedSignature = crypto.createHmac('sha256', fourPochSecret)
                .update(rawBody)
                .digest('hex');
            const signatureBuffer = Buffer.from(String(payload.signature), 'utf8');
            const expectedBuffer = Buffer.from(expectedSignature, 'utf8');
            if (signatureBuffer.length !== expectedBuffer.length
                || !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
                return { statusCode: 401, body: JSON.stringify({ error: "Invalid webhook signature" }) };
            }
        }
        console.log("🔔 MONCASH WEBHOOK RECEIVIED:", payload);

        const orderId = payload.o || payload.order_id || payload.description?.match(/Boutique Piyay - (BP-[A-F0-9]{10})/i)?.[1];
        const transactionId = payload.v || payload.transaction_id || payload.payment_id;
        const isCompleted = !payload.signature || ['completed', 'successful', 'success'].includes(String(payload.status || '').toLowerCase());

        if (orderId && isCompleted) {
            console.log(`✅ Commande ${orderId} konfime pa Webhook. Tranzaksyon: ${transactionId}`);

            if (supabase) {
                const { error } = await supabase
                    .from('orders')
                    .update({ status: 'paid', updated_at: new Date().toISOString() })
                    .eq('order_group_id', orderId);

                if (error) {
                    console.error('Webhook Supabase update error:', error);
                }
            } else {
                console.warn('Webhook pa gen SUPABASE_SERVICE_ROLE_KEY oswa SUPABASE_ANON_KEY. Pa t ka mete ajou baz done.');
            }
        }

        return {
            statusCode: 200,
            body: JSON.stringify({ message: "Sikse" })
        };
    } catch (err) {
        console.error("❌ Webhook Error:", err);
        return { statusCode: 500, body: "Error" };
    }
};
