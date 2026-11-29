// Writes PoCapitol's rigged figure to wwwroot/models/pocapitol/figure.glb.
// Run after changing js/pocapitol/rig.js:  node scripts/content/pocapitol-figure.mjs
// Run it again after a rig.js change: nothing checks the committed file against rig.js.
import { mkdirSync, writeFileSync } from 'node:fs';

const wwwroot = new URL('../../src/PoMiniGames.Client/wwwroot/', import.meta.url);
const { buildFigure, toGlb } = await import(new URL('js/pocapitol/rig.js', wwwroot));
const out = new URL('models/pocapitol/figure.glb', wwwroot);
mkdirSync(new URL('.', out), { recursive: true });
const glb = toGlb(buildFigure());
writeFileSync(out, glb);
console.log(`figure.glb: ${glb.length} bytes`);
