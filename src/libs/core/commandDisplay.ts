import { trFmt, trUi, type AppLanguage } from './i18n';

// Keep the parser's command names and option keywords intact in both UI surfaces.
const instructions = new Map([
  ['Type reference angle in degrees and press Enter', 'Indtast referencevinklen i grader og tryk Enter'],
  ['Type reference angle in degrees + Enter · Esc cancels', 'Skriv referencevinklen i grader + Enter · Esc afbryder'],
  ['Specify start point:', 'Angiv startpunkt:'],
  ['Specify first point:', 'Angiv første punkt:'],
  ['Specify base point:', 'Angiv basispunkt:'],
  ['Specify destination point (click multiple or Esc to finish):', 'Angiv målpunkt (klik flere gange, eller afslut med Esc):'],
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

// Turkish and Simplified Chinese show FILLET and TEXT instructions with their live values (#217).
// Numbers outside [options] become {v0}, {v1}… in the locale key. Command names, option keywords
// and user text are copied unchanged into the translated template.
const LIVE_LANGUAGES: ReadonlySet<AppLanguage> = new Set<AppLanguage>(['tr', 'zh']);
const LIVE_NUMBER = /-?\d+(?:\.\d+)?/g;

function lookupLive(key: string, lang: AppLanguage, ctx: 'prompt' | 'log'): string | null {
  const hit = trUi(key, lang, ctx);
  return hit === key ? null : hit;
}

function fillLive(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

export function liveCommandText(text: string, lang: AppLanguage, ctx: 'prompt' | 'log'): string | null {
  if (!LIVE_LANGUAGES.has(lang)) return null;
  const invalid = ctx === 'log' ? /^Invalid input (".*") for (FILLET|TEXT)\.$/s.exec(text) : null;
  if (invalid) {
    const template = lookupLive('Invalid input {input} for {cmd}.', lang, ctx);
    return template && fillLive(template, { input: invalid[1], cmd: invalid[2] });
  }
  if (!/^(?:FILLET|TEXT)\b/.test(text)) return null;
  const exact = lookupLive(text, lang, ctx);
  if (exact) return exact;
  const created = ctx === 'log' ? /^TEXT created: (".*")( \[.*\])?\.$/s.exec(text) : null;
  if (created) {
    const template = lookupLive(created[2] ? 'TEXT created: {text} {style}.' : 'TEXT created: {text}.', lang, ctx);
    return template && fillLive(template, { text: created[1], style: created[2]?.trim() ?? '' });
  }
  const values: Record<string, string> = {};
  let count = 0;
  const key = text.split(/(\[[^\]]*\])/).map((part, i) => i % 2 ? part : part.replace(LIVE_NUMBER, (value) => {
    values[`v${count}`] = value;
    return `{v${count++}}`;
  })).join('');
  if (!count) return null;
  const template = lookupLive(key, lang, ctx);
  return template && fillLive(template, values);
}

/** Option chip label. A command-specific `option:CMD::` entry wins, e.g. TEXT Center means aligned text, not an arc centre. */
export function commandOptionLabel(label: string, command: string, lang: AppLanguage): string {
  const own = `option:${command}::${label}`;
  const hit = trUi(own, lang);
  return hit === own ? trUi(label, lang, 'option') : hit;
}

export function commandPrompt({ prompt, promptDa }: { prompt: string; promptDa?: string }, lang: AppLanguage): string {
  if (lang === 'en') return prompt;
  if (lang === 'da' && promptDa) return promptDa;
  if (lang === 'da' && prompt === 'BOUNDARY Pick internal point inside any enclosed region of lines/arcs/polylines:') {
    return 'BOUNDARY Klik inde i et lukket område af linjer, buer eller polylinjer:';
  }
  if (lang === 'da' && prompt.startsWith('PLACEBLOCK')) return prompt
    .replace(/^PLACEBLOCK (".*") \((?:(\d+) placed · )?scale (.+), rot (.+°)\) — Click to place · R rotate 90° · F flip · Esc\/Enter done:$/,
      (_, name, count, scale, angle) => `PLACEBLOCK ${name} (${count ? `${count} placeret · ` : ''}skala ${scale}, vinkel ${angle}) — Klik for at placere · R drejer 90° · F spejler · Esc/Enter afslutter:`)
    .replace(/^PLACEBLOCK: Enter rotation angle in degrees </, 'PLACEBLOCK: Angiv drejevinkel i grader <')
    .replace(/^PLACEBLOCK: Enter uniform scale factor </, 'PLACEBLOCK: Angiv fælles skalafaktor <');
  const live = liveCommandText(prompt, lang, 'prompt');
  if (live) return live;
  if (lang === 'da' && prompt === 'RESTORECORNER: Pick a fillet arc or chamfer line to restore its original corner:') {
    return 'RESTORECORNER: Vælg en afrunding eller affasning for at genskabe den skarpe skæring:';
  }
  const start = prompt.indexOf(' ') + 1;
  if (prompt.startsWith('HATCH Pick internal point (')) {
    return prompt.replace('Pick internal point', trUi('Pick internal point', lang));
  }
  const translated = trUi(prompt.slice(start), lang);
  if (translated !== prompt.slice(start) || lang !== 'da') return prompt.slice(0, start) + translated;
  const instruction = instructions.get(prompt.slice(start));
  if (instruction) return prompt.slice(0, start) + instruction;
  if (prompt.startsWith('FILLET ')) return danishFilletPrompt(prompt);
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
  ['ETRANSMIT: Opened Package & Export (eTransmit ZIP).', 'ETRANSMIT · Pak og eksportér åbnet (eTransmit ZIP).'],
  ['TEMPLATE: Opened Package & Export (drawing template).', 'TEMPLATE · Pak og eksportér åbnet (tegningsskabelon).'],
  ['SAVEGIT: Opened Package & Export (stable .f2d for version control).', 'SAVEGIT · Pak og eksportér åbnet (stabil .f2d til versionsstyring).'],
  ['DWGOUTMODERN: Opened Package & Export (DWG + DXF exchange).', 'DWGOUTMODERN · Pak og eksportér åbnet (DWG + DXF-udveksling).'],
  ['Properties Inspector opened.', 'Egenskaber åbnet.'],
  ['Layer Properties Manager opened.', 'Lagstyring åbnet.'],
  ['PLACEBLOCK: Cancelled.', 'PLACEBLOCK · Placering annulleret.'],
  ['PLACEBLOCK: Kept current rotation.', 'PLACEBLOCK · Vinklen er uændret.'],
  ['PLACEBLOCK: Kept current scale.', 'PLACEBLOCK · Skalaen er uændret.'],
  ['PLACEBLOCK: Switch to Model Space before placing blocks or symbols.', 'PLACEBLOCK · Skift til modelrum for at placere blokke eller symboler.'],
  ['PLACEBLOCK: Skipped — OSNAP pulled this click onto an identical symbol already there. Zoom in, or press F3 to turn OSNAP off.',
    'PLACEBLOCK · OSNAP ramte et identisk symbol. Intet placeret. Zoom ind, eller slå OSNAP fra med F3.'],
  ['PLACEBLOCK: Click on the canvas or type x,y. R = rotate 90°, F = flip, A = angle, S = scale, Enter/Esc = done.',
    'PLACEBLOCK · Klik på lærredet, eller skriv x,y. R drejer 90°, F spejler, A vælger vinkel, S vælger skala og Enter/Esc afslutter.'],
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
  ['M2P: Mid Between 2 Points — pick or type two points.', 'M2P: Vælg eller indtast to punkter for at finde midtpunktet.'],
  ['FROM: Pick base point, then enter relative offset @dx,dy.', 'FROM: Vælg basispunkt og angiv forskydningen @dx,dy.'],
  ['FILLET: Click a Line or Arc entity (or choose Polyline option).', 'FILLET: Klik på en linje eller bue, eller vælg Polylinje [P].'],
  ['FILLET: Already selected. Pick a different line or arc.', 'FILLET: Allerede valgt. Vælg en anden linje eller bue.'],
  ['FILLET: Object is on a locked layer.', 'FILLET: Objektet ligger på et låst lag.'],
  ['FILLET: Parametric FIX constraint prevents filleting anchored line.', 'FILLET: Bindingen FIX forhindrer afrunding af den fastlåste linje.'],
  ['FILLET: Rejected because retained parametric constraints could not be satisfied.', 'FILLET: Afrundingen kan ikke udføres med de resterende bindinger.'],
  ['RESTORECORNER: Restored original intersecting corner.', 'RESTORECORNER: Den skarpe skæring er genskabt.'],
  ['RESTORECORNER: No smart fillet/chamfer picked.', 'RESTORECORNER: Vælg en afrunding eller affasning med gemt hjørne.'],
  ['TRIM: Trimmed object.', 'TRIM: Objekt beskåret.'],
  ['TRIM: Object is on a locked layer.', 'TRIM: Objektet ligger på et låst lag.'],
  ['TRIM: No cutting intersections found on clicked entity.', 'TRIM: Det valgte objekt har ingen skæringspunkter at beskære ved.'],
  ['Settings: Preview / Experimental Features ENABLED.', 'Indstillinger: Eksperimentelle funktioner er slået til.'],
  ['Settings: Preview / Experimental Features DISABLED.', 'Indstillinger: Eksperimentelle funktioner er slået fra.'],
]);

function isFilletRadius(text: string): boolean {
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && String(value) === text;
}

function danishFilletPrompt(prompt: string): string {
  if (prompt === 'FILLET Enter fillet radius:') return 'FILLET Angiv afrundingsradius:';
  if (prompt === 'FILLET (R=0 Sharp Corner) Select first line:') return 'FILLET (R=0, skarpt hjørne) Vælg første linje:';
  const match = /^FILLET \((Radius|R)=([^)]+)\) (.+)$/.exec(prompt);
  if (!match || !isFilletRadius(match[2])) return prompt;
  const [, label, radius, instruction] = match;
  if (label === 'Radius') {
    return instruction === 'Select first line or [Radius/Polyline/R=0]:'
      ? `FILLET (Radius=${radius}) Vælg første linje eller [Radius/Polylinje/R=0]:`
      : prompt;
  }
  switch (instruction) {
    case 'Select first line:': return `FILLET (R=${radius}) Vælg første linje:`;
    case 'Select second line or arc:': return `FILLET (R=${radius}) Vælg anden linje eller bue:`;
    case 'Select first line or arc [Radius/Polyline]:': return `FILLET (R=${radius}) Vælg første linje eller bue [Radius/Polylinje]:`;
    default: return prompt;
  }
}

function danishFilletResult(line: string): string {
  const failed = /^FILLET: Cannot apply radius (\S+) \(radius too large for segments or lines are parallel\)\.$/.exec(line);
  if (failed && isFilletRadius(failed[1])) {
    return `FILLET: Radius ${failed[1]} er for stor til linjestykkerne, eller linjerne er parallelle.`;
  }
  const match = /^FILLET: (?:Sharp corner created|Applied radius (\S+))(?: \(removed ([1-9]\d*) invalidated constraint\(s\)\))?\.( Use RESTORECORNER to restore the sharp intersection\.)?$/.exec(line);
  if (!match) return line;
  const [, radius, count, restore] = match;
  if (radius && !isFilletRadius(radius)) return line;
  if (restore && !radius) return line;
  let result = radius ? `FILLET: Afrunding med radius ${radius} oprettet.` : 'FILLET: Skarpt hjørne oprettet.';
  if (count) result += count === '1' ? ' 1 binding fjernet.' : ` ${count} bindinger fjernet.`;
  if (restore) result += ' Brug RESTORECORNER til at genskabe den skarpe skæring.';
  return result;
}

// Translate only known application messages. Never substitute words in user commands or filenames.
export function commandHistoryLine(line: string, lang: AppLanguage): string {
  if (lang === 'en') return line;
  const live = liveCommandText(line, lang, 'log');
  if (live) return live;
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
  if (line.startsWith('Download started for ')) return line.replace('Download started for ', 'Overførsel startet for ');
  if (line.startsWith('Decoding binary DWG ')) return line.replace('Decoding binary DWG ', 'Indlæser binær DWG ');
  if (line.startsWith('Exported ')) return line
    .replace(/^Exported ASCII DXF (".*") \((\d+) entities, (\d+) layers\)\.$/,
      (_, f, n, l) => `DXF eksporteret: ${f} (${n} ${n === '1' ? 'objekt' : 'objekter'}, ${l} lag).`)
    .replace(/^Exported Vector SVG (".*")\.$/, 'SVG eksporteret: $1.')
    .replace(/^Exported viewport snapshot (".*")\.$/, 'Billede af visningen eksporteret: $1.')
    .replace(/^Exported (".*")\.$/, 'Eksporteret: $1.');
  if (line.startsWith('SAVEALL: ')) return line.replace(/^SAVEALL: Download started for /, 'Gem alle · Overførsel startet for ')
    .replace(/^SAVEALL: Saved /, 'Gem alle · Gemt ');
  if (line.startsWith('SAVEAS: ')) return line.replace(/^SAVEAS: Download started for /, 'Gem som · Overførsel startet for ')
    .replace(/^SAVEAS: Saved /, 'Gem som · Gemt ');
  if (/^(Save|SAVEAS) cancelled /.test(line)) return line.replace(/^(Save|SAVEAS) cancelled /, 'Gemning afbrudt ');
  if (line === 'SAVEALL cancelled.') return 'Gem alle afbrudt.';
  if (line === 'CLOSE cancelled (drawing was not saved).') return 'Fanen forbliver åben. Tegningen blev ikke gemt.';
  if (line === 'CLOSE cancelled.') return 'Lukning annulleret.';
  if (line.startsWith('BLOCK "')) return line.replace(/^BLOCK (".+") defined \((\d+) entities\)\.$/,
    (_, name, n) => `BLOCK · Blokken ${name} oprettet med ${n} ${n === '1' ? 'objekt' : 'objekter'}.`);
  if (line.startsWith('INSERT: Placed block ')) return line.replace(
    /^INSERT: Placed block (".*") at (\(.*\))\.$/, 'INSERT · Blokken $1 placeret ved $2.');
  if (line.startsWith('PLACEBLOCK: ')) return line
    .replace(/^PLACEBLOCK: Click on the canvas to place (".*") \(R rotate 90° · F flip · Esc\/Enter done\)\.$/,
      'PLACEBLOCK · Klik på lærredet for at placere $1 (R drejer 90° · F spejler · Esc/Enter afslutter).')
    .replace(/^PLACEBLOCK: Placed (".*".*) at (\(.+\)), rot (.+°), scale (.+)\.$/,
      'PLACEBLOCK · $1 placeret ved $2 med vinkel $3 og skala $4.')
    .replace(/^PLACEBLOCK: Done \((\d+) placed\)(?: — starting (.+))?\.$/,
      (_, n, next) => `PLACEBLOCK · Afsluttet (${n} placeret).${next ? ` Starter ${next}.` : ''}`)
    .replace(/^PLACEBLOCK: Finished placing (\d+) (".*") instance\(s\)\.$/, 'PLACEBLOCK · Afsluttet ($1 × $2 placeret).')
    .replace(/^PLACEBLOCK: (?:Rotated to|Rotation set to) (.+°)\.$/, 'PLACEBLOCK · Vinkel ændret til $1.')
    .replace(/^PLACEBLOCK: Scale set to (.+)\.$/, 'PLACEBLOCK · Skala ændret til $1.')
    .replace(/^PLACEBLOCK: Flipped horizontally \(scale (.+)\)\.$/, 'PLACEBLOCK · Spejlet vandret (skala $1).')
    .replace(/^PLACEBLOCK: Block (".*") no longer exists in drawing\.$/, 'PLACEBLOCK · Blokken $1 findes ikke længere i tegningen.');
  if (line.startsWith('COPY: Placed ')) return line.replace(/^COPY: Placed (\d+) copied object\(s\)\.$/,
    (_, n) => `COPY · ${n} ${n === '1' ? 'kopieret objekt' : 'kopierede objekter'} placeret.`);
  if (line.startsWith('DUPLICATETAB: ')) return line.replace(
    /^DUPLICATETAB: Duplicated (".*") to (".*")\.$/, 'Kopi af $1 oprettet som $2.')
    .replace(/^DUPLICATETAB: The copy excludes the unsaved edit of block (".*")\. Save the block \(BSAVE\), then duplicate again\.$/,
      'Kopien er uden den ugemte ændring af blokken $1. Gem blokken (BSAVE), og kopiér igen.');
  if (line.startsWith('RENAMEDWG: ')) return line.replace(
    /^RENAMEDWG: Renamed drawing to (".*")\.$/, 'Tegningen hedder nu $1.');
  if (line.startsWith('Error opening "')) return line
    .replace(/^Error opening (".*"): Failed to decode DWG: unrecognized DWG signature \("(.+)"\)\./,
      (_, file, header) => `Error opening ${file}: Ukendt DWG-signatur (${header === 'empty' ? 'tom' : `"${header}"`}). Kontrollér filtypen.`)
    .replace(/^Error opening (".*"): Failed to decode DWG \[ERR_DWG_CORRUPT\]: corrupt or invalid DWG file \(header "(.+)", LibreDWG error (.+)\)\./,
      'Error opening $1: Beskadiget eller ugyldig DWG-fil (filhoved "$2", LibreDWG-fejl $3) [ERR_DWG_CORRUPT].')
    .replace(/^Error opening (".*"): Failed to decode DWG \[ERR_DWG_AC1004_CORRUPT\]: truncated or corrupt AC1004 DWG file\./,
      'Error opening $1: Ufuldstændig eller beskadiget AC1004 DWG-fil [ERR_DWG_AC1004_CORRUPT].')
    .replace(/^Error opening (".*"): Failed to decode DWG binary data \(detected header "(.+)"\)\./,
      'Error opening $1: Kunne ikke læse binære DWG-data (filhoved "$2").')
    .replace(/^Error opening /, 'Kunne ikke åbne ')
    .replace(' (Type FEEDBACK or click ⚑ Feedback to report with diagnostics.)',
      ' (Skriv FEEDBACK, eller klik på ⚑ Feedback for at sende fejloplysninger.)');
  if (line === 'BCLOSE: Not currently in Block Editor.') return 'BCLOSE · Ingen blok er åben til redigering.';
  if (line.startsWith('BCLOSE: ')) return line
    .replace(/^BCLOSE: Block (".*") has unsaved changes .+$/, 'BCLOSE · Blokken $1 har ugemte ændringer. Vælg Kassér, Bliv her eller Gem blok i den grønne bjælke.')
    .replace(/^BCLOSE: Cancelled geometry edit for block (".*")\.$/, 'BCLOSE · Redigering af blokken $1 annulleret.')
    .replace(/^BCLOSE: Kept editing\.$/, 'BCLOSE · Redigering fortsat.');
  if (line.startsWith('BEDIT: Editing geometry')) return line.replace(/^BEDIT: Editing geometry of block (".*") in isolated canvas .+$/, 'BEDIT · Redigerer blokken $1. Gem blokken med BSAVE.');
  if (line.startsWith('BSAVE: Saved ')) return line.replace(/^BSAVE: Saved .+ to (".*")\. All inserts updated\.$/, 'BSAVE · Blokken $1 er gemt. Alle indsættelser er opdateret.');
  if (line.startsWith('Unknown command "')) return line.replace(/^Unknown command (".*")\. Type HELP for all (?:155\+ )?commands\.$/,
    'Ukendt kommando $1. Skriv HELP for at se alle kommandoer.');
  if (line.startsWith('Opened "')) return line.replace(/^Opened (".+") \((\d+) entities, (\d+) layers\)(.*)\.$/,
    (_, file, count, layers, details: string) => {
      // DWG details read "[AC1015, 2 blocks]"; DXF details start with the count: "[1 blocks, 3 skipped unsupported (…)]".
      const info = details.replace(/(, |\[)(\d+) blocks?\b/g, (_, lead, n) => `${lead}${n} ${n === '1' ? 'blok' : 'blokke'}`)
        .replace(' paper space', ' i papirrum')
        .replace(/(\d+) skipped unsupported \(/, (_, n) => `${n} ${n === '1' ? 'ikke-understøttet objekt' : 'ikke-understøttede objekter'} sprunget over (`)
        .replace(' skipped non-2D/proxy', ' ikke-2D- eller proxyobjekter sprunget over')
        .replace('partial recovery error ', 'delvis gendannelse med fejlkode ');
      return `Åbnede ${file} (${count} ${count === '1' ? 'objekt' : 'objekter'}, ${layers} lag i filen)${info}.`;
    });
  if (/^AI Assistant updated drawing \([^)]+\)\.$/.test(line)) return 'AI-assistenten opdaterede tegningen.';
  if (/^(RECTANG|CIRCLE) created \(.+\)\.$/.test(line)) return line.replace(' created ', ' oprettet ');
  if (line.startsWith('PLINE ')) return line
    .replace(/^PLINE created \((\d+) vertices\)\.$/, 'PLINE oprettet ($1 punkter).')
    .replace(/^PLINE closed \((\d+) vertices\)\.$/, 'PLINE lukket ($1 punkter).');
  if (line.startsWith('POLYGON ')) return line
    .replace(/^POLYGON created \((\d+) sides, R=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, R=$2).')
    .replace(/^POLYGON \(Edge\) created \((\d+) sides, edge=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, kantlængde $2).');
  if (line.startsWith('FILLET: ')) return danishFilletResult(line);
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
