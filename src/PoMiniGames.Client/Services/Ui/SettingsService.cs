using Microsoft.JSInterop;

using PoMiniGames.Client.Services.Play;

namespace PoMiniGames.Client.Services.Ui;

/// <summary>
/// The app-wide preferences still in use: master mute (the kiosk bar and game pages) and reduced
/// motion (read only). Persisted as plain localStorage values (<c>pominigames:muted</c>,
/// <c>pominigames:reduced-motion</c>) so JS modules (audioBus.js, the index.html pre-paint motion
/// script) read them directly without an interop round-trip. There is no graphics setting: every
/// game runs at high quality, always (qualityTiers.js).
/// </summary>
/// <remarks>
/// The settings sheet that set volume, haptics, colour-safe palettes, rich audio, the voice
/// announcer and the graphics preview was removed in <c>080be6b6</c>; their setters went with it
/// (2026-11-29). Mute is enforced on the JS side (audioBus.js owns the gain node and the key),
/// so its setter only calls through.
/// </remarks>
public sealed class SettingsService : IAsyncDisposable
{
    private const string MutedKey = "pominigames:muted";
    private const string ReducedMotionKey = "pominigames:reduced-motion";

    private readonly Lazy<Task<IJSObjectReference>> _prefs;
    private bool _disposed;

    /// <summary>Raised after any setting changes so the pages showing it can react.</summary>
    public event Action? Changed;

    public SettingsService(IJSRuntime js)
    {
        _prefs = new Lazy<Task<IJSObjectReference>>(() =>
            js.InvokeAsync<IJSObjectReference>("import", "./js/platform/appPrefs.js").AsTask());
    }

    public bool Muted { get; private set; }

    /// <summary>
    /// The user's own request for less motion. Independent of the OS
    /// <c>prefers-reduced-motion</c> setting, which always applies on its own —
    /// this being false never re-enables motion for someone whose OS asked to
    /// reduce it.
    /// </summary>
    public bool ReducedMotion { get; private set; }

    /// <summary>Read persisted values. Call once JS interop is available.</summary>
    public void Load()
    {
        try
        {
            Muted = LocalStorageService.GetItem<string>(MutedKey) == "1";
            ReducedMotion = LocalStorageService.GetItem<string>(ReducedMotionKey) == "1";
        }
        catch { /* pre-render — defaults stand */ }
    }

    public async Task SetMutedAsync(bool muted)
    {
        Muted = muted;
        Changed?.Invoke();
        await InvokeAsync("applyMuted", muted);
    }

    public async Task SetReducedMotionAsync(bool reduce)
    {
        ReducedMotion = reduce;
        try { LocalStorageService.SetItem(ReducedMotionKey, reduce ? "1" : "0"); } catch { }
        Changed?.Invoke();
        await InvokeAsync("applyReducedMotion", reduce);
    }

    /// <summary>
    /// True when the OS itself asks for reduced motion, in which case the app is
    /// already calmer regardless of <see cref="ReducedMotion"/>.
    /// </summary>
    public async Task<bool> OsPrefersReducedMotionAsync()
    {
        if (_disposed) return false;
        try
        {
            var module = await _prefs.Value;
            return await module.InvokeAsync<bool>("prefersReducedMotion");
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Push the persisted values into the DOM and audio graph. Call once after
    /// first render: the pre-paint script in index.html has already stamped motion
    /// and colour-safe palettes; this wires up the live listeners.
    /// </summary>
    public async Task ApplyAsync()
    {
        if (ReducedMotion) await InvokeAsync("applyReducedMotion", true);
        // Volume and mute are not re-pushed here: audioBus.js reads both keys
        // itself when it builds the graph, which it may already have done. Re-
        // sending them would only risk constructing an AudioContext before the
        // first user gesture, which mobile autoplay policy rejects.
    }

    /// <summary>
    /// Best-effort interop. Preferences are an enhancement layered on top of a
    /// working app — a browser that cannot load the module keeps the defaults
    /// rather than failing a user action.
    /// </summary>
    private async Task InvokeAsync(string fn, object arg)
    {
        if (_disposed) return;
        try
        {
            var module = await _prefs.Value;
            await module.InvokeVoidAsync(fn, arg);
        }
        catch
        {
            // Best-effort — never throw from a settings path.
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;
        if (_prefs.IsValueCreated)
        {
            try
            {
                var module = await _prefs.Value;
                await module.DisposeAsync();
            }
            catch { /* module never loaded — fine */ }
        }
    }
}
