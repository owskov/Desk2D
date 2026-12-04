# Opgave til senere revision: Konkurrent-gap backlog (Desk2D v4.1 / v5.0)

> **Oprettet:** 2026-12-04  
> **Opdateret:** 2026-12-04  
> **Status:** Implementeret & verificeret (14/15 fuldt `[x]`, 1 upstream-begrænset `[~]` med native CLI `dxf2dwg`-bro + `WEB-GAP-01` `[x]`)  
> **Grundlag:** Kodebase- og dokumentationsverificeret analyse af **AutoCAD LT 2027**, **DraftSight 2027 (Pro / Premium)**, **QCAD (CE / Pro / CAM)** og **LibreCAD 2.2** op mod Desk2D's faktiske implementation.

---

## Fase 1 — Lavthængende frugter (høj værdi, lav–mellem indsats)

- [x] **`GAP-01` (`P0`) — Eksponér raster-til-vektor sporing i UI & CLI (`IMAGETRACE` / `TRACEBITMAP`)**
  - *Implementering:* `rgbaToBinaryMask`, `decodeRasterDataUrlToRgbaSync`, `traceImageUnderlayEntity` i `src/libs/export/v4Export.ts`, kommando `IMAGETRACE` (`TRACEBITMAP`/`VECTORIZE`) i `src/engine/v5Commands.ts` + interaktiv UI med tærskel/despeckle/simplify/bue-fit i `src/components/V5Dialogs.tsx` og hjælpetekst i `src/libs/core/helpContent.ts`.

- [x] **`GAP-02` (`P0`) — 1:1 Tiled / plakat-print over flere A4/A3-ark i `PLOT` (`TILEDPLOT`)**
  - *Implementering:* `computeTiledPdfGrid` & `exportTiledPdf` i `src/libs/export/multiPagePdf.ts` med overlap-margin, skærelinjer, hjørne-pasmærker og fliselabels; integreret i `PlotModal` (`src/components/Dialogs.tsx`), kommando `TILEDPLOT` og CLI `--tiled`.

- [x] **`GAP-03` (`P1`) — PowerTrim / frihåndstrimning i `TRIM`**
  - *Implementering:* `powerTrimAlongStroke` i `src/libs/core/modifyOps.ts` (respekterer låste lag og returnerer ét atomisk Undo-trin) + træk-sti med live rød/grøn overlay og `Shift` = Extend direkte i `src/components/CadCanvas.tsx`.

- [x] **`GAP-04` (`P1`) — ASCII / CSV punkt- og koordinatimport (`IMPORTPOINTS`)**
  - *Implementering:* `parseAsciiPoints` & `importAsciiPointsToDocument` i `src/libs/export/asciiPoints.ts` (auto-detektering af komma/semikolon/tab/mellemrum, header-skip, `POINT` / `PLINE` / `POINT+TEXT` med ID & Z-note) + UI i `src/components/V5Dialogs.tsx`.

- [x] **`GAP-05` (`P1`) — PDF-eksport med tænd/sluk CAD-lag (PDF OCG Layers) & arkiv-metadata (XMP + sRGB ICC)**
  - *Implementering:* Ægte PDF Optional Content Groups (`/OCG`, `/OCProperties`, `/OC /OC_L* BDC ... EMC` med UTF-16BE lagnavne) og arkivprofil med XMP `/Metadata`, indlejret sRGB ICC-profil (`/DestOutputProfile` i `/OutputIntents`), deterministisk trailer `/ID` og undertrykt transparens i `src/libs/export/multiPagePdf.ts`, `PlotModal` og CLI `--pdf-layers` / `--pdf-a` (uden falsk PDF/A-konformitetspåstand da standard Type1 Base14-fonte ikke indlejres).

---

## Fase 2 — Tegnestue-, produktions- & lokaliseringsløft

- [x] **`GAP-06` (`P1`) — Flersproget app-UI (`i18n`, dansk + engelsk — `LANGUAGE`)**
  - *Implementering:* Nul-afhængigheds `src/libs/core/i18n.ts` (`en` / `da` med lokal lagring), `LANGUAGE` (`LANG`/`I18N`) kommando, `EN`/`DA` statuslinjeknap og live oversættelse i kerne-UI (Ribbon-faner, CommandBar, StatusBar og V5StudioDialog; internationale CAD-kommandoer virker altid).

- [x] **`GAP-07` (`P1`) — Live PDF Underlay (`PDFATTACH` med snap, clip & sidetal + `PDFCLIP`)**
  - *Implementering:* Førsteklasses `PdfUnderlayEntity` (`type: 'pdfunderlay'`) med `parsePdfPagesForUnderlay` (`src/libs/export/pdfImporter.ts`), WeakMap-cachet world-geometri, OSNAP-snap med aperture-culling (`src/libs/core/snap.ts`), klippepolygon (`PDFCLIP`), sidevalg (`NEXT`/`PREV`/sidetal + `PropertiesPanel`), spejling/blok-transformationer, gennemsigtighed, eksplodering (`EXPLODE`) samt fuld Canvas2D/SVG/PDF/DXF-understøttelse.

- [x] **`GAP-08` (`P1`) — Import/eksport af ægte `.ctb` & navngivne `.stb` plot style-filer**
  - *Implementering:* Ren-TS `pmzlibcodec` zlib PIA-parser og -serializer i `src/libs/export/plotStyleIO.ts` (`parseAutoCadPlotStyleFile`, `serializeCtbFile`, `serializeStbFile`), fuld `.stb`-tabel & UI-editor i `StylesModal` (`src/components/V3Dialogs.tsx`), Plot Style-valg i `LayerManager` & `PropertiesPanel`, samt `resolveStbStyle` i `multiPagePdf.ts`.

- [x] **`GAP-09` (`P2`) — Multi-fil Sheet Set Manager (`SHEETSET` / `.f2dst`)**
  - *Implementering:* `src/libs/export/sheetSetOps.ts` + `exportMultiDocumentPdf` i `multiPagePdf.ts` med multi-fil `.f2d`/`.dxf`-pakker, skemavalidering ved indlæsning, automatisk arknummerering, fælles projektfelter, TOC-indekstabel (`TABLE`), `.f2dst`-lagring og samlet PDF-publicering + UI i `src/components/V5Dialogs.tsx`.

- [x] **`GAP-10` (`P2`) — Isometrisk / kabinet / cylinder-projektion af 2D-geometri (`ISOPROJECT`)**
  - *Implementering:* `src/libs/geom/projections2d.ts` + `projectEntities2D` i `src/libs/core/v5Ops.ts` (`iso-top`, `iso-left`, `iso-right`, `dimetric` [DIN ISO 5456-3 131°], `cabinet`, `cavalier`, `cylinder`) med eksakt analytisk cirkel-, bue-, ellipse- og B-spline-projektion (uden polygon-opdeling), både CLI og UI.

- [x] **`GAP-11` (`P2`) — Rig MTEXT-formatering & CSV/Excel Data Links (`DATALINK`)**
  - *Implementering:* `src/libs/core/richMtext.ts` (O(n) lexer med understregning `\L`, overstregning `\O`, fed/kursiv `\f...|b1|i1;`, farve `\C`/`\c`, højde `\H`, stablede brøker `\Snum/den;`, punktlister) gengivet i Canvas2D, SVG & PDF + formateringsværktøjslinje i `MTextModal`; ren-TS `.xlsx` (OOXML ZIP/deflate med CRC-32 & hukommelsesbudgetter) & `.csv`/`.tsv` Data Link i `src/libs/export/dataLinkOps.ts` + `DATALINK` UI med arkvalg.

---

## Fase 3 — Store strategiske løft (afhængigt af upstream / målgruppe)

- [~] **`GAP-12` (`P0` · upstream-afhængig) — Nativ binær R2010/R2018 DWG-eksport**
  - *Implementering & transparent begrænsning:* `@mlightcad/libredwg-web` v0.9.5 WASM er fortsat read-only i browseren. `src/libs/dxf/writer.ts` understøtter nu `AC1015`/`AC1024`/`AC1032` DXF, `src/libs/dwg/v4Writer.ts` har en valgfri `nativeEncoder`-bro, og `cli/free2dcad-cli.ts --dwg-version AC1024|AC1032` benytter automatisk lokal GPL `dxf2dwg` (via sikker `execFile`) hvis installeret, med ærlig fallback til verificeret binær `AC1004` + matchende companion DXF.

- [x] **`GAP-13` (`P2`) — Udvidet 2D CAM i `GCODEOUT`**
  - *Implementering:* Postprocessorer (`grbl`, `linuxcnc`, `mach3`, `fanuc`, `marlin`), `CAM_TOOL_LIBRARY`, `G41`/`G42`/`G40` radiuskompensation, `G81`/`G83`/`G80` borecyklusser og 2D værktøjsbane-simulator (`simulateGcodeToolpath`) i `src/libs/cam/camOps.ts` + interaktiv SVG-simulator i `src/components/V4Dialogs.tsx`.

- [x] **`GAP-14` (`P2`) — Parametriske ISO/DIN-normdele (`STDPART`) & headless CLI batch-værktøjer**
  - *Implementering:* `src/libs/niche/standardParts.ts` (ISO 4017 bolt, ISO 4032 møtrik, ISO 7089 skive, ISO 4762 unbrako, ISO 273 gennemgangs-/forsænkningshul, DIN 867 evolvent-tandhjul med notgang) + UI med live SVG preview i `V5Dialogs.tsx`; `batch`, `dwg2pdf`, `dwg2svg`, `dwg2dxf` i `cli/free2dcad-cli.ts`.

- [x] **`GAP-15` (`P2`) — Native macOS / Linux desktop-pakker & bredere browser-understøttelse**
  - *Implementering:* Cross-platform `macOS` (`icon.icns`) & `linux` bundle-konfiguration i `src-tauri/tauri.conf.json`, portabel hærdet POSIX-launcher `desktop/launch-desk2d.sh` med streng CSP, symlink-vagt og `--smoke-test`, samt samlet multi-platform release-pipeline (`build-windows-release`, `build-macos-release`, `build-linux-release` -> `publish-release`) med SHA-256 checksums og GPL-3.0 kildetarball i `.github/workflows/release.yml`.

---

## Hjemmeside-opfølgning (`website/content/compare.json`)

- [x] **`WEB-GAP-01` — Tilføjet de 5 ekstra ærlige rækker i sammenligningstabellen** (`TILEDPLOT`, `.ctb`/`.stb` `PLOTSTYLE`, `SHEETSET`, `IMAGETRACE` og `LANGUAGE` EN/DA), afspejlende den faktiske verificerede kodebase og holdt 100% ærlig om R2018 binær DWG.

---

## Bevidste fravalg (kopiér IKKE)

Jf. `website/STRATEGY.md` er følgende fortsat bevidst **ikke** tilføjet:
- 3D-solidmodellering, BIM-biblioteker og STEP/STL-eksport — Desk2D forbliver ren, hurtig 2D.
- Cloud-lagring, konto-krav, Activity Insights og cloud-AI — 100% lokal drift, nul telemetri og nul AI i standardudgaven.
- Tunge C++/ARX/COM enterprise-API'er — sandboxed JS (`JSRUN`) og CAD LISP forbliver script-sporet.
