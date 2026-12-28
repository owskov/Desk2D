import React from 'react';

interface IconProps {
  name: string;
  size?: number;
}

/**
 * Custom crisp technical vector CAD icons (100% original, MIT-licensed, zero external icon deps).
 */
export const CadIcon: React.FC<IconProps> = ({ name, size = 18 }) => {
  const s = { 'data-icon': name, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const accent = '#38bdf8';
  const hi = '#4ade80';
  const warn = '#fbbf24';
  // The laser tools share an orange beam / laser-ready outline; red dashed marks what a tool removes (as in TRIM).
  const laser = '#ea580c';
  const removed = '#f87171';

  switch (name) {
    // Home › Floor Plan: a wall drawn as a double line, and a door with its swing
    case 'WALL':
      return (
        <svg {...s}>
          <path d="M3 5h18v14H3z" />
          <path d="M7 9h10v6H7z" stroke={accent} />
        </svg>
      );
    case 'SCALEBAR':
      return <svg {...s}><path d="M2 9v8h20V9M2 12h20M12 9v8" /><path d="M3 14.5h8" stroke={accent} strokeWidth="3" /></svg>;
    case 'NORTHARROW':
      return <svg {...s}><circle cx="12" cy="13" r="8" /><path d="M12 2 7 18l5-4 5 4zM12 2v12" stroke={accent} /></svg>;
    case 'DOORSYMBOL':
      return (
        <svg {...s}>
          <path d="M3 20h4M17 20h4" />
          <line x1="7" y1="20" x2="7" y2="6" stroke={accent} />
          <path d="M7 6a14 14 0 0 1 10 14" stroke={accent} strokeDasharray="2 2" />
        </svg>
      );
    // Symbol Library smart domain tools (architecture & electrical)
    case 'WALLOPENING':
      return (
        <svg {...s}>
          <path d="M2 8h6M2 14h6M16 8h6M16 14h6M8 8v6M16 8v6" />
          <path d="M8 14a8 8 0 0 1 8-8" stroke={accent} strokeDasharray="2 2" />
          <line x1="8" y1="14" x2="8" y2="6" stroke={accent} />
        </svg>
      );
    case 'ROOMTAG':
      return (
        <svg {...s}>
          <rect x="3" y="3" width="18" height="18" rx="1" />
          <rect x="7" y="9" width="10" height="6" rx="1" stroke={accent} />
          <line x1="9" y1="12" x2="15" y2="12" stroke={accent} />
        </svg>
      );
    case 'MAKERAIL':
      return (
        <svg {...s}>
          <path d="M2 6h20" strokeWidth="3" />
          <path d="M7 6v14m10-14v9" />
          <circle cx="7" cy="6" r="2.5" fill={accent} />
          <circle cx="17" cy="6" r="2.5" fill={accent} />
        </svg>
      );
    case 'WIRECONNECT':
      return (
        <svg {...s}>
          <circle cx="4" cy="6" r="2" fill={accent} stroke={accent} />
          <circle cx="20" cy="18" r="2" fill={accent} stroke={accent} />
          <path d="M6 6h6v12h6" />
        </svg>
      );
    case 'WIREREPORT':
      return (
        <svg {...s}>
          <rect x="4" y="3" width="16" height="18" rx="1.5" />
          <path d="M4 8h16M4 13h16M10 3v18" />
          <circle cx="7" cy="16.5" r="1" fill={accent} stroke={accent} />
        </svg>
      );
    case 'AUTOWIRENUM':
      return (
        <svg {...s}>
          <path d="M3 16h18" />
          <path d="M5 6l1.5 6L8 8l1.5 4L11 6" stroke={accent} />
          <path d="M14 7h2v5M14 12h4" stroke={accent} />
        </svg>
      );
    case 'SCRIPT':
      return (
        <svg {...s}>
          <path d="M5 3h10l4 4v14H5z M15 3v5h4 M8 10h4 M8 13h3" />
          <path d="m12 13 5 3-5 3z" fill={accent} stroke={accent} />
        </svg>
      );
    case 'APPLOAD':
      return (
        <svg {...s}>
          <path d="M8 4C3 7 3 17 8 20 M16 4c5 3 5 13 0 16" />
          <path d="M10 8v8h4" stroke={accent} />
        </svg>
      );
    case 'PLUGCONNECT':
      // Two plugs meeting: another program connected to Desk2D.
      return (
        <svg {...s}>
          <path d="M3 12h4 M17 12h4 M7 8v8h3a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2z" />
          <path d="M17 8v8h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z M12 10.5h2 M12 13.5h2" stroke={accent} />
        </svg>
      );
    case 'JSRUN':
      return (
        <svg {...s}>
          <path d="M7 4H5v6l-2 2 2 2v6h2 M17 4h2v6l2 2-2 2v6h-2" />
          <path d="m13 7-4 6h5l-3 5" stroke={accent} />
        </svg>
      );
    case 'LINE':
      return (
        <svg {...s}>
          <line x1="4" y1="20" x2="20" y2="4" />
          <circle cx="4" cy="20" r="2" fill={accent} stroke={accent} />
          <circle cx="20" cy="4" r="2" fill={accent} stroke={accent} />
        </svg>
      );
    case 'PLINE':
      return (
        <svg {...s}>
          <polyline points="3,19 9,7 15,15 21,5" />
          <circle cx="3" cy="19" r="1.7" fill={accent} stroke={accent} />
          <circle cx="9" cy="7" r="1.7" fill={accent} stroke={accent} />
          <circle cx="15" cy="15" r="1.7" fill={accent} stroke={accent} />
          <circle cx="21" cy="5" r="1.7" fill={accent} stroke={accent} />
        </svg>
      );
    // Annotate › Bolt Holes: a pitch circle (drawn between the holes) with six small bolt holes and a center mark
    case 'BOLTHOLES':
      return (
        <svg {...s}>
          <path d="M9.40 4.44A8 8 0 0 0 6.75 5.96M4.15 10.47A8 8 0 0 0 4.15 13.53M6.75 18.04A8 8 0 0 0 9.40 19.56M14.60 19.56A8 8 0 0 0 17.25 18.04M19.85 13.53A8 8 0 0 0 19.85 10.47M17.25 5.96A8 8 0 0 0 14.60 4.44" stroke={accent} strokeWidth={1.4} />
          <g strokeWidth={1.5}>
            <circle cx="12" cy="4" r="2" />
            <circle cx="5.07" cy="8" r="2" />
            <circle cx="5.07" cy="16" r="2" />
            <circle cx="12" cy="20" r="2" />
            <circle cx="18.93" cy="16" r="2" />
            <circle cx="18.93" cy="8" r="2" />
          </g>
          <path d="M10.3 12h3.4M12 10.3v3.4" stroke={accent} strokeWidth={1.2} />
        </svg>
      );
    case 'CIRCLE':
      return (
        <svg {...s}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="1.6" fill={accent} stroke={accent} />
          <line x1="12" y1="12" x2="18.2" y2="6.2" stroke={accent} strokeDasharray="2 2" />
        </svg>
      );
    case 'ARC':
      return (
        <svg {...s}>
          <path d="M4 18 A12 12 0 0 1 20 8" />
          <circle cx="4" cy="18" r="1.7" fill={accent} stroke={accent} />
          <circle cx="12" cy="8.5" r="1.7" fill={hi} stroke={hi} />
          <circle cx="20" cy="8" r="1.7" fill={accent} stroke={accent} />
        </svg>
      );
    case 'RECTANG':
      return (
        <svg {...s}>
          <rect x="4" y="6" width="16" height="12" />
          <circle cx="4" cy="18" r="1.7" fill={accent} stroke={accent} />
          <circle cx="20" cy="6" r="1.7" fill={accent} stroke={accent} />
        </svg>
      );
    case 'POLYGON':
      return (
        <svg {...s}>
          <polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" />
          <circle cx="12" cy="12" r="1.5" fill={accent} stroke={accent} />
        </svg>
      );
    case 'ELLIPSE':
      return (
        <svg {...s}>
          <ellipse cx="12" cy="12" rx="9.5" ry="5.5" transform="rotate(-20 12 12)" />
          <circle cx="12" cy="12" r="1.5" fill={accent} stroke={accent} />
        </svg>
      );
    case 'SPLINE':
      return (
        <svg {...s}>
          <path d="M3 18 C7 4, 15 20, 21 6" />
          <circle cx="3" cy="18" r="1.5" fill={accent} stroke={accent} />
          <circle cx="12" cy="12" r="1.5" fill={accent} stroke={accent} />
          <circle cx="21" cy="6" r="1.5" fill={accent} stroke={accent} />
        </svg>
      );
    case 'HATCH':
      return (
        <svg {...s}>
          <rect x="4" y="4" width="16" height="16" />
          <line x1="4" y1="10" x2="10" y2="4" stroke={accent} />
          <line x1="4" y1="16" x2="16" y2="4" stroke={accent} />
          <line x1="7" y1="20" x2="20" y2="7" stroke={accent} />
          <line x1="13" y1="20" x2="20" y2="13" stroke={accent} />
        </svg>
      );
    case 'XLINE':
      return (
        <svg {...s}>
          <line x1="2" y1="22" x2="22" y2="2" strokeDasharray="3 2" />
          <polyline points="6,20 2,22 4,18" stroke={accent} />
          <polyline points="18,4 22,2 20,6" stroke={accent} />
        </svg>
      );
    case 'ISOLINK':
      // A flat part (left) linked to its iso view (right): small square, link arrow, iso rhombus.
      return (
        <svg {...s}>
          <rect x="2" y="13" width="7" height="7" />
          <polygon points="15,4 22,8 15,12 8,8" />
          <path d="M6 11 C6 7 8 6 10 6" stroke={accent} />
          <polyline points="8,4 10,6 8,8" stroke={accent} />
        </svg>
      );
    case 'RAY':
      return (
        <svg {...s}>
          <line x1="4" y1="20" x2="21" y2="3" />
          <circle cx="4" cy="20" r="2" fill={accent} stroke={accent} />
          <polyline points="17,3 21,3 21,7" stroke={accent} />
        </svg>
      );
    case 'POINT':
      return (
        <svg {...s}>
          <circle cx="12" cy="12" r="5" stroke={accent} />
          <line x1="12" y1="3" x2="12" y2="21" />
          <line x1="3" y1="12" x2="21" y2="12" />
        </svg>
      );
    case 'DONUT':
      return (
        <svg {...s}>
          <circle cx="12" cy="12" r="7" strokeWidth="4.2" stroke={accent} />
        </svg>
      );
    case 'REVCLOUD':
      return (
        <svg {...s}>
          <path d="M6 16a3 3 0 0 1-.5-5.8A4 4 0 0 1 13 6a4 4 0 0 1 6.5 3.5A3 3 0 0 1 18 16z" stroke={warn} />
        </svg>
      );
    case 'MOVE':
      return (
        <svg {...s}>
          <line x1="12" y1="3" x2="12" y2="21" stroke={accent} />
          <line x1="3" y1="12" x2="21" y2="12" stroke={accent} />
          <polyline points="9,6 12,3 15,6" />
          <polyline points="9,18 12,21 15,18" />
          <polyline points="6,9 3,12 6,15" />
          <polyline points="18,9 21,12 18,15" />
        </svg>
      );
    case 'COPY':
      return (
        <svg {...s}>
          <circle cx="9" cy="15" r="5" opacity="0.55" />
          <circle cx="15" cy="9" r="5" stroke={accent} />
        </svg>
      );
    case 'ROTATE':
      return (
        <svg {...s}>
          <path d="M20 12a8 8 0 1 1-2.5-5.8" stroke={accent} />
          <polyline points="19,3 19,8 14,8" />
          <circle cx="12" cy="12" r="1.5" fill={hi} stroke={hi} />
        </svg>
      );
    case 'SCALE':
      return (
        <svg {...s}>
          <rect x="3" y="11" width="10" height="10" strokeDasharray="2 2" opacity="0.65" />
          <rect x="3" y="3" width="18" height="18" stroke={accent} />
          <line x1="13" y1="11" x2="19" y2="5" stroke={hi} />
        </svg>
      );
    case 'MIRROR':
      return (
        <svg {...s}>
          <line x1="12" y1="2" x2="12" y2="22" stroke={warn} strokeDasharray="3 2" />
          <polygon points="3,18 9,18 9,7" />
          <polygon points="21,18 15,18 15,7" stroke={accent} />
        </svg>
      );
    // Offset: a curve and its parallel copy at a distance (the arrow). Two curves, so it is not read as Join, Arc or
    // Fillet (User Test r1 and r2)
    case 'OFFSET':
      return (
        <svg {...s}>
          <path d="M8 20a4 4 0 0 1 8 0" opacity="0.65" />
          <path d="M3 20a9 9 0 0 1 18 0" stroke={accent} />
          <path d="M12 15.2V11.8M10.4 13.4 12 11.8l1.6 1.6" strokeWidth={1.4} />
        </svg>
      );
    // Trim: scissors cutting off the red dashed end of a line at the blue cutting edge (User Test r1: the bare
    // cross was not recognised)
    case 'TRIM':
      return (
        <svg {...s}>
          <line x1="10" y1="2.5" x2="10" y2="11.5" stroke={accent} />
          <line x1="2.5" y1="7" x2="10" y2="7" />
          <line x1="10" y1="7" x2="21.5" y2="7" stroke="#f87171" strokeDasharray="2 2" />
          <circle cx="11.5" cy="19.3" r="2.4" />
          <circle cx="19" cy="19.3" r="2.4" />
          <path d="M13.2 17.6 20.5 10M17.3 17.6 10 10" strokeWidth={1.6} />
        </svg>
      );
    case 'EXTEND':
      return (
        <svg {...s}>
          <line x1="19" y1="3" x2="19" y2="21" stroke={accent} />
          <line x1="3" y1="12" x2="12" y2="12" />
          <line x1="12" y1="12" x2="19" y2="12" stroke={hi} strokeDasharray="2 2" />
        </svg>
      );
    case 'FILLET':
      return (
        <svg {...s}>
          <path d="M4 20 L4 11 A7 7 0 0 1 11 4 L20 4" />
          <path d="M4 11 A7 7 0 0 1 11 4" stroke={accent} strokeWidth="2.4" />
        </svg>
      );
    case 'CHAMFER':
      return (
        <svg {...s}>
          <polyline points="4,20 4,11 11,4 20,4" />
          <line x1="4" y1="11" x2="11" y2="4" stroke={accent} strokeWidth="2.4" />
        </svg>
      );
    case 'STRETCH':
      return (
        <svg {...s}>
          <rect x="3" y="6" width="11" height="12" />
          <rect x="11" y="6" width="10" height="12" stroke={hi} strokeDasharray="2 2" />
          <line x1="14" y1="12" x2="21" y2="12" stroke={accent} />
        </svg>
      );
    case 'ARRAY':
      return (
        <svg {...s}>
          <rect x="3" y="3" width="6" height="6" />
          <rect x="15" y="3" width="6" height="6" stroke={accent} />
          <rect x="3" y="15" width="6" height="6" stroke={accent} />
          <rect x="15" y="15" width="6" height="6" stroke={accent} />
        </svg>
      );
    case 'BREAK':
      return (
        <svg {...s}>
          <line x1="3" y1="12" x2="9" y2="12" />
          <line x1="15" y1="12" x2="21" y2="12" />
          <line x1="9" y1="8" x2="9" y2="16" stroke={warn} />
          <line x1="15" y1="8" x2="15" y2="16" stroke={warn} />
        </svg>
      );
    // Join: two pieces pushed together (green arrows) meet in one point and become one line. One row, so it is not
    // read as Offset (User Test r1 and r2)
    case 'JOIN':
      return (
        <svg {...s}>
          <path d="M4 8h5M7 6l2 2-2 2M20 8h-5M17 6l-2 2 2 2" stroke={hi} strokeWidth={1.5} />
          <line x1="3" y1="16" x2="12" y2="16" />
          <line x1="12" y1="16" x2="21" y2="16" stroke={accent} />
          <circle cx="12" cy="16" r="2.3" fill={hi} stroke={hi} />
        </svg>
      );
    case 'EXPLODE':
      return (
        <svg {...s}>
          <line x1="5" y1="5" x2="10" y2="5" stroke={warn} />
          <line x1="19" y1="5" x2="19" y2="10" stroke={warn} />
          <line x1="19" y1="19" x2="14" y2="19" stroke={warn} />
          <line x1="5" y1="19" x2="5" y2="14" stroke={warn} />
          <circle cx="12" cy="12" r="2" fill={accent} stroke={accent} />
        </svg>
      );
    case 'ERASE':
      return (
        <svg {...s}>
          <path d="M18 6 L6 18 M6 6 L18 18" stroke="#f87171" strokeWidth="2.1" />
        </svg>
      );
    // Draw order: a back sheet (dashed) partly covered by the front sheet (filled), with an up arrow.
    case 'DRAWORDER':
      return (
        <svg {...s}>
          <rect x="3" y="3" width="11" height="11" rx="1" strokeDasharray="2 2" />
          <rect x="9" y="9" width="11" height="11" rx="1" stroke={accent} fill={accent} fillOpacity="0.25" />
          <path d="M5 21v-4M3.5 18.5 5 17l1.5 1.5" stroke={hi} />
        </svg>
      );
    case 'MATCHPROP':
      return (
        <svg {...s}>
          <path d="M18 3l3 3-9 9-4 1 1-4z" stroke={accent} />
          <line x1="4" y1="20" x2="16" y2="20" stroke={warn} />
        </svg>
      );
    case 'TEXT':
    case 'MTEXT':
      return (
        <svg {...s}>
          <polyline points="5,7 5,5 19,5 19,7" />
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="9" y1="19" x2="15" y2="19" />
        </svg>
      );
    case 'DIMLINEAR':
    case 'DIMALIGNED':
      return (
        <svg {...s}>
          <line x1="4" y1="5" x2="4" y2="19" opacity="0.65" />
          <line x1="20" y1="5" x2="20" y2="19" opacity="0.65" />
          <line x1="4" y1="10" x2="20" y2="10" stroke={accent} />
          <polyline points="7,8 4,10 7,12" stroke={accent} />
          <polyline points="17,8 20,10 17,12" stroke={accent} />
        </svg>
      );
    case 'DIMANGULAR':
      return (
        <svg {...s}>
          <line x1="4" y1="19" x2="21" y2="19" />
          <line x1="4" y1="19" x2="17" y2="5" />
          <path d="M14 19 A10 10 0 0 0 11 11.5" stroke={accent} />
        </svg>
      );
    case 'DIMRADIUS':
    case 'DIMDIAMETER':
      return (
        <svg {...s}>
          <circle cx="12" cy="12" r="8" />
          <line x1={name === 'DIMDIAMETER' ? '6.4' : '12'} y1={name === 'DIMDIAMETER' ? '17.6' : '12'} x2="17.6" y2="6.4" stroke={accent} />
          <circle cx="12" cy="12" r="1.4" fill={accent} stroke={accent} />
        </svg>
      );
    case 'LEADER':
      return (
        <svg {...s}>
          <polyline points="4,18 11,8 20,8" stroke={accent} />
          <polygon points="4,18 8,15 6,13" fill={accent} stroke={accent} />
        </svg>
      );
    case 'BLOCK':
    case 'INSERT':
      return (
        <svg {...s}>
          <rect x="4" y="4" width="16" height="16" stroke={accent} />
          <circle cx="12" cy="12" r="4" />
          <line x1="12" y1="2" x2="12" y2="6" stroke={hi} />
        </svg>
      );
    case 'DIST':
      return (
        <svg {...s}>
          <rect x="3" y="9" width="18" height="6" rx="1" stroke={warn} />
          <line x1="7" y1="9" x2="7" y2="12" stroke={warn} />
          <line x1="11" y1="9" x2="11" y2="13" stroke={warn} />
          <line x1="15" y1="9" x2="15" y2="12" stroke={warn} />
        </svg>
      );
    case 'AREA':
      return (
        <svg {...s}>
          <polygon points="4,18 7,6 20,8 17,19" fill="rgba(74,222,128,0.22)" stroke={hi} />
        </svg>
      );
    case 'LAYLCK':
    case 'LAYULK':
      return (
        <svg {...s} aria-hidden="true" strokeWidth={2}>
          <rect x="4" y="10" width="16" height="12" rx="2" />
          <path d={name === 'LAYLCK' ? 'M7 10V7a5 5 0 0 1 10 0v3' : 'M7 10V7a5 5 0 0 1 10 0'} />
          <path d="M12 15v2" />
        </svg>
      );
    case 'LAYER':
      return (
        <svg {...s}>
          <polygon points="12,3 21,8 12,13 3,8" stroke={accent} />
          <polyline points="3,12 12,17 21,12" />
          <polyline points="3,16 12,21 21,16" opacity="0.7" />
        </svg>
      );
    case 'ZOOM':
      return (
        <svg {...s}>
          <circle cx="10.5" cy="10.5" r="6.5" stroke={accent} />
          <line x1="15.5" y1="15.5" x2="21" y2="21" />
        </svg>
      );
    case 'PAN':
      return (
        <svg {...s}>
          <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12l-2-2a1.5 1.5 0 0 0-2.2 2l4.7 6.2A4 4 0 0 0 12.7 20H15a5 5 0 0 0 5-5v-4a1.5 1.5 0 0 0-2 0z" />
        </svg>
      );
    case 'PLOT':
      return (
        <svg {...s}>
          <rect x="6" y="3" width="12" height="5" />
          <rect x="3" y="8" width="18" height="8" rx="1.5" stroke={accent} />
          <rect x="6" y="13" width="12" height="8" fill="#161b24" />
        </svg>
      );
    // View › Quick Bar: a window whose Ribbon has a row of three tool buttons right below it
    case 'QUICKBAR':
      return (
        <svg {...s}>
          <rect x="3" y="3.5" width="18" height="17" rx="1.5" />
          <path d="M3 7.5h18" />
          <g stroke={accent} fill={accent} strokeWidth={1.2}>
            <rect x="5.5" y="9.8" width="3.4" height="3.4" rx="0.6" />
            <rect x="10.3" y="9.8" width="3.4" height="3.4" rx="0.6" />
            <rect x="15.1" y="9.8" width="3.4" height="3.4" rx="0.6" />
          </g>
          <path d="M6 17h12" opacity="0.45" />
        </svg>
      );
    case 'ACADEMY':
      return (
        <svg {...s}>
          <rect x="3" y="5" width="18" height="12" rx="1.5" />
          <polygon points="10,8.5 15,11 10,13.5" stroke={accent} fill={accent} />
          <path d="M8 20h8" />
        </svg>
      );
    case 'UNDO':
      return (
        <svg {...s}>
          <polyline points="8,7 3,12 8,17" stroke={accent} />
          <path d="M3 12h11a5 5 0 1 1 0 10h-3" />
        </svg>
      );
    case 'REDO':
      return (
        <svg {...s}>
          <polyline points="16,7 21,12 16,17" stroke={accent} />
          <path d="M21 12H10a5 5 0 1 0 0 10h3" />
        </svg>
      );
    case 'SAVE':
      return (
        <svg {...s}>
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
          <polyline points="17,21 17,13 7,13 7,21" stroke={accent} />
          <polyline points="7,3 7,8 15,8" />
        </svg>
      );
    case 'OPEN':
      return (
        <svg {...s}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" stroke={warn} />
        </svg>
      );
    case 'NEST':
      return (
        <svg {...s}>
          <rect x="2.5" y="3.5" width="19" height="17" rx="1.5" strokeDasharray="3 1.5" />
          <polygon points="5,18 5,7 12,7 12,11 9,11 9,18" fill="rgba(56, 189, 248, 0.25)" stroke={accent} />
          <polygon points="11.5,18 11.5,13 15,13 15,7 19,7 19,18" fill="rgba(74, 222, 128, 0.25)" stroke={hi} />
        </svg>
      );
    case 'FINGERBOX':
      return (
        <svg {...s}>
          <path d="M3 8h3v-2h3v2h3v-2h3v2h3v12H3z" stroke={accent} />
          <path d="M3 13h18" stroke={hi} />
          <path d="M8 17h2M14 17h2" stroke={hi} />
        </svg>
      );
    // Output › Laser Clean: a batch of parts (sheet behind); the front part has a laser-ready outline and two red dashed
    // bend lines, one of them being wiped off by an eraser
    case 'LASERCLEAN':
      return (
        <svg {...s}>
          <path d="M5.5 3.5V3a1.3 1.3 0 0 1 1.3-1.3h14A1.3 1.3 0 0 1 22.3 3v13a1.3 1.3 0 0 1-1.3 1.3h-.5" opacity="0.55" strokeWidth={1.4} />
          <rect x="1.7" y="5.5" width="17.3" height="16" rx="1.5" stroke={laser} />
          <path d="M1.7 10h17.3M1.7 16.5h8" stroke={removed} strokeWidth={2.1} strokeDasharray="3 2" />
          <g transform="rotate(-45 13.4 16.9)">
            <rect x="10.3" y="14.95" width="6.2" height="3.9" rx="1" fill={accent} stroke={accent} strokeWidth={1.1} />
            <path d="M12.7 14.95v3.9" stroke="#13181c" strokeWidth={1.1} />
          </g>
        </svg>
      );
    // Output › Engrave Name: a name tag with the number 12, and the laser writing the next character
    case 'ENGRAVETEXT':
      return (
        <svg {...s}>
          <path d="M6.5 8.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13L2.5 15z" stroke={accent} />
          <circle cx="5.9" cy="15" r="1" stroke={accent} strokeWidth={1.3} />
          <path d="M8.2 13.4l1.5-1.2v6.6M11.6 13.2a1.7 1.7 0 0 1 3.2.8c0 1.5-3.2 3-3.2 4.8h3.5" />
          <path d="M15.8 2h5.2l-1.6 3.2h-2z" strokeWidth={1.5} />
          <path d="M18.4 6.6V18.4" stroke={laser} />
          <circle cx="18.4" cy="18.4" r="1.3" fill={laser} stroke={laser} strokeWidth={1} />
        </svg>
      );
    // Tools › AI → Laser: an artwork file (.ai, SVG, PDF) whose curve the laser is cutting: cut part solid, rest dashed
    case 'AILASER':
      return (
        <svg {...s}>
          <path d="M3 7h10l4 4v11H3z" />
          <path d="M13 7v4h4" strokeWidth={1.4} />
          <path d="M5.5 19.5c1.5-2.5 2.5-4 4.5-4.5" stroke={accent} strokeWidth={1.9} />
          <path d="M10 15c2-.5 3.5-1.5 4.5-3" stroke={accent} strokeWidth={1.3} strokeDasharray="1.4 1.5" />
          <path d="M7.4 0.8h5.2l-1.6 3.2h-2z" strokeWidth={1.5} />
          <path d="M10 5.4V15" stroke={laser} />
          <circle cx="10" cy="15" r="1.3" fill={laser} stroke={laser} strokeWidth={1} />
        </svg>
      );
    case 'GEOMDOCTOR':
      return (
        <svg {...s}>
          <polyline points="4,15 4,5 16,5" />
          <polyline points="20,9 20,19 8,19" strokeDasharray="2 2" />
          <path d="M14 13l2 2 4-5" stroke={hi} />
        </svg>
      );
    case 'DOGBONE':
      return (
        <svg {...s}>
          <path d="M4 20V4h16" />
          <path d="M8 20v-9a3 3 0 0 1 3-3h9" stroke={accent} />
          <circle cx="9.2" cy="9.2" r="2.2" stroke={hi} />
        </svg>
      );
    case 'KERFCOMP':
      return (
        <svg {...s}>
          <rect x="7" y="7" width="10" height="10" />
          <rect x="4" y="4" width="16" height="16" rx="1" stroke={accent} strokeDasharray="3 2" />
        </svg>
      );
    case 'GCODEOUT':
      return (
        <svg {...s}>
          <path d="M6 3v6M3 6h6" stroke={accent} />
          <path d="M6 9l3 4" stroke={accent} />
          <rect x="9" y="13" width="12" height="7" rx="1" />
          <polyline points="11,18 14,15 17,18 19,16" stroke={hi} />
        </svg>
      );
    case 'CUTLIST':
      return (
        <svg {...s}>
          <rect x="4" y="3" width="16" height="18" rx="1.5" />
          <path d="M4 8h16M4 13h16M10 3v18" stroke={accent} />
        </svg>
      );
    case 'SPLITPARTS':
      return (
        <svg {...s}>
          <rect x="2.5" y="4" width="7.5" height="7" rx="1.2" fill="rgba(56, 189, 248, 0.25)" stroke={accent} />
          <rect x="14" y="4" width="7.5" height="7" rx="1.2" fill="rgba(74, 222, 128, 0.25)" stroke={hi} />
          <rect x="2.5" y="13.5" width="7.5" height="7" rx="1.2" fill="rgba(251, 191, 36, 0.22)" stroke={warn} />
          <rect x="14" y="13.5" width="7.5" height="7" rx="1.2" fill="rgba(56, 189, 248, 0.18)" stroke={accent} />
          <line x1="12" y1="2.5" x2="12" y2="21.5" strokeDasharray="2.2 2" />
        </svg>
      );
    default:
      return (
        <svg {...s}>
          <rect x="5" y="5" width="14" height="14" rx="2" stroke={accent} />
        </svg>
      );
  }
};
