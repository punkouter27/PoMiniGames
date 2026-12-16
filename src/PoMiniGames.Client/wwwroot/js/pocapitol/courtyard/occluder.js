// The scan's own mesh as an invisible depth wall: figures, props and effects behind the building
// facade or a planter are hidden by it while the splat stays the visible surface.
//
// Only the near-vertical triangles are kept. The floor of the mesh has holes (and the nav grid
// already says where the floor is), so a figure standing on open ground can never be cut by it. The
// whole thing is pushed away from the camera by BIAS metres, which keeps the splat (which sits on
// the real surface) in front of it and stops a figure leaning on a wall from being clipped.
import { groundHeight } from '../world.js';

export const OCCLUDER_BIAS = 0.3;
const MAX_SLOPE_NORMAL = 0.55;   // |normal.y| above this is floor, ceiling or a gentle slope: not used
const BELOW = 1.0, ABOVE = 14;    // keep walls from just under the floor to the height of a building

/**
 * Builds the depth-only mesh from the glTF `root`, or null if no usable wall came out of it.
 * @param THREE the three namespace, @param TSL its node functions
 * @param bounds [minX, minZ, maxX, maxZ] of the nav grid; walls outside it are scan fringe
 */
export function buildOccluder(THREE, TSL, root, bounds) {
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
    // Slide each vertex away from the eye along its own line of sight (the mesh is in world space already).
    const p = TSL.positionGeometry;
    material.positionNode = p.add(p.sub(TSL.cameraPosition).normalize().mul(OCCLUDER_BIAS));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'courtyard-occluder';
    mesh.renderOrder = -10;          // opaque, and before every figure
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.userData.triangles = out.length / 9;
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
