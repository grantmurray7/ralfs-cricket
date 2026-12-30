import * as THREE from 'three';
import type {
  BatPoseFrame,
  DevSwingConfig,
  ShotPresetId,
} from '../types/cricket';
import type { ActiveDelivery } from '../engine/ballPhysics';

interface SwingArc {
  name: string;
  duration: number;
  elapsed: number;
  backliftT: number; // 0 -> backliftT: lift bat into shot-specific backlift
  impactT: number; // backliftT -> impactT: curved accelerating strike into ball
  followT: number; // impactT -> followT: sweeping follow-through; followT -> 1.0: hold finish pose
  entryPos: THREE.Vector3;
  backliftPos: THREE.Vector3;
  downCtrlPos: THREE.Vector3;
  impactPos: THREE.Vector3;
  followCtrlPos: THREE.Vector3;
  followPos: THREE.Vector3;
  entryEuler: THREE.Euler;
  backliftEuler: THREE.Euler;
  impactEuler: THREE.Euler;
  followEuler: THREE.Euler;
  peakSpeedMps: number;
  source: 'mouse' | 'preset';
}

export const SHOT_PRESETS: {
  id: ShotPresetId;
  label: string;
  key: string;
}[] = [
  { id: 'straight_drive', label: 'Straight Drive', key: '1' },
  { id: 'cover_drive', label: 'Cover Drive', key: '2' },
  { id: 'pull_shot', label: 'Pull Shot', key: '3' },
  { id: 'leg_glance', label: 'Leg Glance', key: '4' },
  { id: 'lofted_six', label: 'Lofted Six', key: '5' },
  { id: 'defensive_block', label: 'Forward Block', key: '6' },
  { id: 'outside_edge', label: 'Outside Edge', key: '7' },
];

/**
 * Dev Input & Synthetic Swing Simulator.
 * Lets you play-test Ralf's Cricket right away with:
 *   1. Interactive Mouse/Touch Swipe anywhere on the viewport to swing the 3D bat
 *   2. 7 Biomechanical Synthetic Shot Presets (Keys 1-7 or HUD buttons) that auto-time
 *      to the incoming delivery + your Timing Offset / Bat Speed / Loft sliders!
 */
export class DevSwingInput {
  private seq = 1;
  private activeSwing: SwingArc | null = null;
  private scheduledPreset: {
    preset: ShotPresetId;
    fireAtElapsed: number;
  } | null = null;

  // Mouse swipe tracking state
  private isDragging = false;
  private dragSwingFired = false;
  private dragStart = new THREE.Vector2();
  private dragCurrent = new THREE.Vector2();
  private dragStartTime = 0;

  // Previous pose for clean finite-difference velocity & angular velocity
  private readonly prevPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly curPos = new THREE.Vector3();
  private readonly curQuat = new THREE.Quaternion();
  private readonly vel = new THREE.Vector3();
  private readonly angVel = new THREE.Vector3();
  private idlePhase = 0;
  private latestBall: ActiveDelivery | null = null;

  private readonly viewportEl: HTMLElement;
  private readonly config: DevSwingConfig;
  private readonly onSwipeVisual?: (
    active: boolean,
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ) => void;

  constructor(
    viewportEl: HTMLElement,
    config: DevSwingConfig,
    onSwipeVisual?: (
      active: boolean,
      x0: number,
      y0: number,
      x1: number,
      y1: number
    ) => void
  ) {
    this.viewportEl = viewportEl;
    this.config = config;
    this.onSwipeVisual = onSwipeVisual;
    this.bindPointerEvents();
    const stance = this.getStancePose();
    this.curPos.copy(stance.pos);
    this.prevPos.copy(stance.pos);
    this.curQuat.copy(stance.quat);
    this.prevQuat.copy(stance.quat);
  }

  private getStancePose(): { pos: THREE.Vector3; quat: THREE.Quaternion } {
    const offSign = this.config.handedness === 'RHB' ? 1 : -1;
    // Natural cricket guard stance: hands/handle closer to body & slightly forward (-Z),
    // toe angled outward to the off side (+X for RHB) and slightly back toward the blockhole
    const pos = new THREE.Vector3(0.24 * offSign, 0.42, -0.1);
    const euler = new THREE.Euler(-0.18, -0.26 * offSign, 0.24 * offSign, 'YXZ');
    return { pos, quat: new THREE.Quaternion().setFromEuler(euler) };
  }

  private bindPointerEvents(): void {
    this.viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());

    let dragLoftButton = false;

    this.viewportEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      this.isDragging = true;
      this.dragSwingFired = false;
      dragLoftButton = e.button === 2 || e.shiftKey;
      this.dragStart.set(e.clientX, e.clientY);
      this.dragCurrent.set(e.clientX, e.clientY);
      this.dragStartTime = performance.now();
      this.viewportEl.setPointerCapture(e.pointerId);
      this.onSwipeVisual?.(true, e.clientX, e.clientY, e.clientX, e.clientY);
    });

    this.viewportEl.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      this.dragCurrent.set(e.clientX, e.clientY);
      this.onSwipeVisual?.(
        true,
        this.dragStart.x,
        this.dragStart.y,
        this.dragCurrent.x,
        this.dragCurrent.y
      );

      // Fire the swing LIVE as soon as the player swipes >= 36px — zero release lag!
      if (!this.dragSwingFired) {
        const dx = e.clientX - this.dragStart.x;
        const dy = e.clientY - this.dragStart.y;
        const distPx = Math.hypot(dx, dy);
        if (distPx >= 36) {
          this.dragSwingFired = true;
          const durSec = Math.max(0.035, (performance.now() - this.dragStartTime) / 1000);
          this.triggerMouseSwing(
            dx,
            dy,
            distPx / durSec,
            this.latestBall,
            dragLoftButton || e.shiftKey
          );
        }
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      try {
        this.viewportEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      this.onSwipeVisual?.(false, 0, 0, 0, 0);

      // If user clicked/tapped or did a short flick without hitting the 36px threshold, swing immediately!
      if (!this.dragSwingFired) {
        const dx = e.clientX - this.dragStart.x;
        const dy = e.clientY - this.dragStart.y;
        const distPx = Math.hypot(dx, dy);
        if (distPx > 12) {
          const durSec = Math.max(0.05, (performance.now() - this.dragStartTime) / 1000);
          this.triggerMouseSwing(
            dx,
            dy,
            distPx / durSec,
            this.latestBall,
            dragLoftButton || e.shiftKey
          );
        } else {
          // Tap-to-swing: aim horizontally from screen center (left=leg, center=straight, right=off)
          const screenDx = e.clientX - window.innerWidth * 0.5;
          const screenDy = Math.min(-40, e.clientY - window.innerHeight * 0.72);
          this.triggerMouseSwing(
            screenDx,
            screenDy,
            950,
            this.latestBall,
            dragLoftButton || e.shiftKey
          );
        }
      }
    };

    this.viewportEl.addEventListener('pointerup', endDrag);
    this.viewportEl.addEventListener('pointercancel', endDrag);
  }

  /**
   * Classic Brian Lara Cricket 360° Compass Swipe Mapping with distinct biomechanical strokes:
   * - Swipe RIGHT (→) / DOWN-RIGHT (↘): High backlift -> horizontal SQUARE CUT / LATE CUT swinging around to the right!
   * - Swipe LEFT (←) / DOWN-LEFT (↙): High off-shoulder cock -> horizontal PULL SHOT / HOOK whipping across to the left!
   * - Swipe UP-RIGHT (↗): Vertical high backlift -> flowing COVER DRIVE with high-elbow pose!
   * - Swipe UP (↑): Vertical high backlift -> pure STRAIGHT DRIVE pendulum down the ground!
   * - Swipe UP-LEFT (↖): Vertical backlift -> closed-face ON DRIVE / MID-WICKET WHIP!
   * - Right-Click / Shift+Drag: Deep backlift -> explosive LOFTED BIG HIT for SIX!
   */
  public triggerMouseSwing(
    dxPx: number,
    dyPx: number,
    pxPerSec: number,
    activeBall?: ActiveDelivery | null,
    loftShot = false
  ): void {
    // Pure 360° compass angle: 0 = straight up (-Z), +PI/2 = right (+X), -PI/2 = left (-X)
    const rawAzimuth = Math.atan2(dxPx, -dyPx);
    const shotAzimuth = THREE.MathUtils.clamp(
      rawAzimuth,
      THREE.MathUtils.degToRad(-138),
      THREE.MathUtils.degToRad(138)
    );

    // Check if ball is within the playable hitting window (~0.38s early to ~0.06s past crease)
    const dirX = Math.sin(shotAzimuth);
    let impactPos = new THREE.Vector3(dirX * 0.34, 0.62, 0.0);
    let leadToImpactSec = 0.145;
    let timingPowerScale = 1.0;

    if (activeBall && !activeBall.hitByBat && activeBall.vel.z > 1) {
      const tToCrease = (0 - activeBall.pos.z) / activeBall.vel.z;
      if (tToCrease >= -0.06 && tToCrease <= 0.38) {
        leadToImpactSec = THREE.MathUtils.clamp(tToCrease, 0.075, 0.25);

        const predX = THREE.MathUtils.clamp(
          activeBall.pos.x + activeBall.vel.x * leadToImpactSec,
          -0.98,
          0.98
        );
        const predY = THREE.MathUtils.clamp(
          activeBall.pos.y +
            activeBall.vel.y * leadToImpactSec -
            0.5 * 9.81 * leadToImpactSec * leadToImpactSec,
          0.14,
          1.28
        );
        const predZ = THREE.MathUtils.clamp(
          activeBall.pos.z + activeBall.vel.z * leadToImpactSec,
          -0.35,
          0.65
        );

        const timingErr = Math.abs(tToCrease - 0.15);
        timingPowerScale = THREE.MathUtils.clamp(1.12 - timingErr * 1.2, 0.72, 1.08);
        impactPos.set(predX, predY, predZ);
      }
    }

    const speedKph =
      THREE.MathUtils.clamp((pxPerSec / 820) * this.config.batSpeedKph, 74, 128) *
      timingPowerScale *
      (loftShot ? 1.18 : 1.0);

    this.activeSwing = this.buildChoreographedSwing({
      shotAzimuth,
      impactPos,
      leadToImpactSec,
      loftShot,
      speedMps: speedKph / 3.6,
      source: 'mouse',
    });
  }

  /**
   * Builds a distinct 3-stage curved Bezier cricket swing tailored to the shot archetype
   * (Square Cut, Pull Shot, Cover Drive, Straight Drive, On Drive, or Lofted Hit).
   */
  private buildChoreographedSwing(params: {
    shotAzimuth: number;
    impactPos: THREE.Vector3;
    leadToImpactSec: number;
    loftShot: boolean;
    speedMps: number;
    source: 'mouse' | 'preset';
    defensive?: boolean;
  }): SwingArc {
    const { shotAzimuth, impactPos, leadToImpactSec, loftShot, speedMps, source, defensive } =
      params;
    const offSign = this.config.handedness === 'RHB' ? 1 : -1;
    // Signed angle relative to batter's off side (+deg = off side, -deg = leg side)
    const relOffDeg = THREE.MathUtils.radToDeg(shotAzimuth) * offSign;
    const dirX = Math.sin(shotAzimuth);
    const dirZ = -Math.cos(shotAzimuth);
    const yaw = -shotAzimuth;

    const baseLoftDeg = defensive ? -14 : loftShot ? 27 : 0;
    const loftRad = THREE.MathUtils.degToRad(
      THREE.MathUtils.clamp(baseLoftDeg + this.config.loftBiasDeg, -18, 38)
    );

    // Timing budget: snappy backlift + strike hitting exact leadToImpactSec,
    // followed by a clearly readable sweeping follow-through + 0.16s finish pose hold!
    const followDur = defensive ? 0.22 : 0.38;
    const duration = leadToImpactSec + followDur;
    const impactT = THREE.MathUtils.clamp(leadToImpactSec / duration, 0.18, 0.52);
    const backliftT = impactT * 0.42;
    const followT = impactT + (1 - impactT) * 0.66;

    const entryPos = this.curPos.clone();
    const entryEuler = new THREE.Euler().setFromQuaternion(this.curQuat, 'YXZ');

    let name = 'Straight Drive';
    let backliftPos: THREE.Vector3;
    let downCtrlPos: THREE.Vector3;
    let followCtrlPos: THREE.Vector3;
    let followPos: THREE.Vector3;
    let backliftEuler: THREE.Euler;
    let impactEuler: THREE.Euler;
    let followEuler: THREE.Euler;

    if (defensive) {
      name = 'Forward Block';
      backliftPos = new THREE.Vector3(0.22 * offSign, 0.92, 0.42);
      downCtrlPos = new THREE.Vector3(0.18 * offSign, 0.72, 0.25);
      followCtrlPos = impactPos.clone().add(new THREE.Vector3(0, -0.02, -0.14));
      followPos = impactPos.clone().add(new THREE.Vector3(0, 0.04, -0.22));
      backliftEuler = new THREE.Euler(-0.55, -0.15 * offSign, 0.18 * offSign, 'YXZ');
      impactEuler = new THREE.Euler(loftRad, yaw, 0.06 * offSign, 'YXZ');
      followEuler = new THREE.Euler(-0.22, yaw, 0.06 * offSign, 'YXZ');
    } else if (relOffDeg >= 52) {
      // === SQUARE CUT / LATE CUT (Swipe Right → or Down-Right ↘) ===
      // Bat lifts HIGH & BACK behind right shoulder, then slashes horizontally AROUND out to the right!
      name = relOffDeg >= 105 ? 'Late Cut' : 'Square Cut';
      const cutRoll = 1.28 * offSign; // Positive roll for RHB keeps handle IN near body & blade flat OUT to off side!
      backliftPos = new THREE.Vector3(0.06 * offSign, 1.32, 0.62);
      downCtrlPos = new THREE.Vector3(0.32 * offSign, 1.12, 0.42);
      followCtrlPos = new THREE.Vector3(
        impactPos.x + 0.56 * offSign,
        impactPos.y + (loftShot ? 0.22 : -0.04),
        impactPos.z + 0.12
      );
      followPos = new THREE.Vector3(
        impactPos.x + 0.88 * offSign,
        impactPos.y + (loftShot ? 0.48 : 0.06),
        impactPos.z + 0.42
      );

      // Cocked high behind shoulder -> horizontal flashing cut -> whipped all the way around to the right/behind
      backliftEuler = new THREE.Euler(-1.18, -0.35 * offSign, 0.82 * offSign, 'YXZ');
      impactEuler = new THREE.Euler(loftRad, yaw, cutRoll, 'YXZ');
      followEuler = new THREE.Euler(
        loftRad + (loftShot ? 0.42 : 0.08),
        yaw - 0.85 * offSign,
        1.36 * offSign,
        'YXZ'
      );
    } else if (relOffDeg <= -52) {
      // === PULL SHOT / HOOK / LEG GLANCE (Swipe Left ← or Down-Left ↙) ===
      // Bat cocks HIGH on off/back shoulder, then whips horizontally RIGHT-TO-LEFT across the body and up over left shoulder!
      name = relOffDeg <= -105 ? 'Fine Hook' : 'Pull Shot';
      const pullRoll = -1.28 * offSign; // Keeps handle near right side & whips blade horizontally out to leg side!
      backliftPos = new THREE.Vector3(0.56 * offSign, 1.28, 0.48);
      downCtrlPos = new THREE.Vector3(0.38 * offSign, 1.04, 0.18);
      followCtrlPos = new THREE.Vector3(
        impactPos.x - 0.56 * offSign,
        impactPos.y + 0.16,
        impactPos.z - 0.1
      );
      followPos = new THREE.Vector3(
        impactPos.x - 0.92 * offSign,
        Math.max(1.14, impactPos.y + 0.42),
        impactPos.z + 0.34
      );

      backliftEuler = new THREE.Euler(-0.98, -0.45 * offSign, -0.95 * offSign, 'YXZ');
      impactEuler = new THREE.Euler(loftRad, yaw, pullRoll, 'YXZ');
      followEuler = new THREE.Euler(
        loftRad + 0.38,
        yaw + 0.92 * offSign,
        -1.38 * offSign,
        'YXZ'
      );
    } else {
      // === VERTICAL BAT DRIVES: COVER DRIVE (↗), STRAIGHT DRIVE (↑), ON DRIVE (↖) ===
      // Classic high vertical backlift -> flowing pendulum arc -> high-elbow check-drive finish pose!
      if (relOffDeg > 18) name = loftShot ? 'Lofted Cover' : 'Cover Drive';
      else if (relOffDeg < -18) name = loftShot ? 'Lofted On-Drive' : 'On Drive';
      else name = loftShot ? 'Lofted Straight Six' : 'Straight Drive';

      backliftPos = new THREE.Vector3(0.32 * offSign, loftShot ? 1.08 : 1.26, 0.66);
      // Curved pendulum downswing drops smoothly behind the popping crease
      downCtrlPos = new THREE.Vector3(
        THREE.MathUtils.lerp(backliftPos.x, impactPos.x, 0.5),
        Math.min(impactPos.y + 0.25, 0.72),
        0.34
      );
      followCtrlPos = new THREE.Vector3(
        impactPos.x + dirX * 0.46,
        impactPos.y + (loftShot ? 0.38 : 0.18),
        impactPos.z + dirZ * 0.46
      );
      followPos = new THREE.Vector3(
        impactPos.x + dirX * 0.84,
        loftShot ? 1.54 : 1.32,
        impactPos.z + dirZ * 0.84
      );

      const driveRoll = -Math.sin(shotAzimuth) * 0.18;
      // High vertical backlift pointing back toward slips -> vertical face at impact -> high skyward check-drive!
      backliftEuler = new THREE.Euler(-1.26, -0.22 * offSign, 0.14 * offSign, 'YXZ');
      impactEuler = new THREE.Euler(loftRad, yaw, driveRoll, 'YXZ');
      followEuler = new THREE.Euler(
        loftShot ? 1.38 : 1.12,
        yaw * 1.12,
        driveRoll * 1.1,
        'YXZ'
      );
    }

    return {
      name,
      duration,
      elapsed: 0,
      backliftT,
      impactT,
      followT,
      entryPos,
      backliftPos,
      downCtrlPos,
      impactPos,
      followCtrlPos,
      followPos,
      entryEuler,
      backliftEuler,
      impactEuler,
      followEuler,
      peakSpeedMps: speedMps,
      source,
    };
  }

  /**
   * Queues or immediately executes a biomechanical preset cricket stroke.
   * Waits for real-time ball distance to crease so drag/bounce speed changes never cause early misses.
   */
  public triggerPreset(preset: ShotPresetId, activeBall: ActiveDelivery | null): void {
    if (activeBall && !activeBall.hitByBat) {
      this.scheduledPreset = { preset, fireAtElapsed: 0 };
      return;
    }
    this.launchPresetNow(preset, activeBall);
  }

  private launchPresetNow(preset: ShotPresetId, activeBall: ActiveDelivery | null): void {
    const offSign = this.config.handedness === 'RHB' ? 1 : -1;
    const baseSpeedMps = this.config.batSpeedKph / 3.6;
    const leadToImpactSec = 0.155;

    let contactX = 0.0;
    let contactY = 0.56;
    if (activeBall && activeBall.vel.z > 1) {
      const tToCrease = Math.max(0, Math.min(0.28, (0 - activeBall.pos.z) / activeBall.vel.z));
      contactX = THREE.MathUtils.clamp(activeBall.pos.x + activeBall.vel.x * tToCrease, -0.98, 0.98);
      const predY =
        activeBall.pos.y + activeBall.vel.y * tToCrease - 0.5 * 9.81 * tToCrease * tToCrease;
      contactY = THREE.MathUtils.clamp(predY, 0.14, 1.28);
    }

    let azDeg = 0;
    let loftShot = false;
    let defensive = false;
    let speedScale = 1.0;
    let xEdgeOffset = 0;

    switch (preset) {
      case 'straight_drive':
        azDeg = 0;
        speedScale = 1.0;
        break;
      case 'cover_drive':
        azDeg = 38 * offSign;
        speedScale = 1.05;
        break;
      case 'pull_shot':
        azDeg = -85 * offSign;
        speedScale = 1.12;
        break;
      case 'leg_glance':
        azDeg = -112 * offSign;
        speedScale = 0.85;
        break;
      case 'lofted_six':
        azDeg = 14 * offSign;
        loftShot = true;
        speedScale = 1.24;
        break;
      case 'defensive_block':
        azDeg = 0;
        defensive = true;
        speedScale = 0.34;
        break;
      case 'outside_edge':
        azDeg = 22 * offSign;
        xEdgeOffset = -0.068 * offSign;
        speedScale = 0.72;
        break;
    }

    this.activeSwing = this.buildChoreographedSwing({
      shotAzimuth: THREE.MathUtils.degToRad(azDeg),
      impactPos: new THREE.Vector3(contactX + xEdgeOffset, contactY, 0.0),
      leadToImpactSec,
      loftShot,
      speedMps: baseSpeedMps * speedScale,
      source: 'preset',
      defensive,
    });
  }

  public clearScheduled(): void {
    this.scheduledPreset = null;
  }

  private evalQuadBezier(
    out: THREE.Vector3,
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    t: number
  ): void {
    const inv = 1 - t;
    out.set(
      inv * inv * p0.x + 2 * inv * t * p1.x + t * t * p2.x,
      inv * inv * p0.y + 2 * inv * t * p1.y + t * t * p2.y,
      inv * inv * p0.z + 2 * inv * t * p1.z + t * t * p2.z
    );
  }

  /**
   * Produces a unified BatPoseFrame every frame (same schema as the Python tracker!).
   */
  public samplePose(dt: number, activeBall: ActiveDelivery | null): BatPoseFrame {
    this.latestBall = activeBall;
    const safeDt = Math.max(1 / 240, Math.min(dt, 0.05));
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);

    // Trigger scheduled preset dynamically using real-time ball distance to crease!
    if (
      this.scheduledPreset &&
      activeBall &&
      !activeBall.hitByBat &&
      activeBall.elapsedSinceRelease > 0.01
    ) {
      const impactLeadSec = 0.155;
      const targetZ = 0.0 + (this.config.timingOffsetMs / 1000) * activeBall.vel.z;
      const timeToTarget = (targetZ - activeBall.pos.z) / Math.max(2, activeBall.vel.z);
      if (timeToTarget <= impactLeadSec) {
        const preset = this.scheduledPreset.preset;
        this.scheduledPreset = null;
        this.launchPresetNow(preset, activeBall);
      }
    }

    let source: 'mouse' | 'preset' = 'mouse';

    if (this.activeSwing) {
      const s = this.activeSwing;
      source = s.source;
      s.elapsed += safeDt;
      const u = Math.min(1, s.elapsed / s.duration);

      // Live hand-eye tracking during downswing so post-bounce turn/bounce is met cleanly in Sim mode
      if (u < s.impactT && activeBall && !activeBall.hitByBat && activeBall.vel.z > 1) {
        const remTime = Math.max(0, (s.impactT - u) * s.duration);
        const tToCrease = (s.impactPos.z - activeBall.pos.z) / activeBall.vel.z;
        if (s.source === 'preset' || (tToCrease >= -0.06 && tToCrease <= 0.36)) {
          const predX = THREE.MathUtils.clamp(
            activeBall.pos.x + activeBall.vel.x * remTime,
            -0.98,
            0.98
          );
          const predY = THREE.MathUtils.clamp(
            activeBall.pos.y +
              activeBall.vel.y * remTime -
              0.5 * 9.81 * remTime * remTime,
            0.14,
            1.28
          );
          s.impactPos.x = THREE.MathUtils.lerp(s.impactPos.x, predX, 0.48);
          s.impactPos.y = THREE.MathUtils.lerp(s.impactPos.y, predY, 0.48);
        }
      }

      const qEntry = new THREE.Quaternion().setFromEuler(s.entryEuler);
      const qBacklift = new THREE.Quaternion().setFromEuler(s.backliftEuler);
      const qImpact = new THREE.Quaternion().setFromEuler(s.impactEuler);
      const qFollow = new THREE.Quaternion().setFromEuler(s.followEuler);

      if (u <= s.backliftT) {
        // Stage 1: Crisp shot-specific backlift (e.g. high behind shoulder for Square Cut)
        const lt = u / Math.max(0.001, s.backliftT);
        const ease = 1 - Math.pow(1 - lt, 2);
        this.curPos.lerpVectors(s.entryPos, s.backliftPos, ease);
        this.curQuat.slerpQuaternions(qEntry, qBacklift, ease);
      } else if (u <= s.impactT) {
        // Stage 2: Curved accelerating Bezier strike arc into impact!
        const lt = (u - s.backliftT) / Math.max(0.001, s.impactT - s.backliftT);
        const ease = lt * lt;
        this.evalQuadBezier(this.curPos, s.backliftPos, s.downCtrlPos, s.impactPos, ease);
        this.curQuat.slerpQuaternions(qBacklift, qImpact, ease);
      } else if (u <= s.followT) {
        // Stage 3: Curved sweeping follow-through out to finish pose!
        const lt = (u - s.impactT) / Math.max(0.001, s.followT - s.impactT);
        const ease = 1 - Math.pow(1 - lt, 2);
        this.evalQuadBezier(this.curPos, s.impactPos, s.followCtrlPos, s.followPos, ease);
        this.curQuat.slerpQuaternions(qImpact, qFollow, ease);
      } else {
        // Stage 4: Dramatic brief pose hold at the end of the cut / pull / cover drive!
        this.curPos.copy(s.followPos);
        this.curQuat.copy(qFollow);
      }

      // Compute velocity scaled smoothly to match desired peak bat speed around impact
      this.vel.copy(this.curPos).sub(this.prevPos).divideScalar(safeDt);
      const bell = Math.exp(-Math.pow((u - s.impactT) / 0.14, 2));
      const desiredSpeed = u > s.followT ? 0.2 : s.peakSpeedMps * (0.3 + 0.7 * bell);
      if (this.vel.lengthSq() > 0.001) {
        this.vel.setLength(desiredSpeed);
      }

      // Approximate angular velocity from quaternion delta
      const qDelta = this.curQuat.clone().multiply(this.prevQuat.clone().invert());
      const angle = 2 * Math.acos(THREE.MathUtils.clamp(qDelta.w, -1, 1));
      const sinHalf = Math.sqrt(Math.max(0.00001, 1 - qDelta.w * qDelta.w));
      if (angle > 0.0001) {
        this.angVel
          .set(qDelta.x / sinHalf, qDelta.y / sinHalf, qDelta.z / sinHalf)
          .multiplyScalar(angle / safeDt);
      } else {
        this.angVel.set(0, 0, 0);
      }

      if (u >= 1) {
        this.activeSwing = null;
      }
    } else {
      // Gentle living breathing idle stance tap (classic cricket bat tap at crease)
      this.idlePhase += safeDt * 3.1;
      const stance = this.getStancePose();
      stance.pos.y += Math.abs(Math.sin(this.idlePhase)) * 0.035;
      this.curPos.lerp(stance.pos, 1 - Math.exp(-10 * safeDt));
      this.curQuat.slerp(stance.quat, 1 - Math.exp(-10 * safeDt));
      this.vel.copy(this.curPos).sub(this.prevPos).divideScalar(safeDt);
      this.angVel.set(0, 0, 0);
    }

    return {
      type: 'bat_pose',
      v: 1,
      ts_ms: Date.now(),
      seq: this.seq++,
      detected: true,
      confidence: 1.0,
      pos_m: [this.curPos.x, this.curPos.y, this.curPos.z],
      quat: [this.curQuat.x, this.curQuat.y, this.curQuat.z, this.curQuat.w],
      vel_mps: [this.vel.x, this.vel.y, this.vel.z],
      ang_vel_rps: [this.angVel.x, this.angVel.y, this.angVel.z],
      markers_visible: 4,
      fps: Math.round(1 / safeDt),
      source,
    };
  }
}
