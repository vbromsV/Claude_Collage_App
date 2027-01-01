# Collage

En mobilapp (PWA) för att göra kollage av 2–3 bilder (JPG, PNG, WEBP, GIF) med text, och spara som JPEG, PNG, animerad GIF eller MP4. Allt sker i telefonen – inga bilder laddas upp.

## Android-appen (APK)

Varje gång något ändras i repot bygger GitHub automatiskt en ny APK.

**Ladda ner senaste versionen på telefonen:**
https://github.com/vbromsV/Claude_Collage_App/releases/latest/download/collage.apk

Installera filen. Nya versioner installeras ovanpå den gamla (samma signeringsnyckel används alltid).
Sparade kollage hamnar i **Bilder/Collage** och syns i Google Foto.

Bygget finns under fliken **Actions** i repot, och färdiga filer under **Releases**.

## Publicera med GitHub Pages (valfritt, webbversion)

1. Gå till repot på GitHub → **Settings** → **Pages**.
2. Under **Build and deployment**: Source = **Deploy from a branch**.
3. Välj branchen med appen (t.ex. `main`) och mappen **/ (root)** → **Save**.
4. Efter någon minut visas adressen, t.ex. `https://<ditt-namn>.github.io/Claude_Collage_App/`.

## Installera på telefonen

- **Android (Chrome):** öppna adressen → menyn ⋮ → **Installera app** (eller knappen *Install app* under fliken Help). Chrome skapar då automatiskt en riktig Android-app av sidan.
- **iPhone (Safari):** öppna adressen → Dela-knappen → **Lägg till på hemskärmen**.

Öppna appen en gång med internet. Efter det fungerar den offline.

## Uppdateringar

När filerna ändras: höj `VERSION` i `sw.js` **och** `APP_VERSION` i `js/app.js`. Utan ny `VERSION` hämtas inget nytt.
Appen hämtar hela den nya versionen i bakgrunden och visar knappen *New version ready* när den är klar.

## Filer

- `index.html`, `css/app.css`, `js/app.js` – själva appen
- `js/desktop.js` – tangentbord, högerklick, dra och släpp (PC)
- `js/folders.js` – länkade mappar och sparmapp
- `js/store.js` – lagring i appen (kollektioner och pågående kollage)
- `js/heic.js` – läsa HEIC-bilder
- `js/gif.js` – läsa/skapa GIF
- `js/video.js` – skapa MP4 (webbläsarens egen videokodare + `lib/mp4-muxer.mjs`, MIT-licens)
- `lib/` – GIF-bibliotek (gifenc, omggif – MIT-licens)
- `sw.js`, `manifest.webmanifest`, `icons/` – gör appen installerbar och offline

## PC-version (Windows)

Samma app fungerar på datorn: öppna `https://vbromsv.github.io/Claude_Collage_App/` i Chrome eller Edge och välj
**Installera** (ikonen i adressfältet) så får den en egen ruta och genväg. På bred skärm med mus visas
inställningarna som en permanent panel till höger. Alla kortkommandon finns under **Help**.

- Dra bilder från Utforskaren till en ruta, eller till ett kollektionskort i fliken *Collections*.
- Dra en hel **mapp** till ett kollektionskort, eller använd *Link a folder*. Mappen läses direkt från datorn
  (Chrome/Edge frågar om tillåtelse efter omstart). *Rescan folder* hämtar nya bilder.
