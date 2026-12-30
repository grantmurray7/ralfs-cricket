import type { BatPoseFrame, Handedness, TrackerStatus } from '../types/cricket';

/**
 * WebSocket client connecting the WebGL app to the local Python/OpenCV
 * 240fps global-shutter bat tracker (default: ws://localhost:8765).
 *
 * Gracefully handles disconnected state so the app works immediately in
 * Mouse / Synthetic Preset simulator mode before hardware arrives.
 */
export class TrackerClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private shouldConnect = true;

  public latestPose: BatPoseFrame | null = null;
  public lastPoseReceivedPerfMs = 0;

  public status: TrackerStatus = {
    connected: false,
    url: 'ws://localhost:8765',
    mode: 'disconnected',
    measuredFps: 0,
    latencyMs: 0,
    calibrated: false,
    cameraMount: 'below_tv',
    cameraHeightM: 0.85,
    cameraDistanceM: 2.4,
    cameraPitchDeg: 6.0,
  };

  private readonly onStatusChange: (status: TrackerStatus) => void;

  constructor(onStatusChange: (status: TrackerStatus) => void) {
    this.onStatusChange = onStatusChange;
  }

  public connect(url?: string): void {
    if (url) this.status.url = url;
    this.shouldConnect = true;
    this.cleanupSocket();

    try {
      const ws = new WebSocket(this.status.url);
      this.ws = ws;

      ws.onopen = () => {
        this.status.connected = true;
        this.onStatusChange({ ...this.status });
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string);
          if (msg.type === 'bat_pose') {
            const pose = msg as BatPoseFrame;
            this.latestPose = pose;
            this.lastPoseReceivedPerfMs = performance.now();
            this.status.measuredFps = Math.round(pose.fps || 0);
            const rawLatency = Date.now() - pose.ts_ms;
            this.status.latencyMs =
              rawLatency >= 0 && rawLatency < 500 ? Math.round(rawLatency) : 2;
          } else if (msg.type === 'status') {
            this.status.mode = msg.mode ?? 'camera';
            this.status.measuredFps = Math.round(msg.measured_fps ?? this.status.measuredFps);
            this.status.calibrated = Boolean(msg.calibrated);
            this.status.cameraMount = msg.camera_mount ?? 'below_tv';
            this.status.cameraHeightM = msg.camera_height_m ?? 0.85;
            this.status.cameraDistanceM = msg.camera_distance_m ?? 2.4;
            this.status.cameraPitchDeg = msg.camera_pitch_deg ?? 6.0;
            this.onStatusChange({ ...this.status });
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        this.status.connected = false;
        this.status.mode = 'disconnected';
        this.status.measuredFps = 0;
        this.onStatusChange({ ...this.status });
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        // Close handler triggers clean backoff reconnect
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  public disconnect(): void {
    this.shouldConnect = false;
    this.cleanupSocket();
    this.status.connected = false;
    this.status.mode = 'disconnected';
    this.onStatusChange({ ...this.status });
  }

  public isStreamingLive(): boolean {
    return (
      this.status.connected &&
      this.latestPose !== null &&
      this.latestPose.detected &&
      performance.now() - this.lastPoseReceivedPerfMs < 220
    );
  }

  public sendCommand(cmd: string, payload: Record<string, unknown> = {}): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ cmd, ...payload }));
    }
  }

  public calibrateZero(): void {
    this.sendCommand('calibrate_zero');
  }

  public setHandedness(handedness: Handedness): void {
    this.sendCommand('set_handedness', { handedness });
  }

  public triggerRemoteSyntheticSwing(shot = 'cover_drive'): void {
    this.sendCommand('trigger_synthetic_swing', { shot });
  }

  private cleanupSocket(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldConnect || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldConnect) {
        this.connect();
      }
    }, 3500);
  }
}
