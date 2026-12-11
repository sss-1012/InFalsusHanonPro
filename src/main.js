import * as THREE from 'three';
import {
  DEFAULTS,
  PTT_TIERS,
  PTT_TIER_MAP,
  SPEED_SCALE,
  VIEW_PRESETS,
  computeGrade,
  formatKeyLabel,
  formatScore9,
  loadConfig,
  saveConfig
} from './config.js';
import {
  ALL_EXERCISES,
  CATEGORIES,
  EXERCISE_MAP,
  VALID_EXERCISE_IDS,
  buildChart
} from './patterns.js';
import { AudioEngine } from './audio.js';
import { CENTER_HALF_W, StageRenderer, WING_GAP } from './stage.js';
import { GameEngine } from './engine.js';
import { FINGERS } from './fingering.js';
import {
  ABILITY_AXES,
  computeOverallScore,
  exportProfileBackup,
  getAbilityRank,
  loadProfile,
  loadProfileFromIdb,
  parseProfileBackup,
  recordSessionAbility,
  renderRadarSvg,
  renderTrendSvg,
  resetProfile,
  saveProfile
} from './profile.js';

const $ = (sel) => document.querySelector(sel);

let cfg = loadConfig(VALID_EXERCISE_IDS);
let profile = loadProfile();
let judgementColors = saveConfig(cfg);
let activeCategory = cfg.activeCategory || 'all';
let activeTrendMetric = 'overall';
let searchQuery = '';
let listeningKeyLane = -1;
let activePreviewId = cfg.selectedId || ALL_EXERCISES[0].id;
let sessionRecorded = false;

const audio = new AudioEngine();
const stage = new StageRenderer($('#stage'));
const engine = new GameEngine(stage, audio, {
  onHud: renderHud,
  onHitPopup: spawnHitPopup,
  onResults: showResultsModal,
  onCountdown: (txt) => {
    $('#countdown').textContent = txt;
  },
  onPauseState: handlePauseState
});

// ==================== STAGE & LABELS ====================
function syncStageAndCamera() {
  stage.rebuildStage(cfg);
  stage.updateCamera(cfg, engine.mode);
  updateLaneLabels();
  $('#slope-value').textContent = `${cfg.slope}°`;
  $('#wingAngle-value').textContent = `${cfg.wingAngle}°`;
  $('#judgementZ-value').textContent = Number(cfg.judgementZ).toFixed(1);
  $('#farDistance-value').textContent = String(Math.round(cfg.farDistance));
  $('#approachCurve-value').textContent = Number(cfg.approachCurve ?? 0.50).toFixed(2);
}

function updateLaneLabels() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const lineZ = stage.getLineZ(cfg);
  const labelZ = lineZ - 0.62;

  const nodes = cfg.keys.map((code, i) => {
    const el = document.createElement('span');
    el.textContent = formatKeyLabel(code);
    const p = stage.projectLanePoint(i, i, labelZ, 0.06, cfg);
    const sx = (p.x + 1) * w * 0.5;
    const sy = (1 - p.y) * h * 0.5;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;

    // Align wing labels parallel to their slanted judgement bars like in-game!
    if (i === 0 || i === 5) {
      el.className = i === 0 ? 'wing-left' : 'wing-right';
      const rad = stage.getWingRad(cfg);
      const dir = i === 0 ? -1 : 1;
      const wingInnerX = CENTER_HALF_W + WING_GAP;
      const pA = new THREE.Vector3(
        dir * (wingInnerX + 0.25 * Math.cos(rad)),
        0.25 * Math.sin(rad) + 0.06,
        labelZ
      ).project(stage.camera);
      const pB = new THREE.Vector3(
        dir * (wingInnerX + 1.25 * Math.cos(rad)),
        1.25 * Math.sin(rad) + 0.06,
        labelZ
      ).project(stage.camera);
      const dx = (pB.x - pA.x) * w * 0.5 * dir;
      const dy = -(pB.y - pA.y) * h * 0.5 * dir;
      const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      el.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    }
    return el;
  });

  $('#lane-labels').replaceChildren(...nodes);
}

window.addEventListener('resize', () => {
  stage.updateCamera(cfg, engine.mode);
  updateLaneLabels();
});

// ==================== LIVE SETUP PREVIEW & BETA INVITE AUTH ====================
const BETA_API_BASE = 'https://infalsus-beta-invite-api.shufangt7693.workers.dev';
const BETA_AUTH_KEY = 'in-falsus-beta-auth-v2';
const BETA_UID_KEY = 'in-falsus-beta-uid-v1';
const sentSessionEvents = new Set();

function trackBetaEvent(eventPath, title, oncePerSession = false) {
  if (oncePerSession && sentSessionEvents.has(eventPath)) return;
  try {
    if (typeof window.goatcounter?.count === 'function') {
      window.goatcounter.count({
        path: eventPath,
        title: title || eventPath,
        event: true,
      });
      if (oncePerSession) sentSessionEvents.add(eventPath);
    }
  } catch {
    // ignore analytics errors
  }
}

function getOrCreateBetaUserId() {
  try {
    let uid = localStorage.getItem(BETA_UID_KEY);
    if (!uid || uid.length < 8) {
      uid =
        typeof crypto?.randomUUID === 'function'
          ? crypto.randomUUID()
          : `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(BETA_UID_KEY, uid);
    }
    return uid;
  } catch {
    return `u-ephemeral-${Date.now().toString(36)}`;
  }
}

function loadBetaAuth() {
  try {
    const raw = localStorage.getItem(BETA_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.betaToken === 'string' && parsed.betaToken.includes('.')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveBetaAuth(authObj) {
  try {
    if (!authObj) localStorage.removeItem(BETA_AUTH_KEY);
    else localStorage.setItem(BETA_AUTH_KEY, JSON.stringify(authObj));
  } catch {
    // ignore storage errors
  }
}

const isLocalPreviewHost =
  window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';

function isBetaUnlocked() {
  if (isLocalPreviewHost) return true;
  return Boolean(loadBetaAuth()?.betaToken);
}

function setLivePreview(exId) {
  const ex = EXERCISE_MAP[exId] || ALL_EXERCISES[0];
  const tier = PTT_TIER_MAP[ex.pttTier];
  activePreviewId = ex.id;
  engine.setPreview(ex.id, cfg.mirror, cfg.playMode || 'keyboard');

  const tierBadge = tier ? `${tier.name}${tier.stars} · ${ex.constant.toFixed(1)}` : ex.tag;
  $('#pb-tag').textContent = tierBadge;
  $('#pb-tag').style.borderColor = tier?.color || '';
  $('#pb-tag').style.color = tier?.color || '';
  $('#pb-name').textContent = `${ex.code} · ${ex.name}`;
  $('#pb-song').textContent = `${ex.song} (${ex.diff} · 安小璃 ${ex.constant.toFixed(1)} · ${ex.recBpm} BPM)`;
  $('#pb-desc').textContent = ex.desc;

  $('#di-tag').textContent = `${tier?.name ?? ''}${tier?.stars ?? ''} ${ex.constant.toFixed(1)}`;
  $('#di-tag').style.borderColor = tier?.color || '';
  $('#di-tag').style.color = tier?.color || '';
  $('#di-name').textContent = `${ex.code} · ${ex.name}`;
  $('#di-song').textContent = `来源谱面：${ex.song} (${ex.diff} · 安小璃定数 ${ex.constant.toFixed(1)} · ${ex.nps} NPS)`;
  $('#di-bpm').textContent = `原速 ${ex.recBpm} BPM`;
  $('#di-desc').textContent = ex.desc;
  $('#di-fingering').innerHTML = `<strong>指法建议：</strong>${ex.fingeringTip || '大小拇指管侧键，无/中/食三指统筹中区四轨。'}`;
}

function setError(msg = '') {
  $('#error').textContent = msg;
}

// ==================== TAB 1: PTT TIERS & REAL-CHART DRILLS ====================
function selectExercise(exId) {
  const ex = EXERCISE_MAP[exId] || ALL_EXERCISES[0];
  cfg.selectedId = ex.id;
  cfg.pttTier = ex.pttTier;
  cfg.repeat = DEFAULTS.repeat;
  cfg.bpm = ex.recBpm;
  setLivePreview(ex.id);
  setError();
  commitChartChange();
}

function renderPttTiers() {
  const activeTier = PTT_TIER_MAP[cfg.pttTier] || PTT_TIERS[0];
  $('#tier-desc').textContent = activeTier.desc;

  $('#ptt-tiers').replaceChildren(
    ...PTT_TIERS.map((tier) => {
      const count = ALL_EXERCISES.filter((ex) => ex.pttTier === tier.id).length;
      const btn = document.createElement('button');
      btn.className = `ptt-btn ptt-${tier.id}`;
      btn.classList.toggle('active', cfg.pttTier === tier.id);
      btn.style.setProperty('--tier-color', tier.color);
      btn.style.setProperty('--tier-accent', tier.accent);
      btn.innerHTML = `
        <div class="ptt-head">
          <span class="ptt-diamond"></span>
          <strong>${tier.name}</strong>
          ${tier.stars ? `<em class="ptt-stars">${tier.stars}</em>` : ''}
        </div>
        <span class="ptt-range">${tier.pttRange}</span>
        <small class="ptt-const">${tier.constRange} · ${count} 核心段</small>
      `;
      btn.onclick = () => {
        cfg.pttTier = tier.id;
        const candidates = getFilteredExercises();
        const cur = EXERCISE_MAP[cfg.selectedId];
        if (!cur || cur.pttTier !== tier.id) {
          const next = candidates[0] || ALL_EXERCISES.find((ex) => ex.pttTier === tier.id);
          if (next) {
            selectExercise(next.id, true);
            return;
          }
        }
        commitChartChange();
      };
      return btn;
    })
  );
}

function getFilteredExercises() {
  const q = searchQuery.trim().toLowerCase();
  return ALL_EXERCISES.filter((ex) => {
    if (!q && ex.pttTier !== cfg.pttTier) return false;
    if (activeCategory !== 'all' && ex.category !== activeCategory) return false;
    if (q) {
      const hay = `${ex.song} ${ex.name} ${ex.code} ${ex.diff} ${ex.constant.toFixed(1)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderCategories() {
  $('#cat-tabs').replaceChildren(
    ...CATEGORIES.map((c) => {
      const btn = document.createElement('button');
      btn.textContent = c.label;
      btn.classList.toggle('active', activeCategory === c.id);
      btn.onclick = () => {
        activeCategory = c.id;
        cfg.activeCategory = c.id;
        judgementColors = saveConfig(cfg);
        renderCategories();
        renderLibrary();
      };
      return btn;
    })
  );
}

function renderLibrary() {
  const filtered = getFilteredExercises();

  const practicedCount = filtered.filter((ex) => Boolean(profile.bestByDrill?.[ex.id])).length;
  $('#library-count').textContent = searchQuery.trim()
    ? `全档匹配 ${filtered.length} 项 · 已练 ${practicedCount}`
    : `${filtered.length} 项 · 已练 ${practicedCount}`;
  const grid = $('#library');

  grid.replaceChildren(
    ...filtered.map((ex) => {
      const best = profile.bestByDrill?.[ex.id];
      const btn = document.createElement('button');
      btn.className = `drill-card cat-${ex.category}${best ? ' is-practiced' : ''}`;
      btn.classList.toggle('selected', cfg.selectedId === ex.id);
      btn.title = `${ex.song} (${ex.diff} ${ex.constant.toFixed(1)}) — ${ex.desc}`;
      btn.innerHTML = `
        <div class="dc-top">
          <span class="dc-code">${ex.code}</span>
          ${best ? `<span class="dc-best">已练 ${best.acc.toFixed(1)}%</span>` : ''}
          <span class="dc-const">${ex.constant.toFixed(1)}</span>
        </div>
        <span class="dc-name">${ex.name}</span>
        <span class="dc-song">${ex.song} · ${ex.diff} · ${ex.recBpm} BPM</span>
      `;
      btn.onclick = () => selectExercise(ex.id, true);
      return btn;
    })
  );
}

function renderPlayRate() {
  const rates = [0.5, 0.75, 1.0, 1.25];
  $('#play-rate').replaceChildren(
    ...rates.map((r) => {
      const btn = document.createElement('button');
      btn.textContent = r === 1 ? '1.0× 原速' : `${r}×`;
      btn.classList.toggle('active', Math.abs((cfg.playRate || 1) - r) < 0.01);
      btn.onclick = () => {
        cfg.playRate = r;
        judgementColors = saveConfig(cfg);
        renderPlayRate();
        updateSummary();
      };
      return btn;
    })
  );
}

// ==================== TAB 2: ABILITY RADAR & GROWTH TREND ====================
function renderAbilityStats() {
  const overall = computeOverallScore(profile.scores);
  const rank = getAbilityRank(overall);

  $('#overall-score').textContent = overall.toFixed(1);
  const rankEl = $('#overall-rank');
  rankEl.textContent = rank.label;
  rankEl.style.color = rank.color;
  rankEl.style.borderColor = rank.color;
  rankEl.style.background = rank.bg;
  $('#total-sessions').textContent = `有效结算 ${profile.totalSessions} 次`;
  const totalPracticed = Object.keys(profile.bestByDrill || {}).length;
  if ($('#practiced-drills')) {
    $('#practiced-drills').textContent = `已练 ${totalPracticed} / ${ALL_EXERCISES.length} 配置`;
  }
  $('#trend-count').textContent = `${profile.history.length} 次记录`;

  renderRadarSvg($('#radar-chart'), profile.scores);

  $('#ability-list').replaceChildren(
    ...ABILITY_AXES.map((axis) => {
      const val = Number(profile.scores[axis.id] || 0);
      const r = getAbilityRank(val);
      const row = document.createElement('div');
      row.className = 'ab-row';
      row.innerHTML = `
        <span class="ab-name">${axis.label}</span>
        <div class="ab-bar"><i style="width:${Math.min(100, val)}%;background:${axis.color}"></i></div>
        <strong class="ab-val">${val.toFixed(1)}</strong>
        <span class="ab-rank" style="color:${r.color};border-color:${r.color};background:${r.bg}">${r.label}</span>
      `;
      return row;
    })
  );

  const metrics = [{ id: 'overall', label: '综合能力' }, ...ABILITY_AXES.map((a) => ({ id: a.id, label: a.label }))];
  $('#trend-tabs').replaceChildren(
    ...metrics.map((m) => {
      const btn = document.createElement('button');
      btn.textContent = m.label;
      btn.classList.toggle('active', activeTrendMetric === m.id);
      btn.onclick = () => {
        activeTrendMetric = m.id;
        renderAbilityStats();
      };
      return btn;
    })
  );

  renderTrendSvg($('#trend-chart'), profile.history, activeTrendMetric);
}

let clearConfirmArmed = false;
$('#clear-profile').onclick = () => {
  if (!clearConfirmArmed) {
    clearConfirmArmed = true;
    $('#clear-profile').textContent = '确认清空？';
    setTimeout(() => {
      clearConfirmArmed = false;
      if ($('#clear-profile')) $('#clear-profile').textContent = '清空记录';
    }, 3000);
    return;
  }
  clearConfirmArmed = false;
  $('#clear-profile').textContent = '清空记录';
  profile = resetProfile();
  renderAbilityStats();
  renderLibrary();
};

$('#export-profile').onclick = () => {
  const json = exportProfileBackup(profile, cfg);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `InFalsusHanonPro-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$('#import-profile').onclick = () => {
  $('#import-profile-file').value = '';
  $('#import-profile-file').click();
};

$('#import-profile-file').onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const restored = parseProfileBackup(text);
    profile = restored.profile;
    saveProfile(profile);
    if (restored.settings && restored.settings.selectedId && VALID_EXERCISE_IDS.has(restored.settings.selectedId)) {
      cfg = { ...structuredClone(DEFAULTS), ...restored.settings };
      activeCategory = cfg.activeCategory || 'all';
      judgementColors = saveConfig(cfg);
    }
    hydrateAllControls();
    setError('存档已成功导入并恢复！');
    setTimeout(() => setError(''), 3000);
  } catch (err) {
    setError(`导入存档失败：${err?.message || '文件格式不正确'}`);
  }
};

$('#drill-search').oninput = (e) => {
  searchQuery = e.target.value;
  renderLibrary();
};

function updateSummary() {
  const ex = EXERCISE_MAP[cfg.selectedId] || ALL_EXERCISES[0];
  cfg.repeat = DEFAULTS.repeat;
  cfg.bpm = ex.recBpm;

  const chart = buildChart(cfg);
  let small = 0;
  let wide = 0;
  let hold = 0;
  for (const n of chart.notes) {
    if (n.isHold) hold++;
    else if (n.isWide) wide++;
    else small++;
  }
  const rate = Number(cfg.playRate || 1);
  const effBpm = Math.round(cfg.bpm * rate);
  $('#repeat-display').textContent = `${cfg.repeat} 次`;
  $('#bpm-display').textContent =
    Math.abs(rate - 1) > 0.01 ? `${cfg.bpm} → ${effBpm} BPM` : `${cfg.bpm} BPM`;

  const skyCount = chart.skyNotes?.length || 0;
  const totalShown = chart.notes.length + skyCount;
  $('#note-count').textContent = `${totalShown.toLocaleString()} NOTES`;
  $('#breakdown-summary').textContent =
    cfg.playMode === 'full'
      ? `小单点 ${small} · 大单点 ${wide} · 长条 ${hold} · 天键 ${skyCount}`
      : `小单点 ${small} · 大单点 ${wide} · 长条 ${hold}`;
  const sec = Math.ceil(chart.end / 1000);
  $('#duration').textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  $('#start-meta').textContent = `${effBpm} BPM`;
  $('#start').disabled = !chart.notes.length;
  $('#speed-number').value = (cfg.speed / SPEED_SCALE).toFixed(2);
}

function commitChartChange() {
  judgementColors = saveConfig(cfg);
  renderPttTiers();
  renderLibrary();
  updateSummary();
}

// ==================== TAB 2: VIEW PRESETS ====================
function renderViewPresets() {
  $('#view-presets').replaceChildren(
    ...Object.entries(VIEW_PRESETS).map(([key, preset]) => {
      const btn = document.createElement('button');
      btn.textContent = preset.label;
      btn.classList.toggle('active', cfg.viewPreset === key);
      btn.onclick = () => {
        cfg.viewPreset = key;
        cfg.slope = preset.slope;
        cfg.wingAngle = preset.wingAngle;
        cfg.judgementZ = preset.judgementZ;
        cfg.farDistance = preset.farDistance;
        cfg.approachCurve = preset.approachCurve;
        $('#slope').value = cfg.slope;
        $('#wingAngle').value = cfg.wingAngle;
        $('#judgementZ').value = cfg.judgementZ;
        $('#farDistance').value = cfg.farDistance;
        $('#approachCurve').value = cfg.approachCurve;
        judgementColors = saveConfig(cfg);
        renderViewPresets();
        syncStageAndCamera();
        updateSummary();
      };
      return btn;
    })
  );
}

// ==================== TAB 3: JUDGEMENT AXIS ====================
function renderJudgementEditor() {
  judgementColors = saveConfig(cfg);
  const axis = $('#axis');
  const zoom = Number($('#zoom').value);
  axis.replaceChildren();

  let prev = 0;
  for (let i = 0; i < cfg.windows.length; i++) {
    const win = cfg.windows[i];
    const col = judgementColors[i % judgementColors.length];
    if (prev < zoom) {
      const seg = document.createElement('button');
      seg.className = 'axis-range';
      seg.style.cssText = `left:${(prev / zoom) * 100}%;width:${((Math.min(win.end, zoom) - prev) / zoom) * 100}%;--c:${col}`;
      seg.textContent = win.name;
      seg.title = `${prev}–${win.end} ms`;
      seg.onclick = () => $('#windows').children[i]?.querySelector('input')?.focus();
      axis.append(seg);
    }

    if (win.end <= zoom) {
      const pt = document.createElement('button');
      pt.className = 'axis-point';
      pt.style.left = `${(win.end / zoom) * 100}%`;
      pt.style.background = col;
      pt.style.color = col;
      pt.innerHTML = `<span>${win.end}</span>`;
      pt.onpointerdown = (e) => {
        e.preventDefault();
        pt.setPointerCapture(e.pointerId);
      };
      pt.onpointermove = (e) => {
        if (!pt.hasPointerCapture(e.pointerId)) return;
        const rect = axis.getBoundingClientRect();
        const ms = Math.round(((e.clientX - rect.left) / rect.width) * zoom);
        const minV = (cfg.windows[i - 1]?.end ?? 0) + 1;
        const maxV = (cfg.windows[i + 1]?.end ?? 2001) - 1;
        win.end = Math.max(minV, Math.min(maxV, ms));
        pt.style.left = `${(win.end / zoom) * 100}%`;
        pt.firstChild.textContent = win.end;
      };
      pt.onpointerup = () => {
        judgementColors = saveConfig(cfg);
        renderJudgementEditor();
        updateSummary();
      };
      axis.append(pt);
    }
    prev = win.end;
  }

  axis.insertAdjacentHTML(
    'beforeend',
    `<span class="axis-origin">0 ms</span><span class="axis-end">${zoom} ms → ∞</span>`
  );

  // Window rows
  $('#windows').replaceChildren(
    ...cfg.windows.map((win, idx) => {
      const row = document.createElement('div');
      row.className = 'window-row';

      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.setProperty('--c', judgementColors[idx % judgementColors.length]);

      const nameIn = document.createElement('input');
      nameIn.value = win.name;
      nameIn.maxLength = 20;
      nameIn.onchange = () => {
        win.name = nameIn.value.trim() || `LEVEL ${idx + 1}`;
        judgementColors = saveConfig(cfg);
        renderJudgementEditor();
      };

      const endIn = document.createElement('input');
      endIn.type = 'number';
      endIn.value = win.end;
      endIn.min = (cfg.windows[idx - 1]?.end ?? 0) + 1;
      endIn.max = (cfg.windows[idx + 1]?.end ?? 2001) - 1;
      endIn.onchange = () => {
        win.end = Math.max(
          Number(endIn.min),
          Math.min(Number(endIn.max), Math.round(Number(endIn.value) || Number(endIn.min)))
        );
        judgementColors = saveConfig(cfg);
        renderJudgementEditor();
        updateSummary();
      };

      const delBtn = document.createElement('button');
      delBtn.textContent = '×';
      delBtn.title = '删除端点';
      delBtn.disabled = cfg.windows.length === 1;
      delBtn.onclick = () => {
        cfg.windows.splice(idx, 1);
        judgementColors = saveConfig(cfg);
        renderJudgementEditor();
        updateSummary();
      };

      row.append(sw, nameIn, endIn, delBtn);
      return row;
    })
  );

  // Miss row
  const missRow = document.createElement('div');
  missRow.className = 'window-row miss-row';
  const missSw = document.createElement('span');
  missSw.className = 'swatch';
  missSw.style.setProperty('--c', judgementColors.at(-1));
  const missIn = document.createElement('input');
  missIn.value = cfg.missName;
  missIn.maxLength = 20;
  missIn.onchange = () => {
    cfg.missName = missIn.value.trim() || DEFAULTS.missName;
    judgementColors = saveConfig(cfg);
    renderJudgementEditor();
  };
  const missRange = document.createElement('span');
  missRange.className = 'miss-range';
  missRange.textContent = `>${cfg.windows.at(-1).end} ms`;
  missRow.append(missSw, missIn, missRange);
  $('#windows').append(missRow);

  const lastEnd = cfg.windows.at(-1).end;
  if (lastEnd < zoom) {
    const missSeg = document.createElement('button');
    missSeg.className = 'axis-range miss-axis';
    missSeg.style.cssText = `left:${(lastEnd / zoom) * 100}%;width:${((zoom - lastEnd) / zoom) * 100}%;--c:${judgementColors.at(-1)}`;
    missSeg.textContent = cfg.missName;
    missSeg.onclick = () => missIn.focus();
    axis.append(missSeg);
  }

  // Early protection marker
  const earlyOn = cfg.earlyProtection !== null;
  $('#early-enabled').checked = earlyOn;
  $('#early-point').disabled = !earlyOn;
  $('#early-point').min = lastEnd + 1;
  $('#early-point').value = earlyOn ? cfg.earlyProtection : Math.max(lastEnd + 1, 200);
  $('#early-summary').textContent = earlyOn
    ? `早于 −${cfg.earlyProtection} ms 忽略；−${cfg.earlyProtection} 至 −${lastEnd} ms 判 ${cfg.missName}；晚于 +${lastEnd} ms 自动 ${cfg.missName}。`
    : `关闭时，早于 −${lastEnd} ms 的按键将被忽略。`;

  if (earlyOn) {
    const ep = cfg.earlyProtection;
    if (lastEnd < zoom) {
      const reg = document.createElement('div');
      reg.className = 'early-miss-region';
      reg.style.left = `${(lastEnd / zoom) * 100}%`;
      reg.style.width = `${((Math.min(ep, zoom) - lastEnd) / zoom) * 100}%`;
      axis.append(reg);
    }
    if (ep <= zoom) {
      const pt = document.createElement('button');
      pt.className = 'axis-point protection-point';
      pt.style.left = `${(ep / zoom) * 100}%`;
      pt.innerHTML = `<span>x ${ep}</span>`;
      pt.onpointerdown = (e) => {
        e.preventDefault();
        pt.setPointerCapture(e.pointerId);
      };
      pt.onpointermove = (e) => {
        if (!pt.hasPointerCapture(e.pointerId)) return;
        const rect = axis.getBoundingClientRect();
        cfg.earlyProtection = Math.max(
          lastEnd + 1,
          Math.min(5000, Math.round(((e.clientX - rect.left) / rect.width) * zoom))
        );
        pt.style.left = `${(cfg.earlyProtection / zoom) * 100}%`;
        pt.firstChild.textContent = `x ${cfg.earlyProtection}`;
      };
      pt.onpointerup = () => {
        judgementColors = saveConfig(cfg);
        renderJudgementEditor();
      };
      axis.append(pt);
    }
  }
}

$('#early-enabled').onchange = (e) => {
  cfg.earlyProtection = e.target.checked
    ? Math.max(cfg.windows.at(-1).end + 1, Number($('#early-point').value) || 125)
    : null;
  judgementColors = saveConfig(cfg);
  renderJudgementEditor();
};
$('#early-point').onchange = () => {
  cfg.earlyProtection = Number($('#early-point').value);
  judgementColors = saveConfig(cfg);
  renderJudgementEditor();
};
$('#zoom').oninput = renderJudgementEditor;
$('#add-boundary').onclick = () => {
  const val = Math.round(Number($('#new-boundary').value));
  if (val < 1 || val > 2000 || cfg.windows.some((w) => w.end === val)) {
    return setError('端点需为 1–2000 ms 内不重复整数');
  }
  cfg.windows.push({ end: val, name: 'CUSTOM' });
  cfg.windows.sort((a, b) => a.end - b.end);
  judgementColors = saveConfig(cfg);
  setError();
  renderJudgementEditor();
  updateSummary();
};
$('#reset-judgements').onclick = () => {
  cfg.windows = structuredClone(DEFAULTS.windows);
  cfg.missName = DEFAULTS.missName;
  cfg.earlyProtection = DEFAULTS.earlyProtection;
  cfg.extraColors = [];
  cfg.offset = DEFAULTS.offset;
  cfg.wideJudgeMode = DEFAULTS.wideJudgeMode;
  $('#offset').value = cfg.offset;
  $('#wideJudgeMode').value = cfg.wideJudgeMode;
  $('#zoom').value = 200;
  judgementColors = saveConfig(cfg);
  setError();
  renderJudgementEditor();
  updateSummary();
};

// ==================== TAB 4: KEYBINDS & AUDIO ====================
function renderKeybinds() {
  const names = ['左翼 L1', '中轨 L2', '中轨 L3', '中轨 L4', '中轨 L5', '右翼 L6'];
  $('#bindings').replaceChildren(
    ...cfg.keys.map((code, idx) => {
      const btn = document.createElement('button');
      if (idx === 0) btn.classList.add('lane-left');
      if (idx === 5) btn.classList.add('lane-right');
      if (listeningKeyLane === idx) btn.classList.add('listening');
      btn.innerHTML = `<small>${names[idx]}</small><span>${listeningKeyLane === idx ? '按下新键…' : formatKeyLabel(code)}</span>`;
      btn.onclick = () => {
        listeningKeyLane = idx;
        renderKeybinds();
      };
      return btn;
    })
  );
  updateLaneLabels();
}

function syncAudioUi() {
  $('#volume-value').textContent = `${Math.round(cfg.volume * 100)}%`;
  for (const [id, enabled] of [
    ['musicVolume', cfg.sound],
    ['hitVolume', cfg.hitSound]
  ]) {
    const el = $('#' + id);
    el.disabled = !enabled;
    el.value = enabled ? cfg[id] : 0;
    $(`#${id}-value`).textContent = `${enabled ? Math.round(cfg[id] * 100) : 0}%`;
  }
  audio.syncGains(cfg);
}

function syncMouseSensUi() {
  const val = Math.max(0.3, Math.min(3.0, Number(cfg.mouseSensitivity) || 1.0));
  const txt = `${val.toFixed(2)}×`;
  const rangeEl = $('#mouseSensitivity');
  if (rangeEl) rangeEl.value = val;
  const outEl = $('#mouseSensitivity-value');
  if (outEl) outEl.textContent = txt;
  const hudVal = $('#hud-sens-val');
  if (hudVal) hudVal.textContent = txt;
  const hudGroup = $('#hud-sens-group');
  if (hudGroup) hudGroup.hidden = cfg.playMode !== 'full';
}

function shouldHideSkyCursor() {
  return Boolean(
    cfg.playMode === 'full' &&
      cfg.hideCursor &&
      !cfg.autoPlay &&
      (engine.mode === 'playing' || engine.mode === 'resuming')
  );
}

function requestSkyPointerLock() {
  if (!shouldHideSkyCursor()) return;
  const canvas = stage.renderer.domElement;
  if (document.pointerLockElement === canvas) return;
  try {
    const p = canvas.requestPointerLock?.();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    // ignore if browser requires direct user gesture
  }
}

function releaseSkyPointerLock() {
  try {
    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }
  } catch {
    // ignore
  }
}

function syncCursorMode(tryLock = false) {
  const hide = shouldHideSkyCursor();
  document.body.classList.toggle('hide-cursor', hide);
  if (hide) {
    if (tryLock) requestSkyPointerLock();
  } else {
    releaseSkyPointerLock();
  }
}

// ==================== WIRE ALL FORM CONTROLS ====================
function hydrateAllControls() {
  for (const id of ['slope', 'wingAngle', 'judgementZ', 'farDistance', 'approachCurve', 'offset', 'volume', 'musicVolume', 'hitVolume', 'mouseSensitivity']) {
    const el = $('#' + id);
    el.value = cfg[id];
    el.oninput = () => {
      if (!el.checkValidity()) return;
      cfg[id] = Number(el.value);
      judgementColors = saveConfig(cfg);
      updateSummary();
      if (['slope', 'wingAngle', 'judgementZ', 'farDistance', 'approachCurve'].includes(id)) {
        syncStageAndCamera();
      }
      if (['volume', 'musicVolume', 'hitVolume'].includes(id)) {
        syncAudioUi();
      }
      if (id === 'mouseSensitivity') {
        syncMouseSensUi();
      }
    };
    el.onchange = () => {
      if (!el.checkValidity() || el.value === '') el.value = cfg[id];
    };
  }
  syncMouseSensUi();

  for (const id of ['speed', 'speed-number']) {
    const el = $('#' + id);
    el.value = (cfg.speed / SPEED_SCALE).toFixed(2);
    el.oninput = () => {
      if (!el.value || !el.checkValidity()) return;
      cfg.speed = Number((Number(el.value) * SPEED_SCALE).toFixed(4));
      $('#speed').value = el.value;
      if (id === 'speed') $('#speed-number').value = Number(el.value).toFixed(2);
      judgementColors = saveConfig(cfg);
      updateSummary();
    };
    el.onchange = () => {
      el.value = (cfg.speed / SPEED_SCALE).toFixed(2);
      updateSummary();
    };
  }

  for (const id of ['sound', 'hitSound', 'metronome', 'showSideDecor', 'hitEffects', 'mirror', 'loopMode', 'showFingering', 'autoPlay', 'hideCursor']) {
    const el = $('#' + id);
    el.checked = Boolean(cfg[id]);
    el.onchange = () => {
      cfg[id] = el.checked;
      judgementColors = saveConfig(cfg);
      if (['sound', 'hitSound', 'metronome'].includes(id)) syncAudioUi();
      if (id === 'showSideDecor') syncStageAndCamera();
      if (id === 'mirror') setLivePreview(activePreviewId);
      if (id === 'hideCursor' || id === 'autoPlay') syncCursorMode(false);
      updateSummary();
    };
  }

  for (const id of ['wideJudgeMode', 'hitSoundType', 'transpose']) {
    const el = $('#' + id);
    el.value = cfg[id];
    el.onchange = () => {
      cfg[id] = el.value;
      judgementColors = saveConfig(cfg);
    };
  }

  $('#division').replaceChildren(
    ...[4, 8, 16, 32].map((d) => {
      const btn = document.createElement('button');
      btn.textContent = `1/${d}`;
      btn.classList.toggle('active', cfg.division === d);
      btn.onclick = () => {
        cfg.division = d;
        judgementColors = saveConfig(cfg);
        hydrateAllControls();
      };
      return btn;
    })
  );

  renderPttTiers();
  renderCategories();
  renderLibrary();
  renderPlayRate();
  renderAbilityStats();
  renderViewPresets();
  renderJudgementEditor();
  renderKeybinds();
  syncAudioUi();
  syncStageAndCamera();
  updateSummary();
  setLivePreview(cfg.selectedId);
}

document.querySelectorAll('[data-default]').forEach((btn) => {
  btn.onclick = () => {
    const k = btn.dataset.default;
    cfg[k] = DEFAULTS[k];
    if (k === 'speed') {
      $('#speed').value = (cfg.speed / SPEED_SCALE).toFixed(2);
      $('#speed-number').value = (cfg.speed / SPEED_SCALE).toFixed(2);
    } else {
      $('#' + k).value = cfg[k];
    }
    judgementColors = saveConfig(cfg);
    syncStageAndCamera();
    updateSummary();
  };
});

document.querySelectorAll('[data-tab]').forEach((tabBtn) => {
  tabBtn.onclick = () => {
    listeningKeyLane = -1;
    cfg.activeTab = tabBtn.dataset.tab;
    judgementColors = saveConfig(cfg);
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
    document.querySelectorAll('.tab-content').forEach((sec) => {
      sec.hidden = sec.id !== `tab-${tabBtn.dataset.tab}`;
    });
    setError();
  };
});

function restoreActiveTab() {
  const target = cfg.activeTab || 'chart';
  const btn = document.querySelector(`[data-tab="${target}"]`) || document.querySelector('[data-tab="chart"]');
  if (!btn) return;
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab-content').forEach((sec) => {
    sec.hidden = sec.id !== `tab-${btn.dataset.tab}`;
  });
}

$('#reset').onclick = () => {
  cfg = structuredClone(DEFAULTS);
  activeCategory = 'all';
  activePreviewId = cfg.selectedId;
  judgementColors = saveConfig(cfg);
  hydrateAllControls();
};

// ==================== HUD, POPUPS & MODAL ====================
function renderHud(snap) {
  const isEndless = Boolean(cfg.loopMode);
  $('#hud-score-title').textContent = isEndless ? 'HP · ENDLESS' : 'SCORE';
  $('#score').hidden = isEndless;
  $('#hp-wrap').hidden = !isEndless;

  if (isEndless) {
    const hp = Math.max(0, Math.min(100, Number(snap.hp ?? 100)));
    $('#hp-value').textContent = `${Math.round(hp)}%`;
    $('#hp-loop').textContent = `LOOP #${snap.cycle || 1}`;
    const fill = $('#hp-bar-fill');
    fill.style.width = `${hp}%`;
    fill.classList.toggle('hp-mid', hp <= 50 && hp > 25);
    fill.classList.toggle('hp-low', hp <= 25);
    $('#progress div').style.width = `${hp}%`;
  } else {
    $('#score').textContent = formatScore9(snap.score9);
    $('#progress div').style.width = `${snap.progress}%`;
  }

  $('#accuracy').textContent = `${snap.acc.toFixed(2)}%`;
  $('#hud-fast').textContent = String(snap.fastCount);
  $('#hud-late').textContent = String(snap.lateCount);
  $('#combo').innerHTML = snap.combo > 1 ? `${snap.combo}<small>COMBO</small>` : '';

  const flags = [];
  if (cfg.playMode === 'full') flags.push('FULL BETA');
  if (cfg.autoPlay) flags.push('AUTOPLAY');
  if (Math.abs((cfg.playRate || 1) - 1) > 0.01) flags.push(`${Number(cfg.playRate).toFixed(2)}×`);
  if (cfg.mirror) flags.push('MIRROR');
  if (cfg.loopMode) flags.push('LOOP');
  if (cfg.wideJudgeMode === 'all') flags.push('STRICT WIDE');
  $('#hud-flags').textContent = flags.join(' · ');

  if (snap.section) {
    $('#hud-tag').textContent = `${snap.section.pttLabel} · ${snap.section.constant.toFixed(1)}`;
    $('#current').textContent = `${snap.section.song} (${snap.section.diff}) · ${snap.section.name}`;
    $('#phase').textContent = `${snap.section.direction === 'up' ? '原谱段' : '镜像段'} · ${snap.section.repeat} / ${cfg.repeat} · ${snap.section.effectiveBpm ?? cfg.bpm} BPM`;
    $('#hud-speed').textContent = `SPEED ${(cfg.speed / SPEED_SCALE).toFixed(2)}`;
    $('#hand-tip').textContent = snap.section.fingeringTip || '';
  }

  // Sync live HUD controls
  const curRate = Number(cfg.playRate || 1);
  $('#hud-auto-btn')?.classList.toggle('active', Boolean(cfg.autoPlay));
  $('#hud-finger-btn')?.classList.toggle('active', Boolean(cfg.showFingering));
  if ($('#hud-rate-val')) $('#hud-rate-val').textContent = `${curRate.toFixed(2)}×`;
  document.querySelectorAll('[data-hud-rate]').forEach((b) => {
    b.classList.toggle('active', Math.abs(Number(b.dataset.hudRate) - curRate) < 0.01);
  });
  $('#hand-hud').hidden = !cfg.showFingering;
}

// ==================== 5-FINGER OVERLAY & HAND VISUALIZER ====================
const fingerPool = [];
function ensureFingerNode(idx) {
  let el = fingerPool[idx];
  if (!el) {
    el = document.createElement('span');
    el.className = 'finger-pill';
    $('#finger-layer').append(el);
    fingerPool[idx] = el;
  }
  return el;
}

function initHandHud() {
  const container = $('#hand-fingers');
  if (!container || container.children.length) return;
  container.replaceChildren(
    ...FINGERS.map((f) => {
      const el = document.createElement('div');
      el.className = `hand-finger hf-${f.id}`;
      el.style.setProperty('--fc', f.color);
      el.style.setProperty('--fbg', f.bg);
      el.innerHTML = `<strong>${f.short}</strong><small>${f.role}</small>`;
      return el;
    })
  );
}

function renderTeachingVisuals() {
  if ((engine.mode !== 'playing' && engine.mode !== 'paused') || !cfg.showFingering || !engine.chart) {
    for (const el of fingerPool) el.style.display = 'none';
    return;
  }

  initHandHud();
  const w = window.innerWidth;
  const h = window.innerHeight;
  const lineZ = stage.getLineZ(cfg);
  const farZ = -cfg.farDistance;
  const visibleFarZ = lineZ - (lineZ - farZ) * 0.72;
  const et = engine.time;

  let used = 0;
  for (const note of engine.chart.notes) {
    if (note.headJudged && !(note.isHold && note.state === 'holding')) continue;
    const headDt = (note.time - et) / 1000;
    const z = note.isHold && note.state === 'holding' ? lineZ : stage.timeToZ(headDt, cfg);
    if (z < visibleFarZ) break;
    if (z > lineZ + 0.6) continue;
    if (!note.fingerLabel) continue;

    const targetLane = note.targetLane ?? note.laneStart;
    const p = stage.projectLanePoint(targetLane, targetLane, z, 0.24, cfg);
    if (p.z >= 1) continue;

    const el = ensureFingerNode(used++);
    el.style.display = 'flex';
    el.style.left = `${(p.x + 1) * w * 0.5}px`;
    el.style.top = `${(1 - p.y) * h * 0.5}px`;
    el.style.setProperty('--fc', note.fingerColor);
    const scale = 0.78 + 0.32 * Math.max(0, Math.min(1, (z - visibleFarZ) / Math.max(1, lineZ - visibleFarZ)));
    el.style.transform = `translate(-50%, -100%) scale(${scale.toFixed(2)})`;
    el.textContent = note.fingerLabel;
    el.classList.toggle('is-holding', note.isHold && note.state === 'holding');
    if (used >= 32) break;
  }

  for (let i = used; i < fingerPool.length; i++) {
    fingerPool[i].style.display = 'none';
  }

  // Update 5-finger hand panel
  const fState = engine.getFingerVisualState();
  const nodes = $('#hand-fingers').children;
  for (let i = 0; i < 5; i++) {
    const node = nodes[i];
    if (!node) continue;
    node.classList.toggle('active', fState.active[i]);
    node.classList.toggle('holding', fState.holding[i]);
    node.classList.toggle('lead', fState.nextLead[i] && !fState.active[i]);
  }
}

function spawnHitPopup({ laneStart, laneEnd, label, color, errMs, isWide, isSky, skyX }) {
  const lineZ = stage.getLineZ(cfg);
  const p = isSky
    ? stage.projectSkyPoint(skyX ?? 0, lineZ - 0.6, 0.58)
    : stage.projectLanePoint(laneStart, laneEnd, lineZ - 2.35, 0.72, cfg);
  const el = document.createElement('div');
  el.className = `hit-text${isWide ? ' wide-hit' : ''}${isSky ? ' sky-hit' : ''}`;
  el.style.left = `${(p.x + 1) * window.innerWidth * 0.5}px`;
  el.style.top = `${(1 - p.y) * window.innerHeight * 0.5}px`;
  el.style.color = color;
  el.textContent = label;

  if (errMs !== null) {
    const sub = document.createElement('small');
    const rounded = Math.round(errMs);
    const dir = Math.abs(rounded) <= (cfg.windows[0]?.end ?? 25) ? '' : rounded < 0 ? 'FAST ' : 'LATE ';
    sub.textContent = `${dir}${rounded > 0 ? '+' : ''}${rounded}ms`;
    el.append(sub);
  }

  $('#effects').append(el);
  el.onanimationend = () => el.remove();
}

function handlePauseState(state) {
  if (state === 'paused') {
    $('#overlay').hidden = false;
    $('#overlay').classList.add('is-paused');
    $('#modal-tag').textContent = 'PAUSED · 轨道观察中';
    $('#modal-title').textContent = '已暂停';
    $('#results').replaceChildren();
    $('#resume').hidden = false;
    syncCursorMode(false);
  } else if (state === 'resuming') {
    $('#overlay').hidden = true;
    $('#overlay').classList.remove('is-paused');
    syncCursorMode(true);
  } else if (state === 'setup') {
    $('#setup').hidden = false;
    $('#hud').hidden = true;
    $('#overlay').hidden = true;
    $('#overlay').classList.remove('is-paused');
    $('#effects').replaceChildren();
    document.body.classList.remove('playing');
    syncCursorMode(false);
    updateLaneLabels();
  }
}

function showResultsModal(snap) {
  syncCursorMode(false);
  $('#overlay').hidden = false;
  $('#overlay').classList.remove('is-paused');
  $('#modal-tag').textContent = snap.hpDepleted ? 'TRACK LOST · ENDLESS' : 'SESSION COMPLETE';
  $('#modal-title').textContent = snap.hpDepleted ? '无尽模式 · 血量耗尽' : '练习结算分析';
  $('#resume').hidden = true;

  const grade = computeGrade(snap.score9);
  const meanErr = snap.errors.length
    ? `${(snap.errors.reduce((a, b) => a + b, 0) / snap.errors.length).toFixed(1)} ms`
    : '—';

  const fmtPct = (b) => (b.total ? `${((b.hit / b.total) * 100).toFixed(1)}% (${b.hit}/${b.total})` : '—');

  const container = $('#results');
  container.innerHTML = snap.loopMode
    ? `
      <div class="result-hero">
        <div class="result-score" style="color:#ff5e7e">LOOP #${snap.cycle || 1}</div>
        <div class="result-grade" style="color:#ff5e7e">HP 0%</div>
      </div>
    `
    : `
      <div class="result-hero">
        <div class="result-score">${formatScore9(snap.score9)}</div>
        <div class="result-grade" style="color:${grade.color}">${grade.label}</div>
      </div>
    `;

  const rows = [
    ['综合准确率', `${snap.acc.toFixed(2)}%`, null],
    ['最大连击 (MAX COMBO)', String(snap.maxCombo), null],
    ...cfg.windows.map((w, idx) => [w.name, String(snap.windowCounts[idx] ?? 0), judgementColors[idx % judgementColors.length]]),
    [cfg.missName, String(snap.windowCounts.at(-1) ?? 0), judgementColors.at(-1)],
    ['FAST / LATE 分布', `${snap.fastCount} / ${snap.lateCount}`, null],
    ['平均时机偏差', meanErr, null]
  ];

  for (const [k, v, col] of rows) {
    const row = document.createElement('div');
    row.className = 'result-row';
    if (col) row.style.color = col;
    row.innerHTML = `<span>${k}</span><strong>${v}</strong>`;
    container.append(row);
  }

  const sub = document.createElement('div');
  sub.className = 'result-subhead';
  sub.textContent = '分物件命中统计 (NOTE TYPE BREAKDOWN)';
  container.append(sub);

  const breakdownRows = [
    ['小键单点 (Small Tap)', snap.typeStats.smallTap],
    ['跨轨大单点 (Wide Tap)', snap.typeStats.wideTap],
    ['长条与宽长条 (Holds)', snap.typeStats.hold]
  ];
  if (cfg.playMode === 'full' && snap.typeStats.sky?.total > 0) {
    breakdownRows.push(['天空滑键 / 天空长条 (Sky)', snap.typeStats.sky]);
  }
  for (const [label, bucket] of breakdownRows) {
    const row = document.createElement('div');
    row.className = 'result-row';
    row.innerHTML = `<span>${label}</span><strong>${fmtPct(bucket)}</strong>`;
    container.append(row);
  }

  // Compute & save player ability growth (skip Autoplay demonstrations)
  const abSub = document.createElement('div');
  abSub.className = 'result-subhead';
  abSub.textContent = '能力评估与成长记录 (ABILITY RATING)';
  container.append(abSub);

  if (cfg.autoPlay) {
    const noteRow = document.createElement('div');
    noteRow.className = 'result-row';
    noteRow.innerHTML = `<span>自动打歌演示</span><strong style="color:var(--muted)">不计入能力评估</strong>`;
    container.append(noteRow);
  } else {
    sessionRecorded = true;
    const ex = EXERCISE_MAP[cfg.selectedId] || ALL_EXERCISES[0];
    const evalRes = recordSessionAbility(profile, { ex, snap, playRate: cfg.playRate });
    renderAbilityStats();
    renderLibrary();
    const deltaSign = evalRes.delta > 0 ? '+' : '';
    const deltaCol = evalRes.delta >= 0 ? '#64f5a8' : '#ff8a9b';
    const card = document.createElement('div');
    card.className = 'result-ability-card';
    card.innerHTML = `
      <div class="rac-row">
        <span>本次「${evalRes.primaryLabel}」表现</span>
        <strong>${evalRes.playPower.toFixed(1)}</strong>
      </div>
      <div class="rac-row">
        <span>${evalRes.primaryLabel} 能力更新</span>
        <strong>${evalRes.prevScore.toFixed(1)} → ${evalRes.nextScore.toFixed(1)} <em style="color:${deltaCol}">(${deltaSign}${evalRes.delta.toFixed(1)})</em></strong>
      </div>
      <div class="rac-row">
        <span>综合能力评级</span>
        <strong style="color:${evalRes.rank.color}">${evalRes.overall.toFixed(1)} · ${evalRes.rank.label}</strong>
      </div>
    `;
    container.append(card);
  }
}

function flushActiveSessionProgress() {
  saveConfig(cfg);
  if (sessionRecorded || cfg.autoPlay) {
    saveProfile(profile);
    return;
  }
  if (engine.mode === 'playing' || engine.mode === 'paused' || engine.mode === 'resuming') {
    const snap = engine.getHudSnapshot();
    // Save manual Endless Loop or partial session progress once >= 8 notes were judged
    if (snap && (snap.judged || 0) >= 8) {
      sessionRecorded = true;
      const ex = EXERCISE_MAP[cfg.selectedId] || ALL_EXERCISES[0];
      recordSessionAbility(profile, { ex, snap, playRate: cfg.playRate });
      renderAbilityStats();
      renderLibrary();
      return;
    }
  }
  saveProfile(profile);
}

async function startSession() {
  if (!cfg.selectedId || !EXERCISE_MAP[cfg.selectedId]) return setError('请先选择一个练习谱面');
  sessionRecorded = false;
  judgementColors = saveConfig(cfg);
  setError();
  try {
    await engine.start(cfg, judgementColors);
  } catch {
    return setError('无法初始化 Web Audio 音频，请点击页面后重试');
  }
  $('#setup').hidden = true;
  $('#overlay').hidden = true;
  $('#hud').hidden = false;
  $('#hand-hud').hidden = !cfg.showFingering;
  $('#effects').replaceChildren();
  initHandHud();
  document.body.classList.add('playing');
  updateLaneLabels();
  syncMouseSensUi();
  syncCursorMode(true);
  if (cfg.playMode === 'full' && isBetaUnlocked()) {
    trackBetaEvent('beta/unlocked-play', 'BETA 完整模式开局练习');
  }
}

$('#start').onclick = startSession;
$('#hud-auto-btn').onclick = () => {
  cfg.autoPlay = !cfg.autoPlay;
  $('#autoPlay').checked = cfg.autoPlay;
  judgementColors = saveConfig(cfg);
  syncCursorMode(true);
  renderHud(engine.getHudSnapshot());
};
$('#hud-sens-down')?.addEventListener('click', () => {
  cfg.mouseSensitivity = Math.max(0.3, Math.round(((Number(cfg.mouseSensitivity) || 1) - 0.1) * 100) / 100);
  judgementColors = saveConfig(cfg);
  syncMouseSensUi();
});
$('#hud-sens-up')?.addEventListener('click', () => {
  cfg.mouseSensitivity = Math.min(3.0, Math.round(((Number(cfg.mouseSensitivity) || 1) + 0.1) * 100) / 100);
  judgementColors = saveConfig(cfg);
  syncMouseSensUi();
});
$('#hud-finger-btn').onclick = () => {
  cfg.showFingering = !cfg.showFingering;
  $('#showFingering').checked = cfg.showFingering;
  judgementColors = saveConfig(cfg);
  renderHud(engine.getHudSnapshot());
};
function applyLivePlayRate(rate) {
  const clamped = Math.max(0.25, Math.min(1.5, Math.round(rate * 20) / 20));
  engine.setPlayRate(clamped, cfg);
  judgementColors = saveConfig(cfg);
  renderPlayRate();
}

$('#hud-rate-down').onclick = () => applyLivePlayRate((cfg.playRate || 1) - 0.05);
$('#hud-rate-up').onclick = () => applyLivePlayRate((cfg.playRate || 1) + 0.05);
document.querySelectorAll('[data-hud-rate]').forEach((btn) => {
  btn.onclick = () => applyLivePlayRate(Number(btn.dataset.hudRate));
});
$('#pause').onclick = () => engine.pause();
$('#resume').onclick = () => engine.resume();
$('#restart').onclick = startSession;
$('#back').onclick = () => {
  flushActiveSessionProgress();
  for (const el of fingerPool) el.style.display = 'none';
  engine.backToSetup(cfg);
};

window.addEventListener('pagehide', flushActiveSessionProgress);
window.addEventListener('beforeunload', flushActiveSessionProgress);
$('#fullscreen').onclick = () => {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.documentElement.requestFullscreen().catch(() => setError('当前浏览器不支持全屏'));
  }
};

// ==================== KEYBOARD & POINTER INPUT ====================
window.addEventListener('keydown', (e) => {
  if (listeningKeyLane >= 0) {
    e.preventDefault();
    if (e.code === 'Escape') {
      listeningKeyLane = -1;
      renderKeybinds();
      return;
    }
    if (['Tab', 'MetaLeft', 'MetaRight'].includes(e.code) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (cfg.keys.includes(e.code) && cfg.keys[listeningKeyLane] !== e.code) {
      return setError('该按键已分配给其他轨道');
    }
    cfg.keys[listeningKeyLane] = e.code;
    listeningKeyLane = -1;
    setError();
    judgementColors = saveConfig(cfg);
    renderKeybinds();
    return;
  }

  if (e.code === 'Escape') {
    e.preventDefault();
    if (e.repeat) return;
    if (engine.mode === 'playing' || engine.mode === 'resuming') engine.pause();
    else if (engine.mode === 'paused') engine.resume();
    return;
  }

  const isTypingTarget =
    e.target &&
    (e.target.matches('textarea, select') ||
      (e.target.matches('input') && !['checkbox', 'radio', 'range', 'button'].includes(e.target.type)));

  if (isTypingTarget) return;

  // Enter / NumpadEnter: start in setup, restart in results, resume in pause
  if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!cfg.keys.includes(e.code)) {
      if (engine.mode === 'setup' || engine.mode === 'results') {
        e.preventDefault();
        if (!e.repeat) startSession();
        return;
      }
      if (engine.mode === 'paused') {
        e.preventDefault();
        if (!e.repeat) engine.resume();
        return;
      }
    }
  }

  // R: quick restart while playing, paused, resuming, or on results (unless bound as a lane key or Ctrl+R refresh)
  if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && !e.altKey && !cfg.keys.includes('KeyR')) {
    if (engine.mode === 'playing' || engine.mode === 'paused' || engine.mode === 'resuming' || engine.mode === 'results') {
      e.preventDefault();
      if (!e.repeat) startSession();
      return;
    }
  }

  const lane = cfg.keys.indexOf(e.code);
  if (lane < 0) return;
  e.preventDefault();
  if (e.repeat || engine.pressedKeys.has(e.code)) return;
  engine.pressedKeys.add(e.code);
  engine.handleLaneDown(lane, cfg);
});

window.addEventListener('keyup', (e) => {
  engine.pressedKeys.delete(e.code);
  const lane = cfg.keys.indexOf(e.code);
  if (lane >= 0) engine.handleLaneUp(lane);
});

window.addEventListener('blur', () => {
  engine.pressedKeys.clear();
  engine.pressedLanes.fill(false);
  if (engine.mode === 'playing' || engine.mode === 'resuming') engine.pause();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && (engine.mode === 'playing' || engine.mode === 'resuming')) engine.pause();
});

// Touch / Pointer lane input with proper hold release tracking
const raycaster = new THREE.Raycaster();
const activePointers = new Map(); // pointerId -> lane

stage.renderer.domElement.addEventListener('pointerdown', (e) => {
  if (engine.mode !== 'playing') return;
  // In Full Mode with desktop mouse, clicking the stage re-engages Pointer Lock for sky tracking
  if (cfg.playMode === 'full' && e.pointerType === 'mouse') {
    if (shouldHideSkyCursor() && document.pointerLockElement !== stage.renderer.domElement) {
      requestSkyPointerLock();
    }
    return;
  }
  const ndc = new THREE.Vector2(
    (e.clientX / window.innerWidth) * 2 - 1,
    1 - (e.clientY / window.innerHeight) * 2
  );
  raycaster.setFromCamera(ndc, stage.camera);
  const hits = raycaster.intersectObjects(stage.hitTargets);
  let lane = -1;
  if (hits.length) {
    lane = stage.hitTargets.indexOf(hits[0].object);
  } else {
    let bestDist = Infinity;
    const lineZ = stage.getLineZ(cfg);
    for (let i = 0; i < 6; i++) {
      const p = stage.projectLanePoint(i, i, lineZ, 0.05, cfg);
      const sx = (p.x + 1) * window.innerWidth * 0.5;
      const d = Math.abs(e.clientX - sx);
      if (d < bestDist) {
        bestDist = d;
        lane = i;
      }
    }
  }
  if (lane >= 0) {
    activePointers.set(e.pointerId, lane);
    engine.handleLaneDown(lane, cfg);
  }
});

function releasePointer(e) {
  const lane = activePointers.get(e.pointerId);
  if (lane === undefined) return;
  activePointers.delete(e.pointerId);
  // Only release lane if no other pointer or keyboard key is holding it
  const stillHeld = [...activePointers.values()].includes(lane) || engine.pressedKeys.has(cfg.keys[lane]);
  if (!stillHeld) engine.handleLaneUp(lane);
}
window.addEventListener('pointerup', releasePointer);
window.addEventListener('pointercancel', releasePointer);

// Mouse horizontal tracking for Full Mode BETA Sky Slider & Sky Hold
// Supports BOTH Pointer Lock relative movementX (no screen-edge limit) and standard absolute pointermove!
window.addEventListener('pointermove', (e) => {
  if (cfg.playMode !== 'full') return;
  if (engine.mode === 'playing' && cfg.autoPlay) return;
  const sens = Math.max(0.3, Math.min(3.0, Number(cfg.mouseSensitivity) || 1.0));
  if (document.pointerLockElement === stage.renderer.domElement) {
    const scalePx = Math.max(320, window.innerWidth * 0.42);
    const deltaNorm = (e.movementX / scalePx) * sens;
    engine.setSkyCursor(engine.skyCursorX + deltaNorm);
    return;
  }
  const w = Math.max(1, window.innerWidth);
  const normX = ((e.clientX / w) - 0.5) * 2.5 * sens;
  engine.setSkyCursor(normX);
});

// If user presses Esc to exit Pointer Lock during active Full Mode play, also pause cleanly
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === stage.renderer.domElement;
  if (!locked && engine.mode === 'playing' && shouldHideSkyCursor()) {
    // Keep cursor hidden via CSS until paused or click to re-lock
    document.body.classList.toggle('hide-cursor', shouldHideSkyCursor());
  }
});

// ==================== MODE SWITCHER & BETA INVITE GATE ====================
async function copyTextWithFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}

function buildBetaShareText(inviteKey) {
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const inviteUrl = `${baseUrl}?invite=${encodeURIComponent(inviteKey)}`;
  return `送你一枚《In Falsus 哈农 Pro》完整模式 BETA 专属邀请码（一人一码）：${inviteKey} ，点开链接直接兑换解锁天空滑键+长条训练：${inviteUrl} （作者 B 站：https://space.bilibili.com/510685430 ）`;
}

function syncModeUi() {
  if (cfg.playMode === 'full' && !isBetaUnlocked()) {
    cfg.playMode = 'keyboard';
    saveConfig(cfg);
  }
  const isFull = cfg.playMode === 'full';
  $('#mode-keyboard')?.classList.toggle('active', !isFull);
  $('#mode-full')?.classList.toggle('active', isFull);

  const auth = loadBetaAuth();
  const inviteBar = $('#beta-invite-bar');
  if (inviteBar) {
    const showBar = Boolean(isFull && auth?.myInviteKey);
    inviteBar.hidden = !showBar;
    if (showBar) {
      $('#beta-my-key').textContent = auth.myInviteKey;
    }
  }

  const caption = document.querySelector('.scene-caption');
  if (caption) {
    caption.innerHTML = isFull
      ? '<span>IN FALSUS // FULL MODE (BETA) · FLOOR + WING + SKY</span><span>6K KEYBOARD + MOUSE SKY SLIDER &amp; HOLD</span>'
      : '<span>IN FALSUS // KEYBOARD MODE · FLOOR + WING + WIDE</span><span>LEFT HAND 6K · SHIFT / A S D F / SPACE</span>';
  }
}

function applyPlayMode(nextMode) {
  cfg.playMode = nextMode === 'full' ? 'full' : 'keyboard';
  judgementColors = saveConfig(cfg);
  syncModeUi();
  syncStageAndCamera();
  setLivePreview(activePreviewId);
  updateSummary();
}

function mapRedeemError(code) {
  switch (code) {
    case 'KEY_NOT_FOUND':
      return '邀请码不存在，请检查是否复制完整（含 BETA- 前缀与短横线）';
    case 'KEY_ALREADY_USED':
      return '该邀请码已被使用（一人一码，每个邀请码仅可兑换一次）';
    case 'SELF_INVITE_FORBIDDEN':
      return '不能兑换自己的专属邀请码，请分享给好友使用';
    case 'USER_ALREADY_BETA':
      return '当前浏览器已拥有 BETA 资格，无需重复兑换';
    case 'INVALID_KEY_FORMAT':
      return '请输入有效的邀请码格式（例如 BETA-XXXXX-XXXXX-XXXXX-XXXXX）';
    default:
      return `兑换未成功（${code || 'UNKNOWN'}），请稍后重试`;
  }
}

async function verifySavedBetaTokenInBackground() {
  const auth = loadBetaAuth();
  if (!auth?.betaToken) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${BETA_API_BASE}/api/status`, {
      headers: { Authorization: `Bearer ${auth.betaToken}` },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) {
      saveBetaAuth(null);
      if (cfg.playMode === 'full') {
        applyPlayMode('keyboard');
      } else {
        syncModeUi();
      }
    }
  } catch {
    // Offline or transient network issue: keep local unlock intact
  }
}

function initModeAndBetaGate() {
  const betaModal = $('#beta-modal');
  const redeemPanel = $('#beta-redeem-panel');
  const successPanel = $('#beta-success-panel');
  const keyInput = $('#beta-key-input');
  const redeemBtn = $('#beta-redeem-btn');
  const redeemMsg = $('#beta-redeem-msg');
  const newKeyCode = $('#beta-new-key-code');

  const openBetaModal = (prefillKey = '') => {
    if (!betaModal) return;
    redeemPanel.hidden = false;
    successPanel.hidden = true;
    redeemMsg.textContent = '';
    redeemMsg.classList.remove('ok');
    if (prefillKey) keyInput.value = prefillKey.trim().toUpperCase();
    betaModal.hidden = false;
    setTimeout(() => keyInput?.focus(), 60);
  };

  $('#mode-keyboard').onclick = () => applyPlayMode('keyboard');
  $('#mode-full').onclick = () => {
    if (isBetaUnlocked()) {
      trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入完整模式', true);
      applyPlayMode('full');
    } else {
      trackBetaEvent('beta/click-mode-locked', '点击完整模式 BETA（未解锁弹窗）');
      openBetaModal();
    }
  };

  $('#beta-bili-link')?.addEventListener('click', () => {
    trackBetaEvent('beta/click-bili-dm', '点击关注作者 B 站私信领码');
  });

  $('#beta-cancel').onclick = () => {
    if (betaModal) betaModal.hidden = true;
  };

  const submitRedeem = async () => {
    const inviteKey = (keyInput.value || '').trim().toUpperCase();
    if (!inviteKey || inviteKey.length < 8) {
      redeemMsg.classList.remove('ok');
      redeemMsg.textContent = mapRedeemError('INVALID_KEY_FORMAT');
      return;
    }

    redeemBtn.disabled = true;
    redeemBtn.textContent = '验证中…';
    redeemMsg.classList.remove('ok');
    redeemMsg.textContent = '';

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 14000);
      const res = await fetch(`${BETA_API_BASE}/api/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteKey, userId: getOrCreateBetaUserId() }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        redeemMsg.textContent = mapRedeemError(data.error || `HTTP_${res.status}`);
        return;
      }

      saveBetaAuth({
        userId: data.userId,
        betaToken: data.betaToken,
        myInviteKey: data.newInviteKey,
        unlockedAt: Date.now(),
      });
      trackBetaEvent('beta/redeem-success', 'BETA 邀请码兑换成功解锁');

      newKeyCode.textContent = data.newInviteKey || '';
      redeemPanel.hidden = true;
      successPanel.hidden = false;
      syncModeUi();
    } catch {
      redeemMsg.textContent =
        '连接邀请服务器失败（国内直连环境可能需要开启网络加速后重试，也可前往作者 B 站私信反馈）';
    } finally {
      redeemBtn.disabled = false;
      redeemBtn.textContent = '兑换解锁';
    }
  };

  redeemBtn.onclick = submitRedeem;
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitRedeem();
    }
  });

  $('#beta-copy-new-key').onclick = async () => {
    const k = newKeyCode.textContent.trim();
    if (!k) return;
    await copyTextWithFallback(buildBetaShareText(k));
    const btn = $('#beta-copy-new-key');
    btn.textContent = '已复制 ✓';
    setTimeout(() => (btn.textContent = '复制分享文案'), 1800);
  };

  $('#beta-copy-my-key').onclick = async () => {
    const auth = loadBetaAuth();
    if (!auth?.myInviteKey) return;
    await copyTextWithFallback(buildBetaShareText(auth.myInviteKey));
    const btn = $('#beta-copy-my-key');
    btn.textContent = '已复制 ✓';
    setTimeout(() => (btn.textContent = '复制分享'), 1800);
  };

  $('#beta-enter-full').onclick = () => {
    if (betaModal) betaModal.hidden = true;
    trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入完整模式', true);
    applyPlayMode('full');
  };

  // Auto-open modal with pre-filled key if visitor arrived via ?invite=BETA-...
  const urlInvite = new URLSearchParams(window.location.search).get('invite');
  if (urlInvite && !isBetaUnlocked()) {
    trackBetaEvent('beta/arrive-invite-link', '通过好友邀请链接打开页面', true);
    openBetaModal(urlInvite);
  }

  syncModeUi();
  if (isBetaUnlocked() && cfg.playMode === 'full') {
    // Wait briefly for async GoatCounter script to finish loading before recording unlocked visit
    setTimeout(() => trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入完整模式', true), 1500);
  }
  verifySavedBetaTokenInBackground();
}

// ==================== MAIN LOOP ====================
initModeAndBetaGate();
hydrateAllControls();
restoreActiveTab();

// Show desktop recommendation modal when opened on mobile devices
function initMobileNotice() {
  const modal = $('#mobile-notice');
  if (!modal) return;
  const dismissKey = 'in-falsus-mobile-notice-dismissed';
  const ua = navigator.userAgent || '';
  const isUaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
  const isCoarseSmall =
    Boolean(window.matchMedia?.('(pointer: coarse)').matches) &&
    Math.min(window.innerWidth, window.innerHeight) <= 900;

  if ((isUaMobile || isCoarseSmall) && !sessionStorage.getItem(dismissKey)) {
    modal.hidden = false;
  }

  $('#mobile-continue').onclick = () => {
    sessionStorage.setItem(dismissKey, '1');
    modal.hidden = true;
  };

  $('#mobile-copy-link').onclick = async () => {
    const btn = $('#mobile-copy-link');
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '已复制链接，快发到电脑打开 ✓';
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      btn.textContent = '已复制链接，快发到电脑打开 ✓';
    }
    setTimeout(() => {
      if (btn) btn.textContent = '复制链接到电脑打开';
    }, 2500);
  };
}
initMobileNotice();

// Restore from IndexedDB backup if localStorage was cleared or behind
loadProfileFromIdb().then((idbProfile) => {
  if (!idbProfile) return;
  const localSessions = profile.totalSessions || 0;
  const idbSessions = idbProfile.totalSessions || 0;
  const localDrills = Object.keys(profile.bestByDrill || {}).length;
  const idbDrills = Object.keys(idbProfile.bestByDrill || {}).length;
  if (idbSessions > localSessions || idbDrills > localDrills) {
    profile = idbProfile;
    saveProfile(profile);
    renderAbilityStats();
    renderLibrary();
  } else if (localSessions > 0) {
    saveProfile(profile);
  }
});

let lastPerf = performance.now();
function loop(now) {
  const dtSec = Math.min(0.05, Math.max(0.001, (now - lastPerf) / 1000));
  lastPerf = now;
  engine.tick(dtSec, cfg);
  renderTeachingVisuals();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
