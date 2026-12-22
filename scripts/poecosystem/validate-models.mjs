#!/usr/bin/env node
// Validates PoEcosystem GLB assets (Blender 5.2 or JS authored) against runtime contracts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS = path.resolve(here, '../../src/PoMiniGames.Client/wwwroot/models/poecosystem');

const REQUIRED_CREATURE_CLIPS = ['idle', 'walk', 'run', 'feed', 'rest'];
const REQUIRED_FLORA = [
  'pine-a', 'pine-b', 'pine-c',
  'broadleaf-a', 'broadleaf-b', 'broadleaf-c',
  'palm-a', 'palm-b', 'snag-a', 'snag-b',
  'bush-a', 'bush-b', 'berry-a', 'berry-b',
];
const MAX_BYTES = 350 * 1024; // Keep F1 bandwidth lean

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20) throw new Error('file too small');
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  if (magic !== 0x46546c67 || version !== 2) throw new Error(`bad GLB header magic=${magic.toString(16)} v=${version}`);
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) throw new Error('missing JSON chunk');
  const doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  return { bytes: buf.length, doc };
}

let failures = 0;
function check(name, fn) {
  try {
    const msg = fn();
    console.log(`ok   ${name}  ${msg}`);
  } catch (err) {
    failures++;
    console.error(`FAIL ${name}: ${err.message}`);
  }
}

for (const sp of ['rabbit', 'deer', 'wolf', 'human']) {
  const file = path.join(MODELS, `${sp}.glb`);
  check(`${sp}.glb`, () => {
    const { bytes, doc } = parseGlb(file);
    if (bytes > MAX_BYTES) throw new Error(`${(bytes / 1024).toFixed(1)} KB exceeds ${(MAX_BYTES / 1024)} KB budget`);
    const prim = doc.meshes?.[0]?.primitives?.[0];
    if (!prim) throw new Error('no mesh primitive');
    for (const attr of ['POSITION', 'COLOR_0', 'JOINTS_0', 'WEIGHTS_0']) {
      if (prim.attributes?.[attr] === undefined) throw new Error(`missing attribute ${attr}`);
    }
    if (!doc.skins?.length) throw new Error('missing skin');
    const animNames = new Set((doc.animations ?? []).map((a) => a.name));
    const need = sp === 'human' ? [...REQUIRED_CREATURE_CLIPS, 'work'] : REQUIRED_CREATURE_CLIPS;
    for (const c of need) if (!animNames.has(c)) throw new Error(`missing clip '${c}' (got: ${[...animNames].join(', ')})`);
    const clipsMeta = doc.asset?.extras?.poecosystem?.clips;
    if (!clipsMeta?.walk?.stride || !clipsMeta?.run?.stride) throw new Error('missing asset.extras.poecosystem.clips.{walk,run}.stride');
    return `${(bytes / 1024).toFixed(1)} KB, ${doc.skins[0].joints.length} joints, clips=[${[...animNames].join(',')}]`;
  });
}

check('flora.glb', () => {
  const file = path.join(MODELS, 'flora.glb');
  const { bytes, doc } = parseGlb(file);
  if (bytes > MAX_BYTES) throw new Error(`${(bytes / 1024).toFixed(1)} KB exceeds ${(MAX_BYTES / 1024)} KB budget`);
  const nodeNames = new Set((doc.nodes ?? []).map((n) => n.name));
  const missing = REQUIRED_FLORA.filter((n) => !nodeNames.has(n));
  if (missing.length) throw new Error(`missing flora nodes: ${missing.join(', ')}`);
  const meta = doc.asset?.extras?.poecosystem?.flora;
  if (!meta) throw new Error('missing asset.extras.poecosystem.flora');
  for (const m of doc.meshes ?? []) {
    const prim = m.primitives?.[0];
    if (prim?.attributes?.COLOR_0 === undefined) throw new Error(`mesh ${m.name} missing COLOR_0`);
  }
  return `${(bytes / 1024).toFixed(1)} KB, ${REQUIRED_FLORA.length} plants`;
});

if (failures > 0) process.exit(1);
