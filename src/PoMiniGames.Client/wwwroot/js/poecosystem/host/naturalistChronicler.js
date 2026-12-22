// naturalistChronicler.js — #15 Documentary chronicle generator.
// Default path is 100% browser-local deterministic synthesis (zero server AI on F1 host).
// Optional BYOK companion mode targets Azure OpenAI by default (endpoint/deployment/key kept
// in sessionStorage only) with explicit Google Gemini Flash fallback when requested.

export function synthesizeLocalDispatch(events = [], stats = null, culturalSummary = '') {
  const year = stats?.year ?? 0;
  const alive = stats?.alive ?? 0;
  const counts = stats?.counts ?? [0, 0, 0, 0];
  const weather = stats?.weather?.Name ?? stats?.weather?.name ?? 'Clear';
  const latest = Array.isArray(events) && events.length > 0 ? events[events.length - 1] : null;
  const headline = latest?.text
    ? `Year ${year} Dispatch: ${latest.text}`
    : `Year ${year} Survey: ${alive} living across a ${weather.toLowerCase()} island`;

  const lines = [
    `Field survey recorded ${counts[0]} rabbits, ${counts[1]} deer, ${counts[2]} wolves, and ${counts[3]} humans under ${weather.toLowerCase()} skies.`,
  ];
  if (stats?.fields?.visibilityPct !== undefined && stats.fields.visibilityPct < 90) {
    lines.push(`Smoke plumes reduced island visibility to ${stats.fields.visibilityPct}%, driving herds downwind.`);
  }
  if (stats?.fields?.peakFlood > 0.15) {
    lines.push(`Coastal surge depth reached ${stats.fields.peakFlood.toFixed(2)} m along low beaches.`);
  }
  if (culturalSummary) lines.push(culturalSummary);
  if (stats?.policy?.mode) {
    lines.push(`Decision engine running in ${stats.policy.mode} mode (${stats.policy.policyId ?? 'eco-int8-v1'}).`);
  }

  return {
    provider: 'local',
    year,
    headline,
    body: lines.join(' '),
    generatedAt: Date.now(),
  };
}

/**
 * Optional opt-in cloud naturalist dispatch (Azure OpenAI default, Google Gemini fallback).
 * Never stores keys on server or sends cookies; falls back cleanly to local synthesis.
 */
export async function fetchCloudDispatch(context, config = {}, fetchImpl = globalThis.fetch) {
  const localFallback = () => synthesizeLocalDispatch(context?.events, context?.stats, context?.culturalSummary);
  if (!fetchImpl || !config?.apiKey) return localFallback();

  const prompt = `Summarize this PoEcosystem snapshot as a concise 2-sentence David Attenborough-style field note: Year ${context?.stats?.year ?? 0}, alive ${context?.stats?.alive ?? 0}, weather ${context?.stats?.weather?.name ?? 'Clear'}, latest event: ${context?.events?.[0]?.text ?? 'steady season'}.`;

  try {
    // 1. Azure OpenAI default
    if (config.provider !== 'google' && config.endpoint && config.deployment) {
      const base = config.endpoint.replace(/\/$/, '');
      const url = `${base}/openai/deployments/${encodeURIComponent(config.deployment)}/chat/completions?api-version=2024-10-21`;
      const res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'api-key': config.apiKey },
        body: JSON.stringify({ messages: [{ role: 'user', content: prompt }], max_tokens: 140, temperature: 0.6 }),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content?.trim();
        if (text) {
          return { provider: 'azure-openai', year: context?.stats?.year ?? 0, headline: `Year ${context?.stats?.year ?? 0} Azure Field Note`, body: text, generatedAt: Date.now() };
        }
      }
    }

    // 2. Google Gemini fallback (only if configured for multimodal / cost tier fallback)
    if (config.provider === 'google' || config.geminiApiKey) {
      const key = config.geminiApiKey ?? config.apiKey;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          return { provider: 'google-gemini-fallback', year: context?.stats?.year ?? 0, headline: `Year ${context?.stats?.year ?? 0} Field Note`, body: text, generatedAt: Date.now() };
        }
      }
    }
  } catch { /* fall back gracefully */ }

  return localFallback();
}
