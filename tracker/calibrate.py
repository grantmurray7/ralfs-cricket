#!/usr/bin/env python3
"""Quick utility to print the half-size bat marker placement blueprint and test camera FPS."""

from __future__ import annotations

import argparse
import time

from bat_model import DEFAULT_BAT
from camera import GlobalShutterCamera


def print_marker_blueprint() -> None:
    print("\n=== Ralf's Cricket — Decathlon Foam Bat 11-Dot Spec ===")
    print(
        f"Blade: {DEFAULT_BAT.blade_length_m * 1000:.0f} mm long | "
        f"{DEFAULT_BAT.blade_width_top_m * 1000:.0f} -> {DEFAULT_BAT.blade_width_bottom_m * 1000:.0f} mm wide | "
        f"{DEFAULT_BAT.blade_thickness_m * 1000:.0f} mm thick"
    )
    print("Measured from bottom TOE (sweet spot = 130 mm above toe):\n")
    for m in DEFAULT_BAT.all_markers:
        from_toe_mm = (m.pos_m[1] + DEFAULT_BAT.sweet_spot_from_toe_m) * 1000.0
        x_mm = m.pos_m[0] * 1000.0
        z_mm = m.pos_m[2] * 1000.0
        print(
            f"  {m.name:3s} [{m.face:5s}, {m.diameter_mm:2.0f}mm]: "
            f"{from_toe_mm:5.0f} mm from toe | x={x_mm:+6.1f} mm | z={z_mm:+5.1f} mm"
        )
    print()


def benchmark_camera(index: int, fps: int, seconds: float = 3.0) -> None:
    cam = GlobalShutterCamera(device_index=index, fps=fps)
    frames = 0
    t0 = time.perf_counter()
    try:
        while time.perf_counter() - t0 < seconds:
            ok, _, _ = cam.read_gray()
            if ok:
                frames += 1
    finally:
        cam.release()
    elapsed = time.perf_counter() - t0
    print(f"Camera {index} measured capture rate: {frames / elapsed:.1f} FPS over {elapsed:.2f}s")


def main() -> None:
    p = argparse.ArgumentParser(description="Ralf's Cricket marker blueprint & camera FPS tester")
    p.add_argument("--camera", type=int, default=None, help="Optional USB camera index to benchmark FPS")
    p.add_argument("--fps", type=int, default=240)
    args = p.parse_args()

    print_marker_blueprint()
    if args.camera is not None:
        benchmark_camera(args.camera, args.fps)


if __name__ == "__main__":
    main()
