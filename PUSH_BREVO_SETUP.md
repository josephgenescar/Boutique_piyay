# Notifikasyon telefòn ak Brevo

## Ki sèvis ki fè kisa

- **Web Push/VAPID** voye alèt sou navigatè oswa aplikasyon PWA a, menm lè sit la pa louvri. Moun nan dwe peze ikòn klòch la epi aksepte pèmisyon an; sit la pa mande pèmisyon otomatikman.
- **Brevo** sèvi ak kòd sa a pou imèl tranzaksyonèl sou nouvo kòmand pou machann yo ak administratè yo. Li pa bezwen ajoute kliyan yo nan yon lis maketing pou voye imèl kòmand sa yo.
- Imèl pwomosyonèl oswa kanpay Brevo yo dwe rete separe ak imèl tranzaksyonèl yo. Pa enpòte adrès moun nan yon lis maketing san konsantman yo ak yon fason fasil pou yo dezabòne.

Pou resevwa push sou iPhone, kliyan an dwe ajoute PWA a sou ekran dakèy li epi sèvi ak yon vèsyon iOS/iPadOS ki sipòte Web Push. Sou Android, li ka itilize sit la nan yon navigatè ki sipòte Push API oswa enstale PWA a.

## Etap pou mete push an fonksyon

1. Kouri `supabase-migration-push-notifications.sql` nan Supabase SQL Editor.
2. Kouri `supabase-migration-user-notifications.sql` pou tab istwa avi machann yo, dwa RLS yo, ak Supabase Realtime.
3. Kreye yon pè kle VAPID yon sèl fwa avèk `npx web-push generate-vapid-keys`; mete yo nan Netlify Environment Variables kòm `VAPID_PUBLIC_KEY` ak `VAPID_PRIVATE_KEY`. Pa mete kle prive a nan kòd, nan navigatè, oswa nan Git.
4. Mete `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, ak `SITE_ORIGIN` nan Netlify. Egzanp `SITE_ORIGIN`: `https://boutique-piyay.netlify.app`. Kle service-role la dwe rete sekrè sou sèvè a.
5. Pibliye fonksyon Netlify yo ak aplikasyon an.
6. Sou telefòn nan, louvri sit la, konekte nan kont ki dwe resevwa avi yo, peze klòch la, epi aksepte notifikasyon yo. Administratè a ka teste diferan gwoup nan **Admin → Voye Alèt Push**.

Fonksyon an voye kanpay admin yo sèlman bay moun ki gen yon abònman push aktif. Gwoup yo se tout aparèy ki abòne, kliyan, machann, afilye, oswa administratè. Nouvo pwodwi pibliye voye yon alèt bay aparèy ki abòne. Yon nouvo kòmand voye alèt separe bay chak machann konsène a ak administratè yo.

## Etap pou Brevo

1. Kreye oswa chwazi kont Brevo a, valide domèn imèl ou, epi verifye adrès moun k ap voye a. Mete SPF/DKIM selon enstriksyon Brevo yo.
2. Kreye yon API key pou servè a. Pa voye l nan chat, nan kòd front-end, oswa nan Git.
3. Mete varyab sa yo nan Netlify:
   - `BREVO_API_KEY`
   - `BREVO_SENDER_EMAIL` (adrès ki verifye nan Brevo)
   - `BREVO_SENDER_NAME` (pa egzanp `Boutique Piyay`)
   - `ADMIN_NOTIFICATION_EMAILS` (opsyonèl; adrès admin yo separe ak vigil. Si li vid, kòd la sèvi ak imèl pwofil admin yo. `ADMIN_EMAIL` rete yon ansyen opsyon konpatib.)
   - `SUPABASE_URL` ak `SUPABASE_SERVICE_ROLE_KEY`; imèl enskripsyon an bezwen yo pou verifye enskripsyon an epi jwenn adrès admin yo.
4. Pou avi enskripsyon yo, asire `supabase-schema-vendor-applications.sql` deja aplike; li kreye aplikasyon machann yo ak rejis ki anpeche menm avi a voye de fwa.
5. Apre redeploy, yon nouvo kòmand voye imèl tranzaksyonèl bay machann ak admin; enskripsyon machann/afilye notifye adrès admin yo. Lè `BREVO_API_KEY` prezan, Brevo pran priyorite; `RESEND_API_KEY` rete kòm fallback pou imel kòmand si Brevo poko konfigire.

## Etap pou abònman imel kliyan yo

Fòm abònman an nan pye paj la mande kliyan an bay konsantman klè epi konfime adrès li nan imel. Adrès la antre nan lis maketing la sèlman apre kliyan an klike lyen Brevo voye a. Pa ajoute kliyan kòmand yo oswa moun ki aktive push yo nan lis maketing sa a otomatikman.

1. Nan Brevo, kreye yon lis apa pou moun ki dakò resevwa nouvèl ak òf. Pa sèvi ak lis imèl tranzaksyonèl machann/admin yo.
2. Kreye yon modèl imèl **double opt-in**. Mete lyen konfimasyon an nan bouton oswa lyen modèl la avèk valè Brevo `{{ params.DOIurl }}`. Verifye modèl la nan Brevo anvan lansman.
3. Kouri `supabase-migration-newsletter-subscription.sql` nan Supabase SQL Editor. Li kreye yon limitè tantativ pou adrès/IP; sèlman fonksyon Netlify ki sèvi ak service-role la ka rele l.
4. Mete varyab sa yo nan Netlify, san mete API key la nan kòd navigatè:
   - `BREVO_API_KEY`
   - `BREVO_NEWSLETTER_LIST_ID` (ID lis maketing ou kreye a)
   - `BREVO_DOI_TEMPLATE_ID` (ID modèl double opt-in la)
   - `BREVO_DOI_REDIRECT_URL` (pa egzanp `https://boutique-piyay.netlify.app/newsletter-confirmed.html`)
   - `NEWSLETTER_RATE_LIMIT_SECRET` (opsyonèl; si li pa la, fonksyon an sèvi ak kle service-role la pou hache idantifyan limitè yo)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, ak `SITE_ORIGIN` jan etap push yo eksplike pi wo a
5. Redeploy sit la ak fonksyon yo. Fè yon tès ak yon adrès ou kontwole: ranpli fòm nan, klike lyen konfimasyon an, verifye adrès la parèt kòm konfime nan bon lis Brevo a, epi teste lyen dezabònman Brevo a.

Si kliyan an pa konfime imel la, abònman maketing lan pa fini. Paj `newsletter-confirmed.html` la se paj Brevo louvri apre konfimasyon an.

Brevo pa ranplase Web Push/VAPID nan solisyon sa a. Se de chanèl separe: push pou alèt telefòn; Brevo pou imèl tranzaksyonèl. Voye SMS atravè Brevo ta mande yon lòt chwa sou pri, nimewo moun k ap voye a, ak konsantman kliyan; li pa aktive pa migrasyon sa a.

## Dokiman Brevo ofisyèl

- [Voye yon imèl tranzaksyonèl](https://developers.brevo.com/docs/send-a-transactional-email)
- [Double opt-in API pou lis maketing](https://developers.brevo.com/reference/create-doi-contact)
- [Kreye epi verifye yon sender](https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email)
