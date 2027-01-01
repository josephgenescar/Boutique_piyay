const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const locales = Object.fromEntries(['fr', 'ht'].map((language) => [
    language,
    JSON.parse(read(`locales/${language}.json`))
]));

function hasTranslation(language, key) {
    return key.split('.').reduce((value, part) => value?.[part], locales[language]) !== undefined;
}

function collectKeys(source, pattern, group = 1) {
    return [...source.matchAll(pattern)].map((match) => match[group]);
}

test('seller dashboard and product publishing translations exist in French and Haitian Creole', () => {
    const dashboard = read('dashboard.html');
    const publishingPage = read('vendre.html');
    const whatsappSettings = read('assets/js/whatsapp-vendor-settings.js');
    const notificationCenter = read('assets/js/notification-center.js');
    const pushNotifications = read('assets/js/push-init.js');
    const references = [
        ...collectKeys(dashboard, /data-i18n(?:-placeholder)?="([^"]+)"/g),
        ...collectKeys(dashboard, /data-i18n-attr="([^"]+)"/g)
            .flatMap((attributes) => attributes.split(',').map((entry) => entry.trim().split(':')[1])),
        ...collectKeys(dashboard, /dashboardText\('([^']+)'/g).map((key) => `dashboard.${key}`),
        ...collectKeys(publishingPage, /data-i18n(?:-placeholder)?="([^"]+)"/g),
        ...collectKeys(publishingPage, /data-i18n-attr="([^"]+)"/g)
            .flatMap((attributes) => attributes.split(',').map((entry) => entry.trim().split(':')[1])),
        ...collectKeys(publishingPage, /publishText\('([^']+)'/g).map((key) => `product_publish.${key}`),
        ...collectKeys(whatsappSettings, /\bt\("([^"]+)"/g).map((key) => `dashboard.${key}`),
        ...collectKeys(notificationCenter, /data-i18n(?:-placeholder)?="([^"]+)"/g),
        ...collectKeys(notificationCenter, /data-i18n-attr="([^"]+)"/g)
            .flatMap((attributes) => attributes.split(',').map((entry) => entry.trim().split(':')[1])),
        ...collectKeys(notificationCenter, /\bt\("([^"]+)"/g).map((key) => `notifications_center.${key}`),
        ...collectKeys(pushNotifications, /pushText\("([^"]+)"/g).map((key) => `notifications_center.${key}`)
    ];

    assert.match(dashboard, /assets\/js\/i18n\.js/);
    assert.match(dashboard, /bp:translations-loaded/);
    for (const language of ['fr', 'ht']) {
        for (const key of references) {
            assert.ok(hasTranslation(language, key), `Missing ${language} translation: ${key}`);
        }
    }
});

test('affiliate dashboard omits WhatsApp notification settings but keeps referral sharing', () => {
    const affiliateDashboard = read('affiliate-dashboard.html');
    const sellerDashboard = read('dashboard.html');

    assert.doesNotMatch(affiliateDashboard, /vendor-whatsapp-settings-card|initVendorWhatsAppSettings|whatsapp-vendor-settings\.js/);
    assert.match(affiliateDashboard, /id="shareWhatsapp"/);
    assert.match(sellerDashboard, /assets\/js\/whatsapp-vendor-settings\.js/);
});
