// Realistisches Körpermodell (MakeHuman, CC0) laden und an das eigene Skelett anpassen.
//
// Die Datei models/body-<g>.bin (erzeugt mit tools/mh_build.py) enthält das Netz im MakeHuman-Raum
// (cm, Blick nach +z), Texturkoordinaten, Knochengewichte für unsere 13 Knochen und Landmarken der
// MakeHuman-Gelenke. Hier wird es einmalig in die Ruhepose des eigenen Skeletts gebracht:
// je Knochen Drehung + Längenskalierung (Hände, Füße, Kopf nur gleichmäßig), weich über die Gewichte.
// Dazu kommen: Normalen, Muskelzuordnung (für die Markierungen) und Kleidungsmaske (Shorts / Top).

import { buildPrims } from './body3d.js';

const BONES = ['tL', 'tU', 'head', 'uaN', 'faN', 'uaF', 'faF', 'thN', 'shN', 'ftN', 'thF', 'shF', 'ftF', 'hdN', 'hdF'];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dist = (a, b) => len(sub(a, b));

function frameFrom(o, b, anRef) {
  let u = sub(b, o);
  u = len(u) > 1e-4 ? norm(u) : [0, 1, 0];
  let an = sub(anRef, mul(u, dot(anRef, u)));
  if (len(an) < 1e-3) an = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 0, 1]);
  an = norm(an);
  return { o, x: cross(u, an), y: u, z: an };
}
// Vorderseite wie in der Ruhepose (Seitenansicht): senkrecht zur Projektion in die Sagittalebene
const limbAn = (u) => norm([-u[1], u[0], 0.0001]);
const torsoAn = (u) => norm([u[1], -u[0], 0.0001]);

// MakeHuman-Raum (Blick +z, rechte Körperseite = −x) → eigener Raum der Ruhepose (Blick +x, N-Seite = +z)
const toOwn = (p) => [p[2], p[1], -p[0]];

// MakeHuman-Knochenrahmen nach denselben Regeln wie boneFrames() im Ruhe-Skelett
function mhFrames(L) {
  const P = Object.fromEntries(Object.entries(L).map(([k, v]) => [k, toOwn(v)]));
  const mid = mul(add(P.hip, P.sc), 0.5);
  const tAn = torsoAn(norm(sub(P.sc, P.hip)));
  const fr = {
    tL: frameFrom(P.hip, mid, tAn),
    tU: frameFrom(mid, P.sc, tAn),
    head: frameFrom(P.sc, P.head, tAn),
  };
  for (const s of ['N', 'F']) {
    const lim = (a, b) => frameFrom(P[a], P[b], limbAn(norm(sub(P[b], P[a]))));
    fr['ua' + s] = lim('so' + s, 'el' + s);
    fr['fa' + s] = lim('el' + s, 'wr' + s);
    fr['th' + s] = lim('hip' + s, 'kn' + s);
    fr['sh' + s] = lim('kn' + s, 'an' + s);
    fr['ft' + s] = frameFrom(P['an' + s], P['to' + s], mul(norm(sub(P['kn' + s], P['an' + s])), 1));
  }
  return { P, fr, mid };
}

// ---------- Binärdatei lesen ----------
function parse(buf) {
  const dv = new DataView(buf);
  const n = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n)));
  const base = 8 + n;
  const T = { float32: Float32Array, uint8: Uint8Array, uint16: Uint16Array, uint32: Uint32Array };
  for (const L of meta.layers) {
    for (const [k, [off, count, type]] of Object.entries(L.arrays)) L[k] = new T[type](buf, base + off, count);
  }
  return meta;
}

// ---------- Anpassen an das eigene Skelett ----------
function fitLayer(L, mh, rest, dims, G) {
  const nv = L.pos.length / 3;
  const out = new Float32Array(nv * 3);
  // je Knochen: lokale Koordinaten im MH-Rahmen → skaliert → eigener Ruhe-Rahmen
  const T = BONES.map((b) => {
    if (!mh.fr[b]) return null; // Handknochen: erst nach dem Anpassen vergeben (reweightHands)
    const m = mh.fr[b], r = rest[b];
    const Lmh = dims.mhLen[b], Lown = dims.ownLen[b];
    return { m, r, Lmh, Lown, kind: dims.kind[b], lat: dims.lat[b] || G };
  });
  const P = [0, 0, 0];
  for (let v = 0; v < nv; v++) {
    const p = toOwn([L.pos[v * 3], L.pos[v * 3 + 1], L.pos[v * 3 + 2]]);
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      const w = L.bw[v * 4 + k] / 255;
      if (w <= 0) continue;
      const t = T[L.bi[v * 4 + k]];
      const d = sub(p, t.m.o);
      const lx = dot(d, t.m.x), ly = dot(d, t.m.y), lz = dot(d, t.m.z);
      let ny;
      if (t.kind === 'rigid') ny = ly * G;
      else if (ly < 0) ny = ly * G; // über dem Gelenk (z. B. Schulterkappe): nicht strecken
      else if (ly <= t.Lmh) ny = ly * (t.Lown / t.Lmh);
      else ny = t.Lown + (ly - t.Lmh) * G; // jenseits des Gelenks (Hand): nicht strecken
      const nx = lx * t.lat, nz = lz * G;
      P[0] = t.r.o[0] + t.r.x[0] * nx + t.r.y[0] * ny + t.r.z[0] * nz;
      P[1] = t.r.o[1] + t.r.x[1] * nx + t.r.y[1] * ny + t.r.z[1] * nz;
      P[2] = t.r.o[2] + t.r.x[2] * nx + t.r.y[2] * ny + t.r.z[2] * nz;
      x += P[0] * w; y += P[1] * w; z += P[2] * w;
    }
    out[v * 3] = x; out[v * 3 + 1] = y; out[v * 3 + 2] = z;
  }
  return out;
}

function normals(P, I, nid) {
  const nu = nid.reduce((a, b) => Math.max(a, b), 0) + 1;
  const acc = new Float32Array(nu * 3);
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2];
    const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
    const e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const n = cross(e1, e2);
    for (const q of [a, b, c]) { const j = nid[q] * 3; acc[j] += n[0]; acc[j + 1] += n[1]; acc[j + 2] += n[2]; }
  }
  const N = new Float32Array(P.length);
  for (let v = 0; v < nid.length; v++) {
    const j = nid[v] * 3;
    const l = Math.hypot(acc[j], acc[j + 1], acc[j + 2]) || 1;
    N[v * 3] = acc[j] / l; N[v * 3 + 1] = acc[j + 1] / l; N[v * 3 + 2] = acc[j + 2] / l;
  }
  return N;
}

// Abstand Punkt – Round Cone (wie in meshgen.js)
function sdRC(x, y, z, P) {
  const ba = sub(P.b, P.a), l2 = dot(ba, ba);
  const pa = [x - P.a[0], y - P.a[1], z - P.a[2]];
  if (l2 < 1e-6) return len(pa) - Math.max(P.r1, P.r2);
  const rr = P.r1 - P.r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  const yy = dot(pa, ba), zz = yy - l2;
  const xv = sub(mul(pa, l2), mul(ba, yy));
  const x2 = dot(xv, xv), y2 = yy * yy * l2, z2 = zz * zz * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - P.r2;
  if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - P.r1;
  return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - P.r1;
}

// Muskelzuordnung: nächstgelegener Muskelbauch des (unsichtbaren) Muskelmodells
function muscles(P, N, restModel, gender) {
  const { prims } = buildPrims(restModel, null, gender, { mesh: true });
  const mp = prims.filter((p) => p.mus && !p.neg);
  const musKeys = [...new Set(mp.map((p) => p.mus + '|' + (p.side || '')))];
  const key = Object.fromEntries(musKeys.map((k, i) => [k, i]));
  const all = prims.filter((p) => !p.neg);
  const nv = P.length / 3;
  const MUS = new Float32Array(nv).fill(-1), MUSW = new Float32Array(nv);
  for (const p of all) { p.c = mul(add(p.a, p.b), 0.5); p.R = dist(p.a, p.b) / 2 + Math.max(p.r1, p.r2); }
  for (let v = 0; v < nv; v++) {
    // etwas nach innen versetzt abfragen: dort liegen die Muskelbäuche des Modells
    const x = P[v * 3] - N[v * 3] * 1.2, y = P[v * 3 + 1] - N[v * 3 + 1] * 1.2, z = P[v * 3 + 2] - N[v * 3 + 2] * 1.2;
    let best = 1e9, bestM = null, bestAny = 1e9;
    for (const p of all) {
      const dc = Math.hypot(x - p.c[0], y - p.c[1], z - p.c[2]) - p.R;
      if (dc > Math.min(best, bestAny + 2.5) || dc > 6) continue;
      const d = sdRC(x, y, z, p);
      if (d < bestAny) bestAny = d;
      if (p.mus && d < best) { best = d; bestM = p; }
    }
    if (bestM && best < bestAny + 2.0 && best < 3.5) {
      MUS[v] = key[bestM.mus + '|' + (bestM.side || '')];
      MUSW[v] = Math.min(1, Math.max(0, 1 - (best - bestAny) / 2.0)) * Math.min(1, Math.max(0, (3.5 - best) / 2));
    }
  }
  return { MUS, MUSW, musKeys };
}

// Kleidung: vorzeichenbehafteter Abstand zum Rand der Shorts (und beim Sport-Top), > 0 = Stoff
// Unterarm-Gewicht jenseits des Handgelenks an den Handknochen übergeben (weicher Übergang am Gelenk)
function reweightHands(L, P, rest, ownLen) {
  const BI = new Uint8Array(L.BI), BW = new Uint8Array(L.BW);
  const nv = P.length / 3;
  for (const s of ['N', 'F']) {
    const fa = BONES.indexOf('fa' + s), hd = BONES.indexOf('hd' + s);
    const r = rest['fa' + s], Lf = ownLen['fa' + s];
    for (let v = 0; v < nv; v++) {
      let k = -1;
      for (let j = 0; j < 4; j++) if (BI[v * 4 + j] === fa && BW[v * 4 + j] > 0) k = j;
      if (k < 0) continue;
      const ly = (P[v * 3] - r.o[0]) * r.y[0] + (P[v * 3 + 1] - r.o[1]) * r.y[1] + (P[v * 3 + 2] - r.o[2]) * r.y[2];
      let t = Math.min(1, Math.max(0, (ly - (Lf - 2.5)) / 4));
      t = t * t * (3 - 2 * t);
      if (t <= 0) continue;
      const w = BW[v * 4 + k];
      let free = -1;
      for (let j = 0; j < 4; j++) if (BW[v * 4 + j] === 0) { free = j; break; }
      if (t >= 1 || free < 0) { if (t >= 0.5) BI[v * 4 + k] = hd; continue; }
      const wh = Math.round(w * t);
      BW[v * 4 + k] = w - wh; BI[v * 4 + free] = hd; BW[v * 4 + free] = wh;
    }
  }
  L.BI = BI; L.BW = BW;
}

function clothMask(P, L, J, rest, female) {
  const nv = P.length / 3;
  const C = new Float32Array(nv);
  const tu = norm(sub(J.sc, J.hip));
  const along = (p) => dot(sub(p, J.hip), tu);
  const legs = ['N', 'F'].map((s) => ({ s, h: J['hip' + s], u: norm(sub(J['kn' + s], J['hip' + s])), Lt: dist(J['kn' + s], J['hip' + s]) }));
  const iTh = { N: BONES.indexOf('thN'), F: BONES.indexOf('thF') }, iSh = { N: BONES.indexOf('shN'), F: BONES.indexOf('shF') }, iFt = { N: BONES.indexOf('ftN'), F: BONES.indexOf('ftF') };
  const iArm = ['uaN', 'faN', 'uaF', 'faF', 'hdN', 'hdF'].map((b) => BONES.indexOf(b));
  const waist = female ? 9.5 : 8.5;
  for (let v = 0; v < nv; v++) {
    const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    let legW = { N: 0, F: 0 }, armW = 0;
    for (let k = 0; k < 4; k++) {
      const b = L.BI[v * 4 + k], w = L.BW[v * 4 + k] / 255;
      for (const s of ['N', 'F']) if (b === iTh[s] || b === iSh[s] || b === iFt[s]) legW[s] += w;
      if (iArm.includes(b)) armW += w;
    }
    const a = along(p);
    // Shorts: unterhalb der Taille und oberhalb der Beinabschlüsse (≈ 40 % des Oberschenkels)
    let s1 = waist - a;
    const side = legW.N >= legW.F ? 'N' : 'F';
    const lg = legs.find((q) => q.s === side);
    const lw = Math.max(legW.N, legW.F);
    const t = dot(sub(p, lg.h), lg.u);
    const s2 = lw > 0.2 ? (lg.Lt * (female ? 0.3 : 0.42) - t) : 99;
    let sd = Math.min(s1, s2, (0.3 - armW) * 12); // Arme/Hände nie Stoff
    if (female) { // Sport-Top: Band vom Unterbrustbereich bis unter die Achsel, Arme frei
      const top = Math.min(a - (50 * 0.62), 50 * 0.9 - a);
      sd = Math.max(sd, Math.min(top, (0.35 - armW) * 12));
    }
    C[v] = sd;
  }
  return C;
}

// Umgebungsschatten grob über die Krümmung (Mulden etwas dunkler)
function cavity(P, N, I, nid) {
  const nu = nid.reduce((a, b) => Math.max(a, b), 0) + 1;
  const sum = new Float32Array(nu * 3), cnt = new Float32Array(nu), pos = new Float32Array(nu * 3), nrm = new Float32Array(nu * 3);
  for (let v = 0; v < nid.length; v++) { const j = nid[v]; for (let d = 0; d < 3; d++) { pos[j * 3 + d] = P[v * 3 + d]; nrm[j * 3 + d] = N[v * 3 + d]; } }
  for (let i = 0; i < I.length; i += 3) {
    const t = [nid[I[i]], nid[I[i + 1]], nid[I[i + 2]]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (a !== b) { for (let d = 0; d < 3; d++) sum[t[a] * 3 + d] += pos[t[b] * 3 + d]; cnt[t[a]]++; }
  }
  const ao = new Float32Array(nid.length);
  for (let v = 0; v < nid.length; v++) {
    const j = nid[v];
    if (!cnt[j]) { ao[v] = 1; continue; }
    const c = [sum[j * 3] / cnt[j] - pos[j * 3], sum[j * 3 + 1] / cnt[j] - pos[j * 3 + 1], sum[j * 3 + 2] / cnt[j] - pos[j * 3 + 2]];
    const conc = dot(c, [nrm[j * 3], nrm[j * 3 + 1], nrm[j * 3 + 2]]); // > 0: Mulde
    ao[v] = Math.min(1, Math.max(0.55, 1 - conc * 0.9));
  }
  return ao;
}

// Lädt und passt an. restModel: Ruhe-Skelett (build3D der Ruhepose), rest: boneFrames(restModel), dims: Körpermaße
export async function loadHuman(gender, restModel, rest, B) {
  const url = new URL(`../models/body-${gender}.bin`, import.meta.url);
  const res = await fetch(url);
  if (!res.ok) throw new Error('Modell nicht gefunden');
  const meta = parse(await res.arrayBuffer());
  const mh = mhFrames(meta.landmarks);
  const J = restModel.J;
  const ownMid = rest.tU.o;
  const G = dist(J.sc, J.hip) / dist(mh.P.sc, mh.P.hip);
  const mhLen = {
    tL: dist(mh.P.hip, mh.mid), tU: dist(mh.mid, mh.P.sc),
  };
  const ownLen = { tL: dist(J.hip, ownMid), tU: dist(ownMid, J.sc) };
  const kind = { head: 'rigid', ftN: 'rigid', ftF: 'rigid' };
  for (const s of ['N', 'F']) {
    for (const [b, a, c] of [['ua', 'so', 'el'], ['fa', 'el', 'wr'], ['th', 'hip', 'kn'], ['sh', 'kn', 'an']]) {
      mhLen[b + s] = dist(mh.P[a + s], mh.P[c + s]);
      ownLen[b + s] = dist(J[a + s], J[c + s]);
    }
  }
  const lat = {
    tL: dist(J.hipN, J.hipF) / dist(mh.P.hipN, mh.P.hipF),
    tU: dist(J.soN, J.soF) / dist(mh.P.soN, mh.P.soF),
  };
  const dims = { mhLen, ownLen, kind, lat };
  const layers = meta.layers.map((L) => {
    const P = fitLayer(L, mh, rest, dims, G);
    const N = normals(P, L.idx, L.nid);
    const out = { name: L.name, tex: L.tex, P, N, UV: L.uv, BI: L.bi, BW: L.bw, I: L.idx, nid: L.nid };
    reweightHands(out, P, rest, ownLen);
    return out;
  });
  const skin = layers.find((l) => l.name === 'skin');
  const { MUS, MUSW, musKeys } = muscles(skin.P, skin.N, restModel, gender);
  skin.MUS = MUS; skin.MUSW = MUSW;
  skin.CLOTH = clothMask(skin.P, skin, J, rest, gender === 'f');
  skin.AO = cavity(skin.P, skin.N, skin.I, skin.nid);
  return { human: true, layers, musKeys, rest, base: new URL('../models/', import.meta.url).href };
}
