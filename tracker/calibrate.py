#!/usr/bin/env python3
"""Quick utility to print the half-size bat marker placement blueprint and test camera FPS."""

from __future__ import annotations

import argparse
import time

from bat_model import DEFAULT_BAT
from camera import GlobalShutterCamera


def print_marker_blueprint() -> None:
    print("\n=== Ralf's Cricket — Half-Size Bat Marker Placement Blueprint ===")
    print(f"Bat length: {DEFAULT_BAT.total_length_m * 1000:.0f} mm  |  Blade: {DEFAULT_BAT.blade_length_m * 1000:.0f} x {DEFAULT_BAT.blade_width_m * 1000:.0f} mm")
    print("Place 4 circular retroreflective / IR-reflective dots (12-15 mm diameter) on the FRONT striking face:")
    print("Measured from the bottom TOE of the bat (sweet spot is 130 mm above toe):\n")
    for idx, (name, (x, y, _)) in enumerate(zip(DEFAULT_BAT.marker_names, DEFAULT_BAT.markers_m)):
        from_toe_mm = (y + DEFAULT_BAT.sweet_spot_from_toe_m) * 1000.0
        horiz_mm = x * 1000.0
        side = "center" if abs(horiz_mm) < 1 else (f"{abs(horiz_mm):.0f} mm RIGHT of center" if horiz_mm > 0 else f"{abs(horiz_mm):.0f} mm LEFT of center")
        print(f"  M{idx} ({name:14s}): {from_toe_mm:5.0f} mm up from toe, {side}")
    print("\nNote: M1 and M2 are intentionally offset by 40 mm vertically so monochrome/IR cameras")
    print("      resolve all 4 markers uniquely without needing colored dots.\n")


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
