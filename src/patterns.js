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
    sections,
    stepMs,
    beatMs,
    effectiveBpm,
    start: startMs,
    end: startMs,
    totalJudgements: 0,
    nextCursor: startMs,
    nextUid: 1,
    cycleCount: 0
  };

  appendChartCycle(chart, cfg);
  return chart;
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
    }
  }

  newNotes.sort((a, b) => a.time - b.time || a.laneStart - b.laneStart);
  assignFingering(newNotes);
  chart.notes.push(...newNotes);

  const maxWin = cfg.windows.at(-1)?.end ?? 100;
  chart.nextCursor = cursor;
  chart.end = Math.max(cursor, maxEndTime) + Math.max(950, maxWin + 120);
  return newNotes.length;
}

/**
 * Build a live looping preview phrase for the currently hovered or selected drill.
 */
export function buildPreviewEvents(exId, mirror = false) {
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
  return { events, totalSteps: Math.max(8, steps.length) };
}
