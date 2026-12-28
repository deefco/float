import * as THREE from './three.module.min.js';

THREE.ColorManagement.enabled = false;

// ---------------------------------------------------------------- basics
const Q = new URLSearchParams(location.search);
const W = 320, H = 240;
const PI = Math.PI;
const clamp01 = x => Math.min(1, Math.max(0, x));
const smooth = x => { x = clamp01(x); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
let seed = 1337;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 0.87;
const $ = id => document.getElementById(id);
const show = (id, on) => { $(id).style.display = on ? 'block' : 'none'; };

const wrap = $('wrap');
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const rt = new THREE.WebGLRenderTarget(W, H, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });

function resize() {
  let h = window.innerHeight, w = Math.floor(h * 4 / 3);
  if (w > window.innerWidth) { w = window.innerWidth; h = Math.floor(w * 3 / 4); }
  wrap.style.width = w + 'px'; wrap.style.height = h + 'px';
  wrap.style.setProperty('--u', (h / 240) + 'px');
  renderer.setSize(w, h, false);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- PS1 material
const G = {
  uRes: { value: new THREE.Vector2(W * 0.3, H * 0.3) },
  uAmb: { value: new THREE.Vector3(0.2, 0.2, 0.2) },
  uLP: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 1)) },
  uLC: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
  uFogC: { value: new THREE.Vector3() },
  uFogN: { value: 5 }, uFogF: { value: 20 },
};
const VS = `
uniform vec2 uRes; uniform vec3 uAmb; uniform vec4 uLP[8]; uniform vec3 uLC[8];
uniform float uFogN, uFogF, uLit; uniform vec2 uUvOff;
varying vec3 vUv; varying vec3 vCol; varying float vFog;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.);
  vec4 mv = viewMatrix * wp;
  vec4 p = projectionMatrix * mv;
  vec3 n = normalize(mat3(modelMatrix) * normal);
  vec3 l = uAmb;
  for (int i = 0; i < 8; i++) {
    vec3 d = uLP[i].xyz - wp.xyz; float dist = length(d);
    float a = clamp(1. - dist / uLP[i].w, 0., 1.); a *= a;
    l += uLC[i] * a * (0.35 + 0.65 * max(dot(n, d / max(dist, .001)), 0.));
  }
  vCol = mix(vec3(1.), l, uLit);
  vFog = clamp((-mv.z - uFogN) / (uFogF - uFogN), 0., 1.);
  p.xy = floor(p.xy / p.w * uRes + .5) / uRes * p.w;   // vertex jitter
  vUv = vec3((uv + uUvOff) * p.w, p.w);                // affine texture warp
  gl_Position = p;
}`;
const FS = `
uniform sampler2D map; uniform float uHasMap, uOpacity; uniform vec3 uColor, uEmis, uFogC;
varying vec3 vUv; varying vec3 vCol; varying float vFog;
void main(){
  vec4 c = vec4(uColor, uOpacity);
  if (uHasMap > .5) c *= texture2D(map, vUv.xy / vUv.z);
  if (c.a < .04) discard;
  c.rgb = c.rgb * vCol + uEmis;
  c.rgb = mix(c.rgb, uFogC, vFog);
  gl_FragColor = c;
}`;
function M(o = {}) {
  return new THREE.ShaderMaterial({
    uniforms: Object.assign({
      map: { value: o.map || null }, uHasMap: { value: o.map ? 1 : 0 },
      uColor: { value: new THREE.Color(o.color ?? 0xffffff) }, uOpacity: { value: o.opacity ?? 1 },
      uEmis: { value: new THREE.Color(o.emis ?? 0x000000) }, uLit: { value: o.lit ?? 1 },
      uUvOff: { value: new THREE.Vector2() },
    }, G),
    vertexShader: VS, fragmentShader: FS,
    transparent: !!o.transparent, side: o.side ?? THREE.FrontSide,
    blending: o.blending ?? THREE.NormalBlending, depthWrite: o.depthWrite ?? true,
  });
}

// post pass: upscale + 15-bit colour with ordered dither + fade
const post = new THREE.ShaderMaterial({
  uniforms: { tD: { value: rt.texture }, tUI: { value: null }, uFade: { value: 1 }, uPx: { value: new THREE.Vector2(W, H) } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
  fragmentShader: `
uniform sampler2D tD, tUI; uniform float uFade; uniform vec2 uPx; varying vec2 vUv;
float b2(vec2 a){ a = floor(a); return fract(a.x / 2. + a.y * a.y * .75); }
float b4(vec2 a){ return b2(.5 * a) * .25 + b2(a); }
void main(){
  vec4 ui = texture2D(tUI, vUv);
  vec3 c = mix(texture2D(tD, vUv).rgb, ui.rgb, ui.a) * uFade;
  c = floor(c * 31. + b4(vUv * uPx)) / 31.;
  gl_FragColor = vec4(c, 1.);
}`, depthTest: false, depthWrite: false,
});
// UI layer: drawn at 320x240 so text and boxes get the same chunky pixels and dither as the 3D
const uiC = document.createElement('canvas'); uiC.width = W; uiC.height = H;
const uiG = uiC.getContext('2d', { willReadFrequently: true });
const uiT = new THREE.CanvasTexture(uiC); uiT.magFilter = uiT.minFilter = THREE.NearestFilter; uiT.generateMipmaps = false; uiT.colorSpace = THREE.NoColorSpace;
post.uniforms.tUI.value = uiT;
const TXH = 64;
const txC = document.createElement('canvas'); txC.width = W; txC.height = TXH;
const txG = txC.getContext('2d', { willReadFrequently: true });
function pixelText(str, x, y, center, col = [255, 255, 255], font = '11px Verdana, Geneva, sans-serif', shadow = [0, 0, 20], off = 1) {
  txG.clearRect(0, 0, W, TXH); txG.font = font; txG.textBaseline = 'top'; txG.fillStyle = '#fff';
  const w = Math.ceil(txG.measureText(str).width); if (center) x = Math.round(x - w / 2);
  txG.fillText(str, 0, 2);
  const hh = Math.min(TXH + off, H - y);
  const src = txG.getImageData(0, 0, W, TXH).data, im = uiG.getImageData(0, y, W, hh), d = im.data;
  const put = (px, py, c) => { if (px < 0 || px >= W || py >= hh) return; const i = (py * W + px) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
  for (const pass of [0, 1]) for (let j = 0; j < TXH; j++) for (let i = 0; i < W - x; i++) {
    if (src[(j * W + i) * 4 + 3] < 120) continue;
    if (pass === 0) put(x + i + off, j + off, shadow); else put(x + i, j, col);
  }
  uiG.putImageData(im, 0, y);
}
let uiKey = '';
function drawUI(sub, prompt, title = 0) {
  const key = sub + '|' + prompt + '|' + title; if (key === uiKey) return; uiKey = key;
  uiG.clearRect(0, 0, W, H);
  if (title) {
    uiG.fillStyle = 'rgba(8,10,40,.45)'; uiG.fillRect(0, 0, W, H);
    pixelText('FLOAT', W / 2, 44, true, [255, 225, 77], 'bold 52px Verdana, Geneva, sans-serif', [210, 68, 122], 3);
    pixelText('sauna \u00b7 zwembad \u00b7 rust', W / 2, 108, true);
    if (title === 2) pixelText('\u25b6 klik om te beginnen', W / 2, 150, true);
    pixelText('WASD = lopen   muis = rondkijken   E = actie', W / 2, 200, true, [191, 233, 255], '9px Verdana, Geneva, sans-serif');
  }
  if (sub !== null) {
    const x = 16, y = 186, w = W - 32, h = 40;
    uiG.fillStyle = '#000014'; uiG.fillRect(x - 1, y - 1, w + 2, h + 2);
    for (let j = 0; j < h; j++) { const k = j / h; uiG.fillStyle = `rgb(${24 - k * 16 | 0},${44 - k * 30 | 0},${150 - k * 80 | 0})`; uiG.fillRect(x, y + j, w, 1); }
    uiG.fillStyle = '#fff'; uiG.fillRect(x + 1, y, w - 2, 1); uiG.fillRect(x + 1, y + h - 1, w - 2, 1); uiG.fillRect(x, y + 1, 1, h - 2); uiG.fillRect(x + w - 1, y + 1, 1, h - 2);
    uiG.fillStyle = '#8fa8ff'; uiG.fillRect(x + 2, y + 1, w - 4, 1); uiG.fillRect(x + 1, y + 2, 1, h - 4);
    if (sub) pixelText(sub, x + 12, y + 11, false, [255, 255, 255]);
  }
  if (prompt) pixelText(prompt, W / 2, 206, true, [255, 255, 255]);
  uiT.needsUpdate = true;
}
const postScene = new THREE.Scene();
postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post));
const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

// ---------------------------------------------------------------- textures
function tex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}
function speckle(g, x, y, w, h, n, cols) {
  for (let i = 0; i < n; i++) { g.fillStyle = cols[rnd() * cols.length | 0]; g.fillRect(x + (rnd() * w | 0), y + (rnd() * h | 0), 1, 1); }
}
function tiles(g, x, y, w, h, sz, cols, grout) {
  g.fillStyle = grout; g.fillRect(x, y, w, h);
  for (let ty = 0; ty < h; ty += sz) for (let tx = 0; tx < w; tx += sz) {
    g.fillStyle = cols[rnd() * cols.length | 0]; g.fillRect(x + tx + 1, y + ty + 1, sz - 1, sz - 1);
    g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(x + tx + 1, y + ty + 1, sz - 1, 1);
  }
}
const T = {
  checker: tex(64, 64, g => {
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      g.fillStyle = (i + j) % 2 ? '#f3e6c6' : '#4fc0ae'; g.fillRect(i * 32, j * 32, 32, 32);
      speckle(g, i * 32, j * 32, 32, 32, 60, (i + j) % 2 ? ['#e6d6b0', '#fff4d8'] : ['#42ad9c', '#63d0bf']);
    }
    g.fillStyle = '#8a8474'; g.fillRect(0, 0, 64, 1); g.fillRect(0, 32, 64, 1); g.fillRect(0, 0, 1, 64); g.fillRect(32, 0, 1, 64);
  }),
  wains: (top, top2, trim, ta, tb, grout) => tex(64, 64, g => {
    g.fillStyle = top; g.fillRect(0, 0, 64, 64); speckle(g, 0, 0, 64, 40, 260, [top2, top]);
    tiles(g, 0, 40, 64, 24, 8, [ta, tb], grout);
    g.fillStyle = trim; g.fillRect(0, 37, 64, 3);
    g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 40, 64, 1);
  }),
  wood: tex(64, 64, g => {
    for (let i = 0; i < 8; i++) {
      g.fillStyle = ['#c98a4b', '#bd7f43', '#d39655', '#c48446'][rnd() * 4 | 0]; g.fillRect(i * 8, 0, 8, 64);
      g.fillStyle = '#8a5527'; g.fillRect(i * 8, 0, 1, 64);
      for (let k = 0; k < 5; k++) { g.fillStyle = 'rgba(110,60,20,.35)'; g.fillRect(i * 8 + 2 + (rnd() * 5 | 0), rnd() * 64 | 0, 1, 6 + rnd() * 14 | 0); }
    }
  }),
  aqua: tex(64, 64, g => tiles(g, 0, 0, 64, 64, 8, ['#7fd6e6', '#69c7dc', '#8fe0ea', '#74cfe2'], '#e9fbff')),
  stone: tex(64, 64, g => tiles(g, 0, 0, 64, 64, 32, ['#d9c7a8', '#cfbc9b', '#e2d2b5'], '#9a8a70') || speckle(g, 0, 0, 64, 64, 300, ['#c4b190', '#eadcc2'])),
  navyFloor: tex(64, 64, g => tiles(g, 0, 0, 64, 64, 16, ['#3a3f8c', '#333877', '#42489b'], '#1c1e4a')),
  ceil: tex(32, 32, g => { g.fillStyle = '#f4ead6'; g.fillRect(0, 0, 32, 32); speckle(g, 0, 0, 32, 32, 90, ['#e8dcc4', '#fff8ea']); }),
  nightCeil: tex(32, 32, g => { g.fillStyle = '#1b1a4a'; g.fillRect(0, 0, 32, 32); speckle(g, 0, 0, 32, 32, 60, ['#24235c', '#151440']); }),
  water: tex(64, 64, g => {
    g.fillStyle = '#2aa7d8'; g.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 46; i++) {
      g.fillStyle = ['#7fe3ff', '#56c8f0', '#bff4ff'][rnd() * 3 | 0];
      const x = rnd() * 64 | 0, y = rnd() * 64 | 0, l = 3 + rnd() * 8 | 0;
      for (let k = 0; k < l; k++) g.fillRect((x + k) % 64, (y + Math.round(Math.sin(k * 0.9) * 1.5) + 64) % 64, 1, 1);
    }
  }),
  towel: tex(16, 16, g => { for (let i = 0; i < 16; i++) { g.fillStyle = i % 4 < 2 ? '#fff' : '#ff8fb3'; g.fillRect(0, i, 16, 1); } }),
  face: tex(16, 16, g => {
    g.fillStyle = '#f0c0a0'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#222'; g.fillRect(4, 6, 2, 2); g.fillRect(10, 6, 2, 2);
    g.fillStyle = '#c0392b'; g.fillRect(5, 11, 6, 1); g.fillRect(4, 10, 1, 1); g.fillRect(11, 10, 1, 1);
    g.fillStyle = '#ff9aa8'; g.fillRect(2, 9, 2, 1); g.fillRect(12, 9, 2, 1);
  }, false),
  door: tex(32, 64, g => {
    g.fillStyle = '#7b4a2a'; g.fillRect(0, 0, 32, 64); g.fillStyle = '#9ad9f2'; g.fillRect(4, 5, 24, 26);
    g.fillStyle = '#d8f3ff'; g.fillRect(6, 7, 6, 10); g.fillStyle = '#7b4a2a'; g.fillRect(15, 5, 2, 26);
    g.fillStyle = '#5d3418'; g.fillRect(4, 36, 24, 22); g.fillStyle = '#ffd24d'; g.fillRect(25, 33, 3, 3);
  }, false),
  blob: tex(64, 64, g => {
    const d = g.createImageData(64, 64);
    const bl = Array.from({ length: 7 }, () => [16 + rnd() * 32, 16 + rnd() * 32, 8 + rnd() * 12]);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      let v = 0; for (const [bx, by, br] of bl) v += Math.exp(-((x - bx) ** 2 + (y - by) ** 2) / (br * br));
      const e = Math.max(0, 1 - Math.hypot(x - 32, y - 32) / 32);
      v = Math.min(1, v * 0.55) * e * (0.8 + rnd() * 0.2);
      const i = (y * 64 + x) * 4; d.data[i] = d.data[i + 1] = d.data[i + 2] = 255; d.data[i + 3] = v * 255;
    }
    g.putImageData(d, 0, 0);
  }, false),
};
function textTex(text, w, h, { bg = '#1d2a6e', fg = '#fff', border = '#ffe14d', font = 'bold', pad = 6 } = {}) {
  return tex(w, h, g => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (border) { g.strokeStyle = border; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4); }
    const lines = text.split('\n');
    let fs = Math.floor((h - pad * 2) / lines.length);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = fg;
    for (; fs > 5; fs--) { g.font = `${font} ${fs}px Helvetica, Arial, sans-serif`; if (lines.every(l => g.measureText(l).width <= w - pad * 2)) break; }
    const lh = Math.min(fs * 1.2, (h - pad * 2) / lines.length);
    lines.forEach((l, i) => g.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lh + 1));
  }, false);
}

// ---------------------------------------------------------------- geometry helpers
const spa = new THREE.Scene();
const cosmos = new THREE.Scene();
function worldUV(g, ox, oy, oz, s) {
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) + ox, y = p.getY(i) + oy, z = p.getZ(i) + oz;
    if (Math.abs(n.getX(i)) > .5) uv.setXY(i, z / s, y / s);
    else if (Math.abs(n.getY(i)) > .5) uv.setXY(i, x / s, z / s);
    else uv.setXY(i, x / s, y / s);
  }
}
function box(parent, x, y, z, sx, sy, sz, mat, tile = 0) {
  const sg = v => Math.max(1, Math.ceil(v / 1.3));
  const g = tile ? new THREE.BoxGeometry(sx, sy, sz, sg(sx), sg(sy), sg(sz)) : new THREE.BoxGeometry(sx, sy, sz);
  if (tile) worldUV(g, x, y, z, tile);
  const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); parent.add(m); return m;
}
// wall in the plane x=c (axis 'z') or z=c (axis 'x'), from a0..a1, with rectangular holes
function wall(axis, c, a0, a1, h, mat, tile, holes = []) {
  const seg = (a, b, y0, y1) => {
    if (b - a < 0.01 || y1 - y0 < 0.01) return;
    if (axis === 'x') box(spa, (a + b) / 2, (y0 + y1) / 2, c, b - a, y1 - y0, 0.2, mat, tile);
    else box(spa, c, (y0 + y1) / 2, (a + b) / 2, 0.2, y1 - y0, b - a, mat, tile);
  };
  let cur = a0;
  for (const o of [...holes].sort((p, q) => p.a - q.a)) {
    seg(cur, o.a, 0, h); seg(o.a, o.b, 0, o.y0); seg(o.a, o.b, o.y1, h); cur = o.b;
  }
  seg(cur, a1, 0, h);
}
function sign(parent, text, x, y, z, w, h, ry, opts) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h, 4, 3), M({ map: textTex(text, 128, Math.max(16, Math.round(128 * h / w)), opts), lit: 0.35 }));
  m.position.set(x, y, z); m.rotation.y = ry; parent.add(m); return m;
}
function plant(x, z, s = 1) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); spa.add(g);
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.4, 6), M({ color: 0xd9683c })); pot.position.y = 0.2; g.add(pot);
  for (let i = 0; i < 5; i++) {
    const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.9 + rnd() * 0.4, 4), M({ color: [0x3fae4b, 0x58c85a, 0x2f9440][i % 3] }));
    const a = i / 5 * PI * 2; leaf.position.set(Math.cos(a) * 0.12, 0.8, Math.sin(a) * 0.12);
    leaf.rotation.set(Math.sin(a) * 0.45, 0, -Math.cos(a) * 0.45); g.add(leaf);
  }
  return g;
}
function lamp(x, y, z) { box(spa, x, y, z, 0.5, 0.06, 0.5, M({ color: 0xfff2c0, lit: 0, emis: 0x222211 })); }

// ---------------------------------------------------------------- the spa
const mLobbyWall = M({ map: T.wains('#ffd9b0', '#ffe6c8', '#e2566f', '#ff9fb0', '#ffb7c2', '#fff0f0') });
const mCorrWall = M({ map: T.wains('#fff1cf', '#fff8e2', '#39b7a5', '#8fe0d2', '#74d3c4', '#f2fffc') });
const mTankWall = M({ map: T.wains('#2d2b6b', '#35337a', '#ffd24d', '#5a4bb0', '#4c3f9c', '#241f5a') });
const mChecker = M({ map: T.checker }), mAqua = M({ map: T.aqua }), mWood = M({ map: T.wood });
const mCeil = M({ map: T.ceil }), mNight = M({ map: T.nightCeil }), mNavy = M({ map: T.navyFloor });
const mWhite = M({ color: 0xf4f4f8 }), mSkin = M({ color: 0xf0c0a0 });

// lobby: x -4..4, z 0..8, h 3
box(spa, 0, -0.05, 4, 8, 0.1, 8, mChecker, 1.2);
box(spa, 0, 3.05, 4, 8, 0.1, 8, mCeil, 1);
wall('x', 8.1, -4, 4, 3, mLobbyWall, 3);
wall('z', -4.1, 0, 8, 3, mLobbyWall, 3);
wall('z', 4.1, 0, 8, 3, mLobbyWall, 3);
wall('x', -0.1, -4, 4, 3, mLobbyWall, 3, [{ a: -1.25, b: 1.25, y0: 0, y1: 2.6 }]);
// corridor: x -1.25..1.25, z -14..0, h 2.6
box(spa, 0, -0.05, -7, 2.5, 0.1, 14, mAqua, 1.6);
box(spa, 0, 2.65, -7, 2.5, 0.1, 14, mCeil, 1);
wall('z', -1.35, -14, 0, 2.6, mCorrWall, 2.6, [{ a: -5.7, b: -4.3, y0: 0.9, y1: 2.0 }]);
wall('z', 1.35, -14, 0, 2.6, mCorrWall, 2.6, [{ a: -11, b: -8.5, y0: 0.8, y1: 2.1 }]);
// tank room: x -3.5..3.5, z -21..-14, h 3
box(spa, 0, -0.05, -17.5, 7, 0.1, 7, mNavy, 1.6);
box(spa, 0, 3.05, -17.5, 7, 0.1, 7, mNight, 1);
wall('x', -14.1, -3.5, 3.5, 3, mTankWall, 3, [{ a: -0.9, b: 0.9, y0: 0, y1: 2.2 }]);
wall('x', -21.1, -3.5, 3.5, 3, mTankWall, 3);
wall('z', -3.6, -21, -14, 3, mTankWall, 3);
wall('z', 3.6, -21, -14, 3, mTankWall, 3);

// --- lobby dressing
box(spa, -2.7, 0.55, 3.5, 1.0, 1.1, 3.2, mWood, 1);
box(spa, -2.7, 1.13, 3.5, 1.2, 0.06, 3.4, M({ color: 0xfff3dc }));
const bell = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.1, 6), M({ color: 0xffd24d, emis: 0x221a00 })); bell.position.set(-2.5, 1.21, 2.6); spa.add(bell);
sign(spa, 'WELKOM', -3.98, 2.2, 3.5, 2.2, 0.55, PI / 2, { bg: '#e2566f', border: '#fff' });
sign(spa, 'FLOAT ▲', 0, 2.8, 0.02, 2.3, 0.38, 0, { bg: '#1d2a6e' });
sign(spa, 'VANDAAG\n100%\nONTSPANNEN', 3.98, 1.75, 5.6, 1.0, 1.2, -PI / 2, { bg: '#ffe14d', fg: '#1d2a6e', border: '#e2566f' });
sign(spa, 'TIP: adem in...\nen weer uit', 3.98, 1.7, 1.6, 1.2, 0.6, -PI / 2, { bg: '#39b7a5', border: '#fff' });
const doorM = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.3), M({ map: T.door })); doorM.position.set(0, 1.15, 7.98); doorM.rotation.y = PI; spa.add(doorM);
sign(spa, 'UITGANG', 0, 2.55, 7.98, 0.9, 0.22, PI, { bg: '#2f9440', border: null });
box(spa, 0, 0.005, 4.2, 1.6, 0.01, 4.5, M({ color: 0xe2566f }));
box(spa, 0, 0.01, 4.2, 1.3, 0.01, 4.2, M({ color: 0xffb7c2 }));
plant(3.4, 0.7, 1.2); plant(-3.4, 0.7, 1.0); plant(3.4, 7.3, 1.3);
box(spa, 3.4, 0.42, 4, 0.8, 0.08, 2.4, mWood);
box(spa, 3.4, 0.2, 3.0, 0.7, 0.4, 0.1, mWood); box(spa, 3.4, 0.2, 5.0, 0.7, 0.4, 0.1, mWood);
[0xffffff, 0x8fe0d2, 0xff9fb0, 0xffffff, 0xffe14d].forEach((c, i) => box(spa, 3.4, 0.5 + i * 0.07, 3.5, 0.5, 0.065, 0.36, M({ color: c })));
[[2.75, 4.6], [2.75, 4.85]].forEach(([x, z]) => box(spa, x, 0.03, z, 0.28, 0.06, 0.11, M({ color: 0x39b7a5 })));
lamp(0, 2.97, 4); lamp(-2.5, 2.97, 2); lamp(2.5, 2.97, 6);
// receptionist
const recep = new THREE.Group(); recep.position.set(-3.45, 0, 3.5); spa.add(recep);
box(recep, 0, 1.15, 0, 0.36, 0.6, 0.5, mWhite);
box(recep, 0.12, 1.0, 0.33, 0.12, 0.42, 0.12, mWhite); box(recep, 0.12, 1.0, -0.33, 0.12, 0.42, 0.12, mWhite);
const rHead = new THREE.Group(); rHead.position.y = 1.64; recep.add(rHead);
box(rHead, 0, 0, 0, 0.32, 0.32, 0.32, [M({ map: T.face }), mSkin, mSkin, mSkin, mSkin, mSkin]);
box(rHead, -0.03, 0.17, 0, 0.36, 0.12, 0.36, M({ color: 0x6b3a1e }));
box(rHead, -0.16, 0.26, 0, 0.16, 0.16, 0.16, M({ color: 0x6b3a1e }));

// --- corridor dressing
lamp(0, 2.57, -2.5); lamp(0, 2.57, -7); lamp(0, 2.57, -11.5);
sign(spa, 'SAUNA', -1.24, 2.25, -5, 0.9, 0.24, PI / 2, { bg: '#d9683c', border: '#fff' });
sign(spa, 'ZWEMBAD', 1.24, 2.33, -9.75, 1.1, 0.24, -PI / 2, { bg: '#2aa7d8', border: '#fff' });
sign(spa, 'STILTE\nA.U.B.', -1.24, 1.6, -11.6, 0.6, 0.6, PI / 2, { bg: '#fff', fg: '#39b7a5', border: '#39b7a5' });
sign(spa, 'FLOAT', 0, 2.4, -13.98, 1.0, 0.26, 0, { bg: '#1d2a6e' });
sign(spa, 'BADJASSEN', 1.24, 2.05, -2.6, 0.9, 0.2, -PI / 2, { bg: '#fff', fg: '#e2566f', border: null });
[0xffffff, 0xff9fb0, 0x8fe0d2].forEach((c, i) => { box(spa, 1.19, 1.35, -2.1 - i * 0.5, 0.1, 1.0, 0.34, M({ color: c })); box(spa, 1.2, 1.88, -2.1 - i * 0.5, 0.08, 0.06, 0.06, M({ color: 0xffd24d })); });
box(spa, 1.19, 1.3, -5.2, 0.04, 0.9, 0.7, M({ map: T.towel }));
// sauna (peek through window on the left)
box(spa, -2.95, -0.05, -5, 3.1, 0.1, 3, mWood, 1);
box(spa, -2.95, 2.65, -5, 3.1, 0.1, 3, mWood, 1);
wall('z', -4.6, -6.5, -3.5, 2.6, mWood, 1); wall('x', -6.6, -4.5, -1.45, 2.6, mWood, 1); wall('x', -3.4, -4.5, -1.45, 2.6, mWood, 1);
box(spa, -3.9, 0.45, -5, 1.0, 0.1, 2.9, mWood, 1); box(spa, -4.25, 0.95, -5, 0.5, 0.1, 2.9, mWood, 1);
box(spa, -3.5, 0.2, -5, 0.1, 0.4, 2.9, mWood, 1);
box(spa, -2.1, 0.4, -6.1, 0.5, 0.8, 0.5, M({ color: 0x333338 }));
const coals = box(spa, -2.1, 0.84, -6.1, 0.42, 0.1, 0.42, M({ color: 0xff7722, lit: 0, emis: 0x331100 }));
box(spa, -2.1, 0.15, -5.4, 0.25, 0.3, 0.25, M({ color: 0x9a6a3a }));
const sitter = new THREE.Group(); sitter.position.set(-3.95, 0.5, -5.2); spa.add(sitter);
box(sitter, 0, 0.35, 0, 0.3, 0.6, 0.45, M({ color: 0xf2a58c }));
box(sitter, 0.05, 0.12, 0, 0.5, 0.25, 0.5, mWhite);
box(sitter, 0.32, -0.15, 0.13, 0.13, 0.5, 0.13, M({ color: 0xf2a58c })); box(sitter, 0.32, -0.15, -0.13, 0.13, 0.5, 0.13, M({ color: 0xf2a58c }));
const sHead = box(sitter, 0, 0.82, 0, 0.3, 0.3, 0.3, [M({ map: T.face, color: 0xffb0a0 }), ...Array(5).fill(M({ color: 0xf2a58c }))]);
box(sitter, 0, 1.0, 0, 0.34, 0.12, 0.34, mWhite);
const glassL = box(spa, -1.42, 1.45, -5, 0.02, 1.1, 1.4, M({ color: 0xffb060, opacity: 0.18, transparent: true, lit: 0, depthWrite: false }));
// pool (peek through window on the right)
box(spa, 3.7, -0.55, -9.75, 4.6, 0.1, 4.5, mAqua, 1);
box(spa, 1.7, -0.25, -9.75, 0.5, 0.5, 4.5, mAqua, 1);
box(spa, 3.7, 2.65, -9.75, 4.6, 0.1, 4.5, mCeil, 1);
wall('z', 6.1, -12, -7.5, 2.6, mAqua, 1); wall('x', -12.1, 1.45, 6, 2.6, mAqua, 1); wall('x', -7.4, 1.45, 6, 2.6, mAqua, 1);
const mWater = M({ map: T.water, opacity: 0.85, transparent: true, emis: 0x061820 });
const poolW = new THREE.Mesh(new THREE.PlaneGeometry(4.1, 4.5, 4, 4), mWater); poolW.rotation.x = -PI / 2; poolW.position.set(4.0, -0.12, -9.75); spa.add(poolW);
const duck = new THREE.Group(); spa.add(duck);
box(duck, 0, 0.08, 0, 0.3, 0.18, 0.22, M({ color: 0xffe14d })); box(duck, 0.12, 0.24, 0, 0.16, 0.16, 0.16, M({ color: 0xffe14d }));
box(duck, 0.23, 0.22, 0, 0.08, 0.05, 0.1, M({ color: 0xff8a1e })); box(duck, -0.17, 0.14, 0, 0.08, 0.1, 0.14, M({ color: 0xffe14d }));
const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), M({ color: 0xff6f91 })); spa.add(ball);
sign(spa, 'NIET\nDUIKEN', 6.0, 1.5, -9.75, 0.9, 0.7, -PI / 2, { bg: '#fff', fg: '#e2566f', border: '#e2566f' });
plant(5.4, -8.1, 1.2).position.y = -0.5;
box(spa, 1.42, 1.45, -9.75, 0.02, 1.3, 2.5, M({ color: 0xa0f0ff, opacity: 0.12, transparent: true, lit: 0, depthWrite: false }));

// --- tank room dressing
const TZ = -18.5;
const mTank = M({ color: 0xf2f4ff }), mTankIn = M({ color: 0xbfe9ff });
box(spa, -0.8, 0.425, TZ, 0.1, 0.85, 2.8, mTank); box(spa, 0.8, 0.425, TZ, 0.1, 0.85, 2.8, mTank);
box(spa, 0, 0.425, TZ + 1.35, 1.5, 0.85, 0.1, mTank); box(spa, 0, 0.425, TZ - 1.35, 1.5, 0.85, 0.1, mTank);
box(spa, 0, 0.15, TZ, 1.5, 0.3, 2.6, mTankIn);
box(spa, 0, 0.12, TZ + 1.65, 1.0, 0.24, 0.4, mTank);
box(spa, 0, 0.87, TZ + 1.35, 1.72, 0.05, 0.14, M({ color: 0xffd24d }));
const mTankWater = M({ map: T.water, opacity: 0.9, transparent: true, emis: 0x0a2a30 });
const tankW = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.6, 2, 3), mTankWater); tankW.rotation.x = -PI / 2; tankW.position.set(0, 0.6, TZ); spa.add(tankW);
const lidPivot = new THREE.Group(); lidPivot.position.set(-0.85, 0.85, TZ); spa.add(lidPivot);
{
  const g = new THREE.CylinderGeometry(0.85, 0.85, 2.8, 8, 1, false, PI / 2, PI); g.rotateX(PI / 2); g.translate(0.85, 0, 0);
  lidPivot.add(new THREE.Mesh(g, M({ color: 0xe8ecff, side: THREE.DoubleSide })));
}
const LID_OPEN = 1.85; lidPivot.rotation.z = LID_OPEN;
sign(spa, 'FLOAT CABINE\n\nstap in\nen laat los', -3.48, 1.7, -17.2, 1.3, 1.1, PI / 2, { bg: '#1d2a6e' });
sign(spa, '60 MIN\nniets', 3.48, 1.7, -17.2, 1.0, 0.8, -PI / 2, { bg: '#5a4bb0' });
box(spa, 2.6, 0.25, -15.2, 0.5, 0.5, 0.5, mWood);
[0xffffff, 0x8fe0d2].forEach((c, i) => box(spa, 2.6, 0.54 + i * 0.07, -15.2, 0.42, 0.065, 0.32, M({ color: c })));
[[-2.9, -20.4], [-2.5, -20.5], [2.8, -20.4], [-2.95, -15.0]].forEach(([x, z], i) => {
  box(spa, x, 0.12, z, 0.14, 0.24 - i * 0.03, 0.14, M({ color: 0xfff3dc }));
  box(spa, x, 0.29 - i * 0.03, z, 0.05, 0.08, 0.05, M({ color: 0xffd060, lit: 0, emis: 0x332200 }));
});
for (let i = 0; i < 40; i++) box(spa, -3.2 + rnd() * 6.4, 2.985, -20.7 + rnd() * 6.4, 0.05, 0.02, 0.05, M({ color: [0xffffff, 0xffe14d, 0xbfe9ff][i % 3], lit: 0 }));
plant(-2.8, -16.0, 1.1);

// lights + environment
const SPA_LIGHTS = [
  [0, 2.5, 4, 10, 1.0, 0.9, 0.75], [0, 2.2, -2.5, 6.5, 0.85, 0.78, 0.62], [0, 2.2, -7, 6.5, 0.85, 0.78, 0.62], [0, 2.2, -11.5, 6.5, 0.85, 0.78, 0.62],
  [-3, 1.2, -5, 5, 1.3, 0.55, 0.15], [3.7, 1.4, -9.75, 6, 0.25, 0.85, 1.0], [0, 2.6, -17, 8.5, 0.55, 0.5, 1.0], [0, 1.1, TZ, 4.5, 0.2, 0.9, 0.85],
];
function setEnv(which) {
  if (which === 'spa') {
    SPA_LIGHTS.forEach((l, i) => { G.uLP.value[i].set(l[0], l[1], l[2], l[3]); G.uLC.value[i].set(l[4], l[5], l[6]); });
    G.uAmb.value.set(0.3, 0.28, 0.33); G.uFogC.value.set(0.1, 0.07, 0.14); G.uFogN.value = 7; G.uFogF.value = 26;
    renderer.setClearColor(0x1a1224);
  } else {
    G.uLC.value.forEach(c => c.set(0, 0, 0));
    G.uLP.value[0].set(-5, 6, 4, 60); G.uLC.value[0].set(0.75, 0.72, 0.7);
    G.uAmb.value.set(0.5, 0.5, 0.56); G.uFogN.value = 1e5; G.uFogF.value = 2e5;
    renderer.setClearColor(0x000000);
  }
}

// ---------------------------------------------------------------- the cosmos
function makeStars(n, size, bright) {
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const tint = [[1, 1, 1], [0.7, 0.82, 1], [1, 0.86, 0.7], [1, 0.72, 0.92]];
  const v = new THREE.Vector3(), tiltAxis = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i < n; i++) {
    if (rnd() < 0.68) { const a = rnd() * PI * 2, lat = gauss() * 0.17; v.set(Math.cos(a) * Math.cos(lat), Math.sin(lat), Math.sin(a) * Math.cos(lat)).applyAxisAngle(tiltAxis, 0.5); }
    else v.set(gauss(), gauss(), gauss()).normalize();
    v.multiplyScalar(60); pos.set([v.x, v.y, v.z], i * 3);
    const t = tint[rnd() * 4 | 0], b = (0.25 + rnd() ** 2 * 0.75) * bright; col.set([t[0] * b, t[1] * b, t[2] * b], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false }));
}
const sky = new THREE.Group(); cosmos.add(sky);
const stars1 = makeStars(1700, 1, 1), stars2 = makeStars(160, 2, 1.1);
sky.add(stars1, stars2);
const nebulae = [];
{
  const cols = [0x7a3cff, 0x2f6bff, 0xff4fa3, 0x22c7c7, 0x9b5cff, 0xff7a5c, 0x3c8cff, 0xc04cff, 0x2fd0a0];
  for (let k = -4; k <= 4; k++) {
    const a = -PI / 2 + k * 0.23 + gauss() * 0.04;
    const p = new THREE.Vector3(Math.cos(a), gauss() * 0.07, Math.sin(a)).applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.5).multiplyScalar(45);
    const s = 24 + rnd() * 16;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), M({ map: T.blob, color: cols[k + 4], lit: 0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.position.copy(p); m.lookAt(0, 0, 0); m.rotation.z = rnd() * 6; m.userData.o = 0.42 + rnd() * 0.2; sky.add(m); nebulae.push(m);
  }
  const core = new THREE.Mesh(new THREE.PlaneGeometry(30, 22), M({ map: T.blob, color: 0xffd9a0, lit: 0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  core.position.set(0, 0, -44); core.userData.o = 0.5; sky.add(core); nebulae.push(core);
}

// head: low-poly shell with the photo projected on the front
const headG = new THREE.Group(); headG.position.set(0, 0.35, -6); headG.scale.setScalar(1.55); cosmos.add(headG);
let headMat = null, headPos = null, headBase = null, headJaw = null;
const fadeMats = [];
let skinHex = 0xdca48c;
function buildHead(img) {
  const S = 128, CX = 95, CY = 12, CW = 400, CH = 452;       // crop of the source photo
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, CX, CY, CW, CH, 0, 0, S, S);
  const im = g.getImageData(0, 0, S, S), d = im.data;
  const lum = i => (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
  const sat = i => Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  const out = new Uint8Array(S * S);                          // 1 = background / clothing
  const flood = (seeds, test) => {
    const st = seeds.filter(p => !out[p] && test(p * 4)); st.forEach(p => out[p] = 1);
    while (st.length) {
      const p = st.pop(), x = p % S, y = p / S | 0;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
        const q = ny * S + nx; if (!out[q] && test(q * 4)) { out[q] = 1; st.push(q); }
      }
    }
  };
  const edge = []; for (let i = 0; i < S; i++) { edge.push(i, i * S, i * S + S - 1); }
  flood(edge, i => sat(i) < 17 && lum(i) > 112);
  const bottom = []; for (let i = 0; i < S; i++) bottom.push((S - 1) * S + i);
  flood(bottom, i => lum(i) < 62);
  // per-row silhouette
  const L = new Array(S).fill(-1), R = new Array(S).fill(-1);
  for (let y = 0; y < S; y++) {
    let best = 0, run = 0, start = 0;
    for (let x = 0; x <= S; x++) {
      if (x < S && !out[y * S + x]) { if (!run) start = x; run++; }
      else { if (run > best) { best = run; L[y] = start; R[y] = x - 1; } run = 0; }
    }
    if (best < 4) L[y] = R[y] = -1;
  }
  let top = 0; while (top < S && L[top] < 0) top++;
  let bot = S - 1; while (bot > top && L[bot] < 0) bot--;
  // paint everything outside the silhouette with nearby skin so stretched edges stay skin-coloured
  for (let y = 0; y < S; y++) {
    const yy = Math.min(bot, Math.max(top + 2, y)); const l = L[yy], r = R[yy]; if (l < 0) continue;
    for (let x = 0; x < S; x++) {
      if (y >= top && y <= bot && x >= L[y] && x <= R[y] && L[y] >= 0) continue;
      const sx = x < (l + r) / 2 ? Math.min(r, l + 3) : Math.max(l, r - 3);
      const a = (y * S + x) * 4, b = (yy * S + sx) * 4; d[a] = d[b]; d[a + 1] = d[b + 1]; d[a + 2] = d[b + 2];
    }
  }
  g.putImageData(im, 0, 0);
  const fi = (Math.round(top + (bot - top) * 0.2) * S + (S >> 1)) * 4;
  skinHex = (d[fi] << 16) | (d[fi + 1] << 8) | d[fi + 2];
  const t = new THREE.CanvasTexture(c);
  t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace;

  // rings from crown to chin
  const RINGS = 15, SEG = 10, AW = 2 * CW / CH;
  const mouthRow = (388 - CY) / CH * S, noseRow = (300 - CY) / CH * S;
  const X = px => (px / S - 0.5) * AW, Y = row => (0.5 - (row - top) / (bot - top)) * 2;
  const rings = [];
  for (let k = 0; k <= RINGS; k++) {
    const row = lerp(top, bot, k / RINGS); let l = 0, r = 0, n = 0;
    for (let y = Math.max(top, Math.round(row) - 2); y <= Math.min(bot, Math.round(row) + 2); y++) if (L[y] >= 0) { l += L[y]; r += R[y]; n++; }
    l /= n; r /= n;
    let cx = (l + r) / 2, hw = (r - l) / 2;
    if (k === RINGS) hw *= 0.55;
    rings.push({ row, cx, hw, jaw: clamp01((row - mouthRow) / 5) });
  }
  // the crown is rebuilt as a clean dome (the photo's highlight confuses the mask there)
  let cx0 = 0, cn = 0; for (let k = 6; k <= 11; k++) { cx0 += rings[k].cx; cn++; } cx0 /= cn;
  const KR = 6, ref = rings[KR], hwRef = Math.max(cx0 - (ref.cx - ref.hw), ref.cx + ref.hw - cx0);
  for (let k = 0; k <= KR; k++) { rings[k].cx = cx0; rings[k].hw = Math.max(1.5, hwRef * Math.sqrt(1 - ((KR - k) / KR) ** 2)); }
  const fore = [X(S / 2) / AW + 0.5, 1 - lerp(top, bot, 0.22) / S];
  const pts = [], uvs = [], jaws = [];
  const vert = (k, j, back) => {
    const r = rings[k], ph = PI - PI * j / SEG, cs = Math.cos(ph), sn = Math.sin(ph);
    const x = X(r.cx + r.hw * cs), y = Y(r.row), depth = (r.hw / S) * AW * 1.02 + 0.05;
    let z = depth * sn * (back ? -1.15 : 1);
    if (!back) {
      z += 0.2 * Math.exp(-(((x - X(rings[8].cx)) / 0.16) ** 2 + ((r.row - noseRow) / 9) ** 2));
      z -= 0.05 * clamp01((r.row - mouthRow) / 20);
    }
    const uv = back ? fore : [(r.cx + r.hw * cs * 0.93) / S, 1 - r.row / S];
    return { p: [x, y, z - 0.1], uv, jaw: r.jaw };
  };
  const tri = (a, b, cc) => {
    const ax = b.p[0] - a.p[0], ay = b.p[1] - a.p[1], az = b.p[2] - a.p[2], bx = cc.p[0] - a.p[0], by = cc.p[1] - a.p[1], bz = cc.p[2] - a.p[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const mx = a.p[0] + b.p[0] + cc.p[0], my = a.p[1] + b.p[1] + cc.p[1], mz = a.p[2] + b.p[2] + cc.p[2] + 0.3;
    const o = nx * mx + ny * my + nz * mz < 0 ? [a, cc, b] : [a, b, cc];
    for (const v of o) { pts.push(...v.p); uvs.push(...v.uv); jaws.push(v.jaw); }
  };
  for (const back of [false, true]) for (let k = 0; k < RINGS; k++) for (let j = 0; j < SEG; j++) {
    const a = vert(k, j, back), b = vert(k, j + 1, back), cc = vert(k + 1, j, back), dd = vert(k + 1, j + 1, back);
    tri(a, cc, b); tri(b, cc, dd);
  }
  const geo = new THREE.BufferGeometry();
  headBase = new Float32Array(pts); headJaw = jaws;
  headPos = new THREE.BufferAttribute(new Float32Array(pts), 3);
  geo.setAttribute('position', headPos); geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geo.computeVertexNormals();
  headMat = M({ map: t, lit: 0.55, transparent: true, opacity: 0 });
  headG.add(new THREE.Mesh(geo, headMat)); fadeMats.push(headMat);
  const collarM = M({ color: 0x1b1b22, transparent: true, opacity: 0 }); fadeMats.push(collarM);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 0.6, 8), collarM); collar.position.set(0, -1.32, -0.3); headG.add(collar);
  const fold = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.14, 8), collarM); fold.position.set(0, -1.06, -0.3); headG.add(fold);

  if (Q.get('debug') === 'face') {
    g.strokeStyle = '#0f0'; g.beginPath();
    rings.forEach(r => { g.moveTo(r.cx - r.hw, r.row); g.lineTo(r.cx + r.hw, r.row); }); g.stroke();
    c.style.cssText = 'position:fixed;left:0;top:0;width:512px;height:512px;image-rendering:pixelated;z-index:9'; document.body.append(c);
  }
}

// hands + gifts
const hands = [];
function buildHands() {
  const skin = M({ color: skinHex }), sleeve = M({ color: 0x1b1b22 });
  for (const side of [-1, 1]) {
    const h = new THREE.Group(); cosmos.add(h); h.visible = false;
    box(h, 0, 0, 0, 0.44, 0.12, 0.44, skin);
    for (let i = 0; i < 4; i++) { const f = box(h, -0.165 + i * 0.11, 0.03, 0.38, 0.095, 0.1, 0.36, skin); f.rotation.x = -0.22; }
    const th = box(h, side * 0.29, 0.03, 0.12, 0.11, 0.1, 0.28, skin); th.rotation.y = side * 0.7;
    box(h, 0, -0.01, -0.34, 0.42, 0.2, 0.26, sleeve); box(h, 0, -0.03, -0.6, 0.34, 0.17, 0.3, sleeve);
    hands.push(h);
  }
  // highlighter (left on screen)
  const hl = new THREE.Group(); hl.position.set(0, 0.2, 0.14); hl.rotation.y = 0.25; hands[0].add(hl);
  const yel = M({ color: 0xffee22, lit: 0.5, emis: 0x1c1800 }), yel2 = M({ color: 0xffc400, lit: 0.5, emis: 0x1c1000 }), blk = M({ color: 0x18181c });
  const cyl = (r, l, x, m) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 6), m); o.rotation.z = PI / 2; o.position.x = x; hl.add(o); return o; };
  cyl(0.085, 0.52, 0, yel); cyl(0.095, 0.24, 0.36, yel2); cyl(0.06, 0.05, -0.285, blk);
  box(hl, 0.36, 0.1, 0, 0.2, 0.025, 0.05, yel2); box(hl, 0, 0, 0, 0.2, 0.172, 0.172, blk).rotation.x = PI / 6;
  box(hl, 0, 0, 0, 0.14, 0.18, 0.18, M({ color: 0xffffff })).rotation.x = PI / 6;
  // little black book (right on screen)
  const cover = M({ map: textTex('About\nMachine\nLearning', 128, 176, { bg: '#111114', fg: '#fff', border: '#c9a23a', pad: 14 }), lit: 0.4 });
  const pages = M({ color: 0xf2ead8 }), bk = M({ color: 0x111114 });
  const book = box(hands[1], 0, 0.13, 0.1, 0.56, 0.09, 0.77, [pages, bk, cover, bk, pages, pages]);
  book.rotation.y = -0.12;
}

// ---------------------------------------------------------------- audio
let AC = null, master, musicBus, musicLP, revIn, sfx, noiseBuf, waterGain, droneGain;
let musicMode = 'spa', nextChord = 0, nextChime = 0, chordIx = 0;
const hz = n => 440 * 2 ** ((n - 69) / 12);
function initAudio() {
  if (AC) return;
  try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
  master = AC.createGain(); master.gain.value = 0.9; master.connect(AC.destination);
  const dl = AC.createDelay(1); dl.delayTime.value = 0.39; const fb = AC.createGain(); fb.gain.value = 0.5;
  const dlp = AC.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2200;
  revIn = AC.createGain(); revIn.connect(dl); dl.connect(dlp); dlp.connect(fb); fb.connect(dl);
  const revOut = AC.createGain(); revOut.gain.value = 0.55; dlp.connect(revOut); revOut.connect(master);
  musicLP = AC.createBiquadFilter(); musicLP.type = 'lowpass'; musicLP.frequency.value = 7000;
  musicBus = AC.createGain(); musicBus.gain.value = 0.0; musicBus.connect(musicLP); musicLP.connect(master); musicLP.connect(revIn);
  musicBus.gain.linearRampToValueAtTime(1, AC.currentTime + 3);
  sfx = AC.createGain(); sfx.connect(master); const sr = AC.createGain(); sr.gain.value = 0.25; sfx.connect(sr); sr.connect(revIn);
  noiseBuf = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate);
  const nd = noiseBuf.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  // water bed
  const ns = AC.createBufferSource(); ns.buffer = noiseBuf; ns.loop = true;
  const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 650; bp.Q.value = 1.6;
  const lfo = AC.createOscillator(); lfo.frequency.value = 0.37; const lg = AC.createGain(); lg.gain.value = 320; lfo.connect(lg); lg.connect(bp.frequency);
  waterGain = AC.createGain(); waterGain.gain.value = 0; ns.connect(bp); bp.connect(waterGain); waterGain.connect(master); ns.start(); lfo.start();
  // dark drone
  const dr = AC.createOscillator(); dr.frequency.value = 46; const dr2 = AC.createOscillator(); dr2.frequency.value = 69.3;
  droneGain = AC.createGain(); droneGain.gain.value = 0; dr.connect(droneGain); dr2.connect(droneGain); droneGain.connect(master); dr.start(); dr2.start();
  nextChord = AC.currentTime + 0.2; nextChime = AC.currentTime + 2;
  setInterval(musicTick, 200);
}
function tone(type, f, t, dur, vol, atk, dest, detune = 0) {
  const o = AC.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune;
  const g = AC.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + atk);
  g.gain.setTargetAtTime(0, t + Math.max(atk, dur * 0.5), dur * 0.22);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur * 2 + 1); return o;
}
const SPA_CH = [[48, 55, 64, 71], [45, 52, 60, 67], [41, 53, 57, 64], [43, 50, 59, 69]], SPA_SC = [72, 74, 76, 79, 81, 84, 86];
const COS_CH = [[38, 45, 54, 64], [35, 47, 54, 62], [43, 50, 59, 66], [33, 45, 52, 61]], COS_SC = [78, 81, 83, 86, 88, 90, 93];
function musicTick() {
  if (!AC || musicMode === 'off') return;
  const now = AC.currentTime, cos = musicMode === 'cosmos';
  if (nextChord < now) nextChord = now + 0.05;
  if (nextChime < now) nextChime = now + 0.05;
  while (nextChord < now + 0.6) {
    const ch = (cos ? COS_CH : SPA_CH)[chordIx++ % 4], len = cos ? 11 : 8;
    ch.forEach((n, i) => {
      tone(cos ? 'sawtooth' : 'triangle', hz(n), nextChord, len, cos ? 0.028 : 0.05, len * 0.35, cos ? cosLP() : musicBus, i * 4 - 6);
      tone('sine', hz(n + 12), nextChord, len, 0.022, len * 0.4, musicBus, 5);
    });
    nextChord += len * 0.82;
  }
  while (nextChime < now + 0.6) {
    const sc = cos ? COS_SC : SPA_SC, n = sc[Math.random() * sc.length | 0];
    tone('sine', hz(n), nextChime, cos ? 4 : 2.4, 0.05, 0.01, musicBus);
    tone('sine', hz(n) * 2.01, nextChime, 1.2, 0.012, 0.01, musicBus);
    nextChime += cos ? 1.6 + Math.random() * 3.5 : 0.9 + Math.random() * 2.2;
  }
}
let _cosLP = null;
function cosLP() {
  if (!_cosLP) { _cosLP = AC.createBiquadFilter(); _cosLP.type = 'lowpass'; _cosLP.frequency.value = 520; _cosLP.Q.value = 2; _cosLP.connect(musicBus);
    const l = AC.createOscillator(); l.frequency.value = 0.08; const lg = AC.createGain(); lg.gain.value = 260; l.connect(lg); lg.connect(_cosLP.frequency); l.start(); }
  return _cosLP;
}
function noiseHit(f0, f1, dur, vol, q = 0.8, type = 'bandpass') {
  if (!AC) return; const t = AC.currentTime;
  const s = AC.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const f = AC.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = AC.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.015); g.gain.setTargetAtTime(0, t + 0.03, dur * 0.3);
  s.connect(f); f.connect(g); g.connect(sfx); s.start(t, Math.random()); s.stop(t + dur * 2 + 0.2);
}
const S = {
  step: () => noiseHit(700 + Math.random() * 300, 300, 0.09, 0.1, 1.2),
  splash(v = 1) {
    if (!AC) return; noiseHit(1800, 350, 0.8, 0.3 * v, 0.7); noiseHit(5000, 1500, 0.5, 0.1 * v, 0.5, 'highpass');
    for (let i = 0; i < 9; i++) { const t = AC.currentTime + 0.1 + Math.random() * 1.2, f = 350 + Math.random() * 700;
      const o = AC.createOscillator(); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 2.2, t + 0.07);
      const g = AC.createGain(); g.gain.setValueAtTime(0.05 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.08); o.connect(g); g.connect(sfx); o.start(t); o.stop(t + 0.1); }
  },
  creak() {
    if (!AC) return; const t = AC.currentTime, o = AC.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(62, t); o.frequency.linearRampToValueAtTime(41, t + 3.4);
    const f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 260; const g = AC.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.11, t + 0.5); g.gain.linearRampToValueAtTime(0.07, t + 3.2); g.gain.linearRampToValueAtTime(0, t + 3.5);
    o.connect(f); f.connect(g); g.connect(sfx); o.start(t); o.stop(t + 3.6);
  },
  thunk() {
    if (!AC) return; const t = AC.currentTime, o = AC.createOscillator(); o.frequency.setValueAtTime(85, t); o.frequency.exponentialRampToValueAtTime(34, t + 0.4);
    const g = AC.createGain(); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.9); o.connect(g); g.connect(sfx); o.start(t); o.stop(t + 1);
    noiseHit(400, 90, 0.25, 0.4, 0.6, 'lowpass');
  },
  jingle() { if (!AC) return; const t = AC.currentTime; [76, 80, 83, 88, 92].forEach((n, i) => { tone('triangle', hz(n), t + i * 0.1, i === 4 ? 1.6 : 0.3, 0.09, 0.01, sfx); tone('square', hz(n), t + i * 0.1, 0.2, 0.018, 0.01, sfx); });
    [64, 68, 71].forEach(n => tone('triangle', hz(n), t + 0.4, 1.8, 0.05, 0.02, sfx)); },
  voice(syl) {
    if (!AC) return; const t0 = AC.currentTime;
    for (const s of syl) {
      const t = t0 + s.t, o = AC.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(s.f0, t); o.frequency.linearRampToValueAtTime(s.f0 * s.gl, t + s.d);
      const g = AC.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.02); g.gain.setValueAtTime(0.5, t + s.d * 0.6); g.gain.linearRampToValueAtTime(0, t + s.d);
      for (const [fq, q, v] of [[s.f1, 5, 1], [s.f2, 8, 0.6], [2600, 6, 0.15]]) { const b = AC.createBiquadFilter(); b.type = 'bandpass'; b.frequency.value = fq; b.Q.value = q; const bg = AC.createGain(); bg.gain.value = v; o.connect(b); b.connect(bg); bg.connect(g); }
      g.connect(sfx); o.start(t); o.stop(t + s.d + 0.05);
    }
  },
};
const ramp = (param, v, secs) => { if (AC) param.setTargetAtTime(v, AC.currentTime, secs / 3); };

// ---------------------------------------------------------------- player + flow
const camera = new THREE.PerspectiveCamera(62, 4 / 3, 0.07, 130);
camera.rotation.order = 'YXZ';
const P = { x: 0, z: 6.6, yaw: 0, pitch: 0, walk: 0, stepAt: 0.5 };
const EYE = 1.6;
const RECTS = [[-3.65, 0.35, 3.65, 7.65], [-0.9, -13.6, 0.9, 0.6], [-0.55, -14.6, 0.55, -13.4], [-3.15, -20.65, 3.15, -14.4]];
const OBST = [[-3.65, 1.55, -1.8, 5.45], [2.65, 2.45, 4, 5.55], [-1.2, -20.3, 1.2, -16.25], [2.0, -15.8, 3.2, -14.6]];
const inR = (r, x, z) => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];
const canStand = (x, z) => RECTS.some(r => inR(r, x, z)) && !OBST.some(r => inR(r, x, z));
const keys = {};
let state = 'title', cutT = 0, time = 0, lookY = 0, lookP = 0;
const cutFrom = { x: 0, y: EYE, z: 0, yaw: 0, pitch: 0 };

addEventListener('keydown', e => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  keys[e.code] = true;
  if (e.code === 'KeyE' && nearTank()) startCut();
  else if (state === 'cut' && cutT > HOLD_T && fadeAt === Infinity) { fadeAt = cutT; if (AC) { ramp(musicBus.gain, 0, FADE_LEN); ramp(droneGain.gain, 0, 3); } }
  else if (state === 'end') location.reload();
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
wrap.addEventListener('click', () => {
  initAudio(); if (AC && AC.state === 'suspended') AC.resume();
  if (state === 'end') { location.reload(); return; }
  if (state === 'title') { state = 'walk'; }
  else if (nearTank() && document.pointerLockElement === wrap) { startCut(); return; }
  if (document.pointerLockElement !== wrap && wrap.requestPointerLock) { try { const r = wrap.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
});
addEventListener('mousemove', e => {
  if (document.pointerLockElement !== wrap) return;
  const dx = e.movementX * 0.0023, dy = e.movementY * 0.0023;
  if (state === 'walk') { P.yaw -= dx; P.pitch = Math.max(-1.35, Math.min(1.35, P.pitch - dy)); }
  else if (state === 'cut') { lookY = Math.max(-0.35, Math.min(0.35, lookY - dx * 0.6)); lookP = Math.max(-0.25, Math.min(0.25, lookP - dy * 0.6)); }
});
const nearTank = () => state === 'walk' && P.z < -15.4 && Math.hypot(P.x, P.z - TZ) < 3.3;
function startCut() {
  state = 'cut'; cutT = 0; lookY = lookP = 0;
  let yaw = P.yaw % (PI * 2); if (yaw > PI) yaw -= PI * 2; if (yaw < -PI) yaw += PI * 2;
  Object.assign(cutFrom, { x: P.x, y: camera.position.y, z: P.z, yaw, pitch: P.pitch });
  drawUI(null, '');
}

// gibberish syllables + subtitle timing
const VOICE_T = 31, VOICE_LEN = 5.4;
const syl = [];
{ let t = 0; while (t < VOICE_LEN - 0.2) { const d = 0.09 + rnd() * 0.13; if (t < 1.55 || t > 2.5) syl.push({ t, d, f0: 92 + rnd() * 46, gl: 0.85 + rnd() * 0.3, f1: 280 + rnd() * 520, f2: 900 + rnd() * 1300 }); t += d + (rnd() < 0.14 ? 0.2 : 0.035); } }
const SUB_A = 'Ah daar ben je', SUB_B = '....', SUB_C = ' ik wachtte al even';
function subtitleAt(v) {
  if (v < 0) return '';
  const a = Math.floor(clamp01(v / 1.5) * SUB_A.length), b = Math.floor(clamp01((v - 1.5) / 1.0) * SUB_B.length + 0.001), c = Math.floor(clamp01((v - 2.6) / 2.6) * SUB_C.length);
  return SUB_A.slice(0, a) + SUB_B.slice(0, b) + SUB_C.slice(0, c);
}
const talkAt = v => { for (const s of syl) if (v >= s.t && v < s.t + s.d) return Math.sin((v - s.t) / s.d * PI); return 0; };

const EV = [
  [0.45, () => S.step()], [1.05, () => S.step()], [1.65, () => S.step()],
  [2.15, () => { S.splash(1); ramp(waterGain.gain, 0.09, 1); }], [2.75, () => S.splash(0.6)], [4.2, () => S.splash(0.75)],
  [7.5, () => { S.creak(); ramp(musicLP.frequency, 180, 3.5); ramp(musicBus.gain, 0.25, 3.5); ramp(waterGain.gain, 0.02, 3); }],
  [10.95, () => { S.thunk(); ramp(musicBus.gain, 0, 1.2); ramp(waterGain.gain, 0, 1); ramp(droneGain.gain, 0.05, 4); }],
  [13.5, () => { musicMode = 'off'; }],
  [16, () => { musicMode = 'cosmos'; chordIx = 0; ramp(musicLP.frequency, 5000, 6); ramp(musicBus.gain, 0.9, 9); ramp(droneGain.gain, 0.02, 8); }],
  [VOICE_T, () => S.voice(syl)],
  [41.6, () => S.jingle()],
].map(([t, f]) => ({ t, f, done: false }));
const CUT_SWITCH = 11.6, HOLD_T = 42.5, FADE_LEN = 4;
let fadeAt = Infinity;
let scene = spa, env = '';
const useEnv = w => { if (env !== w) { env = w; setEnv(w); scene = w === 'spa' ? spa : cosmos; } };

function applyCut(t) {
  if (t < CUT_SWITCH) {
    useEnv('spa');
    const a = smooth(t / 2.5), b = smooth((t - 2.9) / 3.6);
    const sx = 0, sy = 1.92, sz = TZ + 0.8, lx = 0, ly = 0.8, lz = TZ + 0.2;
    camera.position.set(lerp(lerp(cutFrom.x, sx, a), lx, b), lerp(lerp(cutFrom.y, sy, a) + Math.sin(a * PI * 3) * 0.04 * (1 - a), ly, b) + Math.sin(t * 1.3) * 0.012 * b, lerp(lerp(cutFrom.z, sz, a), lz, b));
    camera.rotation.set(lerp(lerp(cutFrom.pitch, -0.8, a), PI / 2, b), lerp(cutFrom.yaw, 0, a), 0);
    lidPivot.rotation.z = lerp(LID_OPEN, 0, smooth((t - 7.5) / 3.5));
    post.uniforms.uFade.value = 1 - smooth((t - 9.2) / 1.8);
  } else {
    useEnv('void');
    camera.position.set(0, 0, 0); camera.rotation.set(lookP, lookY, 0);
    post.uniforms.uFade.value = smooth((t - 16.5) / 0.8) * (1 - smooth((t - fadeAt) / FADE_LEN));
    stars1.material.opacity = smooth((t - 17) / 8); stars2.material.opacity = smooth((t - 18) / 7);
    for (const n of nebulae) n.material.uniforms.uOpacity.value = smooth((t - 19.5) / 8) * n.userData.o;
    sky.rotation.z = t * 0.004; sky.rotation.y = Math.sin(t * 0.05) * 0.03;
    const ho = smooth((t - 25) / 5.5);
    for (const m of fadeMats) m.uniforms.uOpacity.value = ho;
    headG.visible = ho > 0;
    headG.position.y = 0.4 + Math.sin(t * 0.7) * 0.09;
    headG.rotation.set(Math.sin(t * 0.43) * 0.05 + lerp(0, 0.1, smooth((t - 38) / 4)), Math.sin(t * 0.31) * 0.16, Math.sin(t * 0.52) * 0.03);
    const talk = talkAt(t - VOICE_T);
    if (headPos) { for (let i = 0; i < headJaw.length; i++) headPos.array[i * 3 + 1] = headBase[i * 3 + 1] - headJaw[i] * talk * 0.11; headPos.needsUpdate = true; }
    const u = smooth((t - 37.5) / 4.3);
    hands.forEach((h, i) => {
      const s = i ? 1 : -1; h.visible = t > 37.5;
      h.position.set(s * lerp(1.8, 0.95, u), lerp(-2.6, -0.84, u) + Math.sin(t * 1.1 + i * 1.7) * 0.03, lerp(-4.6, -2.5, u));
      h.rotation.set(lerp(0.2, 0.78, u), s * 0.1, s * Math.sin(t * 0.8) * 0.03);
    });
    const v = t - VOICE_T, st = subtitleAt(v);
    drawUI(v >= 0 && t < 39.5 ? st : null, '');
  }
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
const FREEZE = Q.has('freeze');
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;

  // ambient animation
  mWater.uniforms.uUvOff.value.set(time * 0.03, Math.sin(time * 0.4) * 0.05);
  mTankWater.uniforms.uUvOff.value.set(Math.sin(time * 0.3) * 0.06, time * 0.02);
  duck.position.set(3.9 + Math.cos(time * 0.25) * 1.2, -0.14 + Math.sin(time * 2) * 0.015, -9.75 + Math.sin(time * 0.25) * 1.3); duck.rotation.y = -time * 0.25 - PI / 2;
  ball.position.set(4.9 + Math.sin(time * 0.17) * 0.4, -0.02 + Math.sin(time * 1.6 + 1) * 0.02, -11 + Math.cos(time * 0.13) * 0.4); ball.rotation.y = time * 0.2;
  rHead.rotation.y = Math.atan2(-(P.z - 3.5), P.x + 3.45) * 0.8; recep.position.y = Math.sin(time * 2) * 0.012;
  sHead.rotation.z = Math.sin(time * 0.8) * 0.08;
  const fl = 0.85 + Math.sin(time * 7) * 0.08 + Math.sin(time * 13.3) * 0.06;
  if (env === 'spa') G.uLC.value[4].set(1.3 * fl, 0.55 * fl, 0.15 * fl);

  if (state === 'title' || state === 'walk') {
    useEnv('spa'); post.uniforms.uFade.value = smooth(time / 1.5);
    if (state === 'walk') {
      const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0), s = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      if (f || s) {
        const sp = (keys.ShiftLeft || keys.ShiftRight ? 3.6 : 2.3) * dt / Math.hypot(f, s);
        const dx = (-Math.sin(P.yaw) * f + Math.cos(P.yaw) * s) * sp, dz = (-Math.cos(P.yaw) * f - Math.sin(P.yaw) * s) * sp;
        const ox = P.x, oz = P.z;
        if (canStand(P.x + dx, P.z)) P.x += dx;
        if (canStand(P.x, P.z + dz)) P.z += dz;
        P.walk += Math.hypot(P.x - ox, P.z - oz);
        if (P.walk > P.stepAt) { P.stepAt = P.walk + 0.72; S.step(); }
      }
      drawUI(null, nearTank() ? '[E] stap in de tank' : document.pointerLockElement !== wrap ? 'klik om rond te kijken' : '');
      if (AC) {
        const dPool = Math.hypot(P.x - 1.3, P.z + 9.75), dTank = Math.hypot(P.x, P.z - TZ);
        waterGain.gain.setTargetAtTime(Math.max(0.07 * clamp01(1 - dPool / 6), 0.06 * clamp01(1 - dTank / 6)), AC.currentTime, 0.2);
      }
    } else { P.yaw = Math.sin(time * 0.2) * 0.25; drawUI(null, '', 1 + (Math.floor(time * 2) % 2)); }
    camera.position.set(P.x, EYE + Math.sin(P.walk / 0.72 * PI) * 0.035, P.z);
    camera.rotation.set(P.pitch, P.yaw, 0);
  } else if (state === 'cut') {
    if (!FREEZE) cutT += dt;
    for (const e of EV) if (!e.done && cutT >= e.t) { e.done = true; if (AC) e.f(); }
    applyCut(cutT);
    if (cutT > fadeAt + FADE_LEN + 1) { state = 'end'; if (document.exitPointerLock) document.exitPointerLock(); }
  }

  renderer.setRenderTarget(rt); renderer.render(scene, camera);
  renderer.setRenderTarget(null); renderer.render(postScene, postCam);
}

// ---------------------------------------------------------------- boot
const img = new Image();
img.onload = () => {
  buildHead(img); buildHands();
  // debug helpers: ?auto ?pos=x,z ?yaw= ?pitch= ?cut=<seconds> ?freeze
  if (Q.has('auto') || Q.has('cut') || Q.has('pos')) { state = 'walk'; time = 5; }
  if (Q.has('t0')) time = +Q.get('t0');
  if (Q.has('pos')) { const [x, z] = Q.get('pos').split(',').map(Number); P.x = x; P.z = z; }
  if (Q.has('yaw')) P.yaw = +Q.get('yaw');
  if (Q.has('pitch')) P.pitch = +Q.get('pitch');
  if (Q.has('cut')) { P.x = 0; P.z = -15.8; startCut(); cutT = +Q.get('cut'); EV.forEach(e => { e.done = e.t < cutT; }); }
  requestAnimationFrame(frame);
};
img.src = 'assets/face.png';
