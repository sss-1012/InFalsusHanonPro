export const SPEED_SCALE = 21;
export const STORAGE_KEY = 'in-falsus-hanon-pro-v7';

/**
 * MengLei/PotentialSystem PTT Tiers (红框至三星) mapped to AnXiaoLi Chart Constants (10.0 - 16.0)
 */
export const PTT_TIERS = [
  {
    id: 'red',
    name: '红框',
    stars: '',
    pttRange: 'PTT 12.00 – 12.99',
    constRange: '定数 10.0 – 11.9',
    color: '#ff5272',
    accent: 'rgba(255, 82, 114, 0.22)',
    desc: '红框夯实段（安小璃定数 10.0–11.9）：建立大小键辨识、基础长条解耦与稳定六轨交互。'
  },
  {
    id: 'star1',
    name: '一星',
    stars: '★',
    pttRange: 'PTT 13.00 – 13.49',
    constRange: '定数 12.0 – 12.7',
    color: '#ff6ba3',
    accent: 'rgba(255, 107, 163, 0.24)',
    desc: '摘星进阶段（安小璃定数 12.0–12.7）：攻克主力 FBD 连续大小键波浪、长押分离与双翼联动。'
  },
  {
    id: 'star2',
    name: '二星',
    stars: '★★',
    pttRange: 'PTT 13.50 – 13.99',
    constRange: '定数 12.8 – 13.5',
    color: '#ff4796',
    accent: 'rgba(255, 71, 150, 0.26)',
    desc: '双星强化段（安小璃定数 12.8–13.5）：强化高 BPM 宽长条转键、双翼高频切分与高速六轨楼梯。'
  },
  {
    id: 'star3',
    name: '三星',
    stars: '★★★',
    pttRange: 'PTT 14.00+',
    constRange: '定数 13.6 – 16.0',
    color: '#ff2e6e',
    accent: 'rgba(255, 46, 110, 0.30)',
    desc: '三星魔王段（安小璃定数 13.6–16.0）：直面 ▓(15.0)、Chronophobia(14.6)、PhylaXron(14.6) 等上位 FBD 核心配置。'
  }
];

export const PTT_TIER_MAP = Object.fromEntries(PTT_TIERS.map((t) => [t.id, t]));

export const BG_PRESETS = [
  { id: 'none', label: '默认深空', url: null },
  { id: 'mindscape-dark', label: '心象深空', url: './backgrounds/mindscape-dark.jpg' },
  { id: 'mindscape-dusk', label: '心象暮光', url: './backgrounds/mindscape-dusk.jpg' },
  { id: 'chaos-boss', label: '混沌魔王殿', url: './backgrounds/chaos-boss.jpg' },
  { id: 'chronophobia', label: 'Chronophobia', url: './backgrounds/chronophobia.jpg' },
  { id: 'leviathan', label: 'code:Leviathan', url: './backgrounds/leviathan.jpg' },
  { id: 'phylaxron', label: 'PhylaXron', url: './backgrounds/phylaxron.jpg' },
  { id: 'space-positive', label: '星海光域', url: './backgrounds/space-positive.jpg' },
  { id: 'room-nia', label: 'Nia 房间', url: './backgrounds/room-nia.jpg' },
  { id: 'jacket', label: '跟随自制谱曲绘', url: null }
];

export const VIEW_PRESETS = {
  classic: {
    label: '经典视角',
    slope: 12,
    wingAngle: 37,
    judgementZ: -4.0,
    farDistance: 72,
    approachCurve: 0.50,
    fov: 49
  },
  readable: {
    label: '高俯视读谱',
    slope: 32,
    wingAngle: 32,
    judgementZ: -4.4,
    farDistance: 80,
    approachCurve: 0.35,
    fov: 50
  }
};

export const DEFAULTS = {
  playMode: 'keyboard', // 'keyboard' (6K only) | 'full' (6K + Mouse Sky) | 'custom' (In Falsus Community Chart Import BETA)
  customEnableSky: true,
  customAudioOffset: 0,
  mouseSensitivity: 1.5,
  hideCursor: true,
  selectedId: 'chronomia3',
  pttTier: 'red',
  activeCategory: 'all',
  activeTab: 'chart',
  repeat: 2,
  bpm: 113,
  division: 16,
  speed: 5.0 * SPEED_SCALE, // 5.00
  slope: VIEW_PRESETS.classic.slope,
  wingAngle: VIEW_PRESETS.classic.wingAngle,
  judgementZ: VIEW_PRESETS.classic.judgementZ,
  farDistance: VIEW_PRESETS.classic.farDistance,
  approachCurve: VIEW_PRESETS.classic.approachCurve,
  viewPreset: 'classic',
  bgPreset: 'mindscape-dark',
  bgDim: 55,
  bgBlur: 2,
  showSideDecor: true,
  hitEffects: true,
  mirror: false,
  loopMode: false,
  autoPlay: false,
  showFingering: true,
  playRate: 1.0,
  wideJudgeMode: 'any', // 'any' (authentic In Falsus) | 'all' (strict multi-key)
  musicVolume: 0.85,
  hitVolume: 0.95,
  hitSoundType: 'hybrid', // 'hybrid' | 'tick' | 'piano'
  earlyProtection: 125,
  missName: 'BREAK',
  extraColors: [],
  keys: ['ShiftLeft', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'Space'],
  windows: [
    { end: 25, name: 'EXACT+' },
    { end: 50, name: 'EXACT' },
    { end: 100, name: 'NEAR' }
  ],
  offset: 0,
  sound: true,
  hitSound: true,
  metronome: false,
  volume: 0.35,
  transpose: 'none'
};

export const BASE_COLORS = {
  brightPurple: '#f5b8ff',
  purple: '#b982ff',
  teal: '#42e8dc',
  red: '#ff526c'
};

export function buildJudgementColors(totalCount, extraColors = []) {
  const { brightPurple, purple, teal, red } = BASE_COLORS;
  if (totalCount === 2) return [purple, red];
  if (totalCount === 3) return [purple, teal, red];
  return [brightPurple, purple, ...extraColors.slice(0, Math.max(0, totalCount - 4)), teal, red];
}

export function formatKeyLabel(code) {
  if (code === 'Space') return 'Space';
  if (code === 'ShiftLeft') return 'Shift';
  if (code === 'ShiftRight') return 'R Shift';
  if (code === 'ControlLeft') return 'L Ctrl';
  if (code === 'ControlRight') return 'R Ctrl';
  if (code === 'AltLeft') return 'L Alt';
  if (code === 'AltRight') return 'R Alt';
  if (code === 'Semicolon') return ';';
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Slash') return '/';
  return code.replace(/^Key|^Digit/, '');
}

export const MAX_SCORE = 100000000;

export function formatScore9(val) {
  const s = String(Math.max(0, Math.min(MAX_SCORE, Math.round(val)))).padStart(9, '0');
  return `${s.slice(0, 3)}'${s.slice(3, 6)}'${s.slice(6, 9)}`;
}

export function computeGrade(score9) {
  if (score9 >= 99000000) return { label: 'EX+', color: '#f5b8ff' };
  if (score9 >= 98000000) return { label: 'EX', color: '#c48aff' };
  if (score9 >= 95000000) return { label: 'AA', color: '#58e8ff' };
  if (score9 >= 92000000) return { label: 'A', color: '#70f4c4' };
  if (score9 >= 89000000) return { label: 'B', color: '#ffd166' };
  return { label: 'C', color: '#ff7088' };
}

export function loadConfig(validIds) {
  let cfg = structuredClone(DEFAULTS);
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (
      raw &&
      typeof raw.selectedId === 'string' &&
      validIds.has(raw.selectedId) &&
      Array.isArray(raw.windows) &&
      raw.windows.length &&
      raw.windows.every((w, idx) => Number.isFinite(w.end) && w.end > 0 && (!idx || w.end > raw.windows[idx - 1].end)) &&
      raw.keys?.length === 6
    ) {
      cfg = { ...cfg, ...raw };
    }
  } catch {
    // ignore corrupted storage
  }
  return cfg;
}

export function saveConfig(cfg) {
  if (cfg.earlyProtection !== null) {
    cfg.earlyProtection = Math.max(
      cfg.windows.at(-1).end + 1,
      Math.min(5000, Math.round(Number(cfg.earlyProtection) || 200))
    );
  }
  cfg.extraColors = Array.isArray(cfg.extraColors)
    ? cfg.extraColors.filter((c) => /^#[0-9a-f]{6}$/i.test(c))
    : [];
  const need = Math.max(0, cfg.windows.length - 3);
  while (cfg.extraColors.length < need) {
    const hue = Math.floor(Math.random() * 360);
    const hex = hslToHex(hue, 72, 66);
    if (!cfg.extraColors.includes(hex)) cfg.extraColors.push(hex);
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
  return buildJudgementColors(cfg.windows.length + 1, cfg.extraColors);
}

function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return (
    '#' +
    [f(0), f(8), f(4)]
      .map((x) => Math.round(255 * x).toString(16).padStart(2, '0'))
      .join('')
  );
}
