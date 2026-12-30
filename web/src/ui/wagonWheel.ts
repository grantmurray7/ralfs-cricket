import type { ShotRecord } from '../types/cricket';
import { BOUNDARY_RADIUS_M } from '../scene/stadium';

/**
 * Renders a crisp SVG cricket Wagon Wheel showing every scoring shot & wicket
 * around the 360° oval from the batter's perspective (top = straight past bowler -Z).
 */
export function renderWagonWheelSvg(shots: ShotRecord[]): string {
  const size = 248;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 104;
  const scale = radius / BOUNDARY_RADIUS_M;

  const lines = shots
    .filter((s) => s.runs > 0 || s.isWicket)
    .map((s) => {
      // Map world (endX, endZ) where -Z is UP on the wagon wheel, +X is RIGHT
      const dx = s.endX * scale;
      const dy = s.endZ * scale; // negative Z goes UP (negative SVG y)
      const len = Math.hypot(dx, dy);
      const clampedScale = len > radius ? radius / len : 1;
      const x2 = cx + dx * clampedScale;
      const y2 = cy + dy * clampedScale;

      let stroke = '#d7e2dc';
      let width = 1.7;
      if (s.outcome === 'six') {
        stroke = '#4be392';
        width = 2.6;
      } else if (s.outcome === 'four') {
        stroke = '#e8b949';
        width = 2.3;
      } else if (s.isWicket) {
        stroke = '#ff6961';
        width = 1.8;
      }

      return `
        <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"
              stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" opacity="0.9" />
        <circle cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="${s.outcome === 'six' ? 3.5 : 2.5}" fill="${stroke}" />
      `;
    })
    .join('');

  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-label="Shot Wagon Wheel">
      <defs>
        <radialGradient id="ovalBg" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#1f663a" />
          <stop offset="100%" stop-color="#134225" />
        </radialGradient>
      </defs>
      <!-- Outfield Oval -->
      <circle cx="${cx}" cy="${cy}" r="${radius}" fill="url(#ovalBg)" stroke="rgba(247,244,236,0.45)" stroke-width="2" />
      <!-- 30-yard Circle -->
      <circle cx="${cx}" cy="${cy}" r="${(27.43 * scale).toFixed(1)}" fill="none" stroke="rgba(247,244,236,0.22)" stroke-dasharray="4 4" stroke-width="1.2" />
      <!-- Pitch Strip -->
      <rect x="${cx - 4}" y="${cy - 22}" width="8" height="26" rx="2" fill="#cdb98c" opacity="0.88" />
      <!-- Compass Labels -->
      <text x="${cx}" y="14" text-anchor="middle" fill="#b9c3bd" font-size="9" font-family="Outfit,sans-serif" letter-spacing="1">STRAIGHT</text>
      <text x="${size - 10}" y="${cy + 3}" text-anchor="end" fill="#b9c3bd" font-size="9" font-family="Outfit,sans-serif">OFF</text>
      <text x="10" y="${cy + 3}" text-anchor="start" fill="#b9c3bd" font-size="9" font-family="Outfit,sans-serif">LEG</text>
      <text x="${cx}" y="${size - 7}" text-anchor="middle" fill="#b9c3bd" font-size="9" font-family="Outfit,sans-serif">FINE / THIRD</text>
      <!-- Shot Rays -->
      ${lines}
      <!-- Batter Crease Dot -->
      <circle cx="${cx}" cy="${cy}" r="3.4" fill="#f7f4ec" />
    </svg>
  `;
}
