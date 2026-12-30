"""Shared WebSocket protocol for Ralf's Cricket bat pose streaming."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
import time
from typing import Any, Literal


PROTOCOL_VERSION = 1

SourceType = Literal["tracker", "synthetic", "mouse", "preset"]


@dataclass
class BatPoseFrame:
    """Single 6-DoF bat pose sample in the Living-Room Crease coordinate frame.

    Coordinate frame (right-handed, Three.js compatible):
      - Origin (0, 0, 0): center of striker's popping crease on the ground
      - +X: Batter's right when facing the TV/bowler (Off-side for RHB)
      - +Y: Vertical up (ground = 0)
      - -Z: Down the pitch toward the TV / bowler
      - Quaternion [x, y, z, w]: Identity means bat upright, striking face facing -Z
    """

    type: Literal["bat_pose"] = "bat_pose"
    v: int = PROTOCOL_VERSION
    ts_ms: float = 0.0
    seq: int = 0
    detected: bool = False
    confidence: float = 0.0
    pos_m: tuple[float, float, float] = (0.0, 0.55, 0.0)
    quat: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 1.0)
    vel_mps: tuple[float, float, float] = (0.0, 0.0, 0.0)
    ang_vel_rps: tuple[float, float, float] = (0.0, 0.0, 0.0)
    markers_visible: int = 0
    fps: float = 0.0
    source: SourceType = "tracker"
    marker_world_m: list[tuple[float, float, float]] = field(default_factory=list)

    def to_json(self) -> str:
        return json.dumps(asdict(self), separators=(",", ":"))


@dataclass
class TrackerStatusMessage:
    """Server status and calibration metadata pushed on connect or change."""

    type: Literal["status"] = "status"
    v: int = PROTOCOL_VERSION
    ts_ms: float = field(default_factory=lambda: time.time() * 1000.0)
    mode: Literal["camera", "simulate"] = "simulate"
    target_fps: int = 240
    measured_fps: float = 0.0
    camera_mount: Literal["below_tv", "above_tv"] = "below_tv"
    camera_height_m: float = 0.85
    camera_distance_m: float = 2.40
    camera_pitch_deg: float = 6.0
    calibrated: bool = False
    handedness: Literal["RHB", "LHB"] = "RHB"
    bat_length_m: float = 0.62

    def to_json(self) -> str:
        return json.dumps(asdict(self), separators=(",", ":"))


def parse_client_command(raw: str) -> dict[str, Any] | None:
    """Parse an incoming JSON command from the WebGL client."""
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and isinstance(data.get("cmd"), str):
            return data
    except json.JSONDecodeError:
        return None
    return None
