/**
 * In Falsus Community Custom Chart Importer & Parser (BETA)
 *
 * Supports mainstream In Falsus community formats:
 * - `.falsum` / `.zip` archives (`song.json`, `if`, `infalsus.studio.json`, or loose files)
 * - Plain-text `.spc` (`chart(bpm, beats)`, `tap`, `hold`, `flick`, `skyarea`, `skynote`, `timinggroup`)
 * - JSON `.json` charts (`spc_to_json` / CustomSong JSON format)
 * - Direct folder / multi-file import (chart + `.ogg` / `.mp3` / `.wav` / `.flac` audio + jacket)
 */

import { unzipSync } from 'fflate';
import { assignFingering } from './fingering.js';
import { laneToMidi } from './patterns.js';

const DIFF_SLOTS = ['MIN', 'EVO', 'ULT', 'FBD'];
const AUDIO_EXT_RE = /\.(ogg|mp3|wav|flac|m4a|opus)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const CHART_EXT_RE = /\.(spc|json)$/i;

const textDecoder = new TextDecoder('utf-8');

function normalizePath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

function baseName(p) {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function stripExt(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

function looksBinaryIcp1(bytes) {
  return (
    bytes &&
    bytes.length >= 4 &&
    bytes[0] === 0x49 && // I
    bytes[1] === 0x43 && // C
    bytes[2] === 0x50 && // P
    bytes[3] === 0x31 // 1
  );
}

function skipBomAndSpace(bytes) {
  let i = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0d || bytes[i] === 0x0a)) {
    i++;
  }
  return i;
}

function looksJsonBytes(bytes) {
  const at = skipBomAndSpace(bytes);
  return at < bytes.length && bytes[at] === 0x7b; // '{'
}

function looksPlainSpcText(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    return /^chart\s*\(/i.test(line);
  }
  return false;
}

function parseMs(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

function parseIntLoose(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

function cleanLine(raw) {
  let s = raw.trim();
  if (!s || s.startsWith('#')) return '';
  const cmt = s.indexOf('//');
  if (cmt >= 0) s = s.slice(0, cmt).trim();
  if (s.endsWith(':')) s = s.slice(0, -1).trim();
  return s;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function mapFlickDirection(kind, x01) {
  // In Falsus flick kind: 1 / 3 / negative often denotes left vs right; handle both 0/1 and 1/2 conventions
  if (kind === 0 || kind === -1 || kind === 2) return 'left';
  if (kind === 1 || kind === 3) return 'right';
  return x01 >= 0.5 ? 'left' : 'right';
}

function mergeSkySegments(rawSegments) {
  if (!rawSegments.length) return [];
  const byGroup = new Map();
  for (const seg of rawSegments) {
    const g = seg.group ?? 0;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(seg);
  }

  const merged = [];
  for (const segs of byGroup.values()) {
    segs.sort((a, b) => a.startMs - b.startMs);
    let cur = null;
    for (const seg of segs) {
      if (seg.endMs - seg.startMs <= 2) continue;
      if (
        cur &&
        Math.abs(seg.startMs - cur.endMs) <= 8 &&
        Math.abs(seg.sx01 - cur.nodes[cur.nodes.length - 1].x01) <= 0.18
      ) {
        cur.endMs = Math.max(cur.endMs, seg.endMs);
        cur.nodes.push({
          timeMs: seg.endMs,
          x01: seg.ex01,
          w01: seg.ew01
        });
      } else {
        if (cur) merged.push(cur);
        cur = {
          kind: 'skyHold',
          startMs: seg.startMs,
          endMs: seg.endMs,
          nodes: [
            { timeMs: seg.startMs, x01: seg.sx01, w01: seg.sw01 },
            { timeMs: seg.endMs, x01: seg.ex01, w01: seg.ew01 }
          ]
        };
      }
    }
    if (cur) merged.push(cur);
  }

  merged.sort((a, b) => a.startMs - b.startMs);
  return merged;
}

function finalizeParsedChart(bpm, meter, audioOffsetMs, groundNotes, skyFlicks, skySegments, bpmEvents, formatLabel) {
  groundNotes.sort((a, b) => a.startMs - b.startMs || a.laneStart - b.laneStart);
  const skyHolds = mergeSkySegments(skySegments);
  const skyNotes = [...skyFlicks, ...skyHolds].sort((a, b) => a.startMs - b.startMs);
  bpmEvents.sort((a, b) => a.timeMs - b.timeMs);

  let maxMs = 0;
  let smallTap = 0;
  let wideTap = 0;
  let hold = 0;
  let side = 0;

  for (const n of groundNotes) {
    if (n.endMs > maxMs) maxMs = n.endMs;
    if (n.laneStart === 0 || n.laneEnd === 5) side++;
    if (n.endMs > n.startMs) hold++;
    else if (n.laneEnd > n.laneStart) wideTap++;
    else smallTap++;
  }
  for (const s of skyNotes) {
    if (s.endMs > maxMs) maxMs = s.endMs;
  }

  const durationMs = Math.max(1000, maxMs + 1500);
  const totalObjects = groundNotes.length + skyNotes.length;
  const nps = maxMs > 1000 ? Number((totalObjects / (maxMs / 1000)).toFixed(1)) : 0;

  return {
    formatLabel,
    bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : 120,
    meter: Number.isFinite(meter) && meter > 0 ? meter : 4,
    audioOffsetMs: Number.isFinite(audioOffsetMs) ? audioOffsetMs : 0,
    groundNotes,
    skyNotes,
    bpmEvents,
    durationMs,
    stats: {
      totalObjects,
      groundCount: groundNotes.length,
      skyCount: skyNotes.length,
      skyFlickCount: skyFlicks.length,
      skyHoldCount: skyHolds.length,
      smallTap,
      wideTap,
      hold,
      side,
      nps
    }
  };
}

/**
 * Parse plain-text In Falsus `.spc` chart (`chart(bpm, meter)` format).
 */
export function parsePlainSpc(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  let bpm = 120;
  let meter = 4;
  let audioOffsetMs = 0;
  let seenChart = false;
  let inBlock = false;
  let blockNoInput = false;
  let skyGroup = 0;
  let lastSkyEnd = -Infinity;
  const noInputSkyGroups = new Set();

  const groundNotes = [];
  const skyFlicks = [];
  const skySegments = [];
  const bpmEvents = [];

  for (const raw of lines) {
    const line = cleanLine(raw);
    if (!line) continue;

    if (line === '}' || /^groupend\s*\(/i.test(line)) {
      inBlock = false;
      blockNoInput = false;
      continue;
    }

    const open = line.indexOf('(');
    const close = line.lastIndexOf(')');
    if (open <= 0 || close <= open) continue;

    const cmd = line.slice(0, open).trim().toLowerCase();
    const argStr = line.slice(open + 1, close);

    if (cmd === 'timinggroup') {
      inBlock = true;
      blockNoInput = /\b(noinput|noclip)\b/i.test(argStr);
      continue;
    }

    if (cmd === 'text' || cmd === 'beam') continue;

    const args = argStr.split(',').map((s) => s.trim());

    if (cmd === 'chart') {
      const b = Number(args[0]);
      const m = Number(args[1]);
      if (Number.isFinite(b) && b > 0) bpm = b;
      if (Number.isFinite(m) && m > 0) meter = m;
      seenChart = true;
      continue;
    }

    if (cmd === 'audiooffset') {
      const off = parseMs(args[0]);
      if (Number.isFinite(off)) audioOffsetMs = off;
      continue;
    }

    if (cmd === 'noinput') {
      const g = parseIntLoose(args[0]);
      if (Number.isFinite(g) && g >= 0) noInputSkyGroups.add(g);
      continue;
    }

    if (cmd === 'bpm' && !inBlock) {
      const at = parseMs(args[0]);
      const tempo = Number(args[1]);
      if (Number.isFinite(at) && Number.isFinite(tempo) && tempo > 0) {
        bpmEvents.push({ timeMs: at, bpm: tempo });
      }
      continue;
    }

    // Skip decorative no-input notes inside timinggroup(..., noinput)
    if (inBlock && blockNoInput) continue;

    if (cmd === 'tap') {
      if (args.length < 3) continue;
      const ms = parseMs(args[0]);
      const width = Math.max(1, parseIntLoose(args[1]) || 1);
      const lane = parseIntLoose(args[2]);
      if (!Number.isFinite(ms) || !Number.isFinite(lane)) continue;
      const laneStart = clamp(lane, 0, 5);
      const laneEnd = laneStart === 0 || laneStart === 5 ? laneStart : clamp(laneStart + width - 1, 1, 4);
      groundNotes.push({ startMs: ms, endMs: ms, laneStart, laneEnd });
    } else if (cmd === 'hold') {
      if (args.length < 4) continue;
      const ms = parseMs(args[0]);
      const lane = parseIntLoose(args[1]);
      const width = Math.max(1, parseIntLoose(args[2]) || 1);
      const dur = parseMs(args[3]);
      if (!Number.isFinite(ms) || !Number.isFinite(lane) || !Number.isFinite(dur)) continue;
      const laneStart = clamp(lane, 0, 5);
      const laneEnd = laneStart === 0 || laneStart === 5 ? laneStart : clamp(laneStart + width - 1, 1, 4);
      groundNotes.push({ startMs: ms, endMs: ms + Math.max(0, dur), laneStart, laneEnd });
    } else if (cmd === 'flick') {
      if (args.length < 5) continue;
      const ms = parseMs(args[0]);
      const x = parseIntLoose(args[1]);
      const split = parseIntLoose(args[2]) || 1;
      const width = parseIntLoose(args[3]) || 1;
      const kind = parseIntLoose(args[4]);
      if (!Number.isFinite(ms) || !Number.isFinite(x)) continue;
      const x01 = clamp(x / split, 0, 1);
      const w01 = clamp(Math.abs(width / split), 0.12, 1);
      skyFlicks.push({
        kind: 'skyFlick',
        startMs: ms,
        endMs: ms,
        x01,
        w01,
        dir: mapFlickDirection(kind, x01)
      });
    } else if (cmd === 'skyarea') {
      if (args.length < 10) continue;
      const ms = parseMs(args[0]);
      const sx = parseIntLoose(args[1]);
      const sxSplit = parseIntLoose(args[2]) || 1;
      const sw = parseIntLoose(args[3]) || 1;
      const ex = parseIntLoose(args[4]);
      const exSplit = parseIntLoose(args[5]) || 1;
      const ew = parseIntLoose(args[6]) || 1;
      const dur = parseMs(args[9]);
      if (!Number.isFinite(ms) || !Number.isFinite(dur)) continue;

      let group;
      if (args.length >= 11 && Number.isFinite(parseIntLoose(args[10]))) {
        group = parseIntLoose(args[10]);
        skyGroup = group;
      } else {
        if (lastSkyEnd === -Infinity || Math.abs(ms - lastSkyEnd) > 2) skyGroup++;
        group = skyGroup;
      }
      lastSkyEnd = ms + Math.max(0, dur);

      skySegments.push({
        group,
        startMs: ms,
        endMs: ms + Math.max(0, dur),
        sx01: clamp(sx / sxSplit, 0, 1),
        sw01: clamp(Math.abs(sw / sxSplit), 0.12, 1),
        ex01: clamp(ex / exSplit, 0, 1),
        ew01: clamp(Math.abs(ew / exSplit), 0.12, 1)
      });
    } else if (cmd === 'skynote') {
      if (args.length < 4) continue;
      const ms = parseMs(args[0]);
      const centre = parseIntLoose(args[1]);
      const split = parseIntLoose(args[2]) || 1;
      const wide = parseIntLoose(args[3]) || 1;
      if (!Number.isFinite(ms) || !Number.isFinite(centre)) continue;
      const laneStart = clamp(Math.round((centre * 4) / split), 1, 4);
      const width = clamp(Math.round((wide * 4) / split), 1, 4);
      const laneEnd = clamp(laneStart + width - 1, 1, 4);
      groundNotes.push({ startMs: ms, endMs: ms, laneStart, laneEnd });
    }
  }

  if (!seenChart && groundNotes.length === 0 && skyFlicks.length === 0 && skySegments.length === 0) {
    throw new Error('未识别到有效的明文 .spc 谱面指令（缺少 chart(bpm, beats)）');
  }

  const filteredSkySegments = skySegments.filter((seg) => !noInputSkyGroups.has(seg.group));
  return finalizeParsedChart(bpm, meter, audioOffsetMs, groundNotes, skyFlicks, filteredSkySegments, bpmEvents, '明文 .spc');
}

/**
 * Parse JSON chart (`spc_to_json` / CustomSong JSON format).
 */
export function parseJsonSpc(text) {
  let root;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`JSON 解析失败：${e.message}`);
  }
  if (!root || typeof root !== 'object' || !Array.isArray(root.notes)) {
    throw new Error('JSON 谱面缺少 notes 数组');
  }

  const bpm = Number(root.bpm) || 120;
  const meter = Number(root.meter) || 4;
  const audioOffsetMs = Number(root.audioOffsetMs ?? root.audioOffset ?? 0) || 0;

  const groundNotes = [];
  const skyFlicks = [];
  const skySegments = [];
  const bpmEvents = [];

  for (const n of root.notes) {
    if (!n || typeof n !== 'object') continue;
    const flags = Number(n.flags || 0);
    // Skip bomb notes (0x8000)
    if (flags & 0x8000) continue;

    const type = Number(n.type);
    const startMs = Math.round(Number(n.timeMs ?? n.start ?? 0));
    const endMs = Math.round(Number(n.endMs ?? n.end ?? startMs));
    const fracs = Array.isArray(n.fractions) ? n.fractions : null;

    const pairRatio = (idx, fallback = 0) => {
      if (!fracs || !Array.isArray(fracs[idx]) || fracs[idx].length < 2) return fallback;
      const num = Number(fracs[idx][0]);
      const den = Number(fracs[idx][1]);
      return den ? num / den : fallback;
    };

    if (type === 1 || type === 2) {
      // Tap (1) or Hold (2)
      const laneNum = fracs?.[0]?.[0] !== undefined ? Math.round(Number(fracs[0][0])) : Number(n.lane ?? 1);
      const widthNum = fracs?.[2]?.[0] !== undefined ? Math.max(1, Math.round(Number(fracs[2][0]))) : Math.max(1, Number(n.width ?? 1));
      const laneStart = clamp(laneNum, 0, 5);
      const laneEnd = laneStart === 0 || laneStart === 5 ? laneStart : clamp(laneStart + widthNum - 1, 1, 4);
      groundNotes.push({
        startMs,
        endMs: type === 2 ? Math.max(startMs, endMs) : startMs,
        laneStart,
        laneEnd
      });
    } else if (type === 4) {
      // Sky Flick
      const x01 = clamp(pairRatio(0, 0.5), 0, 1);
      const w01 = clamp(Math.abs(pairRatio(2, 0.35)), 0.12, 1);
      skyFlicks.push({
        kind: 'skyFlick',
        startMs,
        endMs: startMs,
        x01,
        w01,
        dir: mapFlickDirection(Number(n.flick ?? 0), x01)
      });
    } else if (type === 5) {
      // Sky Area / Hold
      const sx01 = clamp(pairRatio(0, 0.5), 0, 1);
      const ex01 = clamp(pairRatio(1, sx01), 0, 1);
      const sw01 = clamp(Math.abs(pairRatio(2, 0.35)), 0.12, 1);
      const ew01 = clamp(Math.abs(pairRatio(3, sw01)), 0.12, 1);
      skySegments.push({
        group: Number(n.line ?? 0),
        startMs,
        endMs: Math.max(startMs, endMs),
        sx01,
        sw01,
        ex01,
        ew01
      });
    }
  }

  if (Array.isArray(root.events)) {
    for (const ev of root.events) {
      if (!ev || typeof ev !== 'object') continue;
      if (Number(ev.type) === 1 || Number(ev.type) === 2) {
        const tempo = Number(ev.bpm ?? ev.value);
        if (Number.isFinite(tempo) && tempo > 0) {
          bpmEvents.push({ timeMs: Math.round(Number(ev.timeMs || 0)), bpm: tempo });
        }
      }
    }
  }

  return finalizeParsedChart(bpm, meter, audioOffsetMs, groundNotes, skyFlicks, skySegments, bpmEvents, 'JSON 谱面');
}

export function parseChartBytes(bytes, filename = '') {
  if (!bytes || !bytes.length) {
    throw new Error(`谱面文件「${filename}」为空`);
  }
  if (looksBinaryIcp1(bytes)) {
    throw new Error(
      `「${filename}」是二进制加密 .spc（ICP1）。当前仅支持社区自制谱（Chartbox .10no、.falsum、In Falsus Studio、明文 .spc 或 .json）。`
    );
  }
  const text = textDecoder.decode(bytes);
  if (looksJsonBytes(bytes)) {
    return parseJsonSpc(text);
  }
  if (looksPlainSpcText(text)) {
    return parsePlainSpc(text);
  }
  // Fallback attempt
  if (filename.toLowerCase().endsWith('.json')) {
    return parseJsonSpc(text);
  }
  return parsePlainSpc(text);
}

/**
 * Resolve multi-language / per-difficulty string fields from RD-InFalsus-Mod `if` manifest.
 */
function resolveIfText(val, slotIdx) {
  if (val == null) return null;
  if (typeof val === 'string') return val.trim() || null;
  if (Array.isArray(val)) {
    if (val.length === 5) {
      // 5-lang array: [sc, tc, en, ja, ko] (or 5x4 nested)
      for (const langIdx of [0, 2, 1, 3, 4]) {
        const picked = resolveIfText(val[langIdx], slotIdx);
        if (picked) return picked;
      }
      return null;
    }
    if (val.length === 4) {
      return resolveIfText(val[slotIdx], slotIdx) || resolveIfText(val.find((x) => x != null), slotIdx);
    }
    return resolveIfText(val[slotIdx] ?? val[0], slotIdx);
  }
  if (typeof val === 'object') {
    for (const k of ['sc', 'zh', 'en', 'tc', 'ja', 'ko']) {
      if (val[k] != null) {
        const picked = resolveIfText(val[k], slotIdx);
        if (picked) return picked;
      }
    }
    const first = Object.values(val).find((v) => v != null);
    return resolveIfText(first, slotIdx);
  }
  return String(val);
}

function resolveIfSlot(val, slotIdx) {
  if (val == null) return null;
  if (Array.isArray(val)) return val[slotIdx] ?? null;
  return val;
}

function findEntryByPath(fileMap, targetPath, baseDir = '') {
  if (!targetPath || typeof targetPath !== 'string') return null;
  const cleanTarget = normalizePath(targetPath);
  const candidates = [];
  if (baseDir) candidates.push(normalizePath(`${baseDir}/${cleanTarget}`));
  candidates.push(cleanTarget);

  for (const c of candidates) {
    if (fileMap.has(c)) return { path: c, bytes: fileMap.get(c) };
  }
  const lowerCandidates = candidates.map((c) => c.toLowerCase());
  for (const [k, v] of fileMap.entries()) {
    if (lowerCandidates.includes(k.toLowerCase())) return { path: k, bytes: v };
  }
  // Fallback match by basename
  const targetBase = baseName(cleanTarget).toLowerCase();
  for (const [k, v] of fileMap.entries()) {
    if (baseName(k).toLowerCase() === targetBase) return { path: k, bytes: v };
  }
  return null;
}

function dirOf(p) {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(0, idx) : '';
}

function makeBlobUrl(bytes, filename) {
  if (!bytes) return null;
  const ext = (filename || '').toLowerCase();
  const mime = ext.endsWith('.png')
    ? 'image/png'
    : ext.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg';
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function parsePackageFromFileMap(fileMap, fallbackName) {
  // 1. Check for `song.json` (.falsum)
  let songJsonKey = null;
  let studioJsonKey = null;
  let ifKey = null;

  for (const key of fileMap.keys()) {
    const b = baseName(key).toLowerCase();
    if (b === 'song.json') songJsonKey = key;
    else if (b === 'infalsus.studio.json') studioJsonKey = key;
    else if (b === 'if' || b === 'if.json') ifKey = key;
  }

  const difficulties = [];
  let sourceKind = 'loose';
  let pkgTitle = fallbackName || '未命名自制谱';
  let pkgComposer = 'Unknown';
  const errors = [];

  if (songJsonKey) {
    try {
      const root = JSON.parse(textDecoder.decode(fileMap.get(songJsonKey)).replace(/^\uFEFF/, ''));
      if (root && typeof root === 'object' && (root.format === 'falsum' || Array.isArray(root.difficulties))) {
        sourceKind = 'falsum';
        const baseDir = dirOf(songJsonKey);
        pkgTitle = String(root.title || fallbackName || 'Falsum 自制谱');
        pkgComposer = String(root.artist || 'Unknown');
        const audioName = typeof root.audio === 'string' ? root.audio : root.audio?.file;
        const coverName = typeof root.cover === 'string' ? root.cover : root.cover?.file;
        const audioEntry = findEntryByPath(fileMap, audioName, baseDir);
        const jacketEntry = findEntryByPath(fileMap, coverName, baseDir);

        const list = Array.isArray(root.difficulties) ? root.difficulties : [];
        list.forEach((d, idx) => {
          if (!d || typeof d !== 'object') return;
          if (d.available === false) return;
          const chartEntry = findEntryByPath(fileMap, d.chart, baseDir);
          if (!chartEntry) return;
          try {
            const parsedChart = parseChartBytes(chartEntry.bytes, chartEntry.path);
            difficulties.push({
              slot: idx,
              diffName: DIFF_SLOTS[idx] || `DIFF ${idx + 1}`,
              level: d.rating ?? null,
              sp: d.sp || null,
              charter: String(d.chartDesigner || 'Unknown'),
              title: pkgTitle,
              composer: pkgComposer,
              chartFileName: baseName(chartEntry.path),
              audioFileName: audioEntry ? baseName(audioEntry.path) : null,
              jacketFileName: jacketEntry ? baseName(jacketEntry.path) : null,
              parsedChart,
              audioBytes: audioEntry ? audioEntry.bytes : null,
              jacketBytes: jacketEntry ? jacketEntry.bytes : null,
              jacketUrl: jacketEntry ? makeBlobUrl(jacketEntry.bytes, jacketEntry.path) : null
            });
          } catch (err) {
            errors.push(err.message);
          }
        });
      }
    } catch (err) {
      errors.push(`song.json 解析失败：${err.message}`);
    }
  }

  if (!difficulties.length && studioJsonKey) {
    try {
      const root = JSON.parse(textDecoder.decode(fileMap.get(studioJsonKey)).replace(/^\uFEFF/, ''));
      if (root && typeof root === 'object') {
        sourceKind = 'studio';
        const baseDir = dirOf(studioJsonKey);
        pkgTitle = String(root.title || fallbackName || 'In Falsus Studio 工程');
        pkgComposer = String(root.artist || 'Unknown');
        const audioEntry = findEntryByPath(fileMap, root.audio, baseDir);
        const defaultJacket = findEntryByPath(fileMap, root.jacket, baseDir);

        const list = Array.isArray(root.difficulties) ? root.difficulties : [];
        list.forEach((d, idx) => {
          if (!d || typeof d !== 'object') return;
          const chartEntry =
            findEntryByPath(fileMap, d.working, baseDir) || findEntryByPath(fileMap, d.source, baseDir);
          if (!chartEntry) return;
          const diffJacket = findEntryByPath(fileMap, d.jacket, baseDir) || defaultJacket;
          try {
            const parsedChart = parseChartBytes(chartEntry.bytes, chartEntry.path);
            difficulties.push({
              slot: idx,
              diffName: DIFF_SLOTS[idx] || `DIFF ${idx + 1}`,
              level: d.rating ?? null,
              sp: null,
              charter: String(d.designer || 'Unknown'),
              title: pkgTitle,
              composer: pkgComposer,
              chartFileName: baseName(chartEntry.path),
              audioFileName: audioEntry ? baseName(audioEntry.path) : null,
              jacketFileName: diffJacket ? baseName(diffJacket.path) : null,
              parsedChart,
              audioBytes: audioEntry ? audioEntry.bytes : null,
              jacketBytes: diffJacket ? diffJacket.bytes : null,
              jacketUrl: diffJacket ? makeBlobUrl(diffJacket.bytes, diffJacket.path) : null
            });
          } catch (err) {
            errors.push(err.message);
          }
        });
      }
    } catch (err) {
      errors.push(`infalsus.studio.json 解析失败：${err.message}`);
    }
  }

  if (!difficulties.length && ifKey) {
    try {
      const root = JSON.parse(textDecoder.decode(fileMap.get(ifKey)).replace(/^\uFEFF/, ''));
      if (root && typeof root === 'object') {
        sourceKind = 'if';
        const baseDir = dirOf(ifKey);
        pkgTitle = resolveIfText(root.name, 0) || fallbackName || 'CustomSong 谱面';
        pkgComposer = resolveIfText(root.composer, 0) || 'Unknown';

        const chartField = root.chart;
        const slots = Array.isArray(chartField) ? [0, 1, 2, 3] : [3];
        for (const slot of slots) {
          const chartPath = resolveIfSlot(chartField, slot);
          if (!chartPath) continue;
          const chartEntry = findEntryByPath(fileMap, chartPath, baseDir);
          if (!chartEntry) continue;

          const songPath = resolveIfSlot(root.song, slot);
          const audioEntry = findEntryByPath(fileMap, songPath, baseDir);
          const jacketPath = resolveIfSlot(root.jacket, slot);
          const jacketEntry = findEntryByPath(fileMap, jacketPath, baseDir);

          try {
            const parsedChart = parseChartBytes(chartEntry.bytes, chartEntry.path);
            difficulties.push({
              slot,
              diffName: DIFF_SLOTS[slot] || `DIFF ${slot + 1}`,
              level: resolveIfSlot(root.lv, slot),
              sp: resolveIfSlot(root.sp, slot),
              charter: resolveIfText(root.charter, slot) || 'Unknown',
              title: resolveIfText(root.name, slot) || pkgTitle,
              composer: resolveIfText(root.composer, slot) || pkgComposer,
              chartFileName: baseName(chartEntry.path),
              audioFileName: audioEntry ? baseName(audioEntry.path) : null,
              jacketFileName: jacketEntry ? baseName(jacketEntry.path) : null,
              parsedChart,
              audioBytes: audioEntry ? audioEntry.bytes : null,
              jacketBytes: jacketEntry ? jacketEntry.bytes : null,
              jacketUrl: jacketEntry ? makeBlobUrl(jacketEntry.bytes, jacketEntry.path) : null
            });
          } catch (err) {
            errors.push(err.message);
          }
        }
      }
    } catch (err) {
      errors.push(`if 文件解析失败：${err.message}`);
    }
  }

  // Fallback: loose .spc / .json chart files + first audio + first jacket
  if (!difficulties.length) {
    let audioEntry = null;
    let jacketEntry = null;
    const chartEntries = [];

    for (const [k, v] of fileMap.entries()) {
      const b = baseName(k);
      if (b.startsWith('.') || k.includes('__MACOSX/')) continue;
      const lower = b.toLowerCase();
      if (lower === 'pack.json' || lower === 'song.json' || lower === 'infalsus.studio.json' || lower === 'if') continue;
      if (AUDIO_EXT_RE.test(lower) && !audioEntry) audioEntry = { path: k, bytes: v };
      else if (IMAGE_EXT_RE.test(lower) && !jacketEntry) jacketEntry = { path: k, bytes: v };
      else if (CHART_EXT_RE.test(lower)) chartEntries.push({ path: k, bytes: v });
    }

    chartEntries.sort((a, b) => a.path.localeCompare(b.path));
    chartEntries.forEach((ce, idx) => {
      try {
        const parsedChart = parseChartBytes(ce.bytes, ce.path);
        const name = stripExt(baseName(ce.path));
        difficulties.push({
          slot: idx,
          diffName: chartEntries.length > 1 ? name.toUpperCase().slice(0, 8) : 'CUSTOM',
          level: null,
          sp: null,
          charter: 'Community',
          title: fallbackName || name,
          composer: audioEntry ? stripExt(baseName(audioEntry.path)) : '自定义谱面',
          chartFileName: baseName(ce.path),
          audioFileName: audioEntry ? baseName(audioEntry.path) : null,
          jacketFileName: jacketEntry ? baseName(jacketEntry.path) : null,
          parsedChart,
          audioBytes: audioEntry ? audioEntry.bytes : null,
          jacketBytes: jacketEntry ? jacketEntry.bytes : null,
          jacketUrl: jacketEntry ? makeBlobUrl(jacketEntry.bytes, jacketEntry.path) : null
        });
      } catch (err) {
        errors.push(err.message);
      }
    });
  }

  if (!difficulties.length) {
    throw new Error(
      errors[0] ||
        '未找到可解析的 In Falsus 社区谱面（支持 .10no / .falsum / .zip / 含 if 文件夹 / 明文 .spc / .json）'
    );
  }

  const safeKey = (difficulties[0].title || pkgTitle || 'custom')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .slice(0, 48);

  return {
    id: `${sourceKind}-${safeKey}`,
    title: difficulties[0].title || pkgTitle,
    composer: difficulties[0].composer || pkgComposer,
    sourceKind,
    difficulties
  };
}

function looksBinary10no(bytes) {
  return (
    bytes &&
    bytes.length >= 26 &&
    bytes[0] === 0x31 && // 1
    bytes[1] === 0x30 && // 0
    bytes[2] === 0x4e && // N
    bytes[3] === 0x4f // O
  );
}

/**
 * Parse Chartbox / In-Libertas `.10no` binary container (magic `10NO`).
 * Layout: 4B magic + 2B version + 4B jsonLen + 8B audioLen + 8B jacketLen + JSON + Audio + Jacket.
 */
export function parse10noPackage(bytes, fallbackName = '10no Chart') {
  if (!looksBinary10no(bytes)) {
    throw new Error('无效的 .10no 文件头');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = dv.getUint32(6, true);
  const audioLen = Number(dv.getBigUint64(10, true));
  const jacketLen = Number(dv.getBigUint64(18, true));
  const headerSize = 26;

  if (headerSize + jsonLen > bytes.length) {
    throw new Error('.10no 文件损坏（JSON 长度超出文件大小）');
  }

  const jsonBytes = bytes.subarray(headerSize, headerSize + jsonLen);
  let root;
  try {
    root = JSON.parse(textDecoder.decode(jsonBytes));
  } catch (e) {
    throw new Error(`.10no 内部谱面 JSON 损坏：${e.message}`);
  }
  const audioStart = headerSize + jsonLen;
  const audioBytes =
    audioLen > 0 && audioStart + audioLen <= bytes.length
      ? bytes.slice(audioStart, audioStart + audioLen)
      : null;
  const jacketStart = audioStart + audioLen;
  const jacketBytes =
    jacketLen > 0 && jacketStart + jacketLen <= bytes.length
      ? bytes.slice(jacketStart, jacketStart + jacketLen)
      : null;

  const assets = root.assets || {};
  const meta = root.metadata || {};
  const title = String(meta.song_name || root.chart_id || fallbackName);
  const composer = String(meta.artist_name || 'Unknown');
  const audioFileName = assets.song_file_name || (audioBytes ? 'audio.ogg' : null);
  const jacketFileName = assets.jacket_file_name || (jacketBytes ? 'jacket.webp' : null);
  const jacketUrl = jacketBytes ? makeBlobUrl(jacketBytes, jacketFileName) : null;

  const diffKeyOrder = [
    ['minimal', 0, 'MIN'],
    ['evolved', 1, 'EVO'],
    ['ultimate', 2, 'ULT'],
    ['forbidden', 3, 'FBD']
  ];

  const difficulties = [];
  const diffMap = root.difficulties || {};
  for (const [key, slot, diffName] of diffKeyOrder) {
    const d = diffMap[key];
    if (!d || !Array.isArray(d.notes) || !d.notes.length) continue;

    const timingEvents = Array.isArray(d.timing_events) ? d.timing_events : [];
    const bpm = Number(timingEvents[0]?.bpm) || 120;
    const meter = Number(timingEvents[0]?.numerator) || 4;
    const bpmEvents = timingEvents
      .filter((te) => Number(te?.bpm) > 0)
      .map((te) => ({ timeMs: Math.round(Number(te.time_ms || 0)), bpm: Number(te.bpm) }));

    const groundNotes = [];
    const skyFlicks = [];
    const skySegments = [];

    for (const n of d.notes) {
      if (!n || typeof n !== 'object') continue;
      const side = Number(n.side);
      const kind = Number(n.kind);
      const startMs = Math.round(Number(n.start_ms || 0));
      const endMs = Math.round(Number(n.end_ms ?? startMs));

      if (side === 0 && (kind === 0 || kind === 1)) {
        // Center 4K Tap (0) or Hold (1): start_x is left edge [0..1), start_width is span (0..1]
        const laneStart = clamp(1 + Math.round(Number(n.start_x || 0) * 4), 1, 4);
        const span = clamp(Math.round(Number(n.start_width || 0.25) * 4), 1, 4);
        const laneEnd = clamp(laneStart + span - 1, 1, 4);
        groundNotes.push({
          startMs,
          endMs: kind === 1 ? Math.max(startMs, endMs) : startMs,
          laneStart,
          laneEnd
        });
      } else if ((side === 1 || side === 2) && (kind === 0 || kind === 1)) {
        // Wing Tap/Hold: side 1 = Left Wing (lane 0), side 2 = Right Wing (lane 5)
        const lane = side === 1 ? 0 : 5;
        groundNotes.push({
          startMs,
          endMs: kind === 1 ? Math.max(startMs, endMs) : startMs,
          laneStart: lane,
          laneEnd: lane
        });
      } else if (side === 3 && kind === 2) {
        // Sky Flick
        const x01 = clamp(Number(n.start_x ?? 0.5), 0, 1);
        const w01 = clamp(Math.abs(Number(n.start_width ?? 0.35)), 0.12, 1);
        const aux = Number(n.auxiliary || 0);
        // Bit 0x400 (1024) = left, 0x1000 (4096) = right in Chartbox/In-Libertas .10no
        const dir = aux & 0x400 ? 'left' : aux & 0x1000 || aux & 0x800 ? 'right' : x01 >= 0.5 ? 'left' : 'right';
        skyFlicks.push({
          kind: 'skyFlick',
          startMs,
          endMs: startMs,
          x01,
          w01,
          dir
        });
      } else if (side === 3 && kind === 3) {
        // Sky Field / Hold
        const sx01 = clamp(Number(n.start_x ?? 0.5), 0, 1);
        const sw01 = clamp(Math.abs(Number(n.start_width ?? 0.25)), 0.12, 1);
        const ex01 = clamp(Number(n.end_x ?? sx01), 0, 1);
        const ew01 = clamp(Math.abs(Number(n.end_width ?? sw01)), 0.12, 1);
        skySegments.push({
          group: String(n.group_id ?? '0'),
          startMs,
          endMs: Math.max(startMs, endMs),
          sx01,
          sw01,
          ex01,
          ew01
        });
      }
    }

    const parsedChart = finalizeParsedChart(
      bpm,
      meter,
      0,
      groundNotes,
      skyFlicks,
      skySegments,
      bpmEvents,
      'Chartbox .10no'
    );
    if (Number(d.duration_ms) > parsedChart.durationMs) {
      parsedChart.durationMs = Math.round(Number(d.duration_ms));
    }

    difficulties.push({
      slot,
      diffName,
      level: d.metadata?.rating ?? null,
      sp: null,
      charter: String(d.metadata?.charters || 'Community'),
      title,
      composer,
      chartFileName: `${diffName.toLowerCase()}.10no`,
      audioFileName,
      jacketFileName,
      parsedChart,
      audioBytes,
      jacketBytes,
      jacketUrl
    });
  }

  if (!difficulties.length) {
    throw new Error('该 .10no 包内没有可游玩的谱面难度');
  }

  return {
    id: `10no-${root.chart_id || Date.now().toString(36)}`,
    title,
    composer,
    sourceKind: '10no',
    difficulties
  };
}

/**
 * Import one or more user-selected / dropped files (`.10no`, `.falsum`, `.zip`, folder files, or `.spc` + audio).
 */
export async function importCommunityFiles(files) {
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) throw new Error('未选择任何文件');

  // Detect common non-In-Falsus rhythm game chart formats to give accurate guidance
  const otherGameFile = list.find((f) => /\.(osz|osu|arcpkg|aff|mcz|mc|sm|ssc|qp|bms|bme|bml)$/i.test(f.name));
  if (otherGameFile) {
    throw new Error(
      `「${otherGameFile.name}」属于其他音游谱面格式，当前 BETA 仅支持 In Falsus 社区自制谱（.10no / .falsum / 含 if 或 studio 工程 / 明文 .spc / .json）。`
    );
  }

  // If a Chartbox / In-Libertas `.10no` package is provided, parse directly
  const tenNoFile = list.find((f) => /\.10no$/i.test(f.name));
  if (tenNoFile) {
    const buf = new Uint8Array(await tenNoFile.arrayBuffer());
    return parse10noPackage(buf, stripExt(tenNoFile.name));
  }

  // If only audio files were dropped without any chart/archive
  if (list.every((f) => AUDIO_EXT_RE.test(f.name))) {
    throw new Error(
      `仅检测到音频文件（${list[0].name}），缺少谱面文件。请同时选择谱面与音频，或先导入谱面后再点击「导入/替换音频」。`
    );
  }

  // If a single .falsum or .zip archive is provided, unpack it in memory via fflate
  const archive = list.find((f) => /\.(falsum|zip)$/i.test(f.name));
  if (archive) {
    const buf = new Uint8Array(await archive.arrayBuffer());
    let unzipped;
    try {
      unzipped = unzipSync(buf);
    } catch (e) {
      throw new Error(`压缩包「${archive.name}」解压失败：${e.message}`);
    }
    const fileMap = new Map();
    for (const [entryPath, data] of Object.entries(unzipped)) {
      if (!data || !data.length || entryPath.endsWith('/')) continue;
      fileMap.set(normalizePath(entryPath), data);
    }
    return parsePackageFromFileMap(fileMap, stripExt(archive.name));
  }

  // Otherwise build fileMap from all selected/dropped files (supports webkitdirectory folder upload!)
  const fileMap = new Map();
  let folderName = '';
  for (const f of list) {
    const rel = normalizePath(f.webkitRelativePath || f.name);
    if (!folderName && f.webkitRelativePath) {
      folderName = rel.split('/')[0] || '';
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    fileMap.set(rel, bytes);
  }
  const fallbackName = folderName || stripExt(list[0].name);
  return parsePackageFromFileMap(fileMap, fallbackName);
}

/**
 * Compile a parsed community chart difficulty into a GameEngine-compatible `chart` object.
 * Notes are scaled by `cfg.playRate` and offset by `leadInMs` so `songMs = (engine.time - leadInMs) * rate`.
 */
export function buildCustomChart(diffEntry, cfg, audioDurationMs = 0) {
  const parsed = diffEntry.parsedChart;
  const rate = Math.max(0.25, Math.min(1.5, Number(cfg.playRate || 1.0)));
  const mirror = Boolean(cfg.mirror);
  const enableSky = cfg.customEnableSky !== false;
  const userAudioOffset = Number(cfg.customAudioOffset || 0);
  const effectiveOffsetMs = (parsed.audioOffsetMs || 0) + userAudioOffset;

  const beatMs = (60000 / Math.max(30, parsed.bpm)) / rate;
  const stepMs = beatMs / 4;
  const travelMs = (((cfg.farDistance ?? 72) - (cfg.judgementZ ?? -4.0)) / cfg.speed) * 1000;
  const leadInMs = Math.max(2000, Math.min(3400, travelMs + 400));

  const toChartTime = (rawMs) => leadInMs + Math.max(0, rawMs + effectiveOffsetMs) / rate;

  let nextUid = 1;
  let totalJudgements = 0;
  let maxEndTime = leadInMs;

  const notes = [];
  for (const gn of parsed.groundNotes) {
    const laneStart = mirror ? 5 - gn.laneEnd : gn.laneStart;
    const laneEnd = mirror ? 5 - gn.laneStart : gn.laneEnd;
    const time = toChartTime(gn.startMs);
    const endTime = toChartTime(gn.endMs);
    const duration = Math.max(0, endTime - time);
    const span = laneEnd - laneStart + 1;
    const isWide = span > 1;
    const isHold = duration > 10;
    const isSide = laneStart === 0 || laneEnd === 5;

    const ticks = [];
    if (isHold) {
      const beats = duration / beatMs;
      const tickCount = Math.max(1, Math.ceil(beats * 2));
      for (let t = 1; t <= tickCount; t++) {
        const frac = t / tickCount;
        const tickTime =
          t === tickCount
            ? Math.max(time + duration * 0.5, endTime - Math.min(28, stepMs * 0.18))
            : time + duration * frac;
        ticks.push({ time: tickTime, resolved: false, hit: false });
      }
    }

    const centerLane = Math.round((laneStart + laneEnd) / 2);
    const midi = laneToMidi(centerLane, 0, 'none');
    const midis = [];
    for (let l = laneStart; l <= laneEnd; l++) midis.push(laneToMidi(l, 0, 'none'));

    notes.push({
      uid: nextUid++,
      rawTimeMs: gn.startMs,
      rawEndMs: gn.endMs,
      time,
      endTime,
      duration,
      laneStart,
      laneEnd,
      span,
      isWide,
      isSide,
      isHold,
      ticks,
      midi,
      midis,
      exerciseId: diffEntry.chartFileName,
      exerciseName: diffEntry.title,
      tag: diffEntry.diffName,
      direction: 'up',
      repeat: 1,
      cycle: 1,
      state: 'pending',
      headJudged: false,
      headResult: null,
      headError: null,
      lastHeldTime: -Infinity,
      dropped: false
    });

    totalJudgements += 1 + ticks.length;
    if (endTime > maxEndTime) maxEndTime = endTime;
  }

  notes.sort((a, b) => a.time - b.time || a.laneStart - b.laneStart);
  assignFingering(notes);

  const skyNotes = [];
  if (enableSky && parsed.skyNotes.length) {
    const flip = mirror ? -1 : 1;
    for (const sn of parsed.skyNotes) {
      if (sn.kind === 'skyFlick') {
        const t0 = toChartTime(sn.startMs);
        const x = clamp((sn.x01 - 0.5) * 2 * flip, -0.92, 0.92);
        const halfWidth = clamp(sn.w01 * 0.95, 0.22, 0.55);
        const dir = mirror ? (sn.dir === 'left' ? 'right' : 'left') : sn.dir;
        skyNotes.push({
          uid: nextUid++,
          rawTimeMs: sn.startMs,
          rawEndMs: sn.startMs,
          kind: 'skyFlick',
          time: t0,
          endTime: t0,
          duration: 0,
          x,
          halfWidth,
          dir,
          state: 'pending',
          headJudged: false,
          headResult: null,
          headError: null,
          cycle: 1
        });
        totalJudgements += 1;
        if (t0 > maxEndTime) maxEndTime = t0;
      } else if (sn.kind === 'skyHold' && sn.nodes?.length >= 2) {
        const nodes = sn.nodes.map((nd) => ({
          time: toChartTime(nd.timeMs),
          x: clamp((nd.x01 - 0.5) * 2 * flip, -0.92, 0.92),
          halfWidth: clamp(nd.w01 * 0.95, 0.18, 0.55)
        }));
        const t0 = nodes[0].time;
        const tEnd = nodes[nodes.length - 1].time;
        const dur = Math.max(1, tEnd - t0);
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
        skyNotes.push({
          uid: nextUid++,
          rawTimeMs: sn.startMs,
          rawEndMs: sn.endMs,
          kind: 'skyHold',
          time: t0,
          endTime: tEnd,
          duration: dur,
          x: nodes[0].x,
          halfWidth: nodes[0].halfWidth,
          endHalfWidth: nodes[nodes.length - 1].halfWidth,
          nodes,
          ticks,
          state: 'pending',
          headJudged: false,
          headResult: null,
          dropped: false,
          lastInsideTime: -Infinity,
          cycle: 1
        });
        totalJudgements += 1 + ticks.length;
        if (tEnd > maxEndTime) maxEndTime = tEnd;
      }
    }
    skyNotes.sort((a, b) => a.time - b.time);
  }

  const baseDurationMs = Math.max(parsed.durationMs, audioDurationMs || 0);
  const endMs = Math.max(maxEndTime + 1200, leadInMs + baseDurationMs / rate);
  const lvLabel = diffEntry.sp ? String(diffEntry.sp) : diffEntry.level != null ? String(diffEntry.level) : 'BETA';

  return {
    isCustom: true,
    hasAudioTrack: Boolean(diffEntry.audioBytes),
    hasSkyNotes: skyNotes.length > 0,
    leadInMs,
    baseDurationMs,
    audioOffsetMs: effectiveOffsetMs,
    notes,
    skyNotes,
    sections: [
      {
        time: 0,
        id: diffEntry.chartFileName,
        name: `${diffEntry.charter || 'Community'}`,
        song: diffEntry.title,
        diff: diffEntry.diffName,
        constant: Number(diffEntry.level) || 0,
        pttLabel: `自制谱 · ${diffEntry.diffName}`,
        lvLabel,
        tag: diffEntry.diffName,
        category: 'custom',
        isHighDiff: true,
        fingeringTip: '自制谱模式：可随时拖动底部进度条跳转任意片段反复攻克难点。',
        effectiveBpm: Math.round(parsed.bpm * rate),
        direction: 'up',
        repeat: 1,
        cycle: 1,
        shift: 0
      }
    ],
    stepMs,
    beatMs,
    effectiveBpm: parsed.bpm * rate,
    baseBpm: parsed.bpm,
    start: leadInMs,
    end: endMs,
    totalJudgements: Math.max(1, totalJudgements),
    nextCursor: endMs,
    nextUid,
    cycleCount: 1,
    playMode: 'custom'
  };
}

export function formatTimeMs(ms) {
  const safe = Math.max(0, Math.round(Number(ms) || 0));
  const totalSec = Math.floor(safe / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

/**
 * Build a millisecond-accurate ~12s live 3D preview slice for an imported community chart.
 */
export function buildCustomPreviewEvents(diffEntry, cfg, startSongMs = 0) {
  if (!diffEntry?.parsedChart) return null;
  const parsed = diffEntry.parsedChart;
  const mirror = Boolean(cfg.mirror);
  const enableSky = cfg.customEnableSky !== false;
  const rate = Math.max(0.25, Math.min(1.5, Number(cfg.playRate || 1.0)));

  // Pick a dense, interesting window starting at startSongMs (or first note if startSongMs === 0)
  let winStart = Math.max(0, Number(startSongMs) || 0);
  if (winStart === 0) {
    const firstG = parsed.groundNotes[0]?.startMs ?? Infinity;
    const firstS = enableSky ? (parsed.skyNotes[0]?.startMs ?? Infinity) : Infinity;
    const earliest = Math.min(firstG, firstS);
    if (Number.isFinite(earliest) && earliest > 1500) {
      winStart = Math.max(0, earliest - 800);
    }
  }

  const rawWindowMs = 12000;
  const winEnd = winStart + rawWindowMs;

  const events = [];
  for (const gn of parsed.groundNotes) {
    if (gn.endMs < winStart) continue;
    if (gn.startMs > winEnd) break;
    const laneStart = mirror ? 5 - gn.laneEnd : gn.laneStart;
    const laneEnd = mirror ? 5 - gn.laneStart : gn.laneEnd;
    const span = laneEnd - laneStart + 1;
    const relStart = Math.max(0, gn.startMs - winStart) / rate;
    const relEnd = Math.max(relStart, (Math.min(winEnd, gn.endMs) - winStart) / rate);
    const durMs = Math.max(0, relEnd - relStart);
    events.push({
      timeMs: relStart,
      durMs,
      laneStart,
      laneEnd,
      span,
      isWide: span > 1,
      isSide: laneStart === 0 || laneEnd === 5,
      isHold: durMs > 10
    });
  }

  const skyEvents = [];
  if (enableSky && parsed.skyNotes?.length) {
    const flip = mirror ? -1 : 1;
    for (const sn of parsed.skyNotes) {
      if (sn.endMs < winStart) continue;
      if (sn.startMs > winEnd) break;
      if (sn.kind === 'skyFlick') {
        const relStart = Math.max(0, sn.startMs - winStart) / rate;
        skyEvents.push({
          kind: 'skyFlick',
          timeMs: relStart,
          durMs: 0,
          x: clamp((sn.x01 - 0.5) * 2 * flip, -0.92, 0.92),
          halfWidth: clamp(sn.w01 * 0.95, 0.22, 0.55),
          dir: mirror ? (sn.dir === 'left' ? 'right' : 'left') : sn.dir
        });
      } else if (sn.kind === 'skyHold' && sn.nodes?.length >= 2) {
        const relStart = Math.max(0, sn.startMs - winStart) / rate;
        const relEnd = Math.max(relStart + 40, (Math.min(winEnd, sn.endMs) - winStart) / rate);
        const nodes = sn.nodes.map((nd) => ({
          timeMs: (nd.timeMs - winStart) / rate,
          x: clamp((nd.x01 - 0.5) * 2 * flip, -0.92, 0.92),
          halfWidth: clamp(nd.w01 * 0.95, 0.18, 0.55)
        }));
        skyEvents.push({
          kind: 'skyHold',
          timeMs: relStart,
          durMs: Math.max(40, relEnd - relStart),
          x: nodes[0].x,
          xEnd: nodes[nodes.length - 1].x,
          halfWidth: nodes[0].halfWidth,
          endHalfWidth: nodes[nodes.length - 1].halfWidth,
          nodes
        });
      }
    }
  }

  return {
    isMs: true,
    cycleMs: Math.max(3000, rawWindowMs / rate + 800),
    events,
    skyEvents
  };
}

// ==================== INDEXEDDB SAVED CHART LIBRARY ====================
const CUSTOM_IDB_NAME = 'in-falsus-custom-charts-v1';
const CUSTOM_IDB_STORE = 'packages';

function openCustomDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(CUSTOM_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CUSTOM_IDB_STORE)) {
        db.createObjectStore(CUSTOM_IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function saveCustomPackageToIdb(pkg) {
  if (!pkg?.id) return;
  try {
    const db = await openCustomDb();
    const record = {
      id: pkg.id,
      title: pkg.title,
      composer: pkg.composer,
      sourceKind: pkg.sourceKind,
      savedAt: Date.now(),
      difficulties: (pkg.difficulties || []).map((d) => ({
        slot: d.slot,
        diffName: d.diffName,
        level: d.level,
        sp: d.sp,
        charter: d.charter,
        title: d.title,
        composer: d.composer,
        chartFileName: d.chartFileName,
        audioFileName: d.audioFileName,
        jacketFileName: d.jacketFileName,
        parsedChart: d.parsedChart,
        audioBytes: d.audioBytes || null,
        jacketBytes: d.jacketBytes || null
      }))
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CUSTOM_IDB_STORE, 'readwrite');
      tx.objectStore(CUSTOM_IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota or private mode errors gracefully
  }
}

export async function loadAllCustomPackagesFromIdb() {
  try {
    const db = await openCustomDb();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction(CUSTOM_IDB_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    records.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return records.map((rec) => ({
      ...rec,
      difficulties: (rec.difficulties || []).map((d) => ({
        ...d,
        jacketUrl: d.jacketBytes ? makeBlobUrl(d.jacketBytes, d.jacketFileName) : null
      }))
    }));
  } catch {
    return [];
  }
}

export async function deleteCustomPackageFromIdb(id) {
  if (!id) return;
  try {
    const db = await openCustomDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CUSTOM_IDB_STORE, 'readwrite');
      tx.objectStore(CUSTOM_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

// ==================== CUSTOM BACKGROUND IMAGE PERSISTENCE ====================
const BG_IDB_NAME = 'in-falsus-custom-bg-v1';
const BG_IDB_STORE = 'bg';

function openBgDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(BG_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BG_IDB_STORE)) {
        db.createObjectStore(BG_IDB_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomBgToIdb(bytes, mime, name) {
  try {
    const db = await openBgDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(BG_IDB_STORE, 'readwrite');
      tx.objectStore(BG_IDB_STORE).put({ key: 'user-bg', bytes, mime, name, savedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function loadCustomBgFromIdb() {
  try {
    const db = await openBgDb();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction(BG_IDB_STORE, 'readonly');
      const req = tx.objectStore(BG_IDB_STORE).get('user-bg');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!rec?.bytes) return null;
    const url = URL.createObjectURL(new Blob([rec.bytes], { type: rec.mime || 'image/jpeg' }));
    return { url, name: rec.name || '本地图片' };
  } catch {
    return null;
  }
}
