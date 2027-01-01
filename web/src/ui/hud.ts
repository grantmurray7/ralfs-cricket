import type {
  BowlingConfig,
  BowlingLength,
  BowlingLine,
  BowlingStyle,
  CameraMode,
  DevSwingConfig,
  GameMode,
  MatchState,
  ShotPresetId,
  TrackerStatus,
} from '../types/cricket';
import { SHOT_PRESETS } from '../input/devInput';
import { renderWagonWheelSvg } from './wagonWheel';
import type { WebcamTrackerStats } from '../input/webcamTracker';

export interface HudCallbacks {
  onBowlNow: () => void;
  onRestart: () => void;
  onSetMode: (mode: GameMode) => void;
  onSetCamera: (cam: CameraMode) => void;
  onToggleMute: () => boolean;
  onUpdateBowling: (patch: Partial<BowlingConfig>) => void;
  onUpdateDevSwing: (patch: Partial<DevSwingConfig>) => void;
  onTriggerPreset: (preset: ShotPresetId) => void;
  onConnectTracker: (url: string) => void;
  onCalibrateTracker: () => void;
  onTriggerRemoteSimSwing: () => void;
  onToggleWebcam: (debugCanvas: HTMLCanvasElement) => Promise<boolean>;
  onWebcamPickColor: (nx: number, ny: number) => { h: number; s: number; v: number } | null;
  onWebcamZeroStance: () => void;
  onWebcamToggleBg: () => boolean;
  onWebcamTolerance: (tolDeg: number) => void;
}

type DrawerTab = 'match' | 'bowl' | 'swing' | 'tracker';

export class BroadcastHud {
  private drawerOpen = false;
  private activeTab: DrawerTab = 'match';
  private muted = false;
  private cameraMode: CameraMode = 'batter';
  private webcamStats: WebcamTrackerStats = {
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

  private matchState: MatchState;
  private bowlingConfig: BowlingConfig;
  private devConfig: DevSwingConfig;
  private trackerStatus: TrackerStatus;

  // Cached DOM references for fast zero-flicker updates
  private swipeCanvas!: HTMLCanvasElement;
  private swipeCtx!: CanvasRenderingContext2D;
  private timingWrap!: HTMLElement;
  private timingCursor!: HTMLElement;
  private timingLabel!: HTMLElement;
  private guideBar!: HTMLElement;
  private webcamPip!: HTMLElement;
  private webcamCanvas!: HTMLCanvasElement;
  private webcamLockBadge!: HTMLElement;
  private webcamPickTip!: HTMLElement;
  private webcamBgBtn!: HTMLButtonElement;
  private webcamBtn!: HTMLButtonElement;
  private webcamAutoBowlChk!: HTMLInputElement;

  private readonly root: HTMLElement;
  private readonly cb: HudCallbacks;

  constructor(
    root: HTMLElement,
    initialMatch: MatchState,
    initialBowling: BowlingConfig,
    initialDev: DevSwingConfig,
    initialTracker: TrackerStatus,
    cb: HudCallbacks
  ) {
    this.root = root;
    this.cb = cb;
    this.matchState = initialMatch;
    this.bowlingConfig = initialBowling;
    this.devConfig = initialDev;
    this.trackerStatus = initialTracker;

    this.buildShell();
    this.renderAll();
  }

  private buildShell(): void {
    this.root.innerHTML = `
      <canvas id="swipe-overlay"></canvas>

      <header class="top-bar">
        <div class="top-left-stack">
          <div class="brand-cluster hud-interactive">
            <div class="brand-crest">RC</div>
            <div>
              <h1 class="brand-title">Ralf's Cricket</h1>
              <div class="brand-sub" id="delivery-meta">Living Room Sim • Ready</div>
            </div>
          </div>

          <div class="telemetry-strip hud-interactive" id="tele-strip">
            <div class="tele-metric">
              <div class="tele-label">Bat</div>
              <div class="tele-value" id="tele-bat">--</div>
            </div>
            <div class="tele-metric">
              <div class="tele-label">Exit</div>
              <div class="tele-value gold" id="tele-exit">--</div>
            </div>
            <div class="tele-metric">
              <div class="tele-label">Timing</div>
              <div class="tele-value good" id="tele-timing">--</div>
            </div>
            <div class="tele-metric">
              <div class="tele-label">Dist</div>
              <div class="tele-value" id="tele-dist">--</div>
            </div>
          </div>
        </div>

        <div class="timing-gauge-wrap" id="timing-wrap" aria-hidden="true">
          <div class="timing-gauge-title" id="timing-label">GET READY</div>
          <div class="timing-track">
            <div class="timing-zone early"></div>
            <div class="timing-zone perfect"></div>
            <div class="timing-zone late"></div>
            <div class="timing-cursor" id="timing-cursor"></div>
          </div>
          <div class="timing-ticks">
            <span>EARLY</span>
            <span class="sweet">SWING NOW</span>
            <span>LATE</span>
          </div>
        </div>

        <div class="top-right-controls hud-interactive">
          <div class="status-chip" id="tracker-pill" title="Active Bat Input Source">
            <span class="status-dot sim" id="tracker-dot"></span>
            <span id="tracker-pill-text">Mouse / Sim</span>
          </div>
          <button class="hud-btn" id="btn-webcam" title="Track your yellow foam bat with the laptop webcam">Webcam Bat</button>
          <button class="hud-btn" id="btn-cam" title="Switch Camera View (V)">Cam: Batter</button>
          <button class="hud-btn" id="btn-mute" title="Toggle Audio">Sound On</button>
          <button class="hud-btn" id="btn-drawer" title="Open Settings, Bowling & Wagon Wheel (Tab)">Controls</button>
        </div>
      </header>

      <section class="webcam-pip hidden hud-interactive" id="webcam-pip" aria-label="Webcam Foam Bat Tracker">
        <div class="webcam-pip-head">
          <span>Yellow Bat Tracker</span>
          <span class="webcam-lock-badge" id="webcam-lock-badge">SEARCHING</span>
        </div>
        <div class="webcam-canvas-wrap" title="Click directly on the yellow bat blade to lock its color">
          <canvas id="webcam-debug-canvas" width="224" height="168"></canvas>
        </div>
        <div class="webcam-pick-tip" id="webcam-pick-tip">
          Click the yellow bat above to calibrate color
        </div>
        <div class="webcam-pip-btns">
          <button class="webcam-mini-btn" id="btn-wc-zero">Zero Stance</button>
          <button class="webcam-mini-btn" id="btn-wc-bg">Ignore Room BG</button>
        </div>
        <div class="webcam-slider-row">
          <span>Color Tol</span>
          <input type="range" id="rng-wc-tol" min="8" max="36" step="2" value="16" style="width:125px" />
        </div>
        <label class="webcam-slider-row" style="cursor:pointer">
          <span>Hands-Free Auto-Bowl</span>
          <input type="checkbox" id="chk-wc-autobowl" />
        </label>
      </section>

      <div class="center-callout-wrap">
        <div class="event-banner" id="event-banner">
          <div class="event-headline" id="event-headline"></div>
          <div class="event-subline" id="event-subline"></div>
        </div>
      </div>

      <aside class="sim-drawer collapsed hud-interactive" id="sim-drawer" aria-label="Simulator Controls">
        <div class="drawer-tabs">
          <button class="drawer-tab active" data-tab="match">Match</button>
          <button class="drawer-tab" data-tab="bowl">Bowl</button>
          <button class="drawer-tab" data-tab="swing">Swing</button>
          <button class="drawer-tab" data-tab="tracker">Tracker</button>
        </div>
        <div class="drawer-body" id="drawer-body"></div>
      </aside>

      <footer class="bottom-dock">
        <div class="scorebug hud-interactive">
          <div class="scorebug-team">
            <div class="scorebug-mode" id="sb-mode">2-OVER CHASE</div>
            <div class="scorebug-label">RALF XI</div>
          </div>
          <div class="scorebug-main">
            <div>
              <div class="score-figure" id="sb-score">0 / 0</div>
              <div class="score-overs" id="sb-overs">0.0 / 2.0 ov</div>
            </div>
            <div class="score-divider"></div>
            <div class="score-meta">
              <div class="target-line" id="sb-target">Need 22 off 12 balls</div>
              <div class="over-balls" id="sb-over-balls"></div>
            </div>
          </div>
        </div>

        <div class="guide-pill" id="guide-bar">
          Swipe <strong>↑</strong> Straight • <strong>→</strong> Cut Off • <strong>←</strong> Pull Leg • <strong>↗↖</strong> Corners • <strong>Shift/Right-drag</strong> Loft
        </div>

        <div class="action-bar hud-interactive">
          <button class="hud-btn primary" id="btn-bowl">Bowl Ball (Space)</button>
          <button class="hud-btn" id="btn-reset">New Innings</button>
        </div>
      </footer>
    `;

    this.swipeCanvas = this.root.querySelector('#swipe-overlay') as HTMLCanvasElement;
    this.swipeCtx = this.swipeCanvas.getContext('2d')!;
    this.timingWrap = this.root.querySelector('#timing-wrap') as HTMLElement;
    this.timingCursor = this.root.querySelector('#timing-cursor') as HTMLElement;
    this.timingLabel = this.root.querySelector('#timing-label') as HTMLElement;
    this.guideBar = this.root.querySelector('#guide-bar') as HTMLElement;
    this.webcamPip = this.root.querySelector('#webcam-pip') as HTMLElement;
    this.webcamCanvas = this.root.querySelector('#webcam-debug-canvas') as HTMLCanvasElement;
    this.webcamLockBadge = this.root.querySelector('#webcam-lock-badge') as HTMLElement;
    this.webcamPickTip = this.root.querySelector('#webcam-pick-tip') as HTMLElement;
    this.webcamBgBtn = this.root.querySelector('#btn-wc-bg') as HTMLButtonElement;
    this.webcamBtn = this.root.querySelector('#btn-webcam') as HTMLButtonElement;
    this.webcamAutoBowlChk = this.root.querySelector('#chk-wc-autobowl') as HTMLInputElement;

    this.resizeSwipeCanvas();
    window.addEventListener('resize', () => this.resizeSwipeCanvas());

    this.root.querySelector('#btn-bowl')!.addEventListener('click', () => this.cb.onBowlNow());
    this.root.querySelector('#btn-reset')!.addEventListener('click', () => this.cb.onRestart());
    this.root.querySelector('#btn-mute')!.addEventListener('click', () => {
      this.muted = this.cb.onToggleMute();
      const btn = this.root.querySelector('#btn-mute')!;
      btn.textContent = this.muted ? 'Sound Off' : 'Sound On';
    });
    this.root.querySelector('#btn-cam')!.addEventListener('click', () => this.cycleCamera());
    this.root.querySelector('#btn-drawer')!.addEventListener('click', () => this.toggleDrawer());

    this.webcamBtn.addEventListener('click', async () => {
      await this.cb.onToggleWebcam(this.webcamCanvas);
    });

    this.webcamCanvas.addEventListener('click', (e) => {
      const rect = this.webcamCanvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      const picked = this.cb.onWebcamPickColor(nx, ny);
      if (picked) {
        this.webcamPickTip.textContent = `Locked Bat Color (Hue ${picked.h}°, Sat ${Math.round(
          picked.s * 100
        )}%)`;
      }
    });

    this.root.querySelector('#btn-wc-zero')!.addEventListener('click', () => {
      this.cb.onWebcamZeroStance();
      this.webcamPickTip.textContent = 'Stance zeroed to current bat position!';
    });

    this.webcamBgBtn.addEventListener('click', () => {
      const hasBg = this.cb.onWebcamToggleBg();
      this.webcamBgBtn.textContent = hasBg ? 'Clear Room BG' : 'Ignore Room BG';
      this.webcamPickTip.textContent = hasBg
        ? 'Static room background ignored!'
        : 'Room background filter cleared.';
    });

    this.root.querySelector('#rng-wc-tol')!.addEventListener('input', (e) => {
      this.cb.onWebcamTolerance(Number((e.target as HTMLInputElement).value));
    });

    this.webcamAutoBowlChk.addEventListener('change', (e) => {
      this.cb.onUpdateBowling({ autoBowl: (e.target as HTMLInputElement).checked });
    });

    this.root.querySelectorAll('.drawer-tab').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeTab = (el as HTMLElement).dataset.tab as DrawerTab;
        this.root.querySelectorAll('.drawer-tab').forEach((t) =>
          t.classList.toggle('active', t === el)
        );
        this.renderDrawerBody();
      });
    });
  }

  private resizeSwipeCanvas(): void {
    this.swipeCanvas.width = window.innerWidth;
    this.swipeCanvas.height = window.innerHeight;
  }

  public drawSwipeVector(
    active: boolean,
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ): void {
    const ctx = this.swipeCtx;
    ctx.clearRect(0, 0, this.swipeCanvas.width, this.swipeCanvas.height);
    if (!active) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(232, 185, 73, 0.85)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    // Arrowhead
    const angle = Math.atan2(y1 - y0, x1 - x0);
    ctx.fillStyle = '#e8b949';
    ctx.beginPath();
    ctx.arc(x0, y0, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 14 * Math.cos(angle - 0.45), y1 - 14 * Math.sin(angle - 0.45));
    ctx.lineTo(x1 - 14 * Math.cos(angle + 0.45), y1 - 14 * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /**
   * Drives the live top-center Timing Meter during ball approach.
   * progress: 0.0 (just released) -> 0.72 (sweet spot "SWING NOW") -> 1.0 (past stumps).
   */
  public updateTimingMeter(active: boolean, progress: number, inSweetSpot: boolean): void {
    this.timingWrap.classList.toggle('visible', active);
    this.timingWrap.classList.toggle('sweet-now', active && inSweetSpot);
    if (!active) return;

    const pct = Math.max(0, Math.min(100, progress * 100));
    this.timingCursor.style.left = `${pct.toFixed(1)}%`;
    if (inSweetSpot) {
      this.timingLabel.textContent = 'SWING NOW!';
    } else if (progress < 0.56) {
      this.timingLabel.textContent = 'WATCH THE BALL...';
    } else {
      this.timingLabel.textContent = 'LATE';
    }
  }

  public setGuideVisible(visible: boolean): void {
    this.guideBar.classList.toggle('hidden', !visible);
  }

  public cycleCamera(): void {
    const order: CameraMode[] = ['batter', 'broadcast', 'side'];
    const idx = (order.indexOf(this.cameraMode) + 1) % order.length;
    this.cameraMode = order[idx];
    this.cb.onSetCamera(this.cameraMode);
    const labelMap: Record<CameraMode, string> = {
      batter: 'Cam: Batter',
      broadcast: 'Cam: Broadcast',
      side: 'Cam: Side-On',
    };
    this.root.querySelector('#btn-cam')!.textContent = labelMap[this.cameraMode];
  }

  public toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    this.root.querySelector('#sim-drawer')!.classList.toggle('collapsed', !this.drawerOpen);
    this.root.querySelector('#btn-drawer')!.classList.toggle('active', this.drawerOpen);
  }

  public updateMatch(state: MatchState): void {
    this.matchState = state;
    this.renderScorebug();
    this.renderBanner();
    this.renderTelemetry();
    if (this.activeTab === 'match') {
      this.renderDrawerBody();
    }
  }

  public updateTracker(status: TrackerStatus): void {
    this.trackerStatus = status;
    this.syncInputStatusPill();
    if (this.activeTab === 'tracker') {
      this.renderDrawerBody();
    }
  }

  public updateWebcamStats(stats: WebcamTrackerStats): void {
    this.webcamStats = stats;
    this.webcamPip.classList.toggle('hidden', !stats.active);
    this.webcamBtn.classList.toggle('active', stats.active);
    this.webcamBtn.textContent = stats.active ? 'Stop Webcam' : 'Webcam Bat';
    this.webcamBgBtn.textContent = stats.hasBackground ? 'Clear Room BG' : 'Ignore Room BG';
    this.webcamAutoBowlChk.checked = this.bowlingConfig.autoBowl;

    if (stats.error) {
      this.webcamPickTip.textContent = stats.error;
    }

    if (stats.detected) {
      this.webcamLockBadge.className = 'webcam-lock-badge locked';
      this.webcamLockBadge.textContent =
        stats.dotsFound > 0
          ? `${stats.dotsFound} DOTS • ${stats.fps || 30}Hz`
          : `BLADE • ${stats.fps || 30}Hz`;
    } else {
      this.webcamLockBadge.className = 'webcam-lock-badge';
      this.webcamLockBadge.textContent = 'SEARCHING';
    }

    this.syncInputStatusPill();
  }

  private syncInputStatusPill(): void {
    const dot = this.root.querySelector('#tracker-dot')!;
    const txt = this.root.querySelector('#tracker-pill-text')!;
    if (this.trackerStatus.connected) {
      dot.className = 'status-dot live';
      txt.textContent =
        this.trackerStatus.mode === 'camera'
          ? `240Hz Cam ${this.trackerStatus.measuredFps}Hz`
          : `Tracker Sim ${this.trackerStatus.measuredFps}Hz`;
    } else if (this.webcamStats.active) {
      dot.className = this.webcamStats.detected ? 'status-dot live' : 'status-dot sim';
      txt.textContent = this.webcamStats.detected
        ? `Webcam (${this.webcamStats.dotsFound} dots • ${this.webcamStats.fps || 30}Hz)`
        : 'Webcam: Show Yellow Bat';
    } else {
      dot.className = 'status-dot sim';
      txt.textContent = 'Mouse / Sim';
    }
  }

  public updateConfigs(bowling: BowlingConfig, dev: DevSwingConfig): void {
    this.bowlingConfig = bowling;
    this.devConfig = dev;
    this.webcamAutoBowlChk.checked = bowling.autoBowl;
    this.renderDrawerBody();
  }

  private renderAll(): void {
    this.renderScorebug();
    this.renderBanner();
    this.renderTelemetry();
    this.updateTracker(this.trackerStatus);
    this.renderDrawerBody();
  }

  private renderScorebug(): void {
    const s = this.matchState;
    const overs = Math.floor(s.ballsBowled / 6);
    const balls = s.ballsBowled % 6;
    const maxOvers = Math.floor(s.maxBalls / 6);

    const modeTitles: Record<GameMode, string> = {
      chase2: '2-OVER CHASE',
      chase5: '5-OVER CHASE',
      nets: 'NET PRACTICE',
    };
    this.root.querySelector('#sb-mode')!.textContent = modeTitles[s.mode];
    this.root.querySelector('#sb-score')!.textContent = `${s.runs} / ${s.wickets}`;
    this.root.querySelector('#sb-overs')!.textContent =
      s.mode === 'nets'
        ? `${overs}.${balls} overs`
        : `${overs}.${balls} / ${maxOvers}.0 ov`;

    const targetEl = this.root.querySelector('#sb-target')!;
    if (s.mode === 'nets' || s.targetRuns === null) {
      const sr = s.ballsBowled > 0 ? Math.round((s.runs / s.ballsBowled) * 100) : 0;
      targetEl.textContent = `Strike Rate ${sr} • ${s.shots.length} balls faced`;
    } else if (s.matchStatus === 'won') {
      targetEl.textContent = `Target ${s.targetRuns} chased!`;
    } else if (s.matchStatus === 'lost') {
      targetEl.textContent = `Target was ${s.targetRuns}`;
    } else {
      const need = Math.max(0, s.targetRuns - s.runs);
      const rem = Math.max(0, s.maxBalls - s.ballsBowled);
      targetEl.textContent = `Need ${need} off ${rem} ball${rem === 1 ? '' : 's'}`;
    }

    const overBallsEl = this.root.querySelector('#sb-over-balls')!;
    const pips = s.currentOverLog.slice(-6).map((sym) => {
      const cls =
        sym === '4'
          ? 'four'
          : sym === '6'
            ? 'six'
            : sym === 'W'
              ? 'wicket'
              : '';
      return `<span class="ball-pip ${cls}">${sym}</span>`;
    });
    for (let i = pips.length; i < 6; i++) {
      pips.push(`<span class="ball-pip" style="opacity:0.28">·</span>`);
    }
    overBallsEl.innerHTML = pips.join('');

    // Top delivery meta
    const metaEl = this.root.querySelector('#delivery-meta')!;
    if (s.lastDeliveryInfo) {
      const d = s.lastDeliveryInfo;
      metaEl.textContent = `${d.style.replace('_', ' ').toUpperCase()} • ${d.speedKph} km/h • ${d.length.toUpperCase()} / ${d.line.replace('_', ' ').toUpperCase()}`;
    }

    // Bowl button label
    const bowlBtn = this.root.querySelector('#btn-bowl') as HTMLButtonElement;
    if (s.phase === 'match_over') {
      bowlBtn.textContent = 'Play Again (Space)';
    } else if (s.phase === 'ready' || s.phase === 'result') {
      bowlBtn.textContent = 'Bowl Ball (Space)';
    } else {
      bowlBtn.textContent = 'Ball In Play...';
    }
  }

  private renderBanner(): void {
    const banner = this.root.querySelector('#event-banner')!;
    const b = this.matchState.resultBanner;
    if (!b) {
      banner.className = 'event-banner';
      return;
    }
    banner.className = `event-banner visible accent-${b.accent}`;
    this.root.querySelector('#event-headline')!.textContent = b.headline;
    this.root.querySelector('#event-subline')!.textContent = b.subline;
  }

  private renderTelemetry(): void {
    const t = this.matchState.lastTelemetry;
    this.root.querySelector('#tele-bat')!.textContent = t ? `${t.batSpeedKph} kph` : '--';
    this.root.querySelector('#tele-exit')!.textContent = t ? `${t.exitSpeedKph} kph` : '--';
    this.root.querySelector('#tele-timing')!.textContent = t
      ? `${t.timingLabel} (${t.timingMs >= 0 ? '+' : ''}${t.timingMs}ms)`
      : '--';
    this.root.querySelector('#tele-dist')!.textContent = t
      ? `${t.predictedDistanceM}m`
      : '--';
  }

  private renderDrawerBody(): void {
    const body = this.root.querySelector('#drawer-body')!;

    if (this.activeTab === 'match') {
      const m = this.matchState;
      const fours = m.shots.filter((s) => s.outcome === 'four').length;
      const sixes = m.shots.filter((s) => s.outcome === 'six').length;

      body.innerHTML = `
        <div class="control-group">
          <div class="control-label">Game Mode</div>
          <div class="seg-grid">
            <button class="seg-btn ${m.mode === 'chase2' ? 'active' : ''}" data-mode="chase2">2-Over</button>
            <button class="seg-btn ${m.mode === 'chase5' ? 'active' : ''}" data-mode="chase5">5-Over</button>
            <button class="seg-btn ${m.mode === 'nets' ? 'active' : ''}" data-mode="nets">Nets</button>
          </div>
        </div>

        <div class="wagon-card">
          <div class="control-label" style="width:100%">
            <span>Wagon Wheel</span>
            <span class="control-val">${fours}×4s • ${sixes}×6s</span>
          </div>
          ${renderWagonWheelSvg(m.shots)}
          <div class="wagon-legend">
            <span><i class="legend-dot" style="background:#d7e2dc"></i>1-3s</span>
            <span><i class="legend-dot" style="background:#e8b949"></i>Four</span>
            <span><i class="legend-dot" style="background:#4be392"></i>Six</span>
            <span><i class="legend-dot" style="background:#ff6961"></i>Wicket</span>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.cb.onSetMode((btn as HTMLElement).dataset.mode as GameMode);
        });
      });
      return;
    }

    if (this.activeTab === 'bowl') {
      const b = this.bowlingConfig;
      const styles: { id: BowlingStyle; label: string }[] = [
        { id: 'mixed', label: 'Mixed' },
        { id: 'fast_seam', label: 'Fast Seam' },
        { id: 'inswing', label: 'Inswing' },
        { id: 'outswing', label: 'Outswing' },
        { id: 'off_spin', label: 'Off-Spin' },
        { id: 'leg_spin', label: 'Leg-Spin' },
      ];
      const lines: { id: BowlingLine; label: string }[] = [
        { id: 'auto', label: 'Auto' },
        { id: 'wide_off', label: 'Wide Off' },
        { id: 'off', label: 'Off' },
        { id: 'middle', label: 'Middle' },
        { id: 'leg', label: 'Leg' },
        { id: 'wide_leg', label: 'Wide Leg' },
      ];
      const lengths: BowlingLength[] = ['auto', 'yorker', 'full', 'good', 'short'];

      body.innerHTML = `
        <div class="control-group">
          <div class="control-label">Bowling Style</div>
          <div class="seg-grid">
            ${styles
              .map(
                (st) =>
                  `<button class="seg-btn ${b.style === st.id ? 'active' : ''}" data-style="${st.id}">${st.label}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="control-group">
          <div class="control-label">
            <span>Bowling Speed</span>
            <span class="control-val">${b.speedKph} km/h</span>
          </div>
          <input type="range" id="rng-bowl-speed" min="72" max="148" step="2" value="${b.speedKph}" />
        </div>

        <div class="control-group">
          <div class="control-label">Line</div>
          <div class="seg-grid">
            ${lines
              .map(
                (l) =>
                  `<button class="seg-btn ${b.line === l.id ? 'active' : ''}" data-line="${l.id}">${l.label}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="control-group">
          <div class="control-label">Length</div>
          <div class="seg-grid">
            ${lengths
              .map(
                (ln) =>
                  `<button class="seg-btn ${b.length === ln ? 'active' : ''}" data-length="${ln}">${ln.toUpperCase()}</button>`
              )
              .join('')}
          </div>
        </div>

        <label class="toggle-row">
          <span>Auto-Bowl Machine</span>
          <input type="checkbox" id="chk-autobowl" ${b.autoBowl ? 'checked' : ''} />
        </label>
      `;

      body.querySelectorAll('[data-style]').forEach((el) =>
        el.addEventListener('click', () =>
          this.cb.onUpdateBowling({ style: (el as HTMLElement).dataset.style as BowlingStyle })
        )
      );
      body.querySelectorAll('[data-line]').forEach((el) =>
        el.addEventListener('click', () =>
          this.cb.onUpdateBowling({ line: (el as HTMLElement).dataset.line as BowlingLine })
        )
      );
      body.querySelectorAll('[data-length]').forEach((el) =>
        el.addEventListener('click', () =>
          this.cb.onUpdateBowling({ length: (el as HTMLElement).dataset.length as BowlingLength })
        )
      );
      body.querySelector('#rng-bowl-speed')!.addEventListener('input', (e) =>
        this.cb.onUpdateBowling({ speedKph: Number((e.target as HTMLInputElement).value) })
      );
      body.querySelector('#chk-autobowl')!.addEventListener('change', (e) =>
        this.cb.onUpdateBowling({ autoBowl: (e.target as HTMLInputElement).checked })
      );
      return;
    }

    if (this.activeTab === 'swing') {
      const d = this.devConfig;
      body.innerHTML = `
        <div class="control-group">
          <div class="control-label">Batter Handedness</div>
          <div class="seg-grid cols-2">
            <button class="seg-btn ${d.handedness === 'RHB' ? 'active' : ''}" data-hand="RHB">Right-Handed</button>
            <button class="seg-btn ${d.handedness === 'LHB' ? 'active' : ''}" data-hand="LHB">Left-Handed</button>
          </div>
        </div>

        <div class="control-group">
          <div class="control-label">Synthetic Shot Presets (Auto-Timed)</div>
          <div class="shot-preset-grid">
            ${SHOT_PRESETS.map(
              (p) =>
                `<button class="shot-btn" data-preset="${p.id}">
                  <span>${p.label}</span>
                  <span class="shot-key">${p.key}</span>
                </button>`
            ).join('')}
          </div>
        </div>

        <div class="control-group">
          <div class="control-label">
            <span>Timing Offset</span>
            <span class="control-val">${d.timingOffsetMs >= 0 ? '+' : ''}${d.timingOffsetMs} ms</span>
          </div>
          <input type="range" id="rng-timing" min="-60" max="60" step="5" value="${d.timingOffsetMs}" />
        </div>

        <div class="control-group">
          <div class="control-label">
            <span>Bat Swing Speed</span>
            <span class="control-val">${d.batSpeedKph} km/h</span>
          </div>
          <input type="range" id="rng-batspeed" min="45" max="120" step="5" value="${d.batSpeedKph}" />
        </div>

        <div class="control-group">
          <div class="control-label">
            <span>Loft Bias</span>
            <span class="control-val">${d.loftBiasDeg >= 0 ? '+' : ''}${d.loftBiasDeg}°</span>
          </div>
          <input type="range" id="rng-loft" min="-10" max="24" step="2" value="${d.loftBiasDeg}" />
        </div>

        <label class="toggle-row">
          <span>Hawkeye Ball Trails</span>
          <input type="checkbox" id="chk-trail" ${d.showTrajectory ? 'checked' : ''} />
        </label>

        <label class="toggle-row">
          <span>Highlight 4 Bat Markers</span>
          <input type="checkbox" id="chk-markers" ${d.showMarkersDebug ? 'checked' : ''} />
        </label>
      `;

      body.querySelectorAll('[data-hand]').forEach((el) =>
        el.addEventListener('click', () =>
          this.cb.onUpdateDevSwing({ handedness: (el as HTMLElement).dataset.hand as 'RHB' | 'LHB' })
        )
      );
      body.querySelectorAll('[data-preset]').forEach((el) =>
        el.addEventListener('click', () =>
          this.cb.onTriggerPreset((el as HTMLElement).dataset.preset as ShotPresetId)
        )
      );
      body.querySelector('#rng-timing')!.addEventListener('input', (e) =>
        this.cb.onUpdateDevSwing({ timingOffsetMs: Number((e.target as HTMLInputElement).value) })
      );
      body.querySelector('#rng-batspeed')!.addEventListener('input', (e) =>
        this.cb.onUpdateDevSwing({ batSpeedKph: Number((e.target as HTMLInputElement).value) })
      );
      body.querySelector('#rng-loft')!.addEventListener('input', (e) =>
        this.cb.onUpdateDevSwing({ loftBiasDeg: Number((e.target as HTMLInputElement).value) })
      );
      body.querySelector('#chk-trail')!.addEventListener('change', (e) =>
        this.cb.onUpdateDevSwing({ showTrajectory: (e.target as HTMLInputElement).checked })
      );
      body.querySelector('#chk-markers')!.addEventListener('change', (e) =>
        this.cb.onUpdateDevSwing({ showMarkersDebug: (e.target as HTMLInputElement).checked })
      );
      return;
    }

    // Tracker Bridge tab
    const t = this.trackerStatus;
    body.innerHTML = `
      <div class="control-group">
        <div class="control-label">Local Tracker WebSocket</div>
        <input class="text-input" id="inp-ws-url" value="${t.url}" />
        <button class="hud-btn primary" id="btn-ws-connect" style="width:100%">
          ${t.connected ? 'Reconnect Bridge' : 'Connect to Local Tracker'}
        </button>
      </div>

      <div class="info-note">
        <strong>Status:</strong> ${t.connected ? `Connected (${t.mode} @ ${t.measuredFps} Hz, ${t.latencyMs}ms)` : 'Not connected — using built-in Mouse & Preset simulator.'}<br />
        <strong>Mount:</strong> ${t.cameraMount === 'below_tv' ? 'Below TV' : 'Above TV'} (${t.cameraHeightM}m high, ${t.cameraDistanceM}m to crease, ${t.cameraPitchDeg}° pitch)<br />
        <strong>Markers:</strong> 4 asymmetric passive IR/retroreflective dots on half-size bat (620mm).
      </div>

      <div class="seg-grid cols-2">
        <button class="hud-btn" id="btn-cal-zero" ${t.connected ? '' : 'disabled'}>Zero Stance</button>
        <button class="hud-btn" id="btn-remote-swing" ${t.connected ? '' : 'disabled'}>Test Stream Swing</button>
      </div>

      <div class="info-note">
        Run locally on your living-room PC:<br />
        <code>python tracker/server.py --simulate</code><br />
        or with USB global shutter cam:<br />
        <code>python tracker/server.py --camera 0 --fps 240</code>
      </div>
    `;

    body.querySelector('#btn-ws-connect')!.addEventListener('click', () => {
      const url = (body.querySelector('#inp-ws-url') as HTMLInputElement).value.trim();
      if (url) this.cb.onConnectTracker(url);
    });
    body.querySelector('#btn-cal-zero')?.addEventListener('click', () => this.cb.onCalibrateTracker());
    body
      .querySelector('#btn-remote-swing')
      ?.addEventListener('click', () => this.cb.onTriggerRemoteSimSwing());
  }
}
