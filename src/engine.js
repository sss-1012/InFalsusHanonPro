import { appendChartCycle, buildChart, buildPreviewEvents, sampleSkyHoldHalfWidth, sampleSkyHoldX } from './patterns.js';
import { buildCustomChart } from './customChart.js';

const HOLD_GRACE_MS = 75;
const WIDE_DOUBLE_GUARD_MS = 45;

export function findWindowIndex(errorMs, windows) {
  const abs = Math.abs(errorMs);
  return windows.findIndex((w) => abs <= w.end);
}

export function evaluateTiming(errorMs, windows, earlyProtection = null) {
  const idx = findWindowIndex(errorMs, windows);
  if (idx >= 0) return idx;
  const maxWin = windows.at(-1).end;
  if (errorMs > maxWin) return -1;
  if (earlyProtection !== null && errorMs >= -earlyProtection) return -1;
  return null;
}

export class GameEngine {
  constructor(stage, audio, callbacks) {
    this.stage = stage;
    this.audio = audio;
    this.cb = callbacks; // { onHud, onHitPopup, onResults, onCountdown, onPauseState }

    this.mode = 'setup'; // 'setup' | 'playing' | 'paused' | 'resuming' | 'results'
    this.chart = null;
    this.time = 0;
    this.startPerf = 0;
    this.pausedTime = 0;
    this.resumeTargetPerf = 0;
    this.audioOrigin = 0;
    this.nextAudioNoteIdx = 0;
    this.nextMetronomeBeat = 0;

    this.pressedKeys = new Set();
    this.pressedLanes = Array(6).fill(false);
    this.autoLaneUntil = Array(6).fill(0);
    this.autoFingerUntil = Array(5).fill(0);
    this.wideGuardUntil = Array(6).fill(0); // anti-double-consume timestamp (ms)
    this.strictWidePressed = new Map(); // note.uid -> Set<lane> when wideJudgeMode === 'all'

    // Scoring, Endless HP & Analytics
    this.combo = 0;
    this.maxCombo = 0;
    this.hp = 100;
    this.hpDepleted = false;
    this.scoreAcc = 0; // sum of judgement weights [0..1]
    this.resolvedCount = 0;
    this.windowCounts = [];
    this.errors = [];
    this.fastCount = 0;
    this.lateCount = 0;
    this.typeStats = {
      smallTap: { hit: 0, total: 0 },
      wideTap: { hit: 0, total: 0 },
      hold: { hit: 0, total: 0 },
      sky: { hit: 0, total: 0 }
    };

    this.skyCursorX = 0;
    this.skyHolding = false;
    this.skyMoveHistory = []; // rolling [{ t, x }] for directional flick velocity detection

    this.preview = null;
    this.previewId = null;
    this.abLoop = { a: null, b: null };
  }

  setSkyCursor(normX) {
    const clamped = Math.max(-1, Math.min(1, Number(normX) || 0));
    const now = performance.now();
    this.skyMoveHistory.push({ t: now, x: clamped });
    // Keep last ~140ms of horizontal mouse motion for directional flick detection
    const cutoff = now - 140;
    while (this.skyMoveHistory.length > 2 && this.skyMoveHistory[0].t < cutoff) {
      this.skyMoveHistory.shift();
    }
    this.skyCursorX = clamped;
  }

  _checkSkyFlickSwipe(dir, targetX, halfWidth) {
    const hist = this.skyMoveHistory;
    if (hist.length < 2) return false;
    const now = performance.now();
    const recent = hist.filter((p) => now - p.t <= 105);
    if (recent.length < 2) return false;

    // Scan backwards from the latest sample to measure monotonic directional travel,
    // so rapid alternating Left <-> Right flicks never cancel each other out!
    const last = recent[recent.length - 1];
    let anchorX = last.x;
    let minX = last.x;
    let maxX = last.x;
    let bestTravel = 0;

    for (let i = recent.length - 2; i >= 0; i--) {
      const px = recent[i].x;
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      const travel = dir === 'left' ? px - last.x : last.x - px;
      if (travel > bestTravel) {
        bestTravel = travel;
        anchorX = px;
      }
      // Stop extending past a sharp reversal in the opposite direction
      if (travel < -0.04) break;
    }

    const FLICK_MIN_DX = 0.042;
    if (bestTravel < FLICK_MIN_DX) return false;

    // Cursor or its swipe segment must intersect the flick's horizontal zone (with ergonomic grace)
    const segMin = Math.min(anchorX, last.x, minX);
    const segMax = Math.max(anchorX, last.x, maxX);
    const zoneMin = targetX - halfWidth - 0.30;
    const zoneMax = targetX + halfWidth + 0.30;
    return segMax >= zoneMin && segMin <= zoneMax;
  }

  setPreview(exId, mirror, playMode = 'keyboard') {
    this.previewId = exId;
    this.preview = buildPreviewEvents(exId, mirror, playMode);
    if (this.mode === 'setup') {
      this.stage.clearNotes();
    }
  }

  setCustomPreview(previewObj) {
    this.previewId = null;
    this.preview = previewObj || null;
    if (this.mode === 'setup') {
      this.stage.clearNotes();
    }
  }

  async start(cfg, judgementColors) {
    if (!cfg.selectedId) return false;
    this.cfg = cfg;
    this.judgementColors = judgementColors;

    await this.audio.ensureContext(cfg);
    this.audio.stopAll();

    this.chart = buildChart(cfg);
    this.abLoop = { a: null, b: null };
    this.currentRate = Number(cfg.playRate || 1.0);
    this.time = 0;
    this.startPerf = performance.now();
    this.mode = 'playing';

    this.combo = 0;
    this.maxCombo = 0;
    this.hp = 100;
    this.hpDepleted = false;
    this.scoreAcc = 0;
    this.resolvedCount = 0;
    this.windowCounts = Array(cfg.windows.length + 1).fill(0);
    this.errors = [];
    this.fastCount = 0;
    this.lateCount = 0;
    this.typeStats = {
      smallTap: { hit: 0, total: 0 },
      wideTap: { hit: 0, total: 0 },
      hold: { hit: 0, total: 0 },
      sky: { hit: 0, total: 0 }
    };
    this.skyHolding = false;

    this.pressedKeys.clear();
    this.pressedLanes.fill(false);
    this.autoLaneUntil.fill(0);
    this.autoFingerUntil.fill(0);
    this.wideGuardUntil.fill(0);
    this.strictWidePressed.clear();
    this.stage.clearNotes();

    this._syncAudioSchedule();
    this.stage.updateCamera(cfg, 'playing');
    this.cb.onHud(this.getHudSnapshot());
    return true;
  }

  async startCustom(diffEntry, cfg, judgementColors, startSongMs = 0, audioDurationMs = 0) {
    if (!diffEntry?.parsedChart) return false;
    this.cfg = cfg;
    this.judgementColors = judgementColors;

    await this.audio.ensureContext(cfg);
    this.audio.stopAll();

    this.chart = buildCustomChart(diffEntry, cfg, audioDurationMs);
    this.abLoop = { a: null, b: null };
    this.currentRate = Number(cfg.playRate || 1.0);
    this.time = 0;
    this.startPerf = performance.now();
    this.mode = 'playing';

    this.combo = 0;
    this.maxCombo = 0;
    this.hp = 100;
    this.hpDepleted = false;
    this.scoreAcc = 0;
    this.resolvedCount = 0;
    this.windowCounts = Array(cfg.windows.length + 1).fill(0);
    this.errors = [];
    this.fastCount = 0;
    this.lateCount = 0;
    this.typeStats = {
      smallTap: { hit: 0, total: 0 },
      wideTap: { hit: 0, total: 0 },
      hold: { hit: 0, total: 0 },
      sky: { hit: 0, total: 0 }
    };
    this.skyHolding = false;

    this.pressedKeys.clear();
    this.pressedLanes.fill(false);
    this.autoLaneUntil.fill(0);
    this.autoFingerUntil.fill(0);
    this.wideGuardUntil.fill(0);
    this.strictWidePressed.clear();
    this.stage.clearNotes();

    this.stage.updateCamera(cfg, 'playing');
    if (startSongMs > 0) {
      this.seekToSongMs(startSongMs, { preRollMs: 1400, resetStats: true });
    } else {
      this._syncAudioSchedule();
      this.cb.onHud(this.getHudSnapshot());
    }
    return true;
  }

  getSongTimeMs() {
    if (!this.chart?.isCustom) return Math.max(0, this.time);
    const rate = this.currentRate || 1.0;
    const raw = (this.time - (this.chart.leadInMs ?? 0)) * rate;
    return Math.max(0, Math.min(this.chart.baseDurationMs || 0, raw));
  }

  getSongDurationMs() {
    if (!this.chart?.isCustom) return this.chart?.end || 0;
    return this.chart.baseDurationMs || 0;
  }

  setAbLoopPoint(which, songMs = null) {
    if (!this.chart?.isCustom) return;
    const ms = songMs === null ? this.getSongTimeMs() : Math.max(0, Math.min(this.chart.baseDurationMs, songMs));
    if (which === 'clear') {
      this.abLoop = { a: null, b: null };
    } else if (which === 'a') {
      this.abLoop.a = ms;
      if (this.abLoop.b !== null && this.abLoop.b <= ms + 400) this.abLoop.b = null;
    } else if (which === 'b') {
      if (this.abLoop.a === null) {
        this.abLoop.a = Math.max(0, ms - 5000);
      }
      if (ms > this.abLoop.a + 400) {
        this.abLoop.b = ms;
      }
    }
    this.cb.onHud(this.getHudSnapshot());
  }

  /**
   * Jump to any timestamp (in raw 1.0x song ms) in Custom Chart mode.
   * Works smoothly both while playing and while paused!
   */
  seekToSongMs(targetSongMs, opts = {}) {
    if (!this.chart?.isCustom) return;
    const rate = this.currentRate || 1.0;
    const clampedSongMs = Math.max(0, Math.min(this.chart.baseDurationMs || 0, Number(targetSongMs) || 0));
    const preRollMs = opts.preRollMs !== undefined ? opts.preRollMs : clampedSongMs > 0 ? 1100 : 0;
    const targetChartTime = (this.chart.leadInMs ?? 0) + clampedSongMs / rate;
    const jumpChartTime = Math.max(0, targetChartTime - preRollMs);
    const skipCutoff = targetChartTime - 40;

    for (const n of this.chart.notes) {
      if (n.time < skipCutoff) {
        n.state = 'done';
        n.headJudged = true;
        n.dropped = false;
        for (const tk of n.ticks) tk.resolved = true;
      } else {
        n.state = 'pending';
        n.headJudged = false;
        n.headResult = null;
        n.headError = null;
        n.dropped = false;
        n.lastHeldTime = -Infinity;
        for (const tk of n.ticks) {
          tk.resolved = false;
          tk.hit = false;
        }
      }
    }

    if (this.chart.skyNotes?.length) {
      for (const sn of this.chart.skyNotes) {
        if (sn.time < skipCutoff) {
          sn.state = 'done';
          sn.headJudged = true;
          sn.dropped = false;
          if (sn.ticks) for (const tk of sn.ticks) tk.resolved = true;
        } else {
          sn.state = 'pending';
          sn.headJudged = false;
          sn.headResult = null;
          sn.headError = null;
          sn.dropped = false;
          sn.lastInsideTime = -Infinity;
          if (sn.ticks) {
            for (const tk of sn.ticks) {
              tk.resolved = false;
              tk.hit = false;
            }
          }
        }
      }
    }

    this.combo = 0;
    this.skyHolding = false;
    this.autoLaneUntil.fill(0);
    this.autoFingerUntil.fill(0);
    this.wideGuardUntil.fill(0);
    this.strictWidePressed.clear();
    this.stage.clearNotes();

    if (opts.resetStats) {
      this.maxCombo = 0;
      this.hp = 100;
      this.hpDepleted = false;
      this.scoreAcc = 0;
      this.resolvedCount = 0;
      this.windowCounts = Array((this.cfg?.windows?.length ?? 3) + 1).fill(0);
      this.errors = [];
      this.fastCount = 0;
      this.lateCount = 0;
      this.typeStats = {
        smallTap: { hit: 0, total: 0 },
        wideTap: { hit: 0, total: 0 },
        hold: { hit: 0, total: 0 },
        sky: { hit: 0, total: 0 }
      };
    }

    this.time = jumpChartTime;
    if (this.mode === 'paused') {
      this.pausedTime = jumpChartTime;
      this.audio.stopAll();
    } else if (this.mode === 'playing' || this.mode === 'resuming') {
      this.mode = 'playing';
      this.startPerf = performance.now() - jumpChartTime;
      this.cb.onCountdown('');
      this.audio.stopAll();
      this._syncAudioSchedule();
    }
    this.cb.onHud(this.getHudSnapshot());
  }

  pause() {
    if (this.mode !== 'playing' && this.mode !== 'resuming') return;
    if (this.mode === 'playing') {
      this.time = performance.now() - this.startPerf;
    }
    this.pausedTime = this.time;
    this.mode = 'paused';
    this.audio.stopAll();
    this.pressedKeys.clear();
    this.pressedLanes.fill(false);
    this.cb.onCountdown('');
    this.cb.onPauseState('paused');
  }

  async resume() {
    if (this.mode !== 'paused') return;
    await this.audio.ensureContext(this.cfg);
    this.mode = 'resuming';
    this.resumeTargetPerf = performance.now() + 1500;
    this.cb.onPauseState('resuming');
  }

  /**
   * Seamlessly rescale chart timing in real time (while playing OR paused)
   * without restarting the session!
   */
  setPlayRate(newRate, cfg) {
    const safeNew = Math.max(0.25, Math.min(1.5, Number(newRate) || 1.0));
    cfg.playRate = safeNew;
    if (!this.chart || (this.mode !== 'playing' && this.mode !== 'paused' && this.mode !== 'resuming')) {
      this.currentRate = safeNew;
      return;
    }

    const oldRate = this.currentRate || 1.0;
    if (Math.abs(safeNew - oldRate) < 0.001) return;

    if (this.mode === 'playing') {
      this.time = performance.now() - this.startPerf;
    }
    const anchor = this.mode === 'paused' ? this.pausedTime : this.time;
    const scale = oldRate / safeNew; // e.g., 1.0 -> 0.5 means remaining time doubles (scale = 2)

    const remap = (t) => anchor + (t - anchor) * scale;

    for (const n of this.chart.notes) {
      n.time = remap(n.time);
      n.endTime = remap(n.endTime);
      n.duration = Math.max(0, n.endTime - n.time);
      if (Number.isFinite(n.lastHeldTime)) n.lastHeldTime = remap(n.lastHeldTime);
      for (const tk of n.ticks) {
        tk.time = remap(tk.time);
      }
    }
    if (this.chart.skyNotes?.length) {
      for (const sn of this.chart.skyNotes) {
        sn.time = remap(sn.time);
        sn.endTime = remap(sn.endTime);
        sn.duration = Math.max(0, sn.endTime - sn.time);
        if (Number.isFinite(sn.lastInsideTime)) sn.lastInsideTime = remap(sn.lastInsideTime);
        if (sn.nodes) {
          for (const nd of sn.nodes) nd.time = remap(nd.time);
        }
        if (sn.ticks) {
          for (const tk of sn.ticks) tk.time = remap(tk.time);
        }
      }
    }
    for (const sec of this.chart.sections) {
      sec.time = remap(sec.time);
      const baseBpm = this.chart.isCustom ? (this.chart.baseBpm || cfg.bpm) : cfg.bpm;
      sec.effectiveBpm = Math.round(baseBpm * safeNew);
    }
    this.chart.stepMs *= scale;
    this.chart.beatMs *= scale;
    this.chart.effectiveBpm = (this.chart.isCustom ? (this.chart.baseBpm || cfg.bpm) : cfg.bpm) * safeNew;
    this.chart.start = remap(this.chart.start);
    if (this.chart.isCustom && Number.isFinite(this.chart.leadInMs)) {
      this.chart.leadInMs = remap(this.chart.leadInMs);
    }
    this.chart.nextCursor = remap(this.chart.nextCursor);
    this.chart.end = remap(this.chart.end);

    for (let i = 0; i < 6; i++) {
      if (this.autoLaneUntil[i] > anchor) this.autoLaneUntil[i] = remap(this.autoLaneUntil[i]);
    }
    for (let i = 0; i < 5; i++) {
      if (this.autoFingerUntil[i] > anchor) this.autoFingerUntil[i] = remap(this.autoFingerUntil[i]);
    }

    this.currentRate = safeNew;

    if (this.mode === 'playing') {
      this.audio.stopAll();
      this._syncAudioSchedule();
    }
    this.cb.onHud(this.getHudSnapshot());
  }

  backToSetup(cfg) {
    this.mode = 'setup';
    this.audio.stopAll();
    this.pressedKeys.clear();
    this.pressedLanes.fill(false);
    this.stage.clearNotes();
    this.cb.onCountdown('');
    this.stage.updateCamera(cfg, 'setup');
    this.cb.onPauseState('setup');
  }

  _syncAudioSchedule() {
    if (!this.audio.ctx || !this.chart) return;
    this.audioOrigin = this.audio.ctx.currentTime - this.time / 1000;
    const idx = this.chart.notes.findIndex((n) => n.time >= this.time);
    this.nextAudioNoteIdx = idx < 0 ? this.chart.notes.length : idx;
    this.nextMetronomeBeat = Math.max(0, Math.ceil((this.time - this.chart.start) / this.chart.beatMs));

    if (this.chart.isCustom && this.chart.hasAudioTrack && this.audio.trackBuffer) {
      const songSec = ((this.time - (this.chart.leadInMs ?? 0)) * (this.currentRate || 1.0)) / 1000;
      this.audio.startTrack(songSec, this.currentRate || 1.0, this.cfg);
    }
  }

  _scheduleAudio() {
    if (this.mode !== 'playing' || !this.chart || !this.audio.ctx) return;

    const useRealTrack = Boolean(this.chart.isCustom && this.chart.hasAudioTrack && this.audio.trackBuffer);
    if (!useRealTrack) {
      while (
        this.nextAudioNoteIdx < this.chart.notes.length &&
        this.chart.notes[this.nextAudioNoteIdx].time < this.time + 160
      ) {
        const n = this.chart.notes[this.nextAudioNoteIdx++];
        if (n.time >= this.time - 30) {
          this.audio.playMusicNote(n, this.audioOrigin + n.time / 1000, this.chart.stepMs, this.cfg);
        }
      }
    }

    if (this.cfg.metronome) {
      const beatMs = this.chart.beatMs;
      while (this.chart.start + this.nextMetronomeBeat * beatMs < this.time + 160) {
        const beatTime = this.chart.start + this.nextMetronomeBeat * beatMs;
        if (beatTime >= this.time - 30) {
          this.audio.playMetronome(this.nextMetronomeBeat % 4 === 0, this.audioOrigin + beatTime / 1000, this.cfg);
        }
        this.nextMetronomeBeat++;
      }
    }
  }

  _isSpanHeld(note) {
    if (this.cfg?.autoPlay) {
      const judgeTime = this.time - this.cfg.offset;
      return judgeTime <= note.endTime + 30;
    }
    for (let l = note.laneStart; l <= note.laneEnd; l++) {
      if (this.pressedLanes[l]) return true;
    }
    return false;
  }

  _runAutoPlay() {
    if (!this.cfg?.autoPlay || !this.chart) return;
    const judgeTime = this.time - this.cfg.offset;
    for (const note of this.chart.notes) {
      if (note.headJudged || note.state === 'done') continue;
      if (note.time > judgeTime) break;
      const targetLane = note.targetLane ?? note.laneStart;
      this.stage.triggerLaneFlash(targetLane, 1);
      if (note.isHold) {
        this.autoLaneUntil[targetLane] = Math.max(this.autoLaneUntil[targetLane], note.endTime);
        if (note.finger !== undefined) {
          this.autoFingerUntil[note.finger] = Math.max(this.autoFingerUntil[note.finger], note.endTime);
        }
      } else {
        this.autoLaneUntil[targetLane] = Math.max(this.autoLaneUntil[targetLane], judgeTime + 85);
        if (note.finger !== undefined) {
          this.autoFingerUntil[note.finger] = Math.max(this.autoFingerUntil[note.finger], judgeTime + 110);
        }
      }
      this._resolveNoteHead(note, 0, 0);
    }
  }

  getActiveVisualLanes() {
    if (!this.cfg?.autoPlay) return this.pressedLanes;
    const judgeTime = this.time - (this.cfg?.offset ?? 0);
    return this.pressedLanes.map((manual, idx) => manual || judgeTime <= this.autoLaneUntil[idx]);
  }

  getFingerVisualState() {
    const active = Array(5).fill(false);
    const holding = Array(5).fill(false);
    const nextLead = Array(5).fill(false);
    if (!this.chart) return { active, holding, nextLead };

    const judgeTime = this.time - (this.cfg?.offset ?? 0);
    for (let f = 0; f < 5; f++) {
      if (judgeTime <= this.autoFingerUntil[f]) active[f] = true;
    }
    if (this.pressedLanes[0]) active[0] = true;
    if (this.pressedLanes[5]) active[4] = true;

    for (const n of this.chart.notes) {
      if (n.finger === undefined) continue;
      if (n.isHold && n.state === 'holding') {
        holding[n.finger] = true;
        active[n.finger] = true;
      }
      if (!n.headJudged) {
        const dt = n.time - judgeTime;
        if (dt >= -40 && dt <= 260) {
          nextLead[n.finger] = true;
        }
        if (dt > 320) break;
      }
    }
    return { active, holding, nextLead };
  }

  handleLaneDown(lane, cfg) {
    this.pressedLanes[lane] = true;
    this.stage.triggerLaneFlash(lane, 1);

    if (this.mode !== 'playing' || !this.chart || cfg.autoPlay) return;
    this.time = performance.now() - this.startPerf;
    this._updateMissesAndHolds();

    const judgeTime = this.time - cfg.offset;
    const maxWin = cfg.windows.at(-1).end;

    // 1. Check if re-grabbing a dropped hold on this lane
    for (const n of this.chart.notes) {
      if (n.isHold && n.state === 'dropped' && lane >= n.laneStart && lane <= n.laneEnd) {
        if (judgeTime < n.endTime) {
          n.state = 'holding';
          n.dropped = false;
          n.lastHeldTime = judgeTime;
          this.stage.spawnHitBurst(n.laneStart, n.laneEnd, '#7cf7ff', n.isWide, cfg);
          return;
        }
      }
    }

    // 2. Find best pending note covering `lane`
    // Prefer earliest note; tie-break exact 1-lane note before wide note
    let candidate = null;
    for (const n of this.chart.notes) {
      if (n.headJudged || n.state === 'done') continue;
      if (n.time > judgeTime + (cfg.earlyProtection ?? maxWin) + 40) break;
      if (lane < n.laneStart || lane > n.laneEnd) continue;

      if (!candidate) {
        candidate = n;
      } else if (Math.abs(n.time - candidate.time) < 1 && !n.isWide && candidate.isWide) {
        candidate = n;
      }
      if (candidate && n.time > candidate.time + 1) break;
    }

    if (!candidate) return;

    const err = judgeTime - candidate.time;
    const result = evaluateTiming(err, cfg.windows, cfg.earlyProtection);
    if (result === null) return;

    // Wide-note anti-double-consume guard: ignore accidental extra finger press causing early BREAK
    if (result < 0 && performance.now() < this.wideGuardUntil[lane]) {
      return;
    }

    // Strict Wide Key Mode ('all'): require all covered lanes to be pressed within window
    if (candidate.isWide && cfg.wideJudgeMode === 'all' && result >= 0) {
      let set = this.strictWidePressed.get(candidate.uid);
      if (!set) {
        set = new Set();
        this.strictWidePressed.set(candidate.uid, set);
      }
      set.add(lane);
      // Also count currently held covered lanes
      for (let l = candidate.laneStart; l <= candidate.laneEnd; l++) {
        if (this.pressedLanes[l]) set.add(l);
      }
      if (set.size < candidate.span) {
        return; // wait for remaining keys of this wide note
      }
      this.strictWidePressed.delete(candidate.uid);
    }

    // Activate anti-double-trigger guard on sibling lanes of a Wide Note
    if (candidate.isWide && cfg.wideJudgeMode === 'any' && result >= 0) {
      const guardUntil = performance.now() + WIDE_DOUBLE_GUARD_MS;
      for (let l = candidate.laneStart; l <= candidate.laneEnd; l++) {
        if (l !== lane) {
          this.wideGuardUntil[l] = Math.max(this.wideGuardUntil[l], guardUntil);
        }
      }
    }

    this._resolveNoteHead(candidate, result, err);
  }

  handleLaneUp(lane) {
    this.pressedLanes[lane] = false;
  }

  _recordTypeStat(note, isHit) {
    const bucket = note.isHold ? this.typeStats.hold : note.isWide ? this.typeStats.wideTap : this.typeStats.smallTap;
    bucket.total++;
    if (isHit) bucket.hit++;
  }

  _applyEndlessHp(isMiss, isTick = false, winIdx = 0) {
    if (!this.cfg?.loopMode) return;
    if (isMiss) {
      const dmg = isTick ? 4 : 10;
      this.hp = Math.max(0, Number((this.hp - dmg).toFixed(2)));
      if (this.hp <= 0 && !this.hpDepleted) {
        this.hpDepleted = true;
        this.mode = 'results';
        this.audio.stopAll();
        this.pressedKeys.clear();
        this.pressedLanes.fill(false);
        this.cb.onResults(this.getHudSnapshot());
      }
    } else if (this.combo >= 5 && this.hp < 100) {
      // Sustained combo gradually recovers HP
      const comboMult = this.combo >= 25 ? 1.45 : this.combo >= 12 ? 1.2 : 1.0;
      const baseHeal = isTick ? 0.25 : winIdx === 0 ? 0.6 : winIdx === 1 ? 0.35 : 0.15;
      this.hp = Math.min(100, Number((this.hp + baseHeal * comboMult).toFixed(2)));
    }
  }

  _resolveNoteHead(note, winIdx, errMs) {
    note.headJudged = true;
    note.headResult = winIdx;
    note.headError = errMs;
    this.resolvedCount++;
    this._recordTypeStat(note, winIdx >= 0);

    const maxWin = this.cfg.windows.at(-1).end;
    const isMiss = winIdx < 0;
    const color = isMiss ? this.judgementColors.at(-1) : this.judgementColors[winIdx % this.judgementColors.length];
    const label = isMiss ? this.cfg.missName : this.cfg.windows[winIdx].name;

    this.windowCounts[isMiss ? this.cfg.windows.length : winIdx]++;

    if (isMiss) {
      this.combo = 0;
      if (!note.isHold) {
        note.state = 'done';
      } else {
        // Hold head missed: mark as dropped (player can still re-grab remaining ticks if before endTime)
        note.state = 'dropped';
        note.dropped = true;
      }
      this.cb.onHitPopup({
        laneStart: note.laneStart,
        laneEnd: note.laneEnd,
        label,
        color,
        errMs: null,
        isWide: note.isWide
      });
      this._applyEndlessHp(true, false, -1);
    } else {
      this.audio.playHitSound(note, this.cfg);
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this._applyEndlessHp(false, false, winIdx);

      // Judgement weight tuned for 100,000,000 max score (92M judgement + 8M combo):
      // Full Combo (0 break) reliably achieves EX (>= 98,000,000), while EX+ (>= 99,000,000) rewards precision.
      const weight = this._judgementWeight(winIdx);
      this.scoreAcc += weight;
      this.errors.push(errMs);
      if (Math.abs(errMs) > (this.cfg.windows[0]?.end ?? 25)) {
        if (errMs < 0) this.fastCount++;
        else this.lateCount++;
      }

      if (note.isHold) {
        note.state = 'holding';
        note.lastHeldTime = this.time - this.cfg.offset;
      } else {
        note.state = 'done';
      }

      this.stage.spawnHitBurst(note.laneStart, note.laneEnd, color, note.isWide, this.cfg);
      this.cb.onHitPopup({
        laneStart: note.laneStart,
        laneEnd: note.laneEnd,
        label,
        color,
        errMs,
        isWide: note.isWide
      });
    }

    this.cb.onHud(this.getHudSnapshot());
  }

  _updateMissesAndHolds() {
    if (!this.chart) return;
    const judgeTime = this.time - this.cfg.offset;
    const maxWin = this.cfg.windows.at(-1).end;

    for (const note of this.chart.notes) {
      if (note.state === 'done') continue;

      // 1. Auto-miss passed heads
      if (!note.headJudged && note.time < judgeTime - maxWin) {
        this._resolveNoteHead(note, -1, null);
      }

      // 2. Process Hold note state & ticks
      if (note.isHold && note.headJudged && note.state !== 'done') {
        const heldNow = this._isSpanHeld(note);
        if (note.state === 'holding') {
          if (heldNow) {
            note.lastHeldTime = judgeTime;
          } else if (judgeTime - note.lastHeldTime > HOLD_GRACE_MS) {
            note.state = 'dropped';
            note.dropped = true;
          }
        }

        // Evaluate passed ticks
        let allResolved = true;
        for (const tick of note.ticks) {
          if (tick.resolved) continue;
          if (judgeTime >= tick.time) {
            tick.resolved = true;
            const active = note.state === 'holding' && (heldNow || judgeTime - note.lastHeldTime <= HOLD_GRACE_MS);
            this.resolvedCount++;
            this._recordTypeStat(note, active);

            if (active) {
              tick.hit = true;
              this.combo++;
              this.maxCombo = Math.max(this.maxCombo, this.combo);
              this.scoreAcc += 1.0;
              this.windowCounts[0]++;
              this.audio.playHoldTick(note, this.cfg);
              this.stage.spawnHitBurst(
                note.laneStart,
                note.laneEnd,
                note.isWide ? '#90fff8' : this.judgementColors[0],
                note.isWide,
                this.cfg
              );
              for (let l = note.laneStart; l <= note.laneEnd; l++) {
                this.stage.triggerLaneFlash(l, 0.72);
              }
              this._applyEndlessHp(false, true, 0);
            } else {
              tick.hit = false;
              this.combo = 0;
              this.windowCounts[this.cfg.windows.length]++;
              this.cb.onHitPopup({
                laneStart: note.laneStart,
                laneEnd: note.laneEnd,
                label: this.cfg.missName,
                color: this.judgementColors.at(-1),
                errMs: null,
                isWide: note.isWide
              });
              this._applyEndlessHp(true, true, -1);
            }
            this.cb.onHud(this.getHudSnapshot());
          } else {
            allResolved = false;
          }
        }

        if (allResolved && judgeTime >= note.endTime) {
          note.state = 'done';
        }
      }

      // Early break since notes are sorted by time (only break well past active holds)
      if (note.time > judgeTime + maxWin + 3000) break;
    }
  }

  _judgementWeight(winIdx) {
    if (winIdx < 0) return 0;
    if (winIdx === 0) return 1.0;
    const count = this.cfg?.windows?.length ?? 3;
    if (count <= 2) return 0.94;
    if (winIdx === 1) return 0.99;
    if (winIdx >= count - 1) return 0.91;
    const t = (winIdx - 1) / Math.max(1, count - 2);
    return 0.99 - t * 0.08;
  }

  getHudSnapshot() {
    const total = Math.max(1, this.chart?.totalJudgements ?? 1);
    const judgeScore = (this.scoreAcc / total) * 92000000;
    const comboScore = (this.maxCombo / total) * 8000000;
    const score9 = Math.min(100000000, Math.round(judgeScore + comboScore));
    const acc = this.resolvedCount ? (this.scoreAcc / this.resolvedCount) * 100 : 100;
    const progress = this.chart?.isCustom
      ? this.chart.baseDurationMs
        ? Math.max(0, Math.min(100, (this.getSongTimeMs() / this.chart.baseDurationMs) * 100))
        : 0
      : this.chart?.end
        ? Math.min(100, (this.time / this.chart.end) * 100)
        : 0;

    let section = this.chart?.sections[0] || null;
    if (this.chart?.sections?.length) {
      for (let i = this.chart.sections.length - 1; i >= 0; i--) {
        if (this.chart.sections[i].time <= this.time) {
          section = this.chart.sections[i];
          break;
        }
      }
    }

    return {
      score9,
      acc,
      hp: this.hp,
      hpDepleted: this.hpDepleted,
      loopMode: Boolean(this.cfg?.loopMode),
      cycle: section?.cycle || 1,
      combo: this.combo,
      maxCombo: this.maxCombo,
      progress,
      section,
      fastCount: this.fastCount,
      lateCount: this.lateCount,
      windowCounts: this.windowCounts,
      errors: this.errors,
      typeStats: this.typeStats,
      judged: this.resolvedCount,
      totalJudgements: total,
      isCustom: Boolean(this.chart?.isCustom),
      songTimeMs: this.getSongTimeMs(),
      songDurationMs: this.getSongDurationMs(),
      abLoop: { ...this.abLoop }
    };
  }

  _updateSkyNotes(dtSec) {
    this.skyHolding = false;
    const skyActive =
      this.cfg?.playMode === 'full' || (this.cfg?.playMode === 'custom' && this.cfg?.customEnableSky !== false);
    if (!this.chart?.skyNotes?.length || !skyActive) return;

    const judgeTime = this.time - (this.cfg?.offset ?? 0);
    const maxWin = this.cfg.windows.at(-1)?.end ?? 100;
    const auto = Boolean(this.cfg?.autoPlay);
    const catchMargin = 0.17;

    // Autoplay: smoothly glide cursor along active sky hold, and visibly whip left/right on skyFlick!
    if (auto) {
      let targetX = null;
      for (const sn of this.chart.skyNotes) {
        if (sn.state === 'done') continue;
        if (sn.kind === 'skyHold' && judgeTime >= sn.time - 80 && judgeTime <= sn.endTime + 20) {
          targetX = sampleSkyHoldX(sn, Math.max(sn.time, Math.min(sn.endTime, judgeTime)));
          break;
        }
        if (sn.kind === 'skyFlick' && judgeTime >= sn.time - 110 && judgeTime <= sn.time + 30) {
          const sign = sn.dir === 'left' ? -1 : 1;
          const p = Math.max(0, Math.min(1, (judgeTime - (sn.time - 110)) / 120));
          targetX = Math.max(-0.96, Math.min(0.96, sn.x + sign * (-0.22 + 0.48 * p)));
          break;
        }
        if (sn.time >= judgeTime - 40 && sn.time <= judgeTime + 550) {
          const preSign = sn.kind === 'skyFlick' ? (sn.dir === 'left' ? 1 : -1) * 0.18 : 0;
          targetX = Math.max(-0.95, Math.min(0.95, sn.x + preSign));
          break;
        }
      }
      if (targetX !== null) {
        const blend = 1 - Math.exp(-dtSec * 26);
        this.skyCursorX += (targetX - this.skyCursorX) * blend;
      }
    }

    let hudDirty = false;
    for (const sn of this.chart.skyNotes) {
      if (sn.state === 'done') continue;
      if (sn.time > judgeTime + maxWin + 3000) break;

      if (sn.kind === 'skyFlick') {
        const err = judgeTime - sn.time;
        // Authentic In Falsus Sky Flick: MUST actively swipe left/right in the note's direction!
        // Parking the mouse stationary on the note will NOT trigger it.
        const swiped = auto
          ? err >= -10
          : this._checkSkyFlickSwipe(sn.dir, sn.x, sn.halfWidth || 0.32);
        if (!sn.headJudged && err >= -110 && err <= maxWin && swiped) {
          sn.headJudged = true;
          sn.state = 'hit';
          sn.hitAtPerf = performance.now();
          // Reset swipe buffer anchor to current position so one flick doesn't double-trigger a later flick
          this.skyMoveHistory = [{ t: performance.now(), x: this.skyCursorX }];
          const winIdx = Math.abs(err) <= 55 ? 0 : Math.min(1, this.cfg.windows.length - 1);
          this.resolvedCount++;
          this.typeStats.sky.total++;
          this.typeStats.sky.hit++;
          this.windowCounts[winIdx]++;
          this.combo++;
          this.maxCombo = Math.max(this.maxCombo, this.combo);
          this.scoreAcc += this._judgementWeight(winIdx);
          this.audio.playSkyFlickSound(sn.dir, this.cfg);
          this.stage.triggerSkyFlash(1.0);
          this.stage.spawnSkyBurst(sn.x, sn.halfWidth, sn.dir === 'left' ? '#ffe866' : '#6bffcc', this.cfg);
          this._applyEndlessHp(false, false, winIdx);
          this.cb.onHitPopup({
            isSky: true,
            skyX: sn.x,
            label: `${sn.dir === 'left' ? '← ' : ''}${this.cfg.windows[winIdx].name}${sn.dir === 'right' ? ' →' : ''}`,
            color: this.judgementColors[winIdx % this.judgementColors.length],
            errMs: null,
            isWide: false
          });
          hudDirty = true;
        } else if (!sn.headJudged && err > maxWin) {
          sn.headJudged = true;
          sn.state = 'done';
          this.resolvedCount++;
          this.typeStats.sky.total++;
          this.windowCounts[this.cfg.windows.length]++;
          this.combo = 0;
          this._applyEndlessHp(true, false, -1);
          this.cb.onHitPopup({
            isSky: true,
            skyX: sn.x,
            label: this.cfg.missName,
            color: this.judgementColors.at(-1),
            errMs: null,
            isWide: false
          });
          hudDirty = true;
        }
      } else if (sn.kind === 'skyHold') {
        const cx = sampleSkyHoldX(sn, judgeTime);
        const hw = sampleSkyHoldHalfWidth(sn, judgeTime);
        const inside = auto || Math.abs(this.skyCursorX - cx) <= hw + catchMargin;

        if (!sn.headJudged) {
          const err = judgeTime - sn.time;
          if (err >= -45 && err <= maxWin && inside) {
            sn.headJudged = true;
            sn.state = 'holding';
            sn.lastInsideTime = judgeTime;
            this.skyHolding = true;
            this.resolvedCount++;
            this.typeStats.sky.total++;
            this.typeStats.sky.hit++;
            this.windowCounts[0]++;
            this.combo++;
            this.maxCombo = Math.max(this.maxCombo, this.combo);
            this.scoreAcc += 1.0;
            this.audio.playSkyHoldTick(this.cfg);
            this.stage.triggerSkyFlash(0.85);
            this.stage.spawnSkyBurst(cx, hw, '#c49eff', this.cfg);
            this._applyEndlessHp(false, false, 0);
            hudDirty = true;
          } else if (err > maxWin) {
            sn.headJudged = true;
            sn.state = 'dropped';
            sn.dropped = true;
            this.resolvedCount++;
            this.typeStats.sky.total++;
            this.windowCounts[this.cfg.windows.length]++;
            this.combo = 0;
            this._applyEndlessHp(true, false, -1);
            this.cb.onHitPopup({
              isSky: true,
              skyX: cx,
              label: this.cfg.missName,
              color: this.judgementColors.at(-1),
              errMs: null,
              isWide: false
            });
            hudDirty = true;
          }
        }

        if (sn.headJudged && sn.state !== 'done') {
          if (inside && judgeTime <= sn.endTime + 40) {
            sn.state = 'holding';
            sn.dropped = false;
            sn.lastInsideTime = judgeTime;
            this.skyHolding = true;
          } else if (sn.state === 'holding' && judgeTime - sn.lastInsideTime > 95) {
            sn.state = 'dropped';
            sn.dropped = true;
          }

          let allResolved = true;
          for (const tk of sn.ticks) {
            if (tk.resolved) continue;
            if (judgeTime >= tk.time) {
              tk.resolved = true;
              const active = sn.state === 'holding' && (inside || judgeTime - sn.lastInsideTime <= 95);
              this.resolvedCount++;
              this.typeStats.sky.total++;
              if (active) {
                tk.hit = true;
                this.typeStats.sky.hit++;
                this.combo++;
                this.maxCombo = Math.max(this.maxCombo, this.combo);
                this.scoreAcc += 1.0;
                this.windowCounts[0]++;
                this.audio.playSkyHoldTick(this.cfg);
                this.stage.triggerSkyFlash(0.32);
                this._applyEndlessHp(false, true, 0);
              } else {
                tk.hit = false;
                this.combo = 0;
                this.windowCounts[this.cfg.windows.length]++;
                this._applyEndlessHp(true, true, -1);
              }
              hudDirty = true;
            } else {
              allResolved = false;
            }
          }
          if (allResolved && judgeTime >= sn.endTime) {
            sn.state = 'done';
          }
        }
      }
    }

    if (hudDirty) {
      this.cb.onHud(this.getHudSnapshot());
    }
  }

  tick(dtSec, cfg) {
    if (this.mode === 'playing' && this.chart) {
      this.time = performance.now() - this.startPerf;
      this._runAutoPlay();
      this._updateMissesAndHolds();
      this._updateSkyNotes(dtSec);
      this._scheduleAudio();
      this.cb.onHud(this.getHudSnapshot());

      if (this.time < this.chart.start) {
        const sec = Math.ceil((this.chart.start - this.time) / 1000);
        this.cb.onCountdown(sec > 0 ? String(sec) : '');
      } else {
        this.cb.onCountdown('');
      }

      // Custom chart A-B segment loop
      if (
        this.chart.isCustom &&
        this.abLoop.a !== null &&
        this.abLoop.b !== null &&
        this.abLoop.b > this.abLoop.a + 400 &&
        this.getSongTimeMs() >= this.abLoop.b
      ) {
        this.seekToSongMs(this.abLoop.a, { preRollMs: 900 });
        return;
      }

      // Seamless endless loop: append next cycle well before horizon runs out (ZERO countdown / ZERO gap!)
      if (!this.chart.isCustom && cfg.loopMode && this.time > this.chart.nextCursor - 5500) {
        appendChartCycle(this.chart, cfg);
        // Prune very old finished notes so long endless sessions stay lightweight
        if (this.chart.notes.length > 600) {
          const cutoff = this.time - 4000;
          let dropCount = 0;
          while (
            dropCount < this.chart.notes.length &&
            this.chart.notes[dropCount].endTime < cutoff &&
            this.chart.notes[dropCount].state === 'done'
          ) {
            dropCount++;
          }
          if (dropCount > 0) {
            this.chart.notes.splice(0, dropCount);
            this.nextAudioNoteIdx = Math.max(0, this.nextAudioNoteIdx - dropCount);
          }
        }
      }

      if (this.chart.isCustom && cfg.loopMode && this.time > this.chart.end + Math.max(0, cfg.offset)) {
        this.seekToSongMs(0, { preRollMs: 0, resetStats: false });
        return;
      }

      if (!cfg.loopMode && this.time > this.chart.end + Math.max(0, cfg.offset)) {
        this.mode = 'results';
        this.audio.stopAll();
        this.pressedKeys.clear();
        this.pressedLanes.fill(false);
        this.cb.onResults(this.getHudSnapshot());
      }
    } else if (this.mode === 'resuming') {
      const rem = this.resumeTargetPerf - performance.now();
      if (rem <= 0) {
        this.mode = 'playing';
        this.time = this.pausedTime;
        this.startPerf = performance.now() - this.time;
        this._syncAudioSchedule();
        this.cb.onCountdown('');
      } else {
        this.cb.onCountdown(String(Math.ceil(rem / 1000)));
      }
    }

    this.stage.renderFrame(
      {
        mode: this.mode,
        time: this.time,
        chart: this.chart,
        preview: this.preview,
        pressedLanes: this.getActiveVisualLanes(),
        skyCursorX: this.skyCursorX,
        skyHolding: this.skyHolding
      },
      cfg,
      dtSec
    );
  }
}
