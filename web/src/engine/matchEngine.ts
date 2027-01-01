import * as THREE from 'three';
import type {
  BowlingConfig,
  GameMode,
  Handedness,
  ImpactTelemetry,
  MatchState,
  OutcomeKind,
  ShotRecord,
} from '../types/cricket';
import {
  BOUNDARY_RADIUS_M,
  STRIKER_STUMPS_Z,
  STUMP_HEIGHT_M,
  STUMP_SPREAD_X,
} from '../scene/stadium';
import { BALL_RADIUS_M } from '../scene/ballVisuals';
import { type ActiveDelivery, createDelivery, stepBallPhysics } from './ballPhysics';
import { resolveBatBallCollision } from './batCollision';

export interface MatchEvents {
  onPitchBounce?: (x: number, z: number, length: ActiveDelivery['length']) => void;
  onBatHit?: (telemetry: ImpactTelemetry) => void;
  onBowled?: (ballPos: THREE.Vector3, ballVel: THREE.Vector3) => void;
  onOutcome?: (outcome: OutcomeKind, runs: number, distanceM: number) => void;
  onStateChange?: (state: MatchState) => void;
}

const FIXED_DT = 1 / 240; // 240Hz physics to match high-FPS global shutter tracker
const OVAL_CENTER_Z = -8.84;

export class MatchEngine {
  public state: MatchState;
  public activeBall: ActiveDelivery | null = null;
  public runupProgress = 0;

  private readonly events: MatchEvents;
  private accumulator = 0;
  private phaseTimer = 0;
  private inPlayElapsed = 0;
  private shotIdCounter = 1;
  private currentTelemetry: ImpactTelemetry | null = null;
  private readonly prevBatPos = new THREE.Vector3();
  private readonly prevBatQuat = new THREE.Quaternion();
  private readonly subBatPos = new THREE.Vector3();
  private readonly subBatQuat = new THREE.Quaternion();
  private hasPrevBatPose = false;

  constructor(events: MatchEvents) {
    this.events = events;
    this.state = this.createInitialState('chase2');
  }

  private createInitialState(mode: GameMode): MatchState {
    const maxBalls = mode === 'chase2' ? 12 : mode === 'chase5' ? 30 : 9999;
    const targetRuns = mode === 'chase2' ? 22 : mode === 'chase5' ? 52 : null;
    const maxWickets = mode === 'nets' ? 99 : 3;

    return {
      mode,
      runs: 0,
      wickets: 0,
      maxWickets,
      ballsBowled: 0,
      maxBalls,
      targetRuns,
      currentOverLog: [],
      shots: [],
      phase: 'ready',
      resultBanner: null,
      lastTelemetry: null,
      lastDeliveryInfo: null,
      matchStatus: 'playing',
    };
  }

  public setMode(mode: GameMode): void {
    this.activeBall = null;
    this.runupProgress = 0;
    this.phaseTimer = 0;
    this.state = this.createInitialState(mode);
    this.emitState();
  }

  public restartMatch(): void {
    this.setMode(this.state.mode);
  }

  public startDelivery(config: BowlingConfig, handedness: Handedness): boolean {
    if (this.state.phase !== 'ready' && this.state.phase !== 'result') {
      return false;
    }
    if (this.state.matchStatus !== 'playing') {
      this.restartMatch();
    }

    this.activeBall = createDelivery(config, handedness);
    this.currentTelemetry = null;
    this.runupProgress = 0;
    this.phaseTimer = 0;
    this.inPlayElapsed = 0;
    this.state.phase = 'runup';
    this.state.resultBanner = null;
    this.state.lastDeliveryInfo = {
      style: this.activeBall.style,
      speedKph: Math.round(this.activeBall.speedKph),
      length: this.activeBall.length,
      line: this.activeBall.line,
    };
    this.emitState();
    return true;
  }

  public update(
    dt: number,
    batPos: THREE.Vector3,
    batQuat: THREE.Quaternion,
    batVel: THREE.Vector3,
    batAngVel: THREE.Vector3,
    autoBowl: boolean,
    bowlingConfig: BowlingConfig,
    handedness: Handedness,
    fielderStep: (
      ballPos: THREE.Vector3,
      ballVel: THREE.Vector3,
      bouncedAfterHit: boolean,
      stepDt: number
    ) => { fielderName: string; isCatch: boolean } | null,
    extraDepthM = 0
  ): void {
    const safeDt = Math.min(dt, 0.05);
    this.phaseTimer += safeDt;

    if (!this.hasPrevBatPose) {
      this.prevBatPos.copy(batPos);
      this.prevBatQuat.copy(batQuat);
      this.hasPrevBatPose = true;
    }

    if (this.state.phase === 'ready') {
      this.prevBatPos.copy(batPos);
      this.prevBatQuat.copy(batQuat);
      if (autoBowl && this.phaseTimer > 1.35) {
        this.startDelivery(bowlingConfig, handedness);
      }
      return;
    }

    if (this.state.phase === 'runup') {
      this.prevBatPos.copy(batPos);
      this.prevBatQuat.copy(batQuat);
      // Crisp 0.92s bowler run-up so living-room gameplay feels snappy & rhythmic
      this.runupProgress = Math.min(1.0, this.phaseTimer / 0.92);
      if (this.runupProgress >= 1.0) {
        this.state.phase = 'in_flight';
        this.phaseTimer = 0;
        this.emitState();
      }
      return;
    }

    if (this.state.phase === 'result') {
      this.prevBatPos.copy(batPos);
      this.prevBatQuat.copy(batQuat);
      const waitTime = autoBowl ? 2.1 : 2.6;
      if (this.phaseTimer > waitTime) {
        if (this.state.matchStatus !== 'playing') {
          this.state.phase = 'match_over';
          this.emitState();
        } else {
          this.state.phase = 'ready';
          this.state.resultBanner = null;
          this.phaseTimer = 0;
          this.emitState();
        }
      }
      return;
    }

    if (this.state.phase === 'match_over') {
      this.prevBatPos.copy(batPos);
      this.prevBatQuat.copy(batQuat);
      return;
    }

    // Active ball physics sub-stepping at 240Hz with interpolated bat sweep
    if (!this.activeBall) return;

    // Gentle bowler follow-through after release
    if (this.runupProgress < 1.35) {
      this.runupProgress = Math.min(1.35, this.runupProgress + safeDt * 0.9);
    }

    this.accumulator += safeDt;
    const totalSubsteps = Math.max(1, Math.floor(this.accumulator / FIXED_DT));
    let substepIdx = 0;

    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;
      substepIdx++;
      const alpha = substepIdx / totalSubsteps;
      this.subBatPos.lerpVectors(this.prevBatPos, batPos, alpha);
      this.subBatQuat.slerpQuaternions(this.prevBatQuat, batQuat, alpha);

      const ball = this.activeBall;
      if (!ball) break;

      const { pitchBouncedNow } = stepBallPhysics(ball, FIXED_DT);

      if (pitchBouncedNow && ball.bouncePos) {
        this.events.onPitchBounce?.(ball.bouncePos.x, ball.bouncePos.z, ball.length);
      }

      if (this.state.phase === 'in_flight') {
        // 1. Check 3D bat-ball collision against interpolated sub-step bat pose
        const telemetry = resolveBatBallCollision(
          ball,
          this.subBatPos,
          this.subBatQuat,
          batVel,
          batAngVel,
          extraDepthM
        );
        if (telemetry) {
          this.currentTelemetry = telemetry;
          this.state.lastTelemetry = telemetry;
          this.state.phase = 'in_play';
          this.inPlayElapsed = 0;
          this.phaseTimer = 0;
          this.events.onBatHit?.(telemetry);
          this.emitState();
          continue;
        }

        // 2. Check Striker Stumps collision (BOWLED!)
        if (this.checkStumpsHit(ball)) {
          this.events.onBowled?.(ball.pos.clone(), ball.vel.clone());
          this.concludeBall('bowled', 0, true, 'BOWLED!', 'Timber shattered!', 'crimson', ball);
          break;
        }

        // 3. Past the wicketkeeper -> Dot ball or Wide
        if (ball.pos.z > 5.4) {
          const isWide = Math.abs(ball.pos.x) > 0.96;
          if (isWide) {
            this.concludeBall('wide', 1, false, 'WIDE', '+1 Extra run', 'slate', ball);
          } else {
            this.concludeBall('dot', 0, false, 'DOT BALL', 'Through to the keeper', 'slate', ball);
          }
          break;
        }
      } else if (this.state.phase === 'in_play') {
        this.inPlayElapsed += FIXED_DT;

        // Check boundary crossing relative to oval center (0, -8.84)
        const distFromOvalCenter = Math.hypot(ball.pos.x, ball.pos.z - OVAL_CENTER_Z);
        const shotDistM = Math.round(Math.hypot(ball.pos.x, ball.pos.z));

        if (distFromOvalCenter >= BOUNDARY_RADIUS_M) {
          if (!ball.bouncedAfterHit) {
            const carry = Math.max(
              shotDistM,
              this.currentTelemetry?.predictedDistanceM ?? shotDistM
            );
            this.concludeBall(
              'six',
              6,
              false,
              `SIX! ${carry}m`,
              `${this.currentTelemetry?.exitSpeedKph ?? 125} km/h off the ${this.formatZone(
                this.currentTelemetry?.contactZone
              )}`,
              'emerald',
              ball,
              carry
            );
          } else {
            this.concludeBall(
              'four',
              4,
              false,
              'FOUR!',
              `Raced to the rope • ${this.currentTelemetry?.exitSpeedKph ?? 108} km/h`,
              'gold',
              ball,
              shotDistM
            );
          }
          break;
        }

        // Check AI fielder catch or ground stop (give 0.22s grace right off the bat)
        if (this.inPlayElapsed > 0.22) {
          const intercept = fielderStep(ball.pos, ball.vel, ball.bouncedAfterHit, FIXED_DT);
          if (intercept) {
            if (intercept.isCatch) {
              this.concludeBall(
                'caught',
                0,
                true,
                'CAUGHT!',
                `Taken cleanly by ${intercept.fielderName}`,
                'crimson',
                ball,
                shotDistM
              );
              break;
            } else {
              // Grounded & fielded — award 0, 1, 2, or 3 runs based on distance & retrieval time!
              const runs = this.computeFieldedRuns(shotDistM, this.inPlayElapsed);
              const label =
                runs === 0 ? 'DOT BALL' : runs === 1 ? '1 RUN' : `${runs} RUNS`;
              this.concludeBall(
                runs === 0 ? 'dot' : 'runs',
                runs,
                false,
                label,
                `Fielded by ${intercept.fielderName} (${shotDistM}m)`,
                runs >= 2 ? 'gold' : 'slate',
                ball,
                shotDistM
              );
              break;
            }
          }
        }

        // Ball stopped rolling in outfield before reaching fielder or rope
        const horizSpeed = Math.hypot(ball.vel.x, ball.vel.z);
        if (this.inPlayElapsed > 1.2 && ball.bouncedAfterHit && horizSpeed < 0.75) {
          const runs = this.computeFieldedRuns(shotDistM, this.inPlayElapsed);
          const label = runs === 0 ? 'DOT BALL' : runs === 1 ? '1 RUN' : `${runs} RUNS`;
          this.concludeBall(
            runs === 0 ? 'dot' : 'runs',
            runs,
            false,
            label,
            `Stopped at ${shotDistM}m`,
            runs >= 2 ? 'gold' : 'slate',
            ball,
            shotDistM
          );
          break;
        }

        // Safety timeout
        if (this.inPlayElapsed > 6.5) {
          const runs = this.computeFieldedRuns(shotDistM, this.inPlayElapsed);
          this.concludeBall(
            runs === 0 ? 'dot' : 'runs',
            runs,
            false,
            runs === 0 ? 'DOT BALL' : `${runs} RUN${runs > 1 ? 'S' : ''}`,
            `Ball dead at ${shotDistM}m`,
            'slate',
            ball,
            shotDistM
          );
          break;
        }
      }
    }

    this.prevBatPos.copy(batPos);
    this.prevBatQuat.copy(batQuat);
  }

  private checkStumpsHit(ball: ActiveDelivery): boolean {
    const z0 = ball.prevPos.z;
    const z1 = ball.pos.z;
    if (z0 <= STRIKER_STUMPS_Z && z1 >= STRIKER_STUMPS_Z) {
      const t = (STRIKER_STUMPS_Z - z0) / Math.max(0.0001, z1 - z0);
      const x = THREE.MathUtils.lerp(ball.prevPos.x, ball.pos.x, t);
      const y = THREE.MathUtils.lerp(ball.prevPos.y, ball.pos.y, t);
      const halfStumpWidth = STUMP_SPREAD_X + BALL_RADIUS_M + 0.018;
      return Math.abs(x) <= halfStumpWidth && y >= 0 && y <= STUMP_HEIGHT_M + BALL_RADIUS_M;
    }
    return false;
  }

  private computeFieldedRuns(distanceM: number, elapsedSec: number): number {
    if (distanceM < 11) return 0;
    if (distanceM < 28 && elapsedSec < 2.2) return 1;
    if (distanceM < 46) return 2;
    return 3;
  }

  private formatZone(zone?: ImpactTelemetry['contactZone']): string {
    switch (zone) {
      case 'middle':
        return 'sweet spot';
      case 'high':
        return 'upper blade';
      case 'toe':
        return 'toe';
      case 'inside_edge':
        return 'inside edge';
      case 'outside_edge':
        return 'outside edge';
      default:
        return 'bat';
    }
  }

  private concludeBall(
    outcome: OutcomeKind,
    runs: number,
    isWicket: boolean,
    headline: string,
    subline: string,
    accent: 'gold' | 'crimson' | 'emerald' | 'slate',
    ball: ActiveDelivery,
    distanceOverrideM?: number
  ): void {
    const isLegalBall = outcome !== 'wide';
    this.state.runs += runs;
    if (isWicket) {
      this.state.wickets += 1;
    }
    if (isLegalBall) {
      this.state.ballsBowled += 1;
    }

    // Over-by-over pill notation
    const symbol =
      outcome === 'wide'
        ? 'Wd'
        : isWicket
          ? 'W'
          : runs === 0
            ? '•'
            : String(runs);

    if (isLegalBall && this.state.currentOverLog.filter((s) => s !== 'Wd').length >= 6) {
      this.state.currentOverLog = [symbol];
    } else {
      this.state.currentOverLog = [...this.state.currentOverLog, symbol];
    }

    const overs = Math.floor(this.state.ballsBowled / 6);
    const balls = this.state.ballsBowled % 6;
    const dist = distanceOverrideM ?? Math.round(Math.hypot(ball.pos.x, ball.pos.z));

    const record: ShotRecord = {
      id: this.shotIdCounter++,
      overBall: `${overs}.${balls}`,
      outcome,
      runs,
      isWicket,
      endX: ball.pos.x,
      endZ: ball.pos.z,
      distanceM: dist,
      deliverySpeedKph: Math.round(ball.speedKph),
      deliveryStyle: ball.style,
      bounceLength: ball.length,
      telemetry: this.currentTelemetry,
    };
    this.state.shots = [...this.state.shots.slice(-48), record];

    // Check Chase Win / Loss condition
    if (this.state.mode !== 'nets' && this.state.targetRuns !== null) {
      if (this.state.runs >= this.state.targetRuns) {
        this.state.matchStatus = 'won';
        headline = 'MATCH WON!';
        subline = `Chased ${this.state.targetRuns} with ${
          this.state.maxBalls - this.state.ballsBowled
        } balls to spare!`;
        accent = 'emerald';
      } else if (
        this.state.wickets >= this.state.maxWickets ||
        this.state.ballsBowled >= this.state.maxBalls
      ) {
        this.state.matchStatus = 'lost';
        headline = 'INNINGS OVER';
        subline = `Finished ${this.state.runs}/${this.state.wickets} — fell ${
          this.state.targetRuns - this.state.runs
        } runs short`;
        accent = 'crimson';
      }
    }

    this.state.resultBanner = { headline, subline, accent };
    this.state.phase = 'result';
    this.phaseTimer = 0;

    this.events.onOutcome?.(outcome, runs, dist);
    this.emitState();
  }

  private emitState(): void {
    this.events.onStateChange?.({ ...this.state });
  }
}
