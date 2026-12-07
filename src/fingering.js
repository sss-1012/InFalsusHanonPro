/**
 * In Falsus 5-Finger Left-Hand Ergonomic Fingering Solver
 *
 * General Tendency (常规分工，特殊高难配置可灵活跨指):
 *   0 = 小 (Pinky)  -> Primary: Shift (L0), Flexible assist: A (L1) when Shift is free
 *   1 = 无 (Ring)   -> Primary: A (L1) / S (L2)
 *   2 = 中 (Middle) -> Primary: S (L2) / D (L3) pivot
 *   3 = 食 (Index)  -> Primary: D (L3) / F (L4)
 *   4 = 拇 (Thumb)  -> Primary: Space (L5), Flexible assist: F (L4) when Space is free
 */

export const FINGERS = [
  { id: 0, short: '小', name: '小指', role: 'Shift / 补A', color: '#c49eff', bg: 'rgba(155, 110, 255, 0.28)' },
  { id: 1, short: '无', name: '无名指', role: 'A / S', color: '#58dcff', bg: 'rgba(65, 200, 255, 0.26)' },
  { id: 2, short: '中', name: '中指', role: 'S / D 枢纽', color: '#64f5d2', bg: 'rgba(72, 240, 205, 0.26)' },
  { id: 3, short: '食', name: '食指', role: 'D / F', color: '#ffd666', bg: 'rgba(255, 204, 80, 0.26)' },
  { id: 4, short: '拇', name: '拇指', role: 'Space / 补F', color: '#ff8ec0', bg: 'rgba(255, 115, 175, 0.28)' }
];

// Ergonomic lane cost across all 6 lanes (0=Shift, 1=A, 2=S, 3=D, 4=F, 5=Space)
// Low cost = natural primary role; moderate cost = realistic flexible cross-fingering!
const FINGER_LANE_COST = {
  0: { 0: 0.0, 1: 2.0, 2: 8.5, 3: 15,  4: 20,  5: 30 },  // 小指: 主管 Shift，空档可补 A
  1: { 0: 4.2, 1: 0.0, 2: 1.1, 3: 4.8, 4: 12,  5: 25 },  // 无名指: 主管 A，可兼顾 S（极特殊可补 Shift）
  2: { 0: 14,  1: 2.1, 2: 0.2, 3: 0.2, 4: 2.1, 5: 14 },  // 中指: S/D 双主位枢纽
  3: { 0: 25,  1: 12,  2: 4.8, 3: 1.1, 4: 0.0, 5: 4.2 }, // 食指: 主管 F，可兼顾 D（极特殊可补 Space）
  4: { 0: 30,  1: 20,  2: 15,  3: 8.5, 4: 2.0, 5: 0.0 }  // 拇指: 主管 Space，空档可补 F
};

function bestLaneForFinger(finger, laneStart, laneEnd) {
  const table = FINGER_LANE_COST[finger];
  let bestL = laneStart;
  let bestC = Infinity;
  for (let l = laneStart; l <= laneEnd; l++) {
    const c = table[l] ?? 20;
    if (c < bestC) {
      bestC = c;
      bestL = l;
    }
  }
  return { targetLane: bestL, cost: bestC };
}

/**
 * Generate all strictly increasing combinations of `k` elements from sorted array `arr`.
 */
function combinations(arr, k) {
  const res = [];
  const cur = [];
  function dfs(start) {
    if (cur.length === k) {
      res.push([...cur]);
      return;
    }
    for (let i = start; i <= arr.length - (k - cur.length); i++) {
      cur.push(arr[i]);
      dfs(i + 1);
      cur.pop();
    }
  }
  dfs(0);
  return res;
}

/**
 * Assign flexible, ergonomic left-hand fingers to every note in `notes`.
 * Generally keeps pinky on Shift & thumb on Space with Ring/Middle/Index on ASDF,
 * while naturally allowing pinky-on-A or thumb-on-F when 4-key chords, locks,
 * or rapid 4K streams make cross-fingering cleaner!
 */
export function assignFingering(notes) {
  if (!notes?.length) return notes;

  const groups = [];
  for (const n of notes) {
    const last = groups.at(-1);
    if (last && Math.abs(n.time - last.time) <= 2) {
      last.notes.push(n);
    } else {
      groups.push({ time: n.time, notes: [n] });
    }
  }

  const holdEnd = [0, 0, 0, 0, 0];
  const lastTime = [-9999, -9999, -9999, -9999, -9999];
  const lastLane = [0, 1, 2, 4, 5];
  // Per-lane & per-span sticky finger memory: avoid switching fingers on the same lane unless necessary
  const laneLastFinger = [0, 1, 2, 2, 3, 4];
  const laneLastTime = [-9999, -9999, -9999, -9999, -9999, -9999];
  const spanLastFinger = new Map(); // "start-end" -> { finger, lane, time }

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const { time, notes: gNotes } = groups[gIdx];
    const nextGroup = groups[gIdx + 1] || null;
    const prevWingNeed = (lane) =>
      nextGroup &&
      nextGroup.time - time < 220 &&
      nextGroup.notes.some((nn) => nn.laneStart === lane && nn.laneEnd === lane);

    const sortedNotes = [...gNotes].sort((a, b) => a.laneStart - b.laneStart || a.laneEnd - b.laneEnd);
    const k = sortedNotes.length;

    // Available fingers not locked in an active hold
    const free = [0, 1, 2, 3, 4].filter((f) => holdEnd[f] <= time + 12);
    const pool = free.length >= k ? free : [0, 1, 2, 3, 4];

    if (k <= 5) {
      const combos = combinations(pool, Math.min(k, pool.length));
      let bestAssign = combos[0] || [0, 1, 2, 3, 4].slice(0, k);
      let bestTargets = sortedNotes.map((n) => n.laneStart);
      let bestScore = Infinity;

      for (const combo of combos) {
        let score = 0;
        const targets = [];

        for (let i = 0; i < combo.length; i++) {
          const f = combo[i];
          const n = sortedNotes[i];
          const spanKey = `${n.laneStart}-${n.laneEnd}`;
          const prevSpan = spanLastFinger.get(spanKey);

          let { targetLane, cost: homeCost } = bestLaneForFinger(f, n.laneStart, n.laneEnd);
          // For repeated wide notes using the same finger, keep the same target lane too
          if (n.isWide && prevSpan && prevSpan.finger === f && prevSpan.lane >= n.laneStart && prevSpan.lane <= n.laneEnd) {
            targetLane = prevSpan.lane;
            homeCost = FINGER_LANE_COST[f][targetLane] ?? homeCost;
          }
          targets.push(targetLane);
          score += homeCost;

          // Strong same-lane finger consistency ("除非必要，同轨道不要更换手指"):
          // Only allow switching when previous finger is locked by a hold, needed by another note in a chord,
          // or facing an ultra-fast jack (< 95ms, >10.5 NPS).
          const prevF = n.isWide ? prevSpan?.finger : laneLastFinger[targetLane];
          const prevT = n.isWide ? (prevSpan?.time ?? -9999) : laneLastTime[targetLane];
          const laneDt = time - prevT;
          if (prevF !== undefined && prevT > -9000) {
            const prevFingerFree = holdEnd[prevF] <= time + 12;
            const prevFingerBusyInChord = combo.includes(prevF) && prevF !== f;
            const isExtremeJack = laneDt < 95;
            if (f !== prevF) {
              if (prevFingerFree && !prevFingerBusyInChord && !isExtremeJack) {
                score += laneDt < 1800 ? 4.6 : 2.8;
              }
            } else if (isExtremeJack) {
              // Extreme >10.5 NPS jack: mild penalty so alternating is permitted if ergonomically clean
              score += 1.6;
            }
          }

          // Penalize pulling pinky off Shift / thumb off Space right before a wing note
          if (f === 0 && targetLane !== 0 && prevWingNeed(0)) score += 3.2;
          if (f === 4 && targetLane !== 5 && prevWingNeed(5)) score += 3.2;

          // Avoid rapid same-finger jump across DIFFERENT lanes
          const dt = time - lastTime[f];
          if (dt < 250) {
            const sameExactLane = lastLane[f] === targetLane;
            if (!sameExactLane) {
              score += 4.2 * (1 - dt / 250);
            }
          }

          // Mild lookahead only for tie-breaking between uncommitted lanes (never overrides same-lane continuity)
          if (nextGroup && nextGroup.time - time < 240 && nextGroup.notes.length === 1) {
            const nxt = nextGroup.notes[0];
            const nxtBest = bestLaneForFinger(f, nxt.laneStart, nxt.laneEnd);
            const sameNote = nxt.laneStart === n.laneStart && nxt.laneEnd === n.laneEnd;
            if (!sameNote && nxtBest.cost <= 0.25) {
              score += 0.9;
            }
          }
        }

        if (score < bestScore) {
          bestScore = score;
          bestAssign = combo;
          bestTargets = targets;
        }
      }

      for (let i = 0; i < sortedNotes.length; i++) {
        const f = bestAssign[Math.min(i, bestAssign.length - 1)];
        const tl = bestTargets[Math.min(i, bestTargets.length - 1)];
        const n = sortedNotes[i];
        applyFinger(n, f, tl);
        lastTime[f] = time;
        lastLane[f] = tl;
        if (!n.isWide) {
          laneLastFinger[tl] = f;
          laneLastTime[tl] = time;
        } else {
          spanLastFinger.set(`${n.laneStart}-${n.laneEnd}`, { finger: f, lane: tl, time });
        }
        if (n.isHold) holdEnd[f] = Math.max(holdEnd[f], n.endTime - 15);
      }
    } else {
      // 6-key full chord fallback (rare): distribute 0..4 left-to-right
      sortedNotes.forEach((n, idx) => {
        const f = Math.min(4, idx);
        const tl = bestLaneForFinger(f, n.laneStart, n.laneEnd).targetLane;
        applyFinger(n, f, tl);
        lastTime[f] = time;
        lastLane[f] = tl;
        if (!n.isWide) {
          laneLastFinger[tl] = f;
          laneLastTime[tl] = time;
        } else {
          spanLastFinger.set(`${n.laneStart}-${n.laneEnd}`, { finger: f, lane: tl, time });
        }
        if (n.isHold) holdEnd[f] = Math.max(holdEnd[f], n.endTime - 15);
      });
    }
  }

  return notes;
}

function applyFinger(note, fingerId, targetLane) {
  const f = FINGERS[fingerId] || FINGERS[2];
  note.finger = f.id;
  note.fingerLabel = f.short;
  note.fingerColor = f.color;
  note.targetLane = targetLane;
}
