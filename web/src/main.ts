import './styles/main.css';
import * as THREE from 'three';
import type { BowlingConfig, DevSwingConfig } from './types/cricket';
import { StadiumScene } from './scene/stadium';
import { BatRig } from './scene/batRig';
import { BallVisuals } from './scene/ballVisuals';
import { StadiumActors } from './scene/actors';
import { CameraRig } from './scene/cameraRig';
import { MatchEngine } from './engine/matchEngine';
import { SoundEngine } from './audio/soundEngine';
import { TrackerClient } from './input/trackerClient';
import { DevSwingInput, SHOT_PRESETS } from './input/devInput';
import { WebcamBatTracker } from './input/webcamTracker';
import { BroadcastHud } from './ui/hud';

function bootstrap(): void {
  const container = document.getElementById('canvas-container')!;
  const hudRoot = document.getElementById('hud-root')!;

  // 1. WebGL Renderer (tuned for crisp high-DPI living-room TVs)
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    46,
    window.innerWidth / window.innerHeight,
    0.1,
    380
  );

  // 2. Build 3D World
  const stadium = new StadiumScene(scene);
  const batRig = new BatRig(scene);
  const ballVisuals = new BallVisuals(scene);
  const actors = new StadiumActors(scene);
  const cameraRig = new CameraRig(camera);
  const sound = new SoundEngine();

  // 3. Mutable Configurations (friendly 92 km/h starter medium pace; crank up to 148 in Bowl tab)
  const bowlingConfig: BowlingConfig = {
    style: 'mixed',
    pace: 'medium',
    line: 'auto',
    length: 'auto',
    speedKph: 92,
    autoBowl: false,
  };

  const devConfig: DevSwingConfig = {
    timingOffsetMs: 0,
    batSpeedKph: 85,
    loftBiasDeg: 0,
    showMarkersDebug: false,
    showTrajectory: true,
    handedness: 'RHB',
  };

  // 4. Match & Physics Engine
  let hud: BroadcastHud;
  const match = new MatchEngine({
    onPitchBounce: (x, z, length) => {
      ballVisuals.showBounceMarker(x, z, length);
      sound.playPitchBounce();
    },
    onBatHit: (telemetry) => {
      sound.playBatHit(telemetry.contactZone, telemetry.exitSpeedKph);
    },
    onBowled: (ballPos, ballVel) => {
      stadium.shatterStrikerStumps(ballPos, ballVel);
      sound.playBowledTimber();
    },
    onOutcome: (outcome) => {
      sound.playOutcomeSting(outcome);
    },
    onStateChange: (state) => {
      hud?.updateMatch(state);
    },
  });

  // 5. Hardware WebSocket Bridge + Browser Webcam Yellow-Bat Tracker + Mouse/Preset Simulator
  const tracker = new TrackerClient((status) => {
    hud?.updateTracker(status);
  });
  if (localStorage.getItem('ralfs_tracker_autoconnect') === '1') {
    tracker.connect('ws://localhost:8765');
  }

  const webcam = new WebcamBatTracker(devConfig.handedness, (stats) => {
    hud?.updateWebcamStats(stats);
  });

  const devInput = new DevSwingInput(container, devConfig, (active, x0, y0, x1, y1) => {
    hud?.drawSwipeVector(active, x0, y0, x1, y1);
  });

  // 6. Broadcast HUD
  const startNextDelivery = () => {
    sound.unlock();
    if (match.state.phase === 'match_over') {
      match.restartMatch();
    }
    stadium.resetStrikerStumps();
    actors.resetFielders();
    ballVisuals.clearTrails();
    devInput.clearScheduled();
    match.startDelivery(bowlingConfig, devConfig.handedness);
  };

  hud = new BroadcastHud(
    hudRoot,
    match.state,
    bowlingConfig,
    devConfig,
    tracker.status,
    {
      onBowlNow: startNextDelivery,
      onRestart: () => {
        sound.unlock();
        stadium.resetStrikerStumps();
        actors.resetFielders();
        ballVisuals.clearTrails();
        devInput.clearScheduled();
        match.restartMatch();
      },
      onSetMode: (mode) => {
        stadium.resetStrikerStumps();
        actors.resetFielders();
        ballVisuals.clearTrails();
        match.setMode(mode);
      },
      onSetCamera: (cam) => cameraRig.setMode(cam),
      onToggleMute: () => {
        sound.muted = !sound.muted;
        return sound.muted;
      },
      onUpdateBowling: (patch) => {
        Object.assign(bowlingConfig, patch);
        hud.updateConfigs(bowlingConfig, devConfig);
      },
      onUpdateDevSwing: (patch) => {
        Object.assign(devConfig, patch);
        batRig.setDebugMarkers(devConfig.showMarkersDebug);
        ballVisuals.setTrajectoryVisible(devConfig.showTrajectory);
        if (patch.handedness) {
          tracker.setHandedness(patch.handedness);
          webcam.config.handedness = patch.handedness;
        }
        hud.updateConfigs(bowlingConfig, devConfig);
      },
      onTriggerPreset: (preset) => {
        sound.unlock();
        if (match.state.phase === 'ready' || match.state.phase === 'result') {
          startNextDelivery();
        }
        devInput.triggerPreset(preset, match.activeBall);
      },
      onConnectTracker: (url) => {
        localStorage.setItem('ralfs_tracker_autoconnect', '1');
        tracker.connect(url);
      },
      onCalibrateTracker: () => tracker.calibrateZero(),
      onTriggerRemoteSimSwing: () => tracker.triggerRemoteSyntheticSwing('cover_drive'),
      onToggleWebcam: async (debugCanvas) => {
        sound.unlock();
        if (webcam.isActive()) {
          webcam.stop();
          return false;
        }
        webcam.attachDebugCanvas(debugCanvas);
        const ok = await webcam.start();
        if (ok) {
          // Default hands-free Auto-Bowl ON when switching to webcam bat so player can step back!
          bowlingConfig.autoBowl = true;
          hud.updateConfigs(bowlingConfig, devConfig);
        }
        return ok;
      },
      onWebcamPickColor: (nx, ny) => webcam.sampleColorAtNormalized(nx, ny),
      onWebcamZeroStance: () => webcam.calibrateStance(),
      onWebcamToggleBg: () => {
        if (webcam.stats.hasBackground) {
          webcam.clearBackground();
          return false;
        }
        return webcam.captureBackground();
      },
      onWebcamTolerance: (tolDeg) => {
        webcam.config.hueTolerance = tolDeg;
      },
    }
  );

  // 7. Keyboard Shortcuts (Living-Room / Dev Play)
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Space') {
      e.preventDefault();
      startNextDelivery();
    } else if (e.code === 'Tab') {
      e.preventDefault();
      hud.toggleDrawer();
    } else if (e.key.toLowerCase() === 'v') {
      hud.cycleCamera();
    } else if (e.key >= '1' && e.key <= '7') {
      const idx = Number(e.key) - 1;
      const preset = SHOT_PRESETS[idx];
      if (preset) {
        sound.unlock();
        if (match.state.phase === 'ready' || match.state.phase === 'result') {
          startNextDelivery();
        }
        devInput.triggerPreset(preset.id, match.activeBall);
      }
    }
  });

  // Resize handler
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // 8. Main Animation & 240Hz Physics Loop
  let lastTime = performance.now();
  const fallbackBallPos = new THREE.Vector3(0, 1.0, -17.68);
  const zeroSpin = new THREE.Vector3();

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    // Input Priority:
    //  1. Live 240Hz Python Global-Shutter USB Tracker (ws://localhost:8765)
    //  2. Browser Webcam Foam-Bat Tracker (when enabled & bat detected)
    //  3. Mouse / Preset Simulator
    const webcamPose = webcam.isActive() ? webcam.samplePose(now) : null;
    const usingWebcam = Boolean(webcamPose && webcamPose.detected);

    const pose = tracker.isStreamingLive()
      ? tracker.latestPose!
      : usingWebcam
        ? webcamPose!
        : devInput.samplePose(dt, match.activeBall);

    batRig.applyPose(pose);

    // Step cricket match & 240Hz physics (give generous 2D-depth margin in single-webcam mode)
    match.update(
      dt,
      batRig.currentPos,
      batRig.currentQuat,
      batRig.currentVel,
      batRig.currentAngVel,
      bowlingConfig.autoBowl,
      bowlingConfig,
      devConfig.handedness,
      (ballPos, ballVel, bouncedAfterHit, stepDt) => {
        const res = actors.updateFieldersForBall(ballPos, ballVel, bouncedAfterHit, stepDt);
        if (!res) return null;
        return { fielderName: res.fielder.name, isCatch: res.isCatch };
      },
      usingWebcam ? 0.16 : 0
    );

    // Animate bowler run-up
    const offSign = devConfig.handedness === 'RHB' ? 1 : -1;
    actors.setBowlerRunup(
      match.state.phase === 'ready' ? 0 : match.runupProgress,
      0.42 * offSign
    );

    // Update destructible stumps physics
    stadium.update(dt);

    // Update 3D ball visuals
    const ballActive =
      match.activeBall !== null &&
      (match.state.phase === 'in_flight' ||
        match.state.phase === 'in_play' ||
        match.state.phase === 'result');

    if (match.activeBall && ballActive) {
      ballVisuals.updateBall(
        match.activeBall.pos,
        match.activeBall.spin,
        dt,
        true,
        match.activeBall.hitByBat
      );
    } else {
      ballVisuals.updateBall(fallbackBallPos, zeroSpin, dt, false, false);
    }

    // Update live top-center Timing Meter so the batter knows exactly when to swing
    const approaching =
      match.state.phase === 'in_flight' &&
      match.activeBall !== null &&
      !match.activeBall.hitByBat;
    if (approaching && match.activeBall) {
      const ballZ = match.activeBall.pos.z;
      const progress = THREE.MathUtils.clamp((ballZ - -17.68) / (1.5 - -17.68), 0, 1);
      // Green "SWING NOW!" zone corresponds to ~0.34s..0.05s before crease arrival
      const inSweet = progress >= 0.56 && progress <= 0.84;
      hud.updateTimingMeter(true, progress, inSweet);
    } else {
      hud.updateTimingMeter(false, 0, false);
    }

    // Show quick onboarding guide only before the first couple deliveries
    hud.setGuideVisible(
      !webcam.isActive() && match.state.phase === 'ready' && match.state.ballsBowled < 3
    );

    // Update TV camera rig
    cameraRig.update(
      dt,
      match.state.phase,
      match.activeBall ? match.activeBall.pos : fallbackBallPos,
      Boolean(match.activeBall?.hitByBat)
    );

    renderer.render(scene, camera);
  };

  requestAnimationFrame(animate);
}

bootstrap();
