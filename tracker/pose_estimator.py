"""6-DoF bat pose estimation for the 11-dot Decathlon foam bat (front + left/right edges).

Supports two detection modes:
  - "dark_dots" (default): Matte-black circles on bright canary-yellow foam bat in visible light.
    Finds dark circular holes inside bright blade regions (local contrast rejects room clutter!).
  - "bright_ir": Bright retroreflective/IR dots on dark background (for 850nm IR camera rigs).

Multi-face 3D tracking pipeline (< 2.5 ms/frame on CPU):
  1. Extract sub-pixel dark (or bright) circular blobs with pixel area.
  2. If already locked from previous frame (<80ms ago), project all visible 3D markers
     (face-normal culled) into image space, match nearest blobs (front + side edges!),
     and refine full non-coplanar 6-DoF pose via cv2.solvePnP (ITERATIVE with extrinsic guess).
  3. On cold acquisition / re-lock: prioritize the 4 largest blobs (front-face 28-30mm kite)
     using SQPNP, then immediately pull in any visible side-edge dots for full 3D lock!
"""

from __future__ import annotations

from dataclasses import dataclass
import itertools
import math
from typing import Literal, Optional

import numpy as np

from bat_model import DEFAULT_BAT, HalfSizeBatSpec

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None

DetectionMode = Literal["dark_dots", "bright_ir"]


@dataclass
class CameraCalibration:
    width: int = 1280
    height: int = 800
    fx: float = 920.0
    fy: float = 920.0
    cx: float = 640.0
    cy: float = 400.0
    dist_coeffs: tuple[float, ...] = (0.0, 0.0, 0.0, 0.0, 0.0)
    mount: str = "below_tv"  # "below_tv" or "above_tv"
    height_m: float = 0.85
    distance_m: float = 2.40
    pitch_deg: float = 6.0

    def camera_matrix(self) -> np.ndarray:
        return np.array(
            [[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )


def rotmat_to_quat_xyzw(R: np.ndarray) -> tuple[float, float, float, float]:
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
    """Multi-face 11-dot 6-DoF bat pose tracker (matte-black on yellow foam or IR dots)."""

    def __init__(
        self,
        calib: CameraCalibration,
        bat_spec: HalfSizeBatSpec = DEFAULT_BAT,
        mode: DetectionMode = "dark_dots",
        threshold: int = 215,
        min_blob_area: float = 10.0,
        max_blob_area: float = 2800.0,
    ) -> None:
        self.calib = calib
        self.bat_spec = bat_spec
        self.mode = mode
        self.threshold = threshold
        self.min_blob_area = min_blob_area
        self.max_blob_area = max_blob_area

        self.front_obj_pts = np.array(bat_spec.markers_m, dtype=np.float64)
        self.all_obj_pts = np.array([m.pos_m for m in bat_spec.all_markers], dtype=np.float64)
        self.all_normals = np.array([m.normal for m in bat_spec.all_markers], dtype=np.float64)
        self.cam_matrix = calib.camera_matrix()
        self.dist_coeffs = np.array(calib.dist_coeffs, dtype=np.float64)

        self.R_cam_to_world = self._compute_cam_to_world_rotation(calib.pitch_deg)
        self.t_cam_origin_world = np.array(
            [0.0, calib.height_m, -calib.distance_m], dtype=np.float64
        )
        self.zero_offset_world = np.zeros(3, dtype=np.float64)
        self.calibrated = False

        # Tracking state for temporal continuity & velocity
        self._last_rvec: Optional[np.ndarray] = None
        self._last_tvec: Optional[np.ndarray] = None
        self._last_pos: Optional[np.ndarray] = None
        self._last_rot: Optional[np.ndarray] = None
        self._last_ts: Optional[float] = None
        self._smooth_vel = np.zeros(3, dtype=np.float64)
        self._smooth_ang_vel = np.zeros(3, dtype=np.float64)

    @staticmethod
    def _compute_cam_to_world_rotation(pitch_deg: float) -> np.ndarray:
        R_flip = np.diag([-1.0, -1.0, 1.0])
        rad = math.radians(pitch_deg)
        c, s = math.cos(rad), math.sin(rad)
        R_pitch = np.array(
            [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]],
            dtype=np.float64,
        )
        return R_pitch @ R_flip

    def calibrate_stance_zero(self, target_stance_world=(0.24, 0.42, -0.10)) -> bool:
        if self._last_pos is None:
            return False
        raw_pos = self._last_pos - self.zero_offset_world
        self.zero_offset_world = np.array(target_stance_world, dtype=np.float64) - raw_pos
        self.calibrated = True
        return True

    def detect_marker_centroids(self, gray: np.ndarray) -> list[tuple[float, float, float]]:
        """Extract sub-pixel (u, v, area) centroids for either dark dots on bright bat or bright IR dots."""
        if cv2 is None:
            return []

        if self.mode == "dark_dots":
            # Local adaptive threshold catches dark matte-black dots surrounded by bright yellow foam
            blur = cv2.GaussianBlur(gray, (3, 3), 0)
            mask = cv2.adaptiveThreshold(
                blur,
                255,
                cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                cv2.THRESH_BINARY_INV,
                31,
                22,
            )
        else:
            _, mask = cv2.threshold(gray, self.threshold, 255, cv2.THRESH_BINARY)

        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        blobs: list[tuple[float, float, float]] = []
        h_img, w_img = gray.shape[:2]
        for cnt in contours:
            area = cv2.contourArea(cnt)
            if area < self.min_blob_area or area > self.max_blob_area:
                continue
            perim = cv2.arcLength(cnt, True)
            if perim <= 1e-3:
                continue
            circularity = (4.0 * math.pi * area) / (perim * perim)
            if circularity < 0.38:
                continue

            x, y, w, h = cv2.boundingRect(cnt)
            if self.mode == "dark_dots":
                # Verify bright yellow-foam surround around dark dot (rejects random dark room corners!)
                pad = max(3, int(max(w, h) * 0.45))
                rx0, ry0 = max(0, x - pad), max(0, y - pad)
                rx1, ry1 = min(w_img, x + w + pad), min(h_img, y + h + pad)
                surround = float(np.percentile(gray[ry0:ry1, rx0:rx1], 88))
                center_val = float(np.percentile(gray[y : y + h, x : x + w], 25))
                if surround - center_val < 38.0:
                    continue

            roi = gray[y : y + h, x : x + w].astype(np.float64)
            weights = (
                np.maximum(0.0, float(roi.max()) - roi)
                if self.mode == "dark_dots"
                else np.maximum(0.0, roi - self.threshold * 0.75)
            )
            total = float(weights.sum())
            if total <= 1e-6:
                continue
            ys, xs = np.mgrid[y : y + h, x : x + w]
            cx = float((xs * weights).sum() / total)
            cy = float((ys * weights).sum() / total)
            blobs.append((cx, cy, area))

        blobs.sort(key=lambda b: b[2], reverse=True)
        return blobs[:12]

    def _refine_with_all_visible_markers(
        self,
        blobs: list[tuple[float, float, float]],
        rvec_init: np.ndarray,
        tvec_init: np.ndarray,
        max_match_px: float = 22.0,
    ) -> Optional[tuple[np.ndarray, np.ndarray, int, float]]:
        """Project all 11 bat markers (culling back-facing surfaces) and refine 6-DoF pose."""
        if cv2 is None:
            return None

        R, _ = cv2.Rodrigues(rvec_init)
        t = tvec_init.reshape(3)

        # Camera views along +Z_cam, so a surface facing the camera has dot(R @ normal, -pos_cam) > 0.12
        visible_indices: list[int] = []
        for idx in range(len(self.all_obj_pts)):
            n_cam = R @ self.all_normals[idx]
            p_cam = R @ self.all_obj_pts[idx] + t
            view_dir = -p_cam / (float(np.linalg.norm(p_cam)) + 1e-9)
            if float(np.dot(n_cam, view_dir)) > 0.12:
                visible_indices.append(idx)

        if len(visible_indices) < 3:
            return None

        vis_obj = self.all_obj_pts[visible_indices]
        proj, _ = cv2.projectPoints(
            vis_obj, rvec_init, tvec_init, self.cam_matrix, self.dist_coeffs
        )
        proj2d = proj.reshape(-1, 2)

        blob_xy = np.array([(b[0], b[1]) for b in blobs], dtype=np.float64)
        used_blobs: set[int] = set()
        matched_obj: list[np.ndarray] = []
        matched_img: list[np.ndarray] = []

        for i, p2 in enumerate(proj2d):
            dists = np.linalg.norm(blob_xy - p2, axis=1)
            best_j = int(np.argmin(dists))
            if best_j not in used_blobs and dists[best_j] <= max_match_px:
                used_blobs.add(best_j)
                matched_obj.append(vis_obj[i])
                matched_img.append(blob_xy[best_j])

        if len(matched_obj) < 4:
            return None

        obj_arr = np.array(matched_obj, dtype=np.float64)
        img_arr = np.array(matched_img, dtype=np.float64)
        ok, rvec, tvec = cv2.solvePnP(
            obj_arr,
            img_arr,
            self.cam_matrix,
            self.dist_coeffs,
            rvec=rvec_init.copy(),
            tvec=tvec_init.copy(),
            useExtrinsicGuess=True,
            flags=cv2.SOLVEPNP_ITERATIVE,
        )
        if not ok:
            return None

        reproj, _ = cv2.projectPoints(obj_arr, rvec, tvec, self.cam_matrix, self.dist_coeffs)
        err = float(np.mean(np.linalg.norm(reproj.reshape(-1, 2) - img_arr, axis=1)))
        if err > 10.0:
            return None
        return (rvec, tvec, len(matched_obj), err)

    def _bootstrap_front_face(
        self, blobs: list[tuple[float, float, float]]
    ) -> Optional[tuple[np.ndarray, np.ndarray, int, float]]:
        """Cold acquisition using the 4 largest blobs (28-30mm front kite) via SQPNP."""
        if cv2 is None or len(blobs) < 4:
            return None

        # Front dots have ~2.5x the area of side dots, so they sit at the top of area-sorted blobs!
        pts_top = [(b[0], b[1]) for b in blobs[:6]]
        best_err = float("inf")
        best_pose: Optional[tuple[np.ndarray, np.ndarray]] = None

        for quad in itertools.combinations(pts_top, 4):
            q = np.array(quad, dtype=np.float64)
            pair_dists = [
                (np.linalg.norm(q[i] - q[j]), i, j)
                for i in range(4)
                for j in range(i + 1, 4)
            ]
            pair_dists.sort(reverse=True)
            _, a, b = pair_dists[0]
            others = [k for k in range(4) if k not in (a, b)]
            c, d = others[0], others[1]

            # F0 (300mm) and F3 (30mm) are always the farthest pair on the front kite (270mm)
            for perm in ((a, c, d, b), (a, d, c, b), (b, c, d, a), (b, d, c, a)):
                img_pts = q[list(perm)]
                ok, rvec, tvec = cv2.solvePnP(
                    self.front_obj_pts,
                    img_pts,
                    self.cam_matrix,
                    self.dist_coeffs,
                    flags=cv2.SOLVEPNP_SQPNP,
                )
                if not ok:
                    continue
                tz = float(tvec[2, 0])
                if tz < 0.5 or tz > 5.5:
                    continue

                proj, _ = cv2.projectPoints(
                    self.front_obj_pts, rvec, tvec, self.cam_matrix, self.dist_coeffs
                )
                err = float(np.mean(np.linalg.norm(proj.reshape(-1, 2) - img_pts, axis=1)))
                if err < best_err:
                    best_err = err
                    best_pose = (rvec, tvec)

        if best_pose is None or best_err > 12.0:
            return None

        # Immediately try pulling in any visible side-edge dots for full non-coplanar 3D accuracy!
        refined = self._refine_with_all_visible_markers(
            blobs, best_pose[0], best_pose[1], max_match_px=20.0
        )
        if refined is not None:
            return refined
        return (best_pose[0], best_pose[1], 4, best_err)

    def process_frame(self, gray: np.ndarray, ts_sec: float) -> Optional[dict]:
        blobs = self.detect_marker_centroids(gray)
        if len(blobs) < 4 or cv2 is None:
            return None

        solved: Optional[tuple[np.ndarray, np.ndarray, int, float]] = None

        # Fast temporal lock: project previous frame's 11-dot model (front + side edges!) first
        if (
            self._last_rvec is not None
            and self._last_tvec is not None
            and self._last_ts is not None
            and (ts_sec - self._last_ts) < 0.08
        ):
            solved = self._refine_with_all_visible_markers(
                blobs, self._last_rvec, self._last_tvec, max_match_px=34.0
            )

        if solved is None:
            solved = self._bootstrap_front_face(blobs)

        if solved is None:
            return None

        rvec, tvec, matched_count, reproj_err = solved
        self._last_rvec = rvec
        self._last_tvec = tvec

        R_bat_in_cam, _ = cv2.Rodrigues(rvec)
        t_bat_in_cam = tvec.reshape(3)

        R_world = self.R_cam_to_world @ R_bat_in_cam
        pos_world = (
            self.R_cam_to_world @ t_bat_in_cam
            + self.t_cam_origin_world
            + self.zero_offset_world
        )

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
        confidence = max(0.1, min(1.0, 1.0 - reproj_err / 12.0))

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
            "markers_visible": matched_count,
            "confidence": round(confidence, 3),
        }
