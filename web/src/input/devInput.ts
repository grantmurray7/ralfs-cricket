import * as THREE from 'three';
import type {
  BatPoseFrame,
  DevSwingConfig,
  ShotPresetId,
} from '../types/cricket';
import type { ActiveDelivery } from '../engine/ballPhysics';

interface SwingArc {
  duration: number;
  elapsed: number;
  impactT: number; // normalized [0..1] when bat reaches peak contact plane
  startPos: THREE.Vector3;
  impactPos: THREE.Vector3;
  followPos: THREE.Vector3;
  startEuler: THREE.Euler;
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
    // Natural cricket guard stance clearly framed in the living room camera
    const pos = new THREE.Vector3(0.3 * offSign, 0.48, 0.14);
    const euler = new THREE.Euler(0.14, -0.32 * offSign, -0.18 * offSign, 'YXZ');
    return { pos, quat: new THREE.Quaternion().setFromEuler(euler) };
  }

  private bindPointerEvents(): void {
    this.viewportEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragSwingFired = false;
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
          this.triggerMouseSwing(dx, dy, distPx / durSec, this.latestBall);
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
          this.triggerMouseSwing(dx, dy, distPx / durSec, this.latestBall);
        } else {
          // Tap-to-swing: aim horizontally & vertically based on where you clicked on screen
          const screenNormX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
          const screenNormUp = (0.62 - e.clientY / Math.max(1, window.innerHeight)) * 2;
          this.triggerMouseSwing(screenNormX * 180, -screenNormUp * 150, 950, this.latestBall);
        }
      }
    };

    this.viewportEl.addEventListener('pointerup', endDrag);
    this.viewportEl.addEventListener('pointercancel', endDrag);
  }

  /**
   * Maps a 2D mouse/touch swipe on screen directly into a snappy, responsive 3D cricket bat swing!
   * - Horizontal drag (+dx = off/right, -dx = leg/left) aims the shot direction
   * - Upward drag (-dy) adds loft (hit sixes!); downward (+dy) keeps it along the carpet (fours!)
   * - Timing against the approaching ball naturally governs sweet-spot vs early/late contact!
   */
  public triggerMouseSwing(
    dxPx: number,
    dyPx: number,
    pxPerSec: number,
    activeBall?: ActiveDelivery | null
  ): void {
    const offSign = this.config.handedness === 'RHB' ? 1 : -1;

    // Normalize swipe vector (amplified so comfortable short drags give full shot control)
    const normX = THREE.MathUtils.clamp(dxPx / 110, -1, 1);
    const normUp = THREE.MathUtils.clamp(-dyPx / 105, -0.45, 1.0);

    // Check if ball is within the playable hitting window (~0.34s early to ~0.04s past crease)
    let impactPos = new THREE.Vector3(normX * 0.25, 0.56 + normUp * 0.14, 0.0);
    let swingDuration = 0.28;
    let impactT = 0.34; // ~95ms crisp downswing!
    let timingPowerScale = 1.0;

    if (activeBall && !activeBall.hitByBat && activeBall.vel.z > 1) {
      const tToCrease = (0 - activeBall.pos.z) / activeBall.vel.z;
      if (tToCrease >= -0.05 && tToCrease <= 0.36) {
        // Player swung inside the playable timing window!
        // Match impact timing cleanly while preserving natural early/perfect/late quality:
        const leadSec = THREE.MathUtils.clamp(tToCrease, 0.045, 0.26);
        swingDuration = Math.max(0.24, leadSec / 0.38);
        impactT = leadSec / swingDuration;

        // Predict exact ball crossing point at impact
        const predX = THREE.MathUtils.clamp(
          activeBall.pos.x + activeBall.vel.x * leadSec,
          -0.75,
          0.75
        );
        const predY = THREE.MathUtils.clamp(
          activeBall.pos.y + activeBall.vel.y * leadSec - 0.5 * 9.81 * leadSec * leadSec,
          0.14,
          1.22
        );
        const predZ = THREE.MathUtils.clamp(activeBall.pos.z + activeBall.vel.z * leadSec, -0.35, 0.65);

        // Reward timing close to ideal (~0.08s..0.20s lead) with full sweet-spot middle!
        const timingErr = Math.abs(tToCrease - 0.14);
        timingPowerScale = THREE.MathUtils.clamp(1.12 - timingErr * 1.4, 0.62, 1.08);
        // Slightly off-timed swings shift contact subtly toward edge/toe for authentic feel
        const edgeShift = timingErr > 0.14 ? Math.sign(tToCrease - 0.14) * 0.028 : 0;

        impactPos.set(predX + edgeShift, predY, predZ);
      }
    }

    const startPos = new THREE.Vector3(
      0.44 * offSign - normX * 0.12,
      0.92,
      0.52
    );
    const followPos = new THREE.Vector3(
      impactPos.x + normX * 0.7,
      0.86 + Math.max(0, normUp) * 0.48,
      impactPos.z - 0.68
    );

    // Bat face yaw points toward shot direction (-normX rotates -Z face normal toward +X/-X)
    const yaw = -normX * 0.74;
    const loftRad = THREE.MathUtils.degToRad(
      THREE.MathUtils.clamp(normUp * 32 + this.config.loftBiasDeg, -6, 44)
    );

    const speedKph =
      THREE.MathUtils.clamp((pxPerSec / 950) * this.config.batSpeedKph, 62, 128) *
      timingPowerScale;

    this.activeSwing = {
      duration: swingDuration,
      elapsed: 0,
      impactT,
      startPos,
      impactPos,
      followPos,
      startEuler: new THREE.Euler(-0.72, -0.3 * offSign, -0.22 * offSign, 'YXZ'),
      impactEuler: new THREE.Euler(loftRad, yaw, -normX * 0.18, 'YXZ'),
      followEuler: new THREE.Euler(0.95, yaw * 1.15, -normX * 0.35, 'YXZ'),
      peakSpeedMps: speedKph / 3.6,
      source: 'mouse',
    };
  }

  /**
   * Queues or immediately executes a biomechanical preset cricket stroke.
   * Waits for real-time ball distance to crease so drag/bounce speed changes never cause early misses.
   */
  public triggerPreset(preset: ShotPresetId, activeBall: ActiveDelivery | null): void {
    if (activeBall && !activeBall.hitByBat) {
      // Queue it to trigger dynamically when ball reaches the exact impact lead window
      this.scheduledPreset = { preset, fireAtElapsed: 0 };
      return;
    }
    this.launchPresetNow(preset, activeBall);
  }

  private launchPresetNow(preset: ShotPresetId, activeBall: ActiveDelivery | null): void {
    const offSign = this.config.handedness === 'RHB' ? 1 : -1;
    const baseSpeedMps = this.config.batSpeedKph / 3.6;
    const loftBias = THREE.MathUtils.degToRad(this.config.loftBiasDeg);

    // Predict exact ball crossing point at z = 0 using current post-bounce kinematics
    let contactX = 0.0;
    let contactY = 0.52;
    if (activeBall && activeBall.vel.z > 1) {
      const tToCrease = Math.max(0, Math.min(0.28, (0 - activeBall.pos.z) / activeBall.vel.z));
      contactX = THREE.MathUtils.clamp(activeBall.pos.x + activeBall.vel.x * tToCrease, -0.65, 0.65);
      const predY = activeBall.pos.y + activeBall.vel.y * tToCrease - 0.5 * 9.81 * tToCrease * tToCrease;
      contactY = THREE.MathUtils.clamp(predY, 0.16, 1.18);
    }

    let yaw = 0;
    let pitch = 0.08 + loftBias;
    let roll = 0;
    let speedScale = 1.0;
    let xOffsetForEdge = 0;

    switch (preset) {
      case 'straight_drive':
        yaw = 0.0;
        pitch = 0.06 + loftBias;
        speedScale = 0.98;
        break;
      case 'cover_drive':
        yaw = -0.48 * offSign;
        pitch = 0.07 + loftBias;
        roll = -0.12 * offSign;
        speedScale = 1.04;
        break;
      case 'pull_shot':
        yaw = 0.72 * offSign;
        pitch = 0.16 + loftBias;
        roll = 0.85 * offSign;
        speedScale = 1.12;
        break;
      case 'leg_glance':
        yaw = 0.54 * offSign;
        pitch = 0.05 + loftBias;
        roll = 0.16 * offSign;
        speedScale = 0.82;
        break;
      case 'lofted_six':
        yaw = -0.16 * offSign;
        pitch = 0.44 + loftBias;
        speedScale = 1.24;
        break;
      case 'defensive_block':
        yaw = 0.04 * offSign;
        pitch = -0.14;
        speedScale = 0.34;
        break;
      case 'outside_edge':
        yaw = -0.28 * offSign;
        pitch = 0.08;
        xOffsetForEdge = -0.043 * offSign;
        speedScale = 0.72;
        break;
    }

    const impactPos = new THREE.Vector3(contactX + xOffsetForEdge, contactY, 0.0);
    const startPos = new THREE.Vector3(0.42 * offSign, 0.96, 0.54);
    const followDir = new THREE.Vector3(-Math.sin(yaw), 0.35 + Math.max(0, pitch), -Math.cos(yaw)).normalize();
    const followPos = impactPos.clone().addScaledVector(followDir, 0.72);

    this.activeSwing = {
      duration: 0.34,
      elapsed: 0,
      impactT: 0.45,
      startPos,
      impactPos,
      followPos,
      startEuler: new THREE.Euler(-0.78, -0.35 * offSign, -0.22 * offSign, 'YXZ'),
      impactEuler: new THREE.Euler(pitch, yaw, roll, 'YXZ'),
      followEuler: new THREE.Euler(pitch + 0.88, yaw * 1.15, roll * 1.1, 'YXZ'),
      peakSpeedMps: baseSpeedMps * speedScale,
      source: 'preset',
    };
  }

  public clearScheduled(): void {
    this.scheduledPreset = null;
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
    if (this.scheduledPreset && activeBall && !activeBall.hitByBat && activeBall.elapsedSinceRelease > 0.01) {
      const impactLeadSec = 0.34 * 0.45; // 0.153s downswing to impact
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
      if (
        u < s.impactT &&
        activeBall &&
        !activeBall.hitByBat &&
        activeBall.vel.z > 1
      ) {
        const remTime = Math.max(0, (s.impactT - u) * s.duration);
        const tToCrease = (s.impactPos.z - activeBall.pos.z) / activeBall.vel.z;
        if (s.source === 'preset' || (tToCrease >= -0.05 && tToCrease <= 0.32)) {
          const predX = THREE.MathUtils.clamp(activeBall.pos.x + activeBall.vel.x * remTime, -0.75, 0.75);
          const predY = THREE.MathUtils.clamp(
            activeBall.pos.y + activeBall.vel.y * remTime - 0.5 * 9.81 * remTime * remTime,
            0.14,
            1.2
          );
          s.impactPos.x = THREE.MathUtils.lerp(s.impactPos.x, predX, 0.45);
          s.impactPos.y = THREE.MathUtils.lerp(s.impactPos.y, predY, 0.45);
        }
      }

      const qStart = new THREE.Quaternion().setFromEuler(s.startEuler);
      const qImpact = new THREE.Quaternion().setFromEuler(s.impactEuler);
      const qFollow = new THREE.Quaternion().setFromEuler(s.followEuler);

      if (u <= s.impactT) {
        // Accelerating downswing into impact
        const localT = u / s.impactT;
        const ease = localT * localT; // Quadratic acceleration into the ball
        this.curPos.lerpVectors(s.startPos, s.impactPos, ease);
        this.curQuat.slerpQuaternions(qStart, qImpact, ease);
      } else {
        // Smooth follow-through deceleration
        const localT = (u - s.impactT) / (1 - s.impactT);
        const ease = 1 - Math.pow(1 - localT, 2);
        this.curPos.lerpVectors(s.impactPos, s.followPos, ease);
        this.curQuat.slerpQuaternions(qImpact, qFollow, ease);
      }

      // Compute velocity scaled smoothly to match desired peak bat speed around impact
      this.vel.copy(this.curPos).sub(this.prevPos).divideScalar(safeDt);
      const bell = Math.exp(-Math.pow((u - s.impactT) / 0.18, 2));
      const desiredSpeed = s.peakSpeedMps * (0.35 + 0.65 * bell);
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
