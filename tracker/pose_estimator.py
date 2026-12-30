"""6-DoF bat pose estimation from 4 passive retroreflective / IR markers.

Designed for a front-on global-shutter USB camera mounted below or above the TV,
facing the batter across the living room.

Pipeline per frame (targets < 2.5 ms per frame on CPU for 240 fps streaming):
  1. High-contrast binary threshold + connected-component / contour blob extraction
  2. Circularity & area filtering + sub-pixel weighted centroid refinement
  3. Scale-invariant permutation matching against the asymmetric 4-marker bat model
  4. cv2.solvePnP (SQPNP) -> camera-frame R, t
  5. Camera-to-Crease living-room rigid transform (with mount height, distance, tilt,
     and optional stance-zero calibration offset)
  6. Low-latency EMA smoothing + finite-difference linear & angular velocity
"""

from __future__ import annotations

from dataclasses import dataclass
import itertools
import math
from typing import Optional

import numpy as np

from bat_model import DEFAULT_BAT, HalfSizeBatSpec

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None


@dataclass
class CameraCalibration:
    width: int = 640
    height: int = 480
    fx: float = 560.0
    fy: float = 560.0
    cx: float = 320.0
    cy: float = 240.0
    dist_coeffs: tuple[float, ...] = (0.0, 0.0, 0.0, 0.0, 0.0)
    mount: str = "below_tv"  # "below_tv" or "above_tv"
    height_m: float = 0.85
    distance_m: float = 2.40
    pitch_deg: float = 6.0  # +deg = tilted upward toward batter (below TV)

    def camera_matrix(self) -> np.ndarray:
        return np.array(
            [[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )


def rotmat_to_quat_xyzw(R: np.ndarray) -> tuple[float, float, float, float]:
    """Convert 3x3 rotation matrix to unit quaternion [x, y, z, w]."""
    tr = float(R[0, 0] + R[1, 1] + R[2, 2])
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (R[2, 1] - R[1, 2]) / s
        y = (R[0, 2] - R[2, 0]) / s
        z = (R[1, 0] - R[0, 1]) / s
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        s = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2.0
        w = (R[2, 1] - R[1, 2]) / s
        x = 0.25 * s
        y = (R[0, 1] + R[1, 0]) / s
        z = (R[0, 2] + R[2, 0]) / s
    elif R[1, 1] > R[2, 2]:
        s = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2.0
        w = (R[0, 2] - R[2, 0]) / s
        x = (R[0, 1] + R[1, 0]) / s
        y = 0.25 * s
        z = (R[1, 2] + R[2, 1]) / s
    else:
        s = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2.0
        w = (R[1, 0] - R[0, 1]) / s
        x = (R[0, 2] + R[2, 0]) / s
        y = (R[1, 2] + R[2, 1]) / s
        z = 0.25 * s

    norm = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
    return (x / norm, y / norm, z / norm, w / norm)


class BatPoseEstimator:
    """Detects 4 passive bright/IR dots on the half-size bat and solves 6-DoF pose."""

    def __init__(
        self,
        calib: CameraCalibration,
        bat_spec: HalfSizeBatSpec = DEFAULT_BAT,
        threshold: int = 215,
        min_blob_area: float = 8.0,
        max_blob_area: float = 1800.0,
    ) -> None:
        self.calib = calib
        self.bat_spec = bat_spec
        self.threshold = threshold
        self.min_blob_area = min_blob_area
        self.max_blob_area = max_blob_area

        self.obj_pts = np.array(bat_spec.markers_m, dtype=np.float64)
        self.cam_matrix = calib.camera_matrix()
        self.dist_coeffs = np.array(calib.dist_coeffs, dtype=np.float64)

        # Rigid transform from OpenCV camera coords (+x right, +y down, +z forward toward batter)
        # into Living-Room Crease coords (+X batter right, +Y up, -Z toward TV/bowler):
        # At 0° pitch: X_world = -x_cam, Y_world = -y_cam, Z_world = +z_cam - camera_distance
        self.R_cam_to_world = self._compute_cam_to_world_rotation(calib.pitch_deg)
        self.t_cam_origin_world = np.array(
            [0.0, calib.height_m, -calib.distance_m], dtype=np.float64
        )
        self.zero_offset_world = np.zeros(3, dtype=np.float64)
        self.calibrated = False

        # Tracking state for velocity & temporal continuity
        self._last_pos: Optional[np.ndarray] = None
        self._last_rot: Optional[np.ndarray] = None
        self._last_ts: Optional[float] = None
        self._smooth_vel = np.zeros(3, dtype=np.float64)
        self._smooth_ang_vel = np.zeros(3, dtype=np.float64)

    @staticmethod
    def _compute_cam_to_world_rotation(pitch_deg: float) -> np.ndarray:
        # Base flip from OpenCV (+x right, +y down, +z forward) to Crease (+X left-of-cam, +Y up, +Z toward batter)
        R_flip = np.diag([-1.0, -1.0, 1.0])
        rad = math.radians(pitch_deg)
        c, s = math.cos(rad), math.sin(rad)
        # Pitch around world X axis (+pitch tilts camera optical axis upward)
        R_pitch = np.array(
            [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]],
            dtype=np.float64,
        )
        return R_pitch @ R_flip

    def calibrate_stance_zero(self, target_stance_world=(0.28, 0.42, 0.15)) -> bool:
        """Aligns the batter's current held bat position with the virtual crease stance."""
        if self._last_pos is None:
            return False
        raw_pos = self._last_pos - self.zero_offset_world
        self.zero_offset_world = np.array(target_stance_world, dtype=np.float64) - raw_pos
        self.calibrated = True
        return True

    def detect_marker_centroids(self, gray: np.ndarray) -> list[tuple[float, float, float]]:
        """Extract sub-pixel (u, v, area) centroids of bright retroreflective/IR dots."""
        if cv2 is None:
            return []

        _, mask = cv2.threshold(gray, self.threshold, 255, cv2.THRESH_BINARY)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        blobs: list[tuple[float, float, float]] = []
        for cnt in contours:
            area = cv2.contourArea(cnt)
            if area < self.min_blob_area or area > self.max_blob_area:
                continue
            perim = cv2.arcLength(cnt, True)
            if perim <= 1e-3:
                continue
            circularity = (4.0 * math.pi * area) / (perim * perim)
            if circularity < 0.45:
                continue

            # Intensity-weighted sub-pixel centroid inside bounding ROI
            x, y, w, h = cv2.boundingRect(cnt)
            roi = gray[y : y + h, x : x + w].astype(np.float64)
            roi_mask = np.maximum(0.0, roi - self.threshold * 0.75)
            total = float(roi_mask.sum())
            if total <= 1e-6:
                continue
            ys, xs = np.mgrid[y : y + h, x : x + w]
            cx = float((xs * roi_mask).sum() / total)
            cy = float((ys * roi_mask).sum() / total)
            blobs.append((cx, cy, area))

        # Keep strongest candidates (up to 6 in case of a stray specular reflection)
        blobs.sort(key=lambda b: b[2], reverse=True)
        return blobs[:6]

    def _match_four_markers(
        self, blobs: list[tuple[float, float, float]]
    ) -> Optional[tuple[np.ndarray, np.ndarray, np.ndarray, float]]:
        """Identify which 4 blobs correspond to [M0, M1, M2, M3] via PnP reprojection score."""
        if cv2 is None or len(blobs) < 4:
            return None

        pts_all = [(b[0], b[1]) for b in blobs[:5]]
        best_err = float("inf")
        best_res: Optional[tuple[np.ndarray, np.ndarray, np.ndarray, float]] = None

        # Choose 4 candidate blobs, then test geometric orderings (M0 handle & M3 toe are farthest apart)
        for quad in itertools.combinations(pts_all, 4):
            q = np.array(quad, dtype=np.float64)
            # Farthest pair in 2D is almost always (M0 handle_top, M3 toe_center) = 560mm!
            pair_dists = [
                (np.linalg.norm(q[i] - q[j]), i, j)
                for i in range(4)
                for j in range(i + 1, 4)
            ]
            pair_dists.sort(reverse=True)
            _, a, b = pair_dists[0]
            others = [k for k in range(4) if k not in (a, b)]
            c, d = others[0], others[1]

            # Only 4 candidate permutations instead of 24!
            candidates = [
                (a, c, d, b),
                (a, d, c, b),
                (b, c, d, a),
                (b, d, c, a),
            ]
            for perm in candidates:
                img_pts = q[list(perm)]
                ok, rvec, tvec = cv2.solvePnP(
                    self.obj_pts,
                    img_pts,
                    self.cam_matrix,
                    self.dist_coeffs,
                    flags=cv2.SOLVEPNP_SQPNP,
                )
                if not ok:
                    continue
                # Must be in front of camera (0.5m .. 5.5m)
                tz = float(tvec[2, 0])
                if tz < 0.5 or tz > 5.5:
                    continue

                proj, _ = cv2.projectPoints(
                    self.obj_pts, rvec, tvec, self.cam_matrix, self.dist_coeffs
                )
                err = float(np.mean(np.linalg.norm(proj.reshape(-1, 2) - img_pts, axis=1)))
                if err < best_err:
                    best_err = err
                    best_res = (rvec, tvec, img_pts, err)

        if best_res is None or best_err > 12.0:
            return None
        return best_res

    def process_frame(self, gray: np.ndarray, ts_sec: float) -> Optional[dict]:
        """Process one grayscale global-shutter frame -> world pose dict or None."""
        blobs = self.detect_marker_centroids(gray)
        if len(blobs) < 4:
            return None

        matched = self._match_four_markers(blobs)
        if matched is None or cv2 is None:
            return None

        rvec, tvec, _, reproj_err = matched
        R_bat_in_cam, _ = cv2.Rodrigues(rvec)
        t_bat_in_cam = tvec.reshape(3)

        # Transform into Living-Room Crease world coordinates
        R_world = self.R_cam_to_world @ R_bat_in_cam
        pos_world = (
            self.R_cam_to_world @ t_bat_in_cam
            + self.t_cam_origin_world
            + self.zero_offset_world
        )

        # Estimate linear and angular velocity via finite differences + light low-pass
        if self._last_ts is not None and self._last_pos is not None and self._last_rot is not None:
            dt = max(1e-4, ts_sec - self._last_ts)
            if dt < 0.15:
                inst_vel = (pos_world - self._last_pos) / dt
                self._smooth_vel = 0.65 * inst_vel + 0.35 * self._smooth_vel

                dR = R_world @ self._last_rot.T
                rot_vec, _ = cv2.Rodrigues(dR)
                inst_ang = rot_vec.reshape(3) / dt
                self._smooth_ang_vel = 0.6 * inst_ang + 0.4 * self._smooth_ang_vel
            else:
                self._smooth_vel[:] = 0.0
                self._smooth_ang_vel[:] = 0.0

        self._last_pos = pos_world.copy()
        self._last_rot = R_world.copy()
        self._last_ts = ts_sec

        quat = rotmat_to_quat_xyzw(R_world)
        confidence = max(0.1, min(1.0, 1.0 - reproj_err / 14.0))

        return {
            "pos_m": (float(pos_world[0]), float(pos_world[1]), float(pos_world[2])),
            "quat": quat,
            "vel_mps": (
                float(self._smooth_vel[0]),
                float(self._smooth_vel[1]),
                float(self._smooth_vel[2]),
            ),
            "ang_vel_rps": (
                float(self._smooth_ang_vel[0]),
                float(self._smooth_ang_vel[1]),
                float(self._smooth_ang_vel[2]),
            ),
            "markers_visible": len(blobs),
            "confidence": round(confidence, 3),
        }
