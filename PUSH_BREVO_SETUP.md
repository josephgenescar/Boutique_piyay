# Notifikasyon telefòn ak imel tranzaksyonèl

## Ki sèvis ki fè kisa

- **Web Push/VAPID** voye alèt sou navigatè oswa aplikasyon PWA a, menm lè sit la pa louvri. Moun nan dwe peze ikòn klòch la epi aksepte pèmisyon an; sit la pa mande pèmisyon otomatikman.
- **Son devan paj la** bezwen yon aksyon reyèl nan navigatè a. Louvri Paramèt nan klòch la epi peze **Teste** anba “Teste son an” pou aktive odyo a; preferans son an sove sou kont lan ak sou aparèy la. Notifikasyon fin vye granmoun pa jwe son lè paj la rechaje.
- **Son push an aryè-plan** pa ka fòse pa sit la. Navigatè ak sistèm telefòn nan chwazi son notifikasyon an; mòd silans, chanèl notifikasyon Android, konsantrasyon iOS, oswa preferans navigatè ka retire son an. Sit la pa voye dosye son koutim nan push.
- **Brevo** se founisè imèl pou nouvo sant notifikasyon sa a. Edge Function `notification-delivery` itilize `BREVO_API_KEY` ak `BREVO_SENDER_EMAIL` sèlman; li pa itilize kle Resend ki rete pou ansyen sistèm nan.
- Imèl pwomosyonèl oswa kanpay Brevo yo dwe rete separe ak imèl tranzaksyonèl yo. Pa enpòte adrès moun nan yon lis maketing san konsantman yo ak yon fason fasil pou yo dezabòne.

Pou resevwa push sou iPhone, kliyan an dwe ajoute PWA a sou ekran dakèy li epi sèvi ak yon vèsyon iOS/iPadOS ki sipòte Web Push. Sou Android, li ka itilize sit la nan yon navigatè ki sipòte Push API oswa enstale PWA a.

## Etap pou mete push an fonksyon

## Migrasyon sant notifikasyon an

Apwouve dènye migrasyon SQL sa yo nan Supabase SQL Editor, nan lòd sa a:

1. `supabase-migration-push-notifications.sql`
2. `supabase-migration-notification-center.sql`
3. `supabase-migration-order-notification-dedup.sql`
4. `supabase-migration-notification-flow-hardening.sql`
5. Si `supabase-migration-whatsapp-notifications.sql` deja aplike, kouri `supabase-migration-affiliate-email-notifications.sql` pou mete imel pou komisyon ak retrè afilye yo.
6. Deploy/redeploy Edge Functions `notification-delivery` ak `admin-notification`
7. Deploy/redeploy Netlify Functions `process-notification-delivery` ak `notification-delivery-scheduled`

## Supabase Edge Function

Nouvo fonksyon Edge rete pi wo a la:

- `supabase/functions/notification-delivery/index.ts`

Deploy oswa redeploy fonksyon an:

```bash
supabase functions deploy notification-delivery
```

Mete nan **Supabase → Edge Functions → Secrets**:

```text
BREVO_API_KEY = kle API Brevo a
BREVO_SENDER_EMAIL = adrès sender verifye nan Brevo
BREVO_SENDER_NAME = Boutique Piyay
INTERNAL_NOTIFICATION_SECRET = menm valè ak INTERNAL_SECRET nan Netlify
NOTIFICATION_DELIVERY_URL = https://boutiquepiyay.com/.netlify/functions/process-notification-delivery
SITE_ORIGIN = https://boutiquepiyay.com
```

`NOTIFICATION_DELIVERY_URL` se pò pon pou livrezon Web Push ki deja itilize kle VAPID Netlify yo. Si li pa konfigire, Edge Function ap pwosese imel sèlman; repons lan ap bay yon erè klè pou pati push la.

Fonksyon Netlify `notification-delivery-scheduled` lan rele Edge Function lan otomatikman chak 2 minit. Li bezwen `SUPABASE_URL` ak `SUPABASE_SERVICE_ROLE_KEY` nan Netlify Environment Variables. Apre piblikasyon, verifye log fonksyon pwograme sa a pou rezilta imel ak push yo. Pou teste yon fwa manyèlman:

```bash
curl -i \
  -X POST "https://<PROJECT_REF>.supabase.co/functions/v1/notification-delivery" \
  -H "Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>" \
  -H "Content-Type: application/json"
```

Migrasyon sant notifikasyon an ajoute istwa notifikasyon wòl, preferans son/imèl/push, jounal livrezon, RLS, epi trigger pou kòmand, pwodwi ak kont. Edge Function Supabase a voye imel yo; fonksyon Netlify a voye push yo. Yo pa trete menm chanèl la ansanm.
Migrasyon `supabase-migration-order-notification-dedup.sql` la fè yon sèl kont pa resevwa kopi menm evènman kòmand lan si li se buyer, seller, ak/oswa admin.

1. Kouri `supabase-migration-push-notifications.sql` nan Supabase SQL Editor.
2. Kouri `supabase-migration-notification-center.sql` pou tab avi yo, preferans, RLS, jounal livrezon, trigger evènman yo, ak mizajou badge an dirèk.
3. Kouri `supabase-migration-order-notification-dedup.sql` pou evite menm moun nan resevwa menm evènman kòmand lan plizyè fwa lè buyer, seller, ak admin se menm kont lan.
4. Kreye yon pè kle VAPID yon sèl fwa avèk `npx web-push generate-vapid-keys`; mete yo nan Netlify Environment Variables kòm `VAPID_PUBLIC_KEY` ak `VAPID_PRIVATE_KEY`. Pa mete kle prive a nan kòd, nan navigatè, oswa nan Git.
5. Mete `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SITE_ORIGIN`, ak `INTERNAL_SECRET` nan Netlify. `INTERNAL_SECRET` dwe menm ak `INTERNAL_NOTIFICATION_SECRET` nan Supabase Edge Function Secrets. `SITE_ORIGIN` dwe gen domèn sit la ap sèvi a; si gen plizyè domèn, separe yo ak vigil. Kenbe tout kle yo sekrè.
6. Pibliye fonksyon Netlify yo ak aplikasyon an.
7. Sou telefòn oswa navigatè a, louvri sit la, konekte nan kont ki dwe resevwa avi yo, ouvri paramèt klòch la, epi aksepte notifikasyon push yo. Administratè a ka teste diferan gwoup nan **Admin → Voye Alèt Push**.

Nan paramèt klòch la, sèvi ak **Teste** anba “Teste son an” ak **Teste** anba “Teste notifikasyon” pou teste odyo devan paj la ak otorizasyon notifikasyon aparèy la separeman. Push travay sèlman apre fonksyon yo, kle VAPID yo, migrasyon SQL yo ak abònman aparèy la fin aktive. Livrezon push ki soti nan notifikasyon baz done yo pase nan fonksyon pwograme a, ki kouri chak 2 minit; se pa yon garanti livrezon imedya pandan paj la fèmen.

Pou teste badge, in-app, imel ak push ansanm apre migrasyon an ak konfigirasyon yo fini, kouri sa nan Supabase SQL Editor. Li voye yon notifikasyon tès bay premye pwofil admin lan:

```sql
DO $$
DECLARE
  admin_user_id uuid;
BEGIN
  SELECT id INTO admin_user_id
  FROM public.profiles
  WHERE role = 'admin'
  ORDER BY created_at
  LIMIT 1;

  IF admin_user_id IS NULL THEN
    RAISE EXCEPTION 'No admin profile found for notification test.';
  END IF;

  PERFORM public.create_boutique_notification(
    admin_user_id, NULL, 'admin', 'notification_test',
    'Tès sistèm notifikasyon',
    'Notifikasyon sa a sèvi pou verifye badge, imel ak push.',
    '/admin-stats.html', NULL, NULL, '{}'::jsonb,
    'notification-test:' || gen_random_uuid()::text
  );
END;
$$;
```

Badge la ta dwe parèt lè paj la louvri; push ak imel ka pran jiska de minit. Tcheke `notification_delivery_logs` ak log Netlify `notification-delivery-scheduled` pou erè yo.

Fonksyon an voye kanpay admin yo sèlman bay moun ki gen yon abònman push aktif. Gwoup yo se tout aparèy ki abòne, kliyan, machann, afilye, oswa administratè. Nouvo pwodwi pibliye voye yon alèt bay aparèy ki abòne. Yon nouvo kòmand voye alèt separe bay chak machann konsène a ak administratè yo.

## Lòt fonksyon Brevo

1. Pou imel enskripsyon ki toujou pase nan fonksyon Netlify `notify-registration`, mete nan Netlify:
   - `BREVO_API_KEY`
   - `BREVO_SENDER_EMAIL` (adrès ki verifye nan Brevo)
   - `BREVO_SENDER_NAME` (pa egzanp `Boutique Piyay`)
   - `ADMIN_NOTIFICATION_EMAILS` (opsyonèl; adrès admin yo separe ak vigil. Si li vid, kòd la sèvi ak imèl pwofil admin yo. `ADMIN_EMAIL` rete yon ansyen opsyon konpatib.)
   - `SUPABASE_URL` ak `SUPABASE_SERVICE_ROLE_KEY`; imèl enskripsyon an bezwen yo pou verifye enskripsyon an epi jwenn adrès admin yo.
2. Kreye kle API a nan Brevo epi verifye sender la. Pa mete kle a nan HTML, JavaScript kliyan, ni Git.
3. Pou avi enskripsyon yo, asire `supabase-schema-vendor-applications.sql` deja aplike; li kreye aplikasyon machann yo ak rejis ki anpeche menm avi a voye de fwa.
4. Apre redeploy, `notification-delivery` voye imèl sant notifikasyon an atravè Brevo. Imèl enskripsyon ki deja egziste yo toujou itilize fonksyon Netlify pa yo.

## Etap pou abònman imel kliyan yo

Fòm abònman an nan pye paj la mande kliyan an bay konsantman klè epi konfime adrès li nan imel. Adrès la antre nan lis maketing la sèlman apre kliyan an klike lyen Brevo voye a. Pa ajoute kliyan kòmand yo oswa moun ki aktive push yo nan lis maketing sa a otomatikman.

1. Nan Brevo, kreye yon lis apa pou moun ki dakò resevwa nouvèl ak òf. Pa sèvi ak lis imèl tranzaksyonèl machann/admin yo.
2. Kreye yon modèl imèl **double opt-in**. Mete lyen konfimasyon an nan bouton oswa lyen modèl la avèk valè Brevo `{{ params.DOIurl }}`. Verifye modèl la nan Brevo anvan lansman.
3. Kouri `supabase-migration-newsletter-subscription.sql` nan Supabase SQL Editor. Li kreye yon limitè tantativ pou adrès/IP ak yon rejis `newsletter_subscriptions` ki lye itilizatè Supabase ak estati abònman Brevo a. Sèl fonksyon Netlify ki sèvi ak service-role ka mete rejis sa yo.
4. Mete varyab sa yo nan Netlify, san mete API key la nan kòd navigatè:
   - `BREVO_API_KEY`
   - `BREVO_NEWSLETTER_LIST_ID` (ID lis maketing ou kreye a)
   - `BREVO_DOI_TEMPLATE_ID` (ID modèl double opt-in la)
   - `BREVO_DOI_REDIRECT_URL` (pa egzanp `https://boutiquepiyay.com/newsletter-confirmed.html`)
   - `NEWSLETTER_RATE_LIMIT_SECRET` (opsyonèl; si li pa la, fonksyon an sèvi ak kle service-role la pou hache idantifyan limitè yo)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, ak `SITE_ORIGIN` jan etap push yo eksplike pi wo a
5. Redeploy sit la ak fonksyon yo. Fè yon tès ak yon adrès ou kontwole: ranpli fòm nan, klike lyen konfimasyon an, verifye adrès la parèt kòm konfime nan bon lis Brevo a, epi teste lyen dezabònman Brevo a.

Si kliyan an pa konfime imel la, abònman maketing lan pa fini. Paj `newsletter-confirmed.html` la se paj Brevo louvri apre konfimasyon an.

Brevo pa ranplase Web Push/VAPID nan solisyon sa a. Se de chanèl separe: push pou alèt telefòn; Brevo pou imèl tranzaksyonèl. Voye SMS atravè Brevo ta mande yon lòt chwa sou pri, nimewo moun k ap voye a, ak konsantman kliyan; li pa aktive pa migrasyon sa a.

## Dokiman Brevo ofisyèl

- [Voye yon imèl tranzaksyonèl](https://developers.brevo.com/docs/send-a-transactional-email)
- [Double opt-in API pou lis maketing](https://developers.brevo.com/reference/create-doi-contact)
- [Kreye epi verifye yon sender](https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email)
