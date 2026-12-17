// The scan's own mesh as an invisible depth wall: figures, props and effects behind the building
// facade or a planter are hidden by it while the splat stays the visible surface.
//
// Only near-vertical triangles are kept: the floor of the mesh has holes (and the nav grid already
// says where the floor is), so a figure standing on open ground can never be cut by it. A wall that
// stands well inside ground the nav says people walk on (the glass of the entrance door, a scan
// floater) is dropped too, or it would hide the yard from a camera in the doorway. The whole
// thing is pushed away from the camera (see OCCLUDER_PUSH), which keeps the splat in front of
// it and stops a figure leaning on a wall from being clipped. A dense splat already hides what is
// behind it; the mesh adds the cases it cannot: see-through patches and effects drawn after it.
import { groundHeight, walkable } from '../world.js';

// The mesh is rough (it sits off the true surface by tens of centimetres, more with distance), and
// the splat depth-tests against it, so a thin bias culls real splats. The mesh is scaled about the
// camera by 1 + OCCLUDER_PUSH: every pixel stays where it was (so nothing near the camera warps) and
// only the depth moves, by 12% of the range: 1.5 m at 13 m, 30 cm at 2.5 m.
export const OCCLUDER_PUSH = 0.12;
// Nothing nearer than this to the camera is drawn into the depth wall: the mesh is least reliable
// right round the camera (a doorway, a pier at arm's length), and a wrong near wall would blank the picture.
export const OCCLUDER_NEAR = 6;
const MAX_OPEN = 0.9;           // a wall this far into ground the nav says people walk on is not a wall (a glass door, a scan floater)
const RING = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]];
const MAX_SLOPE_NORMAL = 0.55;   // |normal.y| above this is floor, ceiling or a gentle slope: not used
const BELOW = 1.0, ABOVE = 14;    // keep walls from just under the floor to the height of a building

/**
 * Builds the depth-only mesh from the glTF `root`, or null if no usable wall came out of it.
 * @param THREE the three namespace, @param TSL its node functions
 * @param bounds [minX, minZ, maxX, maxZ] of the nav grid; walls outside it are scan fringe
 * @param clear  {x, z, r}: no wall within r of this point (the entrance, where the mesh closes the doorway)
 */
export function buildOccluder(THREE, TSL, root, bounds, clear = null) {
    root.updateMatrixWorld(true);
    const [minX, minZ, maxX, maxZ] = bounds;
    const out = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
    root.traverse(object => {
        if (!object.isMesh || !object.geometry?.attributes?.position) return;
        const position = object.geometry.attributes.position, index = object.geometry.index, count = index ? index.count : position.count;
        for (let i = 0; i + 2 < count; i += 3) {
            const i0 = index ? index.getX(i) : i, i1 = index ? index.getX(i + 1) : i + 1, i2 = index ? index.getX(i + 2) : i + 2;
            a.fromBufferAttribute(position, i0).applyMatrix4(object.matrixWorld);
            b.fromBufferAttribute(position, i1).applyMatrix4(object.matrixWorld);
            c.fromBufferAttribute(position, i2).applyMatrix4(object.matrixWorld);
            ab.subVectors(b, a); ac.subVectors(c, a);
            n.crossVectors(ab, ac);
            const length = n.length();
            if (!(length > 1e-9) || Math.abs(n.y / length) > MAX_SLOPE_NORMAL) continue;
            const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, cz = (a.z + b.z + c.z) / 3;
            if (cx < minX || cx > maxX || cz < minZ || cz > maxZ) continue;
            if (clear && Math.hypot(cx - clear.x, cz - clear.z) < clear.r) continue;
            if (walkable(cx, cz) && RING.every(([dx, dz]) => walkable(cx + dx * MAX_OPEN, cz + dz * MAX_OPEN))) continue;
            const floor = groundHeight(cx, cz);
            if (cy < floor - BELOW || cy > floor + ABOVE) continue;
            out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        }
    });
    if (out.length < 9 * 50) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
    geometry.computeBoundingSphere();
    const material = new THREE.MeshBasicNodeMaterial({ colorWrite: false, depthWrite: true, depthTest: true, side: THREE.DoubleSide });
    // The mesh is in world space already, so the geometry position is the world position.
    const push = TSL.uniform(OCCLUDER_PUSH);
    material.positionNode = TSL.cameraPosition.add(TSL.positionGeometry.sub(TSL.cameraPosition).mul(push.add(1)));
    material.maskNode = TSL.positionGeometry.sub(TSL.cameraPosition).length().greaterThan(OCCLUDER_NEAR);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'courtyard-occluder';
    mesh.renderOrder = -10;          // opaque, and before every figure
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.userData.triangles = out.length / 9;
    mesh.userData.push = push;
    return mesh;
}

/** Frees the glTF the occluder was cut from: its textures are never drawn. */
export function disposeGltf(root) {
    root.traverse(object => {
        object.geometry?.dispose();
        for (const material of [object.material].flat()) {
            if (!material) continue;
            for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
            material.dispose?.();
        }
    });
}
