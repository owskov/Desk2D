// Compact elevation sketches. Expand to ordinary strokes so the same validation,
// entity limit, undo and export paths apply to generated and hand-placed geometry.
export function elevationPaths(spec: Record<string, unknown>, index: number): number[][] {
  const paths: number[][] = [];
  const fail = (message: string): never => { throw new Error(`entities[${index}]: ${message}`); };
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const rows = (input: unknown, length: number, label: string): number[][] => {
    if (!Array.isArray(input) || !input.length || input.length > 40 ||
        !input.every(row => Array.isArray(row) && row.length === length && row.every(finite))) {
      return fail('Expected 1–40 rows of ' + label + '.');
    }
    return input;
  };
  if (spec.type === 'facades') {
    const y = spec.y ?? 0;
    if (!finite(y)) return fail('Use a numeric facade baseline y.');
    let buildings: number[][];
    if (spec.heights !== undefined) {
      const { heights, x, width } = spec;
      if (spec.buildings !== undefined || !Array.isArray(heights) || !heights.length || heights.length > 40 ||
          !heights.every(finite) || !finite(x) || !finite(width) || width <= 0) {
        return fail('For a facade row use x, positive width and 1–40 heights instead of buildings.');
      }
      buildings = heights.map((h, i) => [x + i * width * 1.12, width, h]);
    } else {
      buildings = rows(spec.buildings, 3, 'buildings [left,width,height]');
    }
    for (const [x, w, h] of buildings) {
      if (w <= 0 || h <= 0) return fail('Facade width and height must be positive.');
      paths.push([x, y, x + w, y, x + w, y + h, x, y + h, x, y]);
      const floors = Math.min(7, Math.max(1, Math.round(2.5 * h / w)));
      const columns = Math.min(4, Math.max(1, Math.round(w * floors / h)));
      if (paths.length + floors * columns > 500) return fail('Too many windows. Use fewer buildings.');
      for (let r = 0; r < floors; r++) {
        const sill = y + (r + 0.56) * h / floors;
        for (let c = 0; c < columns; c++) {
          paths.push([x + (c + 0.28) * w / columns, sill, x + (c + 0.72) * w / columns, sill]);
        }
      }
    }
    return paths;
  }
  const x = spec.x ?? 0;
  const levels = rows(spec.levels, 2, 'levels [y,halfWidth]');
  if (!finite(x) || levels.length < 2 || levels.some(([y, w], i) => w < 0 ||
      (w === 0 && (i !== levels.length - 1 || (i === 1 && spec.arch))) || (i > 0 && y <= levels[i - 1][0]))) {
    return fail('Truss requires numeric x and rising [y,halfWidth] levels. Only the tip above the supports may have zero width.');
  }
  if (spec.arch !== undefined && typeof spec.arch !== 'boolean') return fail('arch must be true or false.');
  for (let i = 0; i < levels.length; i++) {
    const [y, w] = levels[i];
    if (w && (i || !spec.arch)) paths.push([x - w, y, x + w, y]);
    if (!i) continue;
    const [base, b] = levels[i - 1];
    for (const sign of [-1, 1]) paths.push([x + sign * b, base, x + sign * w, y]);
    if (w === 0) continue; // At the apex both diagonals would coincide with the outer edges.
    if (i === 1 && spec.arch) {
      // Arch and two braced supports, leaving the central opening clear.
      const inset = Math.min(w, b) * 0.32;
      const arch: number[] = [];
      for (let j = 0; j <= 24; j++) {
        const u = j / 12 - 1;
        const rise = (y - base) * 0.84 * Math.sqrt(Math.max(0, 1 - u * u));
        arch.push(x + u * (b - inset + (w - b) * rise / (y - base)), base + rise);
      }
      paths.push(arch);
      for (const sign of [-1, 1]) {
        const foot = x + sign * b;
        const top = x + sign * w;
        paths.push([foot, base, foot - sign * inset, base, top - sign * inset, y],
          [foot, base, top - sign * inset, y], [foot - sign * inset, base, top, y]);
      }
    } else {
      paths.push([x - b, base, x + w, y], [x + b, base, x - w, y]);
    }
  }
  return paths;
}
