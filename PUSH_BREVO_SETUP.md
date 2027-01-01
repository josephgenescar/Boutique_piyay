# Notifikasyon telefòn ak imel tranzaksyonèl

## Ki sèvis ki fè kisa

- **Web Push/VAPID** voye alèt sou navigatè oswa aplikasyon PWA a, menm lè sit la pa louvri. Moun nan dwe peze ikòn klòch la epi aksepte pèmisyon an; sit la pa mande pèmisyon otomatikman.
- **Son devan paj la** bezwen yon aksyon reyèl nan navigatè a. Louvri Paramèt nan klòch la epi peze **Teste** anba “Teste son an” pou aktive odyo a; preferans son an sove sou kont lan ak sou aparèy la. Notifikasyon fin vye granmoun pa jwe son lè paj la rechaje.
- **Son push an aryè-plan** pa ka fòse oswa chwazi pa sit la. Service worker la montre notifikasyon natif la san li pa mete opsyon son ki ta ranplase preferans sistèm nan. Navigatè ak sistèm telefòn nan chwazi son an; mòd silans, chanèl notifikasyon Android, konsantrasyon iOS, oswa preferans navigatè ka retire son an. Sit la pa voye dosye son koutim nan push. Son tès anndan paj la se yon lòt bagay: li jwe lè paj la louvri epi navigatè a pèmèt Web Audio.
- **Brevo** se founisè imèl pou nouvo sant notifikasyon sa a. Edge Function `notification-delivery` itilize `BREVO_API_KEY` ak `BREVO_SENDER_EMAIL` sèlman; li pa itilize kle Resend ki rete pou ansyen sistèm nan.
- Imèl pwomosyonèl oswa kanpay Brevo yo dwe rete separe ak imèl tranzaksyonèl yo. Pa enpòte adrès moun nan yon lis maketing san konsantman yo ak yon fason fasil pou yo dezabòne.

Pou resevwa push sou iPhone, kliyan an dwe ajoute PWA a sou ekran dakèy li epi sèvi ak iOS/iPadOS 16.4 oswa pi resan. Sou Android, li ka itilize sit la nan yon navigatè ki sipòte Push API oswa enstale PWA a. Chak telefòn/navigatè se yon abònman apa: konekte sou chak aparèy, aktive Push sou aparèy sa a, epi aksepte pèmisyon notifikasyon an. Lè plizyè aparèy sou menm kont lan abòne, sèvè a voye push sou yo tout. Sistèm operasyon an dwe pèmèt son pou notifikasyon sit la/PWA a.

Bouton flòtan **Aktive notifikasyon yo** parèt nan pati anlè paj sit la pou aparèy ki poko aktive push, epi li disparèt sou aparèy ki deja abòne. Nenpòt vizitè ka aktive l san li pa konekte. Vizitè ki pa konekte yo resevwa sèlman anons piblik, tankou nouvo pwodwi; avi prive sou kòmand, peman oswa kont rete pou moun ki konekte ak kont ki konsène a. Lè yon moun konekte, abònman aparèy li a mare ak kont li pou avi prive yo ka rive jwenn li. Pa gen nouvo migrasyon SQL ki nesesè pou abònman vizitè yo: kolòn `push_subscriptions.user_id` la deja pèmèt valè `NULL`. Mesaj Byenveni a parèt yon sèl fwa pa sesyon, nan tèt paj la, epi li tann lòt bann oswa ti mesaj yo fini anvan li parèt.

## Etap pou mete push an fonksyon

## Migrasyon sant notifikasyon an

Apwouve dènye migrasyon SQL sa yo nan Supabase SQL Editor, nan lòd sa a:

1. `supabase-migration-push-notifications.sql`
2. `supabase-migration-notification-center.sql`
3. `supabase-migration-order-notification-dedup.sql`
4. `supabase-migration-notification-flow-hardening.sql`
5. Si `supabase-migration-whatsapp-notifications.sql` deja aplike, kouri `supabase-migration-affiliate-email-notifications.sql` pou mete imel pou komisyon ak retrè afilye yo.
6. Verifye schema machann, aplikasyon machann, afilye, marketplace, ak peman pwomosyon/abònman yo deja aplike; apre sa kouri `supabase-migration-automatic-push-events.sql`. Fichye a verifye kondisyon sa yo epi li sispann ak yon mesaj klè si yon depandans manke. Li pa voye avi pou ansyen dosye; li aktive avi pou nouvo chanjman sèlman.
7. Deploy/redeploy Edge Functions `notification-delivery` ak `admin-notification`
8. Deploy/redeploy Netlify Functions `process-notification-delivery`, `notification-delivery-scheduled` ak `admin-test-push`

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

`NOTIFICATION_DELIVERY_URL` se pò pon pou livrezon Web Push ki deja itilize kle VAPID Netlify yo. `INTERNAL_NOTIFICATION_SECRET` dwe egal ak `INTERNAL_SECRET` Netlify. Si youn nan yo manke oswa pon an pa reponn, fonksyon an retounen echèk la nan log pwograme a olye li make kous livrezon an kòm reyisi.

Fonksyon Netlify `notification-delivery-scheduled` lan rele Edge Function lan otomatikman chak 2 minit. Li bezwen `SUPABASE_URL` ak `SUPABASE_SERVICE_ROLE_KEY` nan Netlify Environment Variables. Apre piblikasyon, verifye log fonksyon pwograme sa a pou rezilta imel ak push yo. Pou teste yon fwa manyèlman:

```bash
curl -i \
  -X POST "https://<PROJECT_REF>.supabase.co/functions/v1/notification-delivery" \
  -H "Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>" \
  -H "Content-Type: application/json"
```

Migrasyon sant notifikasyon an ajoute istwa notifikasyon wòl, preferans son/imèl/push, jounal livrezon, RLS, epi trigger pou kòmand, pwodwi ak kont. Migrasyon `supabase-migration-automatic-push-events.sql` la ajoute alèt pou estati peman, aplikasyon machann, abònman, pwomosyon, retrè machann/afilye, ak komisyon afilye ki anrejistre oswa vin disponib. Li voye yon nouvo pwodwi bay tout aparèy ki abòne sèlman lè pwodwi a apwouve, gen stock, epi boutik machann nan vizib piblikman. Anons piblik sa yo pa voye imel; aparèy ki dezaktive push rete deyò. Edge Function Supabase a voye imel yo; fonksyon Netlify a voye push yo. Yo pa trete menm chanèl la ansanm.
Migrasyon `supabase-migration-order-notification-dedup.sql` la fè yon sèl kont pa resevwa kopi menm evènman kòmand lan si li se buyer, seller, ak/oswa admin.

1. Kouri `supabase-migration-push-notifications.sql` nan Supabase SQL Editor.
2. Kouri `supabase-migration-notification-center.sql` pou tab avi yo, preferans, RLS, jounal livrezon, trigger evènman yo, ak mizajou badge an dirèk.
3. Kouri `supabase-migration-order-notification-dedup.sql` pou evite menm moun nan resevwa menm evènman kòmand lan plizyè fwa lè buyer, seller, ak admin se menm kont lan.
4. Kreye yon pè kle VAPID yon sèl fwa avèk `npx web-push generate-vapid-keys`; mete yo nan Netlify Environment Variables kòm `VAPID_PUBLIC_KEY` ak `VAPID_PRIVATE_KEY`. Pa mete kle prive a nan kòd, nan navigatè, oswa nan Git.
5. Mete `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SITE_ORIGIN`, ak `INTERNAL_SECRET` nan Netlify. `INTERNAL_SECRET` dwe menm ak `INTERNAL_NOTIFICATION_SECRET` nan Supabase Edge Function Secrets. `SITE_ORIGIN` dwe gen domèn sit la ap sèvi a; si gen plizyè domèn, separe yo ak vigil. Kenbe tout kle yo sekrè.
6. Pibliye fonksyon Netlify yo ak aplikasyon an.
7. Sou telefòn oswa navigatè a, louvri sit la epi peze bouton flòtan ki anlè a pou aksepte notifikasyon push yo; vizitè ka fè sa san kont. Konekte sou aparèy la si ou vle resevwa avi prive ki asosye ak kont ou. Administratè a ka teste diferan gwoup nan **Admin → Voye Alèt Push**.

Nan paramèt klòch admin nan, peze **Envoyer une notification test** pou voye yon vrè push depi sèvè Netlify a bay tout aparèy admin sa a ki abòne. Yon rezilta pozitif vle di founisè push la aksepte demann nan; sa pa pwouve telefòn nan montre li oswa jwe son. Tès notifikasyon lokal yo pa sèvi kòm verifikasyon pou push sèvè a ankò. Push travay sèlman apre fonksyon yo, kle VAPID yo, migrasyon SQL yo ak abònman aparèy la fin aktive. Livrezon push evènman baz done yo pase nan fonksyon pwograme a, ki kouri chak 2 minit; se pa yon garanti livrezon imedya pandan paj la fèmen.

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

Fonksyon an voye kanpay admin yo sèlman bay moun ki gen yon abònman push aktif. Gwoup yo se tout aparèy ki abòne, kliyan, machann, afilye, oswa administratè. Pou alèt otomatik, evènman prive yo ale sèlman bay kont ki konsène yo ak administratè ki bezwen swiv peman/aplikasyon yo; nouvo pwodwi piblik ale bay tout aparèy ki abòne epi ki kite push aktive, sa gen ladan vizitè yo. Chak moun dwe aktive push sou chak telefòn/navigatè li vle itilize.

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

Fòm abònman an nan pye paj la mande kliyan an bay konsantman klè, epi fonksyon Netlify la anrejistre adrès la dirèkteman nan tablo Supabase `newsletter_subscriptions`. Abònman an vin aktif touswit apre kliyan an soumèt fòm nan; pa gen imèl konfimasyon, lis Brevo, ni kont Supabase Auth ki kreye. Pa ajoute kliyan kòmand yo oswa moun ki aktive push yo nan lis maketing sa a otomatikman.

1. Kouri `supabase-migration-newsletter-subscription.sql` nan Supabase SQL Editor. Li kreye tablo `newsletter_subscriptions` ak limitè tantativ pou adrès/IP. Sèl fonksyon Netlify ki sèvi ak service-role ka ekri nan tablo sa yo.
2. Nan Netlify, konfigire `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SITE_ORIGIN`, ak `NEWSLETTER_RATE_LIMIT_SECRET` (opsyonèl; kle service-role la sèvi kòm sekrè limitè si sa a pa la). Pa mete service-role key la nan navigatè oswa nan Git.
3. Redeploy sit la ak fonksyon yo. Fè yon tès ak yon adrès ou kontwole: ranpli fòm nan, verifye mesaj siksè a parèt, epi tcheke adrès la nan `newsletter_subscriptions` ak estati `confirmed`.

Brevo rete disponib pou lòt imèl sistèm yo, tankou avi notifikasyon. Li pa patisipe nan enskripsyon bilten kliyan yo.

Brevo pa ranplase Web Push/VAPID nan solisyon sa a. Se de chanèl separe: push pou alèt telefòn; Brevo pou imèl tranzaksyonèl. Voye SMS atravè Brevo ta mande yon lòt chwa sou pri, nimewo moun k ap voye a, ak konsantman kliyan; li pa aktive pa migrasyon sa a.

## Dokiman Brevo ofisyèl

- [Voye yon imèl tranzaksyonèl](https://developers.brevo.com/docs/send-a-transactional-email)
- [Double opt-in API pou lis maketing](https://developers.brevo.com/reference/create-doi-contact)
- [Kreye epi verifye yon sender](https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email)
