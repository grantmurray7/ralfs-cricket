# Ralf's Cricket

A living-room TV WebGL cricket simulator paired with a 120–240 FPS USB global-shutter OpenCV bat tracker.

Stand in front of your TV with a half-size cricket bat marked with 4 passive retroreflective/IR dots, face pace, swing, and spin deliveries down a stylized 3D pitch, and watch every drive, edge, catch, four, and six play out across the oval.

## Architecture

- **`web/`** — Three.js + TypeScript + Vite WebGL simulator:
  - Stylized 3D cricket stadium with mowed turf, clay pitch, white bowler sightscreen, floodlights, animated bowler, 10 AI fielders, and destructible physics stumps.
  - 240 Hz fixed-timestep ball aerodynamics (fast seam, inswing, outswing, off-spin, leg-spin, bounce restitution, spin/seam kick).
  - Continuous swept-OBB 3D bat-ball collision with sweet-spot vs. toe/high/edge physics and impact telemetry (bat speed, exit velocity, launch angle, timing ms, predicted carry).
  - Playable **2-Over Chase**, **5-Over Chase**, and **Net Practice** modes with broadcast scorebug, Hawkeye 3D trails, live SVG Wagon Wheel, and procedural Web Audio sound effects.
  - Built-in **Dev Simulator** (Mouse/Touch swipe swings + 7 auto-timed shot presets `1`–`7` with Timing, Bat Speed, and Loft sliders) so you can play immediately without hardware.
- **`tracker/`** — Local Python/OpenCV 6-DoF bat pose tracker streaming `BatPoseFrame` JSON over `ws://localhost:8765`:
  - Asymmetric 4-marker passive retroreflective/IR layout designed for monochrome global-shutter USB UVC cameras (e.g. OV9281 120–240 FPS) mounted below or above the TV.
  - Includes `--simulate` mode to stream 240 Hz synthetic swings over WebSocket before hardware arrives.

## Quick Start

### 1. Run the WebGL App Locally

```bash
cd web
npm install
npm run dev
```

### 2. Run the Local Python Bat Tracker (on your living-room PC)

```bash
cd tracker
pip install -r requirements.txt

# Print the 4-dot marker placement blueprint for your half-size bat:
python calibrate.py

# Test end-to-end WebSocket pipeline without hardware:
python server.py --simulate --fps 240

# Run live with a USB global-shutter camera mounted below the TV:
python server.py --camera 0 --fps 240 --mount below_tv --height-m 0.85 --distance-m 2.40 --pitch-deg 6
```

Modern browsers allow an HTTPS-hosted WebGL page (e.g. your Coolify deployment) to connect directly to `ws://localhost:8765` on your living-room PC.

## Controls (No Hardware Needed)

- **`Space`** — Bowl next delivery
- **Click & Drag / Flick** — Swing the 3D bat in real time (direction = off/leg angle, upward = loft, speed = bat speed)
- **Keys `1`–`7`** — Auto-timed synthetic shots (Straight Drive, Cover Drive, Pull Shot, Leg Glance, Lofted Six, Forward Block, Outside Edge)
- **`V`** — Cycle camera view (Batter Eye / Broadcast / Side-On)
- **`Tab`** — Toggle Coach & Simulator drawer
