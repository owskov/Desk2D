# Desk2D v4.0 — Komplet Feature Request-liste (med kildelinks & status)

Komplet, prioriteret feature request-liste baseret på systematisk research af 2D CAD-forums, issue trackers og specialiserede brugergrupper — med direkte links til de steder, hvor funktionerne er efterspurgt, samt transparent implementeringsstatus i **Desk2D v4.0**.

**Signaturforklaring (status i Desk2D):**
- `[x]` **Implementeret** — implementeret end-to-end i Desk2D v4.0 (kerne, CLI/UI, renderer/eksportør og automatiske tests i [`src/engine/v4Features.test.ts`](./src/engine/v4Features.test.ts))
- `[~]` **Delvist / Teknisk begrænsning** — implementeret med transparent fallback pga. upstream-begrænsning (dokumenteret direkte ved punktet)
- `[ ]` **Mangler** — ikke implementeret endnu

**Prioritering:**
- **`P0`** — Kritisk / bred efterspørgsel på tværs af næsten alle brugergrupper
- **`P1`** — Høj værdi / hyppig efterspørgsel blandt øvede brugere og professionelle
- **`P2`** — Specialiseret / høj værdi i specifikke niche-grupper

---

## Undersøgte Forums & Brugergrupper (Kildeoversigt)

| Fællesskab / Platform | Direkte link |
| --- | --- |
| Reddit — AutoCAD | [reddit.com/r/AutoCAD](https://www.reddit.com/r/AutoCAD/) |
| Reddit — Generel CAD | [reddit.com/r/cad](https://www.reddit.com/r/cad/) |
| Reddit — SolidWorks | [reddit.com/r/SolidWorks](https://www.reddit.com/r/SolidWorks/) |
| Reddit — AskEngineers | [reddit.com/r/AskEngineers](https://www.reddit.com/r/AskEngineers/) |
| Autodesk Community Forums | [forums.autodesk.com](https://forums.autodesk.com/t5/autocad-forum/bd-p/706) |
| AUGI AutoCAD Wish List | [augi.com/wish-lists](https://www.augi.com/wish-lists) |
| CADTutor Forums | [cadtutor.net/forum](https://www.cadtutor.net/forum/) |
| Eng-Tips CAD Forums | [eng-tips.com](https://www.eng-tips.com/) |
| LibreCAD GitHub Issues | [github.com/LibreCAD/LibreCAD/issues](https://github.com/LibreCAD/LibreCAD/issues) |
| LibreCAD Discourse Forum | [discourse.librecad.org](https://discourse.librecad.org/) |
| QCAD Community Forum | [qcad.org/rsforum](https://www.qcad.org/rsforum/) |
| FreeCAD Forum & Docs | [forum.freecad.org](https://forum.freecad.org/) |
| Hacker News (2D CAD tråde) | [hn.algolia.com/?q=2D+CAD](https://hn.algolia.com/?q=2D+CAD) |
| McNeel Rhino Forum | [discourse.mcneel.com](https://discourse.mcneel.com/) |
| Bricsys / DraftSight / ZWCAD | [forum.bricsys.com](https://forum.bricsys.com/) · [draftsight.com](https://www.draftsight.com/) · [zwsoft.com](https://www.zwsoft.com/) |
| CNC, Laser & Plasma | [r/CNC](https://www.reddit.com/r/CNC/) · [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/hobbycnc](https://www.reddit.com/r/hobbycnc/) |
| Arkitektur & Indretning | [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/) |
| Snedkeri, El & Mekanik | [r/woodworking](https://www.reddit.com/r/woodworking/) · [r/ElectricalEngineering](https://www.reddit.com/r/ElectricalEngineering/) · [r/MechanicalEngineering](https://www.reddit.com/r/MechanicalEngineering/) |
| Tablet / iPad CAD | [r/iPadPro](https://www.reddit.com/r/iPadPro/) |

---

## Samlet Status (46 v4.0 Feature Requests)

| Kategori | Implementeret (`[x]`) | Delvist (`[~]`) | Mangler (`[ ]`) | Total |
| --- | :---: | :---: | :---: | :---: |
| 1. Tegneværktøjer & Geometri (Draw) | 5 | 0 | 0 | 5 |
| 2. Redigering & Smart Modifikation (Modify) | 8 | 0 | 0 | 8 |
| 3. Hatching & Grafisk Præsentation | 2 | 0 | 0 | 2 |
| 4. Præcision, Input & Navigation | 3 | 0 | 0 | 3 |
| 5. Parametrisk 2D & Constraints | 1 | 0 | 0 | 1 |
| 6. Annotation, Mål, Tabeller & Data | 5 | 0 | 0 | 5 |
| 7. Dynamiske Blokke, Symboler & XREFs | 5 | 0 | 0 | 5 |
| 8. Filformater, Interoperabilitet & Versionsstyring | 4 | 1 | 0 | 5 |
| 9. Performance & UX-skalering | 2 | 0 | 0 | 2 |
| 10. Niche-moduler (CNC/Laser, Snedkeri, Arkitektur, El) | 8 | 0 | 0 | 8 |
| 11. Automatisering, Scripting & Praktisk AI | 2 | 0 | 0 | 2 |
| **TOTAL** | **45** | **1** | **0** | **46** |

---

## 1. Tegneværktøjer & Geometri (Draw)

- [x] **`FR-001` (`P1`) — Dobbeltsidet symmetrisk `OFFSET` med automatisk konturlukning (`SYMOFFSET` / `SO`)**
  - *Efterspurgt på:* [Autodesk AutoCAD Forum](https://forums.autodesk.com/t5/autocad-forum/bd-p/706) · [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* `offsetLineSymmetricGeom` / `offsetEntitySymmetric` ([`src/libs/geom/v4Geom.ts`](./src/libs/geom/v4Geom.ts), [`src/libs/core/v4ModifyOps.ts`](./src/libs/core/v4ModifyOps.ts)) + kommando `SYMOFFSET` med `LINE` / `ARC` / `NONE` endelukning ([`src/engine/v4Commands.ts`](./src/engine/v4Commands.ts)).
- [x] **`FR-002` (`P1`) — Tegn linje symmetrisk ud fra midtpunkt (`MIDLINE` / `MLN`)**
  - *Efterspurgt på:* [Autodesk AutoCAD Forum](https://forums.autodesk.com/t5/autocad-forum/bd-p/706)
  - *Implementering:* `midpointLineEndpoints` / `createMidpointLineEntity` + interaktiv `MIDLINE` kommando med live preview ([`src/engine/v4Commands.ts`](./src/engine/v4Commands.ts)).
- [x] **`FR-003` (`P1`) — Fuld dækning af `ARC`, `RECTANG` og `POLYGON` konstruktører**
  - *Efterspurgt på:* [LibreCAD Discourse](https://discourse.librecad.org/) · [r/AutoCAD](https://www.reddit.com/r/AutoCAD/)
  - *Implementering:* Alle 11 buekonstruktører (`3P`, `CSE`, `CSA`, `CSL`, `SCE`, `SCA`, `SCL`, `SER`, `SEA`, `SED`, `CONT`), `RECTANG` med `C` (Chamfer), `F` (Fillet), `R` (Rotation) og `POLYGON` med `E` (Edge) koblet direkte i [`src/engine/commandRunner.ts`](./src/engine/commandRunner.ts) og [`src/libs/geom/curves2d.ts`](./src/libs/geom/curves2d.ts).
- [x] **`FR-004` (`P2`) — Indbygget `SLOT`-værktøj (lige & buede spalter) + `SLOTEQUAL`**
  - *Efterspurgt på:* [Autodesk AutoCAD Forum](https://forums.autodesk.com/t5/autocad-forum/bd-p/706) · [r/MechanicalEngineering](https://www.reddit.com/r/MechanicalEngineering/)
  - *Implementering:* `buildStraightSlotVertices`, `buildArcSlotVertices`, `createSlotEntity`, `equalizeSlotEntities` + interaktiv `SLOT` (både `S` lige og `A` buet spalte med live preview) & `SLOTEQUAL` ([`src/engine/v4Commands.ts`](./src/engine/v4Commands.ts)).
- [x] **`FR-005` (`P0`) — Garanteret `Z=0`-lås og automatisk fladgøring (`PURE2D` / `Z0`)**
  - *Efterspurgt på:* [r/AutoCAD — Z-drift & OSNAPZ](https://www.reddit.com/r/AutoCAD/search/?q=flatten+OR+OSNAPZ) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* `enforcePure2DDocument` + `settings.enforcePure2D` + kommando `PURE2D` med Z-drift tæller, import-sanitering og pre-export audit.

---

## 2. Redigering & Smart Modifikation (Modify)

- [x] **`FR-006` (`P1`) — Smart `FILLET` og `CHAMFER` med skæringspunkt-hukommelse (`RESTORECORNER`, `FILLETRAD`)**
  - *Efterspurgt på:* [Autodesk AutoCAD Forum](https://forums.autodesk.com/t5/autocad-forum/bd-p/706)
  - *Implementering:* `smartFilletTwoLines`, `smartChamferTwoLines`, `restoreFilletOrChamferCorner`, `updateSmartFilletRadius` + transform-sikker `filletMemory` ([`src/libs/core/entityOps.ts`](./src/libs/core/entityOps.ts)) og kommandoerne `RESTORECORNER` & `FILLETRAD` (`FRAD`).
- [x] **`FR-007` (`P1`) — Multi-window `STRETCH` (`MSTRETCH` / `MST`)**
  - *Efterspurgt på:* [r/AutoCAD — MSTRETCH ønsker](https://www.reddit.com/r/AutoCAD/search/?q=mstretch+OR+stretch+multiple) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* `multiWindowStretch` (respekterer låste lag) + interaktiv `MSTRETCH` (`MST`, så `MS` fortsat er `MSPACE`) til atomisk strækning på tværs af flere adskilte crossing-vinduer.
- [x] **`FR-008` (`P1`) — Vedvarende markering (*Persistent Selection*, Rhino-stil — `PERSISTSEL`)**
  - *Efterspurgt på:* [McNeel Rhino Forum](https://discourse.mcneel.com/) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* `settings.persistentSelection` + `PERSISTSEL` toggle respekteret på tværs af `MOVE`, `ROTATE`, `SCALE`, `MIRROR` og `ALIGN` i [`src/engine/commandRunner.ts`](./src/engine/commandRunner.ts).
- [x] **`FR-009` (`P0`) — Hurtige filter-selektioner (`SELLAYER`, `SELOPENCRV`, `SELCLOSED`, `SELDUPLICATES`, `SELZERO`)**
  - *Efterspurgt på:* [McNeel Rhino Forum](https://discourse.mcneel.com/) · [r/CNC](https://www.reddit.com/r/CNC/) · [r/lasercutting](https://www.reddit.com/r/lasercutting/)
  - *Implementering:* `selectByLayer`, `selectOpenCurves`, `selectClosedCurves`, `selectDuplicateEntities` (inkl. polyline-bulge & arc-retning), `selectZeroLengthEntities` + alle 5 CLI-kommandoer.
- [x] **`FR-010` (`P0`) — "Geometry Doctor" / Vector Cleanup til CNC & Laser (`GEOMDOCTOR`)**
  - *Efterspurgt på:* [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/CNC](https://www.reddit.com/r/CNC/) · [CADTutor (OVERKILL)](https://www.cadtutor.net/forum/)
  - *Implementering:* `runGeometryDoctor` ([`src/libs/core/v4ModifyOps.ts`](./src/libs/core/v4ModifyOps.ts)) fjerner nul-længde, dubletter, fletter kollineære, healer kun åbne/dangling mikro-huller, lukker åbne loops og rydder evt. kollapsede segmenter.
- [x] **`FR-011` (`P1`) — Udbygget `ARRAY` (`ARRAYEDIT`), `ROTATE`/`SCALE` (`C`/`R`), `DIVIDE`/`MEASURE` (`B`) & `PEDIT` (`F`/`S`/`D`/`J`)**
  - *Efterspurgt på:* [LibreCAD Discourse](https://discourse.librecad.org/) · [r/AutoCAD](https://www.reddit.com/r/AutoCAD/)
  - *Implementering:* `arrayMeta` på alle arrays + `ARRAYEDIT` (`AE`), `ROTATE`/`SCALE` Copy & Reference, `DIVIDE`/`MEASURE` Block (`B`), og `PEDIT` Fit/Spline/Decurve/Join i [`src/engine/commandRunner.ts`](./src/engine/commandRunner.ts) & [`src/App.tsx`](./src/App.tsx).
- [x] **`FR-012` (`P1`) — Granulær `UNDO`/`REDO` (`GRANULARUNDO`)**
  - *Efterspurgt på:* [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* Symmetrisk `settings.granularUndo` i både `applyUndoOnTab` og `handleRedo` i [`src/App.tsx`](./src/App.tsx) (bevarer/gendanner kamera, aktivt lag og OSNAP, samtidig med at `UNITSWITCH` altid fortrydes atomisk sammen med geometri).
- [x] **`FR-013` (`P0`) — Friktionsfri CAD-muskelhukommelse & nul overflødige klik**
  - *Efterspurgt på:* [LibreCAD Discourse](https://discourse.librecad.org/) · [r/cad](https://www.reddit.com/r/cad/) · [r/AutoCAD](https://www.reddit.com/r/AutoCAD/)
  - *Implementering:* `settings.rightClickRepeat`, `settings.suppressCursorBadges`, højreklik = gentag/afslut, `Esc`, 210+ kommandoer og konsistente genveje i [`src/components/CadCanvas.tsx`](./src/components/CadCanvas.tsx).

---

## 3. Hatching & Grafisk Præsentation

- [x] **`FR-014` (`P0`) — Skudsikker `HATCH` med `HPGAPTOL`, *Island Detection* og lækage-diagnostik (`HATCHLEAKS`)**
  - *Efterspurgt på:* [r/AutoCAD — Hatch & HPGAPTOL](https://www.reddit.com/r/AutoCAD/search/?q=hatch+HPGAPTOL+OR+island) · [McNeel Rhino Forum](https://discourse.mcneel.com/)
  - *Implementering:* `detectEnclosedLoopsWithGapTol`, `filterHatchLoopsByIslandMode` (`normal`/`outer`/`ignore`) og `findBoundaryLeakPoints` (inkl. eksakt bueafstand) koblet direkte i `HATCH` og `BOUNDARY` i [`src/engine/commandRunner.ts`](./src/engine/commandRunner.ts).
- [x] **`FR-015` (`P1`) — Præsentations- & Materialestile (Rhino *Section Styles* + `.PAT` import — `SECTIONSTYLE`)**
  - *Efterspurgt på:* [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/) · [McNeel Rhino Forum](https://discourse.mcneel.com/)
  - *Implementering:* `parsePatFile`, `generateCustomPatSegments`, `SectionStyle` på entiteter + fuld paritet i [`canvasRenderer.ts`](./src/libs/renderer/canvasRenderer.ts), [`svgExporter.ts`](./src/libs/export/svgExporter.ts) og [`multiPagePdf.ts`](./src/libs/export/multiPagePdf.ts) + tildeling i [`V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).

---

## 4. Præcision, Input & Navigation

- [x] **`FR-016` (`P0`) — `DYNMODE` / AccuDraw-inspireret interaktivt dynamisk input**
  - *Efterspurgt på:* [r/AutoCAD — AccuDraw](https://www.reddit.com/r/AutoCAD/search/?q=AccuDraw) · [r/cad — LibreCAD/QCAD dynamic input](https://www.reddit.com/r/cad/)
  - *Implementering:* Redigerbart `DYNMODE (F12)` HUD direkte ved markøren med Distance/Angle inputfelter (`Tab` skifter, `Enter` committer `@dist<ang`) i [`src/components/CadCanvas.tsx`](./src/components/CadCanvas.tsx).
- [x] **`FR-017` (`P1`) — `Shift+højreklik` engangs OSNAP Override-menu**
  - *Efterspurgt på:* [Autodesk Forums](https://forums.autodesk.com/t5/autocad-forum/bd-p/706) · [QCAD Forum](https://www.qcad.org/rsforum/)
  - *Implementering:* `Shift + Right-Click` engangs-OSNAP override-menu (`END`, `MID`, `CEN`, `INT`, `PER`, `TAN`, `QUA`, `NEA`, `M2P`, `FROM`) der automatisk forbruges på næste klik i [`src/components/CadCanvas.tsx`](./src/components/CadCanvas.tsx).
- [x] **`FR-018` (`P2`) — Trackpad-, Touch- & Stylus/Tablet-understøttelse**
  - *Efterspurgt på:* [r/iPadPro — CAD & Apple Pencil](https://www.reddit.com/r/iPadPro/search/?q=2D+CAD+OR+AutoCAD+trackpad) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* Midtpunkts-forankret 2-finger pinch-zoom & pan, stabil lytter-livscyklus og ægte `pointerType === 'touch'` håndfladeafvisning (`settings.stylusOnlyDraw`) i [`src/components/CadCanvas.tsx`](./src/components/CadCanvas.tsx).

---

## 5. Parametrisk 2D & Constraints

- [x] **`FR-019` (`P0`) — Parametrisk 2D frihedsgrad-analyse (DOF) & rollback-sikker solver (`DOFCHECK`)**
  - *Efterspurgt på:* [LibreCAD GitHub Issue #403](https://github.com/LibreCAD/LibreCAD/issues/403) · [QCAD Forum](https://www.qcad.org/rsforum/) · [r/CNC](https://www.reddit.com/r/CNC/) · [Hacker News](https://hn.algolia.com/?q=2D+CAD+parametric+constraints)
  - *Implementering:* `analyzeParametricDof` + `solveConstraintsSafe` (relativ forskydningskontrol & rollback, koblet ind i [`src/App.tsx`](./src/App.tsx)) + live DOF-farvekodning (blå/grøn/rød) i [`canvasRenderer.ts`](./src/libs/renderer/canvasRenderer.ts).

---

## 6. Annotation, Mål, Tabeller & Data

- [x] **`FR-020` (`P1`) — Intelligent kollisionsfri målsætning (`DIMAUTOSPACE`)**
  - *Efterspurgt på:* [r/AutoCAD](https://www.reddit.com/r/AutoCAD/) · [QCAD Forum](https://www.qcad.org/rsforum/)
  - *Implementering:* `resolveDimensionCollisions` (skalerer ud fra hver dimensions faktiske `DimStyle.textHeight * dimScale`) i [`src/libs/core/v4BlockAndDataOps.ts`](./src/libs/core/v4BlockAndDataOps.ts) + `DIMAUTOSPACE`.
- [x] **`FR-021` (`P1`) — Automatisk objektnummerering & omnummerering (`TCOUNT` / `RENUMBER`)**
  - *Efterspurgt på:* [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* `autoNumberEntities` (kræver aktiv selektion, X/Y/selektions-orden, `padZeros` 0–8, præfiks/suffiks) + interaktiv `TCOUNT`.
- [x] **`FR-022` (`P1`) — Tovejs-regneark / Live Worksheets (Vectorworks-stil — `WORKSHEET`)**
  - *Efterspurgt på:* [r/cad](https://www.reddit.com/r/cad/) · [r/woodworking](https://www.reddit.com/r/woodworking/) · [Vectorworks-sammenligninger](https://www.reddit.com/r/Architects/)
  - *Implementering:* `createLiveWorksheet`, `refreshLiveWorksheet` (bevarer tabel-styling/formler + auto-opdateres ved tegningsændringer i [`src/App.tsx`](./src/App.tsx)), `editLiveWorksheetCell` + `WORKSHEET` (`REFRESH`/`EDIT`).
- [x] **`FR-023` (`P2`) — SHX / LFF Single-Line (Stroke) Fonts til CNC-gravering (`STROKEFONT`)**
  - *Efterspurgt på:* [LibreCAD Discourse — LFF/SHX](https://discourse.librecad.org/) · [r/CNC](https://www.reddit.com/r/CNC/)
  - *Implementering:* [`src/libs/core/v4StrokeFonts.ts`](./src/libs/core/v4StrokeFonts.ts) (`simplex`, serif `romans`, kursiv `iso`, `gothic`, nordiske & tekniske tegn, `.LFF`-parser med `A<bulge>` & `Cxxxx` kopier) + fuld rendering i Canvas2D, SVG og PDF.
- [x] **`FR-024` (`P2`) — Udvidet målstil & sømløst Metrisk ↔ Imperial enhedsskift (`UNITSWITCH`)**
  - *Efterspurgt på:* [QCAD Forum](https://www.qcad.org/rsforum/) · [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/)
  - *Implementering:* `switchDocumentUnits` (skalerer entiteter, blokdefinitioner, `dimStyles`, constraints, viewports og alle længde-indstillinger) + `DimStyle.tickExtend` / `multilineWrapWidth` i [`canvasRenderer.ts`](./src/libs/renderer/canvasRenderer.ts).

---

## 7. Dynamiske Blokke, Symbolbiblioteker & XREFs

- [x] **`FR-025` (`P0`) — Visuel Dynamic Block Authoring Editor & tovejs attribut-parameter kobling (`DYNBLOCKEDITOR`)**
  - *Efterspurgt på:* [r/AutoCAD](https://www.reddit.com/r/AutoCAD/) · [AUGI Wish List](https://www.augi.com/wish-lists) · [Bricsys Forum](https://forum.bricsys.com/) · [DraftSight](https://www.draftsight.com/) · [ZWCAD Flexiblock](https://www.zwsoft.com/)
  - *Implementering:* `syncBlockAttrParamLinks`, `addDynamicBlockParam` koblet ind i [`src/libs/core/blockOps.ts`](./src/libs/core/blockOps.ts) + visuel editor med grip X/Y & visibility states i [`src/components/V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).
- [x] **`FR-026` (`P1`) — Automatisk `WIPEOUT`-maskering på blokke**
  - *Efterspurgt på:* [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* Dynamisk evalueret `autoWipeout` i `resolveDynamicInsertEntities` ([`src/libs/core/blockOps.ts`](./src/libs/core/blockOps.ts)), brugt ensartet i Canvas2D, SVG og PDF.
- [x] **`FR-027` (`P1`) — Flerlinje-attributter & omdøbning af anonyme blokke (`RENAMEANONBLOCKS`)**
  - *Efterspurgt på:* [Autodesk Forums](https://forums.autodesk.com/t5/autocad-forum/bd-p/706) · [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* Flerlinje-attributopløsning i `resolveBlockAttributeTexts` ([`src/libs/core/entityOps.ts`](./src/libs/core/entityOps.ts)) + rekursiv `renameAnonymousBlocks` (inkl. indlejrede blokke, XREFs & traces).
- [x] **`FR-028` (`P0`) — Udvidet søgbart symbolbibliotek (69+ symboler) & mappe-paletter**
  - *Efterspurgt på:* [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/) · [r/ElectricalEngineering](https://www.reddit.com/r/ElectricalEngineering/) · [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* [`src/libs/core/v4SymbolLibrary.ts`](./src/libs/core/v4SymbolLibrary.ts) (69 indbyggede symboler + `Custom` mapper) + live vektor-SVG forhåndsvisning i [`src/components/V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).
- [x] **`FR-029` (`P1`) — Skudsikker XREF-stihåndtering & per-viewport lag-overrides (`VPLAYER`)**
  - *Efterspurgt på:* [AUGI Wish List](https://www.augi.com/wish-lists) · [CADTutor](https://www.cadtutor.net/forum/) · [Eng-Tips / MicroStation vs. AutoCAD](https://www.eng-tips.com/)
  - *Implementering:* `setXrefPathMode`, `reloadXrefEntities`, `setViewportLayerOverride`, `setXrefLayerOverride`, `resolveEffectiveLayerStyle` integreret i Canvas2D, SVG, PDF og `VPLAYER`-kommandoen.

---

## 8. Filformater, Interoperabilitet & Versionsstyring

- [~] **`FR-030` (`P0`) — Moderne `.dwg`-eksport (`DWGOUTMODERN`)**
  - *Efterspurgt på:* [Hacker News — DWG interop](https://hn.algolia.com/?q=LibreCAD+QCAD+DWG) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering & transparent begrænsning:* `@mlightcad/libredwg-web` er read-only i WASM og kan endnu ikke skrive binære R2010/R2018 `.dwg`-filer. [`src/libs/dwg/v4Writer.ts`](./src/libs/dwg/v4Writer.ts) skriver derfor universelt kompatibel binær `AC1004` `.dwg` + valgfri companion `AC1015` (AutoCAD 2000) ASCII `.dxf` (`_AC1015.dxf`, downloadet af `DWGOUTMODERN` i [`src/App.tsx`](./src/App.tsx)) med klar advarsel om at v4-specifik metadata (f.eks. sektionsfyld og live-worksheets) simplificeres i DXF. Fuld binær R2018 DWG-skrivning afventer upstream write-support i LibreDWG WASM.
- [x] **`FR-031` (`P0`) — Ren TypeScript Vektor `.svg`-import (`SVGIMPORT`)**
  - *Efterspurgt på:* [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/CNC](https://www.reddit.com/r/CNC/)
  - *Implementering:* [`src/libs/export/svgImporter.ts`](./src/libs/export/svgImporter.ts) med fuld SVG 2 cursor-baseret path-parser (inkl. kompakte arc-flag `01`/`10`), fysiske enheder + `viewBox`, `<defs>`-skip, XML-entiteter, inline `style`-arv og `targetUnits`-skalering.
- [x] **`FR-032` (`P0`) — 2-punkts kalibrering (`CALIBRATE`), kurve-forenkling (`SIMPLIFYCURVES`) & raster-til-vektor sporing**
  - *Efterspurgt på:* [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/) · [r/MechanicalEngineering](https://www.reddit.com/r/MechanicalEngineering/)
  - *Implementering:* `calibrateEntitiesBy2Points`, `simplifyImportedMicroSegments`, `traceBinaryMaskToPolygons` / `vectorizeRasterMaskToDocument` ([`src/libs/export/v4Export.ts`](./src/libs/export/v4Export.ts), [`src/libs/geom/v4Geom.ts`](./src/libs/geom/v4Geom.ts)).
- [x] **`FR-033` (`P1`) — Git-venligt kanonisk `.f2d`-format (`SAVEGIT`) & filtreret `DWGCOMPARE` CSV**
  - *Efterspurgt på:* [r/AskEngineers — CAD & Git](https://www.reddit.com/r/AskEngineers/search/?q=CAD+git+diff) · [r/MechanicalEngineering](https://www.reddit.com/r/MechanicalEngineering/) · [Hacker News](https://hn.algolia.com/?q=CAD+version+control+git)
  - *Implementering:* `serializeProjectCanonical` (sorterede objektnøgler, bevarer tegnerækkefølge/Z-order, deterministisk tidsstempel + v4-validering i [`projectIO.ts`](./src/libs/export/projectIO.ts)) + `filterCompareResult` & CSV-eksport direkte i [`V3Dialogs.tsx`](./src/components/V3Dialogs.tsx).
- [x] **`FR-034` (`P1`) — Fejlfri farve- og hvid/sort-håndtering i PDF-plot**
  - *Efterspurgt på:* [r/AutoCAD — White 255,255,255 PDF plot bug](https://www.reddit.com/r/AutoCAD/search/?q=white+255+plot+pdf)
  - *Implementering:* `resolvePlotColorSafe` ([`src/libs/export/v4Export.ts`](./src/libs/export/v4Export.ts)) integreret direkte i [`src/libs/export/multiPagePdf.ts`](./src/libs/export/multiPagePdf.ts).

---

## 9. Performance & UX-skalering

- [x] **`FR-035` (`P0`) — Multi-core Web Worker Pool & hardware-telemetri**
  - *Efterspurgt på:* [r/AutoCAD — Multi-core](https://www.reddit.com/r/AutoCAD/search/?q=multi-core+performance) · [Hacker News](https://hn.algolia.com/?q=QCAD+performance+GPU)
  - *Implementering:* Bundlet Vite module Web Worker [`src/libs/core/cadWorker.ts`](./src/libs/core/cadWorker.ts) + [`src/libs/core/workerPool.ts`](./src/libs/core/workerPool.ts) (`geomDoctor`, `compare`, `nest` kørt off-main-thread i browser med automatisk fallback i Node/Vitest), koblet i [`V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).
- [x] **`FR-036` (`P2`) — Skalerbare forhåndsvisningspaneler**
  - *Efterspurgt på:* [AUGI Wish List](https://www.augi.com/wish-lists)
  - *Implementering:* Interaktiv *Preview Scale*-slider der skalerer live vektor-SVG forhåndsvisninger i [`src/components/V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).

---

## 10. Specialiserede Niche-moduler

- [x] **`FR-037` (`P1`) — CNC/Laser/Plasma: Automatisk Kerf- og Fræserdiameter-kompensation (`KERFCOMP`)**
  - *Efterspurgt på:* [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/CNC](https://www.reddit.com/r/CNC/) · [r/hobbycnc](https://www.reddit.com/r/hobbycnc/)
  - *Implementering:* `applyKerfCompensation` ([`src/libs/cam/camOps.ts`](./src/libs/cam/camOps.ts)) — fuld-ring indeholdelsestjek, afviser kollapsede/selvskærende indre huller og rapporterer `collapsedIds`.
- [x] **`FR-038` (`P1`) — CNC/Laser: *True-Shape 2D Nesting* (`NEST`)**
  - *Efterspurgt på:* [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/CNC](https://www.reddit.com/r/CNC/)
  - *Implementering:* `nestParts2D` ([`src/libs/cam/camOps.ts`](./src/libs/cam/camOps.ts)) — afviser overdimensionerede emner sikkert (`unplacedIds`), eksakt polygon-kollisions- og minimumsafstandskontrol (`spacing`) + worker-kørsel i [`V4Dialogs.tsx`](./src/components/V4Dialogs.tsx).
- [x] **`FR-039` (`P1`) — CNC/Laser/Snedkeri: *Dog-Bone / T-Bone*, *Finger-Joints* & *Tab-and-Slot* (`DOGBONE`, `FINGERJOINT`, `TABSLOT`)**
  - *Efterspurgt på:* [r/CNC](https://www.reddit.com/r/CNC/) · [r/lasercutting](https://www.reddit.com/r/lasercutting/) · [r/woodworking](https://www.reddit.com/r/woodworking/)
  - *Implementering:* `applyDogBoneFillets` (ægte cirkulære bue-bulges der klarer hjørnet præcist, inkl. `'concave'`/`'all'` pocket-mode), `generateFingerJointPanel` (eksakte 90°-hjørner + edge-polaritet) og `generateTabAndSlotPair` i [`src/libs/cam/camOps.ts`](./src/libs/cam/camOps.ts).
- [x] **`FR-040` (`P2`) — 2D CAM / G-Code eksport (`GCODEOUT`)**
  - *Efterspurgt på:* [r/hobbycnc](https://www.reddit.com/r/hobbycnc/) · [r/CNC](https://www.reddit.com/r/CNC/)
  - *Implementering:* `exportDocumentToGcode` ([`src/libs/cam/camOps.ts`](./src/libs/cam/camOps.ts)) — fysisk enhedskonvertering til `G21`/`G20`, `G17 G94`, indre-før-ydre orden, spildside lead-ins og buelængde-holding-tabs på alle passes under `tabZ`.
- [x] **`FR-041` (`P2`) — Snedkeri: Automatisk Skæreliste (*Cut List* / BOM) med åreretning (`CUTLIST`)**
  - *Efterspurgt på:* [r/woodworking](https://www.reddit.com/r/woodworking/)
  - *Implementering:* Åreretnings-roteret OBB `generateWoodworkingCutList` & `cutListToTableEntity` (inkl. CSV-formelsikring) i [`src/libs/niche/nicheOps.ts`](./src/libs/niche/nicheOps.ts).
- [x] **`FR-042` (`P1`) — Arkitektur: Intelligente 2D-vægge & auto-åbninger (`WALLOPENING`) + Rum-areal Tag (`ROOMTAG`)**
  - *Efterspurgt på:* [r/Architects](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/)
  - *Implementering:* `insertSmartWallOpening`, `healSmartWallOpenings`, `createRoomAreaTag` + ægte geometrisk væg-opsplitning (`computeMLineOutlineSegments`) delt på tværs af Canvas2D, SVG og PDF.
- [x] **`FR-043` (`P2`) — Offline delbar HTML Redline Viewer & Import til `TRACE` (`SHAREVIEWER`, `IMPORTREDLINES`)**
  - *Efterspurgt på:* [r/Architects — Rayon/sharing](https://www.reddit.com/r/Architects/) · [r/InteriorDesign](https://www.reddit.com/r/InteriorDesign/) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* `exportShareableRedlineHtml` (restriktiv CSP + eksakt `getScreenCTM().inverse()` CAD-koordinatprojektion) + hardened `importRedlinesToTrace` i [`src/libs/niche/nicheOps.ts`](./src/libs/niche/nicheOps.ts).
- [x] **`FR-044` (`P2`) — El-diagrammer: Smarte ortogonale ledninger (*Netlists*) & auto-nummerering (`WIRECONNECT`, `AUTOWIRENUM`, `WIREREPORT`)**
  - *Efterspurgt på:* [r/ElectricalEngineering](https://www.reddit.com/r/ElectricalEngineering/) · [r/cad](https://www.reddit.com/r/cad/)
  - *Implementering:* `connectBlockPinsWithWire`, `findNearestBlockPin`, `rerouteConnectedWires` (i `MOVE`, `ROTATE`, `SCALE`, `STRETCH`, `MIRROR`, `ALIGN`, `ERASE`), `autoNumberWireNets` og `generateElectricalCrossRefReport`.

---

## 11. Automatisering, Scripting & Praktisk AI

- [x] **`FR-045` (`P1`) — Sandboxed JavaScript Plugin- & Makro-API (`JSRUN` / `JSPLUGIN`)**
  - *Efterspurgt på:* [Hacker News](https://hn.algolia.com/?q=2D+CAD+scripting+LISP) · [QCAD Forum](https://www.qcad.org/rsforum/)
  - *Implementering:* Ren TypeScript AST-fortolker i [`src/libs/scripting/jsPluginRunner.ts`](./src/libs/scripting/jsPluginRunner.ts) — nul `eval`, nul `new Function`, fuld streng-CSP kompatibilitet, hård step-kvote (`maxSteps`) og nul-prototype kapabilitets-API.
- [x] **`FR-046` (`P1`) — Praktiske AI-hjælpere i v2/AI Edition (`PREEXPORTAUDIT`, Markup Assist, NL Batch)**
  - *Efterspurgt på:* [r/AutoCAD — AI features](https://www.reddit.com/r/AutoCAD/search/?q=AI) · [r/MechanicalEngineering](https://www.reddit.com/r/MechanicalEngineering/) · [r/SolidWorks](https://www.reddit.com/r/SolidWorks/)
  - *Implementering:* Fuld kerne-`PREEXPORTAUDIT` i [`src/engine/v4Commands.ts`](./src/engine/v4Commands.ts) (nul AI-afhængighed i v1) + `pre_export_audit`, `nl_batch` og `markup_assist` eksponeret i v2 AI agenten [`src/libs/agent/toolExecutor.ts`](./src/libs/agent/toolExecutor.ts) & [`src/libs/agent/v4AiAssist.ts`](./src/libs/agent/v4AiAssist.ts) (100% tree-shaken ud af ren v1-build).

---

## 12. Eksisterende Kernefordele & Designprincipper (Anti-mønstre at undgå)

- [x] **Offline-first, lokale filer & nul abonnements-tvang (`GPL-3.0-or-later`)** — efterspurgt på tværs af [r/CNC](https://www.reddit.com/r/CNC/), [r/lasercutting](https://www.reddit.com/r/lasercutting/), [r/Architects](https://www.reddit.com/r/Architects/) og [r/AutoCAD](https://www.reddit.com/r/AutoCAD/).
- [x] **Ren, letvægts 2D CAD uden 3D/BIM-bloat** — efterspurgt på [r/AutoCAD](https://www.reddit.com/r/AutoCAD/) og [r/Architects](https://www.reddit.com/r/Architects/).
- [x] **Ingen gimmick "Text-to-CAD" i v1-kernen** — v1 (`npm run build`) holder al AI 100% ude af bundle, mens v2 (`npm run build:ai`) tilbyder kontrollerbare, previewbare produktivitetsværktøjer.
