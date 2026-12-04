# Opgave til senere revision: Konkurrent-gap backlog (Desk2D v4.1 / v5.0)

> **Oprettet:** 2026-12-04  
> **Status:** Planlagt til senere revision (ikke igangsat)  
> **Grundlag:** Kodebase- og dokumentationsverificeret analyse af **AutoCAD LT 2027**, **DraftSight 2027 (Pro / Premium)**, **QCAD (CE / Pro / CAM)** og **LibreCAD 2.2** op mod Desk2D's faktiske implementation.

---

## Fase 1 — Lavthængende frugter (høj værdi, lav–mellem indsats)

- [ ] **`GAP-01` (`P0`) — Eksponér raster-til-vektor sporing i UI & CLI (`IMAGETRACE` / `TRACEBITMAP`)**
  - *Konkurrenter:* DraftSight (*Image Tracer*), QCAD Pro (*Trace Bitmap* / `bmp2dwg`).
  - *Nuværende status:* Kernefunktionerne `traceBinaryMaskToPolygons` / `vectorizeRasterMaskToDocument` ligger allerede i `src/libs/export/v4Export.ts`, men mangler kommando og UI-dialog.
  - *Acceptkriterier:* Brugeren kan vælge et vedhæftet billede (`IMAGEATTACH`), justere tærskel/glatning med live preview og konvertere direkte til polylinjer på et eget lag + unit-tests og hjælpetekst i `commands.ts` / `helpContent.ts`.

- [ ] **`GAP-02` (`P0`) — 1:1 Tiled / plakat-print over flere A4/A3-ark i `PLOT`**
  - *Konkurrenter:* QCAD, LibreCAD 2.2.
  - *Nuværende status:* `src/libs/export/multiPagePdf.ts` skriver kun én side pr. layout.
  - *Acceptkriterier:* Valgfri "Tile 1:1 across multiple sheets"-tilstand i `PLOT` med valgbar papirstørrelse (A4/A3/Letter), overlap-margin og pasmærker/skæremærker på hver PDF-side til sammensætning i værkstedet.

- [ ] **`GAP-03` (`P1`) — PowerTrim / frihåndstrimning i `TRIM`**
  - *Konkurrenter:* DraftSight (*PowerTrim*), AutoCAD LT (*Quick Trim*).
  - *Nuværende status:* `TRIM` kræver klik pr. segment (eller eksplicit `FENCE`).
  - *Acceptkriterier:* Hold venstre museknap nede og træk en sti over uønskede linjeender i `src/components/CadCanvas.tsx` for løbende trimning (`Shift` skifter til Extend), med fuld Undo-gruppe.

- [ ] **`GAP-04` (`P1`) — ASCII / CSV punkt- og koordinatimport (`IMPORTPOINTS`)**
  - *Konkurrenter:* LibreCAD (*Read ASCII Points*), QCAD Pro (*Import Points*), AutoCAD LT.
  - *Acceptkriterier:* Importér `.csv` / `.txt` med `X,Y` (og valgfri ID/label/Z-note) som `POINT`, sammenhængende `PLINE` eller punkt + tekstlabel til landmåling, have- og matrikelplaner.

- [ ] **`GAP-05` (`P1`) — PDF-eksport med tænd/sluk CAD-lag (PDF OCG Layers) & PDF/A-profil**
  - *Konkurrenter:* AutoCAD LT, DraftSight, QCAD Pro.
  - *Nuværende status:* `src/libs/export/multiPagePdf.ts` eksporterer flad vektor-PDF uden lagtræ.
  - *Acceptkriterier:* Aktivér PDF Optional Content Groups (OCG) i `multiPagePdf.ts`, så synlige CAD-lag kan slås til/fra i PDF-læsere; overvej PDF/A-eksportvalg.

---

## Fase 2 — Tegnestue-, produktions- & lokaliseringsløft

- [ ] **`GAP-06` (`P1`) — Flersproget app-UI (`i18n`, startende med dansk + engelsk)**
  - *Konkurrenter:* LibreCAD (30+ sprog), QCAD (25+ sprog), AutoCAD LT, DraftSight.
  - *Nuværende status:* Selve appen (`src/App.tsx` m.fl.) har ingen `i18n`-struktur (kun engelsk).
  - *Acceptkriterier:* Nul-afhængigheds sproglag i appen med skift mellem engelsk og dansk UI (mens internationale CAD-kommandoer fortsat accepteres på kommandolinjen).

- [ ] **`GAP-07` (`P1`) — Live PDF Underlay (`PDFATTACH` med snap, clip & sidetal)**
  - *Konkurrenter:* AutoCAD LT, DraftSight.
  - *Nuværende status:* `PDFATTACH` i `src/libs/core/commands.ts` er pt. kun alias til `PDFIMPORT` (eksploderer vektorer til redigerbare entiteter og understøtter ikke direkte vedhæftning af scannede PDF'er).
  - *Acceptkriterier:* Linkbar, skalerbar og clipbar PDF-baggrund (både vektor og raster) med sidevalg, gennemsigtighed og snap uden at eksplodere hele PDF'en til tusindvis af objekter.

- [ ] **`GAP-08` (`P1`) — Import/eksport af ægte AutoCAD `.ctb` & navngivne `.stb` plot style-filer**
  - *Konkurrenter:* AutoCAD LT, DraftSight.
  - *Nuværende status:* `src/components/V3Dialogs.tsx` har kun en in-app `doc.ctbTable` uden binær `.ctb`/`.stb`-filimport.
  - *Acceptkriterier:* Læs/skriv eksisterende `.ctb`-filer (zlib-komprimeret AutoCAD-format) samt valgfri `.stb` navngiven plot style pr. lag/objekt.

- [ ] **`GAP-09` (`P2`) — Multi-fil Sheet Set Manager (projektpakker på tværs af filer)**
  - *Konkurrenter:* AutoCAD LT, DraftSight.
  - *Nuværende status:* `PUBLISH` (alias `SSM`) håndterer kun layouts i én åben tegning.
  - *Acceptkriterier:* Saml flere `.f2d`/`.dxf`-tegninger i én projektpakke med fælles projektfelter, automatisk arknummerering, indholdsfortegnelse og samlet PDF-publicering.

- [ ] **`GAP-10` (`P2`) — Isometrisk / kabinet / cylinder-projektion af 2D-geometri**
  - *Konkurrenter:* QCAD Pro (`jt`/`jl`/`jr`, dimetrisk, kabinet, kavalér, cylinder).
  - *Nuværende status:* Kun `ISOPLANE` snap-gitter til manuel tegning.
  - *Acceptkriterier:* Kommando der projicerer markeret 2D-geometri til top/venstre/højre isometri (samt evt. kabinet/dimetrisk) med bevarede buer som ellipser.

- [ ] **`GAP-11` (`P2`) — Rig MTEXT-formatering & CSV/Excel Data Links (`DATALINK`)**
  - *Konkurrenter:* AutoCAD LT, DraftSight.
  - *Acceptkriterier:* Inline fed/kursiv/understreget, punktlister og stablede brøker i `MTEXT`; import/synk af ekstern `.csv`/`.xlsx` direkte til `TABLE`.

---

## Fase 3 — Store strategiske løft (afhængigt af upstream / målgruppe)

- [ ] **`GAP-12` (`P0` · upstream-afhængig) — Nativ binær R2010/R2018 DWG-eksport**
  - *Konkurrenter:* AutoCAD LT, DraftSight, QCAD Pro/CAM.
  - *Nuværende status:* `src/libs/dwg/v4Writer.ts` skriver binær R9 (`AC1004`) + companion `AC1015` DXF pga. read-only LibreDWG WASM.
  - *Handling:* Følg upstream LibreDWG write-support (eller evaluér alternativ åben GPL-kompatibel writer) til fuld binær R2018 DWG-eksport.

- [ ] **`GAP-13` (`P2`) — Udvidet 2D CAM i `GCODEOUT`**
  - *Konkurrenter:* QCAD/CAM.
  - *Mangler i `src/libs/cam/camOps.ts`:* Brugerdefinerede postprocessorer (Mach3/4, LinuxCNC, Fanuc m.fl.), værktøjsbibliotek (feeds/speeds/RPM), `G41`/`G42` radiuskompensation, borecyklusser (`G81`/`G83`) og 2D værktøjsbane-simulering.

- [ ] **`GAP-14` (`P2`) — Parametriske ISO/DIN-normdele & headless CLI batch-værktøjer**
  - *Konkurrenter:* DraftSight Mechanical/Toolbox (normdele); QCAD Pro `dwg2pdf`/`dwg2svg`/`dwg2dxf` (CLI).
  - *Acceptkriterier:* Parametrisk generator til DIN/ISO bolte, møtrikker, huller og tandhjul; Node CLI-værktøj til headless konvertering af `.f2d`/`.dxf`/`.dwg` → PDF/SVG.

- [ ] **`GAP-15` (`P2`) — Native macOS / Linux desktop-pakker & bredere browser-understøttelse**
  - *Konkurrenter:* LibreCAD 2.2, QCAD, (delvist AutoCAD LT/DraftSight på macOS).
  - *Nuværende status:* Chromium-browser + Windows x64 portabel wrapper.

---

## Hjemmeside-opfølgning (`website/content/compare.json`)

- [ ] **`WEB-GAP-01` — Vurdér tilføjelse af 5 ekstra ærlige rækker i sammenligningstabellen**
  For endnu højere balance og troværdighed i `website/content/compare.json` (og fjern/opdatér dem efterhånden som Fase 1–2 implementeres):
  1. **1:1 Tiled / plakat-print (flere A4/A3-ark)** — Desk2D `no`, LibreCAD `auto`, QCAD `auto`, AutoCAD LT `man`, DraftSight `man`.
  2. **Import af eksisterende `.ctb` / `.stb` plot-filer** — Desk2D `part` (*Intern CTB*), LibreCAD `no`, QCAD `no`, AutoCAD LT `auto`, DraftSight `auto`.
  3. **Multi-fil Sheet Set Manager (`.dst`)** — Desk2D `part` (*Enkelt fil*), LibreCAD `no`, QCAD `no`, AutoCAD LT `auto`, DraftSight `auto`.
  4. **Raster-til-vektor sporing (Image Tracer)** — Desk2D `no` *(opdateres til `auto` når `GAP-01` lukkes)*, LibreCAD `no`, QCAD `part` (*Pro*), AutoCAD LT `no`, DraftSight `auto`.
  5. **App-brugerflade på flere sprog (inkl. dansk)** — Desk2D `part` (*Kun EN — opdateres ved `GAP-06`*), LibreCAD `auto` (*30+ sprog*), QCAD `auto` (*25+ sprog*), AutoCAD LT `auto`, DraftSight `auto`.

---

## Bevidste fravalg (kopiér IKKE)

Jf. `website/STRATEGY.md` skal følgende **ikke** tilføjes til standardudgaven:
- 3D-solidmodellering, BIM-biblioteker og STEP/STL-eksport *(DraftSight Premium)* — Desk2D forbliver ren, hurtig 2D.
- Cloud-lagring, konto-krav, Activity Insights og cloud-AI *(AutoCAD LT 2026/2027, xDraftSight)* — strider mod 100% lokal drift, nul telemetri og nul AI i standardudgaven.
- Tunge C++/ARX/COM enterprise-API'er — sandboxed JS (`JSRUN`) og CAD LISP forbliver script-sporet.
