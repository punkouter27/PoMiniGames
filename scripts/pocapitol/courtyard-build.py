"""PoCapitol "Courtyard" map: the FreeGaussian scan of a high-rise courtyard as game assets.

    python scripts/pocapitol/courtyard-build.py splat <gaussian_pointcloud.ply> <out.ply> [--budget 1200000] [--head N]
    python scripts/pocapitol/courtyard-build.py nav   <gaussian_pointcloud.ply> <out courtyard-nav.json> [--png out.png]
    python scripts/pocapitol/courtyard-build.py region <cameras.json> <out region.json> [--margin 3.5 --close 3.0 --mesh-ring 6.0]
    python scripts/pocapitol/courtyard-build.py all   [--src <freegaussian folder>] [--tmp <dir>]
    (all three also take --cameras <cameras.json> --margin 3.5 --close 3.0 --ring 14.0 [--mesh-ring 6.0], see "the scanned region")

`all` writes everything under src/PoMiniGames.Client/wwwroot/models/pocapitol/courtyard/ (see
scripts/pocapitol/README.md for the whole recipe, including the mesh and the packers). Plain Python 3.10+
with numpy (matplotlib for --png). The capture (`gaussian_pointcloud.ply`, ~5M gaussians, 1.2 GB) is kept
out of the repo.

The scan's frame is y down and its scale arbitrary. courtyard-frame.json says how it maps into the game:
right-handed, Y up, metres, the origin on the floor under the entrance canopy where the player starts,
+Z along the high-rise facade toward the lawn end, +X from the facade out across the courtyard. The mesh
(mesh.glb) is in the same frame as the splat, so one transform serves both (courtyard-mesh.mjs reads the
same json).

The map is limited to the scanned region: the camera path of the capture (cameras.json) in the game frame,
dilated by --margin metres, gaps closed (--close), a disc kept around the spawn. The nav grid is the tight
rectangle around it with everything outside blocked; the splat and the mesh keep the region plus --ring metres.

splat: maps every gaussian into the game frame (centres, rotations, log-scales), crops it to the region and
its ring (the sky dome and far trees are a thin shell of big translucent gaussians, kept whole, but what the
old, larger crop held beyond the ring is dropped), drops the near-invisible, the giants and the isolated specks, keeps the `--budget` most
important (opacity x footprint, weighed up on the ground where the player walks), base colour only, and
orders the rows so any leading share of the file is that share of EVERY part of the scene (the light
version is the first rows). scripts/pocabinet/ksplat.mjs then packs the PLY.

nav: the walk/collision grid (courtyard-nav.json, schema in scripts/pocapitol/README.md) from the same
gaussians: the floor is the lowest dense layer of solid gaussians in each cell, anything solid between knee
and head height blocks, a step or slope that is too steep blocks, and only what the player's spawn can reach
stays open.
"""

import base64
import json
import os
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT_DIR = os.path.join(REPO, 'src', 'PoMiniGames.Client', 'wwwroot', 'models', 'pocapitol', 'courtyard')
FRAME = os.path.join(HERE, 'courtyard-frame.json')
_REGION = json.load(open(FRAME)).get('region', {})   # the scanned-region rule (courtyard-frame.json), overridable by arguments
DEFAULT_SRC = 'G:/My Drive/VAULT/_3DGFX/REFS/myoutdoor/freegaussian'

MIN_ALPHA = 0.04      # fainter gaussians are dropped outright
MAX_SIZE = 2.0        # m: a bigger gaussian inside the crop is a floater (the far shell is exempt)
# The splat keeps the scanned region plus a ring in plan, and this height range; behind the facade glass
# (x < FACADE_X) everything is dropped. CROP is the first version's box (the whole courtyard): what it
# held beyond the ring is dropped, and only what lies outside it is the far shell (sky, distant trees).
CROP = ((-3.5, 46.0), (-3.0, 48.0), (-46.0, 46.0))          # x, y (up), z
FACADE_X = -3.5
Y_RANGE = (-3.0, 48.0)
PLAY_Y = (-3.0, 3.5)                                        # the ground the player and the field use
# What the budget keeps is weighed by opacity x footprint, then by where the splat is: the playable ground
# counts most, the high structure less, the ring beyond the region least.
PLAY_WEIGHT = 1.5
HIGH_WEIGHT = 0.6
OUTSIDE_WEIGHT = 0.15   # in the ring, beyond the region
# The far shell (outside the crop) is the sky and the distant trees: small translucent gaussians, and a few
# hundred huge opaque ones (30 to 60 m across, light blue and white) that are the sky itself. A huge one
# that is faint is a floater.
FAR_MIN_ALPHA = 0.15
FAR_BIG = 6.0         # m: above this a far gaussian must be this opaque to stay
FAR_BIG_ALPHA = 0.5
FAR_MAX_SIZE = 80.0
FAR_MAX_R = 600.0
CELL = 0.5            # m: the cells the file's order is balanced over
KEEP = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
        'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']


def frame():
    """(R, origin, scale): game = scale * R (scan - origin), R a proper rotation from the scan's y-down frame."""
    j = json.load(open(FRAME))
    th = np.radians(j['yaw_deg'])
    f = np.array([np.cos(th), np.sin(th)])
    a = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)                # scan -> (east, north, up)
    b = np.array([[-f[1], f[0], 0], [0, 0, 1], [f[0], f[1], 0]], float)    # -> (x out, up, z along)
    return b @ a, np.array(j['origin_scan'], float), float(j['scale'])


def open_ply(path):
    """The vertex table as a read-only memory map (the capture is ~1.2 GB) and its property names."""
    with open(path, 'rb') as f:
        head = b''
        while not head.endswith(b'end_header\n'):
            head += f.readline()
    lines = head.split(b'\n')
    n = int([ln for ln in lines if ln.startswith(b'element vertex')][0].split()[-1])
    props = [ln.split()[-1].decode() for ln in lines if ln.startswith(b'property')]
    return props, np.memmap(path, dtype=np.float32, mode='r', offset=len(head), shape=(n, len(props)))


def write_ply(path, props, data):
    with open(path, 'wb') as f:
        f.write(b'ply\nformat binary_little_endian 1.0\n')
        f.write(f'element vertex {len(data)}\n'.encode())
        for p in props:
            f.write(f'property float {p}\n'.encode())
        f.write(b'end_header\n')
        f.write(np.ascontiguousarray(data, dtype=np.float32).tobytes())


def quat_of(m):
    """A rotation matrix as a quaternion (w, x, y, z)."""
    w = np.sqrt(max(0.0, 1 + m[0, 0] + m[1, 1] + m[2, 2])) / 2
    if w > 1e-6:
        return np.array([w, (m[2, 1] - m[1, 2]) / (4 * w), (m[0, 2] - m[2, 0]) / (4 * w), (m[1, 0] - m[0, 1]) / (4 * w)])
    i = int(np.argmax(np.diag(m)))
    j, k = (i + 1) % 3, (i + 2) % 3
    s = np.sqrt(max(1e-12, 1 + m[i, i] - m[j, j] - m[k, k])) * 2
    q = np.zeros(4)
    q[0] = (m[k, j] - m[j, k]) / s
    q[1 + i] = s / 4
    q[1 + j] = (m[j, i] + m[i, j]) / s
    q[1 + k] = (m[k, i] + m[i, k]) / s
    return q


def quat_mul(a, b):
    """Hamilton product, (w, x, y, z), `a` one quaternion and `b` a row each."""
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b.T
    return np.stack([
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
    ], 1)


def load_game(path):
    """Every gaussian of the capture in the game frame: (props-free table d of KEEP columns, alpha, size)."""
    r, origin, scale = frame()
    props, raw = open_ply(path)
    ix = {p: i for i, p in enumerate(props)}
    print(f'SPLATS {len(raw)} in, {len(props)} properties')
    d = np.empty((len(raw), len(KEEP)), dtype=np.float32)
    for k, p in enumerate(KEEP):
        d[:, k] = raw[:, ix[p]]
    del raw
    kx = {p: i for i, p in enumerate(KEEP)}
    pos = ((d[:, :3].astype(np.float64) - origin) @ r.T) * scale
    d[:, :3] = pos.astype(np.float32)
    q = d[:, [kx['rot_0'], kx['rot_1'], kx['rot_2'], kx['rot_3']]].astype(np.float64)
    q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
    d[:, [kx['rot_0'], kx['rot_1'], kx['rot_2'], kx['rot_3']]] = quat_mul(quat_of(r), q).astype(np.float32)
    d[:, [kx['scale_0'], kx['scale_1'], kx['scale_2']]] += np.float32(np.log(scale))
    alpha = 1 / (1 + np.exp(-d[:, kx['opacity']].astype(np.float64)))
    size = np.exp(d[:, [kx['scale_0'], kx['scale_1'], kx['scale_2']]].astype(np.float64))
    return d, pos, alpha, size


# ---- the scanned region -----------------------------------------------------------------------------------
# The map is limited to where the capture walked: the camera path (cameras.json, in the scan's frame) taken
# into the game frame, dilated by REGION_MARGIN so the player can reach the edge of what the camera saw, and
# closed over gaps of REGION_CLOSE; a disc around the spawn keeps the entrance inside it.
REGION_MARGIN = _REGION.get('margin_m', 3.5)   # m beyond the camera path the player may walk
REGION_CLOSE = _REGION.get('close_m', 3.0)    # m: gaps this narrow between path strands are filled
MESH_RING = _REGION.get('mesh_ring_m', 6.0)       # m beyond the region that the (fallback) mesh keeps
BACKGROUND_DIST = _REGION.get('background_dist_m', 30.0)   # m beyond the region (or above BACKGROUND_Y): the distant background, kept; the gap to the ring is dropped
BACKGROUND_Y = _REGION.get('background_y_m', 25.0)
REGION_RING = _REGION.get('ring_m', 14.0)    # m beyond the region that the splat keeps (the view toward the edge)
SPAWN_DISC = _REGION.get('spawn_disc_m', 3.5)      # m: the entrance is always inside
RES = 0.5


def disc_dilate(m, r):
    """Binary dilation of a grid by a disc of radius r cells."""
    out = np.zeros_like(m)
    k = int(np.ceil(r))
    rows, cols = m.shape
    pad = np.pad(m, k)
    for i in range(-k, k + 1):
        for j in range(-k, k + 1):
            if i * i + j * j <= r * r:
                out |= pad[k + i:k + i + rows, k + j:k + j + cols]
    return out


class Region:
    """The scanned footprint on a 0.5 m grid over x -20..60, z -80..60 (game metres): .mask, .grow(m) -> mask."""
    X0, Z0, NX, NZ = -20.0, -80.0, 160, 280

    def __init__(self, cameras, margin=REGION_MARGIN, close=REGION_CLOSE):
        r, origin, scale = frame()
        cam = json.load(open(cameras))
        g = ((np.array([c['position'] for c in cam], float) - origin) @ r.T) * scale
        self.cams = g
        occ = np.zeros((self.NZ, self.NX), bool)
        ix = ((g[:, 0] - self.X0) / RES).astype(int)
        iz = ((g[:, 2] - self.Z0) / RES).astype(int)
        occ[iz, ix] = True
        m = disc_dilate(occ, margin / RES)
        m = ~disc_dilate(~disc_dilate(m, close / RES), close / RES)          # closing
        xs = self.X0 + (np.arange(self.NX) + 0.5) * RES
        zs = self.Z0 + (np.arange(self.NZ) + 0.5) * RES
        m |= (xs[None, :] ** 2 + zs[:, None] ** 2) <= SPAWN_DISC ** 2
        # fill the holes (enclosed gaps in the path's loops)
        outside = np.zeros_like(m)
        outside[0, :] = outside[-1, :] = outside[:, 0] = outside[:, -1] = True
        outside &= ~m
        while True:
            grown = disc_dilate(outside, 1.0) & ~m
            grown |= outside
            if grown.sum() == outside.sum():
                break
            outside = grown
        self.mask = ~outside
        self.margin = margin

    def grow(self, metres):
        return disc_dilate(self.mask, metres / RES)

    def inside(self, x, z, mask=None):
        mask = self.mask if mask is None else mask
        ix = np.floor((np.asarray(x) - self.X0) / RES).astype(int)
        iz = np.floor((np.asarray(z) - self.Z0) / RES).astype(int)
        ok = (ix >= 0) & (ix < self.NX) & (iz >= 0) & (iz < self.NZ)
        out = np.zeros(ok.shape, bool)
        out[ok] = mask[iz[ok], ix[ok]]
        return out

    def dump(self, path, metres):
        """The region grown by `metres` as a plan mask for courtyard-mesh.mjs (--region)."""
        m = self.grow(metres)
        with open(path, 'w') as f:
            json.dump({'x0': self.X0, 'z0': self.Z0, 'res': RES, 'nx': self.NX, 'nz': self.NZ,
                       'mask': base64.b64encode(m.astype(np.uint8).tobytes()).decode('ascii')}, f)

    def bounds(self):
        """The tight rectangle (minX, minZ, maxX, maxZ), on the 0.5 m grid."""
        zi, xi = np.nonzero(self.mask)
        return (self.X0 + xi.min() * RES, self.Z0 + zi.min() * RES, self.X0 + (xi.max() + 1) * RES, self.Z0 + (zi.max() + 1) * RES)


def opt(a, name, default):
    return float(a[a.index(name) + 1]) if name in a else default


def region_from(a, src):
    """The scanned region for a command line: --cameras (default: cameras.json next to the PLY), --margin, --close."""
    cameras = a[a.index('--cameras') + 1] if '--cameras' in a else os.path.join(os.path.dirname(os.path.abspath(src)), 'cameras.json')
    return Region(cameras, opt(a, '--margin', REGION_MARGIN), opt(a, '--close', REGION_CLOSE))


def inbox(pos, box):
    return np.all([(pos[:, a] > lo) & (pos[:, a] < hi) for a, (lo, hi) in enumerate(box)], axis=0)


def cmd_splat(a):
    src, out = a[0], a[1]
    budget = int(a[a.index('--budget') + 1]) if '--budget' in a else 1_200_000
    head = int(a[a.index('--head') + 1]) if '--head' in a else None
    region = region_from(a, src)
    ring = region.grow(opt(a, '--ring', REGION_RING))
    d, pos, alpha, size = load_game(src)

    crop = region.inside(pos[:, 0], pos[:, 2], ring) & (pos[:, 0] > FACADE_X) & (pos[:, 1] > Y_RANGE[0]) & (pos[:, 1] < Y_RANGE[1])
    background = ~inbox(pos, CROP) | ~region.inside(pos[:, 0], pos[:, 2], region.grow(opt(a, '--background', BACKGROUND_DIST))) | (pos[:, 1] > BACKGROUND_Y)
    radius = np.sqrt((pos ** 2).sum(1))
    big = size.max(1)
    lum = 0.5 + 0.28209479 * d[:, 3:6].astype(np.float64).mean(1)
    far = background & ~crop & (alpha > FAR_MIN_ALPHA) & (big < FAR_MAX_SIZE) & (radius < FAR_MAX_R) & ((big < FAR_BIG) | (alpha > FAR_BIG_ALPHA))
    far &= ~((big > 2.0) & (lum < 0.3))       # a big dark blob in the sky is a floater, not a cloud
    near = crop & (alpha > MIN_ALPHA) & (size.max(1) < MAX_SIZE)
    print(f'CROP {int(crop.sum())} in the crop, {int(near.sum())} after the alpha/giant filter, {int(far.sum())} in the far shell')

    # Specks: a faint gaussian alone in its half-metre cell is haze, not a surface.
    cell = np.floor(pos / 0.5).astype(np.int64)
    cid = (cell[:, 0] + 4096) * 16_777_216 + (cell[:, 1] + 4096) * 4096 + (cell[:, 2] + 4096)
    solid = alpha > 0.2
    uniq, inv = np.unique(cid[solid], return_inverse=True)
    counts = np.bincount(inv)
    lonely = np.zeros(len(d), bool)
    lonely[np.flatnonzero(solid)] = counts[inv] <= 2
    lonely |= ~solid & (alpha < 0.12)
    specks = near & lonely & (size.max(1) < 0.3)
    near &= ~specks
    print(f'SPECKS {int(specks.sum())} isolated or faint specks dropped')

    keep = near | far
    crop = crop[keep]
    d, pos, alpha, size = d[keep], pos[keep], alpha[keep], size[keep]
    is_far = ~crop
    footprint = np.sqrt(np.sort(size, 1)[:, 1:].prod(1))          # the two widest axes
    importance = alpha * footprint
    play = region.inside(pos[:, 0], pos[:, 2]) & (pos[:, 1] > PLAY_Y[0]) & (pos[:, 1] < PLAY_Y[1])
    importance[play] *= PLAY_WEIGHT
    importance[~play & (pos[:, 1] > 8.0)] *= HIGH_WEIGHT
    importance[~is_far & (pos[:, 1] <= 8.0) & ~region.inside(pos[:, 0], pos[:, 2])] *= OUTSIDE_WEIGHT
    # The far shell is a few tens of thousands of gaussians that carry the whole sky: always kept.
    importance[is_far] = importance.max() + 1.0 + alpha[is_far]
    order = np.argsort(-importance)[:budget]
    print(f'KEEP {len(order)} of {len(d)}; {int(is_far[order].sum())} far-shell, {int(play[order].sum())} on the playable ground')

    # Each row's place is its importance rank within its half-metre cell, as a fraction of the cell.
    cell = np.floor(pos[order] / CELL).astype(np.int64)
    cell_id = (cell[:, 0] + 4096) * 16_777_216 + (cell[:, 1] + 4096) * 4096 + (cell[:, 2] + 4096)
    grouped = np.lexsort((-importance[order], cell_id))
    ids = cell_id[grouped]
    starts = np.flatnonzero(np.r_[True, ids[1:] != ids[:-1]])
    sizes = np.diff(np.r_[starts, len(ids)])
    rank = np.arange(len(ids)) - np.repeat(starts, sizes)
    place = (rank + 0.5) / np.repeat(sizes, sizes)
    place[is_far[order[grouped]]] = -1.0          # the sky and the far trees lead, so the light file has them
    order = order[grouped[np.lexsort((-importance[order][grouped], place))]]
    print(f'ORDER {len(starts)} cells of {CELL} m, {int(np.median(sizes))} gaussians in the median one')

    n = head if head else len(order)
    write_ply(out, KEEP, d[order[:n]])
    print(f'WROTE {out}: {n} gaussians, {os.path.getsize(out) / 1e6:.1f} MB')


# ---- navigation grid ------------------------------------------------------------------------------------

NAV_CELL = 0.5
KNEE, HEAD = 0.45, 1.9                          # m above the floor: solid gaussians between these block
BLOCK_COUNT = 4                                 # solid gaussians in a cell's knee-to-head column that make it a wall
MAX_STEP = 0.38                                 # m of floor between neighbouring cells (two stair risers fit; a planter wall is more)
SPECK_CELLS = 2                                 # blocked components this small are noise, not walls
ZONE_W, ZONE_D = 12.0, 10.0                     # an enemy zone, m
ENTRANCE = {'x': 0.0, 'z': 0.0, 'r': 2.2}       # the door and canopy: the player starts at the origin by construction


def label(mask, diag=True):
    """Connected components of a boolean grid: (labels, count); 0 is the background."""
    rows, cols = mask.shape
    lab = np.zeros(mask.shape, np.int32)
    n = 0
    steps = [(-1, 0), (1, 0), (0, -1), (0, 1)] + ([(-1, -1), (-1, 1), (1, -1), (1, 1)] if diag else [])
    for r0 in range(rows):
        for c0 in range(cols):
            if mask[r0, c0] and not lab[r0, c0]:
                n += 1
                lab[r0, c0] = n
                stack = [(r0, c0)]
                while stack:
                    r, c = stack.pop()
                    for dr, dc in steps:
                        rr, cc = r + dr, c + dc
                        if 0 <= rr < rows and 0 <= cc < cols and mask[rr, cc] and not lab[rr, cc]:
                            lab[rr, cc] = n
                            stack.append((rr, cc))
    return lab, n


def distance_to_blocked(blocked):
    """Chamfer distance (cells) from every cell to the nearest blocked one."""
    rows, cols = blocked.shape
    dist = np.where(blocked, 0.0, 1e6)
    for r in range(rows):
        for c in range(cols):
            v = dist[r, c]
            for dr, dc, w in ((-1, 0, 1), (0, -1, 1), (-1, -1, 1.4142), (-1, 1, 1.4142)):
                rr, cc = r + dr, c + dc
                if 0 <= rr < rows and 0 <= cc < cols and dist[rr, cc] + w < v:
                    v = dist[rr, cc] + w
            dist[r, c] = v
    for r in range(rows - 1, -1, -1):
        for c in range(cols - 1, -1, -1):
            v = dist[r, c]
            for dr, dc, w in ((1, 0, 1), (0, 1, 1), (1, 1, 1.4142), (1, -1, 1.4142)):
                rr, cc = r + dr, c + dc
                if 0 <= rr < rows and 0 <= cc < cols and dist[rr, cc] + w < v:
                    v = dist[rr, cc] + w
            dist[r, c] = v
    return dist


def widest_route(open_, dist, start, goals):
    """The path from `start` to any goal cell that keeps farthest from walls (bottleneck shortest path):
    returns (cells, narrowest clearance in metres)."""
    import heapq
    rows, cols = open_.shape
    best = np.full(open_.shape, -1.0)
    prev = {}
    heap = [(-dist[start], start)]
    best[start] = dist[start]
    goal = None
    while heap:
        negw, (r, c) = heapq.heappop(heap)
        w = -negw
        if w < best[r, c]:
            continue
        if goals[r, c]:
            goal = (r, c)
            break
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            rr, cc = r + dr, c + dc
            if 0 <= rr < rows and 0 <= cc < cols and open_[rr, cc]:
                nw = min(w, dist[rr, cc])
                if nw > best[rr, cc]:
                    best[rr, cc] = nw
                    prev[(rr, cc)] = (r, c)
                    heapq.heappush(heap, (-nw, (rr, cc)))
    if goal is None:
        return [], 0.0
    path = [goal]
    while path[-1] in prev:
        path.append(prev[path[-1]])
    return path[::-1], float(best[goal]) * NAV_CELL


def walk_distance(open_, start):
    """Walking distance in cells (4-connected breadth-first) from `start` over the open cells; 1e9 where unreachable."""
    from collections import deque
    rows, cols = open_.shape
    geo = np.full(open_.shape, 1e9)
    geo[start] = 0
    q = deque([start])
    while q:
        r, c = q.popleft()
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            rr, cc = r + dr, c + dc
            if 0 <= rr < rows and 0 <= cc < cols and open_[rr, cc] and geo[rr, cc] > 1e8:
                geo[rr, cc] = geo[r, c] + 1
                q.append((rr, cc))
    return geo


def cmd_nav(a):
    src, out = a[0], a[1]
    png = a[a.index('--png') + 1] if '--png' in a else None
    region = region_from(a, src)
    x0, z0, x1, z1 = region.bounds()                  # the tight rectangle round the scanned region
    d, pos, alpha, size = load_game(src)
    cols, rows = int(round((x1 - x0) / NAV_CELL)), int(round((z1 - z0) / NAV_CELL))
    dc = d[:, 3:6].astype(np.float64)
    rgb = np.clip(dc * 0.28209479 + 0.5, 0, 1)
    solid = (alpha > 0.5) & (size.max(1) < 0.25) & (pos[:, 0] > x0) & (pos[:, 0] < x1) & (pos[:, 2] > z0) & (pos[:, 2] < z1) \
        & (pos[:, 1] > -1.5) & (pos[:, 1] < 8.0)
    p, col = pos[solid], rgb[solid]
    ci = ((p[:, 0] - x0) / NAV_CELL).astype(int)
    ri = ((p[:, 2] - z0) / NAV_CELL).astype(int)
    cell = ri * cols + ci
    print(f'NAV {len(p)} solid gaussians over {cols} x {rows} cells of {NAV_CELL} m')

    # Floor: the lowest dense layer of each cell (the 20th percentile of what is under 1.6 m, at least 3 of them).
    low = p[:, 1] < 1.6
    order = np.lexsort((p[low, 1], cell[low]))
    cl, yl = cell[low][order], p[low, 1][order]
    starts = np.flatnonzero(np.r_[True, cl[1:] != cl[:-1]])
    counts = np.diff(np.r_[starts, len(cl)])
    floor = np.full(rows * cols, np.nan)
    ok = counts >= 3
    pick = starts[ok] + (counts[ok] * 0.2).astype(int)
    floor[cl[starts[ok]]] = yl[pick]
    floor = floor.reshape(rows, cols)
    known = ~np.isnan(floor)

    # Close small gaps in the floor from the neighbours so a hole in the scan is not a wall, then take the
    # 3 x 3 median: the scan's floor is noisy to a few decimetres in the beds and under furniture.
    def shifted(f):
        pad = np.pad(f, 1, constant_values=np.nan)
        return np.stack([pad[i:i + rows, j:j + cols] for i in range(3) for j in range(3) if (i, j) != (1, 1)])

    for _ in range(3):
        nb = shifted(floor)
        have = (~np.isnan(nb)).sum(0)
        with np.errstate(all='ignore'):
            med = np.nanmedian(nb, axis=0)
        fill = np.isnan(floor) & (have >= 5)
        floor[fill] = med[fill]
    filled = ~np.isnan(floor) & ~known
    with np.errstate(all='ignore'):
        smooth = np.nanmedian(np.concatenate([shifted(floor), floor[None]]), axis=0)
    floor = np.where(np.isnan(floor), np.nan, smooth)

    # Wall: solid gaussians between knee and head height above that floor.
    fl = floor.ravel()[cell]
    rel = p[:, 1] - np.where(np.isnan(fl), 0.0, fl)
    body = (rel > KNEE) & (rel < HEAD) & ~np.isnan(fl)
    count = np.bincount(cell[body], minlength=rows * cols).reshape(rows, cols)
    wall = count >= BLOCK_COUNT
    # Planters and kerbs: a cell whose floor is much higher or lower than a neighbour's.
    g = np.where(np.isnan(floor), 0.0, floor)
    step = np.zeros_like(g)
    for dr, dcc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        sh = np.roll(np.roll(g, dr, 0), dcc, 1)
        shk = np.roll(np.roll(~np.isnan(floor), dr, 0), dcc, 1)
        step = np.maximum(step, np.where(shk & ~np.isnan(floor), np.abs(g - sh), 0.0))
    steep = step > MAX_STEP
    cx = x0 + (np.arange(cols) + 0.5) * NAV_CELL
    cz = z0 + (np.arange(rows) + 0.5) * NAV_CELL
    in_region = region.inside(cx[None, :].repeat(rows, 0), cz[:, None].repeat(cols, 1))
    blocked = wall | steep | np.isnan(floor) | ~in_region
    print(f'NAV cells: floor known {100 * known.mean():.0f}% (+{100 * (~np.isnan(floor) & ~known).mean():.0f}% filled), wall {100 * wall.mean():.0f}%, steep {100 * steep.mean():.0f}%')
    # Cleanup: a lone blocked cell or pair (a stray gaussian, a noisy paver, a bollard too thin to matter) in
    # open ground is not a wall.
    bl, bn_ = label(blocked)
    sizes_ = np.bincount(bl.ravel(), minlength=bn_ + 1)
    specks = (sizes_[bl] <= SPECK_CELLS) & (bl > 0) & ~np.isnan(floor)
    specks[0, :] = specks[-1, :] = specks[:, 0] = specks[:, -1] = False
    blocked &= ~specks
    print(f'NAV cleanup: {int(specks.sum())} cells of specks opened')
    blocked[0, :] = blocked[-1, :] = blocked[:, 0] = blocked[:, -1] = True

    # Only what the player's cell can reach stays open.
    sr, sc = int(round((0 - z0) / NAV_CELL - 0.5)), int(round((0 - x0) / NAV_CELL - 0.5))
    blocked[sr, sc] = False
    lab, n = label(~blocked, diag=False)
    reach = lab == lab[sr, sc]
    print(f'NAV spawn cell ({sr}, {sc}); {int(reach.sum())} reachable of {int((~blocked).sum())} open cells in {n} regions')
    blocked_final = ~reach

    # Features: hints the engine may use (placement, props), found from the same gaussians.
    feats = []
    gr = (col[:, 1] > col[:, 0] + 0.08) & (col[:, 1] > col[:, 2] + 0.12) & (np.abs(rel) < 0.35)
    lawn = np.bincount(cell[gr], minlength=rows * cols).reshape(rows, cols) >= 3
    lawn &= reach
    ll, ln = label(lawn)
    if ln:
        big = np.argmax(np.bincount(ll[ll > 0]))
        rr_, cc_ = np.nonzero(ll == big)
        feats.append(rect('lawn', cc_, rr_, x0, z0))
    blk_lab, bn = label(blocked_final & in_region & ~np.isnan(floor) & (np.arange(cols)[None, :] * NAV_CELL + x0 > 0.5))
    for k in range(1, bn + 1):
        rr_, cc_ = np.nonzero(blk_lab == k)
        area = len(rr_)
        if area < 3 or area >= 400:
            continue
        top = np.percentile(p[np.isin(cell, rr_ * cols + cc_), 1], 90) - np.median(floor[rr_, cc_])
        w, dpt = (cc_.max() - cc_.min() + 1) * NAV_CELL, (rr_.max() - rr_.min() + 1) * NAV_CELL
        long, short = max(w, dpt), min(w, dpt)
        if area < 0.5 * w * dpt / NAV_CELL ** 2:
            continue                                  # a ragged edge of the region, not a built thing
        if 0.3 <= top <= 1.5 and area >= 8 and long / short >= 2.2:
            feats.append(rect('planter', cc_, rr_, x0, z0))
        elif 0.35 <= top <= 1.0 and 3 <= area <= 14 and long / short >= 1.6:
            feats.append(rect('bench', cc_, rr_, x0, z0))
    # Pergolas: dark roof gaussians 2.2 to 4 m over the floor.
    dark = (col.max(1) < 0.4) & (rel > 2.2) & (rel < 4.0) & ~np.isnan(fl)
    roof = np.bincount(cell[dark], minlength=rows * cols).reshape(rows, cols) >= 6
    rl, rn = label(roof)
    for k in range(1, rn + 1):
        rr_, cc_ = np.nonzero(rl == k)
        if len(rr_) >= 40:
            feats.append(rect('pergola', cc_, rr_, x0, z0))
    feats.append({'kind': 'facade', 'x': -1.0, 'z': round((z0 + z1) / 2, 2), 'w': 0.5, 'd': round(z1 - z0, 1)})

    # Enemies enter at the far end of the region: the zone is a ZONE_W x ZONE_D rectangle on open ground, as far
    # from the spawn by walking as the ground allows (a second one at least 14 m from the first, further
    # round the region). Each zone is checked against the grid and a walkable route to the spawn.
    dist = distance_to_blocked(blocked_final)
    # The player starts hard under the canopy; the route is measured from the roomiest cell within 5 m of it.
    rr0, cc0 = np.mgrid[0:rows, 0:cols]
    near = reach & (((rr0 - sr) ** 2 + (cc0 - sc) ** 2) * NAV_CELL ** 2 < 25.0)
    start = np.unravel_index(np.argmax(np.where(near, dist, -1)), dist.shape)
    print(f'SPAWN clearance {dist[sr, sc] * NAV_CELL:.1f} m; roomiest cell within 5 m: {dist[start] * NAV_CELL:.1f} m at '
          f'x {x0 + (start[1] + 0.5) * NAV_CELL:.1f} z {z0 + (start[0] + 0.5) * NAV_CELL:.1f}')
    geo = walk_distance(reach, tuple(int(v) for v in start))
    zw, zd = int(ZONE_W / NAV_CELL), int(ZONE_D / NAV_CELL)
    ii = np.pad(reach.astype(np.int64), ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    share = np.zeros(reach.shape)
    for r in range(rows):
        for c in range(cols):
            ra, ca, rb, cb_ = max(0, r - zd // 2), max(0, c - zw // 2), min(rows, r + zd // 2), min(cols, c + zw // 2)
            share[r, c] = (ii[rb, cb_] - ii[ra, cb_] - ii[rb, ca] + ii[ra, ca]) / (zw * zd)
    enemy, routes, taken = [], [], []
    for _ in range(2):
        okc = reach & (share >= 0.6) & (dist >= 3) & (geo < 1e8) & (cc0 >= zw // 2) & (cc0 <= cols - zw // 2) & (rr0 >= zd // 2) & (rr0 <= rows - zd // 2)
        for (tr, tc) in taken:
            okc &= ((rr0 - tr) ** 2 + (cc0 - tc) ** 2) * NAV_CELL ** 2 > 14.0 ** 2
        if _ == 1:
            okc &= geo >= 0.6 * geo[taken[0]]
        if not okc.any():
            break
        tr, tc = np.unravel_index(np.argmax(np.where(okc, geo, -1)), geo.shape)
        taken.append((tr, tc))
        e = {'x': x0 + (tc + 0.5) * NAV_CELL, 'z': z0 + (tr + 0.5) * NAV_CELL, 'w': ZONE_W, 'd': ZONE_D}
        zone = np.zeros_like(reach)
        zone[max(0, tr - zd // 2):tr + zd // 2, max(0, tc - zw // 2):tc + zw // 2] = True
        open_share = float((zone & reach).sum() / max(1, zone.sum()))
        path, clearance = widest_route(reach, dist, tuple(int(v) for v in start), zone & reach)
        print(f'ENEMY zone {e}: {100 * open_share:.0f}% open, walk {geo[tr, tc] * NAV_CELL:.0f} m, route {len(path)} cells, narrowest clearance {clearance:.1f} m')
        if open_share >= 0.4 and path:
            enemy.append({k: round(float(v), 2) for k, v in e.items()})
            routes.append((path, clearance))
    path, clearance = routes[0] if routes else ([], 0.0)
    centre = np.mean([[e['x'], e['z']] for e in enemy], axis=0) if enemy else np.array([x1 / 2, 0.0])
    heading = float(np.arctan2(centre[0], centre[1]))
    ground = np.where(np.isnan(floor), 0.0, floor)
    # Heights are stored relative to the spawn floor; blocked cells keep theirs (wall tops are not meaningful).
    packed = np.packbits(blocked_final.astype(np.uint8).ravel(), bitorder='little')
    ground_cm = np.round(ground * 100).astype('<i2')
    doc = {
        'version': 1, 'cell': NAV_CELL, 'origin': [x0, z0], 'cols': cols, 'rows': rows,
        'blocked': base64.b64encode(packed.tobytes()).decode('ascii'),
        'ground': base64.b64encode(ground_cm.tobytes()).decode('ascii'),
        'bounds': [x0, z0, x1, z1],
        'spawn': {'player': [0.0, 0.0, round(heading, 3)], 'enemy': enemy},
        'entrance': ENTRANCE,
        'features': feats,
        'stats': {
            'walkableFraction': round(float(reach.sum() / (rows * cols)), 4), 'walkableCells': int(reach.sum()),
            'routeClearanceM': [round(c, 2) for _, c in routes], 'floorFilledCells': int(filled.sum()),
        },
    }
    with open(out + '.tmp', 'w', encoding='utf8') as f:
        json.dump(doc, f, separators=(',', ':'))
    os.replace(out + '.tmp', out)
    print(f'WROTE {out}: {os.path.getsize(out) / 1e3:.0f} KB; walkable {100 * reach.sum() / (rows * cols):.1f}% of the grid, '
          f'{len(feats)} features, heading {heading:.3f} rad')
    if png:
        draw_nav(png, doc, p, col, blocked_final, reach, path, x0, z0, x1, z1)


def rect(kind, cc, rr, x0, z0):
    cmin, cmax, rmin, rmax = cc.min(), cc.max() + 1, rr.min(), rr.max() + 1
    return {'kind': kind, 'x': round(x0 + (cmin + cmax) / 2 * NAV_CELL, 2), 'z': round(z0 + (rmin + rmax) / 2 * NAV_CELL, 2),
            'w': round((cmax - cmin) * NAV_CELL, 2), 'd': round((rmax - rmin) * NAV_CELL, 2)}


def draw_nav(path, doc, p, col, blocked, reach, route, x0, z0, x1, z1):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle
    res = 0.1
    nx, nz = int((x1 - x0) / res), int((z1 - z0) / res)
    img = np.ones((nz, nx, 3), np.float32) * 0.9
    sel = p[:, 1] < 3.0
    ix = ((p[sel, 0] - x0) / res).astype(int)
    iz = ((p[sel, 2] - z0) / res).astype(int)
    ok = (ix >= 0) & (ix < nx) & (iz >= 0) & (iz < nz)
    o = np.argsort(p[sel][ok, 1])
    img[iz[ok][o], ix[ok][o]] = col[sel][ok][o]
    fig, ax = plt.subplots(figsize=(11, 20))
    ax.imshow(img, origin='lower', extent=[x0, x1, z0, z1])
    ov = np.zeros(blocked.shape + (4,), np.float32)
    ov[blocked] = (0.85, 0.1, 0.1, 0.45)
    ov[reach] = (0.1, 0.5, 1.0, 0.12)
    ax.imshow(ov, origin='lower', extent=[x0, x1, z0, z1], interpolation='nearest')
    colors = {'lawn': 'lime', 'planter': 'orange', 'bench': 'magenta', 'pergola': 'cyan', 'facade': 'black'}
    for f in doc['features']:
        ax.add_patch(Rectangle((f['x'] - f['w'] / 2, f['z'] - f['d'] / 2), f['w'], f['d'], fill=False, ec=colors.get(f['kind'], 'k'), lw=1.4))
    for e in doc['spawn']['enemy']:
        ax.add_patch(Rectangle((e['x'] - e['w'] / 2, e['z'] - e['d'] / 2), e['w'], e['d'], fill=False, ec='red', lw=2.5, ls='--'))
    if route:
        ax.plot([x0 + (c + 0.5) * NAV_CELL for r, c in route], [z0 + (r + 0.5) * NAV_CELL for r, c in route], 'w-', lw=2)
    sx, sz, h = doc['spawn']['player']
    ax.plot([sx], [sz], 'r*', ms=22)
    ax.arrow(sx, sz, 4 * np.sin(h), 4 * np.cos(h), color='red', width=0.3)
    ax.set_xlabel('game X (out from the facade)')
    ax.set_ylabel('game Z (along the facade)')
    ax.grid(alpha=.3)
    fig.tight_layout()
    fig.savefig(path, dpi=60)


def run(cmd, cwd=REPO):
    print('RUN', ' '.join(str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], cwd=cwd, check=True)


def publish(tmp_path, name):
    """Move a finished file into the game's folder atomically (the page and the engine may be reading the old one)."""
    dest = os.path.join(OUT_DIR, name)
    os.replace(tmp_path, dest)
    return dest


def cmd_all(a):
    """The whole recipe: region, splat PLYs -> ksplat, the walk grid, the mesh -> GLB. Every output is written
    under the temp folder and then renamed into place, so a reader never sees half a file."""
    src = a[a.index('--src') + 1] if '--src' in a else DEFAULT_SRC
    tmp = os.path.abspath(a[a.index('--tmp') + 1] if '--tmp' in a else os.path.join(REPO, 'artifacts', 'courtyard'))
    full = int(a[a.index('--budget') + 1]) if '--budget' in a else 1_200_000
    low = int(a[a.index('--low') + 1]) if '--low' in a else 260_000
    os.makedirs(tmp, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    ply = os.path.join(src, 'gaussian_pointcloud.ply')
    # The region options are passed on to every step (cameras.json defaults to the capture folder's).
    ropts = [x for k in ('--cameras', '--margin', '--close', '--ring') if k in a for x in (k, a[a.index(k) + 1])]
    if '--cameras' not in ropts:
        ropts += ['--cameras', os.path.join(src, 'cameras.json')]
    node = ['node', '--max-old-space-size=8000']
    # 1. The splat: the full file and its light head, base colour only (level 1, degree 0: 24 bytes a splat).
    cmd_splat([ply, os.path.join(tmp, 'courtyard.ply'), '--budget', str(full)] + ropts)
    cmd_splat([ply, os.path.join(tmp, 'courtyard-low.ply'), '--budget', str(full), '--head', str(low)] + ropts)
    for name in ('courtyard', 'courtyard-low'):
        run(node + ['scripts/pocabinet/ksplat.mjs', os.path.join(tmp, name + '.ply'), os.path.join(tmp, name + '.ksplat'), '1', '0'])
        publish(os.path.join(tmp, name + '.ksplat'), name + '.ksplat')
    # 2. The walk grid (and its picture).
    nav_tmp = os.path.join(tmp, 'courtyard-nav.json')
    cmd_nav([ply, nav_tmp, '--png', os.path.join(tmp, 'courtyard-nav.png')] + ropts)
    publish(nav_tmp, 'courtyard-nav.json')
    # 3. The mesh: frame, region crop, decimate, then KTX2 + Meshopt.
    region_json = os.path.join(tmp, 'region.json')
    Region(ropts[ropts.index('--cameras') + 1], opt(a, '--margin', REGION_MARGIN), opt(a, '--close', REGION_CLOSE)).dump(region_json, opt(a, '--mesh-ring', MESH_RING))
    inter = os.path.join(tmp, 'courtyard-mesh.glb')
    run(node + ['pocapitol/courtyard-mesh.mjs', os.path.join(src, 'mesh.glb'), inter, '--faces', '120000', '--region', region_json], cwd=os.path.join(REPO, 'scripts'))
    packed = os.path.join(tmp, 'courtyard.glb')
    run(['node', 'pocabinet/court-pack.mjs', inter, packed, '--quality', '128', '--effort', '2'], cwd=os.path.join(REPO, 'scripts'))
    publish(packed, 'courtyard.glb')
    print('DONE', OUT_DIR)


def main():
    a = sys.argv[1:]
    if not a or a[0] not in ('splat', 'nav', 'region', 'all'):
        raise SystemExit(__doc__)
    if a[0] == 'splat':
        cmd_splat(a[1:])
    elif a[0] == 'nav':
        cmd_nav(a[1:])
    elif a[0] == 'region':
        reg = Region(a[1], opt(a, '--margin', REGION_MARGIN), opt(a, '--close', REGION_CLOSE))
        reg.dump(a[2], opt(a, '--mesh-ring', MESH_RING))
        print('REGION bounds', reg.bounds(), f'{reg.mask.sum() * RES * RES:.0f} m2; ring file {a[2]}')
    else:
        cmd_all(a[1:])


if __name__ == '__main__':
    main()
