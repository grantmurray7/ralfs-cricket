import * as THREE from 'three';
import { BAT_SPEC } from '../scene/batRig';
import { BALL_RADIUS_M } from '../scene/ballVisuals';
import type { ContactZone, ImpactTelemetry } from '../types/cricket';
import type { ActiveDelivery } from './ballPhysics';

const _invQuat = new THREE.Quaternion();
const _localCur = new THREE.Vector3();
const _localPrev = new THREE.Vector3();
const _localClosest = new THREE.Vector3();
const _worldNormal = new THREE.Vector3();
const _localContact = new THREE.Vector3();
const _rArm = new THREE.Vector3();
const _batPointVel = new THREE.Vector3();
const _relVel = new THREE.Vector3();

/**
 * Performs continuous swept segment vs oriented-bounding-box (OBB) collision
 * between the moving cricket ball and the 3D half-size bat blade at 240Hz.
 *
 * Computes realistic willow restitution based on contact zone (middle sweet-spot
 * vs high splice vs toe vs inside/outside edges) and transfers both linear and
 * angular bat velocity (v_point = v_cm + omega x r).
 */
export function resolveBatBallCollision(
  ball: ActiveDelivery,
  batPos: THREE.Vector3,
  batQuat: THREE.Quaternion,
  batVel: THREE.Vector3,
  batAngVel: THREE.Vector3,
  extraDepthM = 0
): ImpactTelemetry | null {
  if (ball.hitByBat) return null;

  // Quick broadphase bounding sphere check (bat half-length ~0.5m)
  const broadR = 0.68 + extraDepthM;
  if (ball.pos.distanceToSquared(batPos) > broadR * broadR) {
    return null;
  }

  _invQuat.copy(batQuat).invert();

  // Transform ball's previous and current positions into bat-local frame
  _localCur.copy(ball.pos).sub(batPos).applyQuaternion(_invQuat);
  _localPrev.copy(ball.prevPos).sub(batPos).applyQuaternion(_invQuat);

  // Blade AABB in bat-local coordinates:
  // Sweet spot is at y = 0; toe at y = -0.13, shoulder at y = +0.27
  const halfW = BAT_SPEC.bladeWidthM * 0.5 + 0.025 + extraDepthM * 0.25;
  const minY = -BAT_SPEC.sweetSpotFromToeM - 0.03 - extraDepthM * 0.25;
  const maxY = BAT_SPEC.bladeLengthM - BAT_SPEC.sweetSpotFromToeM + 0.03 + extraDepthM * 0.25;
  // Account for opposing bat+ball travel across a single 1/240s tick so fast swings never tunnel!
  const halfT = BAT_SPEC.bladeThicknessM * 0.5 + 0.055 + extraDepthM;

  // Sample 8 points along the swept segment [prev -> cur] to prevent tunneling at 150km/h!
  const hitRadius = BALL_RADIUS_M * 1.25;
  let collided = false;
  let hitLocalPoint = _localCur;

  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const sx = THREE.MathUtils.lerp(_localPrev.x, _localCur.x, t);
    const sy = THREE.MathUtils.lerp(_localPrev.y, _localCur.y, t);
    const sz = THREE.MathUtils.lerp(_localPrev.z, _localCur.z, t);

    const cx = THREE.MathUtils.clamp(sx, -halfW, halfW);
    const cy = THREE.MathUtils.clamp(sy, minY, maxY);
    const cz = THREE.MathUtils.clamp(sz, -halfT, halfT);

    const dx = sx - cx;
    const dy = sy - cy;
    const dz = sz - cz;
    const distSq = dx * dx + dy * dy + dz * dz;

    if (distSq <= hitRadius * hitRadius) {
      collided = true;
      _localContact.set(cx, cy, cz);
      _localClosest.set(sx, sy, sz);
      hitLocalPoint = _localClosest;
      break;
    }
  }

  if (!collided) return null;

  // Determine contact zone on the blade face (only outer 14% rim is a true edge)
  const absX = Math.abs(_localContact.x);
  let contactZone: ContactZone = 'middle';
  let restitution = 0.66; // Classic sweet-spot English willow COR
  let edgeDeflectX = 0;

  if (absX > halfW * 0.86) {
    // Outside vs inside edge depends on handedness
    const isOffEdge = ball.handedness === 'RHB' ? _localContact.x > 0 : _localContact.x < 0;
    contactZone = isOffEdge ? 'outside_edge' : 'inside_edge';
    restitution = 0.28;
    edgeDeflectX = Math.sign(_localContact.x) * 0.55;
  } else if (_localContact.y < -0.09) {
    contactZone = 'toe';
    restitution = 0.48;
  } else if (_localContact.y > 0.165) {
    contactZone = 'high';
    restitution = 0.50;
  } else {
    contactZone = 'middle';
    restitution = 0.68;
  }

  // Bat striking face normal in local frame is -Z (tilted slightly on edges)
  const localNormal = new THREE.Vector3(edgeDeflectX, 0, -1).normalize();
  _worldNormal.copy(localNormal).applyQuaternion(batQuat).normalize();

  // Velocity of the exact contact point on the bat: v_pt = v_cm + omega x r
  _rArm.copy(_localContact).applyQuaternion(batQuat);
  _batPointVel.crossVectors(batAngVel, _rArm).add(batVel);

  const batSpeedMps = _batPointVel.length();

  // Relative incoming velocity
  _relVel.copy(ball.vel).sub(_batPointVel);
  const vDotN = _relVel.dot(_worldNormal);

  // Impulse response along face normal + directional carry from bat swing
  const exitVel = new THREE.Vector3();
  if (contactZone === 'outside_edge' || contactZone === 'inside_edge') {
    // Realistic cricket nick: keeps part of incoming pace toward slips/keeper or fine leg!
    exitVel.copy(ball.vel).multiplyScalar(0.55);
    exitVel.addScaledVector(_worldNormal, Math.max(3.5, Math.abs(vDotN) * 0.48));
    exitVel.x += (contactZone === 'outside_edge' ? 1 : -1) * (ball.handedness === 'RHB' ? 6.5 : -6.5);
    exitVel.y = Math.max(2.2, exitVel.y + 2.8);
  } else {
    // Clean cricket stroke: combine incoming ball pace (COR) + bat head momentum directed cleanly along bat face normal!
    // Works naturally for straight drives (0°), cover/on drives (±45°), square cuts/pulls (±90°), and late cuts/glances (±130°)!
    const incomingSpeed = ball.vel.length();
    const zoneFactor = contactZone === 'middle' ? 1.0 : 0.74;
    const targetExitSpeed = THREE.MathUtils.clamp(
      (batSpeedMps * 1.18 + incomingSpeed * restitution * 0.72) * zoneFactor,
      10,
      43
    );

    const batDir =
      batSpeedMps > 1.0 ? _batPointVel.clone().normalize() : _worldNormal.clone();
    // Weight bat face normal heavily (78%) + bat swing path (22%) so bat angle controls exact 360° shot placement
    const shotDir = _worldNormal
      .clone()
      .multiplyScalar(0.78)
      .addScaledVector(batDir, 0.22)
      .normalize();

    // Keep ground shots skimming cleanly onto the turf well in front of infielders
    if (shotDir.y < -0.04 && batSpeedMps > 10) {
      shotDir.y = 0.01;
      shotDir.normalize();
    }

    exitVel.copy(shotDir).multiplyScalar(targetExitSpeed);
  }

  // Push ball cleanly outside blade thickness so it cannot re-collide
  const worldHit = hitLocalPoint.clone().applyQuaternion(batQuat).add(batPos);
  ball.pos.copy(worldHit).addScaledVector(_worldNormal, BALL_RADIUS_M * 1.1);
  ball.vel.copy(exitVel);
  ball.hitByBat = true;

  // Compute post-hit backspin/topspin for realistic aerial carry
  const horizSpeed = Math.hypot(exitVel.x, exitVel.z);
  const launchAngleRad = Math.atan2(exitVel.y, Math.max(0.01, horizSpeed));
  const launchAngleDeg = THREE.MathUtils.radToDeg(launchAngleRad);
  ball.spin.set(launchAngleDeg > 18 ? -35 : 22, (Math.random() - 0.5) * 14, 0);

  // Timing relative to ideal crease arrival (ms)
  const timingMs = Math.round((ball.elapsedSinceRelease - ball.expectedCreaseArrivalTime) * 1000);
  let timingLabel: ImpactTelemetry['timingLabel'] = 'GOOD';
  if (Math.abs(timingMs) <= 22) timingLabel = 'PERFECT';
  else if (timingMs < -22) timingLabel = 'EARLY';
  else if (timingMs > 22) timingLabel = 'LATE';

  // Estimate ballistic carry distance (meters)
  const exitSpeedMps = exitVel.length();
  const g = 9.81;
  const sin2Theta = Math.max(0, Math.sin(2 * Math.max(0, launchAngleRad)));
  const ballisticDist =
    launchAngleDeg > 4
      ? (exitSpeedMps * exitSpeedMps * sin2Theta) / g * 0.78
      : horizSpeed * 1.8;

  // Azimuth angle around ground (0° = straight back past bowler -Z, +90° = off side +X)
  const azimuthDeg = THREE.MathUtils.radToDeg(Math.atan2(exitVel.x, -exitVel.z));

  return {
    batSpeedKph: Math.round(batSpeedMps * 3.6),
    exitSpeedKph: Math.round(exitSpeedMps * 3.6),
    launchAngleDeg: Math.round(launchAngleDeg),
    azimuthDeg: Math.round(azimuthDeg),
    timingMs,
    timingLabel,
    contactZone,
    predictedDistanceM: Math.round(Math.max(4, ballisticDist)),
    impactPoint: [worldHit.x, worldHit.y, worldHit.z],
  };
}
