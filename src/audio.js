/**
 * In Falsus Hanon Pro — Low-Latency Web Audio Engine
 * Supports melodic synth, wide-note harmonic shimmer, tactile hit clicks,
 * hold tick pulses, and metronome.
 */

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.musicGain = null;
    this.hitGain = null;
    this.activeNodes = new Set();
    this.noiseBuffer = null;
    this.trackBuffer = null;
    this.trackSource = null;
    this.trackGain = null;
  }

  ensureContext(cfg) {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.12;
      this.compressor.connect(this.ctx.destination);

      this.musicGain = this.ctx.createGain();
      this.hitGain = this.ctx.createGain();
      this.trackGain = this.ctx.createGain();
      this.trackGain.connect(this.musicGain);
      this.musicGain.connect(this.compressor);
      this.hitGain.connect(this.compressor);
      this._buildNoiseBuffer();
    }
    this.syncGains(cfg);
    return this.ctx.resume();
  }

  _buildNoiseBuffer() {
    const len = Math.floor(this.ctx.sampleRate * 0.04);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.5);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    this.noiseBuffer = buf;
  }

  syncGains(cfg) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.musicGain.gain.setValueAtTime(cfg.sound ? cfg.musicVolume : 0, now);
    // Unified crisp punchy hit SFX gain across both imported song packs and built-in drills
    this.hitGain.gain.setValueAtTime(cfg.hitSound ? cfg.hitVolume * 2.6 : 0, now);
    if (this.trackGain) {
      this.trackGain.gain.setValueAtTime(Math.min(0.55, (cfg.volume ?? 0.35) * 0.65), now);
    }
  }

  async decodeTrack(bytes, cfg) {
    if (!bytes || !bytes.length) {
      this.trackBuffer = null;
      if (cfg) this.syncGains(cfg);
      return { buffer: null, durationMs: 0 };
    }
    await this.ensureContext(cfg);
    const copy = bytes.slice().buffer;
    const buffer = await this.ctx.decodeAudioData(copy);
    this.trackBuffer = buffer;
    if (cfg) this.syncGains(cfg);
    return { buffer, durationMs: Math.round(buffer.duration * 1000) };
  }

  setTrackBuffer(buffer, cfg = null) {
    this.trackBuffer = buffer || null;
    if (cfg) this.syncGains(cfg);
  }

  stopTrack() {
    if (this.trackSource) {
      try {
        this.trackSource.stop();
      } catch {
        // already stopped
      }
      try {
        this.trackSource.disconnect();
      } catch {
        // ignore
      }
      this.trackSource = null;
    }
  }

  startTrack(songSec, playRate = 1.0, cfg = null) {
    this.stopTrack();
    if (!this.ctx || !this.trackBuffer || !this.trackGain) return;
    if (cfg) this.syncGains(cfg);
    const safeRate = Math.max(0.25, Math.min(2.0, Number(playRate) || 1.0));
    const dur = this.trackBuffer.duration;
    if (songSec >= dur - 0.02) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.trackBuffer;
    src.playbackRate.value = safeRate;
    src.connect(this.trackGain);

    const now = this.ctx.currentTime;
    if (songSec < 0) {
      // Wait until song time 0 arrives (in scaled wall-clock seconds)
      const waitWallSec = Math.abs(songSec) / safeRate;
      src.start(now + waitWallSec, 0);
    } else {
      src.start(now, songSec);
    }
    this.trackSource = src;
    src.onended = () => {
      if (this.trackSource === src) {
        this.trackSource = null;
      }
      try {
        src.disconnect();
      } catch {
        // ignore
      }
    };
  }

  setTrackRate(playRate) {
    if (!this.ctx || !this.trackSource) return;
    const safeRate = Math.max(0.25, Math.min(2.0, Number(playRate) || 1.0));
    this.trackSource.playbackRate.setValueAtTime(safeRate, this.ctx.currentTime);
  }

  stopAll() {
    this.stopTrack();
    for (const node of this.activeNodes) {
      try {
        node.stop();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeNodes.clear();
  }

  playTone(midi, when, duration, gainScale, bus, cfg, harmonics = null) {
    if (!this.ctx) return;
    if (when < this.ctx.currentTime - 0.03) return;
    if (cfg.volume * gainScale <= 0) return;
    if (bus === 'music' && (!cfg.sound || cfg.musicVolume <= 0)) return;
    if (bus === 'hit' && (!cfg.hitSound || cfg.hitVolume <= 0)) return;

    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    if (freq > 18000) return;

    const dest = bus === 'music' ? this.musicGain : bus === 'hit' ? this.hitGain : this.ctx.destination;
    const env = this.ctx.createGain();
    env.connect(dest);

    const start = Math.max(when, this.ctx.currentTime);
    const peak = cfg.volume * 0.16 * gainScale * (bus ? 1.85 : 1);
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(peak, start + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    const partials = harmonics || [
      [1, 1.0],
      [2, 0.25],
      [3, 0.06]
    ];

    for (const [mult, amp] of partials) {
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      og.gain.value = amp;
      osc.connect(og);
      og.connect(env);
      osc.start(start);
      osc.stop(start + duration + 0.02);
      this.activeNodes.add(osc);
      osc.onended = () => {
        osc.disconnect();
        og.disconnect();
        this.activeNodes.delete(osc);
      };
    }

    setTimeout(() => {
      try {
        env.disconnect();
      } catch {
        // ignore
      }
    }, Math.max(40, (start + duration - this.ctx.currentTime) * 1000 + 120));
  }

  playMusicNote(note, when, stepMs, cfg) {
    if (!cfg.sound || cfg.musicVolume <= 0) return;
    const dur = note.isHold
      ? Math.max(0.14, Math.min(1.6, note.duration / 1000 + 0.08))
      : Math.max(0.09, Math.min(0.45, (stepMs / 1000) * 1.55));

    if (note.isWide && note.midis.length > 1) {
      // Play root + top harmony for wide notes
      const scale = 0.72;
      this.playTone(note.midis[0], when, dur, scale, 'music', cfg);
      this.playTone(note.midis[note.midis.length - 1], when, dur, scale * 0.78, 'music', cfg);
    } else {
      this.playTone(note.midi, when, dur, 1.0, 'music', cfg);
    }
  }

  playHitSound(note, cfg) {
    if (!this.ctx || !cfg.hitSound || cfg.hitVolume <= 0 || cfg.volume <= 0) return;
    const now = this.ctx.currentTime;
    const mode = cfg.hitSoundType || 'hybrid';

    if (mode === 'tick' || mode === 'hybrid') {
      // Crisp arcade tap transient
      if (this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = note.isWide ? 2400 : note.isSide ? 1450 : 3200;
        filter.Q.value = note.isWide ? 1.4 : 2.0;

        const g = this.ctx.createGain();
        const peak = cfg.volume * (note.isWide ? 0.42 : 0.3);
        g.gain.setValueAtTime(peak, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);

        src.connect(filter);
        filter.connect(g);
        g.connect(this.hitGain);
        src.start(now);
        src.stop(now + 0.038);
      }

      // Crisp tonal ping (gives wide notes a radiant crystalline chime!)
      const pingFreq = note.isWide ? 1320 : note.isSide ? 540 : 880;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = note.isWide ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(pingFreq, now);
      osc.frequency.exponentialRampToValueAtTime(pingFreq * 0.55, now + 0.045);
      g.gain.setValueAtTime(cfg.volume * (note.isWide ? 0.24 : 0.16), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
      osc.connect(g);
      g.connect(this.hitGain);
      osc.start(now);
      osc.stop(now + 0.06);

      if (note.isWide) {
        // Extra high crystalline shimmer for Wide Notes
        const shimmer = this.ctx.createOscillator();
        const sg = this.ctx.createGain();
        shimmer.type = 'sine';
        shimmer.frequency.setValueAtTime(1980, now);
        sg.gain.setValueAtTime(cfg.volume * 0.12, now);
        sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
        shimmer.connect(sg);
        sg.connect(this.hitGain);
        shimmer.start(now);
        shimmer.stop(now + 0.095);
      }
    }

    if (mode === 'piano' || mode === 'hybrid') {
      const vol = mode === 'hybrid' ? 0.62 : 1.0;
      this.playTone(note.midi - 12, now, 0.2, vol, 'hit', cfg);
      if (note.isWide && note.midis.length > 1) {
        this.playTone(note.midis[note.midis.length - 1] - 12, now, 0.22, vol * 0.65, 'hit', cfg);
      }
    }
  }

  playHoldTick(note, cfg) {
    if (!this.ctx || !cfg.hitSound || cfg.hitVolume <= 0 || cfg.volume <= 0) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(note.isWide ? 1480 : 1120, now);
    g.gain.setValueAtTime(cfg.volume * 0.065, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
    osc.connect(g);
    g.connect(this.hitGain);
    osc.start(now);
    osc.stop(now + 0.03);
  }

  playSkyFlickSound(dir, cfg) {
    if (!this.ctx || !cfg.hitSound || cfg.hitVolume <= 0 || cfg.volume <= 0) return;
    const now = this.ctx.currentTime;
    // Crisp airy swipe transient
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(dir === 'left' ? 2800 : 3400, now);
      filter.frequency.exponentialRampToValueAtTime(dir === 'left' ? 1400 : 5200, now + 0.04);
      filter.Q.value = 1.6;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(cfg.volume * 0.36, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);

      src.connect(filter);
      filter.connect(g);
      g.connect(this.hitGain);
      src.start(now);
      src.stop(now + 0.046);
    }

    // Bright ascending crystalline swipe chime
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = dir === 'left' ? 1046 : 1318;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.48, now + 0.065);
    g.gain.setValueAtTime(cfg.volume * 0.22, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(g);
    g.connect(this.hitGain);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  playSkyHoldTick(cfg) {
    if (!this.ctx || !cfg.hitSound || cfg.hitVolume <= 0 || cfg.volume <= 0) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1760, now);
    g.gain.setValueAtTime(cfg.volume * 0.055, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
    osc.connect(g);
    g.connect(this.hitGain);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  playMetronome(isDownbeat, when, cfg) {
    if (!cfg.metronome) return;
    this.playTone(isDownbeat ? 96 : 89, when, 0.04, 0.32, null, cfg, [[1, 1]]);
  }
}
