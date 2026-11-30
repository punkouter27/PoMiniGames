// Voices the letters A-Z for PoFighter's announcer (it spells the player's 3 initials), once, offline.
//
//   npm ci --prefix scripts                          (once; kokoro-js brings Transformers.js and ONNX Runtime)
//   node scripts/pofighter/voice-letters.mjs          voice the letters that have no clip yet
//   node scripts/pofighter/voice-letters.mjs --check  no model: list letters with no clip, exit 1 if any
//   node scripts/pofighter/voice-letters.mjs --force  voice every letter again
//
// Same toolchain as scripts/pocapitol/voices.mjs: Kokoro-82M (Apache-2.0) on the CPU through
// kokoro-js; its weights (about 90 MB) are downloaded the first time and cached under
// node_modules. Players download no model, only the small MP3s. Needs ffmpeg on PATH.
// The announcer's own voice is the browser's deep male speech voice (js/pofighter/announcer.js),
// so the letters use a deep male Kokoro voice, called out with a little weight.
//
// Output, under src/PoMiniGames.Client/wwwroot/audio/pofighter/:
//   letters.json                  { letters: { "A": "letters/A-<hash>.mp3", ... } }
//   letters/<L>-<hash>.mp3        22 kHz mono, 40 kbit/s, silence trimmed, levelled
// The hash covers the voice and the text, so a changed voice gets new files (the service worker
// caches by URL) and a clip nothing points at any more is deleted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const OUT = path.join(repo, 'src', 'PoMiniGames.Client', 'wwwroot', 'audio', 'pofighter');
const CLIPS = path.join(OUT, 'letters');
const MANIFEST = path.join(OUT, 'letters.json');
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const VOICE = 'am_adam';
const SPEED = 0.95;

// How each letter is written so the model says the letter's name.
const SAY = {
    A: 'Ay.', B: 'Bee.', C: 'See.', D: 'Dee.', E: 'Ee.', F: 'Eff.', G: 'Jee.', H: 'Aitch.', I: 'Eye.',
    J: 'Jay.', K: 'Kay.', L: 'Ell.', M: 'Em.', N: 'En.', O: 'Oh.', P: 'Pee.', Q: 'Cue.', R: 'Are.',
    S: 'Ess.', T: 'Tee.', U: 'You.', V: 'Vee.', W: 'Double you.', X: 'Ex.', Y: 'Why.', Z: 'Zee.',
};
const args = new Set(process.argv.slice(2));

function fnv(text) {
    let h = 0x811c9dc5;
    for (const byte of Buffer.from(text, 'utf8')) { h ^= byte; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}
const fileOf = letter => `letters/${letter}-${fnv(`${VOICE}|${SPEED}|${SAY[letter]}`)}.mp3`;

function wav(samples, rate) {
    const buf = Buffer.alloc(44 + samples.length * 2);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVEfmt ', 8);
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
    for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
    return buf;
}

const wanted = Object.fromEntries(Object.keys(SAY).map(l => [l, fileOf(l)]));
const missing = Object.entries(wanted).filter(([, file]) => args.has('--force') || !fs.existsSync(path.join(OUT, file)));

if (args.has('--check')) {
    let listed = {};
    try { listed = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).letters ?? {}; } catch { /* none yet */ }
    const bad = Object.entries(wanted).filter(([l, file]) => listed[l] !== file || !fs.existsSync(path.join(OUT, file)));
    for (const [l] of bad) console.log(`no clip: ${l}`);
    console.log(`${Object.keys(wanted).length} letters, ${bad.length} without a clip`);
    process.exit(bad.length ? 1 : 0);
}

if (missing.length) {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { throw new Error('ffmpeg is not on PATH'); }
    const { KokoroTTS } = await import('kokoro-js');
    const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'cpu' });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pofighter-letters-'));
    fs.mkdirSync(CLIPS, { recursive: true });
    try {
        for (const [letter, file] of missing) {
            const audio = await tts.generate(SAY[letter], { voice: VOICE, speed: SPEED });
            const source = path.join(tmp, `${letter}.wav`);
            fs.writeFileSync(source, wav(audio.audio, audio.sampling_rate));
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', source,
                '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-16:TP=-1.5',
                '-ar', '22050', '-ac', '1', '-b:a', '40k', path.join(OUT, file)]);
            console.log(`voiced ${letter}`);
        }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Clips nothing points at any more go.
const keep = new Set(Object.values(wanted).map(f => path.basename(f)));
for (const name of fs.existsSync(CLIPS) ? fs.readdirSync(CLIPS) : []) if (!keep.has(name)) fs.rmSync(path.join(CLIPS, name));
fs.writeFileSync(MANIFEST, JSON.stringify({ letters: wanted }, null, 2) + '\n');
console.log(`${Object.keys(wanted).length} letters in ${path.relative(repo, MANIFEST)}`);
