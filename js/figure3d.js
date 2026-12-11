// 3D-Figur: schattiertes Anatomiemodell aus Muskelkörpern, 360° drehbar.
// Eigener kleiner WebGL-Renderer (keine externen Bibliotheken, funktioniert offline).
// Die Posen kommen aus den bestehenden 2D-Keyframes (figure.js) und werden in 3D übertragen:
// Verkürzte Segmente ([winkel, skalierung]) bekommen die fehlende Tiefe zurück.

import { normalizePose, lerpPose, place, prepare, ease, LEN, propPoint, wallFace, createFigure as createFigure2D, setFigureGender as setGender2D } from './figure.js';
import { h } from './ui.js';
import { ensureMesh, renderSkinned, onMeshReady, makeRenderer, disposeRenderer } from './skin3d.js';

// ==================== Mathe ====================
const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};
// Punkt auf Segment a→b bei t, verschoben im lokalen Rahmen
const at = (fr, t, da = 0, dl = 0, du = 0) => V.add(V.add(V.add(V.lerp(fr.a, fr.b, t), V.mul(fr.an, da)), V.mul(fr.lat, dl)), V.mul(fr.u, du));

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function lookAt(eye, target, up) {
  const z = V.norm(V.sub(eye, target));
  const x = V.norm(V.cross(up, z));
  const y = V.cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V.dot(x, eye), -V.dot(y, eye), -V.dot(z, eye), 1]);
}

// ==================== WebGL ====================
const VS = `
attribute vec3 aPos;
uniform mat4 uModel, uView, uProj;
uniform mat3 uNormal;
uniform float uMode, uSlope;
uniform vec2 uR0, uR1;
varying vec3 vN; varying vec3 vP;
void main() {
  vec3 pos = aPos;
  vec3 nrm = aPos;
  if (uMode > 0.5) {
    // Röhre: Querschnitt verjüngt sich von uR0 (unten) nach uR1 (oben), elliptisch (lat, an)
    vec2 r = mix(uR0, uR1, aPos.y);
    pos = vec3(aPos.x * r.x, aPos.y, aPos.z * r.y);
    float rm = 0.5 * (r.x + r.y);
    nrm = vec3(aPos.x * rm / r.x, uSlope, aPos.z * rm / r.y);
  }
  vec4 vp = uView * uModel * vec4(pos, 1.0);
  vP = vp.xyz;
  vN = uNormal * nrm;
  gl_Position = uProj * vp;
}`;
const FS = `
precision mediump float;
uniform vec3 uColor; uniform float uAlpha; uniform float uFlat;
varying vec3 vN; varying vec3 vP;
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(-vP);
  if (dot(n, v) < 0.0) n = -n;
  vec3 L1 = normalize(vec3(-0.45, 0.75, 0.55));
  vec3 L2 = normalize(vec3(0.75, 0.2, 0.3));
  float key = max(dot(n, L1), 0.0);
  float fill = max(dot(n, L2), 0.0);
  float hemi = 0.5 + 0.5 * n.y;
  float spec = pow(max(dot(n, normalize(L1 + v)), 0.0), 30.0);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 2.4);
  vec3 c = uColor * (0.27 + 0.56 * key + 0.17 * fill + 0.12 * hemi) + vec3(0.11) * spec + vec3(0.09) * rim;
  c = mix(c, uColor, uFlat);
  gl_FragColor = vec4(c, uAlpha);
}`;

let G = null; // gemeinsamer Renderer
function initGL() {
  if (G !== null) return G;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 900; canvas.height = 900;
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) { G = false; return G; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(prog);
    const mesh = (pos, idx) => {
      const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
      return { vb, ib, count: idx.length };
    };
    // Einheitskugel
    const LAT = 22, LON = 32;
    let pos = [], idx = [];
    for (let i = 0; i <= LAT; i++) {
      const th = (i / LAT) * Math.PI;
      for (let j = 0; j <= LON; j++) {
        const ph = (j / LON) * Math.PI * 2;
        pos.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
      }
    }
    for (let i = 0; i < LAT; i++) for (let j = 0; j < LON; j++) {
      const a = i * (LON + 1) + j, b = a + LON + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const sphere = mesh(pos, idx);
    // Einheitsröhre (Radius 1, Höhe 0..1, offen)
    pos = []; idx = [];
    const SEG = 36, ROWS = 4;
    for (let i = 0; i <= ROWS; i++) for (let j = 0; j <= SEG; j++) {
      const ph = (j / SEG) * Math.PI * 2;
      pos.push(Math.cos(ph), i / ROWS, Math.sin(ph));
    }
    for (let i = 0; i < ROWS; i++) for (let j = 0; j < SEG; j++) {
      const a = i * (SEG + 1) + j, b = a + SEG + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const tube = mesh(pos, idx);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    const U = {};
    for (const n of ['uModel', 'uView', 'uProj', 'uNormal', 'uColor', 'uAlpha', 'uFlat', 'uMode', 'uSlope', 'uR0', 'uR1']) U[n] = gl.getUniformLocation(prog, n);
    gl.enable(gl.DEPTH_TEST);
    G = { gl, canvas, U, sphere, tube, aPos, bound: null };
  } catch (e) {
    console.warn('WebGL nicht verfügbar, nutze 2D-Figur', e);
    G = false;
  }
  return G;
}
export const has3D = () => !!initGL();

function bindMesh(g, m) {
  if (g.bound === m) return;
  const { gl } = g;
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vb);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ib);
  gl.vertexAttribPointer(g.aPos, 3, gl.FLOAT, false, 0, 0);
  g.bound = m;
}

// ==================== Körperbau ====================
const C = {
  skin: [0.88, 0.71, 0.59], skinFar: [0.78, 0.62, 0.51],
  cloth: [0.16, 0.18, 0.22], hair: [0.20, 0.17, 0.15],
  hl: [0.91, 0.30, 0.22], hl2: [0.96, 0.58, 0.25],
  mat: [0.77, 0.81, 0.87], eye: [0.12, 0.13, 0.15],
};
let GENDER = 'm';
export function setFigureGender(g) { GENDER = g === 'f' ? 'f' : 'm'; setGender2D(GENDER); }
const B = () => (GENDER === 'f'
  ? { hw: 10.5, sw: 17.9, pelvis: [8, 7.2, 12.4], waist: [11, 6.2, 8.4], rib: [12.5, 7.6, 10.2], delt: 4.3, ua: 3.3, fa: 2.7, th: 5.6, sh: 3.2, neck: 2.8, head: 8.2, arm: 0.86 }
  : { hw: 11.7, sw: 21.6, pelvis: [8, 7, 11], waist: [11, 6.6, 9.4], rib: [13, 8.6, 11.6], delt: 5.2, ua: 3.8, fa: 3.1, th: 5.8, sh: 3.4, neck: 3.3, head: 8.6, arm: 1 });

// Ruhepose (A-Pose) für das einmalig erzeugte Körpernetz
// entspricht der Grundhaltung des MakeHuman-Modells (Arme ~40° abgespreizt, Unterarme leicht nach vorn)
const REST_POSE = { torso: 180, neck: 180, uaN: [0, 0.75], faN: [56, 0.86], uaF: [0, 0.75], faF: [56, 0.86], thN: [5, 0.995], shN: [-2, 0.994], ftN: [72, 0.99], thF: [5, 0.995], shF: [-2, 0.994], ftF: [72, 0.99] };
const REST_ANIM = { frames: [REST_POSE] };
const restModel = () => build3D(normalizePose(REST_POSE), REST_ANIM);

// ==================== Pose → 3D ====================
function viewMode(anim) {
  if (anim.view === 'top') return 'top';
  if (anim.label === 'von hinten') return 'rear';
  if (anim.label) return 'front';
  return 'side';
}

function build3D(P, anim) {
  const p = place(P, anim);
  const mode = viewMode(anim);
  const facing = anim.facing || (mode === 'side' ? 'plane' : mode === 'rear' ? 'away' : 'camera');
  const b = B();
  const sign = anim.mirrored ? -1 : 1;
  const seg = (k) => P[k];
  const segLen = { torso: LEN.torso, neck: LEN.neck + LEN.head, uaN: LEN.ua, uaF: LEN.ua, faN: LEN.fa, faF: LEN.fa, thN: LEN.th, thF: LEN.th, shN: LEN.sh, shF: LEN.sh, ftN: LEN.ft, ftF: LEN.ft };
  const dz = (k) => {
    if (seg(k).d != null) return seg(k).d * segLen[k]; // Tiefe in der Pose festgelegt
    const s = Math.min(1, Math.abs(seg(k).s));
    const def = facing === 'plane' ? (k.endsWith('F') ? -1 : 1) : 1;
    const sg = anim.depth?.[k] ?? autoSg[k] ?? def;
    return Math.sqrt(Math.max(0, 1 - s * s)) * segLen[k] * sg;
  };
  const plane = facing === 'plane';
  // Verkürzt gezeichnete Glieder: ob sie zur Kamera oder von ihr weg zeigen, verrät das 2D-Bild nicht.
  // Anatomisch prüfen und notfalls umdrehen: Knie beugen nach hinten, Ellbogen nach vorn, Hüfte kaum überstreckt.
  const autoSg = anatomicDepth(P, p, anim, mode, plane, segLen);
  const z = {};
  z.hip = 0;
  z.hipN = plane ? b.hw : 0;
  z.hipF = plane ? -b.hw : 0;
  z.sc = z.hip + dz('torso');
  z.spine = (z.hip + z.sc) / 2;
  z.soN = z.sc + (plane ? b.sw : 0);
  z.soF = z.sc - (plane ? b.sw : 0);
  z.head = z.sc + dz('neck');
  for (const s of ['N', 'F']) {
    z['el' + s] = z['so' + s] + dz('ua' + s);
    z['wr' + s] = z['el' + s] + dz('fa' + s);
    z['kn' + s] = z['hip' + s] + dz('th' + s);
    z['an' + s] = z['kn' + s] + dz('sh' + s);
    z['to' + s] = z['an' + s] + dz('ft' + s);
  }
  // Ansicht → Welt (y nach oben)
  const W = mode === 'top' ? (q, d) => [q[0], d, q[1]] : (q, d) => [q[0], -q[1], d];
  const J = {};
  for (const k of ['hip', 'hipN', 'hipF', 'sc', 'soN', 'soF', 'head', 'spine', 'elN', 'wrN', 'elF', 'wrF', 'knN', 'anN', 'toN', 'knF', 'anF', 'toF']) J[k] = W(p[k], z[k]);
  J.ctrl = W(p.ctrl, (z.hip + z.sc) / 2);
  // Schulter- und Hüftgelenke immer in echter Körperbreite (die 2D-Ansichten von vorn/oben zeichnen sie
  // enger). Sonst würden die Arme in den Rumpf geschoben und die Haut an der Schulter falten.
  if (!plane) {
    const tu = V.norm(V.sub(J.sc, J.hip));
    const widen = (n, f, half, chainN, chainF) => {
      let l = V.sub(J[n], J[f]);
      l = V.sub(l, V.mul(tu, V.dot(l, tu)));
      if (V.len(l) < 1e-3) return;
      l = V.norm(l);
      const mid = V.mul(V.add(J[n], J[f]), 0.5);
      for (const [k, sg, chain] of [[n, 1, chainN], [f, -1, chainF]]) {
        const d = V.sub(V.add(mid, V.mul(l, sg * half)), J[k]);
        for (const q of [k, ...chain]) J[q] = V.add(J[q], d);
      }
    };
    widen('soN', 'soF', b.sw, ['elN', 'wrN'], ['elF', 'wrF']);
    widen('hipN', 'hipF', b.hw, ['knN', 'anN', 'toN'], ['knF', 'anF', 'toF']);
    // Das Verbreitern verschiebt Glieder nach oben/unten: wieder auf den Boden stellen (nicht beim Hängen)
    if (mode !== 'top' && !(anim.bar === 'hang') && !anim.roll) {
      let lo = Infinity;
      for (const k in GROUND_R) if (J[k]) lo = Math.min(lo, J[k][1] - GROUND_R[k]);
      lo = Math.min(lo, J.head[1] - 9);
      if (Number.isFinite(lo) && Math.abs(lo) > 0.5) for (const k in J) J[k] = [J[k][0], J[k][1] - lo, J[k][2]];
    }
  }
  // Vorderseite (Blickrichtung des Körpers)
  const camDir = mode === 'top' ? [0, 1, 0] : facing === 'away' ? [0, 0, -1] : [0, 0, 1];
  const ant2D = (d2) => { // d2: 2D-Richtung im Bild → Vorderseite im Bild
    const a = [d2[1] * sign, -d2[0] * sign];
    return mode === 'top' ? [a[0], 0, a[1]] : [a[0], -a[1], 0];
  };
  const dir2D = (a, b2) => { const dx = p[b2][0] - p[a][0], dy = p[b2][1] - p[a][1]; const l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; };
  P_RT = P.rt;
  const props = buildProps(p, anim, J, W, plane, mode, b);
  // Das Körpernetz hat die N-Seite rechts (Ruhepose). Liegt N in dieser Ansicht links, wäre die Figur
  // gespiegelt – das lässt sich nicht durch Drehen der Knochen darstellen (Haut reißt an Schulter und Hüfte).
  // Dann die Seiten tauschen: der Körper ist symmetrisch, Markierungen werden mitgetauscht.
  const fwd = plane ? ant2D(dir2D('hip', 'sc')).map((x) => -x) : camDir;
  const right = V.cross(fwd, V.norm(V.sub(J.sc, J.hip)));
  const sideVec = V.len(V.sub(J.soN, J.soF)) > 1 ? V.sub(J.soN, J.soF) : V.sub(J.hipN, J.hipF);
  const swapped = V.dot(sideVec, right) < -1e-3;
  const Jm = { ...J };
  if (swapped) {
    for (const k of ['hip', 'so', 'el', 'wr', 'kn', 'an', 'to']) {
      [J[k + 'N'], J[k + 'F']] = [J[k + 'F'], J[k + 'N']];
      [p[k + 'N'], p[k + 'F']] = [p[k + 'F'], p[k + 'N']];
    }
  }
  const lateralRef = V.len(V.sub(J.hipN, J.hipF)) > 0.5 ? V.norm(V.sub(J.hipN, J.hipF)) : (plane ? (mode === 'top' ? [0, 1, 0] : [0, 0, 1]) : [1, 0, 0]);
  const frame = (a, b2, k2D, side) => {
    const A = J[a], Bp = J[b2];
    let u = V.sub(Bp, A);
    const L = V.len(u);
    u = L > 1e-3 ? V.mul(u, 1 / L) : [0, 1, 0];
    let an = plane ? ant2D(dir2D(a, b2)) : camDir;
    if (k2D === 'torso' && plane) {
      const d = dir2D('hip', 'sc');
      an = ant2D(d).map((x) => -x); // Rumpf: Vorderseite = andere Drehrichtung als Gliedmaßen
    }
    an = V.sub(an, V.mul(u, V.dot(an, u)));
    if (V.len(an) < 0.15) an = V.cross(u, lateralRef);
    an = V.norm(an);
    let lat = V.norm(V.cross(u, an));
    const ref = side === 'F' ? V.mul(lateralRef, -1) : lateralRef;
    if (V.dot(lat, ref) < 0) lat = V.mul(lat, -1);
    return { a: A, b: Bp, u, an, lat, L };
  };
  const F = {
    torso: frame('hip', 'sc', 'torso', 'N'),
    neck: frame('sc', 'head', 'torso', 'N'),
  };
  for (const s of ['N', 'F']) {
    F['ua' + s] = frame('so' + s, 'el' + s, 'limb', s);
    F['fa' + s] = frame('el' + s, 'wr' + s, 'limb', s);
    F['th' + s] = frame('hip' + s, 'kn' + s, 'limb', s);
    F['sh' + s] = frame('kn' + s, 'an' + s, 'limb', s);
    F['ft' + s] = frame('an' + s, 'to' + s, 'limb', s);
  }
  // Rumpf-Vorderseite für den Kopf übernehmen
  F.neck.an = V.norm(V.sub(F.torso.an, V.mul(F.neck.u, V.dot(F.torso.an, F.neck.u))));
  F.neck.lat = V.norm(V.cross(F.neck.u, F.neck.an));
  if (V.dot(F.neck.lat, lateralRef) < 0) F.neck.lat = V.mul(F.neck.lat, -1);
  return { J, Jm, F, mode, props, swapped };
}

let P_RT = 0.5; // Kontaktstelle der aktuellen Pose (für den Ball)
// Abstand der Gelenkmitte zum Boden, wenn das Gelenk aufliegt (wie PR in figure.js)
const GROUND_R = { hip: 6.5, hipN: 6.5, hipF: 6.5, sc: 6.5, soN: 5.5, soF: 5.5, spine: 6.5, elN: 4, elF: 4, wrN: 4.2, wrF: 4.2, knN: 5, knF: 5, anN: 3.6, anF: 3.6, toN: 2.4, toF: 2.4 };

// Tiefenrichtung je Glied (+1/−1) so wählen, dass die Gelenke anatomisch beugen.
// Gibt nur Abweichungen von der Standardrichtung zurück; anim.depth hat immer Vorrang.
const SEG_ENDS = { thN: ['hipN', 'knN'], shN: ['knN', 'anN'], thF: ['hipF', 'knF'], shF: ['knF', 'anF'], uaN: ['soN', 'elN'], faN: ['elN', 'wrN'], uaF: ['soF', 'elF'], faF: ['elF', 'wrF'] };
function anatomicDepth(P, p, anim, mode, plane, segLen) {
  const out = {};
  const sign = anim.mirrored ? -1 : 1;
  const W = mode === 'top' ? (q, d) => [q[0], d, q[1]] : (q, d) => [q[0], -q[1], d];
  const depthOf = (k, sg) => { if (P[k].d != null) return P[k].d * segLen[k]; const s = Math.min(1, Math.abs(P[k].s)); return Math.sqrt(Math.max(0, 1 - s * s)) * segLen[k] * sg; };
  const defSg = (k) => (plane ? (k.endsWith('F') ? -1 : 1) : 1);
  const sgOf = (k) => anim.depth?.[k] ?? out[k] ?? defSg(k);
  const dir = (k, sg) => { const [a, b] = SEG_ENDS[k]; return V.norm(W([p[b][0] - p[a][0], p[b][1] - p[a][1]], depthOf(k, sg))); };
  // Rumpf: Achse und Vorderseite in 3D
  const tA = V.norm(W([p.sc[0] - p.hip[0], p.sc[1] - p.hip[1]], depthOf('torso', anim.depth?.torso ?? 1)));
  let ant;
  if (plane) {
    const dx = p.sc[0] - p.hip[0], dy = p.sc[1] - p.hip[1], l = Math.hypot(dx, dy) || 1;
    const a = [-(dy / l) * sign, (dx / l) * sign];
    ant = mode === 'top' ? [a[0], 0, a[1]] : [a[0], -a[1], 0];
  } else ant = mode === 'top' ? [0, 1, 0] : anim.label === 'von hinten' ? [0, 0, -1] : [0, 0, 1];
  ant = V.sub(ant, V.mul(tA, V.dot(ant, tA)));
  if (V.len(ant) < 1e-3) return out;
  ant = V.norm(ant);
  const down = V.mul(tA, -1);
  const latAx = V.norm(V.cross(down, ant));
  // Vorderseite eines Glieds: Rumpf-Vorderseite, mit dem Glied aus der hängenden Lage mitgedreht
  const carry = (u) => {
    const c = V.dot(down, u);
    let ax = V.cross(down, u);
    const sn = V.len(ax);
    if (sn < 1e-4) { if (c > 0) return ant; ax = latAx; } else ax = V.mul(ax, 1 / sn);
    const th = Math.atan2(sn, c), co = Math.cos(th), si = Math.sin(th);
    const v = ant;
    return V.add(V.add(V.mul(v, co), V.mul(V.cross(ax, v), si)), V.mul(ax, V.dot(ax, v) * (1 - co)));
  };
  const free = (k) => anim.depth?.[k] == null && P[k].d == null && Math.abs(P[k].s) < 0.97;
  const pick = (k, score) => { // score(sg): größer = natürlicher
    if (!free(k)) return;
    const d = defSg(k), a = score(d), b = score(-d);
    if (b > a + 0.25) out[k] = -d;
  };
  for (const s of ['N', 'F']) {
    // Hüfte: Oberschenkel nicht weit hinter den Rumpf
    if (!plane) pick('th' + s, (sg) => Math.min(0.3, V.dot(dir('th' + s, sg), ant)));
    // Knie: Unterschenkel beugt zur Rückseite des Oberschenkels
    const uT = dir('th' + s, sgOf('th' + s)), tAnt = carry(uT);
    pick('sh' + s, (sg) => { const u = dir('sh' + s, sg); const bnd = V.sub(u, V.mul(uT, V.dot(u, uT))); return -V.dot(bnd, tAnt); });
    // Ellbogen: Unterarm beugt zur Vorderseite des Oberarms
    const uU = dir('ua' + s, sgOf('ua' + s)), aAnt = carry(uU);
    pick('fa' + s, (sg) => { const u = dir('fa' + s, sg); const bnd = V.sub(u, V.mul(uU, V.dot(u, uU))); return V.dot(bnd, aAnt); });
  }
  return out;
}

// Requisiten: Klimmzugstange, Widerstandsband und Faszienrolle als Röhren { a, b, r, col },
// Ball als Kugel { kind: 'ball', a, r }, Wand als Quader { kind: 'box', a: Mitte, b: halbe Kantenlängen }
function buildProps(p, anim, J, W, plane, mode, b) {
  const out = [];
  if (p.roll) {
    const { c, r, ball } = p.roll;
    const R = anim.roll;
    if (ball) {
      const [s0, s1] = R.seg;
      const zc = J[s0][2] + (J[s1][2] - J[s0][2]) * (P_RT ?? 0.5);
      out.push({ kind: 'ball', a: W(c, zc), b: W(c, zc), r, col: 'ball' });
    } else {
      const zc = J.hip[2], half = 23;
      const lat = plane ? (mode === 'top' ? [0, 1, 0] : [0, 0, 1]) : [1, 0, 0];
      const m = W(c, zc);
      out.push({ a: V.add(m, V.mul(lat, -half)), b: V.add(m, V.mul(lat, half)), r, col: 'roller' });
    }
  }
  if (anim.wall && plane && mode !== 'top') {
    const body = prepare(anim).body;
    const x = wallFace(anim, body), t = 5;
    const H = Math.max(120, -body.minY + 30);
    const cx = anim.wall === 'left' ? x - t : x + t;
    // reicht nach hinten weit, zur Kamera hin nur knapp über den Körper (verdeckt ihn sonst)
    out.push({ kind: 'box', a: [cx, H / 2, J.hip[2] - 17], b: [t, H / 2, 31], r: 0, col: 'wall' });
  }
  if (!anim.bar && !anim.band) return out;
  const lat = plane ? (mode === 'top' ? [0, 1, 0] : [0, 0, 1]) : [1, 0, 0];
  const c = W(propPoint(p, anim, 'bar'), 0);
  if (anim.bar) {
    const half = b.sw + 26;
    out.push({ a: V.add(c, V.mul(lat, -half)), b: V.add(c, V.mul(lat, half)), r: 1.8, col: 'bar' });
  }
  const grip = (s) => V.add(J['wr' + s], V.mul(V.norm(V.sub(J['wr' + s], J['el' + s])), 8)); // wie GRIP in figure.js
  const pt = (n) => (n === 'hN' || n === 'hF' ? grip(n[1]) : J[n]);
  for (const [n1, n2] of anim.band || []) {
    if (n1 === 'bar') { // Schlaufe: zwei Stränge von der Stange zum Körper
      const q = pt(n2);
      const base = V.add(c, V.mul(lat, V.dot(V.sub(q, c), lat)));
      for (const o of [-2.2, 2.2]) out.push({ a: V.add(base, V.mul(lat, o)), b: q, r: 0.75, col: 'band' });
    } else out.push({ a: pt(n1), b: pt(n2), r: 0.75, col: 'band' });
  }
  return out;
}

// ==================== Modell zusammensetzen ====================
// Formen: 'e' = Ellipsoid (Mitte c, Achsen u/an/lat, Radien [ru, ra, rl]),
//         't' = Röhre von a nach b mit elliptischem Querschnitt r0 → r1 ([lat, an]).
const BUILD = {
  m: {
    torso: [[0, 10.4, 7.4], [0.18, 10.0, 7.0], [0.38, 8.9, 6.4], [0.6, 10.4, 7.4], [0.8, 11.2, 7.8], [0.97, 9.4, 6.2]],
    ua: [4.4, 3.4], fa: [3.4, 2.4], th: [6.7, 4.4], sh: [4.5, 2.6], delt: [5.6, 4.8, 5.4], neck: 3.4, head: 8.6, k: 1,
  },
  f: {
    torso: [[0, 11.6, 7.6], [0.18, 11.0, 7.2], [0.38, 8.1, 5.9], [0.6, 9.0, 6.6], [0.8, 9.4, 6.9], [0.97, 8.2, 5.4]],
    ua: [3.8, 3.0], fa: [3.0, 2.2], th: [7.0, 4.2], sh: [4.3, 2.4], delt: [4.6, 4.0, 4.4], neck: 2.8, head: 8.2, k: 0.85,
  },
};

function partsFor(model, target) {
  const { J, F } = model;
  const b = BUILD[GENDER];
  const female = GENDER === 'f';
  const out = [];
  const hl = (m, side) => {
    const hit = (list) => (list || []).some((x) => x.m === m && (!x.side || !side || x.side === side));
    if (hit(target?.p)) return 'hl';
    if (hit(target?.s)) return 'hl2';
    return null;
  };
  const E = (fr, c, ru, ra, rl, color) => out.push({ t: 'e', c, u: fr.u, an: fr.an, lat: fr.lat, r: [ru, ra, rl], color });
  const orth = (u, an0, latRef) => {
    let an = V.norm(V.sub(an0, V.mul(u, V.dot(an0, u))));
    let lat = V.norm(V.cross(u, an));
    if (latRef && V.dot(lat, latRef) < 0) lat = V.mul(lat, -1);
    return { an, lat };
  };
  // Röhre mit Gelenkkugeln an beiden Enden
  const Tb = (a, bp, r0, r1, color, an0, latRef, caps = true) => {
    const d = V.sub(bp, a);
    const L = V.len(d);
    if (L < 0.5) { E({ u: [0, 1, 0], an: [0, 0, 1], lat: [1, 0, 0] }, a, r0[1], r0[1], r0[0], color); return; }
    const u = V.mul(d, 1 / L);
    const { an, lat } = orth(u, an0, latRef);
    out.push({ t: 't', a, u, L, an, lat, r0, r1, color });
    if (caps) {
      out.push({ t: 'e', c: a, u, an, lat, r: [Math.min(r0[0], r0[1]), r0[1], r0[0]], color });
      out.push({ t: 'e', c: bp, u, an, lat, r: [Math.min(r1[0], r1[1]), r1[1], r1[0]], color });
    }
  };
  const skinOf = (side) => (side === 'F' ? 'skinFar' : 'skin');
  const latRef = V.norm(V.sub(J.hipN, J.hipF));
  const lr = V.len(V.sub(J.hipN, J.hipF)) > 0.5 ? latRef : F.torso.lat;

  // ---------- Rumpf: elliptische Querschnitte entlang der gebogenen Wirbelsäule ----------
  const T = F.torso;
  const sp = (t) => { const u = 1 - t; return [0, 1, 2].map((i) => u * u * J.hip[i] + 2 * u * t * J.ctrl[i] + t * t * J.sc[i]); };
  const sec = b.torso;
  for (let i = 0; i < sec.length - 1; i++) {
    const [t0, l0, a0] = sec[i], [t1, l1, a1] = sec[i + 1];
    let color = 'skin';
    if (t1 <= 0.18 + 1e-6) color = 'cloth'; // Shorts
    if (female && t0 >= 0.6 - 1e-6 && t1 <= 0.8 + 1e-6) color = 'cloth'; // Sport-Top
    Tb(sp(t0), sp(t1), [l0, a0], [l1, a1], color, T.an, lr, false);
  }
  // Abschlüsse: Becken unten (Shorts), Schultern oben
  const Tat = (t, da = 0, dl = 0) => V.add(V.add(sp(t), V.mul(T.an, da)), V.mul(T.lat, dl));
  E(T, Tat(0.01, -0.2), 5.5, sec[0][2], sec[0][1], 'cloth');
  E(T, Tat(0.95), 4.2, sec[5][2] + 0.4, sec[5][1] + 0.4, 'skin');
  // Shorts etwas weiter als die Haut
  Tb(sp(0), sp(0.2), [sec[0][1] + 0.5, sec[0][2] + 0.5], [sec[1][1] + 0.4, sec[1][2] + 0.4], 'cloth', T.an, lr, false);

  // Muskelreliefs am Rumpf
  const waistA = sec[2][2], chestA = sec[4][2], waistL = sec[2][1];
  const absC = hl('abs') || 'skin';
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) E(T, Tat(0.3 + i * 0.1, waistA - 0.9 + i * 0.25, s * 2.1), 2.6, 1.4, 1.95, absC); // Sixpack
  for (const s of [-1, 1]) E(T, Tat(0.36, 0.4, s * (waistL - 2.4)), 9, 3.8, 2.6, hl('obliques') || 'skin'); // seitl. Bauch
  for (const s of [-1, 1]) {
    if (female) E(T, Tat(0.72, chestA - 1.4, s * 3.9), 3.8, 3.3, 3.9, hl('chest') || 'cloth');
    else E(T, Tat(0.8, chestA - 1.7, s * 4.3), 5.4, 2.1, 6.0, hl('chest') || 'skin'); // Brustmuskeln
    E(T, Tat(0.64, -chestA + 3.4, s * 4.6), 11, 3.6, 5.2, hl('upperback') || 'skin'); // Latissimus
    E(T, Tat(0.3, -waistA + 1.6, s * 2.2), 10, 2.3, 2.6, hl('lowerback') || 'skin'); // Rückenstrecker
  }
  E(T, Tat(0.92, -2.6), 5.5, 3.6, 7.6 * b.k, hl('upperback') || 'skin'); // Kapuzenmuskel
  for (const s of [-1, 1]) E(T, Tat(0.05, -sec[0][2] + 2.8, s * 4.6), 6.4, 4.2, 5.4, hl('glutes') || 'cloth'); // Gesäß (in Shorts)
  for (const s of ['N', 'F']) {
    const hs = hl('hipflexors', s);
    if (!hs) continue;
    const th = F['th' + s];
    E(th, at(th, 0.12, 5.4), 6.2, 2.4, 3.4, hs); // Hüftbeuger (nur sichtbar, wenn markiert)
  }

  // ---------- Hals & Kopf ----------
  const N = F.neck;
  Tb(J.sc, at(N, 0.62), [b.neck * 1.15, b.neck * 1.05], [b.neck, b.neck * 0.95], hl('neck') || 'skin', N.an, lr);
  const H = J.head;
  const Hat = (du, da, dl) => V.add(V.add(V.add(H, V.mul(N.u, du)), V.mul(N.an, da)), V.mul(N.lat, dl));
  E(N, Hat(0.6, 0.3, 0), b.head * 1.1, b.head, b.head * 0.9, 'skin'); // Schädel
  E(N, Hat(-3.6, 2.6, 0), 4.2, 4.6, 5.3, 'skin'); // Kiefer
  E(N, Hat(-0.4, b.head - 0.1, 0), 1.7, 1.4, 1.0, 'skin'); // Nase
  for (const s of [-1, 1]) {
    E(N, Hat(-0.2, 0, s * (b.head * 0.9 - 0.4)), 2.4, 1.6, 1.0, 'skin'); // Ohren
    E(N, Hat(1.4, b.head * 0.9, s * 2.8), 0.8, 0.6, 0.8, 'eye'); // Augen
  }
  E(N, Hat(1.9, -1.3, 0), b.head * 1.06, b.head * 0.98, b.head * 0.95, 'hair'); // Haare
  if (female) {
    E(N, Hat(1.2, -b.head * 0.95, 0), 2.6, 2.6, 2.6, 'hair');
    E(N, Hat(-4.5, -b.head * 1.15, 0), 6, 2.4, 2.4, 'hair'); // Pferdeschwanz
  }

  // ---------- Arme ----------
  for (const s of ['F', 'N']) {
    const sk = skinOf(s);
    const Ua = F['ua' + s], Fa = F['fa' + s];
    const ref = s === 'F' ? V.mul(lr, -1) : lr;
    Tb(Ua.a, Ua.b, [b.ua[0], b.ua[0] * 0.95], [b.ua[1], b.ua[1] * 0.95], sk, Ua.an, ref);
    Tb(Fa.a, Fa.b, [b.fa[0] * 1.08, b.fa[0] * 0.92], [b.fa[1] * 1.1, b.fa[1] * 0.8], sk, Fa.an, ref);
    E(Ua, at(Ua, 0.08, 0, 0.6), b.delt[0], b.delt[1], b.delt[2], hl('shoulders', s) || sk); // Deltamuskel
    E(Ua, at(Ua, 0.56, b.ua[0] * 0.55), 7.2 * b.k, 2.4 * b.k, 2.6 * b.k, hl('biceps', s) || sk); // Bizeps
    E(Ua, at(Ua, 0.46, -b.ua[0] * 0.52), 8.2 * b.k, 2.5 * b.k, 2.8 * b.k, sk); // Trizeps
    E(Fa, at(Fa, 0.25, 0.4), 6.5, b.fa[0] * 0.9, b.fa[0] * 1.05, sk); // Unterarmmuskeln
    const wr = Fa.b;
    E(Fa, V.add(wr, V.mul(Fa.u, 3.4)), 3.7, 1.35, 2.7, sk); // Handfläche
    E(Fa, V.add(wr, V.mul(Fa.u, 7.2)), 2.7, 1.1, 2.4, sk); // Finger
    E(Fa, V.add(V.add(wr, V.mul(Fa.u, 3)), V.mul(Fa.an, 2.2)), 2.4, 1.0, 1.0, sk); // Daumen
  }

  // ---------- Beine ----------
  for (const s of ['F', 'N']) {
    const sk = skinOf(s);
    const Th = F['th' + s], Sh = F['sh' + s], Ft = F['ft' + s];
    const ref = s === 'F' ? V.mul(lr, -1) : lr;
    const medial = -1; // lat zeigt nach außen
    Tb(Th.a, Th.b, [b.th[0], b.th[0] * 0.95], [b.th[1], b.th[1] * 0.98], sk, Th.an, ref);
    Tb(Sh.a, Sh.b, [b.sh[0], b.sh[0] * 1.02], [b.sh[1], b.sh[1] * 1.05], sk, Sh.an, ref);
    Tb(Th.a, at(Th, 0.36), [b.th[0] + 0.9, b.th[0] + 0.8], [b.th[0] + 0.4, b.th[0] + 0.3], 'cloth', Th.an, ref, false); // Hosenbein
    E(Th, at(Th, 0.58, 3.4), 12.5, 3.0, 4.4, hl('quads', s) || sk); // Quadrizeps
    E(Th, at(Th, 0.8, 2.2, medial * 2.4), 5.0, 2.6, 2.8, hl('quads', s) || sk); // innerer Oberschenkelmuskel
    E(Th, at(Th, 0.52, -3.3), 12.5, 2.9, 4.2, hl('hamstrings', s) || sk); // Beinbeuger
    E(Th, at(Th, 0.42, 0, medial * 3.6), 10, 3.4, 2.8, hl('adductors', s) || sk); // Adduktoren
    E(Sh, at(Sh, 0.02, 3.0), 2.1, 1.3, 2.1, sk); // Kniescheibe
    const calf = hl('calves', s) || sk;
    E(Sh, at(Sh, 0.3, -2.4, 1.0), 7.0, 2.5, 2.3, calf); // Wade außen
    E(Sh, at(Sh, 0.27, -2.5, -1.1), 7.0, 2.6, 2.4, calf); // Wade innen
    E(Sh, at(Sh, 0.42, 2.5), 10, 1.5, 1.8, hl('shins', s) || sk); // Schienbeinmuskel
    // Fuß
    const an = Sh.b;
    const fd = Ft.L > 1 ? Ft.u : V.norm(V.cross(Sh.u, Sh.lat));
    const fan = V.norm(V.cross(Sh.lat, fd));
    const fFrame = { u: fd, an: fan, lat: V.norm(V.cross(fd, fan)) };
    const foot = hl('feet', s) || sk;
    E(fFrame, V.add(an, V.mul(fd, 4.6)), 7.0, 1.9, 3.0, foot);
    E(fFrame, V.sub(an, V.mul(fd, 0.3)), 2.7, 2.5, 2.5, foot); // Ferse
  }
  return out;
}

// Markierte Muskeln mit vertauschten Seiten (wenn build3D die Seiten getauscht hat)
const swapCache = new WeakMap();
function swapSides(target) {
  if (!target) return target;
  if (!swapCache.has(target)) {
    const sw = (list) => list && list.map((x) => (x.side ? { ...x, side: x.side === 'N' ? 'F' : 'N' } : x));
    swapCache.set(target, { ...target, p: sw(target.p), s: sw(target.s) });
  }
  return swapCache.get(target);
}

function jointMarkers(model, target) {
  const J = model.Jm || model.J;
  const pts = [];
  for (const { m, side } of target?.j || []) {
    const sides = side ? [side] : ['N', 'F'];
    if (m === 'hip') side ? pts.push(J['hip' + side]) : pts.push(J.hip);
    else if (m === 'spine') pts.push(J.spine);
    else if (m === 'knee') sides.forEach((s) => pts.push(J['kn' + s]));
    else if (m === 'ankle') sides.forEach((s) => pts.push(J['an' + s]));
    else if (m === 'shoulder') sides.forEach((s) => pts.push(J['so' + s]));
  }
  return pts;
}

// ==================== Zeichnen ====================
function drawEllipsoid(g, VM, p, rgb, alpha = 1, flat = 0) {
  const { gl, U } = g;
  bindMesh(g, g.sphere);
  const [ru, ra, rl] = p.r;
  // Modell: Spalten = lat·rl, u·ru, an·ra, Mitte
  const M = new Float32Array([
    p.lat[0] * rl, p.lat[1] * rl, p.lat[2] * rl, 0,
    p.u[0] * ru, p.u[1] * ru, p.u[2] * ru, 0,
    p.an[0] * ra, p.an[1] * ra, p.an[2] * ra, 0,
    p.c[0], p.c[1], p.c[2], 1,
  ]);
  setNormal(g, VM, [V.mul(p.lat, 1 / rl), V.mul(p.u, 1 / ru), V.mul(p.an, 1 / ra)]);
  gl.uniformMatrix4fv(U.uModel, false, M);
  gl.uniform1f(U.uMode, 0);
  gl.uniform3fv(U.uColor, rgb);
  gl.uniform1f(U.uAlpha, alpha);
  gl.uniform1f(U.uFlat, flat);
  gl.drawElements(gl.TRIANGLES, g.sphere.count, gl.UNSIGNED_SHORT, 0);
}

function drawTube(g, VM, p, rgb) {
  const { gl, U } = g;
  bindMesh(g, g.tube);
  const M = new Float32Array([
    p.lat[0], p.lat[1], p.lat[2], 0,
    p.u[0] * p.L, p.u[1] * p.L, p.u[2] * p.L, 0,
    p.an[0], p.an[1], p.an[2], 0,
    p.a[0], p.a[1], p.a[2], 1,
  ]);
  setNormal(g, VM, [p.lat, p.u, p.an]);
  gl.uniformMatrix4fv(U.uModel, false, M);
  gl.uniform1f(U.uMode, 1);
  gl.uniform2fv(U.uR0, p.r0);
  gl.uniform2fv(U.uR1, p.r1);
  gl.uniform1f(U.uSlope, ((p.r0[0] + p.r0[1]) - (p.r1[0] + p.r1[1])) / 2 / p.L);
  gl.uniform3fv(U.uColor, rgb);
  gl.uniform1f(U.uAlpha, 1);
  gl.uniform1f(U.uFlat, 0);
  gl.drawElements(gl.TRIANGLES, g.tube.count, gl.UNSIGNED_SHORT, 0);
}

// Normalenmatrix (Sichtraum) = Vrot · [Spalten]
function setNormal(g, VM, cols) {
  const Nm = new Float32Array(9);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) Nm[c * 3 + r] = VM[r] * cols[c][0] + VM[4 + r] * cols[c][1] + VM[8 + r] * cols[c][2];
  g.gl.uniformMatrix3fv(g.U.uNormal, false, Nm);
}

const FLOOR = { u: [0, 1, 0], an: [0, 0, 1], lat: [1, 0, 0] };

function renderScene(g, view, model, target, w, h) {
  const { gl, U } = g;
  if (g.canvas.width < w || g.canvas.height < h) {
    g.canvas.width = Math.max(g.canvas.width, w);
    g.canvas.height = Math.max(g.canvas.height, h);
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const { box } = view;
  const yaw = (view.yaw * Math.PI) / 180, pitch = (view.pitch * Math.PI) / 180;
  const fov = (26 * Math.PI) / 180;
  const aspect = w / h;
  const fit = Math.max(box.r / Math.tan(fov / 2), (box.r / Math.tan(fov / 2)) / Math.min(1, aspect)) * 1.08;
  const eye = [box.c[0] + Math.sin(yaw) * Math.cos(pitch) * fit, box.c[1] + Math.sin(pitch) * fit, box.c[2] + Math.cos(yaw) * Math.cos(pitch) * fit];
  const VM = lookAt(eye, box.c, [0, 1, 0]);
  gl.uniformMatrix4fv(U.uView, false, VM);
  gl.uniformMatrix4fv(U.uProj, false, perspective(fov, aspect, 5, fit * 4));
  // Matte und weicher Schatten
  const fy = box.floor;
  drawEllipsoid(g, VM, { ...FLOOR, c: [box.c[0], fy - 0.8, box.c[2]], r: [0.7, box.mz, box.mx] }, C.mat, 1, 0.55);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  const hipP = model.J.hip;
  drawEllipsoid(g, VM, { ...FLOOR, c: [hipP[0], fy + 0.05, hipP[2]], r: [0.1, box.mz * 0.7, box.mx * 0.62] }, [0.1, 0.12, 0.16], 0.14, 1);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  // Körper
  for (const p of partsFor(model, target)) (p.t === 't' ? drawTube : drawEllipsoid)(g, VM, p, C[p.color] || C.skin);
  // Gelenke (durchscheinend, immer sichtbar)
  const jm = jointMarkers(model, target);
  if (jm.length) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    for (const q of jm) drawEllipsoid(g, VM, { ...FLOOR, c: q, r: [5.4, 5.4, 5.4] }, C.hl, 0.32, 0.6);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }
}

// ==================== Bildausschnitt über alle Posen ====================
const boxCache = new WeakMap();
function boxFor(anim) {
  const key = anim;
  const cached = boxCache.get(key);
  if (cached && cached.g === GENDER) return cached.box;
  const prep = prepare(anim);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < prep.seq.length; i++) {
    const A = prep.frames[prep.seq[i]], Bf = prep.frames[prep.seq[(i + 1) % prep.seq.length]];
    for (let s = 0; s <= 6; s++) {
      const m = build3D(lerpPose(A, Bf, s / 6), anim);
      for (const k in m.J) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], m.J[k][d]); mx[d] = Math.max(mx[d], m.J[k][d]); }
      for (const pr of m.props) {
        if (pr.kind === 'box') continue; // Wand nicht in den Bildausschnitt einrechnen
        for (const q of [pr.a, pr.b]) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], q[d] - pr.r); mx[d] = Math.max(mx[d], q[d] + pr.r); }
      }
    }
  }
  const rawMinY = mn[1];
  const pad = 15;
  mn = mn.map((v) => v - pad); mx = mx.map((v) => v + pad);
  const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const r = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) / 2 * 0.8;
  const floor = viewMode(anim) === 'top' ? rawMinY - 5.5 : 0;
  const box = { c, r, floor, mx: (mx[0] - mn[0]) / 2 + 6, mz: Math.max(18, (mx[2] - mn[2]) / 2 + 4) };
  boxCache.set(key, { g: GENDER, box });
  return box;
}

// ==================== Öffentliche API ====================
const active = new Set();
let raf = 0;
function loop(now) {
  for (const f of active) {
    if (!f.wrap.isConnected) { if (f.started) { active.delete(f); f.dispose(); } continue; }
    f.tick(now);
  }
  raf = active.size ? requestAnimationFrame(loop) : 0;
}
const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };

// Erzeugt eine 3D-Figur. opts: { animate, interactive, aspect, frame, yaw, pitch }
// Rückgabe kompatibel zur 2D-Figur: { svg: Element, play(), stop() }
export function createFigure(anim, opts = {}) {
  const g = initGL();
  if (!g) return createFigure2D(anim, opts);
  const { animate = true, interactive = false } = opts;
  const prep = prepare(anim);
  const mode = viewMode(anim);
  const canvas = h('canvas', { class: 'fig3d-canvas', role: 'img', 'aria-label': 'Übungsfigur' });
  const wrap = h('div', { class: 'fig3d' + (interactive ? ' interactive' : '') }, canvas);
  const view = {
    // Wand: Kamera auf die freie Seite; Ball an der Wand fast im Profil, sonst verdeckt ihn der Körper
    yaw: opts.yaw ?? (anim.base || anim).yaw ?? (mode === 'side' ? ((anim.base || anim).wall === 'left' ? 1 : -1) * ((anim.base || anim).roll?.wall ? 10 : 28) : mode === 'top' ? -20 : mode === 'rear' ? -24 : 18),
    pitch: opts.pitch ?? (mode === 'top' ? 52 : 10),
    box: null, // wird erst beim ersten Zeichnen berechnet (spart Zeit in Listen)
  };
  const home = { yaw: view.yaw, pitch: view.pitch };
  let auto = false;
  let dirty = true;
  const staticFrame = opts.frame ?? (prep.frames.length > 1 ? (anim.thumb ?? 1) : 0);
  // Seite 2: die ungespiegelte Bewegung zeichnen und das Bild spiegeln (für das Netz)
  const baseAnim = anim.base || anim;
  const basePrep = anim.base ? prepare(anim.base) : prep;
  let pose = prep.frames[Math.min(staticFrame, prep.frames.length - 1)];
  let basePose = basePrep.frames[Math.min(staticFrame, basePrep.frames.length - 1)];
  const t0 = performance.now();

  let inst = null, glCanvas = null; // eigener Renderer für bewegte Figuren
  const fig = {
    svg: wrap, wrap, started: false, playing: false, visible: true,
    dispose() { if (inst) { disposeRenderer(inst); inst = null; } },
    tick(now) {
      fig.started = true;
      // verdeckte Figuren (z. B. Startseite hinter dem Player oder außer Sicht) pausieren
      if ((fig.playing || auto || interactive) && (!fig.visible || (document.body.classList.contains('playing') && !wrap.closest('.player')))) return;
      if (fig.playing && prep.frames.length > 1) {
        const steps = prep.seq.map((f) => prep.holds[f] + prep.T);
        const period = steps.reduce((a, c) => a + c, 0);
        let t = (now - t0) % period, k = 0;
        while (t >= steps[k]) { t -= steps[k]; k++; }
        const hd = prep.holds[prep.seq[k]];
        const A = prep.frames[prep.seq[k]];
        pose = t < hd ? A : lerpPose(A, prep.frames[prep.seq[(k + 1) % prep.seq.length]], ease((t - hd) / prep.T));
        const BA = basePrep.frames[prep.seq[k]];
        basePose = t < hd ? BA : lerpPose(BA, basePrep.frames[prep.seq[(k + 1) % prep.seq.length]], ease((t - hd) / prep.T));
        dirty = true;
      }
      if (auto) { view.yaw += 0.35; dirty = true; }
      if (!dirty) { if (!fig.playing && !auto) active.delete(fig); return; }
      // Auflösung: bewegte Figuren etwas niedriger (flüssig), Standbilder schärfer
      const live = fig.playing || auto || interactive;
      let dpr = Math.min(window.devicePixelRatio || 1, live ? 1.3 : 1.75);
      const cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (!cw || !ch) { if (!live && fig.wrap.isConnected) setTimeout(() => { queue.push(fig); runQueue(); }, 250); return; }
      if (live && cw * ch * dpr * dpr > 300000) dpr = Math.sqrt(300000 / (cw * ch));
      const w = Math.round(cw * dpr), hgt = Math.round(ch * dpr);
      if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
      const ctx = canvas.getContext('2d');
      const target = opts.highlight === false ? null : anim.target;
      // Standbilder: aus dem Zwischenspeicher, wenn schon einmal gezeichnet
      const key = `${GENDER}|${w}x${hgt}|${staticFrame}|${target ? 1 : 0}|${view.yaw}|${view.pitch}`;
      if (!live) {
        const hit = thumbCache.get(anim)?.get(key);
        if (hit) { ctx.clearRect(0, 0, w, hgt); ctx.drawImage(hit, 0, 0); dirty = false; return; }
      }
      // Bevorzugt: animiertes Körpernetz. Solange es entsteht: einfache Figur als Platzhalter.
      let src = null, upgraded = false;
      if (ensureMesh(GENDER, restModel())) {
        if (!view.box) view.box = boxFor(baseAnim);
        const model = build3D(basePose, baseAnim);
        model.joints = target ? jointMarkers(model, target) : [];
        const tgt = model.swapped ? swapSides(target) : target;
        if (live) {
          // direkt in eine eigene WebGL-Zeichenfläche zeichnen (kein Kopieren pro Bild)
          if (!inst) {
            glCanvas = h('canvas', { class: 'fig3d-canvas', 'aria-hidden': 'true' });
            wrap.insertBefore(glCanvas, canvas.nextSibling);
            inst = makeRenderer(glCanvas);
          }
          if (inst && renderSkinned(view, model, tgt, GENDER, w, hgt, !!anim.base, inst)) {
            canvas.style.visibility = 'hidden';
            dirty = false;
            return;
          }
        }
        src = renderSkinned(view, model, tgt, GENDER, w, hgt, !!anim.base);
        upgraded = !!src;
      }
      if (!src) {
        if (!fig.box2) fig.box2 = boxFor(anim);
        const model = build3D(pose, anim);
        renderScene(g, { ...view, box: fig.box2 }, model, target, w, hgt);
        src = g.canvas;
        waiting.add(fig);
      }
      ctx.clearRect(0, 0, w, hgt);
      ctx.drawImage(src, 0, src.height - hgt, w, hgt, 0, 0, w, hgt);
      if (!live && upgraded) {
        const copy = document.createElement('canvas');
        copy.width = w; copy.height = hgt;
        copy.getContext('2d').drawImage(canvas, 0, 0);
        if (!thumbCache.has(anim)) thumbCache.set(anim, new Map());
        thumbCache.get(anim).set(key, copy);
      }
      dirty = false;
    },
    play() { fig.playing = animate; active.add(fig); kick(); return fig; },
    refresh() { dirty = true; if (fig.playing || interactive) { active.add(fig); kick(); } else { queue.push(fig); runQueue(); } },
    stop() { fig.playing = false; dirty = true; },
    update() {},
  };

  if (interactive) {
    let drag = null;
    wrap.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; active.add(fig); kick(); drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch }; wrap.setPointerCapture(e.pointerId); wrap.classList.add('touched'); auto = false; autoBtn.classList.remove('on'); });
    wrap.addEventListener('pointermove', (e) => {
      if (!drag) return;
      view.yaw = drag.yaw - (e.clientX - drag.x) * 0.6;
      view.pitch = Math.max(-12, Math.min(80, drag.pitch + (e.clientY - drag.y) * 0.4));
      dirty = true; active.add(fig); kick();
    });
    const end = () => { drag = null; };
    wrap.addEventListener('pointerup', end);
    wrap.addEventListener('pointercancel', end);
    const autoBtn = h('button', { class: 'fig3d-btn', 'aria-label': 'Automatisch drehen', onclick: () => { auto = !auto; autoBtn.classList.toggle('on', auto); wrap.classList.add('touched'); active.add(fig); kick(); } }, '360°');
    const resetBtn = h('button', { class: 'fig3d-btn', 'aria-label': 'Ansicht zurücksetzen', onclick: () => { auto = false; autoBtn.classList.remove('on'); view.yaw = home.yaw; view.pitch = home.pitch; dirty = true; active.add(fig); kick(); } }, '⟲');
    wrap.append(h('div', { class: 'fig3d-tools' }, [resetBtn, autoBtn]), h('span', { class: 'fig3d-hint' }, 'Zum Drehen ziehen'));
  }

  if (animate) fig.playing = true;
  if (!animate && !interactive) lazyRender(fig); // Standbild: erst zeichnen, wenn sichtbar
  else {
    if (liveIO) { wrap.__fig = fig; liveIO.observe(wrap); }
    active.add(fig); kick();
  }
  return fig;
}

// ==================== Standbilder: verzögert und gestaffelt zeichnen ====================
const thumbCache = new WeakMap(); // anim → Map(Schlüssel → Bild)
// Figuren, die noch mit dem Platzhalter gezeichnet wurden: neu zeichnen, sobald das Netz fertig ist
const waiting = new Set();
onMeshReady(() => {
  for (const f of waiting) {
    if (!f.wrap.isConnected) continue;
    f.refresh();
  }
  waiting.clear();
});
const queue = [];
let qRaf = 0;
function runQueue() {
  if (qRaf) return;
  qRaf = requestAnimationFrame(function step() {
    const t = performance.now();
    while (queue.length && performance.now() - t < 12) {
      const f = queue.shift();
      if (f.wrap.isConnected) f.tick(performance.now());
    }
    qRaf = queue.length ? requestAnimationFrame(step) : 0;
  });
}
const io = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      if (e.target.__fig) { queue.push(e.target.__fig); runQueue(); }
    }
  }, { rootMargin: '250px 0px' })
  : null;
const liveIO = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      const f = e.target.__fig;
      if (!f) continue;
      f.visible = e.isIntersecting;
      if (f.visible) { active.add(f); kick(); }
    }
  })
  : null;

function lazyRender(fig) {
  if (io) { fig.wrap.__fig = fig; io.observe(fig.wrap); }
  else { queue.push(fig); runQueue(); }
}

// Nach Wechsel der Figur alle Bildausschnitte neu berechnen
export function resetFigureCache() { /* boxCache prüft das Geschlecht selbst */ }
