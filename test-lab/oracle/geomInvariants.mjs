/**
 * Independent 2D Geometry & Metamorphic Invariants Oracle.
 * ZERO imports from `src/libs/geom` or `src/libs/core` so shared kernel bugs cannot cancel out!
 */

export function pointDistance(a, b) {
  return Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0));
}

export function shoelaceArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Exact bulge-adjusted area for closed polylines (combines signed shoelace polygon area
 * with exact circular segment areas `0.5 * R^2 * (theta - sin(theta))` for every bulged edge).
 */
export function polylineArea(vertices) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0;
  let signed2 = 0;
  let segArea = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    signed2 += a.x * b.y - b.x * a.y;
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) > 1e-9) {
      const chord = pointDistance(a, b);
      if (chord > 1e-9) {
        const theta = 4 * Math.atan(Math.abs(bulge));
        const r = chord / (2 * Math.sin(theta / 2));
        const circularSeg = 0.5 * r * r * (theta - Math.sin(theta));
        // Positive bulge curves outward to the right of directed edge (CCW boundary adds area)
        segArea += Math.sign(bulge) * circularSeg;
      }
    }
  }
  return Math.abs(0.5 * signed2 + segArea);
}

/**
 * Independent bulge-segment arc geometry (checks against shared `@geom` `bulgeToArc`!).
 */
export function independentBulgeArc(p1, p2, bulge) {
  if (!bulge || Math.abs(bulge) < 1e-9) return null;
  const chord = pointDistance(p1, p2);
  if (chord < 1e-9) return null;
  const theta = 4 * Math.atan(Math.abs(bulge)); // included angle in radians
  const radius = chord / (2 * Math.sin(theta / 2));
  const arcLen = radius * theta;
  const midX = (p1.x + p2.x) * 0.5;
  const midY = (p1.y + p2.y) * 0.5;
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  const apothem = (chord * 0.5) * ((1 - bulge * bulge) / (2 * bulge));
  const center = { x: midX - dy * apothem, y: midY + dx * apothem };
  return { center, radius, theta, arcLen, ccw: bulge > 0 };
}

export function polylineLength(vertices, closed = false) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0;
  let total = 0;
  const count = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < count; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    if (a.bulge && Math.abs(a.bulge) > 1e-7) {
      const arc = independentBulgeArc(a, b, a.bulge);
      total += arc ? arc.arcLen : pointDistance(a, b);
    } else {
      total += pointDistance(a, b);
    }
  }
  return total;
}

export function arcSweepRad(startAngle, endAngle, clockwise = false) {
  const TWO_PI = Math.PI * 2;
  let sweep = clockwise ? startAngle - endAngle : endAngle - startAngle;
  sweep = ((sweep % TWO_PI) + TWO_PI) % TWO_PI;
  if (sweep < 1e-12) sweep = TWO_PI;
  return sweep;
}

export function arcLength(radius, startAngle, endAngle, clockwise = false) {
  return Math.abs(radius) * arcSweepRad(startAngle, endAngle, clockwise);
}

export function circleArea(radius) {
  return Math.PI * radius * radius;
}

export function circleCircumference(radius) {
  return 2 * Math.PI * Math.abs(radius);
}

/**
 * Verify fillet arc tangent continuity, endpoint connectivity to both trimmed lines,
 * expected radius, and optional expected center quadrant.
 */
export function verifyFilletTangency(lineA, lineB, filletArc, expectedRadius, tol = 1e-3, opts = {}) {
  const issues = [];
  if (Math.abs(filletArc.radius - expectedRadius) > tol) {
    issues.push(`Fillet radius ${filletArc.radius.toFixed(6)} != expected ${expectedRadius}`);
  }
  const distToInfiniteLine = (pt, l) => {
    const dx = l.p2.x - l.p1.x;
    const dy = l.p2.y - l.p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return Infinity;
    return Math.abs(dy * pt.x - dx * pt.y + l.p2.x * l.p1.y - l.p2.y * l.p1.x) / len;
  };
  const dA = distToInfiniteLine(filletArc.center, lineA);
  const dB = distToInfiniteLine(filletArc.center, lineB);
  if (Math.abs(dA - expectedRadius) > tol) {
    issues.push(`Fillet center distance to lineA ${dA.toFixed(6)} != R=${expectedRadius}`);
  }
  if (Math.abs(dB - expectedRadius) > tol) {
    issues.push(`Fillet center distance to lineB ${dB.toFixed(6)} != R=${expectedRadius}`);
  }
  // Verify the arc's actual start/end points meet the trimmed endpoints of lineA and lineB (rejects disconnected arcs!)
  const arcP1 = {
    x: filletArc.center.x + filletArc.radius * Math.cos(filletArc.startAngle),
    y: filletArc.center.y + filletArc.radius * Math.sin(filletArc.startAngle),
  };
  const arcP2 = {
    x: filletArc.center.x + filletArc.radius * Math.cos(filletArc.endAngle),
    y: filletArc.center.y + filletArc.radius * Math.sin(filletArc.endAngle),
  };
  const minDistToEndpoints = (pt, line) => Math.min(pointDistance(pt, line.p1), pointDistance(pt, line.p2));
  const match1 = minDistToEndpoints(arcP1, lineA) <= tol && minDistToEndpoints(arcP2, lineB) <= tol;
  const match2 = minDistToEndpoints(arcP1, lineB) <= tol && minDistToEndpoints(arcP2, lineA) <= tol;
  if (!match1 && !match2) {
    issues.push(
      `Fillet arc endpoints (${arcP1.x.toFixed(2)},${arcP1.y.toFixed(2)}) & (${arcP2.x.toFixed(2)},${arcP2.y.toFixed(2)}) do not meet trimmed line endpoints`,
    );
  }
  if (opts?.expectedCenter) {
    const dc = pointDistance(filletArc.center, opts.expectedCenter);
    if (dc > tol) {
      issues.push(
        `Fillet center (${filletArc.center.x.toFixed(3)},${filletArc.center.y.toFixed(3)}) != expected (${opts.expectedCenter.x},${opts.expectedCenter.y})`,
      );
    }
  }
  // Reject complementary reflex arcs (e.g. swapped startAngle/endAngle producing 270° instead of 90°!)
  const sweep = arcSweepRad(filletArc.startAngle, filletArc.endAngle, Boolean(filletArc.clockwise));
  if (sweep <= 1e-4 || sweep >= Math.PI - 1e-3) {
    issues.push(`Fillet arc sweep ${(sweep * 180 / Math.PI).toFixed(2)}° is not a valid minor fillet arc (must be in (0°, 180°))`);
  }
  if (typeof opts?.expectedSweepRad === 'number') {
    const sweepTol = Math.max(tol, 1e-2);
    if (Math.abs(sweep - opts.expectedSweepRad) > sweepTol) {
      issues.push(
        `Fillet arc sweep ${(sweep * 180 / Math.PI).toFixed(2)}° != expected ${(opts.expectedSweepRad * 180 / Math.PI).toFixed(2)}°`,
      );
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Evaluate declarative Producer manifest postconditions independently against a parsed `.f2d` document.
 * Empty/missing postconditions are REJECTED (prevents vacuous pass!).
 */
export function evaluatePostconditions(doc, postconditions) {
  if (!Array.isArray(postconditions) || postconditions.length === 0) {
    return { ok: false, failures: ['Postconditions array is empty or missing (vacuous oracle forbidden)'] };
  }

  const failures = [];
  const entities = (doc.entities || []).filter((e) => (e.layer || '').toUpperCase() !== 'TEST_FIDUCIALS');

  for (const pc of postconditions) {
    if (pc.kind === 'entityCount') {
      const matching = entities.filter((e) => {
        if (pc.type && e.type !== pc.type) return false;
        if (pc.layer && String(e.layer || '').toUpperCase() !== String(pc.layer).toUpperCase()) return false;
        return true;
      });
      if (pc.eq !== undefined && matching.length !== pc.eq) {
        failures.push(`entityCount(${pc.type || '*'}, layer=${pc.layer || '*'}): got ${matching.length}, expected ${pc.eq}`);
      }
      if (pc.gte !== undefined && matching.length < pc.gte) {
        failures.push(`entityCount(${pc.type || '*'}, layer=${pc.layer || '*'}): got ${matching.length}, expected >= ${pc.gte}`);
      }
    } else if (pc.kind === 'layerExists') {
      const found = (doc.layers || []).find((l) => String(l.name).toUpperCase() === String(pc.name).toUpperCase());
      if (!found) {
        failures.push(`layerExists(${pc.name}): layer not found`);
      } else {
        if (pc.frozen !== undefined && Boolean(found.frozen) !== Boolean(pc.frozen)) {
          failures.push(`layer(${pc.name}).frozen=${found.frozen}, expected ${pc.frozen}`);
        }
        if (pc.locked !== undefined && Boolean(found.locked) !== Boolean(pc.locked)) {
          failures.push(`layer(${pc.name}).locked=${found.locked}, expected ${pc.locked}`);
        }
        if (pc.visible !== undefined && Boolean(found.visible) !== Boolean(pc.visible)) {
          failures.push(`layer(${pc.name}).visible=${found.visible}, expected ${pc.visible}`);
        }
      }
    } else if (pc.kind === 'geom') {
      const tol = pc.tol ?? 1e-3;
      const matching = entities.filter((e) => {
        if (pc.select?.type && e.type !== pc.select.type) return false;
        if (pc.select?.layer && String(e.layer || '').toUpperCase() !== String(pc.select.layer).toUpperCase()) return false;
        return true;
      });
      if (matching.length === 0) {
        failures.push(`geom(${pc.predicate}): no matching entity for ${JSON.stringify(pc.select)}`);
        continue;
      }

      const quantifier = pc.quantifier || 'some';
      const checkEntity = (e) => {
        if (pc.predicate === 'center') {
          return Boolean(e.center && pointDistance(e.center, pc.value) <= tol);
        }
        if (pc.predicate === 'endpoints') {
          if (e.type !== 'line' || !e.p1 || !e.p2) return false;
          const fwd = pointDistance(e.p1, pc.value.p1) <= tol && pointDistance(e.p2, pc.value.p2) <= tol;
          const rev = pointDistance(e.p1, pc.value.p2) <= tol && pointDistance(e.p2, pc.value.p1) <= tol;
          return fwd || rev;
        }
        if (pc.predicate === 'bbox') {
          const pts =
            e.type === 'polyline' && Array.isArray(e.vertices)
              ? e.vertices
              : e.type === 'line' && e.p1 && e.p2
                ? [e.p1, e.p2]
                : [];
          if (pts.length === 0) return false;
          const minX = Math.min(...pts.map((p) => p.x));
          const maxX = Math.max(...pts.map((p) => p.x));
          const minY = Math.min(...pts.map((p) => p.y));
          const maxY = Math.max(...pts.map((p) => p.y));
          return (
            Math.abs(minX - pc.value.minX) <= tol &&
            Math.abs(maxX - pc.value.maxX) <= tol &&
            Math.abs(minY - pc.value.minY) <= tol &&
            Math.abs(maxY - pc.value.maxY) <= tol
          );
        }
        let val = NaN;
        if (pc.predicate === 'length') {
          if (e.type === 'line') val = pointDistance(e.p1, e.p2);
          else if (e.type === 'polyline') val = polylineLength(e.vertices, Boolean(e.closed));
          else if (e.type === 'arc') val = arcLength(e.radius, e.startAngle, e.endAngle, Boolean(e.clockwise));
          else if (e.type === 'circle') val = circleCircumference(e.radius);
        } else if (pc.predicate === 'area') {
          if (e.type === 'polyline') {
            const verts = e.vertices || [];
            const geometricallyClosed =
              Boolean(e.closed) ||
              (verts.length >= 4 && pointDistance(verts[0], verts[verts.length - 1]) <= 1e-6);
            if (!geometricallyClosed) return false;
            val = polylineArea(verts);
          } else if (e.type === 'circle') val = circleArea(e.radius);
        } else if (pc.predicate === 'radius') {
          if (e.type === 'circle' || e.type === 'arc') val = e.radius;
        }
        return Number.isFinite(val) && Math.abs(val - pc.value) <= tol;
      };

      const passed = quantifier === 'all' ? matching.every(checkEntity) : matching.some(checkEntity);
      if (!passed) {
        failures.push(
          `geom(${pc.predicate}, quantifier=${quantifier}, select=${JSON.stringify(pc.select)}): expected ${JSON.stringify(pc.value)} ± ${tol}`,
        );
      }
    } else {
      failures.push(`Unknown postcondition kind: ${String(pc?.kind)}`);
    }
  }
  return { ok: failures.length === 0, failures };
}
