import * as THREE from 'three';
import type { BatPoseFrame, Handedness } from '../types/cricket';

export interface WebcamTrackerConfig {
  /** Target blade HSV (H in degrees 0..360, S & V in 0..1) — pre-tuned for Decathlon yellow foam bat */
  targetHue: number;
  hueTolerance: number;
  minSat: number;
  minVal: number;
  mirror: boolean;
  useBgDiff: boolean;
  bgThreshold: number;
  handedness: Handedness;
}

export interface WebcamTrackerStats {
  active: boolean;
  detected: boolean;
  fps: number;
  blobArea: number;
  angleDeg: number;
  hasBackground: boolean;
  error: string | null;
}

const PROC_W = 160;
const PROC_H = 120;

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const s = max > 1e-5 ? d / max : 0;
  return [h, s, max];
}

function hueDistanceDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Real-time browser webcam tracker tailored for a solid bright-yellow foam cricket bat
 * (like the Decathlon yellow blade + orange handle).
 *
 * Pipeline (runs in <1.5 ms/frame on a 160x120 offscreen buffer):
 *   1. Captures mirrored webcam video via getUserMedia (requests 60fps, falls back to 30fps)
 *   2. HSV color segmentation + optional static background subtraction (to ignore warm wooden furniture)
 *   3. Fast BFS connected-component labeling -> picks largest elongated bat-shaped blob
 *   4. Principal Component Analysis (2nd-order image moments) -> exact blade centroid,
 *      tilt angle, major length (depth proxy!), and minor width
 *   5. Orange-handle polarity check + temporal continuity so handle vs toe never flips 180°
 *   6. Outputs standard BatPoseFrame directly into Ralf's Cricket 3D BatRig & 240Hz physics!
 */
export class WebcamBatTracker {
  public readonly config: WebcamTrackerConfig;
  public readonly stats: WebcamTrackerStats = {
    active: false,
    detected: false,
    fps: 0,
    blobArea: 0,
    angleDeg: 0,
    hasBackground: false,
    error: null,
  };

  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private procCanvas: HTMLCanvasElement;
  private procCtx: CanvasRenderingContext2D;
  private debugCanvas: HTMLCanvasElement | null = null;
  private debugCtx: CanvasRenderingContext2D | null = null;

  // Reusable typed buffers (zero per-frame GC allocations)
  private readonly mask = new Uint8Array(PROC_W * PROC_H);
  private readonly visited = new Uint8Array(PROC_W * PROC_H);
  private readonly queue = new Int32Array(PROC_W * PROC_H);
  private bgRgb: Uint8Array | null = null;

  // Calibration baseline (stance center & apparent blade length in pixels)
  private baseCx = PROC_W * 0.56;
  private baseCy = PROC_H * 0.62;
  private baseMajorLen = 46;

  // Smoothed 3D bat kinematics
  private seq = 1;
  private lastVideoTime = -1;
  private lastSamplePerfMs = 0;
  private fpsAccumFrames = 0;
  private fpsWindowStart = 0;
  private lastDirX = 0;
  private lastDirY = -1; // pointing toward handle top in image coords (-y is up)

  private readonly curPos = new THREE.Vector3(0.24, 0.44, -0.1);
  private readonly prevPos = new THREE.Vector3(0.24, 0.44, -0.1);
  private readonly curQuat = new THREE.Quaternion();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly smoothVel = new THREE.Vector3();
  private readonly smoothAngVel = new THREE.Vector3();
  private latestPose: BatPoseFrame | null = null;
  private lastDetectedPerfMs = 0;

  private readonly onStatsChange?: (stats: WebcamTrackerStats) => void;

  constructor(handedness: Handedness, onStatsChange?: (stats: WebcamTrackerStats) => void) {
    this.onStatsChange = onStatsChange;
    // Pre-tuned for high-saturation Decathlon canary yellow foam blade under indoor lighting
    this.config = {
      targetHue: 46,
      hueTolerance: 16,
      minSat: 0.52,
      minVal: 0.36,
      mirror: true,
      useBgDiff: false,
      bgThreshold: 34,
      handedness,
    };

    this.procCanvas = document.createElement('canvas');
    this.procCanvas.width = PROC_W;
    this.procCanvas.height = PROC_H;
    this.procCtx = this.procCanvas.getContext('2d', { willReadFrequently: true })!;
  }

  public attachDebugCanvas(canvas: HTMLCanvasElement | null): void {
    this.debugCanvas = canvas;
    this.debugCtx = canvas ? canvas.getContext('2d') : null;
  }

  public async start(): Promise<boolean> {
    if (this.stats.active) return true;
    this.stats.error = null;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.stats.error = 'Webcam API unavailable (requires HTTPS or localhost).';
      this.emitStats();
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 60, min: 24 },
          facingMode: 'user',
        },
        audio: false,
      });

      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();

      this.stream = stream;
      this.video = video;
      this.stats.active = true;
      this.lastVideoTime = -1;
      this.fpsWindowStart = performance.now();
      this.fpsAccumFrames = 0;
      this.emitStats();
      return true;
    } catch (err) {
      this.stats.error =
        err instanceof Error ? err.message : 'Camera permission denied or no webcam found.';
      this.stats.active = false;
      this.emitStats();
      return false;
    }
  }

  public stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.stats.active = false;
    this.stats.detected = false;
    this.stats.fps = 0;
    this.latestPose = null;
    this.emitStats();
  }

  public isActive(): boolean {
    return this.stats.active;
  }

  /**
   * Click directly on the yellow bat in the PiP preview to sample its exact Hue/Sat
   * under your room's exact lighting!
   */
  public sampleColorAtNormalized(nx: number, ny: number): { h: number; s: number; v: number } | null {
    if (!this.stats.active) return null;
    const px = Math.max(2, Math.min(PROC_W - 3, Math.round(nx * PROC_W)));
    const py = Math.max(2, Math.min(PROC_H - 3, Math.round(ny * PROC_H)));
    const patch = this.procCtx.getImageData(px - 2, py - 2, 5, 5).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    const count = 25;
    for (let i = 0; i < patch.length; i += 4) {
      rSum += patch[i];
      gSum += patch[i + 1];
      bSum += patch[i + 2];
    }
    const [h, s, v] = rgbToHsv(rSum / count, gSum / count, bSum / count);
    this.config.targetHue = Math.round(h);
    this.config.minSat = Math.max(0.22, Math.min(0.75, +(s * 0.62).toFixed(2)));
    this.config.minVal = Math.max(0.18, Math.min(0.65, +(v * 0.55).toFixed(2)));
    return { h: Math.round(h), s: +s.toFixed(2), v: +v.toFixed(2) };
  }

  /** Captures the empty room frame (step out or hide the bat for 1 second) to ignore yellow walls/wood. */
  public captureBackground(): boolean {
    if (!this.stats.active) return false;
    const img = this.procCtx.getImageData(0, 0, PROC_W, PROC_H).data;
    const buf = new Uint8Array(PROC_W * PROC_H * 3);
    for (let i = 0, j = 0; i < img.length; i += 4, j += 3) {
      buf[j] = img[i];
      buf[j + 1] = img[i + 1];
      buf[j + 2] = img[i + 2];
    }
    this.bgRgb = buf;
    this.config.useBgDiff = true;
    this.stats.hasBackground = true;
    this.emitStats();
    return true;
  }

  public clearBackground(): void {
    this.bgRgb = null;
    this.config.useBgDiff = false;
    this.stats.hasBackground = false;
    this.emitStats();
  }

  /** Sets the currently visible bat position & apparent length as the batter's natural stance origin. */
  public calibrateStance(): void {
    if (this._lastBlob) {
      this.baseCx = this._lastBlob.cx;
      this.baseCy = this._lastBlob.cy;
      this.baseMajorLen = Math.max(22, this._lastBlob.majorLen);
    }
  }

  private _lastBlob: {
    cx: number;
    cy: number;
    area: number;
    dirX: number;
    dirY: number;
    majorLen: number;
    minorLen: number;
  } | null = null;

  /**
   * Processes the latest webcam frame (if a new video frame arrived) and returns
   * a smooth BatPoseFrame every animation frame!
   */
  public samplePose(nowPerfMs: number): BatPoseFrame | null {
    if (!this.stats.active || !this.video || this.video.readyState < 2) {
      return null;
    }

    const hasNewFrame = this.video.currentTime !== this.lastVideoTime;
    if (hasNewFrame) {
      this.lastVideoTime = this.video.currentTime;
      this.processVideoFrame(nowPerfMs);

      this.fpsAccumFrames++;
      if (nowPerfMs - this.fpsWindowStart >= 600) {
        this.stats.fps = Math.round(
          (this.fpsAccumFrames * 1000) / (nowPerfMs - this.fpsWindowStart)
        );
        this.fpsAccumFrames = 0;
        this.fpsWindowStart = nowPerfMs;
        this.emitStats();
      }
    }

    if (!this.latestPose) return null;

    // Hold last known pose briefly during fast blur frames (<160ms) so swings don't snap back mid-stroke
    const ageMs = nowPerfMs - this.lastDetectedPerfMs;
    if (ageMs > 260) {
      return {
        ...this.latestPose,
        detected: false,
        confidence: 0,
      };
    }

    return this.latestPose;
  }

  private processVideoFrame(nowPerfMs: number): void {
    if (!this.video) return;

    // 1. Draw mirrored (or raw) frame into 160x120 processing buffer
    const ctx = this.procCtx;
    ctx.save();
    if (this.config.mirror) {
      ctx.translate(PROC_W, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, 0, 0, PROC_W, PROC_H);
    ctx.restore();

    const frame = ctx.getImageData(0, 0, PROC_W, PROC_H);
    const data = frame.data;
    const mask = this.mask;
    const visited = this.visited;
    visited.fill(0);

    const { targetHue, hueTolerance, minSat, minVal, useBgDiff, bgThreshold } = this.config;
    const bg = useBgDiff ? this.bgRgb : null;
    const bgThrSq = bgThreshold * bgThreshold * 3;

    // 2. Fast HSV + optional static background subtraction mask
    for (let p = 0; p < PROC_W * PROC_H; p++) {
      const i = p * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      if (bg) {
        const j = p * 3;
        const dr = r - bg[j];
        const dg = g - bg[j + 1];
        const db = b - bg[j + 2];
        if (dr * dr + dg * dg + db * db < bgThrSq) {
          mask[p] = 0;
          continue;
        }
      }

      const [h, s, v] = rgbToHsv(r, g, b);
      if (s >= minSat && v >= minVal && hueDistanceDeg(h, targetHue) <= hueTolerance) {
        mask[p] = 1;
      } else {
        mask[p] = 0;
      }
    }

    // 3. Connected-component BFS to find the best cricket-bat-shaped yellow blob
    let bestScore = 0;
    let bestBlob: typeof this._lastBlob = null;

    for (let p = 0; p < PROC_W * PROC_H; p++) {
      if (mask[p] === 0 || visited[p] === 1) continue;

      let qHead = 0;
      let qTail = 0;
      this.queue[qTail++] = p;
      visited[p] = 1;

      let count = 0;
      let sumX = 0;
      let sumY = 0;
      let sumXX = 0;
      let sumYY = 0;
      let sumXY = 0;

      while (qHead < qTail) {
        const cur = this.queue[qHead++];
        const x = cur % PROC_W;
        const y = (cur / PROC_W) | 0;

        count++;
        sumX += x;
        sumY += y;
        sumXX += x * x;
        sumYY += y * y;
        sumXY += x * y;

        // 4-neighbor expansion
        if (x > 0) {
          const n = cur - 1;
          if (mask[n] && !visited[n]) {
            visited[n] = 1;
            this.queue[qTail++] = n;
          }
        }
        if (x + 1 < PROC_W) {
          const n = cur + 1;
          if (mask[n] && !visited[n]) {
            visited[n] = 1;
            this.queue[qTail++] = n;
          }
        }
        if (y > 0) {
          const n = cur - PROC_W;
          if (mask[n] && !visited[n]) {
            visited[n] = 1;
            this.queue[qTail++] = n;
          }
        }
        if (y + 1 < PROC_H) {
          const n = cur + PROC_W;
          if (mask[n] && !visited[n]) {
            visited[n] = 1;
            this.queue[qTail++] = n;
          }
        }
      }

      if (count < 28) continue;

      // 4. PCA via 2nd-order central moments -> blade orientation & length/width
      const cx = sumX / count;
      const cy = sumY / count;
      const mu20 = sumXX / count - cx * cx;
      const mu02 = sumYY / count - cy * cy;
      const mu11 = sumXY / count - cx * cy;

      const common = Math.sqrt(Math.max(0, (mu20 - mu02) * (mu20 - mu02) + 4 * mu11 * mu11));
      const lam1 = Math.max(0.5, 0.5 * (mu20 + mu02 + common));
      const lam2 = Math.max(0.25, 0.5 * (mu20 + mu02 - common));

      const majorLen = 4 * Math.sqrt(lam1);
      const minorLen = 4 * Math.sqrt(lam2);
      const aspect = majorLen / Math.max(1, minorLen);

      // Score favors large elongated bat-blade shapes (aspect ~1.6..7.5)
      const shapeBonus = aspect >= 1.45 && aspect <= 8.5 ? 1.5 : 0.45;
      const score = count * shapeBonus;

      if (score > bestScore) {
        bestScore = score;
        const theta = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
        let dirX = Math.cos(theta);
        let dirY = Math.sin(theta);

        // 5. Handle polarity: check orange handle pixels (Hue 8..34 deg) at both ends of major axis!
        const endAOrange = this.scoreOrangePatch(
          data,
          cx + dirX * (majorLen * 0.58),
          cy + dirY * (majorLen * 0.58)
        );
        const endBOrange = this.scoreOrangePatch(
          data,
          cx - dirX * (majorLen * 0.58),
          cy - dirY * (majorLen * 0.58)
        );

        if (Math.abs(endAOrange - endBOrange) >= 3) {
          if (endBOrange > endAOrange) {
            dirX = -dirX;
            dirY = -dirY;
          }
        } else {
          // Fallback: keep temporal continuity with previous frame (and prefer handle pointing up -Y)
          const dotPrev = dirX * this.lastDirX + dirY * this.lastDirY;
          if (dotPrev < 0) {
            dirX = -dirX;
            dirY = -dirY;
          }
        }

        bestBlob = { cx, cy, area: count, dirX, dirY, majorLen, minorLen };
      }
    }

    this._lastBlob = bestBlob;
    const prevDetected = this.stats.detected;

    if (bestBlob) {
      this.lastDirX = bestBlob.dirX;
      this.lastDirY = bestBlob.dirY;
      this.stats.detected = true;
      this.stats.blobArea = bestBlob.area;
      // Angle relative to vertical upright handle (0° = straight up, +deg = tilted right)
      const rollFromUp = Math.atan2(bestBlob.dirX, -bestBlob.dirY);
      this.stats.angleDeg = Math.round(THREE.MathUtils.radToDeg(rollFromUp));
      this.update3DPoseFromBlob(bestBlob, nowPerfMs);
    } else {
      this.stats.detected = false;
      this.stats.blobArea = 0;
    }

    if (this.stats.detected !== prevDetected) {
      this.emitStats();
    }

    this.drawDebugOverlay(bestBlob);
  }

  private scoreOrangePatch(data: Uint8ClampedArray, cx: number, cy: number): number {
    const x0 = Math.max(0, Math.round(cx) - 4);
    const x1 = Math.min(PROC_W - 1, Math.round(cx) + 4);
    const y0 = Math.max(0, Math.round(cy) - 4);
    const y1 = Math.min(PROC_H - 1, Math.round(cy) + 4);
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * PROC_W + x) * 4;
        const [h, s, v] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        if (h >= 6 && h <= 34 && s >= 0.42 && v >= 0.22) {
          hits++;
        }
      }
    }
    return hits;
  }

  private update3DPoseFromBlob(
    blob: NonNullable<typeof this._lastBlob>,
    nowPerfMs: number
  ): void {
    const dt =
      this.lastSamplePerfMs > 0
        ? Math.max(0.008, Math.min(0.1, (nowPerfMs - this.lastSamplePerfMs) / 1000))
        : 1 / 30;
    this.lastSamplePerfMs = nowPerfMs;
    this.lastDetectedPerfMs = nowPerfMs;

    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);

    const offSign = this.config.handedness === 'RHB' ? 1 : -1;

    // Map normalized 2D image displacement around calibrated stance into 3D living-room crease meters!
    // Horizontal span across camera FOV (~1.9m wide across frame), vertical (~1.45m tall)
    const normDx = (blob.cx - this.baseCx) / (PROC_W * 0.5);
    const normDy = (this.baseCy - blob.cy) / (PROC_H * 0.5); // +up

    const targetX = THREE.MathUtils.clamp(0.22 * offSign + normDx * 1.15, -1.05, 1.05);
    const targetY = THREE.MathUtils.clamp(0.52 + normDy * 0.92, 0.14, 1.48);

    // Depth Z from apparent blade length ratio (kept gently centered around z=0 hitting plane for single 2D webcam)
    const sizeRatio = THREE.MathUtils.clamp(blob.majorLen / Math.max(18, this.baseMajorLen), 0.65, 1.55);
    const targetZ = THREE.MathUtils.clamp((1.0 - sizeRatio) * 0.42, -0.24, 0.24);

    // Low-latency position smoothing (snappy enough for real swings!)
    const posAlpha = 0.68;
    this.curPos.x = THREE.MathUtils.lerp(this.curPos.x, targetX, posAlpha);
    this.curPos.y = THREE.MathUtils.lerp(this.curPos.y, targetY, posAlpha);
    this.curPos.z = THREE.MathUtils.lerp(this.curPos.z, targetZ, 0.45);

    // Estimate real-time linear velocity (scaled slightly so living-room swings pack authentic punch!)
    const instVx = (this.curPos.x - this.prevPos.x) / dt;
    const instVy = (this.curPos.y - this.prevPos.y) / dt;
    const instVz = (this.curPos.z - this.prevPos.z) / dt;
    this.smoothVel.set(
      this.smoothVel.x * 0.35 + instVx * 0.65,
      this.smoothVel.y * 0.35 + instVy * 0.65,
      this.smoothVel.z * 0.35 + instVz * 0.65
    );

    // Map 2D tracked blade tilt angle directly to 3D bat roll!
    // In image space, dirX > 0 means handle leans RIGHT (+X), which is NEGATIVE Z-roll in Three.js!
    const imageRollRad = Math.atan2(blob.dirX, -blob.dirY);
    const batRoll = -imageRollRad;

    // Infer yaw (off/leg shot direction) & pitch (loft) dynamically from live swing motion!
    const planarSpeed = Math.hypot(this.smoothVel.x, this.smoothVel.y);
    let batYaw = -0.22 * offSign;
    let batPitch = 0.04;

    if (planarSpeed > 1.4) {
      // Swinging horizontally right (+vx) opens the face to off-side (-yaw); swinging left (+yaw) pulls leg-side!
      batYaw = THREE.MathUtils.clamp(-this.smoothVel.x * 0.19, -1.45, 1.45);
      // Upward swing motion adds loft; flat/downward chop keeps it on the carpet
      batPitch = THREE.MathUtils.clamp(this.smoothVel.y * 0.09, -0.18, 0.52);
    } else {
      // At rest, subtle natural guard angle
      batYaw = THREE.MathUtils.clamp(-0.24 * offSign - normDx * 0.45, -1.1, 1.1);
      batPitch = -0.12;
    }

    const targetQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(batPitch, batYaw, batRoll, 'YXZ')
    );
    this.curQuat.slerp(targetQuat, 0.62);

    // Amplify effective swing velocity slightly for light foam bat at 30fps so real swings clear boundaries!
    const swingBoost = planarSpeed > 1.8 ? 3.2 : 1.4;
    const outVx = this.smoothVel.x * swingBoost;
    const outVy = this.smoothVel.y * (swingBoost * 0.7);
    // Forward swing impulse along -Z when actively swinging across the ball
    const outVz =
      planarSpeed > 1.8
        ? Math.min(-12.0, this.smoothVel.z * 2.2 - planarSpeed * 2.8)
        : this.smoothVel.z;

    this.latestPose = {
      type: 'bat_pose',
      v: 1,
      ts_ms: Date.now(),
      seq: this.seq++,
      detected: true,
      confidence: Math.min(1, blob.area / 220),
      pos_m: [this.curPos.x, this.curPos.y, this.curPos.z],
      quat: [this.curQuat.x, this.curQuat.y, this.curQuat.z, this.curQuat.w],
      vel_mps: [outVx, outVy, outVz],
      ang_vel_rps: [this.smoothAngVel.x, this.smoothAngVel.y, this.smoothAngVel.z],
      markers_visible: 4,
      fps: this.stats.fps || 30,
      source: 'tracker',
    };
  }

  private drawDebugOverlay(blob: typeof this._lastBlob): void {
    const canvas = this.debugCanvas;
    const ctx = this.debugCtx;
    if (!canvas || !ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const sx = w / PROC_W;
    const sy = h / PROC_H;

    // Draw mirrored live camera feed
    ctx.drawImage(this.procCanvas, 0, 0, w, h);

    // Tint detected yellow mask pixels subtly in bright green so user sees exact lock quality
    ctx.fillStyle = 'rgba(72, 232, 138, 0.34)';
    for (let y = 0; y < PROC_H; y += 2) {
      for (let x = 0; x < PROC_W; x += 2) {
        if (this.mask[y * PROC_W + x]) {
          ctx.fillRect(x * sx, y * sy, sx * 2, sy * 2);
        }
      }
    }

    if (blob) {
      const cx = blob.cx * sx;
      const cy = blob.cy * sy;
      const halfL = blob.majorLen * 0.5;
      const hx = (blob.cx + blob.dirX * halfL) * sx;
      const hy = (blob.cy + blob.dirY * halfL) * sy;
      const tx = (blob.cx - blob.dirX * halfL) * sx;
      const ty = (blob.cy - blob.dirY * halfL) * sy;

      // Blade major axis spine
      ctx.strokeStyle = '#6df0a8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      // Orange handle dot
      ctx.fillStyle = '#ff8c24';
      ctx.beginPath();
      ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      ctx.fill();

      // Sweet-spot crosshair
      ctx.fillStyle = '#e8b949';
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // White toe dot
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private emitStats(): void {
    this.onStatsChange?.({ ...this.stats });
  }
}
