/**
 * In Falsus 哈农 Pro — Player Ability Profile, 6-Axis Radar & Growth Trend Persistence
 *
 * 6 Core Ability Dimensions:
 *   wide     -> 大小键
 *   hold     -> 长条独立
 *   widehold -> 大长条转键
 *   side     -> 侧轨联动
 *   jack     -> 纵连交互
 *   stair    -> 高速阶梯
 *
 * 5 Ability Ranks (分级):
 *   0–29   请多加练习
 *   30–49  入门
 *   50–69  普通
 *   70–84  进阶
 *   85–100 硬核
 */

export const PROFILE_STORAGE_KEY = 'in-falsus-hanon-pro-profile-v1';
const IDB_NAME = 'in-falsus-hanon-pro-db';
const IDB_STORE = 'kv';
const IDB_PROFILE_KEY = 'profile-v1';

function openIdb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveProfileToIdb(profile) {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(profile, IDB_PROFILE_KEY);
  } catch {
    // ignore IDB write errors
  }
}

export async function loadProfileFromIdb() {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_PROFILE_KEY);
      req.onsuccess = () => resolve(normalizeProfile(req.result));
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object' || !raw.scores || typeof raw.scores !== 'object') return null;
  const base = createEmptyProfile();
  for (const a of ABILITY_AXES) {
    base.scores[a.id] = Number(raw.scores[a.id]) || 0;
  }
  base.bestByDrill = raw.bestByDrill && typeof raw.bestByDrill === 'object' ? raw.bestByDrill : {};
  base.history = Array.isArray(raw.history) ? raw.history.slice(-120) : [];
  base.totalSessions = Number(raw.totalSessions) || base.history.length;
  return base;
}

export const ABILITY_AXES = [
  { id: 'wide', label: '大小键', color: '#78f5ec' },
  { id: 'hold', label: '长条独立', color: '#58c4ff' },
  { id: 'widehold', label: '大长条转键', color: '#9c92ff' },
  { id: 'side', label: '侧轨联动', color: '#ff8ec0' },
  { id: 'jack', label: '纵连交互', color: '#ffd666' },
  { id: 'stair', label: '高速阶梯', color: '#64f5a8' }
];

export const ABILITY_RANKS = [
  { min: 85, label: '硬核', color: '#ff4b8b', bg: 'rgba(255, 75, 139, 0.20)' },
  { min: 70, label: '进阶', color: '#c49eff', bg: 'rgba(196, 158, 255, 0.20)' },
  { min: 50, label: '普通', color: '#58dcff', bg: 'rgba(88, 220, 255, 0.18)' },
  { min: 30, label: '入门', color: '#ffd166', bg: 'rgba(255, 209, 102, 0.18)' },
  { min: 0,  label: '请多加练习', color: '#ff6b81', bg: 'rgba(255, 107, 129, 0.18)' }
];

export function getAbilityRank(score) {
  const s = Number(score) || 0;
  for (const r of ABILITY_RANKS) {
    if (s >= r.min) return r;
  }
  return ABILITY_RANKS.at(-1);
}

function emptyScores() {
  return Object.fromEntries(ABILITY_AXES.map((a) => [a.id, 0]));
}

export function createEmptyProfile() {
  return {
    scores: emptyScores(),
    bestByDrill: {}, // drillId -> { power, acc, score9, updatedAt }
    history: [],     // Array<{ ts, drillId, song, constant, category, acc, playPower, overall, scores }>
    totalSessions: 0
  };
}

export function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_STORAGE_KEY));
    const norm = normalizeProfile(raw);
    if (norm) return norm;
  } catch {
    // ignore corrupted storage
  }
  return createEmptyProfile();
}

export function saveProfile(profile) {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore quota errors
  }
  // Async mirror to IndexedDB for extra durability
  saveProfileToIdb(profile);
}

export function resetProfile() {
  const p = createEmptyProfile();
  saveProfile(p);
  return p;
}

export function exportProfileBackup(profile, cfg) {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      profile,
      settings: cfg
    },
    null,
    2
  );
}

export function parseProfileBackup(jsonText) {
  const parsed = JSON.parse(jsonText);
  const candidate = parsed?.profile ? parsed.profile : parsed;
  const norm = normalizeProfile(candidate);
  if (!norm) throw new Error('无效的存档文件格式');
  return {
    profile: norm,
    settings: parsed?.settings && typeof parsed.settings === 'object' ? parsed.settings : null
  };
}

export function computeOverallScore(scores) {
  const vals = ABILITY_AXES.map((a) => Number(scores[a.id]) || 0);
  const sum = vals.reduce((acc, v) => acc + v, 0);
  return Number((sum / ABILITY_AXES.length).toFixed(1));
}

/**
 * Evaluate a completed manual play session, update ability scores & history, and persist.
 * Returns summary { primaryAxis, playPower, prevScore, nextScore, delta, overall, rank }.
 */
export function recordSessionAbility(profile, { ex, snap, playRate }) {
  const rate = Math.max(0.25, Math.min(1.5, Number(playRate) || 1.0));
  const effConst = (ex.constant || 10.5) * Math.min(1.12, Math.max(0.55, rate));

  // Map AnXiaoLi constant (10.0..15.0) to ceiling power [64..100]
  const constFactor = Math.max(0.45, Math.min(1.04, 0.62 + Math.max(0, effConst - 9.8) * 0.08));
  const accNorm = Math.max(0, Math.min(1, (snap.acc || 0) / 100));
  const accFactor =
    accNorm < 0.7
      ? accNorm * 0.55
      : 0.385 + Math.pow((accNorm - 0.7) / 0.3, 1.35) * 0.615;

  const playPower = Number(Math.max(0, Math.min(100, constFactor * accFactor * 100)).toFixed(1));
  const primaryAxis = ABILITY_AXES.some((a) => a.id === ex.category) ? ex.category : 'stair';

  const prevScore = Number(profile.scores[primaryAxis] || 0);

  // Strictly non-decreasing ability score (never drops unless user resets profile):
  // - Beating current score climbs briskly (75% step toward playPower)
  // - Matching/solid play (acc >= 88%) still grants small mastery consolidation (+0.3..+0.8 up to playPower + 4)
  let nextPrimary = prevScore;
  if (playPower > prevScore) {
    nextPrimary = prevScore === 0 ? playPower : Math.min(100, prevScore + (playPower - prevScore) * 0.75);
  } else if (snap.acc >= 88 && prevScore < Math.min(100, playPower + 4)) {
    nextPrimary = Math.min(100, prevScore + 0.4);
  }
  nextPrimary = Number(Math.max(prevScore, nextPrimary).toFixed(1));
  profile.scores[primaryAxis] = nextPrimary;

  // Secondary cross-skill contributions (also strictly non-decreasing)
  const secondaryTargets = [];
  if (primaryAxis !== 'wide' && (snap.typeStats?.wideTap?.total || 0) >= 4) {
    const wAcc = snap.typeStats.wideTap.hit / snap.typeStats.wideTap.total;
    secondaryTargets.push(['wide', playPower * (0.78 + 0.22 * wAcc)]);
  }
  if (primaryAxis !== 'hold' && (snap.typeStats?.hold?.total || 0) >= 4) {
    const hAcc = snap.typeStats.hold.hit / snap.typeStats.hold.total;
    secondaryTargets.push(['hold', playPower * (0.78 + 0.22 * hAcc)]);
  }
  for (const [axis, secPower] of secondaryTargets) {
    const cur = Number(profile.scores[axis] || 0);
    if (secPower > cur) {
      const bumped = cur === 0 ? secPower * 0.82 : cur + (secPower - cur) * 0.35;
      profile.scores[axis] = Number(Math.max(cur, Math.min(100, bumped)).toFixed(1));
    }
  }

  // Track per-drill best
  const prevBest = profile.bestByDrill[ex.id];
  if (!prevBest || playPower >= prevBest.power) {
    profile.bestByDrill[ex.id] = {
      power: playPower,
      acc: Number(snap.acc.toFixed(2)),
      score9: snap.score9,
      updatedAt: Date.now()
    };
  }

  profile.totalSessions += 1;
  const overall = computeOverallScore(profile.scores);
  profile.history.push({
    ts: Date.now(),
    drillId: ex.id,
    song: ex.song,
    constant: ex.constant,
    category: primaryAxis,
    acc: Number(snap.acc.toFixed(2)),
    playPower,
    overall,
    scores: { ...profile.scores }
  });
  if (profile.history.length > 120) {
    profile.history = profile.history.slice(-120);
  }

  saveProfile(profile);

  return {
    primaryAxis,
    primaryLabel: ABILITY_AXES.find((a) => a.id === primaryAxis)?.label || primaryAxis,
    playPower,
    prevScore,
    nextScore: nextPrimary,
    delta: Number((nextPrimary - prevScore).toFixed(1)),
    overall,
    rank: getAbilityRank(overall),
    axisRank: getAbilityRank(nextPrimary)
  };
}

/**
 * Render crisp 6-axis neon SVG radar chart into `container`.
 */
export function renderRadarSvg(container, scores) {
  const w = 360;
  const h = 250;
  const cx = w / 2;
  const cy = h / 2 + 2;
  const maxR = 76;
  const rings = [20, 40, 60, 80, 100];

  const pt = (axisIdx, val) => {
    const angle = -Math.PI / 2 + (axisIdx * Math.PI * 2) / 6;
    const r = (Math.max(0, Math.min(100, val)) / 100) * maxR;
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
  };

  const ringPolys = rings
    .map((rv, idx) => {
      const pts = ABILITY_AXES.map((_, i) => pt(i, rv).map((v) => v.toFixed(1)).join(',')).join(' ');
      const stroke = idx === 4 ? 'rgba(110, 245, 238, 0.34)' : 'rgba(155, 210, 230, 0.14)';
      return `<polygon points="${pts}" fill="none" stroke="${stroke}" stroke-width="${idx === 4 ? 1.2 : 0.9}" />`;
    })
    .join('');

  const spokes = ABILITY_AXES.map((_, i) => {
    const [x, y] = pt(i, 100);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(155, 210, 230, 0.16)" stroke-width="1" />`;
  }).join('');

  const dataPoints = ABILITY_AXES.map((a, i) => pt(i, Math.max(4, Number(scores[a.id]) || 0)));
  const dataPoly = dataPoints.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  const dots = dataPoints
    .map(([x, y], i) => {
      const col = ABILITY_AXES[i].color;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.8" fill="${col}" stroke="#ffffff" stroke-width="1.2" />`;
    })
    .join('');

  const labels = ABILITY_AXES.map((a, i) => {
    const [x, y] = pt(i, 128);
    const val = Number(scores[a.id]) || 0;
    const rank = getAbilityRank(val);
    const anchor = Math.abs(x - cx) < 10 ? 'middle' : x < cx ? 'end' : 'start';
    const yOff = i === 0 ? -12 : i === 3 ? 6 : -3;
    return `
      <text x="${x.toFixed(1)}" y="${(y + yOff).toFixed(1)}" text-anchor="${anchor}" fill="#e6f5fa" font-size="11" font-weight="600">${a.label}</text>
      <text x="${x.toFixed(1)}" y="${(y + yOff + 13).toFixed(1)}" text-anchor="${anchor}" fill="${rank.color}" font-size="10" font-weight="700">${val.toFixed(0)} · ${rank.label}</text>
    `;
  }).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="radar-svg" aria-label="六维能力雷达图">
      <defs>
        <radialGradient id="radarFill" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="#6ef5ee" stop-opacity="0.46" />
          <stop offset="100%" stop-color="#b982ff" stop-opacity="0.18" />
        </radialGradient>
      </defs>
      ${ringPolys}
      ${spokes}
      <polygon points="${dataPoly}" fill="url(#radarFill)" stroke="#6ef5ee" stroke-width="2" />
      ${dots}
      ${labels}
    </svg>
  `;
}

/**
 * Render smooth SVG ability growth trend chart for `overall` or any single axis.
 */
export function renderTrendSvg(container, history, metric = 'overall') {
  const w = 340;
  const h = 156;
  const padL = 28;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const recent = history.slice(-24);
  if (!recent.length) {
    container.innerHTML = `<div class="trend-empty">完成任意手动练习结算后，将自动记录并绘制能力成长曲线。</div>`;
    return;
  }

  const values = recent.map((item) =>
    metric === 'overall' ? Number(item.overall || 0) : Number(item.scores?.[metric] || 0)
  );
  const playValues = recent.map((item) => Number(item.playPower || 0));
  const axisMeta = ABILITY_AXES.find((a) => a.id === metric);
  const lineCol = axisMeta ? axisMeta.color : '#6ef5ee';

  // Dynamic auto-zoomed Y-axis so growth & play-to-play fluctuations are visually bold and clear!
  const allShown = [...values, ...playValues];
  const rawMin = Math.min(...allShown);
  const rawMax = Math.max(...allShown);
  const padSpan = Math.max(6, (rawMax - rawMin) * 0.22);
  let yMin = Math.max(0, Math.floor((rawMin - padSpan) / 5) * 5);
  let yMax = Math.min(100, Math.ceil((rawMax + padSpan) / 5) * 5);
  if (yMax - yMin < 20) {
    const mid = (yMin + yMax) * 0.5;
    yMin = Math.max(0, Math.floor((mid - 10) / 5) * 5);
    yMax = Math.min(100, yMin + 20);
  }
  const ySpan = Math.max(1, yMax - yMin);

  const toX = (i) => (recent.length === 1 ? padL + plotW * 0.5 : padL + (i / (recent.length - 1)) * plotW);
  const toY = (v) => padT + plotH - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / ySpan) * plotH;

  // Dynamic gridlines inside [yMin, yMax]
  const tickCount = 4;
  const guides = Array.from({ length: tickCount + 1 }, (_, k) => {
    const val = Math.round(yMin + (ySpan * k) / tickCount);
    const y = toY(val).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="rgba(155,210,230,0.14)" stroke-dasharray="3 3" />
      <text x="${padL - 4}" y="${Number(y) + 3}" text-anchor="end" fill="#7c96a6" font-size="8.5">${val}</text>
    `;
  }).join('');

  const coords = values.map((v, i) => [toX(i), toY(v)]);
  const playCoords = playValues.map((v, i) => [toX(i), toY(v)]);
  const polyLine = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const playPolyLine = playCoords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaPath =
    `M ${coords[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
    coords.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') +
    ` L ${coords.at(-1)[0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  const playDots = playCoords
    .map(([x, y], i) => {
      const item = recent[i];
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="#ffd666" opacity="0.72"><title>单局表现 · ${item.song}: ${playValues[i].toFixed(1)}</title></circle>`;
    })
    .join('');

  const dots = coords
    .map(([x, y], i) => {
      const item = recent[i];
      const dt = new Date(item.ts);
      const tStr = `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === coords.length - 1 ? 4.2 : 3}" fill="${lineCol}" stroke="#060912" stroke-width="1.2"><title>${tStr} · ${item.song} | 能力 ${values[i].toFixed(1)} (单局 ${playValues[i].toFixed(1)})</title></circle>`;
    })
    .join('');

  const firstLbl = `#${Math.max(1, history.length - recent.length + 1)}`;
  const lastLbl = `能力 ${values.at(-1).toFixed(1)} · 单局 ${playValues.at(-1).toFixed(1)}`;

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="trend-svg" aria-label="能力成长趋势图">
      <defs>
        <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${lineCol}" stop-opacity="0.38" />
          <stop offset="100%" stop-color="${lineCol}" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      ${guides}
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="rgba(155,210,230,0.28)" />
      <path d="${areaPath}" fill="url(#trendGrad)" />
      <polyline points="${playPolyLine}" fill="none" stroke="#ffd666" stroke-width="1.3" stroke-dasharray="4 3" opacity="0.72" />
      <polyline points="${polyLine}" fill="none" stroke="${lineCol}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
      ${playDots}
      ${dots}
      <text x="${padL}" y="${h - 6}" fill="#8499a8" font-size="9">${firstLbl} (虚线=单局表现)</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="${lineCol}" font-size="9.5" font-weight="700">${lastLbl}</text>
    </svg>
  `;
}
