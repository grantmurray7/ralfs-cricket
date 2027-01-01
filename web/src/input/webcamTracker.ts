import * as THREE from 'three';
import type { BatPoseFrame, Handedness } from '../types/cricket';

export interface WebcamTrackerConfig {
  /** Target yellow blade HSV (H 0..360, S & V 0..1) */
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
  dotsFound: number;
  angleDeg: number;
  yawDeg: number;
  hasBackground: boolean;
  error: string | null;
}

// 320x240 gives 4x more pixels than 160x120 so the 28mm & 18mm black dots resolve crisply on a laptop webcam!
const PROC_W = 320;
const PROC_H = 240;

interface DetectedDot {
  x: number;
  y: number;
  area: number;
  along: number; // projection along blade axis (positive = toward handle)
  across: number; // projection across blade axis
}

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
 * Browser webcam tracker tuned for your Decathlon yellow foam bat + 8 matte-black dots:
 *   - Front face (4 dots): 30, 196 (-26mm), 220 (+26mm), 300 mm from toe
 *   - Bowler's-left edge (4 dots): 70, 137, 225, 305 mm from toe
 *
 * Stage 1: Segments the bright yellow foam blade at 160x120 stride-2 (<0.8 ms) for rock-solid ROI & swing fallback.
 * Stage 2: Runs full 320x240 dark-dot detection strictly INSIDE the yellow blade ROI (<0.6 ms)
 *          to lock onto the matte-black dots for exact toe/handle polarity, depth, roll, and face yaw!
 */
export class WebcamBatTracker {
  public readonly config: WebcamTrackerConfig;
  public readonly stats: WebcamTrackerStats = {
    active: false,
    detected: false,
    fps: 0,
    blobArea: 0,
    dotsFound: 0,
    angleDeg: 0,
    yawDeg: 0,
    hasBackground: false,
    error: null,
  };

  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private procCanvas: HTMLCanvasElement;
  private procCtx: CanvasRenderingContext2D;
  private debugCanvas: HTMLCanvasElement | null = null;
  private debugCtx: CanvasRenderingContext2D | null = null;

  // Coarse 160x120 buffers for fast yellow blade segmentation
  private readonly cw = PROC_W / 2;
  private readonly ch = PROC_H / 2;
  private readonly yellowMask: Uint8Array;
  private readonly visited: Uint8Array;
  private readonly queue: Int32Array;
  private bgRgb: Uint8Array | null = null;

  // Calibration baseline
  private baseCx = PROC_W * 0.54;
  private baseCy = PROC_H * 0.6;
  private baseSpanPx = 92;

  // Smoothed 3D bat kinematics
  private seq = 1;
  private lastVideoTime = -1;
  private lastSamplePerfMs = 0;
  private fpsAccumFrames = 0;
  private fpsWindowStart = 0;
  private lastDirX = 0;
  private lastDirY = -1;

  private readonly curPos = new THREE.Vector3(0.24, 0.44, -0.1);
  private readonly prevPos = new THREE.Vector3(0.24, 0.44, -0.1);
  private readonly curQuat = new THREE.Quaternion();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly smoothVel = new THREE.Vector3();
  private readonly smoothAngVel = new THREE.Vector3();
  private smoothYaw = -0.24;
  private latestPose: BatPoseFrame | null = null;
  private lastDetectedPerfMs = 0;

  private _lastBlob: {
    cx: number;
    cy: number;
    area: number;
    dirX: number;
    dirY: number;
    majorLen: number;
    minorLen: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    meanYellowLum: number;
    dots: DetectedDot[];
  } | null = null;

  private readonly onStatsChange?: (stats: WebcamTrackerStats) => void;

  constructor(handedness: Handedness, onStatsChange?: (stats: WebcamTrackerStats) => void) {
    this.onStatsChange = onStatsChange;
    this.config = {
      targetHue: 46,
      hueTolerance: 18,
      minSat: 0.48,
      minVal: 0.34,
      mirror: true,
      useBgDiff: false,
      bgThreshold: 34,
      handedness,
    };

    this.yellowMask = new Uint8Array(this.cw * this.ch);
    this.visited = new Uint8Array(this.cw * this.ch);
    this.queue = new Int32Array(this.cw * this.ch);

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
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.stats.active = false;
    this.stats.detected = false;
    this.stats.dotsFound = 0;
    this.stats.fps = 0;
    this.latestPose = null;
    this.emitStats();
  }

  public isActive(): boolean {
    return this.stats.active;
  }

  public sampleColorAtNormalized(nx: number, ny: number): { h: number; s: number; v: number } | null {
    if (!this.stats.active) return null;
    const px = Math.max(3, Math.min(PROC_W - 4, Math.round(nx * PROC_W)));
    const py = Math.max(3, Math.min(PROC_H - 4, Math.round(ny * PROC_H)));
    const patch = this.procCtx.getImageData(px - 3, py - 3, 7, 7).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    const count = 49;
    for (let i = 0; i < patch.length; i += 4) {
      rSum += patch[i];
      gSum += patch[i + 1];
      bSum += patch[i + 2];
    }
    const [h, s, v] = rgbToHsv(rSum / count, gSum / count, bSum / count);
    this.config.targetHue = Math.round(h);
    this.config.minSat = Math.max(0.22, Math.min(0.75, +(s * 0.6).toFixed(2)));
    this.config.minVal = Math.max(0.18, Math.min(0.65, +(v * 0.52).toFixed(2)));
    return { h: Math.round(h), s: +s.toFixed(2), v: +v.toFixed(2) };
  }

  public captureBackground(): boolean {
    if (!this.stats.active) return false;
    const img = this.procCtx.getImageData(0, 0, PROC_W, PROC_H).data;
    const buf = new Uint8Array(this.cw * this.ch * 3);
    for (let y = 0; y < this.ch; y++) {
      for (let x = 0; x < this.cw; x++) {
        const src = ((y * 2) * PROC_W + x * 2) * 4;
        const dst = (y * this.cw + x) * 3;
        buf[dst] = img[src];
        buf[dst + 1] = img[src + 1];
        buf[dst + 2] = img[src + 2];
      }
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

  public calibrateStance(): void {
    if (this._lastBlob) {
      this.baseCx = this._lastBlob.cx;
      this.baseCy = this._lastBlob.cy;
      this.baseSpanPx = Math.max(40, this._lastBlob.majorLen);
    }
  }

  public samplePose(nowPerfMs: number): BatPoseFrame | null {
    if (!this.stats.active || !this.video || this.video.readyState < 2) {
      return null;
    }

    const hasNewFrame = this.video.currentTime !== this.lastVideoTime;
    if (hasNewFrame) {
      this.lastVideoTime = this.video.currentTime;
      this.processVideoFrame(nowPerfMs);

      this.fpsAccumFrames++;
      if (nowPerfMs - this.fpsWindowStart >= 500) {
        this.stats.fps = Math.round(
          (this.fpsAccumFrames * 1000) / (nowPerfMs - this.fpsWindowStart)
        );
        this.fpsAccumFrames = 0;
        this.fpsWindowStart = nowPerfMs;
        this.emitStats();
      }
    }

    if (!this.latestPose) return null;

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

    // Stage 1: Coarse 160x120 yellow-blade segmentation
    const cw = this.cw;
    const ch = this.ch;
    const yMask = this.yellowMask;
    const visited = this.visited;
    visited.fill(0);

    const { targetHue, hueTolerance, minSat, minVal, useBgDiff, bgThreshold } = this.config;
    const bg = useBgDiff ? this.bgRgb : null;
    const bgThrSq = bgThreshold * bgThreshold * 3;

    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const cp = y * cw + x;
        const i = ((y * 2) * PROC_W + x * 2) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];

        if (bg) {
          const j = cp * 3;
          const dr = r - bg[j];
          const dg = g - bg[j + 1];
          const db = b - bg[j + 2];
          if (dr * dr + dg * dg + db * db < bgThrSq) {
            yMask[cp] = 0;
            continue;
          }
        }

        const [h, s, v] = rgbToHsv(r, g, b);
        yMask[cp] = s >= minSat && v >= minVal && hueDistanceDeg(h, targetHue) <= hueTolerance ? 1 : 0;
      }
    }

    // BFS connected components to find the yellow foam blade
    let bestScore = 0;
    let bestBlob: typeof this._lastBlob = null;

    for (let p = 0; p < cw * ch; p++) {
      if (!yMask[p] || visited[p]) continue;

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
      let minX = cw;
      let maxX = 0;
      let minY = ch;
      let maxY = 0;
      let lumSum = 0;

      while (qHead < qTail) {
        const cur = this.queue[qHead++];
        const x = cur % cw;
        const y = (cur / cw) | 0;

        count++;
        sumX += x;
        sumY += y;
        sumXX += x * x;
        sumYY += y * y;
        sumXY += x * y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        const fi = ((y * 2) * PROC_W + x * 2) * 4;
        lumSum += 0.299 * data[fi] + 0.587 * data[fi + 1] + 0.114 * data[fi + 2];

        if (x > 0 && yMask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          this.queue[qTail++] = cur - 1;
        }
        if (x + 1 < cw && yMask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          this.queue[qTail++] = cur + 1;
        }
        if (y > 0 && yMask[cur - cw] && !visited[cur - cw]) {
          visited[cur - cw] = 1;
          this.queue[qTail++] = cur - cw;
        }
        if (y + 1 < ch && yMask[cur + cw] && !visited[cur + cw]) {
          visited[cur + cw] = 1;
          this.queue[qTail++] = cur + cw;
        }
      }

      if (count < 26) continue;

      const cx = sumX / count;
      const cy = sumY / count;
      const mu20 = sumXX / count - cx * cx;
      const mu02 = sumYY / count - cy * cy;
      const mu11 = sumXY / count - cx * cy;

      const common = Math.sqrt(Math.max(0, (mu20 - mu02) * (mu20 - mu02) + 4 * mu11 * mu11));
      const lam1 = Math.max(0.5, 0.5 * (mu20 + mu02 + common));
      const lam2 = Math.max(0.25, 0.5 * (mu20 + mu02 - common));
      const majorLen = 4 * Math.sqrt(lam1) * 2; // scaled to 320x240 px
      const minorLen = 4 * Math.sqrt(lam2) * 2;
      const aspect = majorLen / Math.max(2, minorLen);

      const shapeBonus = aspect >= 1.4 && aspect <= 8.5 ? 1.5 : 0.45;
      const score = count * shapeBonus;

      if (score > bestScore) {
        bestScore = score;
        const theta = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
        let dirX = Math.cos(theta);
        let dirY = Math.sin(theta);

        // Initial continuity before dot polarity refinement
        if (dirX * this.lastDirX + dirY * this.lastDirY < 0) {
          dirX = -dirX;
          dirY = -dirY;
        }

        bestBlob = {
          cx: cx * 2,
          cy: cy * 2,
          area: count * 4,
          dirX,
          dirY,
          majorLen,
          minorLen,
          minX: Math.max(0, minX * 2 - 4),
          maxX: Math.min(PROC_W - 1, maxX * 2 + 4),
          minY: Math.max(0, minY * 2 - 4),
          maxY: Math.min(PROC_H - 1, maxY * 2 + 4),
          meanYellowLum: lumSum / count,
          dots: [],
        };
      }
    }

    // Stage 2: Full-res 320x240 matte-black dot detection strictly inside the yellow blade ROI!
    if (bestBlob) {
      bestBlob.dots = this.detectDarkDotsInsideBlade(data, bestBlob);

      // Refine handle-vs-toe polarity using your exact dot layout!
      // Front face (30 / 196 / 220 / 300 mm) & left edge (70 / 137 / 225 / 305 mm) both have
      // more dots clustered in the UPPER half (handle end) than the lone bottom toe dot!
      if (bestBlob.dots.length >= 3) {
        const sortedAlong = [...bestBlob.dots].sort((a, b) => a.along - b.along);
        const minA = sortedAlong[0].along;
        const maxA = sortedAlong[sortedAlong.length - 1].along;
        const midA = 0.5 * (minA + maxA);
        let topHalfCount = 0;
        let botHalfCount = 0;
        for (const d of sortedAlong) {
          if (d.along >= midA) topHalfCount++;
          else botHalfCount++;
        }
        // Only flip if clearly top-heavy on the opposite end (e.g. 3 vs 1)
        if (botHalfCount - topHalfCount >= 2) {
          bestBlob.dirX = -bestBlob.dirX;
          bestBlob.dirY = -bestBlob.dirY;
          for (const d of bestBlob.dots) {
            d.along = -d.along;
            d.across = -d.across;
          }
        }
      }
    }

    this._lastBlob = bestBlob;
    const prevDetected = this.stats.detected;
    const prevDots = this.stats.dotsFound;

    if (bestBlob) {
      this.lastDirX = bestBlob.dirX;
      this.lastDirY = bestBlob.dirY;
      this.stats.detected = true;
      this.stats.blobArea = bestBlob.area;
      this.stats.dotsFound = bestBlob.dots.length;
      const rollFromUp = Math.atan2(bestBlob.dirX, -bestBlob.dirY);
      this.stats.angleDeg = Math.round(THREE.MathUtils.radToDeg(rollFromUp));
      this.update3DPose(bestBlob, nowPerfMs);
    } else {
      this.stats.detected = false;
      this.stats.blobArea = 0;
      this.stats.dotsFound = 0;
    }

    if (this.stats.detected !== prevDetected || this.stats.dotsFound !== prevDots) {
      this.emitStats();
    }

    this.drawDebugOverlay(bestBlob);
  }

  /**
   * Detects circular matte-black dots surrounded by the bright yellow foam blade at full 320x240.
   */
  private detectDarkDotsInsideBlade(
    data: Uint8ClampedArray,
    blob: NonNullable<typeof this._lastBlob>
  ): DetectedDot[] {
    const rw = blob.maxX - blob.minX + 1;
    const rh = blob.maxY - blob.minY + 1;
    if (rw < 12 || rh < 12) return [];

    // Local dark threshold relative to the blade's own yellow luminance (adapts to any room lighting!)
    const darkThresh = Math.max(24, blob.meanYellowLum * 0.56);
    const roiMask = new Uint8Array(rw * rh);
    const roiVis = new Uint8Array(rw * rh);
    const roiQ = new Int32Array(rw * rh);

    const cw = this.cw;
    const ch = this.ch;
    const yMask = this.yellowMask;

    // A pixel is a dark bat dot ONLY if it is dark AND lies inside the yellow blade envelope
    // (has yellow foam pixels nearby on opposite sides — rejects dark background outside the bat!)
    for (let ry = 1; ry < rh - 1; ry++) {
      const fy = blob.minY + ry;
      const cy = Math.min(ch - 1, fy >> 1);
      for (let rx = 1; rx < rw - 1; rx++) {
        const fx = blob.minX + rx;
        const fi = (fy * PROC_W + fx) * 4;
        const lum = 0.299 * data[fi] + 0.587 * data[fi + 1] + 0.114 * data[fi + 2];
        if (lum >= darkThresh) continue;

        // Check yellow surround in coarse mask within ±6 coarse px (±12 full px)
        const cx = Math.min(cw - 1, fx >> 1);
        let yLeft = false;
        let yRight = false;
        let yUp = false;
        let yDown = false;
        for (let step = 1; step <= 6; step++) {
          if (!yLeft && cx - step >= 0 && yMask[cy * cw + (cx - step)]) yLeft = true;
          if (!yRight && cx + step < cw && yMask[cy * cw + (cx + step)]) yRight = true;
          if (!yUp && cy - step >= 0 && yMask[(cy - step) * cw + cx]) yUp = true;
          if (!yDown && cy + step < ch && yMask[(cy + step) * cw + cx]) yDown = true;
        }
        // Must be bracketed vertically OR horizontally by yellow foam (allows edge dots too!)
        if ((yUp && yDown) || (yLeft && yRight)) {
          roiMask[ry * rw + rx] = 1;
        }
      }
    }

    const dots: DetectedDot[] = [];
    const perpX = -blob.dirY;
    const perpY = blob.dirX;

    for (let p = 0; p < rw * rh; p++) {
      if (!roiMask[p] || roiVis[p]) continue;
      let qh = 0;
      let qt = 0;
      roiQ[qt++] = p;
      roiVis[p] = 1;

      let count = 0;
      let sumX = 0;
      let sumY = 0;
      let bMinX = rw;
      let bMaxX = 0;
      let bMinY = rh;
      let bMaxY = 0;

      while (qh < qt) {
        const cur = roiQ[qh++];
        const x = cur % rw;
        const y = (cur / rw) | 0;
        count++;
        sumX += x;
        sumY += y;
        if (x < bMinX) bMinX = x;
        if (x > bMaxX) bMaxX = x;
        if (y < bMinY) bMinY = y;
        if (y > bMaxY) bMaxY = y;

        if (x > 0 && roiMask[cur - 1] && !roiVis[cur - 1]) {
          roiVis[cur - 1] = 1;
          roiQ[qt++] = cur - 1;
        }
        if (x + 1 < rw && roiMask[cur + 1] && !roiVis[cur + 1]) {
          roiVis[cur + 1] = 1;
          roiQ[qt++] = cur + 1;
        }
        if (y > 0 && roiMask[cur - rw] && !roiVis[cur - rw]) {
          roiVis[cur - rw] = 1;
          roiQ[qt++] = cur - rw;
        }
        if (y + 1 < rh && roiMask[cur + rw] && !roiVis[cur + rw]) {
          roiVis[cur + rw] = 1;
          roiQ[qt++] = cur + rw;
        }
      }

      // Filter realistic dot sizes (at 320x240, 18-30mm dots span ~6 to 420 pixels)
      if (count < 5 || count > 480) continue;
      const bw = bMaxX - bMinX + 1;
      const bh = bMaxY - bMinY + 1;
      const boxAspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
      if (boxAspect > 3.2) continue;

      const fx = blob.minX + sumX / count;
      const fy = blob.minY + sumY / count;
      const dx = fx - blob.cx;
      const dy = fy - blob.cy;

      dots.push({
        x: fx,
        y: fy,
        area: count,
        along: dx * blob.dirX + dy * blob.dirY,
        across: dx * perpX + dy * perpY,
      });
    }

    dots.sort((a, b) => b.area - a.area);
    return dots.slice(0, 8);
  }

  private update3DPose(blob: NonNullable<typeof this._lastBlob>, nowPerfMs: number): void {
    const dt =
      this.lastSamplePerfMs > 0
        ? Math.max(0.008, Math.min(0.1, (nowPerfMs - this.lastSamplePerfMs) / 1000))
        : 1 / 30;
    this.lastSamplePerfMs = nowPerfMs;
    this.lastDetectedPerfMs = nowPerfMs;

    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);

    const offSign = this.config.handedness === 'RHB' ? 1 : -1;

    // Use rock-solid dot centroid when >=3 black dots are locked; blend smoothly with yellow blade centroid
    let trackCx = blob.cx;
    let trackCy = blob.cy;
    let spanPx = blob.majorLen;

    if (blob.dots.length >= 3) {
      let sx = 0;
      let sy = 0;
      let minA = Infinity;
      let maxA = -Infinity;
      for (const d of blob.dots) {
        sx += d.x;
        sy += d.y;
        if (d.along < minA) minA = d.along;
        if (d.along > maxA) maxA = d.along;
      }
      trackCx = sx / blob.dots.length;
      trackCy = sy / blob.dots.length;
      if (maxA - minA > 20) {
        spanPx = (maxA - minA) * 1.38; // 270mm dot span -> ~375mm blade scale
      }
    }

    const normDx = (trackCx - this.baseCx) / (PROC_W * 0.5);
    const normDy = (this.baseCy - trackCy) / (PROC_H * 0.5);

    const targetX = THREE.MathUtils.clamp(0.22 * offSign + normDx * 1.15, -1.05, 1.05);
    const targetY = THREE.MathUtils.clamp(0.52 + normDy * 0.92, 0.14, 1.48);

    const sizeRatio = THREE.MathUtils.clamp(spanPx / Math.max(36, this.baseSpanPx), 0.65, 1.55);
    const targetZ = THREE.MathUtils.clamp((1.0 - sizeRatio) * 0.42, -0.24, 0.24);

    // Tighter lock when dots are visible -> way less jitter!
    const posAlpha = blob.dots.length >= 3 ? 0.72 : 0.58;
    this.curPos.x = THREE.MathUtils.lerp(this.curPos.x, targetX, posAlpha);
    this.curPos.y = THREE.MathUtils.lerp(this.curPos.y, targetY, posAlpha);
    this.curPos.z = THREE.MathUtils.lerp(this.curPos.z, targetZ, 0.42);

    const instVx = (this.curPos.x - this.prevPos.x) / dt;
    const instVy = (this.curPos.y - this.prevPos.y) / dt;
    const instVz = (this.curPos.z - this.prevPos.z) / dt;
    this.smoothVel.set(
      this.smoothVel.x * 0.35 + instVx * 0.65,
      this.smoothVel.y * 0.35 + instVy * 0.65,
      this.smoothVel.z * 0.35 + instVz * 0.65
    );

    // Exact blade roll from tracked spine (refined using top-to-bottom dots when locked!)
    let spineDirX = blob.dirX;
    let spineDirY = blob.dirY;
    if (blob.dots.length >= 2) {
      const sorted = [...blob.dots].sort((a, b) => a.along - b.along);
      const bot = sorted[0];
      const top = sorted[sorted.length - 1];
      const ddx = top.x - bot.x;
      const ddy = top.y - bot.y;
      const dlen = Math.hypot(ddx, ddy);
      if (dlen > 18) {
        spineDirX = spineDirX * 0.4 + (ddx / dlen) * 0.6;
        spineDirY = spineDirY * 0.4 + (ddy / dlen) * 0.6;
      }
    }
    const imageRollRad = Math.atan2(spineDirX, -spineDirY);
    const batRoll = -imageRollRad;

    // Infer bat face twist (yaw) from BOTH side-edge dot visibility AND live swing velocity!
    // When >4 dots are visible (front + bowler's-left edge dots!) -> face is visibly angled open toward off side!
    let targetYaw = -0.22 * offSign;
    let batPitch = -0.06;
    const planarSpeed = Math.hypot(this.smoothVel.x, this.smoothVel.y);

    if (planarSpeed > 1.5) {
      targetYaw = THREE.MathUtils.clamp(-this.smoothVel.x * 0.2, -1.45, 1.45);
      batPitch = THREE.MathUtils.clamp(this.smoothVel.y * 0.09, -0.18, 0.48);
    } else if (blob.dots.length >= 5) {
      // Seeing front dots + side-edge dots simultaneously -> clearly rotated open (~42 deg toward off side!)
      targetYaw = -0.72;
    } else if (blob.dots.length >= 4) {
      // Compare lateral spread of middle dots against longitudinal span to gauge subtle face twist
      const sorted = [...blob.dots].sort((a, b) => a.along - b.along);
      const longSpan = Math.max(12, sorted[sorted.length - 1].along - sorted[0].along);
      let minAc = Infinity;
      let maxAc = -Infinity;
      for (const d of blob.dots) {
        if (d.across < minAc) minAc = d.across;
        if (d.across > maxAc) maxAc = d.across;
      }
      const latRatio = (maxAc - minAc) / longSpan;
      // Full square face has 52/270 = 0.193; smaller ratio = twisted more edge-on
      const twistAmt = THREE.MathUtils.clamp((0.20 - latRatio) * 3.8, 0, 1.15);
      targetYaw = -twistAmt * offSign;
    }

    this.smoothYaw = THREE.MathUtils.lerp(this.smoothYaw, targetYaw, 0.45);
    this.stats.yawDeg = Math.round(THREE.MathUtils.radToDeg(-this.smoothYaw));

    const targetQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(batPitch, this.smoothYaw, batRoll, 'YXZ')
    );
    this.curQuat.slerp(targetQuat, 0.65);

    const swingBoost = planarSpeed > 1.8 ? 3.2 : 1.4;
    const outVx = this.smoothVel.x * swingBoost;
    const outVy = this.smoothVel.y * (swingBoost * 0.7);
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
      confidence: Math.min(1, 0.4 + blob.dots.length * 0.12),
      pos_m: [this.curPos.x, this.curPos.y, this.curPos.z],
      quat: [this.curQuat.x, this.curQuat.y, this.curQuat.z, this.curQuat.w],
      vel_mps: [outVx, outVy, outVz],
      ang_vel_rps: [this.smoothAngVel.x, this.smoothAngVel.y, this.smoothAngVel.z],
      markers_visible: blob.dots.length,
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

    ctx.drawImage(this.procCanvas, 0, 0, w, h);

    // Subtle green tint on yellow blade mask
    ctx.fillStyle = 'rgba(72, 232, 138, 0.24)';
    for (let y = 0; y < this.ch; y += 2) {
      for (let x = 0; x < this.cw; x += 2) {
        if (this.yellowMask[y * this.cw + x]) {
          ctx.fillRect(x * 2 * sx, y * 2 * sy, sx * 4, sy * 4);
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

      // Blade spine
      ctx.strokeStyle = 'rgba(109, 240, 168, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      // Highlight every locked matte-black marker dot in crisp cyan rings!
      for (const d of blob.dots) {
        const dx = d.x * sx;
        const dy = d.y * sy;
        const r = Math.max(4, Math.min(9, Math.sqrt(d.area) * 0.55));
        ctx.strokeStyle = '#38e8ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(dx, dy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#38e8ff';
        ctx.beginPath();
        ctx.arc(dx, dy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Orange handle tip & gold center
      ctx.fillStyle = '#ff8c24';
      ctx.beginPath();
      ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#e8b949';
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private emitStats(): void {
    this.onStatsChange?.({ ...this.stats });
  }
}
