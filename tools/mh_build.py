# Baut die realistischen Körpermodelle (Mann/Frau) aus MakeHuman-Assets (alle CC0).
#
# Quelle: MakeHuman-Grundnetz, Skelett, Gewichte und Formvorlagen (github.com/makehumancommunity/makehuman,
# makehuman/data) sowie das Paket "MakeHuman system assets" (static.makehumancommunity.org) für Haut,
# Haare, Augen, Brauen und Wimpern. Alle diese Assets sind als CC0 1.0 freigegeben.
#
# Nutzung: python tools/mh_build.py <assets-ordner>
#   <assets-ordner>/core: base.obj, default.mhskel, default_weights.mhw, targets/*.target
#   <assets-ordner>/sys:  skins/…, hair/…, eyes/…, eyebrows/…, eyelashes/…
# Ausgabe: models/body-m.bin, models/body-f.bin und Texturen (WebP) in models/
#
# Das Netz bleibt im MakeHuman-Raum (cm). Die App passt es beim Laden an das eigene Skelett an
# (Knochen-Landmarken stehen im Kopf der Datei).

import sys, os, json, struct
import numpy as np
from PIL import Image

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'models')
os.makedirs(OUT, exist_ok=True)
CM = 10.0  # MakeHuman-Einheit: Dezimeter

BONES = ['tL', 'tU', 'head', 'uaN', 'faN', 'uaF', 'faF', 'thN', 'shN', 'ftN', 'thF', 'shF', 'ftF']
BI = {b: i for i, b in enumerate(BONES)}


def read_obj(path):
    V, VT, F, groups = [], [], [], []
    g = None
    for line in open(path, encoding='utf-8', errors='ignore'):
        if line.startswith('v '):
            V.append([float(x) for x in line.split()[1:4]])
        elif line.startswith('vt '):
            VT.append([float(x) for x in line.split()[1:3]])
        elif line.startswith('g '):
            g = line.split(None, 1)[1].strip()
        elif line.startswith('f '):
            idx = []
            for t in line.split()[1:]:
                p = t.split('/')
                idx.append((int(p[0]) - 1, int(p[1]) - 1 if len(p) > 1 and p[1] else -1))
            F.append(idx)
            groups.append(g)
    return np.array(V), np.array(VT) if VT else np.zeros((0, 2)), F, groups


def read_target(path):
    out = []
    for line in open(path):
        if not line.strip() or line.startswith('#'):
            continue
        p = line.split()
        out.append((int(p[0]), float(p[1]), float(p[2]), float(p[3])))
    return out


def apply_targets(V, spec):
    V = V.copy()
    for name, w in spec:
        if w == 0:
            continue
        p = os.path.join(SRC, 'core', 'targets', name + '.target')
        for i, dx, dy, dz in read_target(p):
            V[i] += w * np.array([dx, dy, dz])
    return V


def read_mhclo(path):
    d = {'scale': {}, 'refs': []}
    mode = None
    for line in open(path, encoding='utf-8', errors='ignore'):
        s = line.strip()
        if not s or s.startswith('#'):
            continue
        p = s.split()
        if mode == 'verts':
            if len(p) == 1 and p[0].isdigit():
                d['refs'].append(([int(p[0])], [1.0], [0, 0, 0]))
                continue
            if len(p) == 9:
                try:
                    d['refs'].append(([int(p[0]), int(p[1]), int(p[2])], [float(p[3]), float(p[4]), float(p[5])], [float(p[6]), float(p[7]), float(p[8])]))
                    continue
                except ValueError:
                    pass
            if p[0] in ('delete_verts', 'weights', 'end'):
                mode = None
        if p[0] in ('x_scale', 'y_scale', 'z_scale'):
            d['scale'][p[0][0]] = (int(p[1]), int(p[2]), float(p[3]))
        elif p[0] == 'obj_file':
            d['obj'] = p[1]
        elif p[0] == 'verts':
            mode = 'verts'
    return d


def fit_proxy(clo, V):
    sc = []
    for ax, k in enumerate('xyz'):
        if k in clo['scale']:
            a, b, den = clo['scale'][k]
            sc.append(abs(V[a][ax] - V[b][ax]) / den)
        else:
            sc.append(1.0)
    sc = np.array(sc)
    P = np.zeros((len(clo['refs']), 3))
    for i, (r, w, off) in enumerate(clo['refs']):
        P[i] = sum(V[ri] * wi for ri, wi in zip(r, w)) + np.array(off) * sc
    return P


def bone_of(name):
    """MakeHuman-Knochen → eigener Knochen. Seite: .R (rechts der Figur) = N, .L = F."""
    side = 'N' if name.endswith('.R') else 'F' if name.endswith('.L') else ''
    b = name.split('.')[0]
    if b in ('root', 'pelvis', 'spine05', 'spine04'):
        return [('tL', 1.0)]
    if b == 'spine03':
        return [('tL', 0.5), ('tU', 0.5)]
    if b in ('spine02', 'spine01', 'clavicle', 'breast'):
        return [('tU', 1.0)]
    if b == 'shoulder01':
        return [('tU', 0.6), ('ua' + side, 0.4)]
    if b.startswith('upperarm'):
        return [('ua' + side, 1.0)]
    if b.startswith('lowerarm') or b in ('wrist',) or b.startswith('metacarpal') or b.startswith('finger'):
        return [('fa' + side, 1.0)]
    if b.startswith('upperleg'):
        return [('th' + side, 1.0)]
    if b.startswith('lowerleg'):
        return [('sh' + side, 1.0)]
    if b == 'foot' or b.startswith('toe'):
        return [('ft' + side, 1.0)]
    return [('head', 1.0)]  # Hals, Kopf, Gesicht, Augen, Zunge …


def body_weights(nv):
    w = json.load(open(os.path.join(SRC, 'core', 'default_weights.mhw')))['weights']
    W = np.zeros((nv, len(BONES)))
    for bone, lst in w.items():
        for tb, f in bone_of(bone):
            j = BI[tb]
            for v, x in lst:
                if v < nv:
                    W[v, j] += x * f
    s = W.sum(1)
    W[s == 0, BI['head']] = 1  # ungewichtete Hilfspunkte (z. B. Augen): Kopf
    return W / W.sum(1, keepdims=True)


def top4(W):
    idx = np.argsort(-W, axis=1)[:, :4]
    ww = np.take_along_axis(W, idx, 1)
    ww = ww / np.maximum(ww.sum(1, keepdims=True), 1e-9)
    q = np.round(ww * 255).astype(np.int32)
    q[:, 0] += 255 - q.sum(1)  # Summe exakt 255
    return idx.astype(np.uint8), q.clip(0, 255).astype(np.uint8)


def layer(P, UV, faces, W, name):
    """Eckpunkte je (Position, UV) eindeutig machen, Vierecke in Dreiecke teilen."""
    key = {}
    pos, uv, vid, tri = [], [], [], []
    def vx(v, t):
        k = (v, t)
        if k not in key:
            key[k] = len(pos)
            pos.append(P[v]); uv.append(UV[t] if t >= 0 else (0, 0)); vid.append(v)
        return key[k]
    for f in faces:
        ids = [vx(v, t) for v, t in f]
        for i in range(1, len(ids) - 1):
            tri.append((ids[0], ids[i], ids[i + 1]))
    pos = np.array(pos) * CM
    vid = np.array(vid)
    bi, bw = top4(W[vid])
    _, inv = np.unique(vid, return_inverse=True)  # gemeinsame Normalen an UV-Nähten
    return {'name': name, 'pos': pos.astype(np.float32), 'uv': np.array(uv, dtype=np.float32), 'bi': bi, 'bw': bw,
            'nid': inv.astype(np.uint16 if inv.max() < 65536 else np.uint32), 'idx': np.array(tri, dtype=np.uint16 if len(pos) < 65536 else np.uint32).ravel()}


def proxy_layer(folder, name, Vt, Wbody):
    clo_path = [os.path.join(folder, f) for f in os.listdir(folder) if f.endswith('.mhclo')][0]
    clo = read_mhclo(clo_path)
    PV, PUV, PF, _ = read_obj(os.path.join(folder, clo['obj']))
    P = fit_proxy(clo, Vt)
    W = np.zeros((len(P), len(BONES)))
    for i, (r, w, _) in enumerate(clo['refs']):
        for ri, wi in zip(r, w):
            W[i] += Wbody[ri] * wi
    W = np.abs(W); W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    return layer(P, PUV, PF, W, name)


def bleed(im):
    """Farbe in durchsichtige Bereiche ausdehnen, sonst entstehen Säume (Mipmaps, Filter).
    Vormultipliert weichzeichnen: Farbe·Deckung und Deckung getrennt, dann teilen – so mischt sich kein Schwarz hinein."""
    from PIL import ImageFilter
    a = np.asarray(im).astype(np.float32) / 255
    rgb, al = a[..., :3], (a[..., 3:] > 0.5).astype(np.float32)
    col = rgb.copy()
    known = al[..., 0] > 0
    for r in (1, 2, 4, 8, 16, 32, 64):
        pm = np.concatenate([col * known[..., None], known[..., None].astype(np.float32)], -1)
        B = np.asarray(Image.fromarray((pm * 255).round().astype(np.uint8), 'RGBA').filter(ImageFilter.GaussianBlur(r))).astype(np.float32) / 255
        w = B[..., 3]
        new = (w > 0.15) & ~known
        col[new] = B[new, :3] / w[new, None]
        known = known | new
    col[~known] = col[known].mean(0)
    out = np.where(al > 0.5, rgb, col)
    return Image.fromarray((np.concatenate([out, a[..., 3:]], -1) * 255).round().clip(0, 255).astype(np.uint8), 'RGBA')


def bleed_islands(im, uv_faces):
    """Hauttextur: Hintergrund zwischen den UV-Inseln mit der Farbe der Ränder füllen (keine hellen Nähte).
    Die Inseln werden exakt aus den Texturkoordinaten des Netzes gezeichnet."""
    from PIL import ImageDraw, ImageFilter
    W, H = im.size
    m = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(m)
    for poly in uv_faces:
        d.polygon([(u * W, (1 - v) * H) for u, v in poly], fill=255)
    # Randpixel der Quelltextur haben oft einen Saum: ein paar Pixel nach innen abtragen und neu auffüllen
    m = m.filter(ImageFilter.MinFilter(max(3, (W // 1024) * 2 + 1)))
    rgba = np.concatenate([np.asarray(im.convert('RGB')), np.asarray(m)[..., None]], -1)
    return bleed(Image.fromarray(rgba, 'RGBA')).convert('RGB')


def blond(im, light=1.0):
    """Haarfarbe auf Blond umfärben: Helligkeit behalten (Strähnen), Farbton auf einen Blondverlauf legen."""
    a = np.asarray(im.convert('RGBA')).astype(np.float32) / 255
    lum = a[..., :3] @ np.array([0.299, 0.587, 0.114], np.float32)
    vis = a[..., 3] > 0.3
    lo, hi = np.percentile(lum[vis], 3), np.percentile(lum[vis], 97)
    t = np.clip((lum - lo) / max(hi - lo, 1e-3), 0, 1)[..., None]
    dark = np.array([0.42, 0.30, 0.16], np.float32) * light
    bright = np.array([0.96, 0.85, 0.60], np.float32) * min(1, light * 1.05)
    rgb = dark + (bright - dark) * t ** 0.8
    return Image.fromarray((np.concatenate([rgb, a[..., 3:]], -1) * 255).clip(0, 255).astype(np.uint8), 'RGBA')


def texture(src, dst, size, alpha=False, q=82, islands=None, fx=None):
    im = Image.open(src)
    if fx:
        im = fx(im)
    if islands is not None:
        im = bleed_islands(im, islands)
    if alpha:
        im = bleed(im.convert('RGBA'))
    im = im.convert('RGBA' if alpha else 'RGB').resize((size, size), Image.LANCZOS)
    im.save(os.path.join(OUT, dst), 'WEBP', quality=q, method=6)
    return dst


def joints(Vt):
    sk = json.load(open(os.path.join(SRC, 'core', 'default.mhskel')))
    J = {k: Vt[v].mean(0) * CM for k, v in sk['joints'].items()}
    bones = sk['bones']
    head = lambda b: J[bones[b]['head']]
    tail = lambda b: J[bones[b]['tail']]
    L = {}
    for s, mh in (('N', 'R'), ('F', 'L')):
        L['hip' + s] = head('upperleg01.' + mh)
        L['kn' + s] = head('lowerleg01.' + mh)
        L['an' + s] = head('foot.' + mh)
        L['to' + s] = head('toe3-1.' + mh)
        L['so' + s] = head('upperarm01.' + mh)
        L['el' + s] = head('lowerarm01.' + mh)
        L['wr' + s] = head('wrist.' + mh)
    L['hip'] = (L['hipN'] + L['hipF']) / 2
    L['sc'] = (L['soN'] + L['soF']) / 2
    L['head'] = head('head')
    L['neck'] = head('neck01')
    return {k: [round(float(x), 3) for x in v] for k, v in L.items()}


def write_bin(path, meta, layers):
    blobs, off = [], 0
    meta['layers'] = []
    for L in layers:
        ent = {k: L[k] for k in L if not isinstance(L[k], np.ndarray)}
        ent['arrays'] = {}
        for k in ('pos', 'uv', 'bi', 'bw', 'nid', 'idx'):
            a = np.ascontiguousarray(L[k])
            pad = (-off) % 4
            if pad:
                blobs.append(b'\0' * pad); off += pad
            ent['arrays'][k] = [off, a.size, str(a.dtype)]
            blobs.append(a.tobytes()); off += a.nbytes
        meta['layers'].append(ent)
    js = json.dumps(meta, separators=(',', ':')).encode()
    js += b' ' * ((-len(js)) % 4)
    with open(path, 'wb') as f:
        f.write(b'MDB1' + struct.pack('<I', len(js)) + js)
        for b in blobs:
            f.write(b)


def build(g):
    V, VT, F, groups = read_obj(os.path.join(SRC, 'core', 'base.obj'))
    male = g == 'm'
    gn = 'male' if male else 'female'
    # Neutrales, „allgemeines“ Gesicht: Mischung der Herkunftsvorlagen
    race = {'caucasian': 0.6, 'african': 0.2, 'asian': 0.2}
    mus, wei = (1.15, 0.26) if male else (0.9, 0.32)  # Muskeln / Körperfett (0.5 = Durchschnitt, 1 = MakeHuman-Maximum; darüber leicht verstärkt)
    mx, av = (mus - 0.5) * 2, 1 - (mus - 0.5) * 2
    mn, aw = (0.5 - wei) * 2, 1 - (0.5 - wei) * 2
    spec = [(f'{r}-{gn}-young', w) for r, w in race.items()]
    spec += [(f'universal-{gn}-young-maxmuscle-minweight', mx * mn), (f'universal-{gn}-young-maxmuscle-averageweight', mx * aw),
             (f'universal-{gn}-young-averagemuscle-minweight', av * mn)]
    Vt = apply_targets(V, spec)
    nb = 13380  # Körper-Eckpunkte; dahinter Hilfsgeometrie
    W = body_weights(len(V))
    body_f = [f for f, gr in zip(F, groups) if gr == 'body']
    layers = [layer(Vt, VT, body_f, W, 'skin')]
    S = os.path.join(SRC, 'sys')
    layers.append(proxy_layer(os.path.join(S, 'eyes', 'high-poly'), 'eye', Vt, W))
    layers.append(proxy_layer(os.path.join(S, 'eyebrows', 'eyebrow001'), 'brow', Vt, W))
    layers.append(proxy_layer(os.path.join(S, 'eyelashes', 'eyelashes01'), 'lash', Vt, W))
    hair = 'short02' if male else 'ponytail01'
    layers.append(proxy_layer(os.path.join(S, 'hair', hair), 'hair', Vt, W))
    skin = 'young_caucasian_male/young_lightskinned_male_diffuse.png' if male else 'young_caucasian_female/young_lightskinned_female_diffuse.png'
    tex = {
        'skin': texture(os.path.join(S, 'skins', skin), f'skin-{g}.webp', 2048, q=80, islands=[[VT[t] for _, t in f] for f in body_f]),
        'eye': texture(os.path.join(S, 'eyes', 'materials', 'brown_eye.png'), 'eye.webp', 512, True),
        'brow': texture(os.path.join(S, 'eyebrows', 'eyebrow001', 'eyebrow001.png'), 'brow-m.webp' if male else 'brow.webp', 512, True,
                        fx=(lambda im: blond(im, 0.75)) if male else None),
        'lash': texture(os.path.join(S, 'eyelashes', 'eyelashes01', 'eyelashes01.png'), 'lash.webp', 512, True),
        'hair': texture(os.path.join(S, 'hair', hair, hair + '_diffuse.png'), f'hair-{g}.webp', 1024, True, 85,
                        fx=blond if male else None),  # Mann blond
    }
    for L in layers:
        L['tex'] = tex[L['name']]
    meta = {'version': 1, 'gender': g, 'units': 'cm', 'landmarks': joints(Vt), 'bones': BONES,
            'license': 'MakeHuman assets, CC0 1.0 (makehumancommunity.org)'}
    write_bin(os.path.join(OUT, f'body-{g}.bin'), meta, layers)
    print(g, [(L['name'], len(L['pos']), len(L['idx']) // 3) for L in layers], os.path.getsize(os.path.join(OUT, f'body-{g}.bin')))


for g in ('m', 'f'):
    build(g)
