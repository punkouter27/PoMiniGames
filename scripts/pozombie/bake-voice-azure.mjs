#!/usr/bin/env node
// Offline build-time Azure AI Speech voice-callout baker for PoZombie.
// Respects AGENTS.md ("no server AI", "no dotnet user-secrets"): clips are baked locally
// into src/PoMiniGames.Client/wwwroot/audio/pozombie/ and listed in manifest.json.
// At runtime, audio.js plays them if present or falls back to zero-cost procedural radio cues.
//
// Usage:
//   AZURE_SPEECH_KEY=... AZURE_SPEECH_REGION=eastus node scripts/pozombie/bake-voice-azure.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const outDir = path.join(repoRoot, 'src/PoMiniGames.Client/wwwroot/audio/pozombie');
const manifestPath = path.join(outDir, 'manifest.json');

const CALLOUTS = {
    'wave-1': 'Movement at the treeline. Hold the stairs.',
    'wave-2': 'Second wave inbound. Watch for runners.',
    'wave-3': 'Heavy contact! Wave three approaching.',
    'knife-only': 'Slide locked empty. Switch to blade.',
    bloodmoon: 'Blood moon rising. Lights on.',
};

const key = process.env.AZURE_SPEECH_KEY;
const region = process.env.AZURE_SPEECH_REGION;

if (!key || !region) {
    console.log('[bake-voice-azure] AZURE_SPEECH_KEY or AZURE_SPEECH_REGION not set.');
    console.log('To bake optional Azure AI Speech tactical radio callouts, run:');
    console.log('  $env:AZURE_SPEECH_KEY="<key>"; $env:AZURE_SPEECH_REGION="eastus"; node scripts/pozombie/bake-voice-azure.mjs');
    console.log('Runtime continues cleanly with zero-cost procedural WebAudio radio cues.');
    process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
const endpoint = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
const clips = {};

for (const [id, text] of Object.entries(CALLOUTS)) {
    const ssml = `<speak version="1.0" xml:lang="en-US"><voice name="en-US-DavisNeural"><prosody rate="-6%" pitch="-8%">${text}</prosody></voice></speak>`;
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Ocp-Apim-Subscription-Key': key,
            'Content-Type': 'application/ssml+xml',
            'X-Microsoft-OutputFormat': 'audio-16khz-32kbitrate-mono-mp3',
            'User-Agent': 'PoZombieVoiceBaker',
        },
        body: ssml,
    });
    if (!res.ok) {
        throw new Error(`Azure Speech returned HTTP ${res.status} for ${id}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const fileName = `${id}.mp3`;
    fs.writeFileSync(path.join(outDir, fileName), buf);
    clips[id] = `/audio/pozombie/${fileName}`;
    console.log(`[bake-voice-azure] Baked ${fileName} (${buf.length} bytes)`);
}

fs.writeFileSync(manifestPath, JSON.stringify({ clips }, null, 2) + '\n');
console.log(`[bake-voice-azure] Updated ${manifestPath}`);
