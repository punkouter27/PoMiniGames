using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using PoMiniGames.Shared.Games.PoEcosystem;
using PoMiniGames.Client.Features.PoEcosystem.Components;
using PoMiniGames.Client.Features.PoEcosystem.Models;
using PoMiniGames.Client.Features.PoEcosystem.Services;
using PoMiniGames.Client.Features.Shared;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Ui;

namespace PoMiniGames.Client.Features.PoEcosystem;

/// <summary>
/// Hosts the PoEcosystem engine and streamlined HUD. Cloud slot/gallery logic lives in
/// <see cref="PoEcosystemViewer"/>'s partial file <c>PoEcosystemViewer.Cloud.cs</c>.
/// </summary>
public partial class PoEcosystemViewer : ComponentBase, IAsyncDisposable
{
    private const int LogCapacity = 200;
    private const string LegacyLegendKind = "legend";
    private const int StatsRenderMs = 400;

    [Parameter] public string? VisitCode { get; set; }
    [Parameter] public EventCallback<string> OnEnded { get; set; }

    [Inject] private PoEcosystemInteropService Interop { get; set; } = default!;
    [Inject] private PoEcosystemApiClient Api { get; set; } = default!;
    [Inject] private BrowserViewport Viewport { get; set; } = default!;
    [Inject] private ToastService Toasts { get; set; } = default!;
    [Inject] private UiFeedbackService Feedback { get; set; } = default!;
    [Inject] private NavigationManager Navigation { get; set; } = default!;

    private static readonly (string Key, string What)[] KeyLegend =
    [
        ("WASD", "move"), ("Shift", "hurry"), ("Space/Ctrl", "rise/sink"), ("F", "float/walk"), ("E", "inspect"), ("T", "follow"),
        ("/", "find"), ("L", "lens"), ("C", "drama cam"), ("P", "pop out"), ("0–3", "pause / 1×–4×"), ("I", "dashboard"),
    ];

    private readonly List<EcoEvent> _log = new(LogCapacity);
    private EcoStats? _stats;
    private EcoDetail? _detail;
    private InspectorPopover? _inspector;
    private EcoLineage? _lineage;
    private EcoWorldMeta[] _worlds = [];
    private EcoSharedWorld[] _gallery = [];
    private string? _banner;
    private string? _endedReported;
    private string? _error;
    private bool _startFailed;
    private string? _cloudMessage;
    private string _seedInput = "";
    private bool _booted;
    private bool _dashboardOpen;
    private bool _lineageOpen;
    private bool _narrow;
    private bool _showKeys;
    private bool _sound = true;
    private bool _directorOn;
    private string _directorCaption = "";
    private bool _pipOn;
    private bool _cloudBusy;
    private bool _visiting;
    private int _selected = -1;
    private int _lastStanding = -1;
    private HashSet<int> _watched = [];

    private HudBar? _hudBar;
    private HudRegion? _hudRegion;
    private int _lens = EcoLens.None;
    private string _layer = "none";
    private bool _ambient;
    private bool _localPersist;
    private bool _finderOpen;
    private bool _reelOpen;
    private EcoReelState _reelState = new();
    private IReadOnlyList<EcoFound> _found = [];
    private int _seed;
    private int _past = -1;
    private IReadOnlyList<EcoKeyframe> _keyframes = [];
    private string _dashTab = "island";
    private readonly Dictionary<int, string> _thumbs = [];
    private EcoHistory? _history;
    private EcoSpeciesCard[] _cards = [];
    private bool _cardsRequested;
    private EcoSettings? _viewSettings;
    private string? _capturing;
    private string _liveCity = "off";
    private string? _liveWeatherLabel;
    private EcoRlGeneration? _lastRl;
    private EcoRenderBudget? _renderBudget;
    private readonly string _liveNote = string.Empty;
    private DateTime _statsRenderedAt = DateTime.MinValue;
    private DateTime _dashboardClosedAt = DateTime.MinValue;
    private double _padX, _padY;

    private bool ReadOnly => _visiting || _past >= 0;
    private bool HistoryOnScreen => _dashboardOpen && _dashTab == "island";
    private (string Id, string Label, string What) LayerInfo =>
        EcoMapLayer.All.FirstOrDefault(l => l.Id == _layer) is { Id: not null } l ? l : EcoMapLayer.All[0];
    private static string DailySeed => $"daily-{DateTime.UtcNow:yyyy-MM-dd}";

    protected override void OnInitialized()
    {
        Interop.Ready += OnReady;
        Interop.StatsReceived += OnStats;
        Interop.EventsReceived += OnEvents;
        Interop.DetailReceived += OnDetail;
        Interop.LineageReceived += OnLineage;
        Interop.Picked += OnPicked;
        Interop.SpeedChanged += OnSpeedChanged;
        Interop.ActionRequested += OnAction;
        Interop.DirectorChanged += OnDirector;
        Interop.PipChanged += OnPip;
        Interop.EngineError += OnEngineError;
        Interop.SnapshotExported += OnSnapshotExported;
        Interop.HistoryReceived += OnHistory;
        Interop.Found += OnFound;
        Interop.KeyframesReceived += OnKeyframes;
    }

    protected override async Task OnAfterRenderAsync(bool firstRender)
    {
        if (!firstRender)
        {
            await Interop.SetHistoryWantedAsync(HistoryOnScreen);
            return;
        }
        await Viewport.RefreshAsync();
        _narrow = Viewport.IsNarrow;
        var visiting = !string.IsNullOrWhiteSpace(VisitCode);
        await BootAsync();
        if (visiting) await VisitAsync(VisitCode!.Trim());
        await InvokeAsync(StateHasChanged);
    }

    private async Task BootAsync()
    {
        _booted = true;
        _localPersist = string.IsNullOrWhiteSpace(VisitCode) && await Interop.GetLocalPersistAsync();
        await InvokeAsync(StateHasChanged);
        var ok = await Interop.StartAsync(
            containerId: "poeco-world",
            minimapId: "poeco-minimap",
            seed: string.IsNullOrWhiteSpace(_seedInput) ? null : _seedInput,
            resume: _localPersist,
            lowEnd: _narrow,
            demo: true,
            ephemeral: !_localPersist);
        if (!ok)
        {
            _startFailed = true;
            _error = "The island engine could not start. Your browser may not support WebGL2.";
        }
        _sound = await Interop.SoundEnabledAsync();
        _viewSettings = await Interop.SettingsAsync();
        await InvokeAsync(StateHasChanged);
    }

    private void OnReady(int seed, int tick, bool resumed, string physics, int past)
    {
        _seedInput = seed.ToString(System.Globalization.CultureInfo.InvariantCulture);
        _seed = seed;
        _past = past;
        _banner = null;
        _lastStanding = -1;
        _lineage = null;
        _lineageOpen = false;
        _history = null;
        _found = [];
        _selected = -1;
        _detail = null;
        InvokeAsync(StateHasChanged);
    }

    private void OnFound(IReadOnlyList<EcoFound> results)
    {
        _found = results;
        if (_finderOpen) InvokeAsync(StateHasChanged);
    }

    private void OnKeyframes(EcoKeyframes frames)
    {
        _keyframes = frames.Frames;
        _past = frames.Past;
        InvokeAsync(StateHasChanged);
    }

    private void OnStats(EcoStats stats)
    {
        _stats = stats;
        _watched = stats.Watched is null ? [] : stats.Watched.Select(w => w.Handle).ToHashSet();
        var allAnimalsDead = stats.Counts.Length >= 3 && stats.Counts[0] == 0 && stats.Counts[1] == 0 && stats.Counts[2] == 0;
        if (stats.Silent) _banner = $"The island is silent — year {stats.Year}";
        else if (allAnimalsDead) _banner = $"Simulation ended: All animals have perished — year {stats.Year}";
        else if (stats.LastStanding >= 0 && stats.LastStanding != _lastStanding)
        {
            _lastStanding = stats.LastStanding;
            Toasts.Show($"🏝️ Last species standing: {EcoSpeciesInfo.PluralOf(stats.LastStanding)} — year {stats.Year}", ToastType.Success);
        }
        else if (stats.LastStanding < 0 && !stats.Silent && !allAnimalsDead) _banner = null;

        if (_banner is not null && (stats.Silent || allAnimalsDead) && _banner != _endedReported)
        {
            _endedReported = _banner;
            _ = OnEnded.InvokeAsync(_banner);
        }
        RenderStats();
    }

    private void RenderStats()
    {
        var now = DateTime.UtcNow;
        if ((now - _statsRenderedAt).TotalMilliseconds < StatsRenderMs) return;
        _statsRenderedAt = now;
        if (_hudRegion is not null && !_dashboardOpen && !_finderOpen) _hudRegion.Refresh();
        else InvokeAsync(StateHasChanged);
    }

    private void OnHistory(EcoHistory history)
    {
        _history = history.Landmarks.Any(l => l.Kind == LegacyLegendKind)
            ? history with { Landmarks = [.. history.Landmarks.Where(l => l.Kind != LegacyLegendKind)] }
            : history;
        if (_dashboardOpen) InvokeAsync(StateHasChanged);
    }

    private void Ticker(string text) => _ = Interop.TickerAsync(text).AsTask();

    private void OnEvents(IReadOnlyList<EcoEvent> events)
    {
        _log.AddRange(events);
        if (_log.Count > LogCapacity) _log.RemoveRange(0, _log.Count - LogCapacity);
        foreach (var ev in events)
        {
            if (ev.Kind == "death" && ev.Creature is { } dead && _watched.Contains(dead)) Toasts.Show(ev.Text, ToastType.Warning);
            else if (ev.Kind == "birth" && ((ev.Mother is { } m && _watched.Contains(m)) || (ev.Father is { } f && _watched.Contains(f)))) Toasts.Show(ev.Text, ToastType.Success);
        }
        RenderStats();
    }

    private void OnDetail(EcoDetail? detail)
    {
        var appeared = (_detail is null) != (detail is null);
        _detail = detail;
        if (appeared || _inspector is null) InvokeAsync(StateHasChanged);
        else if (detail is not null && !_dashboardOpen && !_directorOn) _inspector.Push(detail);
    }

    private void OnLineage(int handle, EcoLineage? tree)
    {
        _lineage = tree;
        if (tree is null) { _lineageOpen = false; Toasts.Show("Nothing is known about that creature's family."); }
        InvokeAsync(StateHasChanged);
    }

    private void OnSpeedChanged(int speed) => InvokeAsync(StateHasChanged);

    private void OnPicked(int handle)
    {
        _selected = handle;
        if (handle < 0) _detail = null;
        else if (_lineageOpen) _ = Interop.RequestLineageAsync(handle).AsTask();
        InvokeAsync(StateHasChanged);
    }

    private static bool IsTrue(string? value) => string.Equals(value, "true", StringComparison.OrdinalIgnoreCase);

    private void OnAction(string action, string? value)
    {
        switch (action)
        {
            case "dashboard":
                _dashboardOpen = !_dashboardOpen;
                _finderOpen = false;
                if (_dashboardOpen) _reelOpen = false;
                break;
            case "escape":
                if ((DateTime.UtcNow - _dashboardClosedAt).TotalMilliseconds < 300) return;
                if (_hudBar?.CloseMenu() == true) return;
                if (_finderOpen) _finderOpen = false;
                else if (_dashboardOpen) _dashboardOpen = false;
                else if (_reelOpen) _reelOpen = false;
                else if (_lineageOpen) _lineageOpen = false;
                else _detail = null;
                break;
            case "find":
                _finderOpen = !_dashboardOpen;
                if (_finderOpen) _reelOpen = false;
                break;
            case "lens": _ = CycleLensAsync(); return;
            case "keys": _showKeys = IsTrue(value); break;
            case "ambient": _ambient = IsTrue(value); break;
            case "contextLost": Toasts.Show("The graphics driver reset — restoring the view…", ToastType.Warning); break;
            case "contextRestored": Toasts.Show("View restored.", ToastType.Success); break;
            default: return;
        }
        InvokeAsync(StateHasChanged);
    }

    private void OnDirector(bool on, string caption)
    {
        _directorOn = on;
        _directorCaption = caption;
        InvokeAsync(StateHasChanged);
    }

    private void OnPip(bool on)
    {
        _pipOn = on;
        InvokeAsync(StateHasChanged);
    }

    private void OnEngineError(string where, string message)
    {
        if (where == "physics") return;
        if (where == "worker-crash")
        {
            Toasts.Show("The simulation stopped unexpectedly and was resumed from its last autosave.", ToastType.Warning);
            return;
        }
        if (where == "keyframe")
        {
            Toasts.Show(message, ToastType.Warning);
            return;
        }
        _error = $"{where}: {message}";
        InvokeAsync(StateHasChanged);
    }

    private Task SetSpeedAsync(int speed) => Interop.SetSpeedAsync(speed).AsTask();
    private Task InspectAsync() => Interop.SelectAsync(_selected).AsTask();
    private Task FollowAsync() => Interop.FollowAsync(_selected).AsTask();
    private Task ToggleSoundAsync(bool on) { _sound = on; return Interop.SetSoundAsync(on).AsTask(); }
    private Task ExportTelemetryAsync() => Interop.ExportTelemetryAsync().AsTask();
    private Task ToggleDirectorAsync() => Interop.SetDirectorAsync(!_directorOn).AsTask();
    private Task TogglePipAsync() => Interop.TogglePipAsync().AsTask();
    private Task ToggleAmbientAsync() => Interop.SetAmbientAsync(!_ambient).AsTask();
    private void ToggleKeys() => _showKeys = !_showKeys;

    private async Task ToggleReelAsync()
    {
        _reelOpen = !_reelOpen;
        if (_reelOpen) _reelState = await Interop.GetReelStateAsync() ?? new EcoReelState();
    }

    private void CloseReel() => _reelOpen = false;
    private async Task TakeReelPhotoAsync(bool miniature) => _reelState = await Interop.ReelTakePhotoAsync(miniature) ?? _reelState;
    private async Task ToggleTimelapseAsync(bool start) { _reelState = await Interop.ToggleTimelapseAsync(start); await InvokeAsync(StateHasChanged); }
    private Task ShareReelPhotoAsync(int index) => Interop.ReelSharePhotoAsync(index).AsTask();

    private async Task StartReelLongExposureAsync()
    {
        _reelState = await Interop.ReelLongExposureAsync() ?? _reelState;
        _ = Task.Run(async () =>
        {
            await Task.Delay(4200);
            if (_booted && _reelOpen)
            {
                _reelState = await Interop.GetReelStateAsync() ?? _reelState;
                await InvokeAsync(StateHasChanged);
            }
        });
    }

    private async Task CapturePostcardAsync()
    {
        var ok = await Interop.ExportPostcardAsync();
        Toasts.Show(ok ? "Postcard PNG downloaded!" : "Could not capture postcard.", ok ? ToastType.Success : ToastType.Warning);
    }

    private async Task FastForwardAsync(double years)
    {
        await Interop.FastForwardAsync(years);
        Ticker($"⏩ Skipped {years:0.#} year{(years == 1 ? "" : "s")}");
    }

    private async Task SetLocalPersistAsync(bool persist)
    {
        _localPersist = persist;
        await Interop.SetLocalPersistAsync(persist);
        Toasts.Show(persist ? "Browser auto-save enabled." : "Browser auto-save disabled.", ToastType.Info);
    }

    private Task SetLensAsync(int lens) { _lens = lens; return Interop.SetLensAsync(lens).AsTask(); }

    private async Task CycleLensAsync()
    {
        var at = Array.FindIndex(EcoLens.All, l => l.Id == _lens);
        await SetLensAsync(EcoLens.All[(at + 1) % EcoLens.All.Length].Id);
        await InvokeAsync(StateHasChanged);
    }

    private Task CycleLayerAsync()
    {
        var at = Array.FindIndex(EcoMapLayer.All, l => l.Id == _layer);
        _layer = EcoMapLayer.All[(at + 1) % EcoMapLayer.All.Length].Id;
        return Interop.SetLayerAsync(_layer).AsTask();
    }

    private void OpenFinder() => _finderOpen = true;
    private void CloseFinder() { _finderOpen = false; _ = Interop.RestoreLockAsync().AsTask(); }
    private Task FindAsync((string Text, string Sort) query) => Interop.FindAsync(query.Text, query.Sort).AsTask();

    private async Task PickFoundAsync(EcoFound found)
    {
        _finderOpen = false;
        _selected = found.Handle;
        await Interop.SelectAsync(found.Handle);
        await Interop.FlyToAsync(found.X, found.Z);
        await Interop.FollowAsync(found.Handle);
        await Interop.RestoreLockAsync();
    }

    private async Task PickTribeAsync(int tribeId)
    {
        _finderOpen = false;
        await FocusTribeByIdAsync(tribeId);
        await Interop.RestoreLockAsync();
    }

    private Task ToggleWatchAsync() => _detail is null ? Task.CompletedTask : Interop.WatchAsync(_detail.Handle, !_detail.Watched).AsTask();
    private Task RenameAsync(string name) => _detail is null || string.IsNullOrWhiteSpace(name) ? Task.CompletedTask : Interop.RenameAsync(_detail.Handle, name.Trim()).AsTask();
    private Task ToggleFamilyAsync()
    {
        _lineageOpen = !_lineageOpen;
        return _lineageOpen && _detail is not null ? Interop.RequestLineageAsync(_detail.Handle).AsTask() : Task.CompletedTask;
    }

    private async Task SelectKinAsync(int handle)
    {
        if (handle < 0) return;
        _selected = handle;
        _dashboardOpen = false;
        await Interop.SelectAsync(handle);
        if (_lineageOpen) await Interop.RequestLineageAsync(handle);
    }

    private async Task ClearSelectionAsync()
    {
        _selected = -1;
        _detail = null;
        _lineageOpen = false;
        await Interop.SelectAsync(-1);
    }

    private enum CameraPreset { IslandOverview, AmberClan, CobaltClan, VerdantClan }

    private async Task SetCameraPresetAsync(CameraPreset preset)
    {
        await Feedback.CueAsync("poecosystem", "godFinger");
        if (preset == CameraPreset.IslandOverview)
        {
            await Interop.SetCameraPoseAsync(100, 110, 200, -0.85, 0);
            return;
        }
        await FocusTribeByIdAsync((int)preset - 1);
    }

    private async Task FocusTribeByIdAsync(int tribeId)
    {
        var tribe = _stats?.Tribes?.FirstOrDefault(t => t.Id == tribeId);
        if (tribe is null) { await Interop.SetCameraPoseAsync(100, 110, 200, -0.85, 0); return; }
        await Interop.FlyToAsync(tribe.CenterX, tribe.CenterZ);
    }

    private Task FlyToTileAsync(int tile)
    {
        if (tile < 0) return Task.CompletedTask;
        const int size = 200;
        _dashboardOpen = false;
        return Interop.FlyToAsync(tile % size + 0.5, tile / size + 0.5).AsTask();
    }

    private Task FocusTribeFromDashboardAsync(int tribeId) { _dashboardOpen = false; return FocusTribeByIdAsync(tribeId); }

    private async Task ToggleDashboard()
    {
        _dashboardOpen = !_dashboardOpen;
        if (_dashboardOpen)
        {
            _finderOpen = false;
            _reelOpen = false;
            await Feedback.GlassResonateAsync();
        }
        else
        {
            _dashboardClosedAt = DateTime.UtcNow;
            await Feedback.FluidRippleAsync();
            _ = Interop.RequestLockAsync().AsTask();
        }
    }

    private async Task NewWorldAsync(string? seed)
    {
        _banner = null;
        _log.Clear();
        _dashboardOpen = false;
        _visiting = false;
        await Interop.NewWorldAsync(seed ?? _seedInput);
    }

    private Task SetPolicyModeAsync(string mode) => Interop.SetPolicyModeAsync(mode).AsTask();
    private async Task EvolvePolicyAsync() { _lastRl = await Interop.EvolvePolicyAsync(); _renderBudget = await Interop.GetRenderBudgetAsync(); await InvokeAsync(StateHasChanged); }
    private async Task LoadGeoTwinAsync(string presetId)
    {
        await Interop.LoadGeoTwinAsync(presetId);
        _dashboardOpen = false;
        Toasts.Show($"Loaded {presetId} digital-twin terrain", ToastType.Success);
        await InvokeAsync(StateHasChanged);
    }

    private async Task OnDashboardTabAsync(string tab)
    {
        _dashTab = tab;
        if (tab == "island" && !_cardsRequested)
        {
            _cardsRequested = true;
            _cards = await Interop.SpeciesInfoAsync();
            await InvokeAsync(StateHasChanged);
        }
        else if (tab == "worlds")
        {
            _renderBudget = await Interop.GetRenderBudgetAsync();
            await RefreshCloudAsync(quiet: true);
        }
        else if (tab == "tribe") await LoadThumbsAsync([_seed]);
    }

    private Task TodaysIslandAsync()
    {
        _seedInput = DailySeed;
        Toasts.Show("Today's island: everyone watching it sees the same world unfold.");
        return NewWorldAsync(DailySeed);
    }

    private async Task SetLiveCityAsync(string cityId)
    {
        _liveCity = string.IsNullOrWhiteSpace(cityId) ? "off" : cityId;
        _liveWeatherLabel = await Interop.SetLiveWeatherAsync(_liveCity);
        if (_liveCity != "off" && string.IsNullOrWhiteSpace(_liveWeatherLabel))
            _liveWeatherLabel = "Weather feed unavailable — using sim sky";
    }

    private async Task ResetBindingsAsync() { await Interop.ResetBindingsAsync(); _viewSettings = await Interop.SettingsAsync(); }

    private async Task RebindAsync(string action)
    {
        if (_capturing is not null) return;
        _capturing = action;
        await InvokeAsync(StateHasChanged);
        try
        {
            var code = await Interop.CaptureKeyAsync();
            if (!string.IsNullOrEmpty(code)) await Interop.SetBindingAsync(action, code);
            _viewSettings = await Interop.SettingsAsync();
        }
        finally
        {
            _capturing = null;
            await InvokeAsync(StateHasChanged);
        }
    }

    private void TouchStart(TouchEventArgs e)
    {
        if (e.Touches.Length == 0) return;
        _padX = e.Touches[0].ClientX;
        _padY = e.Touches[0].ClientY;
    }

    private async Task TouchMove(TouchEventArgs e)
    {
        if (e.Touches.Length == 0) return;
        var dx = e.Touches[0].ClientX - _padX;
        var dy = e.Touches[0].ClientY - _padY;
        var len = Math.Max(1, Math.Sqrt(dx * dx + dy * dy));
        var scale = Math.Min(1, len / 60);
        await Interop.TouchMoveAsync(dx / len * scale, -dy / len * scale);
    }

    private Task TouchEnd(TouchEventArgs e) => Interop.TouchReleaseAsync().AsTask();

    private async Task MinimapClickAsync(MouseEventArgs e)
    {
        const double worldSize = 200;
        var cssWidth = _narrow ? 96 : 180;
        if (cssWidth <= 0) return;
        var worldX = Math.Clamp(e.OffsetX, 0, cssWidth) * worldSize / cssWidth;
        var worldZ = Math.Clamp(e.OffsetY, 0, cssWidth) * worldSize / cssWidth;
        var nearest = (_stats?.Tribes ?? [])
            .Select(t => (t.Id, Dist: Math.Sqrt((t.CenterX - worldX) * (t.CenterX - worldX) + (t.CenterZ - worldZ) * (t.CenterZ - worldZ))))
            .OrderBy(c => c.Dist)
            .FirstOrDefault((Id: -1, Dist: double.MaxValue));
        await Feedback.CueAsync("poecosystem", "godFinger");
        if (nearest.Id >= 0 && nearest.Dist <= 40) await FocusTribeByIdAsync(nearest.Id);
        else await Interop.SetCameraPoseAsync(100, 110, 200, -0.85, 0);
    }

    public async ValueTask DisposeAsync()
    {
        GC.SuppressFinalize(this);
        Interop.Ready -= OnReady;
        Interop.StatsReceived -= OnStats;
        Interop.EventsReceived -= OnEvents;
        Interop.DetailReceived -= OnDetail;
        Interop.LineageReceived -= OnLineage;
        Interop.Picked -= OnPicked;
        Interop.SpeedChanged -= OnSpeedChanged;
        Interop.ActionRequested -= OnAction;
        Interop.DirectorChanged -= OnDirector;
        Interop.PipChanged -= OnPip;
        Interop.EngineError -= OnEngineError;
        Interop.SnapshotExported -= OnSnapshotExported;
        Interop.HistoryReceived -= OnHistory;
        Interop.Found -= OnFound;
        Interop.KeyframesReceived -= OnKeyframes;
        await Interop.DisposeAsync();
    }
}
