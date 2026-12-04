# Desk2D Website — Formål, Målgruppe & Redaktionel Retning (`STRATEGY.md`)

Dette dokument fastholder **formål, målgruppe, positionering, sprogstrategi og redaktionelle regler** for `desk2d.com`. Alle fremtidige opdateringer af hjemmesiden, nye features og oversættelser skal vurderes op imod dette dokument.

---

## 1. Overordnet formål (Målet)

Hjemmesiden har **ét primært formål**:
> At få den rigtige **ikke-enterprise 2D CAD-bruger** til inden for 60 sekunder at forstå hvad Desk2D kan, få tillid til projektet trods én solo-udvikler, og prøve eller hente Desk2D uden friktion.

Hjemmesiden er **ikke** en generisk software-brochure, ikke et enterprise-salgsdæk og ikke en komplet funktionsliste på forsiden. Den er et ærligt, konkret værktøj til at skabe **tillid og første brug**.

---

## 2. Målgruppe (og hvem vi bevidst IKKE går efter)

### Hvem vi bygger og skriver til
1. **AutoCAD LT / DraftSight abonnements-flygtninge & freelancere (1–5 personer)**
   - Ønsker klassisk kommandolinje-muskelhukommelse (`L`, `O`, `TR`, `H`, `DLI`, `F3`/`F8`/`F12`), stabil DWG-åbning, `PDFIMPORT`, `PLOT`/`PUBLISH`, dynamiske blokke og 2D-constraints — uden årligt abonnement eller konto.
2. **CNC-, laser-, plasma- og snedkeri-brugere / makers & små værksteder**
   - Ønsker ét værktøj til oprydning af skærefiler (`GEOMDOCTOR`, `SELOPENCRV`), kerf-kompensation (`KERFCOMP`), dog-bones/fingersamlinger (`DOGBONE`, `FINGERJOINT`, `TABSLOT`), 2D nesting (`NEST`), snedker-skærelister (`CUTLIST`), `SVGIMPORT`, `STROKEFONT` samt ren `DXFOUT` (og 2D GRBL `GCODEOUT` til fræser).
3. **Lejlighedsvise DWG-modtagere** *(håndværkere, tilbudsberegnere, selvbyggere, studerende)*
   - Har fået en `.dwg`/`.dxf` og skal hurtigt åbne, måle (`MEASUREGEOM`), tælle (`COUNT`), sammenligne revisioner (`DWGCOMPARE`) og gemme PDF — uden installation eller konto.
4. **Små arkitekt-/indretnings-/have-tegnestuer & selvstændige mekanik-/el-ingeniører**
   - Ønsker `WALLOPENING`, `ROOMTAG`, `CALIBRATE`, offline HTML-kundegennemgang (`SHAREVIEWER`), GD&T-tolerancer, `DOFCHECK`, `WIRECONNECT`/`AUTOWIRENUM` og live `WORKSHEET`-tabeller — uden 3D/BIM-tyngde.

### Hvem vi bevidst IKKE skriver til
- **Enterprise-indkøb og store IT-afdelinger** (vi sælger ikke SLA-kontrakter, licensservere, "campus-scale facility management" eller RDS-enterprise-udrulning på forsiden — for store virksomheder vælger sjældent et værktøj bygget af én udvikler).
- *Nuance:* Vi **beholder** tekniske fakta om *portabel ZIP, nul krav om administratorrettigheder og 100% lokal kørsel*, så brugere kender de tekniske installationskrav uden at love enterprise-udrulning.
- **3D/BIM-brugere** — Desk2D er bevidst rent 2D.

---

## 3. Udrulnings- og sprogstrategi (Danmark først → Internationalt)

1. **URL-arkitektur (fremtidssikret fra dag 1):**
   - `/` = **Engelsk** (`/`, `/features/`, `/changelog/`) — international standard-rod, så links på Reddit, Hacker News, YouTube og internationale fora aldrig skal flyttes senere.
   - `/da/` = **Dansk** (`/da/`, `/da/features/`, `/da/changelog/`) — primær lancerings-URL til det danske netværk, danske faggrupper og dansk LinkedIn.
   - Sprogskifte (`English` / `Dansk`) i topmenu og footer + `hreflang` (`en`, `da`, `x-default`) i `<head>` og `sitemap.xml` — **100% uden cookies, uden `localStorage` og uden tvungne redirects**.
   - Dansk delingskort (`/media/og-card-da.png`) og `og:locale` (`da_DK` / `en_US`), så deling på dansk LinkedIn fremstår på dansk.
2. **Sprogprincipper:**
   - Dansk tekst skal skrives i naturligt dansk fagsprog uden engelsk Title Case (*plantegninger, opmåling, snedkeri, laserskæring, maskintegning, el-diagrammer, fingersamlinger, holdebroer*).
   - Alle CAD-kommandoer og genveje forbliver på engelsk (`LINE`/`L`, `OFFSET`/`O`, `GEOMDOCTOR`, `DOFCHECK`), med klar note på `/da/` om at programmets UI og kommandoer er på engelsk.
   - **Platform-åbenhed:** Siden må aldrig kalde Desk2D "Windows-only" i titel eller hero — browser-udgaven kører lokalt i Chromium-browsere (Chrome, Edge, Brave) på Windows, macOS og Linux (Safari/Firefox nævnes kun når de er verificerede), mens den portable desktop-pakke er til Windows 10/11 x64.

---

## 4. Tillidsmodel for et solo-udvikler open-source projekt

En solo-udvikler vinder tillid gennem **gennemsigtighed, ikke marketing-superlativer**:
1. **Stå ved én udvikler i jeg-form:** "Bygget i Danmark af Ole" — personlig afsender i hero, sektion 06 og tegningshoved-footer, ikke anonym 3.-person, plus direkte kontakt-/feedbackvej (issue tracker og/eller e-mail/profil).
2. **Besvar "bus factor"-spørgsmålet åbent:** GPL-3.0-or-later + tilhørende kildekode pr. distributionskanal (browser- og desktop-pakke hver for sig, inkl. præcis LibreDWG-fork/bindings/byggescripts) + åbne filformater (`DXF`, `.f2d`) + lokal kopi = nul vendor lock-in, også hvis udviklingen en dag stopper.
3. **Sig tydeligt hvad Desk2D IKKE kan / begrænsninger:**
   - Læser understøttet 2D-indhold i binær DWG fra R9 til 2018-formatet (`AC1004`–`AC1032`, som også bruges af AutoCAD 2018–2027); ikke-2D og proprietære proxy-objekter kan springes over med importbesked.
   - Binær DWG-eksport gemmer p.t. kun R9 (`AC1004`), og `DWGOUTMODERN` gemmer samtidig en medfølgende AutoCAD 2000 ASCII DXF (`AC1015`). Hvis kunden kontraktligt kræver en redigerbar binær R2018-DWG retur, kan Desk2D ikke levere den endnu.
   - Arbejdsformatet er `.f2d` (tabsfrit for Desk2D-data); `.dwt` gemmer Desk2D's JSON-skabelon (lag, tekst-/målstile, enheder og blokke uden modelgeometri, constraints og traces; binær AutoCAD `.dwt` understøttes via egen læsevej); `DXF` læser understøttet ASCII/binær DXF og eksporterer `AC1015` ASCII DXF (tabeller flades ud, XREFs indlejres, Desk2D-specifik metadata simplificeres).
   - `PDFIMPORT` udtrækker understøttede vektorer og tekst fra ukrypterede PDF'er; scannede/rasterbaserede sider konverteres først til billedformat (PNG/JPEG) og indsættes via `IMAGEATTACH` + 2-punkts `CALIBRATE`.
   - Ingen 3D/BIM, ingen enterprise-SLA, ingen AI/cloud i standardudgaven.
   - Browser-udgaven kører lokalt i browseren (med WebAssembly til DWG-læsning via LibreDWG og en Web Worker til bl.a. `NEST`, når tilgængelig) og kræver én initial indlæsning før offline-cache virker; browser-autosave (`localStorage`/IndexedDB) er kun nød-gendannelse — vælg altid **`Save .f2d`** i Ribbon for en tabsfri Desk2D-arbejdskopi på egen disk (`Ctrl+S` eksporterer i filtypen for åbne `.dwg`/`.dxf`/`.f2d`-filer — eller bruger standardformatet, normalt DWG, for importerede PDF'er og `.dwt`-skabeloner).
   - Evt. Windows SmartScreen-advarsel på ikke-signeret open-source ZIP forklares åbent med SHA-256-tjek.
4. **Fair, kildebelagt sammenligning:** Sammenligningstabellen mod AutoCAD LT, QCAD (CE/Pro/CAM), LibreCAD og DraftSight skal skelne mellem udgaver og platforme, anerkende konkurrenternes reelle styrker, være datostemplet og linke til producentkilder.
5. **Regel for visuelle beviser:** Alle skærmbilleder og klip skal være uretoucherede realtidsoptagelser fra den faktiske app og matche præcis den funktion/faggruppe, de illustrerer — aldrig et billede fra et andet fag eller påstande om kommandoer der ikke ses i optagelsen. Syntetiske eksempler mærkes eksplicit som eksempelgeometri.
6. **Nul cookies / nul sporing:** `0 COOKIES`, `0 telemetri`, ingen tredjeparts-scripts eller eksterne fonte, håndhævet automatisk i `build.mjs` + `test:audit`. Effekt måles privatlivsvenligt via server-/CDN-forespørgsler på `/app/` og downloads samt direkte brugerfeedback.

---

## 5. Vækstarkitektur — Plads til fremtidige features

Forsiden skal forblive stram (8 sektioner) og må aldrig svulme op til en funktionsliste:
1. **Forsiden (`/` & `/da/`) — Udvalgte højdepunkter:** Viser automatisk de 4 nyeste funktioner mærket `"featured": true` i `content/features.json` — **én nyeste pr. målgruppe (`lt`, `maker`, `occasional`, `studio`)**, så ingen målgruppe kan fortrænges ved fremtidige udgivelser.
2. **Funktionskatalog (`/features/` & `/da/features/`) — Komplet katalog:** Alle udvalgte funktioner fra `content/features.json` sorteret med nyeste `since`-version først, med faste ankre (`#feat-<id>`), filtrérbare pr. fagområde (med tæller og nulstil-knap) og søgbare på kommandonavn/version/kategori (ren DOM, nul cookies, med skærmlæser-statusbesked).
3. **Ændringslog (`/changelog/` & `/da/changelog/`) — Levende udviklingsbevis:** Kronologisk udgivelseshistorik fra `content/releases.json` (nyeste øverst, status pr. udgivelse, dybe links til `/features/#feat-<id>`), som dokumenterer aktiv fremdrift over tid.
4. **Automatisk sandhed:** Kommandotal og alias-tal beregnes automatisk fra `../src/libs/core/commands.ts` ved hvert build (build fejler hvis filen mangler eller hvis `features.json`/`releases.json` indeholder ugyldige kommandoer, manglende oversættelser eller versionsafvigelse).

---

## 6. Go-Live Gate & kvalitetstjek før offentlig lancering

Inden offentlig deling på LinkedIn/forums skal **alle** punkter herunder være opfyldt:
- [ ] **Mindst én live brugerhandling virker:** `demo.url` (`/app/`) og/eller `downloads.primary.url` + `sha256Url` + `size` er udfyldt og testet (indtil da skal siden ærligt stå som *Før lancering / Pre-release* uden døde download- eller "genopbygges"-tekster, og uden `datePublished` i strukturerede data).
- [ ] **Verificérbar kilde pr. kanal & kontakt:** Hver aktiv distributionskanal linker til sin tilsvarende GPL-3.0-or-later kildekode (`demo.sourceUrl` for browser-udgaven, `downloads.primary.sourceUrl` for Windows-ZIP), og en direkte feedback-/kontaktvej (`links.issues` og/eller `author.contactEmail`/`author.profileUrl`) er udfyldt.
- [ ] **100% visuel sandhed:** Hvert billede og videoklip viser præcis det fag/den funktion, teksten lover.
- [ ] **Konsistent version & fakta:** Én entydig releaseidentitet på git-tag, ZIP-artefakt, kildearkiv, kommandotal, DWG-begrænsninger og konkurrenttabel på tværs af DA og EN.
- [ ] **Byg, privacy & tilgængelighed:** `npm run build` og `npm run test:audit` er grønne, og WCAG 2.2 AA / EN 301 549-kravene i `ACCESSIBILITY_REPORT.md` er opfyldt.
