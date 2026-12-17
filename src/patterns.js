/**
 * In Falsus 哈农 Pro — Complete 126-Chart Core Configuration Library (AnXiaoLi 10.0–16.0)
 *
 * All 153 core configurations are extracted directly from all 126 decoded `.spc` charts
 * across 红框 (10.0–11.9), 一星 (12.0–12.7), 二星 (12.8–13.5), and 三星 (13.6–16.0),
 * with automated 5-finger left-hand ergonomic fingering (大小拇指管侧键，其余三指管键盘).
 */

import { PTT_TIER_MAP } from './config.js';
import { RAW_CHART_DRILLS } from './chartDrills.js';
import { assignFingering } from './fingering.js';

export const CATEGORIES = [
  { id: 'all', label: '全部技巧', badge: 'ALL' },
  { id: 'wide', label: '大小键', badge: 'WIDE' },
  { id: 'hold', label: '长条独立', badge: 'HOLD' },
  { id: 'widehold', label: '大长条转键', badge: 'W-HOLD' },
  { id: 'side', label: '侧轨联动', badge: 'SIDE' },
  { id: 'jack', label: '纵连交互', badge: 'JACK' },
  { id: 'stair', label: '高速阶梯', badge: 'STAIR' },
  { id: 'boss', label: '复合配置', badge: 'BOSS' }
];

function mirrorPhrase(phrase) {
  return phrase
    .trim()
    .split(/\s+/)
    .map((stepToken) => {
      if (stepToken === '.') return '.';
      return stepToken
        .split('+')
        .map((part) => {
          const [spanStr, lenStr] = part.split(':');
          const nums = spanStr.split('-').map((n) => 7 - Number(n));
          const mirroredSpan =
            nums.length === 2
              ? `${Math.min(nums[0], nums[1])}-${Math.max(nums[0], nums[1])}`
              : `${nums[0]}`;
          return lenStr ? `${mirroredSpan}:${lenStr}` : mirroredSpan;
        })
        .join('+');
    })
    .join(' ');
}

export const ALL_EXERCISES = RAW_CHART_DRILLS.map((spec) => ({
  ...spec,
  down: spec.down || mirrorPhrase(spec.up)
}));

export const EXERCISE_MAP = Object.fromEntries(ALL_EXERCISES.map((ex) => [ex.id, ex]));
export const VALID_EXERCISE_IDS = new Set(ALL_EXERCISES.map((ex) => ex.id));

/**
 * Parse a phrase string into structured step arrays:
 * returns Array<Array<{ laneStart: number, laneEnd: number, lenSteps: number }>>
 */
export function parsePhrase(phrase, mirror = false) {
  const effective = mirror ? mirrorPhrase(phrase) : phrase;
  const tokens = effective.trim().split(/\s+/).filter(Boolean);
  return tokens.map((stepToken) => {
    if (stepToken === '.') return [];
    return stepToken.split('+').map((part) => {
      const [spanStr, lenStr] = part.split(':');
      const nums = spanStr.split('-').map((n) => Number(n) - 1);
      const laneStart = Math.max(0, Math.min(5, nums[0]));
      const laneEnd = nums.length === 2 ? Math.max(laneStart, Math.min(5, nums[1])) : laneStart;
      const lenSteps = lenStr ? Math.max(1, Number(lenStr)) : 0;
      return { laneStart, laneEnd, lenSteps };
    });
  });
}

export function laneToMidi(lane, shift, transpose = 'none') {
  if (transpose === 'none') {
    const base = [57, 60, 62, 64, 65, 67];
    return base[lane] ?? 60;
  }
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const idx = lane + (transpose === 'whole' ? 0 : shift);
  return 60 + scale[((idx % 7) + 7) % 7] + 12 * Math.floor(idx / 7) + (transpose === 'whole' ? shift * 2 : 0);
}

/**
 * Compile ONLY the single selected PTT technique drill into playable Note objects,
 * enriched with 5-finger ergonomic fingering assignments.
 */
export function buildChart(cfg) {
  const ex = EXERCISE_MAP[cfg.selectedId] || ALL_EXERCISES[0];
  const tierMeta = PTT_TIER_MAP[ex.pttTier];

  const rate = Number(cfg.playRate || 1.0);
  const effectiveBpm = Math.max(30, cfg.bpm * rate);
  const stepMs = ((60000 / effectiveBpm) * 4) / cfg.division;
  const beatMs = 60000 / effectiveBpm;
  const travelMs = (((cfg.farDistance ?? 72) - (cfg.judgementZ ?? -4.0)) / cfg.speed) * 1000;
  const startMs = Math.max(2200, travelMs + 450);

  let cursor = startMs;
  let noteUid = 1;
  const notes = [];
  const sections = [];
  let maxEndTime = startMs;
  let totalJudgements = 0;

  const chart = {
    notes,
    skyNotes: [],
    sections,
    stepMs,
    beatMs,
    effectiveBpm,
    start: startMs,
    end: startMs,
    totalJudgements: 0,
    nextCursor: startMs,
    nextUid: 1,
    cycleCount: 0,
    playMode: cfg.playMode || 'keyboard'
  };

  appendChartCycle(chart, cfg);
  return chart;
}

/**
 * Deterministic hash so each drill always produces the exact same learnable Sky Layer.
 */
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Sample center X (in normalized [-1, 1]) along a Sky Hold's control nodes at time t.
 */
export function sampleSkyHoldX(skyNote, t) {
  const nodes = skyNote.nodes;
  if (!nodes || !nodes.length) return skyNote.x;
  if (t <= nodes[0].time) return nodes[0].x;
  const last = nodes[nodes.length - 1];
  if (t >= last.time) return last.x;
  const linear = nodes.length > 3;
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    if (t >= a.time && t <= b.time) {
      const span = Math.max(1, b.time - a.time);
      const u = (t - a.time) / span;
      const s = linear ? u : u * u * (3 - 2 * u);
      return a.x + (b.x - a.x) * s;
    }
  }
  return last.x;
}

/**
 * Sample halfWidth (in normalized sky units) along a Sky Hold's control nodes at time t.
 */
export function sampleSkyHoldHalfWidth(skyNote, t) {
  const nodes = skyNote.nodes;
  const hw0 = skyNote.halfWidth ?? 0.3;
  const hw1 = skyNote.endHalfWidth ?? hw0;
  if (!nodes || nodes.length < 2 || nodes[0].halfWidth === undefined) {
    const dur = Math.max(1, (skyNote.endTime ?? 0) - (skyNote.time ?? 0));
    const f = Math.max(0, Math.min(1, (t - (skyNote.time ?? 0)) / dur));
    return hw0 + (hw1 - hw0) * f;
  }
  if (t <= nodes[0].time) return nodes[0].halfWidth;
  const last = nodes[nodes.length - 1];
  if (t >= last.time) return last.halfWidth ?? hw1;
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    if (t >= a.time && t <= b.time) {
      const span = Math.max(1, b.time - a.time);
      const u = (t - a.time) / span;
      const aw = a.halfWidth ?? hw0;
      const bw = b.halfWidth ?? aw;
      return aw + (bw - aw) * u;
    }
  }
  return last.halfWidth ?? hw1;
}

/**
 * Generate synchronized Sky Flick (天空滑键) and Sky Hold / Field (天空长条) events
 * for one phrase iteration (spanning [phraseStart, phraseEnd]).
 * Uses real decoded In Falsus `.spc` sky trajectories (`ex.sky`) when available!
 */
function generatePhraseSkyNotes({ ex, direction, repeatIdx, cycleCount, phraseStart, stepMs, beatMs, stepCount, mirror, chart }) {
  const flip = (mirror ? -1 : 1) * (direction === 'down' ? -1 : 1);

  if (Array.isArray(ex.sky) && ex.sky.length > 0) {
    const out = [];
    for (let idx = 0; idx < ex.sky.length; idx++) {
      const [step, lenSteps, x01, endX01, w01, endW01] = ex.sky[idx];
      if (step >= stepCount) continue;
      const t0 = phraseStart + step * stepMs;
      const xStart = Math.max(-0.92, Math.min(0.92, (x01 - 0.5) * 2 * flip));
      const xEnd = Math.max(-0.92, Math.min(0.92, (endX01 - 0.5) * 2 * flip));
      const halfWidth = Math.max(0.18, Math.min(0.55, w01 * 0.95));
      const endHalfWidth = Math.max(0.18, Math.min(0.55, (endW01 ?? w01) * 0.95));

      if (lenSteps > 0) {
        const dur = Math.max(stepMs * 0.75, lenSteps * stepMs);
        const tEnd = t0 + dur;
        const nodes = [
          { time: t0, x: xStart, halfWidth },
          { time: tEnd, x: xEnd, halfWidth: endHalfWidth }
        ];
        const ticks = [];
        const tickCount = Math.max(1, Math.round((dur / beatMs) * 2));
        for (let k = 1; k <= tickCount; k++) {
          const frac = k / tickCount;
          const tkTime =
            k === tickCount
              ? Math.max(t0 + dur * 0.5, tEnd - Math.min(30, stepMs * 0.22))
              : t0 + dur * frac;
          ticks.push({ time: tkTime, resolved: false, hit: false });
        }
        out.push({
          uid: chart.nextUid++,
          kind: 'skyHold',
          time: t0,
          endTime: tEnd,
          duration: dur,
          x: xStart,
          halfWidth,
          endHalfWidth,
          nodes,
          ticks,
          state: 'pending',
          headJudged: false,
          headResult: null,
          dropped: false,
          lastInsideTime: -Infinity,
          cycle: cycleCount
        });
        chart.totalJudgements += 1 + ticks.length;
      } else {
        const prev = out.at(-1);
        const prevX = prev ? (prev.nodes?.at(-1)?.x ?? prev.x) : null;
        let dir;
        if (Math.abs(xEnd - xStart) > 0.04) {
          dir = xEnd > xStart ? 'right' : 'left';
        } else if (prevX !== null && Math.abs(xStart - prevX) > 0.06) {
          dir = xStart > prevX ? 'right' : 'left';
        } else if (prev && prev.kind === 'skyFlick') {
          dir = prev.dir === 'right' ? 'left' : 'right';
        } else {
          dir = xStart >= 0 ? 'right' : 'left';
        }
        out.push({
          uid: chart.nextUid++,
          kind: 'skyFlick',
          time: t0,
          endTime: t0,
          duration: 0,
          x: xStart,
          halfWidth: Math.max(0.24, halfWidth),
          dir,
          state: 'pending',
          headJudged: false,
          headResult: null,
          headError: null,
          cycle: cycleCount
        });
        chart.totalJudgements += 1;
      }
    }
    if (out.length) return out;
  }

  const tier = ex.pttTier || 'red';
  const seedBase = hashSeed(`${ex.id}:${direction}:${repeatIdx}`);
  const dirFlip = (d) => (mirror ? (d === 'left' ? 'right' : 'left') : d);

  // Tier-scaled sky density & corridor width
  const tierCfg = {
    red:   { holdHalfW: 0.36, flickHalfW: 0.42, flickIntervalBeats: 4, holdSweep: 0.48 },
    star1: { holdHalfW: 0.32, flickHalfW: 0.38, flickIntervalBeats: 3, holdSweep: 0.62 },
    star2: { holdHalfW: 0.28, flickHalfW: 0.34, flickIntervalBeats: 2, holdSweep: 0.72 },
    star3: { holdHalfW: 0.25, flickHalfW: 0.32, flickIntervalBeats: 2, holdSweep: 0.80 }
  }[tier] || { holdHalfW: 0.32, flickHalfW: 0.38, flickIntervalBeats: 3, holdSweep: 0.6 };

  const totalDur = stepCount * stepMs;
  const totalBeats = Math.max(2, Math.floor(totalDur / beatMs));
  const out = [];

  // Alternate between Sky Hold (Field) phrases and Sky Flick accents so both mechanics shine clearly
  let b = 0;
  let seq = 0;
  while (b < totalBeats) {
    const pick = (seedBase + seq * 7 + (direction === 'down' ? 3 : 0)) % 3;
    const t0 = phraseStart + b * beatMs;

    if (pick !== 2 && b + 2 <= totalBeats) {
      // Sky Hold / Field (天空长条): 2 to 4 beats long with smooth curve/sweep
      const holdBeats = Math.min(totalBeats - b - (b + 3 <= totalBeats ? 1 : 0), pick === 0 ? 3 : 2);
      const dur = Math.max(beatMs * 1.5, holdBeats * beatMs - stepMs * 0.5);
      const tEnd = t0 + dur;

      const startSide = ((seedBase + seq) % 2 === 0 ? -1 : 1) * flip;
      const xStart = startSide * (0.28 + ((seedBase >> (seq % 8)) % 3) * 0.14);
      const xEnd = -startSide * Math.min(0.68, tierCfg.holdSweep * 0.82);

      const nodes = [{ time: t0, x: xStart }];
      if (holdBeats >= 3 && (tier === 'star2' || tier === 'star3')) {
        // S-curve intermediate control point for higher tiers
        nodes.push({ time: t0 + dur * 0.5, x: xStart * -0.45 });
      }
      nodes.push({ time: tEnd, x: xEnd });

      // Periodic ticks along the Sky Hold (2 ticks per beat)
      const ticks = [];
      const tickCount = Math.max(2, Math.round((dur / beatMs) * 2));
      for (let k = 1; k <= tickCount; k++) {
        const frac = k / tickCount;
        const tkTime =
          k === tickCount
            ? Math.max(t0 + dur * 0.5, tEnd - Math.min(35, stepMs * 0.25))
            : t0 + dur * frac;
        ticks.push({ time: tkTime, resolved: false, hit: false });
      }

      const holdNote = {
        uid: chart.nextUid++,
        kind: 'skyHold',
        time: t0,
        endTime: tEnd,
        duration: dur,
        x: xStart,
        halfWidth: tierCfg.holdHalfW,
        nodes,
        ticks,
        state: 'pending', // 'pending' | 'holding' | 'dropped' | 'done'
        headJudged: false,
        headResult: null,
        dropped: false,
        lastInsideTime: -Infinity,
        cycle: cycleCount
      };
      out.push(holdNote);
      chart.totalJudgements += 1 + ticks.length;

      // Follow hold with a crisp directional Sky Flick right after release (authentic In Falsus Field -> Flick combo!)
      const flickBeat = b + holdBeats;
      if (flickBeat < totalBeats) {
        const flickTime = phraseStart + flickBeat * beatMs;
        const rawDir = xEnd >= 0 ? 'left' : 'right';
        const dir = dirFlip(rawDir);
        const fx = Math.max(-0.58, Math.min(0.58, xEnd));
        out.push({
          uid: chart.nextUid++,
          kind: 'skyFlick',
          time: flickTime,
          endTime: flickTime,
          duration: 0,
          x: fx,
          halfWidth: tierCfg.flickHalfW,
          dir, // 'left' | 'right'
          state: 'pending',
          headJudged: false,
          headResult: null,
          headError: null,
          cycle: cycleCount
        });
        chart.totalJudgements += 1;
        b = flickBeat + Math.max(1, Math.floor(tierCfg.flickIntervalBeats / 2));
      } else {
        b += holdBeats + 1;
      }
    } else {
      // Standalone directional Sky Flick (天空滑键)
      const rawDir = (seedBase + seq) % 2 === 0 ? 'right' : 'left';
      const dir = dirFlip(rawDir);
      const posIdx = (seedBase + seq * 3) % 3; // 0: left, 1: center, 2: right
      const fx = (posIdx === 0 ? -0.45 : posIdx === 2 ? 0.45 : 0) * flip;
      out.push({
        uid: chart.nextUid++,
        kind: 'skyFlick',
        time: t0,
        endTime: t0,
        duration: 0,
        x: fx,
        halfWidth: tierCfg.flickHalfW,
        dir,
        state: 'pending',
        headJudged: false,
        headResult: null,
        headError: null,
        cycle: cycleCount
      });
      chart.totalJudgements += 1;
      b += Math.max(1, tierCfg.flickIntervalBeats - 1);
    }
    seq++;
  }

  return out;
}

/**
 * Seamlessly append one full (up + down × repeat) cycle onto an existing chart
 * starting at `chart.nextCursor` — enables gapless, zero-countdown endless looping!
 */
export function appendChartCycle(chart, cfg) {
  const ex = EXERCISE_MAP[cfg.selectedId] || ALL_EXERCISES[0];
  const tierMeta = PTT_TIER_MAP[ex.pttTier];
  const stepMs = chart.stepMs;
  const beatMs = chart.beatMs;
  const effectiveBpm = chart.effectiveBpm;

  let cursor = chart.nextCursor;
  let maxEndTime = cursor;
  const newNotes = [];
  chart.cycleCount = (chart.cycleCount || 0) + 1;

  for (const direction of ['up', 'down']) {
    const steps = parsePhrase(ex[direction], cfg.mirror);
    for (let r = 0; r < cfg.repeat; r++) {
      const phraseStart = cursor;
      const shift = direction === 'up' ? r : cfg.repeat - 1 - r;
      chart.sections.push({
        time: cursor,
        id: ex.id,
        name: ex.name,
        song: ex.song,
        diff: ex.diff,
        constant: ex.constant,
        pttLabel: tierMeta ? `${tierMeta.name}${tierMeta.stars}` : '',
        tag: ex.tag,
        category: ex.category,
        isHighDiff: Boolean(ex.isHighDiff),
        fingeringTip: ex.fingeringTip || '',
        effectiveBpm: Math.round(effectiveBpm),
        direction,
        repeat: r + 1,
        cycle: chart.cycleCount,
        shift
      });

      for (const stepEvents of steps) {
        for (const ev of stepEvents) {
          const duration = ev.lenSteps > 0 ? ev.lenSteps * stepMs : 0;
          const endTime = cursor + duration;
          const span = ev.laneEnd - ev.laneStart + 1;
          const isWide = span > 1;
          const isHold = duration > 0;
          const isSide = ev.laneStart === 0 || ev.laneEnd === 5;

          const ticks = [];
          if (isHold) {
            const beats = duration / beatMs;
            const tickCount = Math.max(1, Math.ceil(beats * 2));
            for (let t = 1; t <= tickCount; t++) {
              const frac = t / tickCount;
              const tickTime =
                t === tickCount
                  ? Math.max(cursor + duration * 0.5, endTime - Math.min(28, stepMs * 0.18))
                  : cursor + duration * frac;
              ticks.push({ time: tickTime, resolved: false, hit: false });
            }
          }

          const centerLane = Math.round((ev.laneStart + ev.laneEnd) / 2);
          const midi = laneToMidi(centerLane, shift, cfg.transpose);
          const midis = [];
          for (let l = ev.laneStart; l <= ev.laneEnd; l++) {
            midis.push(laneToMidi(l, shift, cfg.transpose));
          }

          newNotes.push({
            uid: chart.nextUid++,
            time: cursor,
            endTime,
            duration,
            laneStart: ev.laneStart,
            laneEnd: ev.laneEnd,
            span,
            isWide,
            isSide,
            isHold,
            ticks,
            midi,
            midis,
            exerciseId: ex.id,
            exerciseName: ex.name,
            tag: ex.tag,
            direction,
            repeat: r + 1,
            cycle: chart.cycleCount,
            state: 'pending',
            headJudged: false,
            headResult: null,
            headError: null,
            lastHeldTime: -Infinity,
            dropped: false
          });

          chart.totalJudgements += 1 + ticks.length;
          if (endTime > maxEndTime) maxEndTime = endTime;
        }
        cursor += stepMs;
      }

      // In Full Mode (完整模式), layer synchronized Sky Flicks & Sky Holds over each phrase!
      if (cfg.playMode === 'full') {
        const phraseSky = generatePhraseSkyNotes({
          ex,
          direction,
          repeatIdx: r,
          cycleCount: chart.cycleCount,
          phraseStart,
          stepMs,
          beatMs,
          stepCount: steps.length,
          mirror: cfg.mirror,
          chart
        });
        for (const sn of phraseSky) {
          if (sn.endTime > maxEndTime) maxEndTime = sn.endTime;
        }
        chart.skyNotes.push(...phraseSky);
      }
    }
  }

  newNotes.sort((a, b) => a.time - b.time || a.laneStart - b.laneStart);
  assignFingering(newNotes);
  chart.notes.push(...newNotes);
  if (chart.skyNotes?.length) {
    chart.skyNotes.sort((a, b) => a.time - b.time);
  }

  const maxWin = cfg.windows.at(-1)?.end ?? 100;
  chart.nextCursor = cursor;
  chart.end = Math.max(cursor, maxEndTime) + Math.max(950, maxWin + 120);
  return newNotes.length;
}

/**
 * Build a live looping preview phrase for the currently hovered or selected drill.
 */
export function buildPreviewEvents(exId, mirror = false, playMode = 'keyboard') {
  const ex = EXERCISE_MAP[exId] || ALL_EXERCISES[0];
  const steps = parsePhrase(ex.up, mirror);
  const events = [];
  steps.forEach((stepEvents, idx) => {
    for (const ev of stepEvents) {
      events.push({
        step: idx,
        laneStart: ev.laneStart,
        laneEnd: ev.laneEnd,
        span: ev.laneEnd - ev.laneStart + 1,
        isWide: ev.laneEnd > ev.laneStart,
        isSide: ev.laneStart === 0 || ev.laneEnd === 5,
        lenSteps: ev.lenSteps,
        isHold: ev.lenSteps > 0
      });
    }
  });

  const totalSteps = Math.max(8, steps.length);
  const skyEvents = [];
  if (playMode === 'full') {
    const flip = mirror ? -1 : 1;
    if (Array.isArray(ex.sky) && ex.sky.length > 0) {
      for (const [step, lenSteps, x01, endX01, w01] of ex.sky) {
        if (step >= totalSteps) continue;
        const x = Math.max(-0.92, Math.min(0.92, (x01 - 0.5) * 2 * flip));
        const xEnd = Math.max(-0.92, Math.min(0.92, (endX01 - 0.5) * 2 * flip));
        const halfWidth = Math.max(0.18, Math.min(0.55, w01 * 0.95));
        skyEvents.push({
          kind: lenSteps > 0 ? 'skyHold' : 'skyFlick',
          step,
          lenSteps,
          x,
          xEnd,
          halfWidth,
          dir: x >= 0 ? 'right' : 'left'
        });
      }
    } else {
      const holdLen = Math.max(4, Math.floor(totalSteps * 0.42));
      skyEvents.push({
        kind: 'skyHold',
        step: 0,
        lenSteps: holdLen,
        x: -0.42 * flip,
        xEnd: 0.42 * flip,
        halfWidth: 0.32
      });
    }
  }

  return { events, skyEvents, totalSteps };
}
