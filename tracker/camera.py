"""High-FPS USB global shutter camera wrapper + 240Hz synthetic swing generator.

Supports budget global shutter USB UVC cameras (OV9281 / Arducam / ELP 120-240fps)
with manual exposure locking to eliminate motion blur on fast cricket swings.
Also includes a zero-hardware SyntheticSwingSource so you can test the exact
Python -> WebSocket -> WebGL pipeline before the camera arrives!
"""

from __future__ import annotations

import math
import time
from typing import Optional

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None


class GlobalShutterCamera:
    """Thin high-FPS UVC capture wrapper tuned for monochrome/IR global shutter cams."""

    def __init__(
        self,
        device_index: int = 0,
        width: int = 640,
        height: int = 480,
        fps: int = 240,
        exposure: float = -8.0,
    ) -> None:
        if cv2 is None:
            raise RuntimeError("opencv-python is not installed. Run: pip install -r requirements.txt")

        self.cap = cv2.VideoCapture(device_index, cv2.CAP_ANY)
        if not self.cap.isOpened():
            raise RuntimeError(f"Could not open USB camera index {device_index}")

        # Request MJPG (required by most 120-240fps USB 2.0 global shutter cameras like OV9281)
        self.cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
        self.cap.set(cv2.CAP_PROP_FPS, fps)
        # Disable auto-exposure and lock short shutter so markers stay razor-sharp during 100kph swings
        self.cap.set(cv2.CAP_PROP_AUTO_EXPOSURE, 0.25)
        self.cap.set(cv2.CAP_PROP_EXPOSURE, exposure)
        self.cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)

    def read_gray(self) -> tuple[bool, Optional["cv2.typing.MatLike"], float]:
        ok, frame = self.cap.read()
        ts = time.perf_counter()
        if not ok or frame is None:
            return False, None, ts
        if frame.ndim == 3:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        else:
            gray = frame
        return True, gray, ts

    def release(self) -> None:
        self.cap.release()


def euler_yxz_to_quat(pitch: float, yaw: float, roll: float) -> tuple[float, float, float, float]:
    """Convert YXZ Euler angles (matching Three.js Euler 'YXZ') to unit quaternion [x,y,z,w]."""
    c1, s1 = math.cos(pitch * 0.5), math.sin(pitch * 0.5)
    c2, s2 = math.cos(yaw * 0.5), math.sin(yaw * 0.5)
    c3, s3 = math.cos(roll * 0.5), math.sin(roll * 0.5)

    x = s1 * c2 * c3 + c1 * s2 * s3
    y = c1 * s2 * c3 - s1 * c2 * s3
    z = c1 * c2 * s3 - s1 * s2 * c3
    w = c1 * c2 * c3 + s1 * s2 * s3
    return (x, y, z, w)


class SyntheticSwingSource:
    """Streams realistic 240Hz bat stance + on-demand cricket swings with zero hardware."""

    def __init__(self) -> None:
        self.handedness = "RHB"
        self._swing_start: Optional[float] = None
        self._swing_shot = "cover_drive"
        self._swing_dur = 0.36
        self._prev_pos = (0.30, 0.38, 0.22)
        self._prev_t = time.perf_counter()

    def trigger_swing(self, shot: str = "cover_drive") -> None:
        self._swing_shot = shot
        self._swing_start = time.perf_counter()

    def sample(self) -> dict:
        now = time.perf_counter()
        dt = max(1e-4, now - self._prev_t)
        off = 1.0 if self.handedness == "RHB" else -1.0

        if self._swing_start is not None:
            u = (now - self._swing_start) / self._swing_dur
            if u >= 1.0:
                self._swing_start = None
                u = 1.0

            # Smooth backswing -> impact (u=0.45) -> follow-through
            yaw = -0.48 * off if self._swing_shot == "cover_drive" else 0.0
            pitch = -0.75 + u * 1.65
            x = (0.42 * off) * (1 - u) + (-0.18 * off) * u
            y = 0.92 * (1 - u) ** 2 + 0.52 * 2 * (1 - u) * u + 1.05 * u * u
            z = 0.52 * (1 - u) + (-0.65) * u
            pos = (x, y, z)
            quat = euler_yxz_to_quat(pitch, yaw * min(1.0, u * 1.6), -0.14 * off)
        else:
            # Subtle realistic guard stance tap (handle closer to batter, toe out toward off side)
            tap = abs(math.sin(now * 3.0)) * 0.035
            pos = (0.24 * off, 0.42 + tap, -0.10)
            quat = euler_yxz_to_quat(-0.18, -0.26 * off, 0.24 * off)

        vel = (
            (pos[0] - self._prev_pos[0]) / dt,
            (pos[1] - self._prev_pos[1]) / dt,
            (pos[2] - self._prev_pos[2]) / dt,
        )
        self._prev_pos = pos
        self._prev_t = now

        return {
            "pos_m": pos,
            "quat": quat,
            "vel_mps": vel,
            "ang_vel_rps": (0.0, 0.0, 0.0),
            "markers_visible": 4,
            "confidence": 1.0,
        }
