export type Handedness = 'RHB' | 'LHB';
export type GameMode = 'chase2' | 'chase5' | 'nets';
export type CameraMode = 'batter' | 'broadcast' | 'side';

export type BowlingStyle =
  | 'fast_seam'
  | 'inswing'
  | 'outswing'
  | 'off_spin'
  | 'leg_spin'
  | 'mixed';

export type BowlingLine = 'auto' | 'wide_off' | 'off' | 'middle' | 'leg' | 'wide_leg';
export type BowlingLength = 'auto' | 'yorker' | 'full' | 'good' | 'short';
export type BowlingPace = 'slow' | 'medium' | 'fast';

export interface BowlingConfig {
  style: BowlingStyle;
  pace: BowlingPace;
  line: BowlingLine;
  length: BowlingLength;
  speedKph: number;
  autoBowl: boolean;
}

export type BatInputSource = 'tracker' | 'synthetic' | 'mouse' | 'preset';

export interface BatPoseFrame {
  type: 'bat_pose';
  v: number;
  ts_ms: number;
  seq: number;
  detected: boolean;
  confidence: number;
  pos_m: [number, number, number];
  quat: [number, number, number, number];
  vel_mps: [number, number, number];
  ang_vel_rps: [number, number, number];
  markers_visible: number;
  fps: number;
  source: BatInputSource;
  marker_world_m?: [number, number, number][];
}

export interface TrackerStatus {
  connected: boolean;
  url: string;
  mode: 'camera' | 'simulate' | 'disconnected';
  measuredFps: number;
  latencyMs: number;
  calibrated: boolean;
  cameraMount: 'below_tv' | 'above_tv';
  cameraHeightM: number;
  cameraDistanceM: number;
  cameraPitchDeg: number;
}

export type ContactZone = 'middle' | 'high' | 'toe' | 'inside_edge' | 'outside_edge' | 'none';

export interface ImpactTelemetry {
  batSpeedKph: number;
  exitSpeedKph: number;
  launchAngleDeg: number;
  azimuthDeg: number;
  timingMs: number; // negative = early, positive = late, 0 = perfect
  timingLabel: 'EARLY' | 'PERFECT' | 'GOOD' | 'LATE';
  contactZone: ContactZone;
  predictedDistanceM: number;
  impactPoint: [number, number, number];
}

export type OutcomeKind =
  | 'dot'
  | 'runs'
  | 'four'
  | 'six'
  | 'bowled'
  | 'caught'
  | 'wide';

export interface ShotRecord {
  id: number;
  overBall: string;
  outcome: OutcomeKind;
  runs: number;
  isWicket: boolean;
  endX: number;
  endZ: number;
  distanceM: number;
  deliverySpeedKph: number;
  deliveryStyle: BowlingStyle;
  bounceLength: Exclude<BowlingLength, 'auto'>;
  telemetry: ImpactTelemetry | null;
}

export type DeliveryPhase =
  | 'ready'
  | 'runup'
  | 'in_flight'
  | 'in_play'
  | 'result'
  | 'match_over';

export interface MatchState {
  mode: GameMode;
  runs: number;
  wickets: number;
  maxWickets: number;
  ballsBowled: number;
  maxBalls: number;
  targetRuns: number | null;
  currentOverLog: string[];
  shots: ShotRecord[];
  phase: DeliveryPhase;
  resultBanner: {
    headline: string;
    subline: string;
    accent: 'gold' | 'crimson' | 'emerald' | 'slate';
  } | null;
  lastTelemetry: ImpactTelemetry | null;
  lastDeliveryInfo: {
    style: BowlingStyle;
    speedKph: number;
    length: Exclude<BowlingLength, 'auto'>;
    line: Exclude<BowlingLine, 'auto'>;
  } | null;
  matchStatus: 'playing' | 'won' | 'lost';
}

export type ShotPresetId =
  | 'straight_drive'
  | 'cover_drive'
  | 'pull_shot'
  | 'leg_glance'
  | 'lofted_six'
  | 'defensive_block'
  | 'outside_edge';

export interface DevSwingConfig {
  timingOffsetMs: number;
  batSpeedKph: number;
  loftBiasDeg: number;
  showMarkersDebug: boolean;
  showTrajectory: boolean;
  handedness: Handedness;
}
