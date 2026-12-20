// Builds SCREENSHOTS/<yymmdd>-<feature>.html (before | after per screen, with notes) and the single annotated
// side-by-side SCREENSHOTS/<yymmdd>-<feature>.png from two folders of <slug>-<width>.png captures.
// Thumbnails are downscaled PNGs in SCREENSHOTS/<yymmdd>-<feature>/ so every image stays small.
// Usage: node compose.mjs <beforeDir> <afterDir> <screenshotsDir> <yymmdd-feature> <title> [note...]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [beforeDir, afterDir, shotsDir, name, title, ...notes] = process.argv.slice(2);
if (!beforeDir || !afterDir || !shotsDir || !name) {
  console.error('usage: node compose.mjs <beforeDir> <afterDir> <screenshotsDir> <yymmdd-feature> <title> [note...]');
  process.exit(2);
}
const thumbDir = path.join(shotsDir, name);
fs.mkdirSync(thumbDir, { recursive: true });

// Screens present on both sides, in capture order (desktop first).
const pngs = (d) => fs.readdirSync(d).filter(f => /-\d+\.png$/.test(f));
const screens = pngs(afterDir).filter(f => fs.existsSync(path.join(beforeDir, f)))
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
if (screens.length === 0) { console.error('no screen is in both folders'); process.exit(1); }

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const browser = await chromium.launch();
const page = await browser.newPage();

// Downscale each capture in the browser (canvas) to a small PNG: desktop 560 px wide, phone 220 px.
async function thumb(src, dest) {
  const width = /-390\.png$|-375\.png$/.test(src) ? 220 : 560;
  const data = fs.readFileSync(src).toString('base64');
  const out = await page.evaluate(async ({ data, width }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = width; c.height = Math.round(img.height * width / img.width);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png').split(',')[1];
  }, { data, width });
  fs.writeFileSync(dest, Buffer.from(out, 'base64'));
}

const rows = [];
for (const f of screens) {
  const base = f.replace(/\.png$/, '');
  await thumb(path.join(beforeDir, f), path.join(thumbDir, `${base}-before.png`));
  await thumb(path.join(afterDir, f), path.join(thumbDir, `${base}-after.png`));
  const [, screen, width] = base.match(/^(.*)-(\d+)$/);
  rows.push({ base, screen, width });
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)}</title>
<style>
  :root { color-scheme: light; font-family: Inter, system-ui, -apple-system, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #f3f5fa; color: #161b26; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  header { background: #fff; border: 1px solid #d8deea; border-radius: 14px; padding: 18px 20px; margin: 0 0 18px; box-shadow: 0 2px 10px rgba(16, 24, 40, 0.04); }
  h1 { font-size: 22px; font-weight: 700; letter-spacing: -0.015em; margin: 0 0 6px; }
  .meta { color: #4f586b; font-size: 13px; margin: 0; }
  ul.notes { margin: 12px 0 0; padding-left: 18px; font-size: 13px; color: #343d4f; line-height: 1.5; }
  section { background: #fff; border: 1px solid #d8deea; border-radius: 14px; padding: 14px 16px 16px; margin: 0 0 14px; box-shadow: 0 2px 8px rgba(16, 24, 40, 0.03); }
  .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #edf0f7; }
  h2 { font-size: 15px; font-weight: 700; margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #1e293b; }
  .vp-pill { font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px; background: #eef2ff; color: #3730a3; border: 1px solid #c7d2fe; white-space: nowrap; }
  .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  .pair--phone { max-width: 520px; margin: 0 auto; }
  figure { margin: 0; }
  figcaption { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.02em; text-transform: uppercase; padding: 3px 9px; border-radius: 6px; margin: 0 0 7px; }
  figcaption.before { color: #9a3412; background: #fff7ed; border: 1px solid #fed7aa; }
  figcaption.after { color: #166534; background: #f0fdf4; border: 1px solid #bbf7d0; }
  img { display: block; width: 100%; height: auto; border: 1px solid #d8deea; border-radius: 8px; background: #0f172a; }
</style></head>
<body>
<div class="wrap">
<header>
  <h1>${esc(title || name)}</h1>
  <p class="meta">PoMiniGames · ${esc(name)} · Before (HEAD) vs After (Working Tree) · Desktop 1366×768 &amp; Mobile 390×844 · Captured locally via <code>scripts/screenshots.ps1</code></p>
  ${notes.length ? `<ul class="notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
</header>
${rows.map(r => {
  const isPhone = Number(r.width) <= 480;
  const label = isPhone ? `Mobile ${r.width}×844` : `Desktop ${r.width}×768`;
  const routeLabel = r.screen === 'home' ? '/' : '/' + r.screen.replace(/-/g, '/');
  return `<section>
  <div class="sec-head"><h2>${esc(routeLabel)}</h2><span class="vp-pill">${esc(label)}</span></div>
  <div class="pair${isPhone ? ' pair--phone' : ''}">
    <figure><figcaption class="before">Before · HEAD</figcaption><img src="${esc(name)}/${r.base}-before.png" alt="Before: ${esc(routeLabel)} at ${r.width} px"></figure>
    <figure><figcaption class="after">After · Working Tree</figcaption><img src="${esc(name)}/${r.base}-after.png" alt="After: ${esc(routeLabel)} at ${r.width} px"></figure>
  </div>
</section>`;
}).join('\n')}
</div>
</body></html>
`;
const htmlPath = path.join(shotsDir, `${name}.html`);
fs.writeFileSync(htmlPath, html);

// The single annotated side-by-side PNG: the same page, rendered at a reduced scale so it stays small.
const sheet = await (await browser.newContext({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 0.5 })).newPage();
await sheet.goto(pathToFileURL(htmlPath).href);
await sheet.waitForLoadState('load');
const pngPath = path.join(shotsDir, `${name}.png`);
await sheet.screenshot({ path: pngPath, fullPage: true });
await browser.close();
for (const f of [htmlPath, pngPath]) console.log('wrote', f, `${Math.round(fs.statSync(f).size / 1024)} KB`);
