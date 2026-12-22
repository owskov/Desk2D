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
  if (lang === 'da' && prompt === 'BOUNDARY Pick internal point inside any enclosed region of lines/arcs/polylines:') {
    return 'BOUNDARY Klik inde i et lukket område af linjer, buer eller polylinjer:';
  }
  // These pick instructions include the command prefix in the translation key.
  if (prompt.startsWith('ARRAY: ') || prompt.startsWith('ARRAYPATH: ')) return trUi(prompt, lang);
  if (lang === 'da' && prompt.startsWith('ARRAY')) {
    if (prompt === 'ARRAY Select objects (click to pick, Enter when done):') return 'ARRAY Vælg objekter med klik. Afslut med Enter.';
    if (prompt === 'ARRAYEDIT: Click any object of an array made with Array:') return 'ARRAYEDIT: Klik på et objekt i mønstret.';
    return prompt
      .replace(/^ARRAY \((\d+) selected\) Click more objects or press Enter to continue:$/, 'ARRAY ($1 valgt) Vælg flere eller tryk Enter.')
      .replace(/^ARRAY (\d+) object\(s\) selected — click more or press Enter:$/, 'ARRAY ($1 valgt) Vælg flere eller tryk Enter.');
  }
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
  ['MVIEW: This drawing has no sheets yet — opened Sheets & Viewports so you can add one first.', 'MVIEW: Tegningen har ingen ark. Tilføj først et ark i den åbne dialog Ark og visningsvinduer.'],
  ['MVIEW: The sheet no longer exists.', 'MVIEW: Arket findes ikke længere.'],
  ['MVIEW: That rectangle is smaller than 5 mm — click the first corner again.', 'MVIEW: Begge sider skal være mindst 5 mm. Klik på det første hjørne igen.'],
  ['MVIEW: Opened Sheets & Viewports.', 'MVIEW: Åbnede Ark og visningsvinduer.'],
  ['MVIEW: Frame overlaps the title block. Undo or edit its position in Sheets.', 'MVIEW: Rammen overlapper tegningshovedet. Fortryd eller ret placeringen under Ark.'],
  ['MVIEW: Frames overlap. Undo or edit their positions in Sheets.', 'MVIEW: Rammerne overlapper. Fortryd eller ret placeringen under Ark.'],
  ['MVIEW: Placement ended on tab selection. Existing viewports are unchanged.', 'MVIEW: Placering afsluttet ved valg af fane. Eksisterende visningsvinduer er uændrede.'],
  ['MVIEW: No viewports to arrange yet — click two corners on the sheet first.', 'MVIEW: Der er ingen visningsvinduer at arrangere. Klik først på to hjørner på arket.'],
  ['MVIEW: All viewports are locked — unlock one in Sheets › Viewports to arrange it.', 'MVIEW: Alle visningsvinduer er låst. Lås et op under Ark og visningsvinduer for at arrangere det.'],
  ['MVIEW: All viewports on this sheet are locked — unlock one to arrange it.', 'MVIEW: Alle visningsvinduer på arket er låst. Lås et op for at arrangere det.'],
  ['MVIEW: No room to arrange around the locked viewports — unlock or move them first.', 'MVIEW: Der er ikke plads omkring de låste visningsvinduer. Lås dem op eller flyt dem først.'],
  ['MVIEW: Click on the sheet, type x,y in sheet mm, a scale (FIT / 50 / 1:100), ARRANGE or DONE.', 'MVIEW: Klik på arket, eller skriv x,y i mm på arket, en målestok (FIT / 50 / 1:100), ARRANGE eller DONE.'],
  ['MVIEW cancelled — no viewport placed, back to Model Space.', 'MVIEW afbrudt. Intet visningsvindue placeret. Tilbage i modelrum.'],
  ['MVIEW cancelled — no viewport placed, back to the previous sheet.', 'MVIEW afbrudt. Intet visningsvindue placeret. Tilbage på det forrige ark.'],
  ['ARRAY: Cancelled (select at least 1 object).', 'ARRAY: Annulleret (vælg mindst 1 objekt).'],
  ['ARRAY: No object at click point. Click object or press Enter when done.', 'ARRAY: Intet objekt her. Klik på et objekt eller afslut med Enter.'],
  ['ARRAY: Object is on a locked layer.', 'ARRAY: Objektet ligger på et låst lag.'],
  ['ARRAYEDIT: Click a member of the array — it opens in the Array dialog for editing.', 'ARRAYEDIT: Klik på et objekt i mønstret for at redigere det.'],
  ['ARRAYEDIT: Edit rows, columns, spacing or count in the Array dialog, then click Update Array.', 'ARRAYEDIT: Ret rækker, kolonner, afstand eller antal, og klik på Opdatér mønster.'],
  ['ARRAYEDIT: That object is not part of an array made with Array — click an array member.', 'ARRAYEDIT: Objektet er ikke en del af et mønster. Klik på et objekt i et mønster.'],
  ['ARRAYEDIT: The array no longer exists.', 'ARRAYEDIT: Mønstret findes ikke længere.'],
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
  const undoArray = arrayUndoHistoryLine(line, lang);
  if (undoArray) return undoArray;
  if (lang === 'da') return danishHistoryLine(line);
  const dim = /^(DIMLINEAR|DIMALIGNED) created( \(associative\))?\.$/.exec(line);
  if (dim) return trFmt(dim[2] ? '{cmd} created (associative).' : '{cmd} created.', { cmd: dim[1] }, lang);
  if (line === 'Nothing to undo.' || line === 'Nothing to redo.' || line === 'Zoomed to Extents.') return trUi(line, lang);
  return line;
}

// "UNDO: <label>" for the Array undo labels set in App.tsx. The command word stays; the label is translated.
function arrayUndoHistoryLine(line: string, lang: AppLanguage): string | null {
  if (!line.startsWith('UNDO: ')) return null;
  const label = line.slice('UNDO: '.length);
  let m: RegExpExecArray | null;
  let text: string | null = null;
  if ((m = /^Polar Array \((\d+) items\)$/.exec(label))) text = trFmt('Polar Array ({count} items)', { count: m[1] }, lang);
  else if ((m = /^Edit Array \((\d+) items\)$/.exec(label))) text = trFmt('Edit Array ({count} items)', { count: m[1] }, lang);
  else if ((m = /^Rectangular Array \((\d+)×(\d+)\)$/.exec(label))) text = trFmt('Rectangular Array ({rows}×{cols})', { rows: m[1], cols: m[2] }, lang);
  else if (label === 'Path Array (1 copy)') text = trUi('Path Array (1 copy)', lang);
  else if ((m = /^Path Array \((\d+) copies\)$/.exec(label))) text = trFmt('Path Array ({count} copies)', { count: m[1] }, lang);
  return text === null ? null : 'UNDO: ' + text;
}

function danishMviewLine(line: string): string {
  const scale = (value: string) => value === 'Fit' ? 'Tilpas' : value;
  const windows = (count: string) => count === '1' ? 'visningsvindue' : 'visningsvinduer';
  const start = /^MVIEW: (?:Switched to sheet (".*")\. )?Click two corners on the sheet to place a viewport \(snaps to margins, title block & other viewports\)\. Esc\/Enter when done\.$/.exec(line);
  if (start) return 'MVIEW: ' + (start[1] ? 'Skiftede til arket ' + start[1] + '. ' : '') +
    'Klik på to hjørner for at placere et visningsvindue. Der snappes til margener, tegningshoved og andre visningsvinduer. Afslut med Esc/Enter.';
  const added = /^MVIEW: Added viewport (\d+) on (".*") \((.+) mm at (.+) · (.+)\)\. Click the next corner, or Esc\/Enter to finish\.$/.exec(line);
  if (added) return 'MVIEW: Visningsvindue ' + added[1] + ' placeret på ' + added[2] + ' (' + added[3] +
    ' mm ved ' + added[4] + ' · ' + scale(added[5]) + '). Klik på næste hjørne, eller afslut med Esc/Enter.';
  const done = /^MVIEW: Done \((\d+) viewports? placed(, viewports arranged)? on (".*")\)\.$/.exec(line);
  if (done) return 'MVIEW: Afsluttet. ' + done[1] + ' ' + windows(done[1]) + ' placeret på ' + done[3] + '.' +
    (done[2] ? ' Visningsvinduerne er arrangeret.' : '');
  const arranged = /^MVIEW: Arranged (\d+) viewport\(s\) to fill the drawing area of (".*")(?: \((?:(\d+) locked viewport\(s\) left in place|locked viewports stay in place)\))?\.$/.exec(line);
  if (arranged) return 'MVIEW: Arrangerede ' + arranged[1] + ' ' + windows(arranged[1]) + ' i tegningsfeltet på ' + arranged[2] + '.' +
    (arranged[3] ? ' Antal låste visningsvinduer uden ændring: ' + arranged[3] + '.' :
      line.endsWith('(locked viewports stay in place).') ? ' Låste visningsvinduer blev ikke flyttet.' : '');
  return line
    .replace(/^MVIEW: Switch back to sheet (".*") to place viewports \(or press Esc\)\.$/, 'MVIEW: Skift tilbage til arket $1 for at placere visningsvinduer, eller tryk Esc.')
    .replace(/^MVIEW: No room to arrange around the (\d+) locked viewport\(s\) — unlock them in Sheets › Viewports or move them first\.$/, 'MVIEW: Ikke nok plads. Lås de låste visningsvinduer ($1) op under Ark og visningsvinduer, eller flyt dem først.')
    .replace(/^MVIEW: New viewports will use scale (.+)\.$/, (_, value) => 'MVIEW: Målestok for nye visningsvinduer er ' + scale(value) + '.');
}

export function danishHistoryLine(line: string): string {
  const message = messages.get(line);
  if (message) return message;
  const boundary = /^BOUNDARY: No enclosed region found at click point\.(?: Open gap near (\(-?\d+\.\d{2}, -?\d+\.\d{2}\))\.)?$/.exec(line);
  if (boundary) {
    const hint = boundary[1] ? ' Åbning nær ' + boundary[1] + '.' : '';
    return 'BOUNDARY: Intet lukket område ved klikpunktet.' + hint;
  }
  const createdBoundary = /^BOUNDARY: Created closed polyline boundary \(([3-9]|[1-9]\d+) vertices(, gap-bridged)?\)\.$/.exec(line);
  if (createdBoundary) {
    const bridge = createdBoundary[2] ? ' Åbningen er lukket i den nye kontur.' : '';
    return `BOUNDARY: Lukket polylinje med ${createdBoundary[1]} punkter oprettet.${bridge}`;
  }
  if (line.startsWith('MVIEW: ')) return danishMviewLine(line);
  if (line.startsWith('Download started for “')) return line.replace('Download started for “', 'Download startet for “');
  if (line.startsWith('ARRAY')) return line
    .replace(/^ARRAY: (\d+) object\(s\) selected\.$/, 'ARRAY: $1 valgt.')
    .replace(/^ARRAY: Polar center set to \(([^)]+)\)\.$/, 'ARRAY: Centrum for polært mønster sat til ($1).')
    .replace(/^ARRAY \(Polar\): Created (\d+) associative copies \((\d+) total items over ([-\d.]+)°\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
      (_, copies, count, angle) => `ARRAY (Polar): Oprettet ${copies} ${copies === '1' ? 'tilknyttet kopi' : 'tilknyttede kopier'} (${count} elementer over ${angle}°). Redigér med ARRAYEDIT (AE).`)
    .replace(/^ARRAY \(Rectangular\): Created (\d+) associative copies \((\d+×\d+)\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
      'ARRAY (Rektangulær): Tilknyttede kopier oprettet: $1 ($2). Redigér med ARRAYEDIT (AE).')
    .replace(/^ARRAYEDIT: Updated the array \((\d+) items\)\.$/, 'ARRAYEDIT: Mønstret er opdateret ($1 elementer).')
    .replace(/^ARRAYEDIT: This array was moved after it was made — the dialog uses its real center ([-\d.]+, [-\d.]+)\.$/,
      'ARRAYEDIT: Mønstret er flyttet. Panelet bruger det aktuelle centrum ($1).');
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
