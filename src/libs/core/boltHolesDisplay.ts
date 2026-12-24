// Danish text for the BOLTHOLES messages (Annotate → Bolt Holes). The engine writes English lines to the
// command history; the history shows them in Danish through danishBoltHolesLine(). The pitch circle reasons
// are translated here too, so the preview prompt and the history use the same Danish sentence.

const da = (n: string) => n.replace('.', ',');

const holes = (n: string) => `${n} ${n === '1' ? 'hul' : 'huller'}`;

const FIXED = new Map<string, string>([
  ['The holes fit more than one pitch circle. Select only the holes of one pattern.',
    'Hullerne passer til mere end én delecirkel. Vælg kun hullerne i ét mønster.'],
  ['The hole centers lie on a straight line, so there is no pitch circle.',
    'Hullernes centre ligger på en ret linje, så der er ingen delecirkel.'],
  ['Three holes of different sizes do not define a bolt circle. Select at least 4 holes, or 3 of the same size.',
    'Tre huller i forskellig størrelse giver ingen sikker delecirkel. Vælg mindst 4 huller eller 3 af samme størrelse.'],
  ['The CENTER layer is locked, hidden, frozen or not printing. Fix it in the Layers panel first.',
    'Laget CENTER er låst, skjult, frosset eller udskrives ikke. Ret det i lagpanelet først.'],
  ['These centerlines and the pitch circle are already in the drawing.', 'Disse centerlinjer og delecirklen findes allerede i tegningen.'],
  ['These center marks and the pitch circle are already in the drawing.', 'Disse centermærker og delecirklen findes allerede i tegningen.'],
  ['These center marks are already in the drawing.', 'Disse centermærker findes allerede i tegningen.'],
  ['This pitch circle is already in the drawing.', 'Denne delecirkel findes allerede i tegningen.'],
  ['Cancelled. Nothing added.', 'Annulleret. Intet tilføjet.'],
  ['Select at least one circle.', 'Vælg mindst én cirkel.'],
  ['Choose Apply, Both, Center marks, Pitch circle, Pick holes or Cancel.',
    'Vælg Anvend, Begge, Centermærker, Delecirkel, Vælg huller eller Annuller.'],
  ['No hole here. Click a circle to add or remove it, or press Enter to apply.',
    'Intet hul her. Klik på en cirkel for at tage den med eller ud, eller tryk Enter for at anvende.'],
  ['The selection has no circles. Click the holes, then press Enter.', 'Markeringen har ingen cirkler. Klik på hullerne, og tryk Enter.'],
  ['The holes are gone. Click the holes, then press Enter.', 'Hullerne findes ikke længere. Klik på hullerne, og tryk Enter.'],
  ['No holes left. Click the holes, then press Enter.', 'Der er ingen huller tilbage. Klik på hullerne, og tryk Enter.'],
]);

/** "Ø150 through 8 holes (8 × 45°)" in Danish ("Ø150 gennem 8 huller (8 × 45°)"), or null. */
function danishCircle(text: string): string | null {
  const m = /^Ø(-?[\d.]+) through (\d+) holes( \((\d+) × ([\d.]+)°\))?$/.exec(text);
  if (!m) return null;
  return `Ø${da(m[1])} gennem ${m[2]} huller${m[3] ? ` (${m[4]} × ${da(m[5])}°)` : ''}`;
}

/** "pitch circle Ø150 through 8 holes (8 × 45°)", or "2 pitch circles Ø150 through 6 holes + Ø100 through 4 holes", in Danish, or null. */
function danishCircleSummary(text: string): string | null {
  let m = /^pitch circle (.+)$/.exec(text);
  if (m) {
    const one = danishCircle(m[1]);
    return one && `delecirkel ${one}`;
  }
  m = /^(\d+) pitch circles (.+)$/.exec(text);
  if (!m) return null;
  const each = m[2].split(' + ').map(danishCircle);
  return each.some((e) => e === null) ? null : `${m[1]} delecirkler ${each.join(' + ')}`;
}

/** Danish for one BOLTHOLES sentence (a pitch circle reason or a message without the "BOLTHOLES: " prefix), or null. */
export function danishBoltHolesText(text: string): string | null {
  const fixed = FIXED.get(text);
  if (fixed) return fixed;
  let m = /^The holes form (\d+) bolt patterns\. Select the holes of one pattern at a time\.$/.exec(text);
  if (m) return `Hullerne danner ${m[1]} boltmønstre. Vælg hullerne i ét mønster ad gangen.`;
  m = /^A pitch circle needs at least 3 holes \((\d+) selected\)\.$/.exec(text);
  if (m) return `En delecirkel kræver mindst 3 huller (${m[1]} valgt).`;
  m = /^The holes are not on one circle: the hole at \((-?[\d.]+), (-?[\d.]+)\) is ([\d.]+) off \(tolerance ([\d.]+)\)\. Click it to leave it out, or choose Center marks\.$/.exec(text);
  if (m) {
    return `Hullerne ligger ikke på én cirkel: hullet ved (${m[1]}; ${m[2]}) afviger ${m[3]} (tolerance ${m[4]}). ` +
      'Klik på det for at tage det ud, eller vælg Centermærker.';
  }
  m = /^No pitch circle: (.+)$/.exec(text);
  if (m) {
    const reason = danishBoltHolesText(m[1]);
    return reason && `Ingen delecirkel: ${reason}`;
  }
  m = /^Nothing added\. (.+)$/.exec(text);
  if (m) {
    const rest = danishBoltHolesText(m[1]);
    return rest && `Intet tilføjet. ${rest}`;
  }
  m = /^Added (.+) on the CENTER layer\. Ctrl\+Z undoes\.$/.exec(text);
  if (m) {
    const parts = m[1].split(/, | and /).map((part) => {
      const marks = /^center marks on (\d+) holes?$/.exec(part);
      if (marks) return `centermærker på ${holes(marks[1])}`;
      if (part === 'a center mark in the middle') return 'et centermærke i midten';
      const middles = /^center marks in (\d+) middles$/.exec(part);
      if (middles) return `centermærker i ${middles[1]} midter`;
      const radial = /^radial centerlines on (\d+) holes?$/.exec(part);
      if (radial) return `radiale centerlinjer på ${holes(radial[1])}`;
      const axes = /^(\d+) main centerlines?$/.exec(part);
      if (axes) return `${axes[1]} ${axes[1] === '1' ? 'hovedcenterlinje' : 'hovedcenterlinjer'}`;
      return danishCircleSummary(part);
    });
    if (parts.some((p) => p === null)) return null;
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} og ${parts[parts.length - 1]}` : parts[0];
    return `Tilføjede ${list} på laget CENTER. Ctrl+Z fortryder.`;
  }
  return null;
}

/** Danish for a BOLTHOLES history line, or null when the line is not one of them. */
export function danishBoltHolesLine(line: string): string | null {
  if (!line.startsWith('BOLTHOLES: ')) return null;
  const text = danishBoltHolesText(line.slice('BOLTHOLES: '.length));
  return text && `BOLTHOLES: ${text}`;
}
