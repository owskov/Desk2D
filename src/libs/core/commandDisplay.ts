import { trFmt, trUi, type AppLanguage } from './i18n';

// Keep the parser's command names and option keywords intact in both UI surfaces.
const instructions = new Map([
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

export function danishHistoryLine(line: string): string {
  const message = messages.get(line);
  if (message) return message;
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
  if (line.startsWith('PDFCLIP') || line.endsWith(' for PDFCLIP.')) return danishPdfClipLine(line);
  if (line.startsWith('Desk2D v')) return line.replace(/^(Desk2D v\S+) — Strictly 2D CAD Studio: .+$/, '$1 — 2D CAD med lag, blokke, målsætning og præcisionstegning.');
  if (line.startsWith('Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command')) {
    return 'Slip en tegning eller et billede her, skriv en CAD-kommando, tryk F1 for hjælp eller åbn Indstillinger (OPTIONS).';
  }
  return line;
}

const pdfClipMessages = new Map([
  ['PDFCLIP: Make a PDF underlay visible and unlock or thaw its layer, then try again.', 'PDFCLIP: Gør et PDF-underlag synligt, og lås eller tø dets lag op. Prøv derefter igen.'],
  ['PDFCLIP: No PDF underlay in this drawing. Attach one with PDFATTACH.', 'PDFCLIP: Tegningen har intet PDF-underlag. Vedhæft et med PDFATTACH.'],
  ['PDFCLIP: No selectable PDF underlay there. Click on or inside a PDF underlay.', 'PDFCLIP: Her er intet PDF-underlag, der kan vælges. Klik på eller inden i et PDF-underlag.'],
  ['PDFCLIP: That PDF underlay is on a locked layer. Unlock the layer, then click it again.', 'PDFCLIP: Dette PDF-underlag ligger på et låst lag. Lås laget op, og klik derefter på det igen.'],
  ['PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel.', 'PDFCLIP: Klik på et PDF-underlag i tegningen, eller tryk Esc for at afbryde.'],
  ['PDFCLIP: Missing target PDF underlay.', 'PDFCLIP: PDF-underlaget mangler.'],
  ['PDFCLIP: Applied rectangular clipping boundary to PDF underlay.', 'PDFCLIP: Rektangulær afskæring anvendt på PDF-underlaget.'],
  ['PDFCLIP: Target PDF underlay no longer exists.', 'PDFCLIP: PDF-underlaget findes ikke længere.'],
]);

// PDF names and the typed text stay as written; only the surrounding message is translated.
function danishPdfClipLine(line: string): string {
  const fixed = pdfClipMessages.get(line);
  if (fixed) return fixed;
  const rules: Array<[RegExp, string]> = [
    [/^PDFCLIP: Pick 2 corners to clip (".*"), type OFF to remove clip, NEXT\/PREV, or PAGE <n> \(1\.\.(\d+)\)\.$/, 'PDFCLIP: Klik 2 hjørner for at afskære $1, skriv OFF for at fjerne afskæringen, NEXT/PREV eller PAGE <n> (1..$2).'],
    [/^PDFCLIP: (".*") is already on page (\d+)\/(\d+)\.$/, 'PDFCLIP: $1 viser allerede side $2/$3.'],
    [/^PDFCLIP: Switched (".*") to page (\d+)\/(\d+)\.$/, 'PDFCLIP: $1 viser nu side $2/$3.'],
    [/^PDFCLIP: (".*") has no clipping boundary\.$/, 'PDFCLIP: $1 har ingen afskæring.'],
    [/^PDFCLIP: Removed clipping boundary from (".*")\.$/, 'PDFCLIP: Afskæringen er fjernet fra $1.'],
    [/^PDFCLIP: Page number out of range \(valid: 1–(\d+)\)\.$/, 'PDFCLIP: Sidenummeret findes ikke (gyldigt: 1–$1).'],
    [/^Invalid input (".*") for PDFCLIP\.$/, 'Ugyldigt input $1 til PDFCLIP.'],
  ];
  for (const [pattern, danish] of rules) if (pattern.test(line)) return line.replace(pattern, danish);
  return line;
}
