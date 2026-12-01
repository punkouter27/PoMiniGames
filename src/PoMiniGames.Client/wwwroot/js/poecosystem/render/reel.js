// reel.js — the photo engine (formerly the "Island Reel"): stills only, no video.
//
// Captures stills (plain, tilt-shift miniature, or four-second long exposure) and holds
// blob URLs in memory until the engine disposes. The drawer UI lives in ReelDrawer.razor
// using PoButton; this module owns only canvas capture, long-exposure blending, and sharing.
const MAX_PHOTOS = 6;
const EXPOSURE_MS = 4000;

/** Tilt-shift: blur top and bottom, keep a sharp band, push the saturation — a model village. */
export function tiltShift(src) {
  const w = src.width; const h = src.height;
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const o = out.getContext('2d');
  const blur = Math.max(4, Math.round(h / 140));
  o.filter = `blur(${blur}px) saturate(1.45) contrast(1.06)`;
  o.drawImage(src, 0, 0);
  const band = document.createElement('canvas'); band.width = w; band.height = h;
  const b = band.getContext('2d');
  b.filter = 'saturate(1.45) contrast(1.06)';
  b.drawImage(src, 0, 0);
  b.filter = 'none';
  b.globalCompositeOperation = 'destination-in';
  const g = b.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.36, 'rgba(0,0,0,1)');
  g.addColorStop(0.62, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  b.fillStyle = g; b.fillRect(0, 0, w, h);
  o.filter = 'none';
  o.drawImage(band, 0, 0);
  return out;
}

export function createReel(host, { photo = null } = {}) {
  if (!host || typeof document === 'undefined') {
    return {
      afterFrame() {},
      setSource() {},
      takePhoto: async () => snapshot(),
      longExposure: () => snapshot(),
      sharePhoto: async () => false,
      snapshot: () => ({ photos: [], exposing: false, canShare: false }),
      dispose() {},
      get photos() { return []; },
      get exposing() { return false; },
    };
  }

  let source = null;
  const photos = [];
  let disposed = false;
  let exposure = null;

  function snapshot() {
    return {
      photos: photos.map((c) => ({ url: c.url, caption: c.caption, filename: c.filename })),
      exposing: !!exposure,
      canShare: !!(navigator.canShare && navigator.share),
    };
  }

  function addPhoto(blob, caption) {
    if (!blob || blob.size === 0) return;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const slug = (caption || 'island').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'island';
    photos.unshift({ blob, url: URL.createObjectURL(blob), caption: caption || 'The island', filename: `poecosystem-${slug}-${stamp}.png` });
    while (photos.length > MAX_PHOTOS) URL.revokeObjectURL(photos.pop().url);
    host.closest('.poeco-root')?.querySelector('.poeco-reel-btn')?.classList.add('poeco-pill--fresh');
  }

  function startExposure() {
    if (exposure || !source || !source.width || !source.height) return snapshot();
    const w = Math.min(1920, source.width); const h = Math.max(1, Math.round(w * source.height / source.width));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    exposure = { canvas, ctx: canvas.getContext('2d', { alpha: false }), until: performance.now() + EXPOSURE_MS, frames: 0 };
    return snapshot();
  }

  function expose(now) {
    const e = exposure;
    try {
      e.ctx.globalCompositeOperation = e.frames === 0 ? 'source-over' : 'lighten';
      e.ctx.drawImage(source, 0, 0, e.canvas.width, e.canvas.height);
      e.frames++;
    } catch { /* context lost: the frames already laid still make a picture */ }
    if (now < e.until) return;
    exposure = null;
    e.canvas.toBlob((blob) => { if (!disposed) addPhoto(blob, 'Long exposure'); }, 'image/png');
  }

  async function takePhoto(miniature) {
    if (!photo) return snapshot();
    try {
      const canvas = await photo();
      if (!canvas) return snapshot();
      const final = miniature ? tiltShift(canvas) : canvas;
      const blob = await new Promise((res) => final.toBlob(res, 'image/png'));
      addPhoto(blob, miniature ? 'Miniature island' : 'The island');
    } catch { /* a failed still is not worth an error banner */ }
    return snapshot();
  }

  async function sharePhoto(index) {
    const c = photos[index];
    if (!c || !navigator.canShare || !navigator.share) return false;
    try {
      const file = new File([c.blob], c.filename, { type: c.blob.type });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: c.caption });
        return true;
      }
    } catch { /* dismissed or unsupported */ }
    return false;
  }

  return {
    setSource(canvas) { source = canvas; },
    afterFrame() {
      if (source && exposure) expose(performance.now());
    },
    takePhoto,
    longExposure: startExposure,
    sharePhoto,
    snapshot,
    get photos() { return photos.map(c => ({ caption: c.caption, bytes: c.blob.size })); },
    get exposing() { return !!exposure; },
    dispose() {
      disposed = true;
      for (const c of photos) URL.revokeObjectURL(c.url);
      photos.length = 0;
    },
  };
}
