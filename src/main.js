import * as THREE from 'three';
import {
  BG_PRESETS,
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
import {
  buildCustomPreviewEvents,
  deleteCustomPackageFromIdb,
  formatTimeMs,
  importCommunityFiles,
  loadAllCustomPackagesFromIdb,
  loadCustomBgFromIdb,
  saveCustomBgToIdb,
  saveCustomPackageToIdb
} from './customChart.js';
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
let customPkg = null;
let savedCustomPkgs = [];
let customDiffIdx = 0;
let customStartSongMs = 0;
let customAudioDurationMs = 0;
let isScrubbing = false;
let userBgUpload = null; // { url, name }

function isSkyActive() {
  return cfg.playMode === 'full' || (cfg.playMode === 'custom' && cfg.customEnableSky !== false);
}

function getActiveCustomDiff() {
  return customPkg?.difficulties?.[customDiffIdx] || null;
}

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
const pendingAnalyticsQueue = [];
let analyticsFlushTimer = null;

function flushAnalyticsQueue() {
  if (typeof window.goatcounter?.count !== 'function') return false;
  while (pendingAnalyticsQueue.length) {
    const item = pendingAnalyticsQueue.shift();
    try {
      window.goatcounter.count({
        path: item.path,
        title: item.title,
        event: true,
      });
    } catch {
      // ignore analytics errors
    }
  }
  if (analyticsFlushTimer) {
    clearInterval(analyticsFlushTimer);
    analyticsFlushTimer = null;
  }
  return true;
}

function scheduleAnalyticsFlush() {
  if (analyticsFlushTimer) return;
  let tries = 0;
  analyticsFlushTimer = setInterval(() => {
    tries += 1;
    if (flushAnalyticsQueue() || tries >= 60) {
      clearInterval(analyticsFlushTimer);
      analyticsFlushTimer = null;
    }
  }, 250);
}

window.addEventListener('load', () => flushAnalyticsQueue());

function trackBetaEvent(eventPath, title, oncePerSession = false) {
  if (isLocalPreviewHost) return;
  if (oncePerSession && sentSessionEvents.has(eventPath)) return;
  if (oncePerSession) sentSessionEvents.add(eventPath);
  try {
    if (typeof window.goatcounter?.count === 'function') {
      window.goatcounter.count({
        path: eventPath,
        title: title || eventPath,
        event: true,
      });
    } else {
      pendingAnalyticsQueue.push({ path: eventPath, title: title || eventPath });
      scheduleAnalyticsFlush();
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
  if (cfg.playMode === 'custom') {
    const diff = getActiveCustomDiff();
    const rate = Number(cfg.playRate || 1);
    if (!diff) {
      $('#note-count').textContent = '0 NOTES';
      $('#breakdown-summary').textContent = '请先导入社区自制谱（.falsum / .zip / .spc / .json）';
      $('#duration').textContent = '0:00';
      $('#start-meta').textContent = '待导入';
      $('#start').disabled = true;
      $('#speed-number').value = (cfg.speed / SPEED_SCALE).toFixed(2);
      return;
    }
    const st = diff.parsedChart.stats;
    const skyShown = cfg.customEnableSky !== false ? st.skyCount : 0;
    const totalShown = st.groundCount + skyShown;
    const effBpm = Math.round(diff.parsedChart.bpm * rate);
    const durMs = Math.max(diff.parsedChart.durationMs, customAudioDurationMs || 0);
    $('#note-count').textContent = `${totalShown.toLocaleString()} NOTES`;
    $('#breakdown-summary').textContent =
      cfg.customEnableSky !== false
        ? `小单点 ${st.smallTap} · 大单点 ${st.wideTap} · 长条 ${st.hold} · 天键 ${skyShown}`
        : `小单点 ${st.smallTap} · 大单点 ${st.wideTap} · 长条 ${st.hold}`;
    $('#duration').textContent = formatTimeMs(durMs / rate);
    $('#start-meta').textContent = customStartSongMs > 0 ? `从 ${formatTimeMs(customStartSongMs)} 开打` : `${effBpm} BPM`;
    $('#start').disabled = totalShown <= 0;
    $('#speed-number').value = (cfg.speed / SPEED_SCALE).toFixed(2);
    return;
  }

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
  if (hudGroup) hudGroup.hidden = !isSkyActive();
}

function shouldHideSkyCursor() {
  return Boolean(
    isSkyActive() &&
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
  for (const id of ['slope', 'wingAngle', 'judgementZ', 'farDistance', 'approachCurve', 'bgDim', 'bgBlur', 'offset', 'volume', 'musicVolume', 'hitVolume', 'mouseSensitivity']) {
    const el = $('#' + id);
    if (!el) continue;
    el.value = cfg[id];
    el.oninput = () => {
      if (!el.checkValidity()) return;
      cfg[id] = Number(el.value);
      judgementColors = saveConfig(cfg);
      updateSummary();
      if (['slope', 'wingAngle', 'judgementZ', 'farDistance', 'approachCurve'].includes(id)) {
        syncStageAndCamera();
      }
      if (id === 'bgDim' || id === 'bgBlur') {
        applyBackground();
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
      if (id === 'mirror') {
        if (cfg.playMode === 'custom') syncCustomPreview();
        else setLivePreview(activePreviewId);
      }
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
  renderBgPresets();
  applyBackground();
  renderJudgementEditor();
  renderKeybinds();
  syncAudioUi();
  syncStageAndCamera();
  updateSummary();
  if (cfg.playMode === 'custom') {
    updateCustomPreviewBadge();
    syncCustomPreview();
  } else {
    setLivePreview(cfg.selectedId);
  }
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
    if (k === 'bgDim' || k === 'bgBlur') applyBackground();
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
  if (cfg.playMode === 'custom') flags.push('IMPORT BETA');
  if (cfg.autoPlay) flags.push('AUTOPLAY');
  if (Math.abs((cfg.playRate || 1) - 1) > 0.01) flags.push(`${Number(cfg.playRate).toFixed(2)}×`);
  if (cfg.mirror) flags.push('MIRROR');
  if (cfg.loopMode) flags.push('LOOP');
  if (cfg.wideJudgeMode === 'all') flags.push('STRICT WIDE');
  $('#hud-flags').textContent = flags.join(' · ');

  if (snap.section) {
    if (snap.isCustom) {
      $('#hud-tag').textContent = `${snap.section.pttLabel}${snap.section.lvLabel ? ` · LV ${snap.section.lvLabel}` : ''}`;
      $('#current').textContent = `${snap.section.song}`;
      $('#phase').textContent = `谱师 ${snap.section.name} · ${snap.section.effectiveBpm} BPM`;
    } else {
      $('#hud-tag').textContent = `${snap.section.pttLabel} · ${snap.section.constant.toFixed(1)}`;
      $('#current').textContent = `${snap.section.song} (${snap.section.diff}) · ${snap.section.name}`;
      $('#phase').textContent = `${snap.section.direction === 'up' ? '原谱段' : '镜像段'} · ${snap.section.repeat} / ${cfg.repeat} · ${snap.section.effectiveBpm ?? cfg.bpm} BPM`;
    }
    $('#hud-speed').textContent = `SPEED ${(cfg.speed / SPEED_SCALE).toFixed(2)}`;
    $('#hand-tip').textContent = snap.section.fingeringTip || '';
  }

  // Custom chart interactive progress scrubber
  const scrubber = $('#custom-scrubber');
  const staticProg = $('#progress');
  if (scrubber) {
    scrubber.hidden = !snap.isCustom;
    if (staticProg) staticProg.hidden = Boolean(snap.isCustom);
    if (snap.isCustom) {
      const dur = Math.max(1, snap.songDurationMs || 1);
      const cur = Math.max(0, Math.min(dur, snap.songTimeMs || 0));
      if (!isScrubbing) {
        const pct = (cur / dur) * 100;
        $('#scrub-cur-time').textContent = formatTimeMs(cur);
        $('#scrub-total-time').textContent = formatTimeMs(dur);
        $('#scrub-fill').style.width = `${pct}%`;
        $('#scrub-thumb').style.left = `${pct}%`;
        $('#scrub-track')?.setAttribute('aria-valuenow', String(Math.round(pct)));
      }
      const ab = snap.abLoop || { a: null, b: null };
      const abEl = $('#scrub-ab-range');
      const hasA = ab.a !== null;
      const hasB = ab.b !== null && ab.b > (ab.a ?? 0);
      $('#scrub-set-a')?.classList.toggle('active', hasA);
      $('#scrub-set-b')?.classList.toggle('active', hasB);
      if ($('#scrub-clear-ab')) $('#scrub-clear-ab').hidden = !(hasA || hasB);
      if (abEl) {
        if (hasA && hasB) {
          const leftPct = (ab.a / dur) * 100;
          const widthPct = Math.max(0.5, ((ab.b - ab.a) / dur) * 100);
          abEl.style.left = `${leftPct}%`;
          abEl.style.width = `${widthPct}%`;
          abEl.hidden = false;
        } else {
          abEl.hidden = true;
        }
      }
    }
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
  if (isSkyActive() && snap.typeStats.sky?.total > 0) {
    breakdownRows.push(['天空滑键 / 天空长条 (Sky)', snap.typeStats.sky]);
  }
  for (const [label, bucket] of breakdownRows) {
    const row = document.createElement('div');
    row.className = 'result-row';
    row.innerHTML = `<span>${label}</span><strong>${fmtPct(bucket)}</strong>`;
    container.append(row);
  }

  // Compute & save player ability growth (skip Autoplay & Custom Charts)
  const abSub = document.createElement('div');
  abSub.className = 'result-subhead';
  abSub.textContent = '能力评估与成长记录 (ABILITY RATING)';
  container.append(abSub);

  if (cfg.autoPlay || snap.isCustom) {
    const noteRow = document.createElement('div');
    noteRow.className = 'result-row';
    noteRow.innerHTML = snap.isCustom
      ? `<span>社区自制谱练习</span><strong style="color:var(--muted)">不计入内置定数能力评估</strong>`
      : `<span>自动打歌演示</span><strong style="color:var(--muted)">不计入能力评估</strong>`;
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
  if (sessionRecorded || cfg.autoPlay || engine.chart?.isCustom) {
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
  if (cfg.playMode === 'custom') {
    const diff = getActiveCustomDiff();
    if (!diff) return setError('请先导入 In Falsus 社区自制谱');
    sessionRecorded = false;
    judgementColors = saveConfig(cfg);
    setError();
    try {
      if (diff.audioBytes) {
        const dec = await audio.decodeTrack(diff.audioBytes, cfg);
        customAudioDurationMs = dec.durationMs || 0;
      } else {
        audio.setTrackBuffer(null);
        customAudioDurationMs = 0;
      }
      await engine.startCustom(diff, cfg, judgementColors, customStartSongMs, customAudioDurationMs);
    } catch (err) {
      return setError(`启动自制谱失败：${err?.message || '音频解码异常，请检查音频格式'}`);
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
    return;
  }

  if (!cfg.selectedId || !EXERCISE_MAP[cfg.selectedId]) return setError('请先选择一个练习谱面');
  sessionRecorded = false;
  judgementColors = saveConfig(cfg);
  setError();
  try {
    audio.setTrackBuffer(null);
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
  if (cfg.playMode === 'custom') {
    trackBetaEvent('mode/play-custom', '开局练习：谱面导入 BETA');
  } else if (cfg.playMode === 'full') {
    trackBetaEvent('mode/play-full', '开局练习：完整模式（天键）');
  } else {
    trackBetaEvent('mode/play-keyboard', '开局练习：6K 键盘模式');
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
  if (cfg.playMode === 'custom') {
    syncCustomPreview();
  }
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

  // Custom chart quick seek shortcuts (ArrowLeft / ArrowRight: -5s / +5s, [ / ]: A-B loop)
  if (
    engine.chart?.isCustom &&
    (engine.mode === 'playing' || engine.mode === 'paused') &&
    !cfg.keys.includes(e.code)
  ) {
    if (e.code === 'ArrowLeft') {
      e.preventDefault();
      engine.seekToSongMs(engine.getSongTimeMs() - 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
      return;
    }
    if (e.code === 'ArrowRight') {
      e.preventDefault();
      engine.seekToSongMs(engine.getSongTimeMs() + 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
      return;
    }
    if (e.code === 'BracketLeft') {
      e.preventDefault();
      engine.setAbLoopPoint('a');
      return;
    }
    if (e.code === 'BracketRight') {
      e.preventDefault();
      engine.setAbLoopPoint('b');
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
  // Custom chart quick seek shortcuts (ArrowLeft / ArrowRight: -5s / +5s, [ / ]: A-B loop)
  if (
    engine.chart?.isCustom &&
    (engine.mode === 'playing' || engine.mode === 'paused') &&
    !cfg.keys.includes(e.code)
  ) {
    if (e.code === 'ArrowLeft') {
      e.preventDefault();
      engine.seekToSongMs(engine.getSongTimeMs() - 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
      return;
    }
    if (e.code === 'ArrowRight') {
      e.preventDefault();
      engine.seekToSongMs(engine.getSongTimeMs() + 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
      return;
    }
    if (e.code === 'BracketLeft') {
      e.preventDefault();
      engine.setAbLoopPoint('a');
      return;
    }
    if (e.code === 'BracketRight') {
      e.preventDefault();
      engine.setAbLoopPoint('b');
      return;
    }
  }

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
  // In Full/Custom Mode with desktop mouse, clicking the stage re-engages Pointer Lock for sky tracking
  if (isSkyActive() && e.pointerType === 'mouse') {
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
  if (!isSkyActive()) return;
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
  return `送你一枚《In Falsus 哈农 Pro》谱面导入 BETA 专属邀请码（一人一码，永久有效）：${inviteKey} ，点开链接直接解锁社区自制谱导入 + 进度条拖动练习（完整模式现已免费开放）：${inviteUrl} （作者 B 站：https://space.bilibili.com/510685430 ）`;
}

function syncModeUi() {
  if (cfg.playMode === 'custom' && !isBetaUnlocked()) {
    cfg.playMode = 'full';
    saveConfig(cfg);
  }
  const isFull = cfg.playMode === 'full';
  const isCustom = cfg.playMode === 'custom';
  $('#mode-keyboard')?.classList.toggle('active', !isFull && !isCustom);
  $('#mode-full')?.classList.toggle('active', isFull);
  $('#mode-custom')?.classList.toggle('active', isCustom);

  if ($('#builtin-chart-panel')) $('#builtin-chart-panel').hidden = isCustom;
  if ($('#custom-chart-panel')) $('#custom-chart-panel').hidden = !isCustom;

  const auth = loadBetaAuth();
  const inviteBar = $('#beta-invite-bar');
  if (inviteBar) {
    const showBar = Boolean(isCustom && auth?.myInviteKey);
    inviteBar.hidden = !showBar;
    if (showBar) {
      $('#beta-my-key').textContent = auth.myInviteKey;
    }
  }

  const caption = document.querySelector('.scene-caption');
  if (caption) {
    caption.innerHTML = isCustom
      ? '<span>IN FALSUS // CUSTOM CHART IMPORT (BETA) · COMMUNITY SPC / FALSUM</span><span>DRAG PROGRESS BAR TO PRACTICE ANY SEGMENT · A-B LOOP</span>'
      : isFull
        ? '<span>IN FALSUS // FULL MODE · FLOOR + WING + SKY</span><span>6K KEYBOARD + MOUSE SKY SLIDER &amp; HOLD</span>'
        : '<span>IN FALSUS // KEYBOARD MODE · FLOOR + WING + WIDE</span><span>LEFT HAND 6K · SHIFT / A S D F / SPACE</span>';
  }
}

function applyPlayMode(nextMode) {
  cfg.playMode = nextMode === 'full' ? 'full' : nextMode === 'custom' ? 'custom' : 'keyboard';
  judgementColors = saveConfig(cfg);
  syncModeUi();
  syncStageAndCamera();
  if (cfg.playMode === 'custom') {
    updateCustomPreviewBadge();
    syncCustomPreview();
  } else {
    setLivePreview(activePreviewId);
  }
  updateSummary();
}

function mapRedeemError(code) {
  switch (code) {
    case 'KEY_NOT_FOUND':
      return '邀请码不存在，请检查是否复制完整（含 BETA- 前缀与短横线）';
    case 'KEY_ALREADY_USED':
      return '该邀请码已被使用（一人一码，每个邀请码仅可兑换一次）';
    case 'KEY_EXPIRED':
      return '该邀请码已超过 7 天有效期，请联系作者获取新邀请码';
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
    trackBetaEvent('mode/enter-full', '切换进入完整模式（免费开放）', true);
    applyPlayMode('full');
  };
  $('#mode-custom')?.addEventListener('click', () => {
    if (isBetaUnlocked()) {
      trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入谱面导入', true);
      applyPlayMode('custom');
    } else {
      trackBetaEvent('beta/click-mode-locked', '点击谱面导入 BETA（未解锁弹窗）');
      openBetaModal();
    }
  });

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
      const timer = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetch(`${BETA_API_BASE}/api/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteKey, userId: getOrCreateBetaUserId() }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        const errCode = data.error || `HTTP_${res.status}`;
        trackBetaEvent('beta/redeem-fail', `BETA 邀请码兑换失败（${errCode}）`);
        redeemMsg.textContent = mapRedeemError(errCode);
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
    } catch (err) {
      if (err?.name === 'AbortError') {
        trackBetaEvent('beta/redeem-fail', 'BETA 邀请码兑换超时（20s）');
        redeemMsg.textContent =
          '验证请求超时（20 秒）：当前代理节点较慢，建议切换香港/新加坡/日本节点，或将代理临时切至「全局模式（Global）」后重试';
      } else {
        trackBetaEvent('beta/redeem-fail', 'BETA 邀请码连接服务器失败（网络/分流拦截）');
        redeemMsg.textContent =
          '无法连接验证服务器：请将代理临时切换至「全局模式（Global）」后重试（规则/分流模式及 Watt Toolkit 等单加速工具默认不会代理 .workers.dev 接口）';
      }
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
    trackBetaEvent('beta/copy-invite-key', '已解锁用户复制专属邀请码分享');
    const btn = $('#beta-copy-new-key');
    btn.textContent = '已复制 ✓';
    setTimeout(() => (btn.textContent = '复制分享文案'), 1800);
  };

  $('#beta-copy-my-key').onclick = async () => {
    const auth = loadBetaAuth();
    if (!auth?.myInviteKey) return;
    await copyTextWithFallback(buildBetaShareText(auth.myInviteKey));
    trackBetaEvent('beta/copy-invite-key', '已解锁用户复制专属邀请码分享');
    const btn = $('#beta-copy-my-key');
    btn.textContent = '已复制 ✓';
    setTimeout(() => (btn.textContent = '复制分享'), 1800);
  };

  $('#beta-enter-full').onclick = () => {
    if (betaModal) betaModal.hidden = true;
    trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入谱面导入', true);
    applyPlayMode('custom');
  };

  // Auto-open modal with pre-filled key if visitor arrived via ?invite=BETA-...
  const urlInvite = new URLSearchParams(window.location.search).get('invite');
  if (urlInvite && !isBetaUnlocked()) {
    trackBetaEvent('beta/arrive-invite-link', '通过好友邀请链接打开页面', true);
    openBetaModal(urlInvite);
  }

  syncModeUi();
  if (isBetaUnlocked() && cfg.playMode === 'custom') {
    trackBetaEvent('beta/unlocked-visit', 'BETA 已解锁用户进入谱面导入', true);
  }
  verifySavedBetaTokenInBackground();
}

// ==================== CUSTOM CHART IMPORT & SCRUBBER (BETA) ====================
function setCustomImportMsg(msg = '', isOk = false) {
  const el = $('#custom-import-msg');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.classList.toggle('ok', isOk);
  el.textContent = msg;
}

function updateCustomPreviewBadge() {
  const diff = getActiveCustomDiff();
  if (!diff) {
    $('#pb-tag').textContent = 'IMPORT BETA';
    $('#pb-tag').style.borderColor = '#54f0d0';
    $('#pb-tag').style.color = '#54f0d0';
    $('#pb-name').textContent = '社区自制谱导入模式';
    $('#pb-song').textContent = '支持 .falsum / .zip / if 文件夹 / 明文 .spc / .json + 音频';
    $('#pb-desc').textContent = '导入后可在开局前或游玩/暂停时随时拖动进度条直接打想练的片段。';
    return;
  }
  const st = diff.parsedChart.stats;
  const lvTxt = diff.sp ? diff.sp : diff.level != null ? diff.level : 'CUSTOM';
  $('#pb-tag').textContent = `${diff.diffName} · LV ${lvTxt}`;
  $('#pb-tag').style.borderColor = '#54f0d0';
  $('#pb-tag').style.color = '#54f0d0';
  $('#pb-name').textContent = diff.title;
  $('#pb-song').textContent = `${diff.composer} · 谱师 ${diff.charter} · ${diff.parsedChart.bpm} BPM`;
  $('#pb-desc').textContent = `地面 ${st.groundCount} · 天键 ${st.skyCount} · 密度 ${st.nps} NPS · ${diff.audioFileName ? `音频 ${diff.audioFileName}` : '未附带音频（使用内置合成音）'}`;
}

function syncCustomPreview() {
  if (cfg.playMode !== 'custom') return;
  const diff = getActiveCustomDiff();
  if (!diff) {
    engine.setCustomPreview(null);
    return;
  }
  engine.setCustomPreview(buildCustomPreviewEvents(diff, cfg, customStartSongMs));
}

function renderSavedCustomList() {
  const wrap = $('#custom-saved-wrap');
  const list = $('#custom-saved-list');
  const countEl = $('#custom-saved-count');
  if (!wrap || !list) return;
  if (!savedCustomPkgs.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  if (countEl) countEl.textContent = `${savedCustomPkgs.length} 首`;

  list.replaceChildren(
    ...savedCustomPkgs.map((pkg) => {
      const item = document.createElement('div');
      item.className = 'cs-item';
      item.classList.toggle('active', customPkg?.id === pkg.id);

      const leadDiff = pkg.difficulties?.[pkg.difficulties.length - 1];
      const thumbHtml = leadDiff?.jacketUrl
        ? `<img class="cs-thumb" src="${leadDiff.jacketUrl}" alt="" />`
        : `<div class="cs-thumb-ph">IF</div>`;
      const diffSummary = (pkg.difficulties || [])
        .map((d) => `${d.diffName}${d.sp ? ` ${d.sp}` : d.level != null ? ` ${d.level}` : ''}`)
        .join(' / ');
      const bpmTxt = leadDiff?.parsedChart?.bpm ? `${leadDiff.parsedChart.bpm} BPM` : '';

      item.innerHTML = `
        ${thumbHtml}
        <div class="cs-info">
          <strong>${pkg.title}</strong>
          <small>${pkg.composer || 'Unknown'} · ${diffSummary}${bpmTxt ? ` · ${bpmTxt}` : ''}</small>
        </div>
        <button type="button" class="cs-del" title="从已导入库移除">×</button>
      `;

      item.addEventListener('click', () => selectSavedCustomPkg(pkg.id));
      item.querySelector('.cs-del')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteCustomPackageFromIdb(pkg.id);
        for (const d of pkg.difficulties || []) {
          if (d.jacketUrl) {
            try {
              URL.revokeObjectURL(d.jacketUrl);
            } catch {
              // ignore
            }
          }
        }
        savedCustomPkgs = savedCustomPkgs.filter((p) => p.id !== pkg.id);
        if (customPkg?.id === pkg.id) {
          customPkg = savedCustomPkgs[0] || null;
          customDiffIdx = customPkg ? customPkg.difficulties.length - 1 : 0;
          customStartSongMs = 0;
          customAudioDurationMs = 0;
          cfg.lastCustomChartId = customPkg?.id || null;
          saveConfig(cfg);
          renderCustomSongCard();
        }
        renderSavedCustomList();
      });
      return item;
    })
  );
}

async function selectSavedCustomPkg(pkgId) {
  const found = savedCustomPkgs.find((p) => p.id === pkgId);
  if (!found) return;
  customPkg = found;
  customDiffIdx = Math.max(0, found.difficulties.length - 1);
  customStartSongMs = 0;
  customAudioDurationMs = 0;
  cfg.lastCustomChartId = found.id;
  saveConfig(cfg);

  const diff = getActiveCustomDiff();
  if (diff?.audioBytes) {
    try {
      const dec = await audio.decodeTrack(diff.audioBytes, cfg);
      customAudioDurationMs = dec.durationMs || 0;
    } catch {
      // decode on start
    }
  }
  setCustomImportMsg(`已切换到「${found.title}」`, true);
  renderCustomSongCard();
  renderSavedCustomList();
}

function renderCustomSongCard() {
  const card = $('#custom-song-card');
  const diff = getActiveCustomDiff();
  if (!card || !diff) {
    if (card) card.hidden = true;
    updateSummary();
    if (cfg.playMode === 'custom') {
      updateCustomPreviewBadge();
      syncCustomPreview();
    }
    return;
  }

  card.hidden = false;
  const jacketEl = $('#custom-jacket');
  if (diff.jacketUrl) {
    jacketEl.src = diff.jacketUrl;
    jacketEl.hidden = false;
  } else {
    jacketEl.hidden = true;
  }

  const fmtMap = { '10no': 'CHARTBOX .10NO', falsum: 'FALSUM', if: 'CUSTOMSONG', studio: 'IF STUDIO', loose: 'SPC / JSON' };
  $('#custom-format-badge').textContent = fmtMap[customPkg.sourceKind] || 'CUSTOM';
  $('#custom-title').textContent = diff.title;
  $('#custom-meta').textContent = `${diff.composer} · 谱师：${diff.charter} · ${diff.parsedChart.bpm} BPM`;

  const st = diff.parsedChart.stats;
  $('#custom-stats').textContent = `总物量 ${st.totalObjects}（地面 ${st.groundCount} · 大键 ${st.wideTap} · 长条 ${st.hold} · 天键 ${st.skyCount}）· ${st.nps} NPS`;

  // Multi-difficulty selector
  const diffWrap = $('#custom-diff-wrap');
  const diffList = $('#custom-diff-list');
  if (customPkg.difficulties.length > 1) {
    diffWrap.hidden = false;
    diffList.replaceChildren(
      ...customPkg.difficulties.map((d, idx) => {
        const btn = document.createElement('button');
        const lvTxt = d.sp ? d.sp : d.level != null ? ` ${d.level}` : '';
        btn.textContent = `${d.diffName}${lvTxt}`;
        btn.classList.toggle('active', idx === customDiffIdx);
        btn.onclick = () => {
          customDiffIdx = idx;
          customStartSongMs = 0;
          renderCustomSongCard();
        };
        return btn;
      })
    );
  } else {
    diffWrap.hidden = true;
  }

  // Audio status
  const audioStatus = $('#custom-audio-status');
  if (diff.audioBytes) {
    audioStatus.textContent = `已加载音频：${diff.audioFileName || '音频文件'}`;
    audioStatus.classList.add('ready');
  } else {
    audioStatus.textContent = '未检测到音频（将使用内置合成音，可手动补充）';
    audioStatus.classList.remove('ready');
  }

  // Start position slider
  const totalMs = Math.max(diff.parsedChart.durationMs, customAudioDurationMs || 0);
  const startRange = $('#custom-start-range');
  startRange.max = String(Math.max(1000, Math.floor(totalMs)));
  customStartSongMs = Math.max(0, Math.min(totalMs, customStartSongMs));
  startRange.value = String(Math.round(customStartSongMs));
  $('#custom-start-val').textContent = formatTimeMs(customStartSongMs);
  $('#custom-total-val').textContent = formatTimeMs(totalMs);

  $('#customEnableSky').checked = cfg.customEnableSky !== false;
  $('#customAudioOffset').value = String(cfg.customAudioOffset || 0);

  if (cfg.playMode === 'custom') {
    updateCustomPreviewBadge();
    syncCustomPreview();
  }
  if (cfg.bgPreset === 'jacket') applyBackground();
  updateSummary();
}

async function handleCommunityFileImport(fileList) {
  setCustomImportMsg('正在本地解析社区自制谱…', true);
  setError();
  try {
    const pkg = await importCommunityFiles(fileList);
    // Replace existing entry with same ID in saved list (revoke old blob URLs if replaced)
    const oldIdx = savedCustomPkgs.findIndex((p) => p.id === pkg.id);
    if (oldIdx >= 0) {
      for (const d of savedCustomPkgs[oldIdx].difficulties || []) {
        if (d.jacketUrl) {
          try {
            URL.revokeObjectURL(d.jacketUrl);
          } catch {
            // ignore
          }
        }
      }
      savedCustomPkgs.splice(oldIdx, 1);
    }
    savedCustomPkgs.unshift(pkg);
    customPkg = pkg;
    customDiffIdx = pkg.difficulties.length - 1;
    customStartSongMs = 0;
    customAudioDurationMs = 0;
    cfg.lastCustomChartId = pkg.id;
    saveConfig(cfg);
    await saveCustomPackageToIdb(pkg);

    const diff = getActiveCustomDiff();
    if (diff?.audioBytes) {
      try {
        const dec = await audio.decodeTrack(diff.audioBytes, cfg);
        customAudioDurationMs = dec.durationMs || 0;
      } catch {
        // Defer decode until user clicks Start
      }
    }

    setCustomImportMsg(
      `已成功导入并保存「${pkg.title}」（共 ${pkg.difficulties.length} 个难度，${diff.parsedChart.formatLabel}）`,
      true
    );
    trackBetaEvent('custom/import-success', '自制谱导入成功');
    renderCustomSongCard();
    renderSavedCustomList();
  } catch (err) {
    setCustomImportMsg(err?.message || '导入失败，请检查文件格式', false);
  }
}

function initCustomChartImport() {
  const dropzone = $('#custom-dropzone');
  const fileInput = $('#custom-file-input');
  const folderInput = $('#custom-folder-input');
  const audioInput = $('#custom-audio-input');
  if (!dropzone || !fileInput) return;

  $('#custom-pick-files')?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.value = '';
    fileInput.click();
  });

  $('#custom-pick-folder')?.addEventListener('click', (e) => {
    e.stopPropagation();
    folderInput.value = '';
    folderInput.click();
  });

  dropzone.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length) handleCommunityFileImport(fileInput.files);
  });

  folderInput?.addEventListener('change', () => {
    if (folderInput.files?.length) handleCommunityFileImport(folderInput.files);
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('drag-over');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      handleCommunityFileImport(e.dataTransfer.files);
    }
  });

  $('#custom-pick-audio')?.addEventListener('click', () => {
    audioInput.value = '';
    audioInput.click();
  });

  audioInput?.addEventListener('change', async () => {
    const file = audioInput.files?.[0];
    const diff = getActiveCustomDiff();
    if (!file || !diff) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      diff.audioBytes = bytes;
      diff.audioFileName = file.name;
      try {
        const dec = await audio.decodeTrack(bytes, cfg);
        customAudioDurationMs = dec.durationMs || 0;
      } catch {
        // decode on start
      }
      setCustomImportMsg(`已附加音频：${file.name}`, true);
      if (customPkg) await saveCustomPackageToIdb(customPkg);
      renderCustomSongCard();
      renderSavedCustomList();
    } catch (err) {
      setCustomImportMsg(`音频读取失败：${err?.message || ''}`, false);
    }
  });

  $('#custom-start-range')?.addEventListener('input', (e) => {
    customStartSongMs = Number(e.target.value) || 0;
    $('#custom-start-val').textContent = formatTimeMs(customStartSongMs);
    syncCustomPreview();
    updateSummary();
  });

  $('#customEnableSky')?.addEventListener('change', (e) => {
    cfg.customEnableSky = e.target.checked;
    judgementColors = saveConfig(cfg);
    syncStageAndCamera();
    syncMouseSensUi();
    syncCustomPreview();
    updateSummary();
  });

  $('#customAudioOffset')?.addEventListener('input', (e) => {
    cfg.customAudioOffset = Math.max(-1000, Math.min(1000, Math.round(Number(e.target.value) || 0)));
    judgementColors = saveConfig(cfg);
  });
}

function initCustomScrubber() {
  const scrubber = $('#custom-scrubber');
  const track = $('#scrub-track');
  const tooltip = $('#scrub-tooltip');
  if (!scrubber || !track) return;

  scrubber.addEventListener('pointerdown', (e) => e.stopPropagation());

  const clientXToSongMs = (clientX) => {
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const dur = Math.max(1, engine.getSongDurationMs());
    return { ratio, ms: ratio * dur };
  };

  const applyVisualScrub = (ratio, ms) => {
    const pct = ratio * 100;
    $('#scrub-fill').style.width = `${pct}%`;
    $('#scrub-thumb').style.left = `${pct}%`;
    $('#scrub-cur-time').textContent = formatTimeMs(ms);
    if (tooltip) {
      tooltip.style.left = `${pct}%`;
      tooltip.textContent = formatTimeMs(ms);
      tooltip.hidden = false;
    }
  };

  track.addEventListener('pointermove', (e) => {
    const { ratio, ms } = clientXToSongMs(e.clientX);
    if (isScrubbing) {
      applyVisualScrub(ratio, ms);
      if (engine.mode === 'paused') {
        engine.seekToSongMs(ms, { preRollMs: 0 });
      }
    } else if (tooltip) {
      tooltip.style.left = `${ratio * 100}%`;
      tooltip.textContent = formatTimeMs(ms);
      tooltip.hidden = false;
    }
  });

  track.addEventListener('pointerleave', () => {
    if (!isScrubbing && tooltip) tooltip.hidden = true;
  });

  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    isScrubbing = true;
    track.classList.add('dragging');
    track.setPointerCapture?.(e.pointerId);
    const { ratio, ms } = clientXToSongMs(e.clientX);
    applyVisualScrub(ratio, ms);
    if (engine.mode === 'paused') {
      engine.seekToSongMs(ms, { preRollMs: 0 });
    }
  });

  const finishScrub = (e) => {
    if (!isScrubbing) return;
    isScrubbing = false;
    track.classList.remove('dragging');
    if (tooltip) tooltip.hidden = true;
    const { ms } = clientXToSongMs(e.clientX);
    engine.seekToSongMs(ms, { preRollMs: engine.mode === 'paused' ? 0 : 950 });
    trackBetaEvent('custom/scrub-seek', '自制谱拖动进度条跳转', true);
  };

  track.addEventListener('pointerup', finishScrub);
  track.addEventListener('pointercancel', finishScrub);

  $('#scrub-back-5')?.addEventListener('click', (e) => {
    e.stopPropagation();
    engine.seekToSongMs(engine.getSongTimeMs() - 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
  });
  $('#scrub-fwd-5')?.addEventListener('click', (e) => {
    e.stopPropagation();
    engine.seekToSongMs(engine.getSongTimeMs() + 5000, { preRollMs: engine.mode === 'paused' ? 0 : 900 });
  });
  $('#scrub-set-a')?.addEventListener('click', (e) => {
    e.stopPropagation();
    engine.setAbLoopPoint('a');
  });
  $('#scrub-set-b')?.addEventListener('click', (e) => {
    e.stopPropagation();
    engine.setAbLoopPoint('b');
  });
  $('#scrub-clear-ab')?.addEventListener('click', (e) => {
    e.stopPropagation();
    engine.setAbLoopPoint('clear');
  });
}

// ==================== CUSTOM STAGE BACKGROUND ====================
function resolveBackgroundUrl() {
  const presetId = cfg.bgPreset || 'none';
  if (presetId === 'none') return null;
  if (presetId === 'upload') return userBgUpload?.url || null;
  if (presetId === 'jacket') {
    return getActiveCustomDiff()?.jacketUrl || null;
  }
  const found = BG_PRESETS.find((p) => p.id === presetId);
  return found?.url || null;
}

function applyBackground() {
  const wrap = $('#stage-bg');
  const imgEl = $('#stage-bg-img');
  const scrimEl = $('#stage-bg-scrim');
  const dim = Math.max(0, Math.min(95, Number(cfg.bgDim ?? 55)));
  const blur = Math.max(0, Math.min(20, Number(cfg.bgBlur ?? 2)));
  if ($('#bgDim-value')) $('#bgDim-value').textContent = `${Math.round(dim)}%`;
  if ($('#bgBlur-value')) $('#bgBlur-value').textContent = `${Math.round(blur)} px`;

  const url = resolveBackgroundUrl();
  if (!wrap || !imgEl || !scrimEl) return;

  if (url) {
    const pad = blur > 0 ? Math.ceil(blur * 2 + 4) : 0;
    imgEl.style.inset = pad > 0 ? `-${pad}px` : '0';
    imgEl.style.backgroundImage = `url("${url}")`;
    imgEl.style.filter = blur > 0 ? `blur(${blur}px)` : 'none';
    scrimEl.style.backgroundColor = `rgba(5, 8, 16, ${(dim / 100).toFixed(2)})`;
    wrap.classList.add('has-bg');
    stage.setHasCustomBg(true);
  } else {
    imgEl.style.backgroundImage = 'none';
    wrap.classList.remove('has-bg');
    stage.setHasCustomBg(false);
  }
}

function renderBgPresets() {
  const container = $('#bg-presets');
  if (!container) return;
  const items = [...BG_PRESETS];
  if (userBgUpload?.url) {
    items.push({ id: 'upload', label: `本地：${userBgUpload.name}`, url: userBgUpload.url });
  }
  container.replaceChildren(
    ...items.map((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bg-preset-btn';
      btn.classList.toggle('active', cfg.bgPreset === p.id);
      if (p.url) {
        btn.style.backgroundImage = `url("${p.url}")`;
      }
      btn.innerHTML = `<span>${p.label}</span>`;
      btn.onclick = () => {
        cfg.bgPreset = p.id;
        judgementColors = saveConfig(cfg);
        renderBgPresets();
        applyBackground();
      };
      return btn;
    })
  );
}

function initCustomBgUpload() {
  const btn = $('#bg-upload-btn');
  const input = $('#bg-upload-input');
  if (!btn || !input) return;
  btn.addEventListener('click', () => {
    input.value = '';
    input.click();
  });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = file.type || 'image/jpeg';
      if (userBgUpload?.url) {
        try {
          URL.revokeObjectURL(userBgUpload.url);
        } catch {
          // ignore
        }
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      userBgUpload = { url, name: file.name };
      cfg.bgPreset = 'upload';
      judgementColors = saveConfig(cfg);
      await saveCustomBgToIdb(bytes, mime, file.name);
      renderBgPresets();
      applyBackground();
    } catch {
      setError('背景图片读取失败，请选择有效的 PNG / JPG / WebP 图片');
    }
  });

  loadCustomBgFromIdb().then((saved) => {
    if (!saved) return;
    userBgUpload = saved;
    renderBgPresets();
    if (cfg.bgPreset === 'upload') applyBackground();
  });
}

// ==================== MAIN LOOP ====================
initModeAndBetaGate();
initCustomChartImport();
initCustomScrubber();
initCustomBgUpload();
hydrateAllControls();
restoreActiveTab();
if (cfg.playMode === 'custom') {
  updateCustomPreviewBadge();
  syncCustomPreview();
  updateSummary();
}

// Restore saved community custom charts from IndexedDB
loadAllCustomPackagesFromIdb().then((pkgs) => {
  savedCustomPkgs = pkgs;
  if (pkgs.length) {
    const preferred = pkgs.find((p) => p.id === cfg.lastCustomChartId) || pkgs[0];
    customPkg = preferred;
    customDiffIdx = Math.max(0, preferred.difficulties.length - 1);
    renderCustomSongCard();
  }
  renderSavedCustomList();
});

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
