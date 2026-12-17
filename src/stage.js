import * as THREE from 'three';
import { sampleSkyHoldHalfWidth, sampleSkyHoldX } from './patterns.js';

export const CENTER_LANE_WIDTH = 1.14;
export const CENTER_HALF_W = CENTER_LANE_WIDTH * 2;
const WING_WIDTH = 1.44;
export const WING_GAP = 0.035;
const DECK_PAST_LINE = 6.5;
export const SKY_Y = 1.92;
export const SKY_HALF_W = CENTER_HALF_W * 1.16;

/**
 * Exact In Falsus beveled wedge-prism geometry (unit-sized: X in [-0.5, 0.5], Y in [0, 1], Z in [-0.5, 0.5])
 * Modeled from the real game's `note1` mesh:
 *   - Front leading edge at z = +0.5 touches the deck (y = 0)
 *   - Slopes smoothly up to y = 1.0 at z = +0.36 (front chamfer)
 *   - Flat glowing crystal top face from z = +0.36 to z = -0.5
 *   - Clean vertical rear face at z = -0.5
 * UV v=0 at rear (-0.5), v=1 at front (+0.5) so top & chamfer share seamless front-to-back texture!
 */
function createBeveledNoteGeometry() {
  const geo = new THREE.BufferGeometry();
  const zBack = -0.5;
  const zSlope = 0.36;
  const zFront = 0.5;

  const positions = [];
  const uvs = [];

  const pushQuad = (a, b, c, d, uva, uvb, uvc, uvd) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(...uva, ...uvb, ...uvc, ...uva, ...uvc, ...uvd);
  };

  // Top flat crystal face (y = 1, CCW from above -> +Y normal!)
  pushQuad(
    [-0.5, 1, zBack],
    [-0.5, 1, zSlope],
    [0.5, 1, zSlope],
    [0.5, 1, zBack],
    [0, 1],
    [0, 0.14],
    [1, 0.14],
    [1, 1]
  );

  // Front beveled chamfer slope (y: 1 -> 0, z: zSlope -> zFront, faces +Y/+Z toward camera!)
  pushQuad(
    [-0.5, 1, zSlope],
    [-0.5, 0, zFront],
    [0.5, 0, zFront],
    [0.5, 1, zSlope],
    [0, 0.14],
    [0, 0],
    [1, 0],
    [1, 0.14]
  );

  // Rear vertical face (z = zBack)
  pushQuad(
    [0.5, 1, zBack],
    [0.5, 0, zBack],
    [-0.5, 0, zBack],
    [-0.5, 1, zBack],
    [1, 1],
    [1, 0.92],
    [0, 0.92],
    [0, 1]
  );

  // Left side trapezoid
  pushQuad(
    [-0.5, 1, zBack],
    [-0.5, 0, zBack],
    [-0.5, 0, zFront],
    [-0.5, 1, zSlope],
    [0, 1],
    [0, 1],
    [0, 0],
    [0, 0.14]
  );

  // Right side trapezoid
  pushQuad(
    [0.5, 1, zSlope],
    [0.5, 0, zFront],
    [0.5, 0, zBack],
    [0.5, 1, zBack],
    [1, 0.14],
    [1, 0],
    [1, 1],
    [1, 1]
  );

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

// ==================== AUTHENTIC IN FALSUS PROCEDURAL TEXTURES ====================

function createCenterLaneTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d');

  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, '#0c141b');
  grad.addColorStop(0.12, '#14212b');
  grad.addColorStop(0.5, '#1a2a35');
  grad.addColorStop(0.88, '#14212b');
  grad.addColorStop(1, '#0c141b');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 512);

  // Dark beveled lane dividers
  g.fillStyle = 'rgba(0,0,0,0.6)';
  g.fillRect(0, 0, 10, 512);
  g.fillRect(246, 0, 10, 512);

  // Crisp cyan-silver edge highlights
  g.fillStyle = 'rgba(130, 230, 235, 0.22)';
  g.fillRect(10, 0, 3, 512);
  g.fillRect(243, 0, 3, 512);

  // Signature In Falsus twin luminous center guide rails
  g.fillStyle = 'rgba(175, 238, 244, 0.24)';
  g.fillRect(114, 0, 3, 512);
  g.fillRect(139, 0, 3, 512);
  g.fillStyle = 'rgba(105, 225, 235, 0.06)';
  g.fillRect(117, 0, 22, 512);

  g.fillStyle = 'rgba(130, 220, 225, 0.05)';
  for (let y = 0; y < 512; y += 64) {
    g.fillRect(12, y, 232, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 16);
  tex.anisotropy = 8;
  return tex;
}

function createWingLaneTexture(side) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d');

  const isLeft = side === 'left';
  const grad = g.createLinearGradient(0, 0, 256, 0);
  if (isLeft) {
    grad.addColorStop(0, '#1c1a31');
    grad.addColorStop(0.5, '#2a2646');
    grad.addColorStop(1, '#1a182d');
  } else {
    grad.addColorStop(0, '#341825');
    grad.addColorStop(0.5, '#4d2334');
    grad.addColorStop(1, '#2d141f');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 512);

  // Longitudinal ribbed/fluted grooves matching game screenshot
  const ribCount = 14;
  const ribW = 224 / ribCount;
  for (let i = 0; i < ribCount; i++) {
    const x = 16 + i * ribW;
    g.fillStyle = 'rgba(0, 0, 0, 0.28)';
    g.fillRect(x, 0, ribW * 0.36, 512);
    g.fillStyle = isLeft ? 'rgba(170, 155, 255, 0.09)' : 'rgba(255, 165, 190, 0.09)';
    g.fillRect(x + ribW * 0.42, 0, ribW * 0.22, 512);
  }

  const outerGlow = isLeft ? 'rgba(176, 150, 255, 0.85)' : 'rgba(246, 145, 172, 0.85)';
  const innerLine = isLeft ? 'rgba(145, 130, 220, 0.42)' : 'rgba(225, 135, 160, 0.42)';
  if (isLeft) {
    g.fillStyle = outerGlow;
    g.fillRect(4, 0, 8, 512);
    g.fillStyle = innerLine;
    g.fillRect(246, 0, 6, 512);
  } else {
    g.fillStyle = innerLine;
    g.fillRect(4, 0, 6, 512);
    g.fillStyle = outerGlow;
    g.fillRect(244, 0, 8, 512);
  }

  g.fillStyle = isLeft ? 'rgba(180, 165, 255, 0.055)' : 'rgba(255, 175, 195, 0.055)';
  for (let y = 0; y < 512; y += 64) {
    g.fillRect(12, y, 232, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 16);
  tex.anisotropy = 8;
  return tex;
}

function createReceptorTexture(accentHex, bgHex) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 256, 256);

  g.beginPath();
  g.moveTo(14, 16);
  g.lineTo(242, 16);
  g.lineTo(242, 210);
  g.lineTo(212, 244);
  g.lineTo(44, 244);
  g.lineTo(14, 210);
  g.closePath();

  const grad = g.createLinearGradient(0, 16, 0, 244);
  grad.addColorStop(0, 'rgba(18, 28, 36, 0.14)');
  grad.addColorStop(0.55, bgHex);
  grad.addColorStop(1, 'rgba(30, 50, 62, 0.78)');
  g.fillStyle = grad;
  g.fill();

  g.lineWidth = 4;
  g.strokeStyle = accentHex;
  g.stroke();

  g.beginPath();
  g.moveTo(46, 240);
  g.lineTo(210, 240);
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(220, 255, 255, 0.72)';
  g.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

/**
 * Authentic In Falsus Small Floor Tap (`notes_track_matid_floornote_AlbedoTransparency`):
 *   - Top (y=0 -> rear): darker teal-blue recessed cap (#367c93 -> #4a9cb4)
 *   - Middle-to-bottom (front leading edge): luminous electric sky-blue (#56b8ff -> #72d6ff)
 *   - Razor-bright pure white vertical center light spine bisecting front half
 *   - Crisp bright ice-white outer side rails + glowing pale-cyan front leading rim
 */
function createFloorTapTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');

  // Front-to-back vertical gradient (y=0 is rear, y=256 is front leading edge)
  const bg = g.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0, '#3a849c');
  bg.addColorStop(0.32, '#4ea6c2');
  bg.addColorStop(0.42, '#5cc0ff');
  bg.addColorStop(0.84, '#7cd8ff');
  bg.addColorStop(1, '#e8feff');
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 256);

  // Horizontal blue body sheen shading left-to-right
  const hGrad = g.createLinearGradient(0, 0, 256, 0);
  hGrad.addColorStop(0, 'rgba(20, 75, 130, 0.35)');
  hGrad.addColorStop(0.22, 'rgba(110, 210, 255, 0.15)');
  hGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.42)');
  hGrad.addColorStop(0.78, 'rgba(110, 210, 255, 0.15)');
  hGrad.addColorStop(1, 'rgba(20, 75, 130, 0.35)');
  g.fillStyle = hGrad;
  g.fillRect(0, 0, 256, 256);

  // Subtle recessed dark teal rear band (top 36%)
  g.fillStyle = 'rgba(16, 62, 84, 0.32)';
  g.fillRect(14, 8, 228, 86);

  // Signature razor-bright pure white vertical center light spine!
  const spineGlow = g.createLinearGradient(102, 0, 154, 0);
  spineGlow.addColorStop(0, 'rgba(130, 240, 255, 0)');
  spineGlow.addColorStop(0.35, 'rgba(200, 252, 255, 0.65)');
  spineGlow.addColorStop(0.5, 'rgba(255, 255, 255, 1)');
  spineGlow.addColorStop(0.65, 'rgba(200, 252, 255, 0.65)');
  spineGlow.addColorStop(1, 'rgba(130, 240, 255, 0)');
  g.fillStyle = spineGlow;
  g.fillRect(102, 56, 52, 200);

  g.fillStyle = '#ffffff';
  g.fillRect(122, 82, 12, 174);

  // Crisp bright ice-white outer side borders & front rim
  g.fillStyle = '#ebffff';
  g.fillRect(0, 0, 12, 256);
  g.fillRect(244, 0, 12, 256);
  g.fillRect(0, 240, 256, 16);

  // Subtle dark outline at very top rear edge for clean separation between rapid 16th notes
  g.fillStyle = 'rgba(8, 24, 38, 0.85)';
  g.fillRect(0, 0, 256, 6);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Authentic In Falsus Wide Floor Tap (`notes_track_matid_floornote-span_AlbedoTransparency`):
 *   - Rear (top 40%): radiant mint-teal crystal body (#46c9c1 -> #63ded6) with double horizontal light bands
 *   - Front half (bottom 60%): gleaming PURE ICE-WHITE crystal glow (#f2ffff -> #ffffff)!
 *   - Unmistakably distinct from blue single-lane taps while 100% authentic to In Falsus!
 */
function createWideTapTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');

  // Vertical mint-teal to pure gleaming white gradient
  const bg = g.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0, '#3cbab3');
  bg.addColorStop(0.28, '#53d2ca');
  bg.addColorStop(0.45, '#99ece6');
  bg.addColorStop(0.62, '#ecffff');
  bg.addColorStop(1, '#ffffff');
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 256);

  // Soft horizontal mint-white glow ribs across transition zone
  g.fillStyle = 'rgba(255, 255, 255, 0.55)';
  g.fillRect(16, 76, 480, 14);
  g.fillStyle = 'rgba(255, 255, 255, 0.72)';
  g.fillRect(16, 102, 480, 16);

  // Crisp bright pure-white outer side rails
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 16, 256);
  g.fillRect(496, 0, 16, 256);

  // Subtle teal side-edge inner bevels so multi-lane span reads razor-sharp
  g.fillStyle = 'rgba(30, 130, 135, 0.45)';
  g.fillRect(16, 0, 6, 118);
  g.fillRect(490, 0, 6, 118);

  // Crisp dark-teal rear boundary line for stacked-wide readability
  g.fillStyle = 'rgba(12, 58, 66, 0.85)';
  g.fillRect(0, 0, 512, 7);

  // Subtle bright mint front rim highlight
  g.fillStyle = '#d4fffe';
  g.fillRect(0, 244, 512, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Authentic In Falsus Side Wing Tap (`wallnote` = violet Shift / `wallnote_alt` = rose Space):
 *   - 5 glowing longitudinal ribbed bands
 *   - Razor-bright horizontal white-tinted front impact glow bar with upward triangular flares
 *   - Crisp pure white outer edge borders
 */
function createWallTapTexture(side) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  const isLeft = side === 'left';

  const bg = g.createLinearGradient(0, 0, 0, 256);
  if (isLeft) {
    bg.addColorStop(0, '#7d5ef2');
    bg.addColorStop(0.38, '#956eff');
    bg.addColorStop(0.45, '#be8cff');
    bg.addColorStop(1, '#c99aff');
  } else {
    bg.addColorStop(0, '#ce5492');
    bg.addColorStop(0.38, '#e367a4');
    bg.addColorStop(0.45, '#f287b8');
    bg.addColorStop(1, '#f79bc5');
  }
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 256);

  // 5 luminous longitudinal fluted bands (signature wallnote texture!)
  const bandCount = 5;
  const innerW = 228;
  const step = innerW / bandCount;
  for (let i = 0; i < bandCount; i++) {
    const cx = 14 + (i + 0.5) * step;
    const ribGrad = g.createLinearGradient(cx - step * 0.45, 0, cx + step * 0.45, 0);
    ribGrad.addColorStop(0, 'rgba(30, 10, 55, 0.22)');
    ribGrad.addColorStop(0.5, isLeft ? 'rgba(235, 210, 255, 0.42)' : 'rgba(255, 225, 238, 0.42)');
    ribGrad.addColorStop(1, 'rgba(30, 10, 55, 0.22)');
    g.fillStyle = ribGrad;
    g.fillRect(cx - step * 0.45, 96, step * 0.9, 160);

    // Subtle upward triangular light flare above the horizontal glow stripe
    g.beginPath();
    g.moveTo(cx - step * 0.34, 106);
    g.lineTo(cx, 48);
    g.lineTo(cx + step * 0.34, 106);
    g.closePath();
    g.fillStyle = isLeft ? 'rgba(240, 215, 255, 0.34)' : 'rgba(255, 225, 240, 0.34)';
    g.fill();
  }

  // Razor-bright horizontal impact glow line across the middle-front
  const barGlow = g.createLinearGradient(0, 92, 0, 120);
  barGlow.addColorStop(0, 'rgba(255,255,255,0)');
  barGlow.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  barGlow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = barGlow;
  g.fillRect(10, 92, 236, 28);

  // Subtle dot-matrix accent near rear section
  g.fillStyle = isLeft ? 'rgba(55, 25, 110, 0.38)' : 'rgba(110, 20, 65, 0.38)';
  for (let y = 26; y <= 84; y += 16) {
    for (let x = 22; x <= 234; x += 18) {
      g.fillRect(x, y, 3, 3);
    }
  }

  // Crisp pure white outer borders + rear edge contrast line
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 12, 256);
  g.fillRect(244, 0, 12, 256);
  g.fillStyle = isLeft ? 'rgba(30, 15, 65, 0.8)' : 'rgba(70, 14, 42, 0.8)';
  g.fillRect(0, 0, 256, 6);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Authentic In Falsus Hold Ribbon (`notes_track_matid_notehold_AlbedoTransparency_*`):
 *   - Thick bright glowing pure-white outer borders on left & right
 *   - Twin glossy metallic-crystal parallel columns
 *   - Deep dark recessed center groove/channel running down the middle
 *   - Subtle horizontal micro-scanlines
 */
function createHoldRibbonTexture(type) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');

  let colDark, colMid, colLight, groove, outerGlow, outerSolid;
  if (type === 'wide') {
    // Mint-teal + pure white Wide Hold matching floornote-span!
    colDark = '#2ea8a0';
    colMid = '#4ad6cc';
    colLight = '#9cf5ee';
    groove = '#124a4c';
    outerGlow = 'rgba(225, 255, 254, 0.96)';
    outerSolid = '#ffffff';
  } else if (type === 'left') {
    // Vivid Violet Shift Hold matching notehold_Wall!
    colDark = '#6f42e8';
    colMid = '#9062ff';
    colLight = '#bfa0ff';
    groove = '#211552';
    outerGlow = 'rgba(242, 232, 255, 0.96)';
    outerSolid = '#ffffff';
  } else if (type === 'right') {
    // Vivid Rose-Magenta Space Hold matching notehold_alt_Wall!
    colDark = '#c23a78';
    colMid = '#e45897';
    colLight = '#f795c0';
    groove = '#4f1530';
    outerGlow = 'rgba(255, 232, 240, 0.96)';
    outerSolid = '#ffffff';
  } else {
    // Glossy Sky-Cyan Center Floor Hold matching notehold_Floor!
    colDark = '#2587bd';
    colMid = '#3db0e8';
    colLight = '#7cd7ff';
    groove = '#123952';
    outerGlow = 'rgba(220, 252, 255, 0.96)';
    outerSolid = '#f2ffff';
  }

  // Soft white glowing outer halo margins
  g.fillStyle = outerGlow;
  g.fillRect(0, 0, 256, 256);

  // Left glossy column (x: 24..114)
  const leftCol = g.createLinearGradient(24, 0, 114, 0);
  leftCol.addColorStop(0, colDark);
  leftCol.addColorStop(0.28, colLight);
  leftCol.addColorStop(0.68, colMid);
  leftCol.addColorStop(1, colDark);
  g.fillStyle = leftCol;
  g.fillRect(24, 0, 90, 256);

  // Right glossy column (x: 142..232)
  const rightCol = g.createLinearGradient(142, 0, 232, 0);
  rightCol.addColorStop(0, colDark);
  rightCol.addColorStop(0.32, colMid);
  rightCol.addColorStop(0.72, colLight);
  rightCol.addColorStop(1, colDark);
  g.fillStyle = rightCol;
  g.fillRect(142, 0, 90, 256);

  // Deep dark recessed center channel/groove (x: 114..142) — iconic In Falsus hold look!
  const grooveGrad = g.createLinearGradient(114, 0, 142, 0);
  grooveGrad.addColorStop(0, colDark);
  grooveGrad.addColorStop(0.25, groove);
  grooveGrad.addColorStop(0.75, groove);
  grooveGrad.addColorStop(1, colDark);
  g.fillStyle = grooveGrad;
  g.fillRect(114, 0, 28, 256);

  // Subtle horizontal scanlines across both columns
  g.fillStyle = 'rgba(255, 255, 255, 0.12)';
  for (let y = 0; y < 256; y += 16) {
    g.fillRect(26, y, 86, 2);
    g.fillRect(144, y, 86, 2);
  }

  // Crisp bright pure-white outer edges + inner white highlight lines
  g.fillStyle = outerSolid;
  g.fillRect(0, 0, 18, 256);
  g.fillRect(238, 0, 18, 256);
  g.fillStyle = 'rgba(255,255,255,0.65)';
  g.fillRect(22, 0, 3, 256);
  g.fillRect(231, 0, 3, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createHorizonGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(256, 256, 12, 256, 256, 250);
  grad.addColorStop(0, 'rgba(130, 110, 255, 0.42)');
  grad.addColorStop(0.32, 'rgba(72, 165, 225, 0.24)');
  grad.addColorStop(0.65, 'rgba(110, 48, 128, 0.10)');
  grad.addColorStop(1, 'rgba(6, 9, 18, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  return new THREE.CanvasTexture(c);
}

function createGlowBeamTexture(rgbaTop, rgbaBot) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, rgbaTop);
  grad.addColorStop(0.75, rgbaBot);
  grad.addColorStop(1, 'rgba(255,255,255,0.95)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 256);
  return new THREE.CanvasTexture(c);
}

/**
 * Authentic In Falsus Sky Flick wing texture (inspired by FlickNote-Base + FlickNote-Core):
 * Low-profile, tapered luminous comet fin with transparent upper-rear area so dense
 * sky flicks NEVER block ground notes behind them, paired with crisp directional chevrons.
 */
/**
 * Authentic In Falsus Sky Flick texture (1:1 matched to real gameplay screenshot + FlickNote-Base / FlickNoteR-Base):
 * Lies FLAT on the horizontal sky plane (XZ), extending backward (-Z) on the swipe side with a dramatic
 * concave swept blade silhouette — ZERO vertical wall, so dense flicks NEVER block ground notes!
 *   - Left Flick  : Vibrant Luminous Gold (#ffbc0a -> #ffe240 -> #fff9be rim)
 *   - Right Flick : Vibrant Luminous Emerald-Mint (#10c478 -> #3cf0a2 -> #c8ffea rim)
 */
function createSkyFlickTexture(dir) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  const isLeft = dir === 'left';

  g.clearRect(0, 0, 512, 256);

  // UV layout on horizontal XZ plane (rotation.x = -PI/2):
  //   y = 256 is FRONT leading edge (toward player, exact timing z = 0)
  //   y = 0   is REAR tip (extending backward into -Z along the track)
  //   x = 0   is LEFT edge, x = 512 is RIGHT edge
  g.save();
  g.beginPath();
  if (isLeft) {
    // Sleek, elongated swept gold blade: slender pointed rear tip sweeping smoothly into a crisp concave arc
    g.moveTo(4, 252);
    g.lineTo(14, 6);
    g.lineTo(58, 6);
    g.bezierCurveTo(78, 134, 185, 206, 508, 228);
    g.lineTo(508, 252);
  } else {
    g.moveTo(508, 252);
    g.lineTo(498, 6);
    g.lineTo(454, 6);
    g.bezierCurveTo(434, 134, 327, 206, 4, 228);
    g.lineTo(4, 252);
  }
  g.closePath();

  // Rich luminous body gradient matching the real game's vibrant gold / emerald glow
  const grad = g.createLinearGradient(isLeft ? 0 : 512, 256, isLeft ? 512 : 0, 0);
  if (isLeft) {
    grad.addColorStop(0, 'rgba(255, 218, 52, 0.96)');
    grad.addColorStop(0.42, 'rgba(255, 196, 16, 0.94)');
    grad.addColorStop(0.78, 'rgba(246, 174, 8, 0.88)');
    grad.addColorStop(1, 'rgba(255, 224, 72, 0.92)');
  } else {
    grad.addColorStop(0, 'rgba(92, 255, 198, 0.96)');
    grad.addColorStop(0.42, 'rgba(36, 224, 152, 0.94)');
    grad.addColorStop(0.78, 'rgba(18, 184, 122, 0.88)');
    grad.addColorStop(1, 'rgba(118, 255, 212, 0.92)');
  }
  g.fillStyle = grad;
  g.fill();

  // Soft radiant bloom near the front-leading corner (exact match to in-game screenshot!)
  const bx = isLeft ? 74 : 438;
  const bloom = g.createRadialGradient(bx, 205, 8, bx, 205, 135);
  bloom.addColorStop(0, isLeft ? 'rgba(255, 252, 220, 0.88)' : 'rgba(228, 255, 245, 0.88)');
  bloom.addColorStop(0.5, isLeft ? 'rgba(255, 234, 124, 0.35)' : 'rgba(136, 255, 214, 0.35)');
  bloom.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = bloom;
  g.fill();

  // Crisp glowing pale-gold / icy-mint rim along the entire blade contour
  g.strokeStyle = isLeft ? 'rgba(255, 248, 176, 0.96)' : 'rgba(196, 255, 236, 0.96)';
  g.lineWidth = 7;
  g.lineJoin = 'round';
  g.stroke();
  g.restore();

  // Razor-bright pure-white core highlight along the exact front timing edge (y = 240..254)
  const frontCore = g.createLinearGradient(isLeft ? 0 : 512, 0, isLeft ? 512 : 0, 0);
  frontCore.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
  frontCore.addColorStop(0.55, isLeft ? 'rgba(255, 244, 152, 0.92)' : 'rgba(170, 255, 228, 0.92)');
  frontCore.addColorStop(1, isLeft ? 'rgba(255, 200, 38, 0.55)' : 'rgba(42, 216, 148, 0.55)');
  g.fillStyle = frontCore;
  g.fillRect(6, 238, 500, 14);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Authentic In Falsus 3D faceted FlickNoteCap texture (inspired by L_FlickNoteCapR.png):
 * Swallowtail arrow cap with bright pure-white glowing center spine and crisp bevel edges.
 */
function createSkyFlickCapTexture(dir) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  const isLeft = dir === 'left';

  const grad = g.createLinearGradient(0, 0, 256, 0);
  if (isLeft) {
    grad.addColorStop(0, '#ffe659');
    grad.addColorStop(0.5, '#f4c830');
    grad.addColorStop(1, '#fff39e');
  } else {
    grad.addColorStop(0, '#72ffd2');
    grad.addColorStop(0.5, '#28c488');
    grad.addColorStop(1, '#a6ffe2');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);

  // Horizontal bright pure-white glowing center spine (iconic FlickNoteCap look!)
  const spine = g.createLinearGradient(0, 82, 0, 174);
  spine.addColorStop(0, 'rgba(255, 255, 255, 0)');
  spine.addColorStop(0.32, 'rgba(255, 255, 255, 0.85)');
  spine.addColorStop(0.5, '#ffffff');
  spine.addColorStop(0.68, 'rgba(255, 255, 255, 0.85)');
  spine.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = spine;
  g.fillRect(0, 82, 256, 92);

  // Subtle metallic bevel highlight lines
  g.strokeStyle = 'rgba(255, 255, 255, 0.82)';
  g.lineWidth = 4;
  g.strokeRect(2, 2, 252, 252);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

/**
 * Balanced In Falsus Sky Hold ribbon: clearly visible luminous lavender-violet ribbon
 * with crisp glowing rails while still allowing ground notes underneath to read through.
 */
function createSkyAimBeamTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 64, 256);

  // Rich warm amber-gold aim guide line fading smoothly along the track
  const vGrad = g.createLinearGradient(0, 0, 0, 256);
  vGrad.addColorStop(0, 'rgba(226, 154, 16, 0.0)');
  vGrad.addColorStop(0.32, 'rgba(232, 162, 18, 0.42)');
  vGrad.addColorStop(0.78, 'rgba(244, 178, 24, 0.80)');
  vGrad.addColorStop(1, 'rgba(255, 196, 36, 0.94)');

  g.fillStyle = vGrad;
  g.fillRect(22, 0, 20, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

function createSkyHoldTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 256, 256);

  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, 'rgba(244, 232, 255, 0.96)');
  grad.addColorStop(0.08, 'rgba(182, 130, 255, 0.68)');
  grad.addColorStop(0.5, 'rgba(146, 108, 242, 0.34)');
  grad.addColorStop(0.92, 'rgba(182, 130, 255, 0.68)');
  grad.addColorStop(1, 'rgba(244, 232, 255, 0.96)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);

  // Subtle plasma scanlines for clear motion feel
  g.fillStyle = 'rgba(232, 214, 255, 0.16)';
  for (let y = 0; y < 256; y += 24) {
    g.fillRect(12, y, 232, 3);
  }

  // Crisp bright outer rail lines
  g.fillStyle = 'rgba(250, 242, 255, 0.98)';
  g.fillRect(0, 0, 12, 256);
  g.fillRect(244, 0, 12, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

export class StageRenderer {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#060912');
    this.scene.fog = new THREE.FogExp2('#060912', 0.0075);

    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 400);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x060912, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.style.touchAction = 'none';
    container.append(this.renderer.domElement);

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.stageGroup = new THREE.Group();
    this.decorGroup = new THREE.Group();
    this.notesGroup = new THREE.Group();
    this.fxGroup = new THREE.Group();
    this.root.add(this.stageGroup, this.decorGroup, this.notesGroup, this.fxGroup);

    // Procedural authentic textures
    this.texCenter = createCenterLaneTexture();
    this.texLeftWing = createWingLaneTexture('left');
    this.texRightWing = createWingLaneTexture('right');
    this.texReceptorCenter = createReceptorTexture('rgba(115, 240, 240, 0.52)', 'rgba(20, 42, 52, 0.45)');
    this.texReceptorLeft = createReceptorTexture('rgba(182, 152, 255, 0.58)', 'rgba(38, 30, 68, 0.48)');
    this.texReceptorRight = createReceptorTexture('rgba(255, 158, 182, 0.58)', 'rgba(68, 28, 44, 0.48)');

    this.texFloorTap = createFloorTapTexture();
    this.texWideTap = createWideTapTexture();
    this.texLeftTap = createWallTapTexture('left');
    this.texRightTap = createWallTapTexture('right');
    this.texHorizonGlow = createHorizonGlowTexture();
    this.texHold = {
      center: createHoldRibbonTexture('center'),
      left: createHoldRibbonTexture('left'),
      right: createHoldRibbonTexture('right'),
      wide: createHoldRibbonTexture('wide')
    };
    this.texSkyFlick = {
      left: createSkyFlickTexture('left'),
      right: createSkyFlickTexture('right')
    };
    this.texSkyFlickCap = {
      left: createSkyFlickCapTexture('left'),
      right: createSkyFlickCapTexture('right')
    };
    this.texSkyHold = createSkyHoldTexture();
    this.texSkyAimBeam = createSkyAimBeamTexture();

    this.laneBeams = [];
    this.receptors = [];
    this.hitTargets = [];
    this.portalRing = null;
    this.sideTriangles = [];
    this.skyCursorGroup = null;
    this.skyCursorRingMat = null;
    this.skyCursorCoreMat = null;
    this.skyCursorDropMat = null;
    this.skyLineGlowMat = null;

    this.noteMeshes = new Map();
    this.skyNoteMeshes = new Map();
    this.bursts = [];

    // Shared geometries & materials
    this.geoNotePrism = createBeveledNoteGeometry();
    this.geoUnitBox = new THREE.BoxGeometry(1, 1, 1);
    this.geoUnitPlane = new THREE.PlaneGeometry(1, 1);
    this.geoRing = new THREE.RingGeometry(0.28, 0.44, 4);

    this.matTap = {
      center: new THREE.MeshBasicMaterial({ map: this.texFloorTap, side: THREE.DoubleSide }),
      wide: new THREE.MeshBasicMaterial({ map: this.texWideTap, side: THREE.DoubleSide }),
      left: new THREE.MeshBasicMaterial({ map: this.texLeftTap, side: THREE.DoubleSide }),
      right: new THREE.MeshBasicMaterial({ map: this.texRightTap, side: THREE.DoubleSide })
    };
    this.matSkyFlick = {
      left: new THREE.MeshBasicMaterial({
        map: this.texSkyFlick.left,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        side: THREE.DoubleSide
      }),
      right: new THREE.MeshBasicMaterial({
        map: this.texSkyFlick.right,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    };
    this.matSkyFlickCap = {
      left: new THREE.MeshBasicMaterial({
        map: this.texSkyFlickCap.left,
        side: THREE.DoubleSide
      }),
      right: new THREE.MeshBasicMaterial({
        map: this.texSkyFlickCap.right,
        side: THREE.DoubleSide
      })
    };

    this.laneFlash = Array(6).fill(0);
    this.skyFlash = 0;
  }

  getWingRad(cfg) {
    return cfg.slope === 0 ? 0 : THREE.MathUtils.degToRad(cfg.wingAngle);
  }

  setHasCustomBg(active) {
    if (active) {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
    } else {
      this.scene.background = new THREE.Color('#060912');
      this.renderer.setClearColor(0x060912, 1);
    }
  }

  getLineZ(cfg) {
    return -cfg.judgementZ;
  }

  /**
   * Smooth monotonic "近快远慢" (near-fast, far-slow) perspective approach mapping.
   *
   * Given time until hit `dtSec` (>0 = approaching from far horizon, <0 = past line):
   *   L = farDistance + lineZ
   *   u = (dtSec * speed) / L
   *   alpha = cfg.approachCurve (0 = pure linear 3D, 0.85 = authentic In Falsus near-fast far-slow)
   *
   *   For u >= 0: frac(u) = ((1 + alpha) * u) / (1 + alpha * u)
   *     - frac(0) = 0 (exact judgement line)
   *     - frac(1) = 1 (exact far spawn horizon)
   *     - f'(0) = 1 + alpha (crisp fast approach right at the judgement line)
   *     - f'(1) = 1 / (1 + alpha) (smoothly slow & readable in the distance)
   *   For u < 0: C1-continuous linear continuation with slope (1 + alpha)
   */
  timeToZ(dtSec, cfg) {
    const lineZ = this.getLineZ(cfg);
    const L = Math.max(10, cfg.farDistance + lineZ);
    const alpha = Math.max(0, Number(cfg.approachCurve ?? 0.50));
    const u = (dtSec * cfg.speed) / L;

    if (alpha <= 0.001) {
      return lineZ - dtSec * cfg.speed;
    }
    if (u >= 0) {
      const frac = ((1 + alpha) * u) / (1 + alpha * u);
      return lineZ - L * frac;
    }
    return lineZ - L * (1 + alpha) * u;
  }

  /**
   * Compute exact world position (x, y) and Z-rotation for any lane or multi-lane span.
   */
  getSpanTransform(laneStart, laneEnd, cfg) {
    const rad = this.getWingRad(cfg);
    if (laneStart === 0 && laneEnd === 0) {
      const mid = WING_WIDTH * 0.5;
      return {
        x: -CENTER_HALF_W - WING_GAP - mid * Math.cos(rad),
        y: mid * Math.sin(rad),
        rotZ: -rad,
        width: WING_WIDTH
      };
    }
    if (laneStart === 5 && laneEnd === 5) {
      const mid = WING_WIDTH * 0.5;
      return {
        x: CENTER_HALF_W + WING_GAP + mid * Math.cos(rad),
        y: mid * Math.sin(rad),
        rotZ: rad,
        width: WING_WIDTH
      };
    }
    const x0 = (laneStart - 3) * CENTER_LANE_WIDTH;
    const x1 = (laneEnd - 2) * CENTER_LANE_WIDTH;
    return {
      x: (x0 + x1) * 0.5,
      y: 0,
      rotZ: 0,
      width: x1 - x0
    };
  }

  _addLaneQuad(group, laneIdx, widthFrac, zFar, zNear, yOffset, material, cfg) {
    const tr = this.getSpanTransform(laneIdx, laneIdx, cfg);
    const w = tr.width * widthFrac;
    const len = zNear - zFar;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, len), material);
    mesh.rotation.order = 'ZYX';
    mesh.rotation.x = -Math.PI / 2;
    mesh.rotation.z = tr.rotZ;
    const nx = -Math.sin(tr.rotZ);
    const ny = Math.cos(tr.rotZ);
    mesh.position.set(tr.x + nx * yOffset, tr.y + ny * yOffset, (zFar + zNear) * 0.5);
    group.add(mesh);
    return mesh;
  }

  _disposeGroup(group) {
    const sharedGeos = new Set([this.geoNotePrism, this.geoUnitBox, this.geoUnitPlane, this.geoRing]);
    const sharedMats = new Set([
      ...Object.values(this.matTap),
      ...Object.values(this.matSkyFlick),
      ...Object.values(this.matSkyFlickCap)
    ]);
    while (group.children.length) {
      const obj = group.children[0];
      group.remove(obj);
      obj.traverse((child) => {
        if (child.geometry && !sharedGeos.has(child.geometry)) {
          child.geometry.dispose();
        }
        if (child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          for (const m of mats) {
            if (!sharedMats.has(m)) m.dispose();
          }
        }
      });
    }
  }

  rebuildStage(cfg) {
    this._disposeGroup(this.stageGroup);
    this._disposeGroup(this.decorGroup);
    this.laneBeams = [];
    this.receptors = [];
    this.hitTargets = [];
    this.sideTriangles = [];
    this.portalRing = null;
    this.skyCursorGroup = null;
    this.skyCursorRingMat = null;
    this.skyCursorCoreMat = null;
    this.skyCursorDropMat = null;
    this.skyLineGlowMat = null;

    const farZ = -cfg.farDistance;
    const lineZ = this.getLineZ(cfg);
    const nearZ = lineZ + DECK_PAST_LINE;
    const rad = this.getWingRad(cfg);

    // Dark under-deck backing
    const backPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(CENTER_HALF_W * 2 + 0.15, nearZ - farZ),
      new THREE.MeshBasicMaterial({ color: '#070b11', side: THREE.DoubleSide })
    );
    backPlane.rotation.x = -Math.PI / 2;
    backPlane.position.set(0, -0.02, (farZ + nearZ) * 0.5);
    this.stageGroup.add(backPlane);

    for (let i = 0; i < 6; i++) {
      const isLeft = i === 0;
      const isRight = i === 5;

      const tex = isLeft ? this.texLeftWing : isRight ? this.texRightWing : this.texCenter;
      const deckMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
      this._addLaneQuad(this.stageGroup, i, isLeft || isRight ? 0.99 : 0.985, farZ, nearZ, 0, deckMat, cfg);

      // Chamfered key receptor plate right above judgement bar
      const recTex = isLeft ? this.texReceptorLeft : isRight ? this.texReceptorRight : this.texReceptorCenter;
      const recMat = new THREE.MeshBasicMaterial({
        map: recTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      });
      const recMesh = this._addLaneQuad(
        this.stageGroup,
        i,
        0.92,
        lineZ - 1.55,
        lineZ - 0.06,
        0.014,
        recMat,
        cfg
      );
      this.receptors.push(recMesh);

      // Judgement bar core + glowing bloom
      const barCoreColor = isLeft ? '#efe6ff' : isRight ? '#ffebf0' : '#e4ffff';
      const barGlowColor = isLeft ? '#9f7eff' : isRight ? '#ff8ea9' : '#4ef2ec';

      const barMesh = this._addLaneQuad(
        this.stageGroup,
        i,
        isLeft || isRight ? 0.97 : 1.0,
        lineZ - 0.065,
        lineZ + 0.065,
        0.028,
        new THREE.MeshBasicMaterial({ color: barCoreColor }),
        cfg
      );
      this.hitTargets.push(barMesh);

      this._addLaneQuad(
        this.stageGroup,
        i,
        isLeft || isRight ? 0.99 : 1.0,
        lineZ - 0.26,
        lineZ + 0.26,
        0.022,
        new THREE.MeshBasicMaterial({
          color: barGlowColor,
          transparent: true,
          opacity: 0.42,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        }),
        cfg
      );

      // Key press laser beam
      const beamTex = isLeft
        ? createGlowBeamTexture('rgba(155,115,255,0)', 'rgba(175,140,255,0.48)')
        : isRight
          ? createGlowBeamTexture('rgba(255,120,165,0)', 'rgba(255,145,180,0.48)')
          : createGlowBeamTexture('rgba(70,240,240,0)', 'rgba(95,245,240,0.48)');

      const beamMat = new THREE.MeshBasicMaterial({
        map: beamTex,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const beamMesh = this._addLaneQuad(
        this.stageGroup,
        i,
        0.92,
        lineZ - 11.5,
        lineZ + 0.25,
        0.018,
        beamMat,
        cfg
      );
      this.laneBeams.push(beamMesh);
    }

    // Subtle horizontal distance measure bars across center 4 lanes
    for (let z = farZ + 4; z < lineZ - 2; z += 6) {
      const line = new THREE.Mesh(
        new THREE.PlaneGeometry(CENTER_HALF_W * 2 - 0.04, 0.035),
        new THREE.MeshBasicMaterial({
          color: '#7cd8e0',
          transparent: true,
          opacity: 0.13,
          depthWrite: false
        })
      );
      line.rotation.x = -Math.PI / 2;
      line.position.set(0, 0.008, z);
      this.stageGroup.add(line);
    }

    // ======================== Upper Sky Area (Full Mode & Custom Mode with Sky — Authentic In Falsus Field & Flick) ========================
    if (cfg.playMode === 'full' || (cfg.playMode === 'custom' && cfg.customEnableSky !== false)) {
      const skyLen = nearZ - farZ;
      const skyMidZ = (farZ + nearZ) * 0.5;

      // Subtle translucent sky highway rails (left, center, right)
      for (const rx of [-SKY_HALF_W, 0, SKY_HALF_W]) {
        const isEdge = rx !== 0;
        const rail = new THREE.Mesh(
          new THREE.PlaneGeometry(isEdge ? 0.055 : 0.024, skyLen),
          new THREE.MeshBasicMaterial({
            color: isEdge ? '#b993ff' : '#80e8ff',
            transparent: true,
            opacity: isEdge ? 0.42 : 0.16,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        rail.rotation.x = -Math.PI / 2;
        rail.position.set(rx, SKY_Y, skyMidZ);
        this.stageGroup.add(rail);
      }

      // Sky judgement line core + luminous violet-cyan halo
      const skyBarCore = new THREE.Mesh(
        new THREE.PlaneGeometry(SKY_HALF_W * 2, 0.065),
        new THREE.MeshBasicMaterial({
          color: '#f4ebff',
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false
        })
      );
      skyBarCore.rotation.x = -Math.PI / 2;
      skyBarCore.position.set(0, SKY_Y + 0.008, lineZ);
      this.stageGroup.add(skyBarCore);

      this.skyLineGlowMat = new THREE.MeshBasicMaterial({
        color: '#b882ff',
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const skyBarGlow = new THREE.Mesh(new THREE.PlaneGeometry(SKY_HALF_W * 2 + 0.3, 0.34), this.skyLineGlowMat);
      skyBarGlow.rotation.x = -Math.PI / 2;
      skyBarGlow.position.set(0, SKY_Y + 0.004, lineZ);
      this.stageGroup.add(skyBarGlow);

      // Subtle vertical pillar markers at left/right ends of sky judgement line
      for (const sx of [-SKY_HALF_W, SKY_HALF_W]) {
        const post = new THREE.Mesh(
          new THREE.PlaneGeometry(0.032, SKY_Y),
          new THREE.MeshBasicMaterial({
            color: '#a78bfa',
            transparent: true,
            opacity: 0.28,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        post.position.set(sx, SKY_Y * 0.5, lineZ);
        this.stageGroup.add(post);
      }

      // 3D Mouse Cursor Reticle on the Sky Judgement Line
      const cursorGroup = new THREE.Group();
      cursorGroup.position.set(0, SKY_Y + 0.04, lineZ);

      this.skyCursorRingMat = new THREE.MeshBasicMaterial({
        color: '#6ef8ff',
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const diamondRing = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.31, 4), this.skyCursorRingMat);
      cursorGroup.add(diamondRing);

      this.skyCursorCoreMat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const coreDiamond = new THREE.Mesh(new THREE.CircleGeometry(0.11, 4), this.skyCursorCoreMat);
      cursorGroup.add(coreDiamond);

      // Horizontal reticle wings for crisp alignment readability
      for (const dir of [-1, 1]) {
        const wing = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.036), this.skyCursorRingMat);
        wing.position.set(dir * 0.42, 0, 0);
        cursorGroup.add(wing);
      }

      // Longitudinal sky aim guide line (~24% of world Z depth -> visually ~halfway up the perspective track)
      const aimLen = Math.max(6, (lineZ - farZ) * 0.24);
      this.skyCursorAimMat = new THREE.MeshBasicMaterial({
        map: this.texSkyAimBeam,
        transparent: true,
        opacity: 0.90,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const aimBeam = new THREE.Mesh(new THREE.PlaneGeometry(0.14, aimLen), this.skyCursorAimMat);
      aimBeam.rotation.x = -Math.PI / 2;
      aimBeam.position.set(0, -0.015, -aimLen * 0.5);
      cursorGroup.add(aimBeam);

      // Vertical alignment drop-beam down to the ground deck
      this.skyCursorDropMat = new THREE.MeshBasicMaterial({
        color: '#6ef8ff',
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const dropBeam = new THREE.Mesh(new THREE.PlaneGeometry(0.035, SKY_Y), this.skyCursorDropMat);
      dropBeam.position.set(0, -SKY_Y * 0.5, 0);
      cursorGroup.add(dropBeam);

      this.stageGroup.add(cursorGroup);
      this.skyCursorGroup = cursorGroup;
    }

    // ======================== Atmospheric Decor ========================
    if (cfg.showSideDecor) {
      const portalGroup = new THREE.Group();
      portalGroup.position.set(0, 2.3, farZ - 0.6);

      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(36, 26),
        new THREE.MeshBasicMaterial({
          map: this.texHorizonGlow,
          transparent: true,
          opacity: 0.92,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      halo.position.set(0, 1.2, -2.5);
      portalGroup.add(halo);

      const hexMesh = new THREE.Mesh(
        new THREE.RingGeometry(4.1, 4.48, 6),
        new THREE.MeshBasicMaterial({
          color: '#a98eff',
          transparent: true,
          opacity: 0.56,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      portalGroup.add(hexMesh);
      this.portalRing = hexMesh;

      const innerHex = new THREE.Mesh(
        new THREE.RingGeometry(2.55, 2.74, 6),
        new THREE.MeshBasicMaterial({
          color: '#6af4ff',
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      innerHex.rotation.z = Math.PI / 6;
      portalGroup.add(innerHex);

      const shardMat = new THREE.MeshBasicMaterial({
        color: '#131a30',
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide
      });
      for (let k = -1; k <= 1; k++) {
        const shard = new THREE.Mesh(new THREE.CircleGeometry(2.4, 6), shardMat);
        shard.position.set(k * 2.5, 0.6, -1.4);
        portalGroup.add(shard);
      }

      this.decorGroup.add(portalGroup);

      // Flanking perspective glowing triangle & mote arrays (flowing slowly toward player)
      const triGeo = new THREE.RingGeometry(0.18, 0.24, 3);
      const moteGeo = new THREE.CircleGeometry(0.085, 4);
      const wingOuterX = CENTER_HALF_W + WING_GAP + WING_WIDTH * Math.cos(rad);
      const wingOuterY = WING_WIDTH * Math.sin(rad);
      const zMin = farZ + 2;
      const zMax = lineZ + 3.2;
      const zSpan = Math.max(12, zMax - zMin);

      for (const dir of [-1, 1]) {
        const primaryCol = dir < 0 ? '#9c8aff' : '#f788ab';
        const secondaryCol = dir < 0 ? '#57dce6' : '#ffb89c';
        for (let row = 0; row < 2; row++) {
          const count = 18;
          for (let idx = 0; idx < count; idx++) {
            const frac = idx / count;
            const zPos = zMin + frac * zSpan;
            const xBase = wingOuterX + 0.92 + row * 1.15;
            const yBase = wingOuterY + 0.45 + row * 0.95 + (idx % 2) * 0.22;

            const mat = new THREE.MeshBasicMaterial({
              color: (idx + row) % 3 === 0 ? secondaryCol : primaryCol,
              transparent: true,
              opacity: 0.48,
              side: THREE.DoubleSide,
              blending: THREE.AdditiveBlending,
              depthWrite: false
            });
            const tri = new THREE.Mesh(triGeo, mat);
            const distFromNear = Math.max(0, zMax - zPos);
            tri.position.set(dir * (xBase + distFromNear * 0.015), yBase, zPos);
            tri.rotation.z = (idx % 2 === 0 ? 0 : Math.PI) + (dir < 0 ? 0.15 : -0.15);
            tri.rotation.y = dir * -0.45;
            this.decorGroup.add(tri);
            this.sideTriangles.push({
              mesh: tri,
              dir,
              xBase,
              yBase,
              z: zPos,
              zMin,
              zMax,
              flowSpeed: 3.4 + row * 0.95,
              baseOpacity: 0.56 - row * 0.08,
              phase: idx * 0.42 + row * 1.7,
              rotSpeed: (idx % 2 === 0 ? 1 : -1) * 0.18
            });
          }
        }

        // Subtle outer floating crystal motes drifting gently toward player
        const moteCount = 12;
        for (let idx = 0; idx < moteCount; idx++) {
          const frac = (idx + 0.5) / moteCount;
          const zPos = zMin + frac * zSpan;
          const xBase = wingOuterX + 0.55 + (idx % 3) * 0.85;
          const yBase = wingOuterY + 0.25 + ((idx * 37) % 10) * 0.24;
          const mat = new THREE.MeshBasicMaterial({
            color: idx % 2 === 0 ? secondaryCol : primaryCol,
            transparent: true,
            opacity: 0.42,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          });
          const mote = new THREE.Mesh(moteGeo, mat);
          mote.position.set(dir * xBase, yBase, zPos);
          mote.rotation.y = dir * -0.35;
          this.decorGroup.add(mote);
          this.sideTriangles.push({
            mesh: mote,
            dir,
            xBase,
            yBase,
            z: zPos,
            zMin,
            zMax,
            flowSpeed: 4.6 + (idx % 3) * 0.7,
            baseOpacity: 0.46,
            phase: idx * 0.75 + 0.9,
            rotSpeed: (idx % 2 === 0 ? 1 : -1) * 0.45
          });
        }
      }
    }
  }

  /**
   * Calibrate Camera for authentic low-angle wide-FOV In Falsus perspective
   */
  updateCamera(cfg, mode) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.fov = cfg.viewPreset === 'readable' ? 50 : 49;

    const lineZ = this.getLineZ(cfg);
    const farZ = -cfg.farDistance;
    const slopeRad = THREE.MathUtils.degToRad(cfg.slope);
    const tSlope = THREE.MathUtils.smoothstep(cfg.slope, 10, 90);

    const isWideSetup = mode === 'setup' && w > 900;
    const setupShift = isWideSetup ? w * 0.16 : 0;
    this.camera.setViewOffset(w, h, setupShift, 0, w, h);
    this.camera.updateProjectionMatrix();

    // Low grazing angle + closer distance enhances authentic near-fast/far-slow foreshortening
    const targetZ = THREE.MathUtils.lerp(lineZ - 9.8, (farZ + lineZ) * 0.5, tSlope);
    let dist = (isWideSetup ? 13.6 : 11.4) + Math.max(0, cfg.slope - 14) * 0.34;

    const rad = this.getWingRad(cfg);
    const outerX = CENTER_HALF_W + WING_GAP + WING_WIDTH * Math.cos(rad);
    const outerY = WING_WIDTH * Math.sin(rad);
    const fitX = isWideSetup ? outerX * 0.95 : outerX * 0.87;
    const fitY = outerY * (isWideSetup ? 0.95 : 0.87);
    const checkPoints = [
      [-fitX, fitY, lineZ],
      [fitX, fitY, lineZ],
      [-CENTER_HALF_W, 0, lineZ + 0.45],
      [CENTER_HALF_W, 0, lineZ + 0.45],
      [-outerX * 0.55, outerY * 0.55, farZ],
      [outerX * 0.55, outerY * 0.55, farZ]
    ];
    const xCenter = isWideSetup ? -0.32 : 0;
    const maxNdcX = isWideSetup ? 0.62 : 0.93;

    for (let iter = 0; iter < 50; iter++) {
      this.camera.position.set(
        0,
        0.5 + Math.sin(slopeRad) * dist,
        targetZ + Math.cos(slopeRad) * dist
      );
      this.camera.up.set(0, Math.cos(slopeRad), -Math.sin(slopeRad));
      this.camera.lookAt(0, 0.28, targetZ);
      this.camera.updateMatrixWorld();

      const fits = checkPoints.every(([px, py, pz]) => {
        const p = new THREE.Vector3(px, py, pz).project(this.camera);
        return (
          p.x >= xCenter - maxNdcX &&
          p.x <= xCenter + maxNdcX &&
          p.y >= -0.92 &&
          p.y <= 0.86 &&
          p.z < 1
        );
      });
      if (fits) break;
      dist *= 1.035;
    }
  }

  projectLanePoint(laneStart, laneEnd, z, yOffset, cfg) {
    const tr = this.getSpanTransform(laneStart, laneEnd, cfg);
    const nx = -Math.sin(tr.rotZ);
    const ny = Math.cos(tr.rotZ);
    return new THREE.Vector3(tr.x + nx * yOffset, tr.y + ny * yOffset, z).project(this.camera);
  }

  /**
   * Create Authentic In Falsus 3D Note Visual (Beveled Wedge Prism + Twin-Column Hold)
   */
  _createNoteMesh(note, cfg) {
    const group = new THREE.Group();
    const tr = this.getSpanTransform(note.laneStart, note.laneEnd, cfg);

    // Authentic In Falsus note proportions: ~95% lane width, ~0.72 sleek depth, crisp crystal bevel
    const w = note.isWide ? tr.width - 0.06 : note.isSide ? tr.width * 0.92 : tr.width * 0.93;
    const h = note.isWide ? 0.105 : 0.088;
    const d = note.isWide ? 0.78 : note.isSide ? 0.74 : 0.70;

    // 1. Beveled wedge-prism head cap
    const headGroup = new THREE.Group();
    const mat = note.isWide
      ? this.matTap.wide
      : note.laneStart === 0
        ? this.matTap.left
        : note.laneStart === 5
          ? this.matTap.right
          : this.matTap.center;

    const prism = new THREE.Mesh(this.geoNotePrism, mat);
    prism.scale.set(w, h, d);
    prism.position.y = 0.025;
    headGroup.add(prism);

    group.add(headGroup);

    // 2. Authentic Twin-Column Hold Ribbon + Tail Cap
    let ribbon = null;
    let tailCap = null;
    let ribbonMat = null;

    if (note.isHold) {
      const texKey = note.isWide ? 'wide' : note.laneStart === 0 ? 'left' : note.laneStart === 5 ? 'right' : 'center';
      const texClone = this.texHold[texKey].clone();
      texClone.needsUpdate = true;
      texClone.wrapS = THREE.ClampToEdgeWrapping;
      texClone.wrapT = THREE.RepeatWrapping;

      ribbonMat = new THREE.MeshBasicMaterial({
        map: texClone,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false
      });

      ribbon = new THREE.Mesh(this.geoUnitPlane, ribbonMat);
      ribbon.rotation.x = -Math.PI / 2;
      ribbon.position.y = 0.036;
      group.add(ribbon);

      const tailCol = note.isWide
        ? '#e8ffff'
        : note.laneStart === 0
          ? '#e5d4ff'
          : note.laneStart === 5
            ? '#ffd4e6'
            : '#d2f7ff';
      const tailMat = new THREE.MeshBasicMaterial({ color: tailCol });
      tailCap = new THREE.Mesh(this.geoUnitBox, tailMat);
      tailCap.scale.set(w * 0.96, 0.042, 0.14);
      tailCap.position.y = 0.042;
      group.add(tailCap);
    }

    group.rotation.z = tr.rotZ;
    this.notesGroup.add(group);

    return {
      group,
      headGroup,
      ribbon,
      ribbonMat,
      tailCap,
      width: w,
      depth: d,
      tr
    };
  }

  removeNoteMesh(key) {
    const entry = this.noteMeshes.get(key);
    if (!entry) return;
    this.notesGroup.remove(entry.group);
    if (entry.ribbonMat) {
      if (entry.ribbonMat.map) entry.ribbonMat.map.dispose();
      entry.ribbonMat.dispose();
    }
    if (entry.tailCap && entry.tailCap.material) {
      entry.tailCap.material.dispose();
    }
    this.noteMeshes.delete(key);
  }

  clearNotes() {
    for (const key of [...this.noteMeshes.keys()]) {
      this.removeNoteMesh(key);
    }
    for (const key of [...this.skyNoteMeshes.keys()]) {
      this.removeSkyNoteMesh(key);
    }
  }

  projectSkyPoint(normX, z, yOffset = 0.25) {
    return new THREE.Vector3((normX ?? 0) * SKY_HALF_W, SKY_Y + yOffset, z).project(this.camera);
  }

  triggerSkyFlash(amount = 1) {
    this.skyFlash = Math.max(this.skyFlash, amount);
  }

  spawnSkyBurst(normX, halfWidth, colorHex, cfg) {
    if (!cfg.hitEffects) return;
    const lineZ = this.getLineZ(cfg);
    const wx = (normX ?? 0) * SKY_HALF_W;
    const col = new THREE.Color(colorHex || '#d89eff');
    // Compact, low-opacity ring right on the sky rail so it NEVER blocks sightlines
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const ring = new THREE.Mesh(this.geoRing, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(wx, SKY_Y + 0.02, lineZ);
    const baseScaleX = Math.max(0.42, Math.min(0.85, (halfWidth ?? 0.28) * SKY_HALF_W * 0.65));
    ring.scale.set(baseScaleX, 0.48, 1);
    this.fxGroup.add(ring);

    // Subtle thin horizontal glint along the sky bar (no tall vertical wall!)
    const flareMat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const flare = new THREE.Mesh(this.geoUnitPlane, flareMat);
    flare.position.set(wx, SKY_Y + 0.04, lineZ);
    flare.scale.set(baseScaleX * 1.15, 0.14, 1);
    this.fxGroup.add(flare);

    this.bursts.push({ ring, mat, flare, flareMat, baseScaleX, age: 0, life: 0.16, isSky: true });
  }

  _createSkyNoteMesh(sn) {
    const group = new THREE.Group();
    if (sn.kind === 'skyHold') {
      const segs = 48;
      const pos = new Float32Array((segs + 1) * 2 * 3);
      const uvs = new Float32Array((segs + 1) * 2 * 2);
      const indices = [];
      for (let i = 0; i <= segs; i++) {
        const v = i / segs;
        uvs[i * 4 + 0] = 0;
        uvs[i * 4 + 1] = v;
        uvs[i * 4 + 2] = 1;
        uvs[i * 4 + 3] = v;
        if (i < segs) {
          const a = i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, c, b, b, c, d);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(indices);

      const texClone = this.texSkyHold.clone();
      texClone.needsUpdate = true;
      texClone.wrapS = THREE.ClampToEdgeWrapping;
      texClone.wrapT = THREE.RepeatWrapping;

      const mat = new THREE.MeshBasicMaterial({
        map: texClone,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const ribbon = new THREE.Mesh(geo, mat);
      group.add(ribbon);

      const capMat = new THREE.MeshBasicMaterial({ color: '#f4e4ff', transparent: true, opacity: 0.92, depthWrite: false });
      const headCap = new THREE.Mesh(this.geoUnitBox, capMat);
      headCap.scale.set(Math.max(0.45, (sn.halfWidth || 0.3) * 2 * SKY_HALF_W), 0.06, 0.20);
      group.add(headCap);

      this.notesGroup.add(group);
      return { kind: 'skyHold', group, ribbon, geo, mat, headCap, capMat, segs };
    }

    // Authentic In Falsus Sky Flick (1:1 horizontal flat swept blade on sky plane!):
    // Lies FLAT on Y = SKY_Y extending backward (-Z), with dramatic swept concave silhouette:
    //   - Left Flick  : Golden-yellow blade sweeping back-left
    //   - Right Flick : Emerald-mint blade sweeping back-right
    // Zero vertical wall so dense streams NEVER block ground notes underneath!
    const isLeft = sn.dir === 'left';
    const bladeMat = (isLeft ? this.matSkyFlick.left : this.matSkyFlick.right).clone();
    const w = Math.max(2.15, (sn.halfWidth || 0.36) * 2.45 * SKY_HALF_W);
    const bladeDepth = Math.max(4.6, Math.min(6.4, w * 1.75));

    const holder = new THREE.Group();

    // Flat horizontal swept blade lying directly on the sky plane, extending backward (-Z) from timing edge z=0
    const blade = new THREE.Mesh(this.geoUnitPlane, bladeMat);
    blade.rotation.x = -Math.PI / 2;
    blade.scale.set(w, bladeDepth, 1);
    blade.position.set(0, 0.028, -bladeDepth * 0.5);
    holder.add(blade);

    // Crisp luminous timing bar right along the front leading edge (z = 0)
    const baseMat = new THREE.MeshBasicMaterial({
      color: isLeft ? '#fff394' : '#a8ffe2',
      transparent: true,
      opacity: 0.96,
      depthWrite: false
    });
    const baseBar = new THREE.Mesh(this.geoUnitBox, baseMat);
    baseBar.scale.set(w, 0.055, 0.16);
    baseBar.position.set(0, 0.028, 0);
    holder.add(baseBar);

    group.add(holder);
    this.notesGroup.add(group);
    return {
      kind: 'skyFlick',
      group,
      bar: holder,
      bladeMat,
      bladeBaseOpacity: bladeMat.opacity,
      capMat: baseMat,
      capBaseOpacity: baseMat.opacity
    };
  }

  removeSkyNoteMesh(key) {
    const entry = this.skyNoteMeshes.get(key);
    if (!entry) return;
    this.notesGroup.remove(entry.group);
    if (entry.geo) entry.geo.dispose();
    if (entry.tipGeo) entry.tipGeo.dispose();
    if (entry.mat) {
      if (entry.mat.map) entry.mat.map.dispose();
      entry.mat.dispose();
    }
    if (entry.bladeMat) entry.bladeMat.dispose();
    if (entry.capMat) entry.capMat.dispose();
    if (entry.tipMat) entry.tipMat.dispose();
    this.skyNoteMeshes.delete(key);
  }

  _updateSkyHoldGeometry(entry, xAt, hwAt, zAt, isActivelyHeld, isDropped, nowSec, showHead) {
    const { geo, mat, headCap, segs } = entry;
    const pos = geo.attributes.position.array;
    const uvs = geo.attributes.uv.array;
    let totalLen = 0;
    let prevZ = zAt(0);
    const cumLen = new Float32Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const cx = xAt(u) * SKY_HALF_W;
      const hw = Math.max(0.28, hwAt(u) * SKY_HALF_W);
      const z = zAt(u);
      if (i > 0) totalLen += Math.abs(z - prevZ);
      cumLen[i] = totalLen;
      prevZ = z;
      const base = i * 6;
      pos[base + 0] = cx - hw;
      pos[base + 1] = SKY_Y + 0.015;
      pos[base + 2] = z;
      pos[base + 3] = cx + hw;
      pos[base + 4] = SKY_Y + 0.015;
      pos[base + 5] = z;
    }
    const normLen = Math.max(0.001, totalLen);
    for (let i = 0; i <= segs; i++) {
      const v = cumLen[i] / normLen;
      uvs[i * 4 + 1] = v;
      uvs[i * 4 + 3] = v;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.uv.needsUpdate = true;
    geo.computeBoundingSphere();

    headCap.visible = showHead;
    headCap.position.set(xAt(0) * SKY_HALF_W, SKY_Y + 0.04, zAt(0));
    headCap.scale.x = Math.max(0.56, hwAt(0) * 2 * SKY_HALF_W);

    if (mat.map) {
      mat.map.repeat.set(1, Math.max(0.6, totalLen * 0.28));
      mat.map.offset.y = -nowSec * (isActivelyHeld ? 2.4 : 0.9);
    }
    if (isDropped) {
      mat.opacity = 0.44;
      mat.color.set('#8f9eb3');
    } else if (isActivelyHeld) {
      mat.opacity = 0.92;
      mat.color.set('#ffffff');
    } else {
      mat.opacity = 0.78;
      mat.color.set('#f2e6ff');
    }
  }

  spawnHitBurst(laneStart, laneEnd, colorHex, isWide, cfg) {
    if (!cfg.hitEffects) return;
    const lineZ = this.getLineZ(cfg);
    const tr = this.getSpanTransform(laneStart, laneEnd, cfg);
    const nx = -Math.sin(tr.rotZ);
    const ny = Math.cos(tr.rotZ);

    const col = new THREE.Color(colorHex);
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const ring = new THREE.Mesh(this.geoRing, mat);
    ring.rotation.order = 'ZYX';
    ring.rotation.x = -Math.PI / 2;
    ring.rotation.z = tr.rotZ;
    ring.position.set(tr.x + nx * 0.08, tr.y + ny * 0.08, lineZ);
    const baseScaleX = isWide ? tr.width * 0.72 : 0.95;
    ring.scale.set(baseScaleX, 0.95, 1);
    this.fxGroup.add(ring);

    const flareMat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const flare = new THREE.Mesh(this.geoUnitPlane, flareMat);
    flare.position.set(tr.x + nx * 0.55, tr.y + ny * 0.55, lineZ);
    flare.rotation.z = tr.rotZ;
    flare.scale.set(isWide ? tr.width * 0.9 : 0.85, 1.15, 1);
    this.fxGroup.add(flare);

    this.bursts.push({
      ring,
      mat,
      flare,
      flareMat,
      baseScaleX,
      age: 0,
      life: 0.26
    });
  }

  triggerLaneFlash(laneIdx, amount = 1) {
    this.laneFlash[laneIdx] = Math.max(this.laneFlash[laneIdx], amount);
  }

  renderFrame(state, cfg, dtSec) {
    const lineZ = this.getLineZ(cfg);
    const farZ = -cfg.farDistance;
    const nearCullZ = lineZ + DECK_PAST_LINE + 0.5;
    const nowSec = performance.now() / 1000;

    // 1. Lane beams & receptors
    for (let i = 0; i < 6; i++) {
      this.laneFlash[i] *= Math.pow(0.06, dtSec);
      const held = state.pressedLanes[i];
      if (this.laneBeams[i]) {
        this.laneBeams[i].material.opacity = held ? 0.58 : this.laneFlash[i] * 0.52;
      }
      if (this.receptors[i]) {
        this.receptors[i].material.opacity = held ? 1.0 : 0.84 + this.laneFlash[i] * 0.16;
      }
    }

    // 1b. Sky Cursor & Sky Line glow (Full Mode)
    if (this.skyCursorGroup) {
      this.skyFlash *= Math.pow(0.05, dtSec);
      const cx = (state.skyCursorX ?? 0) * SKY_HALF_W;
      this.skyCursorGroup.position.x = cx;
      const activeGlow = state.skyHolding ? 1.0 : this.skyFlash;
      if (this.skyLineGlowMat) {
        this.skyLineGlowMat.opacity = 0.36 + activeGlow * 0.42;
      }
      if (this.skyCursorRingMat) {
        this.skyCursorRingMat.color.set(state.skyHolding ? '#ff9df2' : '#78f5ff');
      }
      if (this.skyCursorDropMat) {
        this.skyCursorDropMat.opacity = 0.22 + activeGlow * 0.28;
      }
    }

    // 2. Ambient portal & flanking triangles
    if (this.portalRing) {
      this.portalRing.rotation.z = nowSec * 0.08;
      this.portalRing.material.opacity = 0.42 + 0.14 * Math.sin(nowSec * (cfg.bpm / 60) * Math.PI);
    }
    for (const item of this.sideTriangles) {
      // Gently flow particles toward the player (+Z) and wrap seamlessly at far horizon
      item.z += item.flowSpeed * dtSec;
      const span = Math.max(1, item.zMax - item.zMin);
      if (item.z > item.zMax) {
        item.z = item.zMin + ((item.z - item.zMax) % span);
      }
      const prog = (item.z - item.zMin) / span; // 0 = far horizon, 1 = near player
      const distFromNear = Math.max(0, item.zMax - item.z);
      const bob = Math.sin(nowSec * 1.45 + item.phase) * 0.14;
      item.mesh.position.set(
        item.dir * (item.xBase + distFromNear * 0.015),
        item.yBase + bob,
        item.z
      );
      item.mesh.rotation.z += item.rotSpeed * dtSec;
      // Smooth fade-in at far end & fade-out right before camera
      const fadeIn = Math.min(1, prog / 0.16);
      const fadeOut = Math.min(1, (1 - prog) / 0.12);
      const depthGain = 0.32 + 0.68 * prog;
      const pulse = 0.80 + 0.20 * Math.sin(nowSec * 2.2 + item.phase);
      item.mesh.material.opacity = item.baseOpacity * depthGain * fadeIn * fadeOut * pulse;
    }

    // 3. Hit bursts
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dtSec;
      const p = b.age / b.life;
      if (p >= 1) {
        this.fxGroup.remove(b.ring);
        this.fxGroup.remove(b.flare);
        b.mat.dispose();
        b.flareMat.dispose();
        this.bursts.splice(i, 1);
      } else {
        const ease = 1 - Math.pow(1 - p, 3);
        if (b.isSky) {
          b.ring.scale.set(b.baseScaleX * (0.9 + ease * 0.45), 0.48 * (0.9 + ease * 0.45), 1);
          b.mat.opacity = (1 - p) * 0.42;
          b.flare.scale.y = 0.14 * (1 - p * 0.5);
          b.flareMat.opacity = (1 - p) * 0.34;
        } else {
          b.ring.scale.set(b.baseScaleX * (0.85 + ease * 1.35), 0.85 + ease * 1.35, 1);
          b.mat.opacity = (1 - p) * 0.92;
          b.flare.scale.y = 1.15 * (1 - p * 0.65);
          b.flareMat.opacity = (1 - p) * 0.65;
        }
      }
    }

    // 4. Sync Note Meshes using smooth near-fast / far-slow perspective curve!
    const activeKeys = new Set();

    if (state.mode === 'setup' && state.preview) {
      const isMs = Boolean(state.preview.isMs);
      const events = state.preview.events || [];
      const stepMs = ((60000 / cfg.bpm) * 4) / cfg.division;
      const cycleMs = isMs
        ? Math.max(2000, state.preview.cycleMs || 12000)
        : Math.max(1200, (state.preview.totalSteps || 16) * stepMs);
      const loopTime = performance.now() % cycleMs;
      const maxCycle = isMs ? 1 : 3;

      for (let cycle = -1; cycle <= maxCycle; cycle++) {
        for (let idx = 0; idx < events.length; idx++) {
          const ev = events[idx];
          const headDt = isMs
            ? (cycle * cycleMs + ev.timeMs - loopTime) / 1000
            : (cycle * cycleMs + ev.step * stepMs - loopTime) / 1000;
          const tailDt = headDt + (isMs ? (ev.durMs || 0) / 1000 : (ev.lenSteps * stepMs) / 1000);
          const zHead = this.timeToZ(headDt, cfg);
          const zTail = this.timeToZ(tailDt, cfg);

          if (zHead < farZ + 0.5 || zTail > lineZ + 0.1) continue;
          const key = `prev-${cycle}-${idx}`;
          activeKeys.add(key);

          let entry = this.noteMeshes.get(key);
          if (!entry) {
            entry = this._createNoteMesh(ev, cfg);
            this.noteMeshes.set(key, entry);
          }

          const clampedHead = Math.min(zHead, lineZ);
          const clampedTail = Math.max(zTail, farZ);
          this._positionNoteEntry(entry, ev, clampedHead, clampedTail, zHead >= lineZ && ev.isHold, false, nowSec, lineZ, farZ);
        }
      }
    } else if (state.mode !== 'setup' && state.chart) {
      const et = state.time;
      for (const note of state.chart.notes) {
        // Keep missed/dropped holds visible until their tail scrolls completely off-screen
        if (note.state === 'done' && !(note.isHold && note.dropped)) continue;

        const headDt = (note.time - et) / 1000;
        const tailDt = (note.endTime - et) / 1000;
        const zHeadRaw = this.timeToZ(headDt, cfg);
        const zTailRaw = this.timeToZ(tailDt, cfg);

        if (zHeadRaw < farZ + 0.5) break;
        if (zTailRaw > nearCullZ) continue;

        const key = note.uid;
        activeKeys.add(key);

        let entry = this.noteMeshes.get(key);
        if (!entry) {
          entry = this._createNoteMesh(note, cfg);
          this.noteMeshes.set(key, entry);
        }

        const isActivelyHeld = note.isHold && note.state === 'holding';
        const isDropped = note.isHold && (note.state === 'dropped' || (note.state === 'done' && note.dropped));
        const clampedHead = isActivelyHeld ? lineZ : Math.min(zHeadRaw, nearCullZ);
        const clampedTail = Math.max(zTailRaw, farZ);

        if (note.isHold && clampedTail >= clampedHead) {
          activeKeys.delete(key);
          continue;
        }

        this._positionNoteEntry(
          entry,
          note,
          clampedHead,
          clampedTail,
          isActivelyHeld,
          isDropped,
          nowSec,
          lineZ,
          farZ,
          zHeadRaw <= nearCullZ
        );
      }
    }

    for (const key of [...this.noteMeshes.keys()]) {
      if (!activeKeys.has(key)) {
        this.removeNoteMesh(key);
      }
    }

    // 5. Sync Sky Note Meshes (Full Mode BETA & Custom Mode with Sky: Sky Sliders & Sky Hold Ribbons)
    const activeSkyKeys = new Set();
    if (cfg.playMode === 'full' || (cfg.playMode === 'custom' && cfg.customEnableSky !== false)) {
      if (state.mode === 'setup' && state.preview?.skyEvents?.length) {
        const isMs = Boolean(state.preview.isMs);
        const skyEvents = state.preview.skyEvents;
        const stepMs = ((60000 / cfg.bpm) * 4) / cfg.division;
        const cycleMs = isMs
          ? Math.max(2000, state.preview.cycleMs || 12000)
          : Math.max(1200, (state.preview.totalSteps || 16) * stepMs);
        const loopTime = performance.now() % cycleMs;
        const maxCycle = isMs ? 1 : 2;

        for (let cycle = -1; cycle <= maxCycle; cycle++) {
          for (let idx = 0; idx < skyEvents.length; idx++) {
            const ev = skyEvents[idx];
            const headDt = isMs
              ? (cycle * cycleMs + ev.timeMs - loopTime) / 1000
              : (cycle * cycleMs + ev.step * stepMs - loopTime) / 1000;
            const tailDt = headDt + (isMs ? (ev.durMs || 0) / 1000 : ((ev.lenSteps || 0) * stepMs) / 1000);
            const zHead = this.timeToZ(headDt, cfg);
            const zTail = this.timeToZ(tailDt, cfg);
            if (zHead < farZ + 0.5 || zTail > lineZ + 0.1) continue;

            const key = `sprev-${cycle}-${idx}`;
            activeSkyKeys.add(key);
            let entry = this.skyNoteMeshes.get(key);
            if (!entry) {
              entry = this._createSkyNoteMesh(ev);
              this.skyNoteMeshes.set(key, entry);
            }
            if (ev.kind === 'skyHold') {
              const horizonSec = Math.max(10, cfg.farDistance + lineZ) / Math.max(1, cfg.speed);
              const dt0 = Math.max(0, headDt);
              const dt1 = Math.max(dt0 + 0.01, Math.min(tailDt, horizonSec));
              const spanDt = Math.max(0.01, tailDt - headDt);
              const x0 = ev.x ?? 0;
              const x1 = ev.xEnd ?? x0;
              const hw0 = ev.halfWidth ?? 0.3;
              const hw1 = ev.endHalfWidth ?? hw0;
              const nodes = ev.nodes?.length >= 2 ? ev.nodes : null;
              const sampleNodeField = (tMs, field, fallback) => {
                if (!nodes) return fallback;
                if (tMs <= nodes[0].timeMs) return nodes[0][field];
                const last = nodes[nodes.length - 1];
                if (tMs >= last.timeMs) return last[field];
                for (let k = 0; k < nodes.length - 1; k++) {
                  const a = nodes[k];
                  const b = nodes[k + 1];
                  if (tMs >= a.timeMs && tMs <= b.timeMs) {
                    const u = (tMs - a.timeMs) / Math.max(1, b.timeMs - a.timeMs);
                    return a[field] + (b[field] - a[field]) * u;
                  }
                }
                return last[field];
              };
              this._updateSkyHoldGeometry(
                entry,
                (u) => {
                  const dt = dt0 + (dt1 - dt0) * u;
                  if (nodes) {
                    const tMs = ev.timeMs + (dt - headDt) * 1000;
                    return sampleNodeField(tMs, 'x', x0);
                  }
                  const frac = Math.max(0, Math.min(1, (dt - headDt) / spanDt));
                  return x0 + (x1 - x0) * frac;
                },
                (u) => {
                  const dt = dt0 + (dt1 - dt0) * u;
                  if (nodes) {
                    const tMs = ev.timeMs + (dt - headDt) * 1000;
                    return sampleNodeField(tMs, 'halfWidth', hw0);
                  }
                  const frac = Math.max(0, Math.min(1, (dt - headDt) / spanDt));
                  return hw0 + (hw1 - hw0) * frac;
                },
                (u) => Math.max(farZ, Math.min(lineZ, this.timeToZ(dt0 + (dt1 - dt0) * u, cfg))),
                headDt <= 0,
                false,
                nowSec,
                headDt > -0.05
              );
            } else {
              entry.bar.position.set((ev.x ?? 0) * SKY_HALF_W, SKY_Y, Math.min(zHead, lineZ));
            }
          }
        }
      } else if (state.mode !== 'setup' && state.chart?.skyNotes?.length) {
        const et = state.time;
        const nowPerf = performance.now();
        for (const sn of state.chart.skyNotes) {
          if (sn.state === 'done' && !(sn.kind === 'skyHold' && sn.dropped)) continue;
          if (sn.state === 'hit') {
            if (nowPerf - (sn.hitAtPerf || 0) >= 150) {
              sn.state = 'done';
              continue;
            }
          }
          const headDt = (sn.time - et) / 1000;
          const tailDt = (sn.endTime - et) / 1000;
          const zHeadRaw = this.timeToZ(headDt, cfg);
          const zTailRaw = this.timeToZ(tailDt, cfg);
          if (zHeadRaw < farZ + 0.5) break;
          if (sn.state !== 'hit' && zTailRaw > nearCullZ) continue;

          const key = `sky-${sn.uid}`;
          activeSkyKeys.add(key);
          let entry = this.skyNoteMeshes.get(key);
          if (!entry) {
            entry = this._createSkyNoteMesh(sn);
            this.skyNoteMeshes.set(key, entry);
          }

          if (sn.kind === 'skyHold') {
            const isActivelyHeld = sn.state === 'holding';
            const isDropped = sn.state === 'dropped' || (sn.state === 'done' && sn.dropped);
            const horizonMs = (Math.max(10, cfg.farDistance + lineZ) / Math.max(1, cfg.speed)) * 1000;
            const tStartVis = isActivelyHeld ? Math.max(sn.time, et) : sn.time;
            const tEndVis = Math.min(sn.endTime, et + horizonMs);
            if (tEndVis <= tStartVis) {
              activeSkyKeys.delete(key);
              continue;
            }
            this._updateSkyHoldGeometry(
              entry,
              (u) => sampleSkyHoldX(sn, tStartVis + (tEndVis - tStartVis) * u),
              (u) => sampleSkyHoldHalfWidth(sn, tStartVis + (tEndVis - tStartVis) * u),
              (u) => {
                const dt = (tStartVis + (tEndVis - tStartVis) * u - et) / 1000;
                return Math.max(farZ, Math.min(nearCullZ, this.timeToZ(dt, cfg)));
              },
              isActivelyHeld,
              isDropped,
              nowSec,
              zHeadRaw <= nearCullZ && !isActivelyHeld
            );
          } else {
            if (sn.state === 'hit') {
              const p = Math.max(0, Math.min(1, (nowPerf - (sn.hitAtPerf || nowPerf)) / 150));
              const ease = 1 - Math.pow(1 - p, 3);
              const dirSign = sn.dir === 'left' ? -1 : 1;
              const slideX = (sn.x ?? 0) * SKY_HALF_W + dirSign * ease * 1.95;
              const zPos = Math.min(zHeadRaw, lineZ);
              entry.bar.position.set(slideX, SKY_Y + ease * 0.22, zPos);
              entry.bar.scale.set(1 + ease * 0.28, 1, 1 - ease * 0.25);
              if (entry.bladeMat) entry.bladeMat.opacity = (entry.bladeBaseOpacity ?? 0.96) * (1 - ease);
              if (entry.capMat) entry.capMat.opacity = (entry.capBaseOpacity ?? 0.96) * (1 - ease);
            } else {
              entry.bar.position.set((sn.x ?? 0) * SKY_HALF_W, SKY_Y, Math.min(zHeadRaw, nearCullZ));
              entry.bar.scale.set(1, 1, 1);
              if (entry.bladeMat) entry.bladeMat.opacity = entry.bladeBaseOpacity ?? 0.96;
              if (entry.capMat) entry.capMat.opacity = entry.capBaseOpacity ?? 0.96;
            }
          }
        }
      }
    }

    for (const key of [...this.skyNoteMeshes.keys()]) {
      if (!activeSkyKeys.has(key)) {
        this.removeSkyNoteMesh(key);
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  _positionNoteEntry(entry, note, zHead, zTail, isActivelyHeld, isDropped, nowSec, lineZ, farZ, showHead = true) {
    const { group, headGroup, ribbon, ribbonMat, tailCap, tr, width } = entry;
    group.position.set(tr.x, tr.y, 0);

    // Subtle smooth perspective depth stretch as note approaches judgement line
    const distFrac = Math.max(0, Math.min(1, (lineZ - zHead) / Math.max(1, lineZ - farZ)));
    headGroup.scale.z = 1.0 - distFrac * 0.25;
    headGroup.position.set(0, 0, zHead);
    headGroup.visible = showHead;

    if (note.isHold && ribbon && tailCap) {
      const len = Math.max(0.05, zHead - zTail);
      ribbon.scale.set(width * 0.98, len, 1);
      ribbon.position.z = (zHead + zTail) * 0.5;
      tailCap.position.z = zTail;

      if (ribbonMat && ribbonMat.map) {
        ribbonMat.map.repeat.set(1, Math.max(0.6, len * 0.35));
        ribbonMat.map.offset.y = -nowSec * (isActivelyHeld ? 2.6 : 1.0);
        if (isDropped) {
          // Keep missed/dropped holds clearly visible (muted tint) instead of fading away
          ribbonMat.opacity = 0.65;
          ribbonMat.color.set('#96a8ba');
        } else if (isActivelyHeld) {
          ribbonMat.opacity = 1.0;
          ribbonMat.color.set('#ffffff');
        } else {
          ribbonMat.opacity = 0.90;
          ribbonMat.color.set('#eefbff');
        }
      }
    }
  }
}
