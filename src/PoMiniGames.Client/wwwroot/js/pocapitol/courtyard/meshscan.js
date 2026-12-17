// The Courtyard's mesh drawn as the picture itself (the fallback when the splat will not load, and
// `?courtyardMesh`). A scan's mesh is meant to be looked at from where the camera was; from behind a
// player at the building entrance it fills the lens with the faceted inside of a canopy and the front
// of the building. So: stretched shards (one long triangle spanning a street) are dropped, only front
// faces are drawn, and everything but the ground is left out within MESH_NEAR of the camera, which
// keeps a wall or a ceiling from pressing against the view while the floor under the player stays.
import { groundHeight } from '../world.js';

export const MESH_NEAR = 3.5;     // m: walls and ceilings closer than this to the camera are not drawn
const MAX_EDGE = 5;               // m: a triangle with an edge this long is a stretched shard of the reconstruction
const FLOOR_NORMAL = 0.55;        // an up-facing triangle (normal.y above this) ...
const FLOOR_BAND = 0.9;           // ... within this height of the walkable floor is ground, drawn at any distance

/**
 * Rebuilds every mesh of `root` in place: junk dropped, a front-face-only unlit material, and a second
 * mesh for the non-ground part that fades out near the camera. Returns the triangle counts.
 */
export function prepareMeshScan(THREE, TSL, root) {
    root.updateMatrixWorld(true);
    const meshes = [];
    root.traverse(object => { if (object.isMesh && object.geometry?.attributes?.position) meshes.push(object); });
    const near = TSL.uniform(MESH_NEAR);
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], ab = new THREE.Vector3(), ac = new THREE.Vector3();
    const total = { kept: 0, ground: 0, shards: 0 };
    for (const object of meshes) {
        const geometry = object.geometry, position = geometry.attributes.position, index = geometry.index;
        const count = index ? index.count : position.count;
        const ground = [], rest = [];
        for (let i = 0; i + 2 < count; i += 3) {
            const t = [0, 1, 2].map(k => (index ? index.getX(i + k) : i + k));
            for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(position, t[k]).applyMatrix4(object.matrixWorld);
            if (Math.max(v[0].distanceTo(v[1]), v[1].distanceTo(v[2]), v[2].distanceTo(v[0])) > MAX_EDGE) { total.shards++; continue; }
            ab.subVectors(v[1], v[0]); ac.subVectors(v[2], v[0]);
            const n = ab.cross(ac), length = n.length();
            const cx = (v[0].x + v[1].x + v[2].x) / 3, cy = (v[0].y + v[1].y + v[2].y) / 3, cz = (v[0].z + v[1].z + v[2].z) / 3;
            const isGround = length > 1e-9 && n.y / length > FLOOR_NORMAL && cy < groundHeight(cx, cz) + FLOOR_BAND;
            (isGround ? ground : rest).push(t[0], t[1], t[2]);
        }
        total.kept += ground.length / 3 + rest.length / 3; total.ground += ground.length / 3;
        const old = object.material;
        const solid = new THREE.MeshBasicNodeMaterial({ map: old.map ?? null, side: THREE.FrontSide });
        const wall = new THREE.MeshBasicNodeMaterial({ map: old.map ?? null, side: THREE.FrontSide });
        wall.maskNode = TSL.positionWorld.sub(TSL.cameraPosition).length().greaterThan(near);
        const make = (indices, material) => {
            if (!indices.length) return null;
            const part = new THREE.BufferGeometry();
            for (const [name, attribute] of Object.entries(geometry.attributes)) part.setAttribute(name, attribute);
            part.setIndex(new THREE.BufferAttribute(position.count > 65535 ? new Uint32Array(indices) : new Uint16Array(indices), 1));
            const mesh = new THREE.Mesh(part, material);
            mesh.position.copy(object.position); mesh.quaternion.copy(object.quaternion); mesh.scale.copy(object.scale);
            mesh.frustumCulled = false;
            return mesh;
        };
        const parent = object.parent;
        for (const part of [make(ground, solid), make(rest, wall)]) if (part) parent.add(part);
        parent.remove(object);
        old.dispose?.();
    }
    return total;
}
