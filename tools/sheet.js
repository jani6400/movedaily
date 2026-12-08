// Entwicklungs-Helfer: Kontaktbogen – mehrere Übungen × alle Phasen × Blickwinkel in einem Bild.
// Nutzung: const s = await import('/tools/sheet.js'); await s.sheet('name', ['clamshell', 'superman'], { yaws: [null, 90] });
// (yaw null = Standardansicht der Übung). Speichert über den lokalen Speicher-Server wie snap.js.
import { BY_ID } from '../js/exercises.js';

export async function sheet(name, ids, { yaws = [null], g = 'm', w = 300, h = 220, pitch } = {}) {
  const { snap } = await import('./snap.js');
  const cells = [];
  for (const id of ids) {
    const n = BY_ID[id].anim.frames.length;
    for (let f = 0; f < n; f++) for (const yaw of yaws) cells.push({ id, f, yaw });
  }
  const cols = Math.min(cells.length, Math.max(...ids.map((id) => BY_ID[id].anim.frames.length)) * yaws.length);
  const rows = Math.ceil(cells.length / cols);
  const out = document.createElement('canvas');
  out.width = cols * w; out.height = rows * (h + 18);
  const x = out.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height);
  x.font = '13px sans-serif';
  let i = 0, last = null;
  for (const c of cells) {
    if (last && c.id !== last) i = Math.ceil(i / cols) * cols; // jede Übung in neuer Zeile
    last = c.id;
    const url = await snap(c.id, { g, w, h, frame: c.f, yaw: c.yaw ?? undefined, pitch });
    const img = new Image();
    await new Promise((r) => { img.onload = r; img.src = url; });
    const gx = (i % cols) * w, gy = Math.floor(i / cols) * (h + 18);
    if (gy + h + 18 > out.height) { const t = document.createElement('canvas'); t.width = out.width; t.height = gy + h + 18; t.getContext('2d').drawImage(out, 0, 0); out.height = t.height; x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height); x.drawImage(t, 0, 0); x.font = '13px sans-serif'; }
    x.drawImage(img, gx, gy, w, h);
    x.fillStyle = '#000';
    x.fillText(`${c.id} f${c.f}${c.yaw != null ? ' yaw ' + c.yaw : ''}`, gx + 4, gy + h + 13);
    i++;
  }
  const r = await fetch('http://127.0.0.1:5174/save?name=' + name, { method: 'POST', body: out.toDataURL('image/jpeg', 0.88) });
  return r.status;
}
