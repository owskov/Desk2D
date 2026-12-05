# Free2dCad v3.0.0 — 2D CAD Funktions- og Kommandotjekliste

Komplet oversigt over 2D CAD-funktioner, motorer, filformater og AI/Voice/MCP-integration i **`Free2dCad v3.0.0`** (100% open-source `GPL-3.0-or-later`, ingen nye runtime-afhængigheder, 15 Vitest-suiter med 386 automatiske tests).

**Signaturforklaring:**
- `[x]` **Komplet** — implementeret, tilgængelig i UI/CLI/API og verificeret
- `[~]` **Delvist** — kernefunktionen virker fuldt ud, enkelte avancerede undervalg kan udvides yderligere
- `[ ]` **Mangler** — ikke implementeret

---

## Samlet Status (136 2D CAD- og AI-funktioner i v3.0.0)

| Kategori | Komplet (`[x]`) | Delvist (`[~]`) | Mangler (`[ ]`) | Total |
| --- | :---: | :---: | :---: | :---: |
| 1. Draw (2D Geometri) | 17 | 3 | 0 | 20 |
| 2. Modify (Redigering) | 23 | 5 | 0 | 28 |
| 3. Annotate (Tekst, Mål, Tabeller, GD&T) | 22 | 0 | 0 | 22 |
| 4. Precision & Koordinatsystemer | 9 | 1 | 0 | 10 |
| 5. Parametric Constraints | 4 | 0 | 0 | 4 |
| 6. Layers & Properties | 6 | 0 | 0 | 6 |
| 7. Blocks, Attributter & XREFs | 10 | 0 | 0 | 10 |
| 8. Layouts, Viewports & Plot | 4 | 0 | 0 | 4 |
| 9. View, Inquiry & Analyse | 12 | 0 | 0 | 12 |
| 10. Filformater & Samarbejde | 8 | 1 | 0 | 9 |
| 11. Automatisering, AI, Voice & Power Tools | 11 | 0 | 0 | 11 |
| **TOTAL** | **126** | **10** | **0** | **136** |

> [!TIP]
> Alle motorer i **Free2dCad v3.0.0** (2D Boolean, Parametric Solver, CAD LISP/.SCR, PDFIMPORT, Multi-page PUBLISH, ZIP eTransmit, Dynamic Blocks/XREF, GD&T, DWG Compare, Power Tools, 14-tool Agent-API, zero-dependency MCP-server, Headless CLI og indbygget AI & Voice Assistant) er bygget 100% i ren TypeScript uden ekstra runtime-afhængigheder.

---

## 1. Draw — 2D Geometri (17 komplet · 3 delvist · 0 mangler)

- [x] `LINE (L)` — Løbende linjekæde, Undo, Close, absolut/relativ/polær/direct-distance
- [x] `PLINE (PL)` — 2D polylinje med Line/Arc (bulge), Close, Undo, linjebredde
- [x] `CIRCLE (C)` — Center-Radius, Diameter, 2P, 3P, TTR + `circleFromTTT` kerne
- [~] `ARC (A)` — 3-Point, Center-Start-End og Start-End-Radius i interaktiv CLI *(alle 11 buekonstruktører findes i `curves2d.ts`)*
- [~] `RECTANG (REC)` — Hjørner + Dimensions i CLI *(Chamfer/Fillet/Rotation-bygger findes i `curves2d.ts`)*
- [~] `POLYGON (POL)` — Indskrevet/Omskrevet regulær polygon i CLI *(`polygonFromEdge` findes i `curves2d.ts`)*
- [x] `ELLIPSE (EL)` & `ELLIPSEARC (EA)` — Fuld ellipse + interaktiv elliptisk bue med start-/slutvinkel
- [x] `SPLINE (SPL)` & `SPLINECV` — Glat fit-point spline + NURBS Control Vertex (CV) med kontrolpolygon-rendering
- [x] `XLINE (XL)` — Uendelig konstruktionslinje (2P, Hor, Ver, Ang)
- [x] `RAY` — Halvuendelig konstruktionsstråle
- [x] `POINT (PO)` & `PDMODE` — Punktmarkører (5 stilarter + fulde PDMODE-bitmasks)
- [x] `DONUT (DO)` — Udfyldt ring med indre/ydre diameter
- [x] `HATCH (H)` — 13 CAD-mønstre, solid fyld, ø-huller, multi-linje planar-graf sporing + associativ opdatering (`syncAssociativeHatches`)
- [x] `GRADIENT (GD)` — Farveforløbsfyld (Lineær, Radial, Cylindrisk/Sfærisk) med Canvas2D- og SVG-eksport
- [x] `BOUNDARY (BO)` — Sporer lukket område fra krydsende linjer/buer til lukket polylinje
- [x] `REGION (REG)` + `UNION` / `SUBTRACT` / `INTERSECT` — Komplet 2D Boolesk polygon-kerne med ø-huller og arealberegning
- [x] `MLINE (ML)` — Parallelle dobbeltvægge med bredde, Top/Zero/Bottom og gering
- [x] `WIPEOUT (WI)` — Polygonal dækmaske + ramme-toggle (`FRAME`)
- [x] `REVCLOUD (RC)` — Revisionssky (også brugt automatisk af `DWGCOMPARE`)
- [x] `SKETCH` & `HELIX` — Frihåndsskitse-polylinje og 2D-spiral (klik eller numerisk indre/ydre radius)

---

## 2. Modify — 2D Redigering (23 komplet · 5 delvist · 0 mangler)

- [x] `MOVE (M)` — Flyt med basispunkt/vektor + automatisk opdatering af associative mål/hatches
- [x] `COPY (CO / CP)` — Kopiering med gentagen placering
- [~] `ROTATE (RO)` — Rotation om basispunkt
- [~] `SCALE (SC)` — Ensartet skalering
- [x] `MIRROR (MI)` — Spejling med behold/slet original
- [x] `OFFSET (O)` — Parallel/koncentrisk offset af linjer, cirkler, buer og polylinjer
- [x] `TRIM (TR)` — Hurtig trimning mellem skæringspunkter
- [x] `EXTEND (EX)` — Forlængelse til nærmeste grænse
- [x] `FILLET (F)` — Afrunding (`R > 0`), skarpt hjørne (`R = 0`) og Polyline alle hjørner (`P`)
- [x] `CHAMFER (CHA)` — Affasning med `D1` & `D2`
- [x] `BLEND` — Tangent-kontinuerlig spline mellem to åbne kurver (`blendCurves`)
- [x] `STRETCH (S)` — Strækning af knudepunkter inden for crossing-vindue
- [x] `LENGTHEN (LEN)` — Delta, Procent og Total længdeændring
- [~] `ARRAY` (`ARRAYRECT`, `ARRAYPOLAR`, `ARRAYPATH`) — Alle 3 array-typer + `AssociativeArrayMeta` datamodel
- [x] `BREAK (BR)` & `BREAKATPOINT` — 2-punkts break + 1-punkts `BREAKATPOINT` direkte opdeling
- [x] `JOIN (J)` — Samler linjer, buer og polylinjer til én polylinje med bulges
- [x] `EXPLODE (X)` — Eksploderer polylinjer, blokke, mål, hatches, donuts, mlines, tabeller og regioner
- [x] `ERASE (E)` — Sletning af valgte objekter (gemmer i `OOPS`-buffer)
- [x] `MATCHPROP (MA)` — Kopierer lag, farve, linjetype og stregtykkelse
- [x] `ALIGN (AL)` — 2-punkts opretning med valgfri skalering
- [~] `DIVIDE (DIV)` & `MEASURE (ME)` — Placerer punkter langs kurver
- [~] `PEDIT (PE)` — Close/Open og bredde
- [x] `SPLINEDIT (SPE)` — Skift CV/Fit, Close/Open, Reverse i CLI + knude-indsættelse/-fjernelse i `curves2d.ts`
- [x] `DRAWORDER (DR)` — Forrest / Bagerst tegnerækkefølge
- [x] `OVERKILL (OV)` — Fjerner dubletter og fletter overlappende kollineære linjer
- [x] `GROUP (G)` & `UNGROUP` — Gruppering af objekter
- [x] `OOPS` — Gendan senest slettede objekter uden at fortryde efterfølgende arbejde
- [x] `REVERSE` — Vend retning på linjer, polylinjer (inkl. bulge-fortegn) og splines

---

## 3. Annotate — Tekst, Mål, Leaders, Tabeller & GD&T (22 komplet · 0 delvist · 0 mangler)

- [x] `TEXT (DT)` — Enkeltlinjetekst med højde, rotation, justering, skrifttype/fed/kursiv og `FIELD`-evaluering
- [x] `MTEXT (MT)` — Flerlinjetekst med bredde, linjeafstand, baggrundsmaske-rendering, skrifttype og `FIELD`-evaluering
- [x] `STYLE (ST)` — Navngivne tekststile i Styles Manager
- [x] `SPELL` — Indbygget stavekontrol-dialog over hele tegningen
- [x] `FIND` (`Ctrl+F`) — Søg og erstat i `TEXT`, `MTEXT`, `LEADER`, `DIMENSION` og `TABLE`
- [x] `DIMLINEAR (DLI)` — Vandret/lodret lineær målsætning
- [x] `DIMALIGNED (DAL)` — Parallel målsætning
- [x] `DIMANGULAR (DAN)` — Vinkelmålsætning
- [x] `DIMRADIUS (DRA)` & `DIMDIAMETER (DDI)` — Radius- og diametermålsætning
- [x] `DIMARC (DAR)` — Buelængdemålsætning
- [x] `DIMORDINATE (DOR)` — X/Y-ordinatmålsætning
- [x] `DIMCONTINUE (DCO)` & `DIMBASELINE (DBA)` — Kæde- og basislinjemålsætning
- [x] `DIMJOGGED (DJO)` & `DIMJOGLINE` — Knækkede radiusmål med zigzag-pil og jog-punkt rendering
- [x] `DIMSPACE` / `DIMBREAK` / `DIMINSPECT` / `QDIM` — Automatisk måleafstand, krydsningsbrud, inspektionskapsler og hurtigmålsætning
- [x] **Associative mål** — `syncAssociativeDimensions` synkroniserer mål automatisk ved flytning/ændring
- [x] `DIMSTYLE (D)` — Flere navngivne DimStyles i Styles Manager
- [x] `TOLERANCE (TOL)` — ISO/ASME GD&T Feature Control Frame-bygger + vektor-rendering af alle 14 GD&T-symboler
- [x] `CENTERMARK (CM)` & `CENTERLINE (CL)` — Centermærker og centerlinjer
- [x] `LEADER (LE)` / `MLEADER` + `MLEADERALIGN` — Pil-henvisning med tekst og ekstra pilgrene
- [x] `TABLE (TB)` — Redigerbar BOM-tabel med live `=SUM`/`=AVG`/`=MIN`/`=MAX`/`=COUNT`-formler + CSV `DATALINK`-import
- [x] **Annotative Scaling (`CANNOSCALE`)** — `1:1` / `1:10` / `1:20` / `1:50` / `1:100` på StatusBar
- [x] `FIELD` — Dynamiske CAD-felter evalueret live på canvas

---

## 4. Precision Drafting Aids & Koordinatsystemer (9 komplet · 1 delvist · 0 mangler)

- [x] `OSNAP (F3)` — Alle 10 klassiske tilstande + `EXT`, `PAR`, `INS`, `M2P` og `FROM`
- [x] `GRID (F7)` & `SNAP (F9)` + `ISOPLANE` — Adaptivt gitter, grid-snap + Isometrisk gitter
- [x] `ORTHO (F8)` & `POLAR (F10)` — Ortogonal og polær sporing (UCS-roteret)
- [x] `OTRACK (F11)` — Object Snap Tracking hjælpelinjer
- [~] `DYNMODE (F12)` — Dynamisk HUD med live afstand/vinkel ved markør
- [x] **Koordinat-input** — `100,50`, `#abs`, `@dx,dy`, `@dist<ang`, Direct Distance, regneudtryk
- [x] `UCS` — 2D brugerkoordinatsystem (Origin, Rotate, World, UCS-ikon)
- [x] **Interaktive Grips** — Blå grips på alle 25 objekttyper + cyan Dynamic Block stretch/flip grips
- [x] **Selektionsværktøjer** — Klik, Blå Window, Grøn Crossing, Shift-fravalg, `Ctrl+A`, `QSELECT`, `LASSO`, `FENCE`, `WP`/`CP`, `SELECTSIMILAR`
- [x] **Linjetyper & Lineweights (`LWT`)** — 11 standard-linjetyper, `LTSCALE` og visuel stregtykkelse

---

## 5. Parametric Constraints — 2D Begrænsninger (4 komplet · 0 delvist · 0 mangler)

- [x] `GEOMCONSTRAINT (GCON)` — Alle 12 geometriske begrænsninger med live badges på canvas
- [x] `DIMCONSTRAINT (DCON)` — Alle 6 parametriske målbegrænsninger
- [x] `PARAMETERS (PAR)` — Parameters Manager med variabler, formler, cyklusdetektion og iterativ solver
- [x] `AUTOCONSTRAINT` & `DELCONSTRAINT` — Automatisk detektion og fjernelse af 2D constraints

---

## 6. Layers & Object Properties (6 komplet · 0 delvist · 0 mangler)

- [x] `LAYER (LA)` — Lagstyring med On/Off, Freeze/Thaw, Lock/Unlock, Plot/No-Plot og transparens
- [x] **Layer CLI-værktøjer** — `LAYISO`, `LAYOFF`, `LAYON`, `LAYLCK`, `LAYULK`
- [x] **Avancerede lagværktøjer** — `LAYUNISO`, `LAYFRZ`, `LAYTHW`, `LAYMCUR`, `LAYMRG`, `LAYDEL` og `LAYERSTATE`
- [x] `PROPERTIES (Ctrl+1)` — Komplet Properties Inspector
- [x] `ISOLATEOBJECTS` / `HIDEOBJECTS` / `UNISOLATEOBJECTS` — Midlertidig objektisolation
- [x] **Lag- og objekt-transparens (`CETRANSPARENCY`)** — 0–90% alpha i Canvas2D og SVG

---

## 7. Blocks, Attributter & External References (10 komplet · 0 delvist · 0 mangler)

- [x] `BLOCK (B)` & `INSERT (I)` — Navngivne blokke med skala/rotation
- [x] `BEDIT (BE)` + `BSAVE` / `BCLOSE` — In-canvas Block Editor med isoleret undo/redo
- [x] `WBLOCK (W)` — Eksport af valgte objekter eller blok til selvstændig binær `.dwg`-fil
- [x] **Block Attributes (`ATTDEF`, `ATTEDIT`, `BATTMAN`, `ATTSYNC`)** — Fuld UI og world-space rendering
- [x] **Dynamic Blocks** — Stretch, Flip, Rotate, Array, Visibility States + cyan grips
- [x] `COUNT` — Automatisk optælling af blokke/objekter med advarsler og Count-tabel
- [x] **External References (`XREF`, `XATTACH`, `XCLIP`, `XBIND`)** — Eksterne underlays med klippepolygon
- [x] `IMAGEATTACH` + `IMAGECLIP` — Raster-underlays med klippepolygon (sikker raster-`data:image/` validering)
- [x] `PDFIMPORT` — Ren TypeScript vektor-PDF-importer
- [x] `TOOLPALETTES (TP)` — 19-symbols bibliotek (Architectural, Mechanical, Electrical & Plumbing)

---

## 8. Layouts, Viewports & Plotting (4 komplet · 0 delvist · 0 mangler)

- [x] **Paper Space Layouts & Viewports (`LAYOUT`, `MVIEW`, `MSPACE`, `PSPACE`)**
- [x] `PLOT (Ctrl+P)` & `PAGESETUP` — A0–A4/Letter/ArchD og ren Vector PDF 1.4-eksport
- [x] **Plot Style Tables (`.ctb`)** — Redigerbar CTB-pennetabel i Styles Manager
- [x] `PUBLISH` — Flersidet batch-plot af alle layouts til én samlet Vector PDF 1.4-fil

---

## 9. View, Navigation, Inquiry & Analyse (12 komplet · 0 delvist · 0 mangler)

- [x] `PAN`, `ZOOM` (`ZE`, `ZW`, `ZA`, In/Out, Scroll, Dobbelt-midtklik) & `REGEN`
- [x] `VIEW (V)` — Navngivne kamerabogmærker
- [x] `VPORTS` — Opdelt skærm i Model Space (`Single`, `2V`, `2H`, `4`)
- [x] `DIST (DI)` — Afstand, dX, dY og vinkel
- [x] `AREA (AA)` — Areal og omkreds
- [x] `ID` & `LIST (LI)` — Præcise koordinater og detaljeret objektrapport
- [x] `MEASUREGEOM` (Quick Measure) — Live afstande i 4 retninger + lukket areal
- [x] `CAL` / `QUICKCALC (Ctrl+8)` — Regnemaskine og enhedsomregner
- [x] `PURGE (PU)` — Oprydning af ubrugte lag og blokke
- [x] `DWGCOMPARE (COMPARE)` — Visuel revision-sammenligning med diff-overlay og revisionsskyer
- [x] `DATAEXTRACTION (DX)` — Udtræk til CSV eller BOM-tabel
- [x] `AUDIT` / `RECOVER` — Dataintegritetstjek og automatisk reparation

---

## 10. Filformater & Samarbejde (8 komplet · 1 delvist · 0 mangler)

- [x] **Binær `.dwg`-læsning (R9–R2024 / `AC1002`–`AC1032`)** — egen ren-TS læser for R13–R2018 (`AC1012`–`AC1032`); GNU LibreDWG WASM kun for pre-R13 og som fallback
- [~] **Binær `.dwg`-eksport (`DWGOUT`)** — Ren-TS `AC1004` binær DWG-writer
- [x] **ASCII `.dxf` import & eksport (`DXFOUT`)**
- [x] **Native `.f2d` projektfiler (Schema v3) (`SAVE`) + RDS-sikker multi-instans autosave**
- [x] **Vektor `.svg` (`SVGOUT`) & `.png` eksport**
- [x] **Vektor `.pdf` eksport (`PLOT` & `PUBLISH`)**
- [x] **Tegningsskabeloner (`.dwt`)**
- [x] `ETRANSMIT` — Ren-TS ZIP-pakker (CRC32)
- [x] `TRACE` — Ikke-destruktiv gennemgangs-/kommentarlag

---

## 11. Automatisering, AI, Voice & Power Tools (11 komplet · 0 delvist · 0 mangler)

- [x] **Kommandolinje** — Autocomplete, **155+ kommandoer/aliasser** og gentag-sidste-kommando
- [x] **Tastaturgenveje** — `F1`, `F3`, `F5`, `F7–F12`, `Ctrl+Z/Y/S/O/P/F/A/C/X/V/1/8`
- [x] **Flere faner & 80-trins Undo/Redo**
- [x] `SCRIPT (SCR)` — Afvikling af `.scr` batch-kommandoscripts
- [x] **CAD LISP (`APPLOAD`)** — Sandboxed ren-TS CAD LISP-fortolker (`defun`, `setq`, `repeat`, `while`, `polar`, `(command ...)`)
- [x] `CUI` / `ALIASEDIT` — Custom Command Alias Editor
- [x] **Power Tools** — `TXTEXP`, `BURST`, `ARCTEXT`, `TCASE`, `SUPERHATCH`, `FLATTEN` og `NCOPY`
- [x] **14-Tool Headless Agent-API (`src/libs/agent/`)** — Struktureret 2D CAD-automatisering, måling, audit og annoteret SVG/PNG visuel forhåndsvisning
- [x] **Zero-Dependency MCP Server (`dist-agent/mcp-server.mjs`)** — JSON-RPC 2.0 (`stdio` & autentificeret loopback `--http-port`) med streng `--workspace`-sandbox og Live Bridge
- [x] **Headless 2D CAD CLI (`dist-agent/free2dcad-cli.mjs`)** — `inspect`, `run`, `convert`, `diff`, `preview`, `audit`
- [x] **Indbygget AI & Voice Assistant (`AICHAT` / `AI` / `VOICE`)** — Lokal Ollama (standard) / LM Studio / OpenAI-kompatibel chat med Web Speech STT/TTS + Whisper-fallback og origin-scoped `sessionStorage` nøglehåndtering
