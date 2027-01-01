"""Decathlon half-size yellow foam bat 3D geometry & 11-dot matte-black marker spec.

Measured physical dimensions:
  - Blade width: 90 mm at top shoulder (315 mm flat edge) -> 115 mm at toe (0 mm)
  - Blade thickness: 30 mm (front face at z = -15 mm, side edges centered at z = 0 mm)
  - Full yellow blade length: ~385 mm (tapers sharply above 315 mm into orange handle)
  - Sweet spot local origin (0, 0, 0): 130 mm up from bottom toe, centered in X & Z

Marker layout (all heights measured up from bottom toe):
  - Front face (4 x 28-30 mm matte black circles, z = -15 mm):
      F0: 300 mm, center (0 mm)
      F1: 220 mm, 26 mm left (-26 mm)
      F2: 196 mm, 26 mm right (+26 mm)
      F3:  30 mm, center (0 mm)
  - Left edge (4 x 18-20 mm matte black circles, z = 0 mm, -X tapered edge):
      L0:  65 mm, L1: 130 mm, L2: 220 mm, L3: 300 mm
  - Right edge (3 x 18-20 mm matte black circles, z = 0 mm, +X tapered edge):
      R0:  65 mm, R1: 145 mm, R2: 300 mm
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal

FaceName = Literal["front", "left", "right"]


@dataclass(frozen=True)
class BatMarker:
    name: str
    face: FaceName
    pos_m: tuple[float, float, float]
    normal: tuple[float, float, float]
    diameter_mm: float


def _half_width_at_height_m(height_from_toe_mm: float) -> float:
    """Linear taper from 115 mm at toe (0 mm) to 90 mm at top of flat edge (315 mm)."""
    t = max(0.0, min(1.0, height_from_toe_mm / 315.0))
    width_mm = 115.0 + (90.0 - 115.0) * t
    return (width_mm * 0.5) / 1000.0


def _y_local(height_from_toe_mm: float, sweet_spot_mm: float = 130.0) -> float:
    return (height_from_toe_mm - sweet_spot_mm) / 1000.0


def _build_decathlon_markers() -> tuple[BatMarker, ...]:
    half_t = 0.015  # 30 mm thick blade -> front face at z = -0.015 m
    front_normal = (0.0, 0.0, -1.0)
    left_normal = (-1.0, 0.0, 0.0)
    right_normal = (1.0, 0.0, 0.0)

    return (
        # Front face (4 large dots, asymmetric middle pair F1/F2 offset 24 mm vertically)
        BatMarker("F0", "front", (0.000, _y_local(300.0), -half_t), front_normal, 28.0),
        BatMarker("F1", "front", (-0.026, _y_local(220.0), -half_t), front_normal, 28.0),
        BatMarker("F2", "front", (0.026, _y_local(196.0), -half_t), front_normal, 28.0),
        BatMarker("F3", "front", (0.000, _y_local(30.0), -half_t), front_normal, 28.0),
        # Left edge (4 smaller dots, exact measured heights: 70 / 137 / 225 / 305 mm)
        BatMarker("L0", "left", (-_half_width_at_height_m(70.0), _y_local(70.0), 0.0), left_normal, 18.0),
        BatMarker("L1", "left", (-_half_width_at_height_m(137.0), _y_local(137.0), 0.0), left_normal, 18.0),
        BatMarker("L2", "left", (-_half_width_at_height_m(225.0), _y_local(225.0), 0.0), left_normal, 18.0),
        BatMarker("L3", "left", (-_half_width_at_height_m(305.0), _y_local(305.0), 0.0), left_normal, 18.0),
        # Right edge (3 smaller dots, ~1:2 gap: 80 / 155 mm)
        BatMarker("R0", "right", (_half_width_at_height_m(65.0), _y_local(65.0), 0.0), right_normal, 18.0),
        BatMarker("R1", "right", (_half_width_at_height_m(145.0), _y_local(145.0), 0.0), right_normal, 18.0),
        BatMarker("R2", "right", (_half_width_at_height_m(300.0), _y_local(300.0), 0.0), right_normal, 18.0),
    )


@dataclass(frozen=True)
class HalfSizeBatSpec:
    total_length_m: float = 0.585
    blade_length_m: float = 0.385
    flat_edge_length_m: float = 0.315
    blade_width_top_m: float = 0.090
    blade_width_bottom_m: float = 0.115
    blade_thickness_m: float = 0.030
    handle_length_m: float = 0.200
    sweet_spot_from_toe_m: float = 0.130
    all_markers: tuple[BatMarker, ...] = _build_decathlon_markers()

    @property
    def front_markers(self) -> tuple[BatMarker, ...]:
        return tuple(m for m in self.all_markers if m.face == "front")

    @property
    def markers_m(self) -> tuple[tuple[float, float, float], ...]:
        """Primary 4 front-face markers for fast bootstrap PnP."""
        return tuple(m.pos_m for m in self.front_markers)

    @property
    def marker_names(self) -> tuple[str, ...]:
        return tuple(m.name for m in self.front_markers)


DEFAULT_BAT = HalfSizeBatSpec()


def marker_pairwise_distances(spec: HalfSizeBatSpec = DEFAULT_BAT) -> list[list[float]]:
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
