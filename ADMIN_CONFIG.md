# Admin Boutique Piyay

`/admin-stats.html` se sèl dashboard administratè a. Dashboard la sèvi ak koneksyon Supabase epi li verifye wòl kont lan dwe `admin` anvan li montre done yo.

## Fonksyon dashboard la

- Wè estatistik, itilizatè, vandè, pwodwi, kòmand ak notifikasyon.
- Efase notifikasyon admin ki gen plis pase 30 jou (sa gen ladan notifikasyon ki poko li yo).
- Revize aplikasyon machann ki an atant; apwouve/aktive oswa refize yo.
- Jere peman, retrè, swivi kòmand, ranbousman, paramèt ak rapò nan onglet **Peman & Ledger** la.
- Dekonekte sou dashboard admin nan.

Ansyen adrès `/admin`, `/admin/admin.html`, `/admin/login.html`, `/admin/products.html` ak `/admin/referral-codes.html` redirije sou `/admin-stats.html`.

Pou sèvi ak dashboard la, konekte avèk yon kont Supabase ki gen wòl `admin` nan tab `profiles`. Pa sèvi ak modpas admin ki estoke nan navigatè oswa yon token `localStorage` kòm pwoteksyon.

## Aplikasyon machann

Aplikasyon ki an atant parèt nan onglet **Aplikasyon Machann**. Aksyon apwobasyon an itilize fonksyon `review_vendor_application` nan `supabase-schema-vendor-applications.sql`. Si tab aplikasyon an pa disponib oswa fonksyon an pa te enstale, aplike fichye SQL sa a nan Supabase SQL Editor.

Si onglet lan montre `permission denied for table vendor_registration_payments`, aplike `supabase-migration-vendor-registration-payment-read.sql` nan Supabase SQL Editor. Migrasyon an bay wòl `authenticated` dwa `SELECT` sèlman, epi RLS limite rezilta yo pou kont administratè.

Pou aktive bouton netwayaj notifikasyon an, kouri `supabase-migration-admin-notification-cleanup.sql` nan Supabase SQL Editor. Fonksyon an efase sèlman notifikasyon ki gen plis pase 30 jou epi li verifye wòl admin sou sèvè.

## Peman ak finans

Tout fonksyon finans yo andedan sèl dashboard la: konekte nan `/admin-stats.html`, epi chwazi onglet **Peman & Ledger**. Li sèvi ak menm sesyon Supabase la; API finans lan verifye wòl admin lan sou sèvè.

Ansyen adrès `/admin/finance.html` redirije sou dashboard prensipal la epi ouvri onglet finans lan. Pa gen lòt kont oswa koneksyon admin pou finans.
