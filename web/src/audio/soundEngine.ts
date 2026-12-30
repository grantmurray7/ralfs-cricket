import type { ContactZone, OutcomeKind } from '../types/cricket';

/**
 * Procedural Web Audio cricket soundscape — crisp willow-on-leather knock,
 * thin edge snick, timber stumps rattle, pitch bounce thud, and crowd roar.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  public muted = false;

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public playPitchBounce(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.06);

    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  public playBatHit(zone: ContactZone, exitSpeedKph: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const power = Math.min(1.0, Math.max(0.25, exitSpeedKph / 135));

    if (zone === 'outside_edge' || zone === 'inside_edge') {
      // High crisp wooden "snick"
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1550, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.035);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.045);
      return;
    }

    // Sweet-spot willow resonance: dual woody body + sharp leather transient
    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = 'triangle';
    const baseFreq = zone === 'middle' ? 360 : 275;
    body.frequency.setValueAtTime(baseFreq * 1.45, now);
    body.frequency.exponentialRampToValueAtTime(baseFreq * 0.52, now + 0.085);

    bodyGain.gain.setValueAtTime(0.45 * power, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    body.connect(bodyGain).connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.1);

    // Crisp filtered noise click for leather crack
    const len = Math.floor(ctx.sampleRate * 0.035);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.25));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = zone === 'middle' ? 1150 : 880;
    filter.Q.value = 1.6;
    const nGain = ctx.createGain();
    nGain.gain.value = 0.38 * power;
    noise.connect(filter).connect(nGain).connect(ctx.destination);
    noise.start(now);
  }

  public playBowledTimber(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Three staggered wooden clacks simulating stumps & bails flying apart
    [0, 0.045, 0.095].forEach((offset, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(640 - idx * 110, now + offset);
      osc.frequency.exponentialRampToValueAtTime(190, now + offset + 0.09);
      gain.gain.setValueAtTime(0.32 - idx * 0.06, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.1);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.11);
    });
  }

  public playOutcomeSting(outcome: OutcomeKind): void {
    if (outcome !== 'four' && outcome !== 'six') return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Warm stadium crowd swell (bandpass-filtered pink-ish noise envelope)
    const dur = outcome === 'six' ? 1.55 : 1.05;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.92 * b0 + 0.08 * white;
      const t = i / len;
      const env = Math.sin(Math.min(1, t * 4) * (Math.PI / 2)) * Math.pow(1 - t, 1.2);
      data[i] = b0 * env * 3.5;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = outcome === 'six' ? 920 : 760;
    bp.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = outcome === 'six' ? 0.24 : 0.16;
    src.connect(bp).connect(gain).connect(ctx.destination);
    src.start(now);
  }
}
