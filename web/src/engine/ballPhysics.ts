import * as THREE from 'three';
import type {
  BowlingConfig,
  BowlingLength,
  BowlingLine,
  BowlingStyle,
  Handedness,
} from '../types/cricket';
import { BALL_RADIUS_M } from '../scene/ballVisuals';

export interface ActiveDelivery {
  style: Exclude<BowlingStyle, 'mixed'>;
  line: Exclude<BowlingLine, 'auto'>;
  length: Exclude<BowlingLength, 'auto'>;
  speedKph: number;
  releasePos: THREE.Vector3;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  spin: THREE.Vector3; // rad/s (x: topspin/backspin, y: sidespin/drift, z: seam/swing axis)
  swingAccelX: number; // lateral swing acceleration in air (m/s^2)
  seamKickX: number; // lateral velocity impulse on pitch bounce (m/s)
  bouncedOnPitch: boolean;
  bouncedAfterHit: boolean;
  hitByBat: boolean;
  bouncePos: THREE.Vector3 | null;
  expectedCreaseArrivalTime: number; // seconds after release
  elapsedSinceRelease: number;
  handedness: Handedness;
}

const GRAVITY = 9.81;
const AIR_DRAG_K = 0.0052; // Realistic cricket ball aerodynamic drag factor

function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * Generates a physically accurate delivery solved to pitch at the chosen Line & Length
 * with authentic pace, swing (inswing/outswing), and spin/seam kick off the deck.
 */
export function createDelivery(
  config: BowlingConfig,
  handedness: Handedness
): ActiveDelivery {
  const styles: Exclude<BowlingStyle, 'mixed'>[] = [
    'fast_seam',
    'inswing',
    'outswing',
    'off_spin',
    'leg_spin',
  ];
  const style: Exclude<BowlingStyle, 'mixed'> =
    config.style === 'mixed' ? pickRandom(styles) : config.style;

  const autoLinePool: Exclude<BowlingLine, 'auto'>[] = [
    'wide_off',
    'wide_off',
    'off',
    'middle',
    'leg',
    'wide_leg',
    'wide_leg',
  ];
  const line: Exclude<BowlingLine, 'auto'> =
    config.line === 'auto' ? pickRandom(autoLinePool) : config.line;

  const lengths: Exclude<BowlingLength, 'auto'>[] = ['yorker', 'full', 'good', 'short'];
  // Pair wide off/leg balls more often with short/good length so they sit up nicely for cuts & pulls!
  const wideLengths: Exclude<BowlingLength, 'auto'>[] = ['short', 'short', 'good', 'full'];
  const length: Exclude<BowlingLength, 'auto'> =
    config.length === 'auto'
      ? line === 'wide_off' || line === 'wide_leg'
        ? pickRandom(wideLengths)
        : pickRandom(lengths)
      : config.length;

  // Pace envelope (spinners bowl slower naturally unless user cranks speed up)
  let baseSpeedKph = config.speedKph;
  if (style === 'off_spin' || style === 'leg_spin') {
    baseSpeedKph = THREE.MathUtils.clamp(config.speedKph * 0.72, 68, 96);
  }
  const speedKph = baseSpeedKph + (Math.random() - 0.5) * 4;
  const speedMps = speedKph / 3.6;

  // Off side sign: +1 for RHB (+X is off side), -1 for LHB (-X is off side)
  const offSign = handedness === 'RHB' ? 1 : -1;

  // Release point at bowler's popping crease (z = -17.68m, slightly over the wicket)
  const releasePos = new THREE.Vector3(
    0.42 * offSign,
    2.04 + (Math.random() - 0.5) * 0.08,
    -17.68
  );

  // Target bounce Z coordinate (striker popping crease = 0, stumps = +1.22)
  const lengthZMap: Record<Exclude<BowlingLength, 'auto'>, [number, number]> = {
    yorker: [-0.85, -0.15],
    full: [-3.4, -2.0],
    good: [-6.4, -4.4],
    short: [-9.6, -7.4],
  };
  const [zMin, zMax] = lengthZMap[length];
  const bounceZ = THREE.MathUtils.lerp(zMin, zMax, Math.random());

  // Target lateral X at crease (wide channels give true room to play square cuts & pulls!)
  const lineXRangeMap: Record<Exclude<BowlingLine, 'auto'>, [number, number]> = {
    wide_off: [0.54, 0.82],
    off: [0.24, 0.42],
    middle: [-0.08, 0.08],
    leg: [-0.40, -0.22],
    wide_leg: [-0.74, -0.46],
  };
  const [xMin, xMax] = lineXRangeMap[line];
  const targetCreaseX = THREE.MathUtils.lerp(xMin, xMax, Math.random()) * offSign;

  // Compute swing in air and seam/spin turn off the pitch
  let swingAccelX = 0;
  let seamKickX = 0;
  const spin = new THREE.Vector3(18, 0, 0); // Forward seam tumble

  if (style === 'inswing') {
    // Swings IN toward the batter's leg side (-offSign)
    swingAccelX = -1.65 * offSign;
    seamKickX = -0.35 * offSign;
    spin.set(24, 0, 12 * offSign);
  } else if (style === 'outswing') {
    // Swings AWAY toward off side (+offSign)
    swingAccelX = 1.65 * offSign;
    seamKickX = 0.4 * offSign;
    spin.set(24, 0, -12 * offSign);
  } else if (style === 'fast_seam') {
    swingAccelX = (Math.random() - 0.5) * 0.55;
    seamKickX = (Math.random() > 0.5 ? 1 : -1) * 0.65;
    spin.set(28, 0, 0);
  } else if (style === 'off_spin') {
    // Turns IN toward RHB (-offSign) strongly off the pitch, with slight flighted drift
    swingAccelX = 0.55 * offSign;
    seamKickX = -2.35 * offSign;
    spin.set(16, -42 * offSign, -10 * offSign);
  } else if (style === 'leg_spin') {
    // Turns AWAY from RHB (+offSign) strongly off the pitch
    swingAccelX = -0.55 * offSign;
    seamKickX = 2.65 * offSign;
    spin.set(16, 46 * offSign, 10 * offSign);
  }

  // Ballistic solve from releasePos to (bounceX, BALL_RADIUS_M, bounceZ)
  const dzToBounce = bounceZ - releasePos.z; // positive (toward +Z)
  const vz = speedMps * 0.985;
  const tBounce = dzToBounce / vz;

  // Compensate initial vx for air swing & post-bounce seam kick so ball arrives near targetCreaseX
  const totalFlightZ = 0.0 - releasePos.z;
  const tCrease = totalFlightZ / vz;
  const tAfterBounce = Math.max(0.02, tCrease - tBounce);

  const swingDispAtCrease = 0.5 * swingAccelX * tBounce * tBounce + swingAccelX * tBounce * tAfterBounce;
  const seamDispAtCrease = seamKickX * tAfterBounce;
  const vx = (targetCreaseX - releasePos.x - swingDispAtCrease - seamDispAtCrease) / tCrease;

  // Solve initial vy to land exactly at y = BALL_RADIUS_M at t = tBounce
  // y(t) = y0 + vy*t - 0.5*g*t^2
  const vy = (BALL_RADIUS_M - releasePos.y + 0.5 * GRAVITY * tBounce * tBounce) / tBounce;

  return {
    style,
    line,
    length,
    speedKph,
    releasePos: releasePos.clone(),
    pos: releasePos.clone(),
    prevPos: releasePos.clone(),
    vel: new THREE.Vector3(vx, vy, vz),
    spin,
    swingAccelX,
    seamKickX,
    bouncedOnPitch: false,
    bouncedAfterHit: false,
    hitByBat: false,
    bouncePos: null,
    expectedCreaseArrivalTime: tCrease,
    elapsedSinceRelease: 0,
    handedness,
  };
}

/**
 * Advances ball physics by one fixed substep (recommended 1/240s).
 * Returns event flags for pitch bounce and outfield bounce.
 */
export function stepBallPhysics(
  ball: ActiveDelivery,
  dt: number
): { pitchBouncedNow: boolean; groundBouncedNow: boolean } {
  ball.prevPos.copy(ball.pos);
  ball.elapsedSinceRelease += dt;

  // Gravity
  ball.vel.y -= GRAVITY * dt;

  // Aerodynamic drag proportional to |v|*v
  const speed = ball.vel.length();
  if (speed > 0.01) {
    const dragFactor = Math.max(0, 1 - AIR_DRAG_K * speed * dt);
    ball.vel.multiplyScalar(dragFactor);
  }

  // Magnus / conventional swing while in flight before bounce & before hit
  if (!ball.hitByBat && !ball.bouncedOnPitch) {
    ball.vel.x += ball.swingAccelX * dt;
  }

  // Slight topspin dip / backspin float after being struck
  if (ball.hitByBat && ball.pos.y > BALL_RADIUS_M + 0.02) {
    ball.vel.y += Math.max(-2.5, Math.min(2.5, -ball.spin.x * 0.02)) * dt;
  }

  // Integrate position
  ball.pos.addScaledVector(ball.vel, dt);

  let pitchBouncedNow = false;
  let groundBouncedNow = false;

  // Ground contact & bounce resolution
  if (ball.pos.y <= BALL_RADIUS_M) {
    ball.pos.y = BALL_RADIUS_M;

    if (!ball.hitByBat && !ball.bouncedOnPitch) {
      // First bounce on rolled clay pitch
      ball.bouncedOnPitch = true;
      ball.bouncePos = ball.pos.clone();
      pitchBouncedNow = true;

      // Pitch restitution + spin/seam lateral deviation!
      const isSpinner = ball.style === 'off_spin' || ball.style === 'leg_spin';
      const isShort = ball.length === 'short';
      const restitution = isShort ? 0.68 : isSpinner ? 0.62 : 0.56;
      ball.vel.y = Math.abs(ball.vel.y) * restitution;
      ball.vel.z *= isSpinner ? 0.84 : 0.91;
      ball.vel.x += ball.seamKickX;
    } else {
      // Outfield turf bounce or rolling friction
      if (Math.abs(ball.vel.y) > 0.85) {
        if (ball.hitByBat) {
          ball.bouncedAfterHit = true;
          groundBouncedNow = true;
        }
        ball.vel.y = Math.abs(ball.vel.y) * 0.44;
        ball.vel.x *= 0.86;
        ball.vel.z *= 0.86;
      } else {
        // Rolling on lush grass
        if (ball.hitByBat) ball.bouncedAfterHit = true;
        ball.vel.y = 0;
        const grassFriction = Math.max(0, 1 - 1.35 * dt);
        ball.vel.x *= grassFriction;
        ball.vel.z *= grassFriction;
      }
    }
  }

  return { pitchBouncedNow, groundBouncedNow };
}
