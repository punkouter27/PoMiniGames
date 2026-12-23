// Module resolve hook for the harness. The engine's modules import bare 'three' / 'rapier'
// (an import map in the browser), and game.js pulls in the renderer, the audio graph and two
// window-only effect modules. Bare names resolve to scripts/node_modules; the renderer,
// audio and effects resolve to the headless stubs. Everything else is the real engine source.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const nm = path.join(here, '..', 'node_modules');
const stub = (f) => pathToFileURL(path.join(here, 'stubs', f)).href;

const BARE = {
  'three': pathToFileURL(path.join(nm, 'three/build/three.module.js')).href,
  'three-eco/webgpu': pathToFileURL(path.join(nm, 'three/build/three.module.js')).href,
  'three-eco/tsl': stub('empty.mjs'),
  // The engine runs on Rapier through platform/physics/cannonCompat.js; that module's import('rapier') is this.
  'rapier': pathToFileURL(path.join(nm, '@dimforge/rapier3d-compat/dist/rapier.mjs')).href,
};
const STUBBED = { 'softBody.js': stub('softBody.mjs'), 'scene.js': stub('scene.mjs'), 'audio.js': stub('audio.mjs') };

export function resolve(specifier, context, next) {
  if (BARE[specifier]) return { url: BARE[specifier], shortCircuit: true };
  if (specifier.startsWith('three/addons/')) {
    return { url: pathToFileURL(path.join(nm, 'three/examples/jsm', specifier.slice('three/addons/'.length))).href, shortCircuit: true };
  }
  const parent = context.parentURL || '';
  if (parent.includes('/js/pomarblerace/') || parent.includes('/js/pomarblerace%2F')) {
    const base = specifier.split('/').pop();
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && STUBBED[base]) {
      return { url: STUBBED[base], shortCircuit: true };
    }
  }
  return next(specifier, context);
}

export function load(url, context, next) {
  return next(url, context);
}
