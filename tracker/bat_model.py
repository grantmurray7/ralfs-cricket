"""Half-size cricket bat rigid-body geometry & asymmetric 4-marker layout.

Designed for monochrome or IR global-shutter USB cameras (e.g. OV9281 120-240fps)
using passive retroreflective or high-contrast circular dots on the bat face/handle.

Because all 4 passive dots look identical in a monochrome/IR image, M1 (left shoulder)
and M2 (right shoulder) are intentionally offset vertically by 40 mm. This breaks
mirror symmetry so every single frame can be labeled uniquely without color markers.
"""

from __future__ import annotations

from dataclasses import dataclass
import math


@dataclass(frozen=True)
class HalfSizeBatSpec:
    total_length_m: float = 0.620
    blade_length_m: float = 0.400
    blade_width_m: float = 0.095
    blade_thickness_m: float = 0.032
    handle_length_m: float = 0.220
    sweet_spot_from_toe_m: float = 0.130

    # 3D coordinates (meters) of the 4 passive markers in the bat's local frame.
    # Origin (0, 0, 0) = sweet spot center inside blade thickness.
    # +Y = toward handle top, +X = right edge (facing bat front from bowler),
    # -Z = striking face normal (pointing toward TV / bowler at identity pose).
    markers_m: tuple[tuple[float, float, float], ...] = (
        (0.000, 0.450, -0.016),   # M0: Handle top
        (-0.036, 0.245, -0.016),  # M1: Left shoulder (higher)
        (0.036, 0.205, -0.016),   # M2: Right shoulder (40mm lower for asymmetry)
        (0.000, -0.110, -0.016),  # M3: Toe center
    )

    marker_names: tuple[str, ...] = (
        "handle_top",
        "shoulder_left",
        "shoulder_right",
        "toe_center",
    )


DEFAULT_BAT = HalfSizeBatSpec()


def marker_pairwise_distances(spec: HalfSizeBatSpec = DEFAULT_BAT) -> list[list[float]]:
    """Precompute pairwise Euclidean distances between the 4 bat markers."""
    pts = spec.markers_m
    n = len(pts)
    dists = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(n):
            dx = pts[i][0] - pts[j][0]
            dy = pts[i][1] - pts[j][1]
            dz = pts[i][2] - pts[j][2]
            dists[i][j] = math.sqrt(dx * dx + dy * dy + dz * dz)
    return dists
