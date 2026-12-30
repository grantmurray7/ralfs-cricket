import * as THREE from 'three';
import type { CameraMode, DeliveryPhase } from '../types/cricket';

/**
 * Living-Room TV Camera Rig.
 * - 'batter' (default): Natural eye-level living-room crease view looking straight down the pitch
 *   toward the bowler & white sightscreen, transitioning smoothly to follow hit balls into the oval!
 * - 'broadcast': Elevated TV pitch view from behind the batter/keeper.
 * - 'side': Perpendicular side-on swing plane inspection view (awesome for calibrating bat swings).
 */
export class CameraRig {
  public mode: CameraMode = 'batter';
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly currentLook = new THREE.Vector3(0, 1.0, -14);

  private readonly camera: THREE.PerspectiveCamera;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.camera.position.set(0.0, 1.62, 2.95);
    this.camera.lookAt(this.currentLook);
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  public update(
    dt: number,
    phase: DeliveryPhase,
    ballPos: THREE.Vector3,
    isHitInPlay: boolean
  ): void {
    if (this.mode === 'side') {
      this.desiredPos.set(4.1, 1.35, 0.35);
      this.desiredLook.set(0.0, 0.78, -0.4);
    } else if (this.mode === 'broadcast') {
      if (isHitInPlay && phase === 'in_play') {
        const clampedX = THREE.MathUtils.clamp(ballPos.x * 0.28, -14, 14);
        this.desiredPos.set(clampedX, 9.5, 11.5);
        this.desiredLook.set(ballPos.x, Math.max(0.8, ballPos.y * 0.7), ballPos.z);
      } else {
        this.desiredPos.set(0.0, 4.9, 8.6);
        this.desiredLook.set(0.0, 0.8, -12.0);
      }
    } else {
      // 'batter' — Living-Room TV primary view
      if (isHitInPlay && (phase === 'in_play' || phase === 'result')) {
        // Smoothly pull back and track the struck ball across the stadium!
        const dir = new THREE.Vector3(ballPos.x, 0, ballPos.z).normalize();
        const dist = Math.hypot(ballPos.x, ballPos.z);
        const camBack = Math.min(10, 3.2 + dist * 0.14);
        this.desiredPos.set(
          -dir.x * 2.2 + ballPos.x * 0.18,
          Math.min(12, 2.4 + dist * 0.12 + ballPos.y * 0.2),
          Math.max(4.5, camBack)
        );
        this.desiredLook.set(ballPos.x, Math.max(0.6, ballPos.y * 0.75), ballPos.z);
      } else {
        // Crisp crease-eye living room perspective so the user sees bat + pitch + bowler clearly
        this.desiredPos.set(0.0, 1.62, 2.95);
        const trackBall = phase === 'in_flight';
        this.desiredLook.set(
          trackBall ? ballPos.x * 0.35 : 0.0,
          trackBall ? THREE.MathUtils.clamp(ballPos.y * 0.55 + 0.35, 0.45, 1.4) : 1.05,
          trackBall ? Math.min(-2.5, ballPos.z * 0.65 - 4.0) : -14.5
        );
      }
    }

    const posLerp = 1 - Math.exp(-5.2 * dt);
    const lookLerp = 1 - Math.exp(-7.5 * dt);
    this.camera.position.lerp(this.desiredPos, posLerp);
    this.currentLook.lerp(this.desiredLook, lookLerp);
    this.camera.lookAt(this.currentLook);
  }
}
