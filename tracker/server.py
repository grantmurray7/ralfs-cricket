#!/usr/bin/env python3
"""Ralf's Cricket — Local 240Hz Global-Shutter Bat Tracker WebSocket Server.

Streams 6-DoF bat poses to the WebGL simulator (local or hosted on Coolify)
over ws://localhost:8765.

Usage:
  # Test end-to-end pipeline right now without a camera:
  python server.py --simulate --fps 240

  # Run live with a USB global-shutter camera (e.g. OV9281):
  python server.py --camera 0 --fps 240 --mount below_tv --height 0.85 --distance 2.4 --pitch 6
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import time
from typing import Set

import websockets
from websockets.server import WebSocketServerProtocol

from camera import GlobalShutterCamera, SyntheticSwingSource
from pose_estimator import BatPoseEstimator, CameraCalibration
from protocol import BatPoseFrame, TrackerStatusMessage, parse_client_command

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s")
log = logging.getLogger("ralfs-tracker")


class TrackerServer:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.clients: Set[WebSocketServerProtocol] = set()
        self.seq = 0
        self.measured_fps = float(args.fps)
        self.handedness = "RHB"

        self.calib = CameraCalibration(
            width=args.width,
            height=args.height,
            mount=args.mount,
            height_m=args.height_m,
            distance_m=args.distance_m,
            pitch_deg=args.pitch_deg,
        )
        self.estimator = BatPoseEstimator(
            self.calib, mode=args.mode, threshold=args.threshold
        )
        self.synthetic = SyntheticSwingSource()
        self.cam: GlobalShutterCamera | None = None

        if not args.simulate:
            self.cam = GlobalShutterCamera(
                device_index=args.camera,
                width=args.width,
                height=args.height,
                fps=args.fps,
                exposure=args.exposure,
            )

    def make_status_msg(self) -> str:
        return TrackerStatusMessage(
            mode="simulate" if self.args.simulate else "camera",
            target_fps=self.args.fps,
            measured_fps=round(self.measured_fps, 1),
            camera_mount=self.args.mount,
            camera_height_m=self.args.height_m,
            camera_distance_m=self.args.distance_m,
            camera_pitch_deg=self.args.pitch_deg,
            calibrated=self.estimator.calibrated,
            handedness=self.handedness,
        ).to_json()

    async def handle_client(self, ws: WebSocketServerProtocol) -> None:
        self.clients.add(ws)
        log.info("WebGL client connected (%d total)", len(self.clients))
        try:
            await ws.send(self.make_status_msg())
            async for raw in ws:
                cmd = parse_client_command(str(raw))
                if not cmd:
                    continue
                name = cmd["cmd"]
                if name == "calibrate_zero":
                    ok = self.estimator.calibrate_stance_zero()
                    log.info("Stance zero calibration: %s", "OK" if ok else "No bat detected yet")
                    await self.broadcast(self.make_status_msg())
                elif name == "set_handedness":
                    hand = cmd.get("handedness", "RHB")
                    if hand in ("RHB", "LHB"):
                        self.handedness = hand
                        self.synthetic.handedness = hand
                        await self.broadcast(self.make_status_msg())
                elif name == "trigger_synthetic_swing":
                    shot = str(cmd.get("shot", "cover_drive"))
                    self.synthetic.trigger_swing(shot)
        except websockets.ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)
            log.info("WebGL client disconnected (%d remaining)", len(self.clients))

    async def broadcast(self, message: str) -> None:
        if not self.clients:
            return
        await asyncio.gather(*(c.send(message) for c in list(self.clients)), return_exceptions=True)

    async def capture_loop(self) -> None:
        period = 1.0 / max(15, self.args.fps)
        fps_window_start = time.perf_counter()
        fps_frames = 0

        while True:
            t0 = time.perf_counter()

            if self.args.simulate:
                sample = self.synthetic.sample()
                frame = BatPoseFrame(
                    ts_ms=time.time() * 1000.0,
                    seq=self.seq,
                    detected=True,
                    confidence=sample["confidence"],
                    pos_m=sample["pos_m"],
                    quat=sample["quat"],
                    vel_mps=sample["vel_mps"],
                    ang_vel_rps=sample["ang_vel_rps"],
                    markers_visible=sample["markers_visible"],
                    fps=round(self.measured_fps, 1),
                    source="synthetic",
                )
            else:
                assert self.cam is not None
                ok, gray, ts_sec = self.cam.read_gray()
                if not ok or gray is None:
                    await asyncio.sleep(0.002)
                    continue
                res = self.estimator.process_frame(gray, ts_sec)
                if res is not None:
                    frame = BatPoseFrame(
                        ts_ms=time.time() * 1000.0,
                        seq=self.seq,
                        detected=True,
                        confidence=res["confidence"],
                        pos_m=res["pos_m"],
                        quat=res["quat"],
                        vel_mps=res["vel_mps"],
                        ang_vel_rps=res["ang_vel_rps"],
                        markers_visible=res["markers_visible"],
                        fps=round(self.measured_fps, 1),
                        source="tracker",
                    )
                else:
                    frame = BatPoseFrame(
                        ts_ms=time.time() * 1000.0,
                        seq=self.seq,
                        detected=False,
                        confidence=0.0,
                        fps=round(self.measured_fps, 1),
                        source="tracker",
                    )

            self.seq += 1
            fps_frames += 1

            now = time.perf_counter()
            if now - fps_window_start >= 1.0:
                self.measured_fps = fps_frames / (now - fps_window_start)
                fps_frames = 0
                fps_window_start = now

            if self.clients:
                await self.broadcast(frame.to_json())

            elapsed = time.perf_counter() - t0
            sleep_for = period - elapsed
            if sleep_for > 0:
                await asyncio.sleep(sleep_for)
            else:
                await asyncio.sleep(0)

    async def run(self) -> None:
        log.info(
            "Starting Ralf's Cricket Tracker on ws://%s:%d (mode=%s, target=%d Hz)",
            self.args.host,
            self.args.port,
            "simulate" if self.args.simulate else f"camera:{self.args.camera}",
            self.args.fps,
        )
        async with websockets.serve(self.handle_client, self.args.host, self.args.port):
            await self.capture_loop()


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Ralf's Cricket 240Hz Bat Tracker Server")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--simulate", action="store_true", help="Stream synthetic 240Hz swings without a camera")
    p.add_argument("--camera", type=int, default=0, help="USB camera device index")
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=800)
    p.add_argument("--fps", type=int, default=120)
    p.add_argument("--mode", choices=["dark_dots", "bright_ir"], default="dark_dots", help="dark_dots for matte black dots on yellow bat, bright_ir for IR/retroreflective")
    p.add_argument("--exposure", type=float, default=-7.0, help="Manual UVC exposure value")
    p.add_argument("--threshold", type=int, default=215, help="Retroreflective/IR blob brightness threshold")
    p.add_argument("--mount", choices=["below_tv", "above_tv"], default="below_tv")
    p.add_argument("--height-m", type=float, default=0.85, help="Camera mount height above floor (m)")
    p.add_argument("--distance-m", type=float, default=2.40, help="Camera to batter crease distance (m)")
    p.add_argument("--pitch-deg", type=float, default=6.0, help="Camera upward tilt angle (deg)")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    server = TrackerServer(args)
    try:
        asyncio.run(server.run())
    except KeyboardInterrupt:
        log.info("Tracker stopped.")
    finally:
        if server.cam is not None:
            server.cam.release()


if __name__ == "__main__":
    main()
