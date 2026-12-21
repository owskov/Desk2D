import { trFmt, trUi, type AppLanguage } from './i18n';

/** First line of every LIST report in the command history. */
export const LIST_REPORT_HEADER = '--- LIST REPORT ---';
/** Rows of the newest LIST report shown above the command line before the next action. */
export const LIST_PEEK_ROWS = 14;

// Keep the parser's command names and option keywords intact in both UI surfaces.
const instructions = new Map([
  ['Click objects or drag a box. Enter lists, Esc cancels.', 'Klik på objekter eller træk en ramme. Enter viser listen, Esc afbryder.'],
  ['Type reference angle in degrees and press Enter', 'Indtast referencevinklen i grader og tryk Enter'],
  ['Type reference angle in degrees + Enter · Esc cancels', 'Skriv referencevinklen i grader + Enter · Esc afbryder'],
  ['Specify start point:', 'Angiv startpunkt:'],
  ['Specify first point:', 'Angiv første punkt:'],
  ['Specify next point or [Undo]:', 'Angiv næste punkt eller [Undo]:'],
  ['Specify next point or [Close/Undo]:', 'Angiv næste punkt eller [Close/Undo]:'],
  ['Specify point location (Esc to finish):', 'Angiv punktets placering (Esc afslutter):'],
  ['Specify center point or [3P/2P/TTR]:', 'Angiv centrum eller [3P/2P/TTR]:'],
  ['Specify radius or [Diameter]:', 'Angiv radius eller [Diameter]:'],
  ['Specify diameter of circle:', 'Angiv cirklens diameter:'],
  ['Specify first corner point or [Chamfer/Fillet/Rotation]:', 'Angiv første hjørne eller [Chamfer/Fillet/Rotation]:'],
  ['Specify opposite corner or [Dimensions/Rotation]:', 'Angiv modsat hjørne eller [Dimensions/Rotation]:'],
  ['Specify first corner of window or [Extents/All/Window]:', 'Angiv vinduets første hjørne eller [Extents/All/Window]:'],
  ['WINDOW Specify first corner:', 'WINDOW Angiv første hjørne:'],
  ['Specify opposite corner:', 'Angiv modsat hjørne:'],
  ['Specify opposite corner (drag the window larger):', 'Angiv modsat hjørne (gør vinduet større):'],
  ['Click a segment to trim at the nearest intersections or [Boundary] for one cut:', 'Klik på det stykke, der skal fjernes, eller vælg skærekant [Boundary] til næste snit:'],
  ['Click the cutting boundary to use for the next cut:', 'Klik på skærekanten til næste snit:'],
  ['Click the segment to cut against this boundary only (Esc cancels):', 'Klik på det stykke, der skal beskæres ved den valgte kant (Esc afbryder):'],
  ['Click object segment to trim at intersections (Esc/Enter to finish):', 'Klik på det stykke, der skal fjernes ved skæringspunkterne (Esc/Enter afslutter):'],
  ['Specify first extension line origin:', 'Angiv første målepunkt:'],
  ['Specify second extension line origin:', 'Angiv andet målepunkt:'],
  ['Specify dimension line location:', 'Angiv mållinjens placering:'],
]);

export function commandPrompt({ prompt, promptDa }: { prompt: string; promptDa?: string }, lang: AppLanguage): string {
  if (lang === 'en') return prompt;
  if (lang === 'da' && promptDa) return promptDa;
  const start = prompt.indexOf(' ') + 1;
  if (prompt.startsWith('HATCH Pick internal point (')) {
    return prompt.replace('Pick internal point', trUi('Pick internal point', lang));
  }
  const translated = trUi(prompt.slice(start), lang);
  if (translated !== prompt.slice(start) || lang !== 'da') return prompt.slice(0, start) + translated;
  const instruction = instructions.get(prompt.slice(start));
  if (instruction) return prompt.slice(0, start) + instruction;
  const picked = /^(\d+) object\(s\) selected — click more or press Enter:$/.exec(prompt.slice(start));
  const more = /^\((\d+) selected\) Click more objects or press Enter to continue:$/.exec(prompt.slice(start));
  if (more) return `${prompt.slice(0, start)}(${more[1]} valgt) Klik på flere objekter, eller tryk Enter for at fortsætte:`;
  if (picked) return `${prompt.slice(0, start)}${picked[1]} ${picked[1] === '1' ? 'objekt' : 'objekter'} valgt — klik på flere, eller tryk Enter:`;
  if (prompt.startsWith('TEXT ')) return prompt
    .replace('Specify start point', 'Angiv startpunkt')
    .replace('Specify center point', 'Angiv centrum')
    .replace('(Height=', '(Højde=')
    .replace(' or [Height', ' eller [Height');
  if (!prompt.startsWith('OFFSET ')) return prompt;
  return prompt
    .replace(/^OFFSET Specify distance <([^>]+)> or click object/, 'OFFSET Angiv afstand <$1> eller klik på objektet')
    .replace(/^OFFSET \(Dist=([^)]+)\) (Select object or enter distance|Select object to offset|Select next object to offset or type new distance) ·/, 'OFFSET ($1) Vælg objekt eller angiv afstand ·')
    .replace('Layer: Current', 'Lag: Aktivt lag')
    .replace('Layer: Source', 'Lag: Kildelag')
    .replace(/^OFFSET Specify offset distance <([^>]+)> or click object to offset:$/, 'OFFSET Angiv afstand <$1> eller klik på objektet:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Click side to offset:$/, 'OFFSET ($1) Klik på den ønskede side:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Select object to offset:$/, 'OFFSET ($1) Vælg objekt:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Select next object to offset or type new distance:$/, 'OFFSET ($1) Vælg næste objekt eller angiv en ny afstand:');
}

const messages = new Map([
  ['DWGCOMPARE: Opened DWG Compare.', 'DWGCOMPARE: DWG-sammenligning åbnet.'],
  ['DWGCOMPARE: Cleared comparison overlay.', 'DWGCOMPARE: Sammenligningen er fjernet fra tegningen.'],
  ['DWGCOMPARE: Exported the list of changes as CSV.', 'DWGCOMPARE: Listen over ændringer er eksporteret som CSV.'],
  ['DWGCOMPARE: Copy was not applied. Run Compare again to refresh the result.', 'DWGCOMPARE: Kopien blev ikke udført. Kør Sammenlign igen for at opdatere resultatet.'],
  ['DWGCOMPARE: Move matching incomplete. Run Compare again with fewer objects.', 'DWGCOMPARE: Søgningen efter flyttede objekter blev ikke færdig. Kør Sammenlign igen med færre objekter.'],
  ['LIST: No object here. Drag a box or type W for two corners.', 'LIST: Intet objekt her. Træk en ramme eller skriv W for at vælge to hjørner.'],
  ['LIST: Select at least one object. Esc cancels.', 'LIST: Vælg mindst ét objekt. Esc afbryder.'],
  ['ROTATE: Type the reference angle in degrees and press Enter.', 'ROTATE: Indtast referencevinklen i grader og tryk Enter.'],
  ['Nothing to undo.', 'Intet at fortryde.'],
  ['Nothing to redo.', 'Intet at gentage.'],
  ['POLYGON: Enter a whole number of sides from 3 to 128.', 'POLYGON: Angiv antal sider som et helt tal fra 3 til 128.'],
  ['POLYGON: Specify an endpoint of the edge.', 'POLYGON: Angiv et endepunkt på kanten.'],
  ['POLYGON: Specify a positive radius or a point.', 'POLYGON: Angiv en positiv radius eller et punkt.'],
  ['POLYGON: Click the center, enter coordinates or choose Edge [E].', 'POLYGON: Klik på centrum, angiv koordinater eller vælg kant [E].'],
  ['PLINE: Place at least 3 points to close the polyline.', 'PLINE: Sæt mindst 3 punkter for at lukke polylinjen.'],
  ['PLINE: Click a point or enter coordinates, e.g. 10,20.', 'PLINE: Klik på et punkt eller skriv koordinater, fx 10,20.'],
  ['All polyline segments already undone.', 'Alle polylinjens segmenter er allerede fortrudt.'],
  ['POLYGON: Edge length must be > 0.', 'POLYGON: Kantens længde skal være større end 0.'],
  ['Radius must be > 0.', 'Radius skal være større end 0.'],
  ['*Cancel*', '*Annulleret*'],
  ['Zoomed to window.', 'Zoomet til vindue.'],
  ['Zoomed to Extents.', 'Zoomet til tegningens udstrækning.'],
  ['Zoomed to drawing extents.', 'Zoomet til tegningens udstrækning.'],
  ['TRIM: Trimmed object.', 'TRIM: Objekt beskåret.'],
  ['TRIM: Object is on a locked layer.', 'TRIM: Objektet ligger på et låst lag.'],
  ['TRIM: No cutting intersections found on clicked entity.', 'TRIM: Det valgte objekt har ingen skæringspunkter at beskære ved.'],
  ['Settings: Preview / Experimental Features ENABLED.', 'Indstillinger: Eksperimentelle funktioner er slået til.'],
  ['Settings: Preview / Experimental Features DISABLED.', 'Indstillinger: Eksperimentelle funktioner er slået fra.'],
]);

// Translate only known application messages. Never substitute words in user commands or filenames.
export function commandHistoryLine(line: string, lang: AppLanguage): string {
  if (lang === 'en') return line;
  const rectangle = /^RECTANG created \((.+)\)\.$/.exec(line);
  if (rectangle) return trFmt('RECTANG created ({size}).', { size: rectangle[1] }, lang);
  const layer = /^Created layer "(.+)"\.$/.exec(line);
  if (layer) return trFmt('Created layer "{name}".', { name: layer[1] }, lang);
  if (line === '*Cancel*' || line === 'Settings: Preview / Experimental Features ENABLED.' ||
      line === 'Settings: Preview / Experimental Features DISABLED (showing verified Core 2D Drafting UI only).') {
    return trUi(line, lang);
  }
  if (lang === 'da') return danishHistoryLine(line);
  const dim = /^(DIMLINEAR|DIMALIGNED) created( \(associative\))?\.$/.exec(line);
  if (dim) return trFmt(dim[2] ? '{cmd} created (associative).' : '{cmd} created.', { cmd: dim[1] }, lang);
  if (line === 'Nothing to undo.' || line === 'Nothing to redo.' || line === 'Zoomed to Extents.') return trUi(line, lang);
  return line;
}

// DXF export simplification notes (writer.ts summarizeDxfExportSimplifications), shown after Batch export.
const exportNotes = new Map([
  ['leaders exported as polyline + solid arrowhead + text', 'ledere gemt som polylinje + udfyldt pilespids + tekst'],
  ['tables exported as grid lines + text', 'tabeller gemt som gitterlinjer + tekst'],
  ['MLINEs exported as parallel lines', 'MLINE gemt som parallelle linjer'],
  ['MLINE wall openings kept as fixed geometry', 'åbninger i MLINE-vægge bevaret som fast geometri'],
  ['WIPEOUTs exported as boundary polylines', 'WIPEOUT gemt som afgrænsende polylinjer'],
  ['raster IMAGEs exported as boundary frames', 'rasterbilleder (IMAGE) gemt som rammer'],
  ['gradients/regions exported as solid hatch + outline', 'gradienter/regioner gemt som udfyldt skravering + kontur'],
  ['ARCTEXT exploded to per-glyph TEXT', 'ARCTEXT opdelt i TEXT pr. tegn'],
  ['arc-length/jogged dimensions exported as primitives', 'buelængde- og knækmål gemt som enkeltelementer'],
]);

// LIST report rows (entityOps.ts formatEntityListReport). Only the fixed labels change;
// layer names, block names and text values stay exactly as in the drawing.
function danishListLine(line: string): string {
  if (line === LIST_REPORT_HEADER) return '--- LIST-RAPPORT ---';
  const head = /^ {2}(\S+) {2}id=(\S+) {2}Layer="(.*)" {2}Color=(\S+) {2}Linetype=(\S+)$/.exec(line);
  if (head) return `  ${head[1]}  id=${head[2]}  Lag="${head[3]}"  Farve=${head[4]}  Linjetype=${head[5]}`;
  if (!line.startsWith('    ')) return line;
  const row = line.slice(4);
  let m = /^From \(([^)]+)\) to \(([^)]+)\)$/.exec(row);
  if (m) return `    Fra (${m[1]}) til (${m[2]})`;
  m = /^Length=(\S+) {2}Angle=(\S+) {2}dX=(\S+) {2}dY=(\S+)$/.exec(row);
  if (m) return `    Længde=${m[1]}  Vinkel=${m[2]}  dX=${m[3]}  dY=${m[4]}`;
  m = /^Center \(([^)]+)\) {2}R=(\S+) {2}Ø=(\S+)$/.exec(row);
  if (m) return `    Centrum (${m[1]})  R=${m[2]}  Ø=${m[3]}`;
  m = /^Circumference=(\S+) {2}Area=(\S+)$/.exec(row);
  if (m) return `    Omkreds=${m[1]}  Areal=${m[2]}`;
  m = /^Center \(([^)]+)\) {2}R=(\S+) {2}ArcLen=(\S+) {2}Sweep=(\S+)$/.exec(row);
  if (m) return `    Centrum (${m[1]})  R=${m[2]}  Buelængde=${m[3]}  Vinkel=${m[4]}`;
  m = /^Vertices=(\d+) {2}Closed=(true|false) {2}Length=(\S+)(?: {2}Area=(\S+))?$/.exec(row);
  if (m) return `    Punkter=${m[1]}  Lukket=${m[2] === 'true' ? 'ja' : 'nej'}  Længde=${m[3]}${m[4] ? `  Areal=${m[4]}` : ''}`;
  m = /^At \(([^)]+)\) {2}Height=(\S+) {2}(".*")$/.exec(row);
  if (m) return `    Ved (${m[1]})  Højde=${m[2]}  ${m[3]}`;
  m = /^Block="(.*)" {2}At \(([^)]+)\) {2}Scale=\(([^)]+)\) {2}Rot=(\S+)$/.exec(row);
  if (m) return `    Blok="${m[1]}"  Ved (${m[2]})  Skala=(${m[3]})  Rotation=${m[4]}`;
  m = /^DimType=(\S+) {2}Measured=(\S+)( {2}Override=".*")?$/.exec(row);
  if (m) return `    Måltype=${m[1]}  Målt=${m[2]}${m[3] ? m[3].replace('  Override=', '  Erstatningstekst=') : ''}`;
  m = /^Area=(\S+)$/.exec(row);
  if (m) return `    Areal=${m[1]}`;
  return line;
}

const objects = (n: string) => `${n} ${n === '1' ? 'objekt' : 'objekter'}`;

/** Danish save, download and export results. File names stay as written. */
function danishSaveLine(line: string): string | undefined {
  let m = /^Download started for (“.+”|".+")\.$/.exec(line);
  if (m) return `Download af ${m[1]} er startet.`;
  m = /^(Saved|Exported) (ASCII DXF|binary DWG) (".+") \((?:(AC1015), (\d+) bytes, )?(\d+) entities, (\d+) layers\)\.$/.exec(line);
  if (m) {
    const kind = m[2] === 'binary DWG' ? 'binær DWG' : m[2];
    const size = m[4] ? `${m[4]}, ${m[5]} byte, ` : '';
    return `${m[1] === 'Saved' ? 'Gemte' : 'Eksporterede'} ${kind} ${m[3]} (${size}${objects(m[6])}, ${m[7]} lag).`;
  }
  m = /^Saved project (".+")\.$/.exec(line);
  if (m) return `Gemte projektet ${m[1]}.`;
  m = /^SAVEAS: (Saved|Download started for) (".+") \((\d+) bytes\)\.$/.exec(line);
  if (m) return m[1] === 'Saved' ? `SAVEAS: Gemte ${m[2]} (${m[3]} byte).` : `SAVEAS: Download af ${m[2]} er startet (${m[3]} byte).`;
  m = /^SAVEALL: (Saved|Download started for) (.+)$/.exec(line);
  if (m) return m[1] === 'Saved' ? `SAVEALL: Gemte ${m[2]}` : `SAVEALL: Download startet: ${m[2]}`;
  m = /^Exported (".+")(?: \((\d+) bytes\))?\.$/.exec(line);
  if (m) return `Eksporterede ${m[1]}${m[2] ? ` (${m[2]} byte)` : ''}.`;
  return undefined;
}

export function danishHistoryLine(line: string): string {
  const message = messages.get(line);
  if (message) return message;
  if (line === LIST_REPORT_HEADER || line.startsWith('  ')) return danishListLine(line);
  const all = /^(\w+): Selected all (\d+) unlocked visible object\(s\)\. Press Enter to continue\.$/.exec(line);
  if (all) return `${all[1]}: Valgte alle ${all[2]} ulåste, synlige ${all[2] === '1' ? 'objekt' : 'objekter'}. Tryk Enter for at fortsætte.`;
  const compared = /^DWGCOMPARE: (".*") \((newer|older)\) compared with (".*"): (?:(\d+) removed, (\d+) added, (\d+) moved, (\d+) unchanged\.|(Move matching incomplete\. Run Compare again with fewer objects\.))$/.exec(line);
  if (compared) {
    const outcome = compared[8]
      ? 'Søgningen efter flyttede objekter blev ikke færdig. Kør Sammenlign igen med færre objekter.'
      : `${compared[4]} fjernet, ${compared[5]} tilføjet, ${compared[6]} flyttet, ${compared[7]} uændret.`;
    return `DWGCOMPARE: ${compared[1]} (${compared[2] === 'newer' ? 'nyere' : 'ældre'}) sammenlignet med ${compared[3]}: ${outcome}`;
  }
  const copied = /^DWGCOMPARE: Copied (\d+) object\(s\) from (".*") \(skipped (\d+) duplicate\(s\), (\d+) zero-length\)\. Ctrl\+Z undoes\.$/.exec(line);
  if (copied) return `DWGCOMPARE: Kopierede ${objects(copied[1])} fra ${copied[2]} (sprang ${copied[3]} dubletter og ${copied[4]} med længden nul over). Ctrl+Z fortryder.`;
  const cancelled = /^Save cancelled (\(".+"\))\.$/.exec(line);
  if (cancelled) return `Gemning annulleret ${cancelled[1]}.`;
  const saved = danishSaveLine(line);
  if (saved) return saved;
  const exported = /^(BATCHEXPORT|EXPORTALLPDF): Exported (\d+) (drawing|sheet)\(s\) to (".+") \((\d+) bytes\)\.$/.exec(line);
  if (exported) {
    const unit = exported[3] === 'sheet' ? 'ark' : exported[2] === '1' ? 'tegning' : 'tegninger';
    return `${exported[1]}: Eksporterede ${exported[2]} ${unit} til ${exported[4]} (${exported[5]} byte).`;
  }
  if (line === 'BATCHEXPORT: Select at least one open drawing to export.') return 'BATCHEXPORT: Vælg mindst én åben tegning at eksportere.';
  const notice = /^Batch export notice: ([^:]+): (.+)\.$/.exec(line);
  if (notice) {
    const notes = notice[2].split('; ').map(n => exportNotes.get(n) ?? n).join('; ');
    return `Batch-eksport, bemærk: ${notice[1]}: ${notes}.`;
  }
  if (line.startsWith('Unknown command "')) return line.replace(/^Unknown command (".*")\. Type HELP for all (?:155\+ )?commands\.$/,
    'Ukendt kommando $1. Skriv HELP for at se alle kommandoer.');
  if (line.startsWith('Opened "')) return line.replace(/^Opened (".+") \((\d+) entities, (\d+) layers\)(.*)\.$/,
    (_, file, count, layers, details) => `Åbnede ${file} (${count} ${count === '1' ? 'objekt' : 'objekter'}, ${layers} lag i filen)${details}.`);
  if (/^AI Assistant updated drawing \([^)]+\)\.$/.test(line)) return 'AI-assistenten opdaterede tegningen.';
  if (/^(RECTANG|CIRCLE) created \(.+\)\.$/.test(line)) return line.replace(' created ', ' oprettet ');
  if (line.startsWith('PLINE ')) return line
    .replace(/^PLINE created \((\d+) vertices\)\.$/, 'PLINE oprettet ($1 punkter).')
    .replace(/^PLINE closed \((\d+) vertices\)\.$/, 'PLINE lukket ($1 punkter).');
  if (line.startsWith('POLYGON ')) return line
    .replace(/^POLYGON created \((\d+) sides, R=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, R=$2).')
    .replace(/^POLYGON \(Edge\) created \((\d+) sides, edge=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, kantlængde $2).');
  if (line.startsWith('OFFSET: ')) return line.replace(/^OFFSET: Created offset copy at distance (.+)\.$/, 'OFFSET: Parallel kopi oprettet med afstanden $1.');
  if (line.startsWith('NEW: ')) return line.replace(/^NEW: Opened blank (\w+) drawing (".+" \([^)]+\))\.$/, 'NEW: Åbnede en tom $1-tegning $2.');
  if (line.startsWith('DIM')) return line.replace(/^(DIMLINEAR|DIMALIGNED) created( \(associative\))?\.$/,
    (_, name, linked) => name + (linked ? ' oprettet (associativt).' : ' oprettet.'));
  if (line.startsWith('Desk2D v')) return line.replace(/^(Desk2D v\S+) — Strictly 2D CAD Studio: .+$/, '$1 — 2D CAD med lag, blokke, målsætning og præcisionstegning.');
  if (line.startsWith('Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command')) {
    return 'Slip en tegning eller et billede her, skriv en CAD-kommando, tryk F1 for hjælp eller åbn Indstillinger (OPTIONS).';
  }
  return line;
}
