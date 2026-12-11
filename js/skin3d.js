// Schneller Renderer: das einmal erzeugte Körpernetz wird an ein Skelett gebunden (Skinning)
// und pro Bild nur noch über 13 Knochen bewegt. So läuft die Animation flüssig, auch auf dem Handy.

import { buildPrims } from './body3d.js';
import { loadHuman } from './humanmodel.js';

const BONES = ['tL', 'tU', 'head', 'uaN', 'faN', 'uaF', 'faF', 'thN', 'shN', 'ftN', 'thF', 'shF', 'ftF', 'hdN', 'hdF'];

// ---------- Vektorhilfen ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------- Shader ----------
const BODY_VS = `#version 300 es
in vec3 aPos; in vec3 aNrm; in vec4 aBI; in vec4 aBW; in vec3 aCol; in vec2 aHL; in float aAO; in vec2 aUV; in float aCloth;
uniform vec4 uQr[15]; uniform vec4 uQd[15]; // Dual-Quaternionen je Knochen (kein Einknicken an Gelenken)
uniform mat4 uView, uProj;
out vec3 vN; out vec3 vP; out vec3 vCol; out vec2 vHL; out float vAO; out vec3 vR; out vec2 vUV; out float vCloth;
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main() {
  vec4 r0 = uQr[int(aBI.x)];
  vec4 br = r0 * aBW.x, bd = uQd[int(aBI.x)] * aBW.x;
  vec4 r1 = uQr[int(aBI.y)], r2 = uQr[int(aBI.z)], r3 = uQr[int(aBI.w)];
  float s1 = dot(r0, r1) < 0.0 ? -1.0 : 1.0, s2 = dot(r0, r2) < 0.0 ? -1.0 : 1.0, s3 = dot(r0, r3) < 0.0 ? -1.0 : 1.0;
  br += r1 * aBW.y * s1 + r2 * aBW.z * s2 + r3 * aBW.w * s3;
  bd += uQd[int(aBI.y)] * aBW.y * s1 + uQd[int(aBI.z)] * aBW.z * s2 + uQd[int(aBI.w)] * aBW.w * s3;
  float l = length(br); br /= l; bd /= l;
  vec3 t = 2.0 * (br.w * bd.xyz - bd.w * br.xyz + cross(br.xyz, bd.xyz));
  vec4 wp = vec4(qrot(br, aPos) + t, 1.0);
  vec4 vp = uView * wp;
  vP = vp.xyz;
  vN = mat3(uView) * qrot(br, aNrm);
  vCol = aCol; vHL = aHL; vAO = aAO; vR = aPos; vUV = aUV; vCloth = aCloth;
  gl_Position = uProj * vp;
}`;
const BODY_FS = `#version 300 es
precision highp float;
uniform vec3 uCol[6];
uniform int uMode;          // 0 = Vertexfarbe (Ersatznetz), 1 = Haut-Textur, 2 = Auge, 3 = Haare/Brauen/Wimpern (Alpha)
uniform sampler2D uTex;
uniform vec3 uCloth;        // Farbe der Shorts / des Tops
in vec3 vN; in vec3 vP; in vec3 vCol; in vec2 vHL; in float vAO; in vec3 vR; in vec2 vUV; in float vCloth;
out vec4 frag;
// leichtes Rauschen (im Ruhe-Raum, bewegt sich mit dem Körper)
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(-vP);
  if (dot(n, v) < 0.0) n = -n;
  vec3 base = vCol;
  float alpha = 1.0, skin = 0.0, cloth = 0.0, gloss = 1.0;
  float mott = noise(vR * 0.35) * 0.6 + noise(vR * 1.3) * 0.4;
  if (uMode == 0) {
    skin = smoothstep(0.08, 0.2, base.r - base.b) * smoothstep(0.2, 0.35, base.r);
    base *= mix(1.0, 0.94 + 0.1 * mott, skin);
  } else if (uMode == 1) {
    base = texture(uTex, vUV).rgb;
    base = mix(vec3(dot(base, vec3(0.3, 0.55, 0.15))), base, 0.88) * vec3(1.0, 0.985, 0.99); // etwas weniger gesättigt
    skin = 1.0;
    cloth = smoothstep(-0.35, 0.35, vCloth);
    float weave = 0.93 + 0.07 * noise(vR * 2.6);
    base = mix(base, uCloth * weave, cloth);
    skin *= 1.0 - cloth;
  } else if (uMode == 2) {
    vec4 t = texture(uTex, vUV);
    if (t.a < 0.5) discard; // Hornhaut-Schale: durchsichtig
    base = t.rgb;
    gloss = 2.5;
  } else {
    vec4 t = texture(uTex, vUV);
    if (t.a < 0.12) discard;
    base = t.rgb; alpha = t.a; gloss = 0.6;
  }
  base = mix(base, uCol[4], smoothstep(0.2, 0.7, vHL.x));
  base = mix(base, uCol[5], smoothstep(0.2, 0.7, vHL.y));
  vec3 L1 = normalize(vec3(-0.5, 0.8, 0.55));
  vec3 L2 = normalize(vec3(0.8, 0.15, 0.3));
  float nl = dot(n, L1);
  float dif = clamp(nl, 0.0, 1.0);
  // Durchscheinen: Licht „blutet“ rötlich über die Schattengrenze
  float wrapL = clamp((nl + 0.45) / 1.45, 0.0, 1.0);
  vec3 sss = vec3(1.0, 0.45, 0.32) * (wrapL - dif) * 0.4 * skin;
  float fill = clamp(dot(n, L2) * 0.6 + 0.4, 0.0, 1.0);
  vec3 sky = mix(vec3(0.62, 0.56, 0.52), vec3(0.95, 0.98, 1.05), 0.5 + 0.5 * n.y); // Himmel / warmer Boden
  float ao = vAO;
  vec3 light = vec3(0.68 * dif) + sss + 0.17 * fill * vec3(0.95, 0.97, 1.0) + 0.26 * sky;
  vec3 col = base * light * (0.38 + 0.62 * ao);
  // Glanz: breiter Schimmer + feiner Glanzpunkt (Haut), matter Stoff
  vec3 hv = normalize(L1 + v);
  float nh = clamp(dot(n, hv), 0.0, 1.0);
  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
  float spec = (pow(nh, 18.0) * 0.07 + pow(nh, 70.0 * gloss) * 0.12 * gloss) * (0.35 + 0.65 * skin) * (0.85 + 0.3 * mott) * (1.0 - 0.7 * cloth);
  float rim = fres * mix(0.1, 0.22, skin);
  col += (vec3(spec) + rim * vec3(0.95, 0.97, 1.0)) * ao;
  frag = vec4(col, alpha);
}`;
const FLOOR_VS = `#version 300 es
in vec2 aXZ;
uniform mat4 uView, uProj;
uniform float uFloor;
out vec2 vXZ;
void main() { vXZ = aXZ; gl_Position = uProj * uView * vec4(aXZ.x, uFloor, aXZ.y, 1.0); }`;
const FLOOR_FS = `#version 300 es
precision highp float;
uniform vec4 uMat; uniform vec4 uShadow;
in vec2 vXZ;
out vec4 frag;
void main() {
  vec2 m = (vXZ - uMat.xy) / uMat.zw;
  float r = dot(m, m);
  if (r > 1.0) discard;
  vec2 s = (vXZ - uShadow.xy) / uShadow.zw;
  float blob = exp(-2.4 * dot(s, s));
  vec3 c = vec3(0.80, 0.84, 0.89) * (1.0 - 0.36 * blob);
  frag = vec4(c, smoothstep(1.0, 0.93, r));
}`;
const JOINT_VS = `#version 300 es
in vec3 aPos;
uniform mat4 uView, uProj;
uniform vec4 uJ;
out vec3 vN; out vec3 vP;
void main() { vec4 vp = uView * vec4(uJ.xyz + aPos * uJ.w, 1.0); vP = vp.xyz; vN = mat3(uView) * aPos; gl_Position = uProj * vp; }`;
const JOINT_FS = `#version 300 es
precision highp float;
uniform vec3 uColor;
in vec3 vN; in vec3 vP;
out vec4 frag;
void main() { float f = abs(dot(normalize(vN), normalize(-vP))); frag = vec4(uColor, 0.18 + 0.32 * (1.0 - f)); }`;

// Requisiten. uKind 0: Röhre von uA nach uB mit Radius uR (aPos.w = 1: Deckel), 1: Kugel um uA,
// 2: Quader um uA mit halben Kantenlängen uB (Wand)
const PROP_VS = `#version 300 es
in vec4 aPos; in vec3 aNrm;
uniform mat4 uView, uProj;
uniform vec3 uA, uB; uniform float uR; uniform int uKind;
out vec3 vN; out vec3 vP;
void main() {
  vec3 pos, n;
  if (uKind == 1) { pos = uA + aPos.xyz * uR; n = aPos.xyz; }
  else if (uKind == 2) { pos = uA + aPos.xyz * uB; n = aNrm; }
  else {
    vec3 ax = uB - uA; vec3 d = normalize(ax);
    vec3 u = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 v = cross(d, u);
    vec3 r = u * aPos.x + v * aPos.y;
    pos = uA + ax * aPos.z + r * uR;
    n = aPos.w > 0.5 ? d * (aPos.z * 2.0 - 1.0) : r;
  }
  vec4 vp = uView * vec4(pos, 1.0);
  vP = vp.xyz; vN = mat3(uView) * n; gl_Position = uProj * vp;
}`;
const PROP_FS = `#version 300 es
precision highp float;
uniform vec3 uColor; uniform float uAlpha;
in vec3 vN; in vec3 vP;
out vec4 frag;
void main() {
  vec3 n = normalize(vN), e = normalize(-vP);
  if (dot(n, e) < 0.0) n = -n;
  float l = max(dot(n, normalize(vec3(0.3, 0.6, 0.75))), 0.0);
  float sp = pow(max(dot(reflect(-normalize(vec3(0.3, 0.6, 0.75)), n), e), 0.0), 24.0);
  frag = vec4(uColor * (0.42 + 0.62 * l) + vec3(0.35 * sp) * uAlpha, uAlpha);
}`;
const PROP_COL = { bar: [0.47, 0.51, 0.57], band: [1.0, 0.52, 0.11], roller: [0.2, 0.42, 0.72], ball: [0.78, 0.86, 0.25], wall: [0.86, 0.88, 0.91] };

// ---------- Initialisierung ----------
// Gemeinsamer Zustand: erzeugte Netze (Rohdaten) und Wartende
const meshData = {};
const pending = {};
const listeners = new Set();

// Ein Renderer gehört zu einer Zeichenfläche. Bewegte Figuren bekommen eine eigene (kein Kopieren pro Bild),
// Standbilder teilen sich eine unsichtbare.
export function makeRenderer(canvas, { preserve = false } = {}) {
  try {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, preserveDrawingBuffer: preserve, premultipliedAlpha: false });
    if (!gl) return null;
    const prog = (vs, fs) => {
      const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      return p;
    };
    const body = prog(BODY_VS, BODY_FS), floor = prog(FLOOR_VS, FLOOR_FS), joint = prog(JOINT_VS, JOINT_FS);
    const loc = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
    // Bodenfläche
    const fvao = gl.createVertexArray();
    gl.bindVertexArray(fvao);
    const fvb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, fvb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(8), gl.DYNAMIC_DRAW);
    const fa = gl.getAttribLocation(floor, 'aXZ');
    gl.enableVertexAttribArray(fa);
    gl.vertexAttribPointer(fa, 2, gl.FLOAT, false, 0, 0);
    // Kugel für Gelenke
    const sp = [], si = [];
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 18; j++) {
      const th = (i / 12) * Math.PI, ph = (j / 18) * Math.PI * 2;
      sp.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
    }
    for (let i = 0; i < 12; i++) for (let j = 0; j < 18; j++) { const a = i * 19 + j, b = a + 19; si.push(a, b, a + 1, b, b + 1, a + 1); }
    const jvao = gl.createVertexArray();
    gl.bindVertexArray(jvao);
    const jvb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, jvb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(sp), gl.STATIC_DRAW);
    const ja = gl.getAttribLocation(joint, 'aPos'); gl.enableVertexAttribArray(ja); gl.vertexAttribPointer(ja, 3, gl.FLOAT, false, 0, 0);
    const jib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, jib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(si), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    // Röhre für Requisiten
    const prop = prog(PROP_VS, PROP_FS);
    // je Vertex: x, y, z, w (Deckel-Kennung), nx, ny, nz
    const cp = [], ci = [];
    const N = 24;
    for (let j = 0; j <= N; j++) for (const t of [0, 1]) { const a = (j / N) * Math.PI * 2; cp.push(Math.cos(a), Math.sin(a), t, 0, 0, 0, 0); }
    for (let j = 0; j < N; j++) { const a = j * 2; ci.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    for (const t of [0, 1]) { // Deckel
      const c0 = cp.length / 7;
      cp.push(0, 0, t, 1, 0, 0, 0);
      for (let j = 0; j <= N; j++) { const a = (j / N) * Math.PI * 2; cp.push(Math.cos(a), Math.sin(a), t, 1, 0, 0, 0); }
      for (let j = 0; j < N; j++) ci.push(c0, c0 + 1 + j, c0 + 2 + j);
    }
    const tubeN = ci.length;
    // Kugel
    const s0 = cp.length / 7;
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 18; j++) {
      const th = (i / 12) * Math.PI, ph = (j / 18) * Math.PI * 2;
      cp.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph), 0, 0, 0, 0);
    }
    for (let i = 0; i < 12; i++) for (let j = 0; j < 18; j++) { const a = s0 + i * 19 + j, b = a + 19; ci.push(a, b, a + 1, b, b + 1, a + 1); }
    const ballOff = tubeN, ballN = ci.length - tubeN;
    // Quader
    const boxOff = ci.length;
    for (let ax = 0; ax < 3; ax++) for (const sg of [-1, 1]) {
      const b0 = cp.length / 7;
      const u = (ax + 1) % 3, v = (ax + 2) % 3;
      for (const [pu, pv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const q = [0, 0, 0]; q[ax] = sg; q[u] = pu; q[v] = pv;
        const n = [0, 0, 0]; n[ax] = sg;
        cp.push(q[0], q[1], q[2], 0, n[0], n[1], n[2]);
      }
      ci.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
    }
    const boxN = ci.length - boxOff;
    const pvao = gl.createVertexArray();
    gl.bindVertexArray(pvao);
    const pvb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pvb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cp), gl.STATIC_DRAW);
    const pa = gl.getAttribLocation(prop, 'aPos'); gl.enableVertexAttribArray(pa); gl.vertexAttribPointer(pa, 4, gl.FLOAT, false, 28, 0);
    const pn = gl.getAttribLocation(prop, 'aNrm');
    if (pn >= 0) { gl.enableVertexAttribArray(pn); gl.vertexAttribPointer(pn, 3, gl.FLOAT, false, 28, 16); }
    const pib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ci), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    const pgeo = { tube: [0, tubeN], ball: [ballOff, ballN], box: [boxOff, boxN] };
    gl.useProgram(body);
    const UB = loc(body, ['uQr', 'uQd', 'uView', 'uProj', 'uCol', 'uMode', 'uTex', 'uCloth']);
    gl.uniform3fv(UB.uCol, new Float32Array([0.80, 0.81, 0.84, 0.16, 0.17, 0.20, 0.25, 0.19, 0.15, 0.09, 0.09, 0.10, 0.88, 0.29, 0.22, 0.95, 0.56, 0.24]));
    return {
      gl, canvas, body, floor, joint, UB,
      UF: loc(floor, ['uView', 'uProj', 'uFloor', 'uMat', 'uShadow']),
      UJ: loc(joint, ['uView', 'uProj', 'uJ', 'uColor']),
      prop, UP: loc(prop, ['uView', 'uProj', 'uA', 'uB', 'uR', 'uColor', 'uKind', 'uAlpha']), pvao, pgeo,
      fvao, fvb, jvao, jcount: si.length,
      meshes: {},
    };
  } catch (e) {
    console.warn('Skinning-Renderer nicht verfügbar', e);
    return null;
  }
}

let R = null;
export function initSkin() {
  if (R !== null) return R;
  const c = document.createElement('canvas');
  c.width = 700; c.height = 700;
  R = makeRenderer(c, { preserve: true }) || false;
  return R;
}

export function disposeRenderer(inst) {
  if (!inst || inst === R) return;
  inst.gl.getExtension('WEBGL_lose_context')?.loseContext();
}

export function onMeshReady(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const meshReady = (gender) => !!meshData[gender];

// Netz in einen Renderer hochladen (einmal je Renderer und Figur)
function uploadMesh(inst, gender) {
  if (inst.meshes[gender]) return inst.meshes[gender];
  const d = meshData[gender];
  if (!d) return null;
  if (d.human) return uploadHuman(inst, gender, d);
  const { gl, body } = inst;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const attr = (name, data, size, usage = gl.STATIC_DRAW) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    const l = gl.getAttribLocation(body, name);
    if (l < 0) return b;
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
    return b;
  };
  attr('aPos', d.P, 3); attr('aNrm', d.Nrm, 3); attr('aBI', d.BI, 4); attr('aBW', d.BW, 4);
  attr('aCol', d.COLA, 3); attr('aAO', d.AO, 1);
  // Markierung je Ecke (wird pro Übung neu berechnet, damit die Ränder weich verlaufen)
  const nv = d.P.length / 3;
  const hlBuf = attr('aHL', new Float32Array(nv * 2), 2, gl.DYNAMIC_DRAW);
  const ib = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.I, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  inst.meshes[gender] = { vao, count: d.I.length, musKeys: d.musKeys, rest: d.rest, hlBuf, hlKey: null, hl: new Float32Array(nv * 2), d };
  return inst.meshes[gender];
}

// Realistisches Modell: je Schicht (Haut, Augen, Brauen, Wimpern, Haare) ein Netz mit Textur
function uploadHuman(inst, gender, d) {
  const { gl, body } = inst;
  const parts = d.layers.map((L) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const attr = (name, data, size, type = gl.FLOAT, normalized = false, usage = gl.STATIC_DRAW) => {
      const l = gl.getAttribLocation(body, name);
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      if (l >= 0) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, type, normalized, 0, 0); }
      return b;
    };
    attr('aPos', L.P, 3); attr('aNrm', L.N, 3); attr('aUV', L.UV, 2);
    attr('aBI', L.BI, 4, gl.UNSIGNED_BYTE, false); attr('aBW', L.BW, 4, gl.UNSIGNED_BYTE, true);
    const nv = L.P.length / 3;
    let hlBuf = null, hl = null;
    if (L.name === 'skin') {
      attr('aAO', L.AO, 1); attr('aCloth', L.CLOTH, 1);
      hl = new Float32Array(nv * 2);
      hlBuf = attr('aHL', hl, 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
    }
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, L.I, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    // Textur
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, d.images[L.tex]);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const mode = L.name === 'skin' ? 1 : L.name === 'eye' ? 2 : 3;
    return { name: L.name, vao, count: L.I.length, itype: L.I instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, tex, mode, hlBuf, hl, L };
  });
  const skin = parts.find((q) => q.name === 'skin');
  // Reihenfolge: undurchsichtig zuerst, dann Brauen/Wimpern, zuletzt Haare
  const order = ['skin', 'eye', 'brow', 'lash', 'hair'];
  parts.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  inst.meshes[gender] = { human: true, parts, musKeys: d.musKeys, rest: d.rest, hlKey: null, hl: skin.hl, hlBuf: skin.hlBuf, d: { MUS: skin.L.MUS, MUSW: skin.L.MUSW, HLA: null, I: skin.L.I } };
  return inst.meshes[gender];
}

// ---------- Knochen-Rahmen ----------
function frameFrom(o, b, anRef) {
  let u = sub(b, o);
  u = len(u) > 1e-4 ? norm(u) : [0, 1, 0];
  let an = sub(anRef, mul(u, dot(anRef, u)));
  if (len(an) < 1e-3) an = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 0, 1]);
  an = norm(an);
  const x = cross(u, an);
  return { o, x, y: u, z: an };
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Hand: folgt sonst dem Unterarm. Stützt sie sich auf den Boden (Handgelenk tief, Unterarm abwärts),
// legt sie sich flach hin – Handfläche nach unten, Finger in Blickrichtung des Rumpfes.
// rest: Ruhe-Rahmen (für die Lage der Handfläche im Knochen); ohne rest = Ruhepose.
function handFrame(model, s, fa, rest) {
  const { J } = model;
  const o = J['wr' + s];
  const base = { o, x: fa.x, y: fa.y, z: fa.z };
  if (!rest || model.mode === 'top') return base;
  const t = (1 - smooth(9, 16, o[1])) * smooth(0.35, 0.7, -fa.y[1]);
  if (t <= 0) return base;
  // Handfläche im Ruhe-Rahmen: zeigt zur Körpermitte (MakeHuman-A-Pose)
  const r = rest['hd' + s];
  let m = sub(rest.tU.o, r.o);
  m = norm(sub(m, mul(r.y, dot(m, r.y))));
  const a = dot(m, r.x), c = dot(m, r.z);
  const p0 = add(mul(fa.x, a), mul(fa.z, c));
  // Fingerrichtung: waagerechte Rumpfrichtung, sonst waagerechter Unterarm, sonst Bauchseite
  const flat = (v) => [v[0], 0, v[2]];
  let d = flat(sub(J.sc, J.hip));
  if (len(d) < 0.3 * len(sub(J.sc, J.hip))) d = len(flat(fa.y)) > 0.2 ? flat(fa.y) : flat(model.F.torso.an);
  d = norm(d);
  const y = norm(add(mul(fa.y, 1 - t), mul(d, t)));
  let q = add(mul(p0, 1 - t), mul([0, -1, 0], t));
  q = norm(sub(q, mul(y, dot(q, y))));
  const w = cross(y, q);
  const n = Math.hypot(a, c) || 1;
  const an = a / n, cn = c / n;
  // Handfläche auf den Boden: Gelenkmitte liegt flach etwa 3,5 cm hoch (höchstens 4 cm absenken)
  const drop = t * Math.min(4, Math.max(0, o[1] - 3.5));
  return { o: [o[0], o[1] - drop, o[2]], y, x: add(mul(q, an), mul(w, cn)), z: sub(mul(q, cn), mul(w, an)) };
}

export function boneFrames(model, rest = null) {
  const { J, F } = model;
  const sp = (t) => { const u = 1 - t; return [0, 1, 2].map((i) => u * u * J.hip[i] + 2 * u * t * J.ctrl[i] + t * t * J.sc[i]); };
  const mid = sp(0.5);
  const fr = {
    tL: frameFrom(J.hip, mid, F.torso.an),
    tU: frameFrom(mid, J.sc, F.torso.an),
    head: frameFrom(J.sc, J.head, F.neck.an),
  };
  for (const s of ['N', 'F']) {
    fr['ua' + s] = frameFrom(J['so' + s], J['el' + s], F['ua' + s].an);
    fr['fa' + s] = frameFrom(J['el' + s], J['wr' + s], F['fa' + s].an);
    fr['hd' + s] = handFrame(model, s, fr['fa' + s], rest);
    fr['th' + s] = frameFrom(J['hip' + s], J['kn' + s], F['th' + s].an);
    fr['sh' + s] = frameFrom(J['kn' + s], J['an' + s], F['sh' + s].an);
    const Ft = F['ft' + s], Sh = F['sh' + s];
    const fd = Ft.L > 1 ? Ft.u : norm(cross(Sh.u, Sh.lat));
    fr['ft' + s] = frameFrom(J['an' + s], add(J['an' + s], fd), mul(Sh.u, -1));
  }
  return fr;
}

// M = Rahmen_aktuell · Rahmen_Ruhe⁻¹ (spaltenweise 4×4)
function boneMatrix(cur, rest) {
  const C = [cur.x, cur.y, cur.z];
  const Rr = [rest.x, rest.y, rest.z];
  const m = new Float32Array(16);
  // Rotation: C · Rᵀ
  for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) {
    let v = 0;
    for (let k = 0; k < 3; k++) v += C[k][row] * Rr[k][col];
    m[col * 4 + row] = v;
  }
  // Translation: o_cur − Rot · o_rest
  for (let row = 0; row < 3; row++) {
    let v = 0;
    for (let col = 0; col < 3; col++) v += m[col * 4 + row] * rest.o[col];
    m[12 + row] = cur.o[row] - v;
  }
  m[15] = 1;
  return m;
}

// Starre 4×4-Matrix → Dual-Quaternion [Rotation (x,y,z,w), Dualteil]
function dualQuat(m) {
  const r00 = m[0], r10 = m[1], r20 = m[2], r01 = m[4], r11 = m[5], r21 = m[6], r02 = m[8], r12 = m[9], r22 = m[10];
  const tr = r00 + r11 + r22;
  let x, y, z, w;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; w = 0.25 * S; x = (r21 - r12) / S; y = (r02 - r20) / S; z = (r10 - r01) / S; }
  else if (r00 > r11 && r00 > r22) { const S = Math.sqrt(1 + r00 - r11 - r22) * 2; w = (r21 - r12) / S; x = 0.25 * S; y = (r01 + r10) / S; z = (r02 + r20) / S; }
  else if (r11 > r22) { const S = Math.sqrt(1 + r11 - r00 - r22) * 2; w = (r02 - r20) / S; x = (r01 + r10) / S; y = 0.25 * S; z = (r12 + r21) / S; }
  else { const S = Math.sqrt(1 + r22 - r00 - r11) * 2; w = (r10 - r01) / S; x = (r02 + r20) / S; y = (r12 + r21) / S; z = 0.25 * S; }
  const l = Math.hypot(x, y, z, w); x /= l; y /= l; z /= l; w /= l;
  const tx = m[12], ty = m[13], tz = m[14];
  // Dualteil = ½ · (t, 0) · q
  const d = [
    0.5 * (tx * w + ty * z - tz * y),
    0.5 * (-tx * z + ty * w + tz * x),
    0.5 * (tx * y - ty * x + tz * w),
    -0.5 * (tx * x + ty * y + tz * z),
  ];
  return [[x, y, z, w], d];
}

// ---------- Netz erzeugen (einmal je Figur, im Hintergrund) ----------
// Netz-Version: erhöhen, wenn sich das Körpermodell ändert (alter Gerätespeicher wird dann ignoriert)
const MESH_VERSION = 19;
const idb = () => new Promise((res, rej) => {
  const rq = indexedDB.open('movedaily-mesh', 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('mesh');
  rq.onsuccess = () => res(rq.result);
  rq.onerror = () => rej(rq.error);
});
async function loadCached(key) {
  try {
    const db = await idb();
    return await new Promise((res) => { const r = db.transaction('mesh').objectStore('mesh').get(key); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); });
  } catch { return null; }
}
async function saveCached(key, val) {
  try { const db = await idb(); db.transaction('mesh', 'readwrite').objectStore('mesh').put(val, key); } catch { /* kein Speicher – egal */ }
}

export function ensureMesh(gender, restModel) {
  if (meshData[gender]) return meshData[gender];
  if (pending[gender] || !initSkin()) return null;
  pending[gender] = true;
  const key = `v${MESH_VERSION}-${gender}`;
  const done = (data) => {
    meshData[gender] = data;
    pending[gender] = false;
    for (const fn of listeners) fn(gender);
  };
  // 0. realistisches Modell (MakeHuman, CC0); nur wenn es fehlt: selbst erzeugtes Netz
  const rm = restModel;
  loadHuman(gender, rm, boneFrames(rm))
    .then(async (data) => {
      const names = [...new Set(data.layers.map((l) => l.tex))];
      const imgs = await Promise.all(names.map((n) => new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im); im.onerror = rej;
        im.src = data.base + n;
      })));
      data.images = Object.fromEntries(names.map((n, i) => [n, imgs[i]]));
      done(data);
    })
    .catch((e) => { console.warn('Realistisches Modell nicht verfügbar, nutze Ersatznetz', e); fallback(); });
  return null;
  function fallback() {
  // 1. schneller Weg: auf dem Gerät gespeichertes Netz
  loadCached(key).then((cached) => {
    if (cached && cached.P) { done(cached); return; }
    generateMesh(gender, restModel, (data) => { done(data); saveCached(key, data); });
  });
  }
}

// Gelenke für weiche Übergänge der Knochengewichte: Punkt p, Richtung d (zum Kindknochen),
// Übergangsbreite w (± cm) und Reichweite R
function restJoints(m) {
  const J = m.J, bi = (b) => BONES.indexOf(b);
  const dir = (a, b) => norm(sub(J[b], J[a]));
  const out = [];
  const nd = dir('sc', 'head');
  out.push({ parent: bi('tU'), child: bi('head'), p: add(J.sc, mul(nd, 2.5)), d: nd, w: 2.5, R: 9 });
  for (const s of ['N', 'F']) {
    out.push({ parent: bi('tU'), child: bi('ua' + s), p: J['so' + s], d: dir('so' + s, 'el' + s), w: 3.5, R: 9 });
    out.push({ parent: bi('ua' + s), child: bi('fa' + s), p: J['el' + s], d: dir('el' + s, 'wr' + s), w: 2.6, R: 7 });
    out.push({ parent: bi('tL'), child: bi('th' + s), p: J['hip' + s], d: dir('hip' + s, 'kn' + s), w: 6, R: 14 });
    out.push({ parent: bi('th' + s), child: bi('sh' + s), p: J['kn' + s], d: dir('kn' + s, 'an' + s), w: 3.2, R: 8 });
    out.push({ parent: bi('sh' + s), child: bi('ft' + s), p: J['an' + s], d: dir('kn' + s, 'an' + s), w: 1.6, R: 6 });
  }
  return out;
}

// 2. Netz im Hintergrund (Web Worker) berechnen
function generateMesh(gender, restModel, cb) {
  const { prims } = buildPrims(restModel, null, gender, { mesh: true });
  const musKeys = [...new Set(prims.filter((p) => p.mus).map((p) => p.mus + '|' + (p.side || '')))];
  const plain = (p, shrink = 0) => ({ a: p.a, b: p.b, r1: p.r1 - shrink, r2: p.r2 - shrink, mat: p.mat, k: p.k, bone: p.bone, mus: p.mus, side: p.side, chain: !!p.chain, neg: !!p.neg });
  // Grobes Körpernetz + feine Teilnetze (Kopf, Hände, Füße). Übergangsformen (shared) liegen im feinen
  // Teil etwas dünner, damit sie unsichtbar im Körpernetz stecken.
  const partNames = [...new Set(prims.map((p) => p.part).filter((n) => n && n !== 'body'))];
  const parts = [{ voxel: 0.95, prims: prims.filter((p) => !p.part || p.part === 'body').map((p) => plain(p)) }];
  for (const name of partNames) {
    const i0 = prims.findIndex((p) => p.part === name);
    // Übergangsformen direkt vor dem Teil (gleiche Gliedmaße)
    let j = i0;
    while (j > 0 && prims[j - 1].shared) j--;
    const shared = prims.slice(j, i0).map((p) => plain(p, 0.35));
    parts.push({ voxel: 0.42, prims: [...shared, ...prims.filter((p) => p.part === name).map((p) => plain(p))] });
  }
  const rest = boneFrames(restModel);
  const worker = new Worker(new URL('./meshgen.js', import.meta.url));
  worker.onmessage = (ev) => {
    worker.terminate();
    cb({ ...ev.data, musKeys, rest });
  };
  worker.onerror = (e) => { console.warn('Netz-Erzeugung fehlgeschlagen', e); pending[gender] = false; };
  worker.postMessage({ parts, hip: restModel.J.hip, sc: restModel.J.sc, musKeys, joints: restJoints(restModel) });
  return null;
}

// ---------- Zeichnen ----------
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function lookAt(eye, target, mirror) {
  const z = norm(sub(eye, target));
  const x = norm(cross([0, 1, 0], z));
  const y = cross(z, x);
  const m = new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  if (mirror) { // Welt an der x-Achse spiegeln (Seite 2)
    for (let r = 0; r < 4; r++) m[r] = -m[r];
  }
  return m;
}

// Weichzeichnen über die Dreiecke, damit die Markierung nicht treppenartig aufhört
function smoothHL(hl, I, passes) {
  const nv = hl.length / 2;
  const acc = new Float32Array(nv * 2), cnt = new Float32Array(nv);
  for (let p = 0; p < passes; p++) {
    acc.fill(0); cnt.fill(0);
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i], b = I[i + 1], c = I[i + 2];
      const sx = hl[a * 2] + hl[b * 2] + hl[c * 2], sy = hl[a * 2 + 1] + hl[b * 2 + 1] + hl[c * 2 + 1];
      acc[a * 2] += sx; acc[b * 2] += sx; acc[c * 2] += sx;
      acc[a * 2 + 1] += sy; acc[b * 2 + 1] += sy; acc[c * 2 + 1] += sy;
      cnt[a] += 3; cnt[b] += 3; cnt[c] += 3;
    }
    for (let v = 0; v < nv; v++) if (cnt[v]) { hl[v * 2] = acc[v * 2] / cnt[v]; hl[v * 2 + 1] = acc[v * 2 + 1] / cnt[v]; }
  }
}

// Markierte Muskeln je Ecke: Hauptmuskel (rot) in x, Nebenmuskel (orange) in y
function updateHighlight(gl, mesh, target) {
  const key = JSON.stringify([target?.p || [], target?.s || []]);
  if (mesh.hlKey === key) return;
  mesh.hlKey = key;
  const st = mesh.musKeys.map((k) => {
    const [m, side] = k.split('|');
    const hit = (list) => (list || []).some((x) => x.m === m && (!x.side || !side || x.side === side));
    return hit(target?.p) ? 1 : hit(target?.s) ? 2 : 0;
  });
  const { MUS, MUSW, HLA } = mesh.d;
  const hl = mesh.hl;
  hl.fill(0);
  if (st.some((x) => x)) {
    for (let v = 0, n = MUS.length; v < n; v++) {
      const id = MUS[v];
      if (id < 0) continue;
      const s = st[id];
      if (s) hl[v * 2 + s - 1] = MUSW[v] * (HLA ? HLA[v] : 1);
    }
  }
  if (st.some((x) => x)) smoothHL(hl, mesh.d.I, 2);
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.hlBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, hl);
}

export function renderSkinned(view, model, target, gender, w, h, mirror = false, inst = null) {
  const r = inst || initSkin();
  if (!r) return null;
  const mesh = uploadMesh(r, gender);
  if (!mesh) return null;
  const { gl } = r;
  if (inst) { // eigene, sichtbare Zeichenfläche: genau passend
    if (r.canvas.width !== w || r.canvas.height !== h) { r.canvas.width = w; r.canvas.height = h; }
  } else if (r.canvas.width < w || r.canvas.height < h) {
    r.canvas.width = Math.max(r.canvas.width, w);
    r.canvas.height = Math.max(r.canvas.height, h);
  }
  const { box } = view;
  const yaw = (view.yaw * Math.PI) / 180, pitch = (view.pitch * Math.PI) / 180;
  const fov = (26 * Math.PI) / 180;
  const aspect = w / h;
  const fit = (box.r / Math.tan(fov / 2)) / Math.min(1, aspect) * 1.08;
  const cx = mirror ? -box.c[0] : box.c[0];
  const tgt = [cx, box.c[1], box.c[2]];
  const eye = [cx + Math.sin(yaw) * Math.cos(pitch) * fit, box.c[1] + Math.sin(pitch) * fit, box.c[2] + Math.cos(yaw) * Math.cos(pitch) * fit];
  // Bei Spiegelung: Kamera im gespiegelten Raum, Welt wird gespiegelt dargestellt
  const VM = lookAt(eye, tgt, false);
  if (mirror) { VM[0] = -VM[0]; VM[1] = -VM[1]; VM[2] = -VM[2]; }
  const PM = perspective(fov, aspect, 5, fit * 4);

  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Boden
  gl.useProgram(r.floor);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.uniformMatrix4fv(r.UF.uView, false, VM);
  gl.uniformMatrix4fv(r.UF.uProj, false, PM);
  gl.uniform1f(r.UF.uFloor, box.floor);
  gl.uniform4fv(r.UF.uMat, [box.c[0], box.c[2], box.mx, box.mz]);
  gl.uniform4fv(r.UF.uShadow, [model.J.hip[0], model.J.hip[2], box.mx * 0.62, box.mz * 0.7]);
  gl.bindVertexArray(r.fvao);
  gl.bindBuffer(gl.ARRAY_BUFFER, r.fvb);
  const x0 = box.c[0] - box.mx, x1 = box.c[0] + box.mx, z0 = box.c[2] - box.mz, z1 = box.c[2] + box.mz;
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([x0, z0, x1, z0, x0, z1, x1, z1]));
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // Körper
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.useProgram(r.body);
  const cur = boneFrames(model, mesh.rest);
  const qr = new Float32Array(4 * BONES.length), qd = new Float32Array(4 * BONES.length);
  BONES.forEach((b, i) => { const [a, d] = dualQuat(boneMatrix(cur[b], mesh.rest[b])); qr.set(a, i * 4); qd.set(d, i * 4); });
  gl.uniform4fv(r.UB.uQr, qr);
  gl.uniform4fv(r.UB.uQd, qd);
  gl.uniformMatrix4fv(r.UB.uView, false, VM);
  gl.uniformMatrix4fv(r.UB.uProj, false, PM);
  updateHighlight(gl, mesh, target);
  if (mesh.human) {
    gl.uniform3fv(r.UB.uCloth, gender === 'f' ? [0.17, 0.2, 0.27] : [0.13, 0.14, 0.17]);
    gl.uniform1i(r.UB.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    const loc = (n) => gl.getAttribLocation(r.body, n);
    for (const q of mesh.parts) {
      gl.bindVertexArray(q.vao);
      if (q.name !== 'skin') { // nicht belegte Eingänge: feste Werte
        gl.vertexAttrib2f(loc('aHL'), 0, 0); gl.vertexAttrib1f(loc('aAO'), 1); gl.vertexAttrib1f(loc('aCloth'), -1);
      }
      gl.vertexAttrib3f(loc('aCol'), 1, 1, 1);
      gl.uniform1i(r.UB.uMode, q.mode);
      gl.bindTexture(gl.TEXTURE_2D, q.tex);
      if (q.mode === 3) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.CULL_FACE); }
      gl.drawElements(gl.TRIANGLES, q.count, q.itype, 0);
      if (q.mode === 3) gl.disable(gl.BLEND);
    }
  } else {
    gl.uniform1i(r.UB.uMode, 0);
    gl.vertexAttrib2f(gl.getAttribLocation(r.body, 'aUV'), 0, 0);
    gl.vertexAttrib1f(gl.getAttribLocation(r.body, 'aCloth'), -1);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  // Requisiten
  if (model.props?.length) {
    gl.useProgram(r.prop);
    gl.uniformMatrix4fv(r.UP.uView, false, VM);
    gl.uniformMatrix4fv(r.UP.uProj, false, PM);
    gl.bindVertexArray(r.pvao);
    // erst feste Requisiten, zuletzt die Wand halbdurchsichtig (verdeckt die Figur nie ganz)
    gl.disable(gl.CULL_FACE);
    const list = [...model.props].sort((x, y) => (x.kind === 'box') - (y.kind === 'box'));
    for (const pr of list) {
      const kind = pr.kind === 'ball' ? 1 : pr.kind === 'box' ? 2 : 0;
      const [off, cnt] = r.pgeo[['tube', 'ball', 'box'][kind]];
      const wall = kind === 2;
      if (wall) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      gl.uniform1i(r.UP.uKind, kind);
      gl.uniform1f(r.UP.uAlpha, wall ? 0.55 : 1);
      gl.uniform3fv(r.UP.uA, pr.a); gl.uniform3fv(r.UP.uB, pr.b); gl.uniform1f(r.UP.uR, pr.r);
      gl.uniform3fv(r.UP.uColor, PROP_COL[pr.col] || PROP_COL.bar);
      gl.drawElements(gl.TRIANGLES, cnt, gl.UNSIGNED_SHORT, off * 2);
      if (wall) { gl.disable(gl.BLEND); gl.depthMask(true); }
    }
  }

  // Gelenke
  const js = model.joints || [];
  if (js.length) {
    gl.useProgram(r.joint);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.uniformMatrix4fv(r.UJ.uView, false, VM);
    gl.uniformMatrix4fv(r.UJ.uProj, false, PM);
    gl.uniform3fv(r.UJ.uColor, [0.88, 0.29, 0.22]);
    gl.bindVertexArray(r.jvao);
    for (const q of js) {
      gl.uniform4fv(r.UJ.uJ, [q[0], q[1], q[2], 5.2]);
      gl.drawElements(gl.TRIANGLES, r.jcount, gl.UNSIGNED_SHORT, 0);
    }
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }
  gl.bindVertexArray(null);
  return r.canvas;
}
