using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.JSInterop;
using PoMiniGames.Client.Features.Shared;
using PoMiniGames.Client.Models;

namespace PoMiniGames.Client.Features.PoZombie;

public partial class PoZombiePage : ComponentBase, IAsyncDisposable
{
    [Parameter] public string? Mode { get; set; }

    private static readonly RenderFragment TitleContent = GameCatalog.TitleFor(GameKeys.PoZombie);
    private static readonly RenderFragment ControlsContent = builder =>
    {
        builder.AddContent(0, "Move: WASD / Arrows · Aim: Mouse (click to lock) · Fire / Slash: LMB / Space · Flashlight: F · Weather: V · Pause: Esc. 50 pistol bullets — when empty, survive with your Knife!");
    };

    private IJSObjectReference? _module;
    private DotNetObjectReference<PoZombiePage>? _dotNetRef;
    private HudRegion? _hudRegion;

    private string _playerName = "PLY";
    private bool _isDemo;
    private bool _loading = true;
    private int _loadPct = 5;
    private string _loadLabel = "Initializing PlayCanvas…";
    private string? _fatalError;
    private bool _initialized;

    // Live HUD state
    private string _phase = "intro";
    private int _hp = 100;
    private int _wave = 1;
    private int _score;
    private int _kills;
    private int _headshots;
    private int _streak;
    private double _elapsed;
    private string _weaponName = "Pistol";
    private int _ammo = 50;
    private int _maxAmmo = 50;
    private bool _isMelee;
    private bool _knifeFlash;
    private double _graceRemaining;
    private int _activeZombies;
    private double _damageFlash;
    private double _healFlash;
    private int _hitMarker;
    private string _hitDir = "";
    private string _weatherId = "autumn";
    private string _weatherLabel = "Crisp Autumn";
    private bool _flashlightOn;
    private bool _ghostEnabled = true;
    private string _waveBanner = "";
    private string _eventPopup = "";
    private int _eventSeq;
    private int _lastSeenEventSeq;
    private bool _eventVisible;
    private DateTimeOffset _eventExpiresUtc;
    private int _demoRestartIn;
    private bool _isNewBest;
    private string _announcement = "";
    private List<PoZombieKillFeedItem> _killFeed = [];
    private PoZombieHeatmapSummary? _lastHeatmap;

    // Touch state
    private double _stickOriginX, _stickOriginY;
    private double _stickX, _stickY;
    private double _lookLastX, _lookLastY;
    private bool _lookActive;

    private RenderFragment GameSummaryContent => builder =>
    {
        builder.OpenElement(0, "div");
        builder.AddAttribute(1, "class", "pz-summary");

        builder.OpenElement(2, "div");
        builder.AddAttribute(3, "class", "pz-summary-stats");
        builder.AddContent(4, $"Wave {_wave} · {_score:N0} pts · {_kills} kills ({_headshots} headshots) · {FormatTime(_elapsed)}");
        builder.CloseElement();

        if (_lastHeatmap is not null)
        {
            // SVG top-down yard survival heatmap (zero external libs, zero hex literals).
            builder.OpenElement(5, "svg");
            builder.AddAttribute(6, "class", "pz-heatmap");
            builder.AddAttribute(7, "viewBox", $"0 0 {_lastHeatmap.SvgWidth} {_lastHeatmap.SvgHeight}");
            builder.AddAttribute(8, "role", "img");
            builder.AddAttribute(9, "aria-label", "Survival movement and kill heatmap");

            // Forest treeline band (top)
            builder.OpenElement(10, "rect");
            builder.AddAttribute(11, "x", "0");
            builder.AddAttribute(12, "y", "0");
            builder.AddAttribute(13, "width", _lastHeatmap.SvgWidth);
            builder.AddAttribute(14, "height", "34");
            builder.AddAttribute(15, "class", "pz-hm-forest");
            builder.CloseElement();

            // Porch & stairs zone (bottom center)
            builder.OpenElement(16, "rect");
            builder.AddAttribute(17, "x", "82");
            builder.AddAttribute(18, "y", "118");
            builder.AddAttribute(19, "width", "66");
            builder.AddAttribute(20, "height", "38");
            builder.AddAttribute(21, "rx", "4");
            builder.AddAttribute(22, "class", "pz-hm-porch");
            builder.CloseElement();

            if (!string.IsNullOrEmpty(_lastHeatmap.PathPoints))
            {
                builder.OpenElement(23, "polyline");
                builder.AddAttribute(24, "points", _lastHeatmap.PathPoints);
                builder.AddAttribute(25, "class", "pz-hm-path");
                builder.CloseElement();
            }

            if (_lastHeatmap.KillDots is not null)
            {
                var seq = 100;
                foreach (var k in _lastHeatmap.KillDots)
                {
                    builder.OpenElement(seq++, "circle");
                    builder.AddAttribute(seq++, "cx", k.X);
                    builder.AddAttribute(seq++, "cy", k.Y);
                    builder.AddAttribute(seq++, "r", k.Head ? "3.2" : "2.3");
                    builder.AddAttribute(seq++, "class", k.Head ? "pz-hm-kill-head" : k.Knife ? "pz-hm-kill-knife" : "pz-hm-kill");
                    builder.CloseElement();
                }
            }

            if (_lastHeatmap.AmmoEmptyDot is not null)
            {
                builder.OpenElement(30, "rect");
                builder.AddAttribute(31, "x", _lastHeatmap.AmmoEmptyDot.X - 3);
                builder.AddAttribute(32, "y", _lastHeatmap.AmmoEmptyDot.Y - 3);
                builder.AddAttribute(33, "width", "6");
                builder.AddAttribute(34, "height", "6");
                builder.AddAttribute(35, "class", "pz-hm-ammo-empty");
                builder.CloseElement();
            }

            if (_lastHeatmap.DeathDot is not null)
            {
                builder.OpenElement(40, "circle");
                builder.AddAttribute(41, "cx", _lastHeatmap.DeathDot.X);
                builder.AddAttribute(42, "cy", _lastHeatmap.DeathDot.Y);
                builder.AddAttribute(43, "r", "4.5");
                builder.AddAttribute(44, "class", "pz-hm-death");
                builder.CloseElement();
            }

            builder.CloseElement(); // svg

            if (!string.IsNullOrEmpty(_lastHeatmap.CoachTip))
            {
                builder.OpenElement(50, "p");
                builder.AddAttribute(51, "class", "pz-coach-tip");
                builder.AddContent(52, _lastHeatmap.CoachTip);
                builder.CloseElement();
            }

            builder.OpenElement(55, "div");
            builder.AddAttribute(56, "class", "pz-hm-legend");
            builder.AddContent(57, $"Knife Kills: {_lastHeatmap.KnifeKills} · Headshots: {_lastHeatmap.HeadshotPct}% · Ghost: {(_ghostEnabled ? "ON" : "OFF")}");
            builder.CloseElement();
        }

        builder.CloseElement();
    };

    protected override void OnInitialized()
    {
        _playerName = PlayerNameService.Initials;
        _isDemo = string.Equals(Mode, "demo", StringComparison.OrdinalIgnoreCase);
    }

    protected override async Task OnParametersSetAsync()
    {
        var wantDemo = string.Equals(Mode, "demo", StringComparison.OrdinalIgnoreCase);
        if (_initialized && wantDemo != _isDemo && _module is not null)
        {
            _isDemo = wantDemo;
            await _module.InvokeVoidAsync("setMode", _isDemo ? "demo" : "1player");
        }
        else
        {
            _isDemo = wantDemo;
        }
    }

    protected override async Task OnAfterRenderAsync(bool firstRender)
    {
        if (!firstRender) return;
        await InitEngineAsync();
    }

    private async Task InitEngineAsync()
    {
        _loading = true;
        _fatalError = null;
        _loadPct = 8;
        _loadLabel = "Loading PlayCanvas engine…";
        StateHasChanged();

        try
        {
            _dotNetRef ??= DotNetObjectReference.Create(this);
            _module ??= await JSRuntime.InvokeAsync<IJSObjectReference>("import", "./js/pozombie/index.js");
            await _module.InvokeVoidAsync("init", "pozombie-canvas", _dotNetRef, _isDemo ? "demo" : "1player");
            _initialized = true;
            _loading = false;
            StateHasChanged();
        }
        catch (Exception ex)
        {
            _fatalError = ex.Message.Contains("Failed to fetch", StringComparison.OrdinalIgnoreCase)
                ? "Could not reach the local PoMiniGames server to load 3D assets. Make sure it is running and click Retry."
                : ex.Message.Split('\n', '\r')[0];
            _loading = false;
            StateHasChanged();
        }
    }

    private Task RetryInitAsync() => InitEngineAsync();

    [JSInvokable]
    public void OnLoadProgress(int pct, string label)
    {
        _loadPct = Math.Clamp(pct, 0, 100);
        _loadLabel = label;
        InvokeAsync(StateHasChanged);
    }

    [JSInvokable]
    public void OnHudUpdate(PoZombieHudSnapshot snap)
    {
        var prevPhase = _phase;
        _phase = snap.Phase;
        _hp = snap.Hp;
        _wave = snap.Wave;
        _score = snap.Score;
        _kills = snap.Kills;
        _headshots = snap.Headshots;
        _streak = snap.Streak;
        _elapsed = snap.Elapsed;
        _weaponName = snap.WeaponName;
        _ammo = snap.Ammo;
        _maxAmmo = snap.MaxAmmo;
        _isMelee = snap.IsMelee;
        _knifeFlash = snap.KnifeFlash;
        _graceRemaining = snap.GraceRemaining;
        _activeZombies = snap.ActiveZombies;
        _damageFlash = snap.DamageFlash;
        _healFlash = snap.HealFlash;
        _hitMarker = snap.HitMarker;
        _hitDir = snap.HitDir ?? "";
        _weatherId = snap.WeatherId ?? "autumn";
        _weatherLabel = snap.WeatherLabel ?? "Crisp Autumn";
        _flashlightOn = snap.FlashlightOn;
        _ghostEnabled = snap.GhostEnabled;
        _waveBanner = snap.WaveBanner;
        _demoRestartIn = snap.DemoRestartIn;
        _killFeed = snap.KillFeed ?? [];

        if (snap.EventSeq != _lastSeenEventSeq && !string.IsNullOrEmpty(snap.EventText))
        {
            _lastSeenEventSeq = snap.EventSeq;
            _eventSeq = snap.EventSeq;
            _eventPopup = snap.EventText;
            _eventVisible = true;
            _eventExpiresUtc = DateTimeOffset.UtcNow.AddMilliseconds(950);
        }
        else if (_eventVisible && DateTimeOffset.UtcNow >= _eventExpiresUtc)
        {
            _eventVisible = false;
        }

        if (prevPhase != _phase)
        {
            _ = InvokeAsync(StateHasChanged);
        }
        else if (_hudRegion is not null)
        {
            _hudRegion.Refresh();
        }
        else
        {
            _ = InvokeAsync(StateHasChanged);
        }
    }

    [JSInvokable]
    public async Task OnRunComplete(PoZombieRunSummary summary)
    {
        if (_isDemo) return;

        _phase = "gameover";
        _score = summary.Score;
        _wave = summary.Wave;
        _kills = summary.Kills;
        _headshots = summary.Headshots;
        _elapsed = summary.SurvivalSeconds;
        _lastHeatmap = summary.Heatmap;
        _announcement = $"Game over! Wave {_wave}, {_score:N0} points, {_kills} kills.";

        var req = new PoZombieRunRequest(
            summary.Score,
            Math.Max(1, summary.Wave),
            Math.Max(0, summary.Kills),
            Math.Clamp(summary.Headshots, 0, Math.Max(0, summary.Kills)),
            Math.Max(0, summary.SurvivalSeconds));

        try
        {
            var res = await Api.SavePoZombieHighScoreAsync(req);
            _isNewBest = res.IsSaved;
        }
        catch
        {
            _isNewBest = false;
        }

        await InvokeAsync(StateHasChanged);
    }

    private async Task StartPlayAsync()
    {
        if (_module is null) return;
        _isNewBest = false;
        await _module.InvokeVoidAsync("start");
    }

    private async Task ResumeAsync()
    {
        if (_module is null) return;
        await _module.InvokeVoidAsync("setPaused", false);
    }

    private async Task RestartAsync()
    {
        if (_module is null) return;
        _isNewBest = false;
        await _module.InvokeVoidAsync("restart");
    }

    private async Task CycleWeatherAsync()
    {
        if (_module is not null) await _module.InvokeVoidAsync("cycleWeather");
    }

    private async Task ToggleFlashlightAsync()
    {
        if (_module is not null) await _module.InvokeVoidAsync("toggleFlashlight");
    }

    private async Task ToggleGhostAsync()
    {
        if (_module is not null) await _module.InvokeVoidAsync("toggleGhostReplay");
    }

    private async Task SwitchToSoloAsync()
    {
        _isDemo = false;
        _isNewBest = false;
        Navigation.NavigateTo("/pozombie/1player", replace: true);
        if (_module is not null) await _module.InvokeVoidAsync("setMode", "1player");
    }

    private async Task SwitchToDemoAsync()
    {
        _isDemo = true;
        Navigation.NavigateTo("/pozombie/demo", replace: true);
        if (_module is not null) await _module.InvokeVoidAsync("setMode", "demo");
    }

    private async Task TriggerReloadAsync()
    {
        if (_module is not null) await _module.InvokeVoidAsync("triggerReload");
    }

    // ── Mobile touch controls ───────────────────────────────────────────────

    private void OnStickStart(TouchEventArgs e)
    {
        if (e.Touches.Length == 0) return;
        _stickOriginX = e.Touches[0].ClientX;
        _stickOriginY = e.Touches[0].ClientY;
        _stickX = 0;
        _stickY = 0;
    }

    private async Task OnStickMove(TouchEventArgs e)
    {
        if (e.Touches.Length == 0 || _module is null) return;
        var dx = e.Touches[0].ClientX - _stickOriginX;
        var dy = e.Touches[0].ClientY - _stickOriginY;
        const double maxR = 42;
        var dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist > maxR) { dx = dx / dist * maxR; dy = dy / dist * maxR; }
        _stickX = dx;
        _stickY = dy;
        await _module.InvokeVoidAsync("setTouchMove", dx / maxR, -dy / maxR);
    }

    private async Task OnStickEnd(TouchEventArgs _)
    {
        _stickX = 0;
        _stickY = 0;
        if (_module is not null) await _module.InvokeVoidAsync("setTouchMove", 0, 0);
    }

    private void OnLookStart(TouchEventArgs e)
    {
        if (e.Touches.Length == 0) return;
        _lookActive = true;
        _lookLastX = e.Touches[0].ClientX;
        _lookLastY = e.Touches[0].ClientY;
    }

    private async Task OnLookMove(TouchEventArgs e)
    {
        if (!_lookActive || e.Touches.Length == 0 || _module is null) return;
        var x = e.Touches[0].ClientX;
        var y = e.Touches[0].ClientY;
        var dx = x - _lookLastX;
        var dy = y - _lookLastY;
        _lookLastX = x;
        _lookLastY = y;
        await _module.InvokeVoidAsync("addTouchLook", dx, dy);
    }

    private void OnLookEnd(TouchEventArgs _) => _lookActive = false;

    private async Task OnFireDown(TouchEventArgs _)
    {
        if (_module is not null) await _module.InvokeVoidAsync("setTouchFire", true);
    }

    private async Task OnFireUp(TouchEventArgs _)
    {
        if (_module is not null) await _module.InvokeVoidAsync("setTouchFire", false);
    }

    private static string FormatTime(double seconds)
    {
        var total = Math.Max(0, (int)Math.Floor(seconds));
        return $"{total / 60}:{total % 60:00}";
    }

    public async ValueTask DisposeAsync()
    {
        if (_module is not null)
        {
            try { await _module.InvokeVoidAsync("dispose"); } catch { /* navigating away */ }
            try { await _module.DisposeAsync(); } catch { /* noop */ }
            _module = null;
        }
        _dotNetRef?.Dispose();
        _dotNetRef = null;
        GC.SuppressFinalize(this);
    }

    public sealed class PoZombieKillFeedItem
    {
        public int Id { get; set; }
        public string Text { get; set; } = "";
        public bool Headshot { get; set; }
        public bool Knife { get; set; }
    }

    public sealed class PoZombieMapDot
    {
        public int X { get; set; }
        public int Y { get; set; }
        public bool Head { get; set; }
        public bool Knife { get; set; }
        public double T { get; set; }
    }

    public sealed class PoZombieHeatmapSummary
    {
        public int SvgWidth { get; set; } = 220;
        public int SvgHeight { get; set; } = 160;
        public string PathPoints { get; set; } = "";
        public List<PoZombieMapDot>? KillDots { get; set; }
        public PoZombieMapDot? AmmoEmptyDot { get; set; }
        public PoZombieMapDot? DeathDot { get; set; }
        public int KnifeKills { get; set; }
        public int HeadshotPct { get; set; }
        public string CoachTip { get; set; } = "";
    }

    public sealed class PoZombieHudSnapshot
    {
        public string Mode { get; set; } = "1player";
        public string Phase { get; set; } = "intro";
        public int Hp { get; set; } = 100;
        public int Wave { get; set; } = 1;
        public int Score { get; set; }
        public int Kills { get; set; }
        public int Headshots { get; set; }
        public int Streak { get; set; }
        public double Elapsed { get; set; }
        public string WeaponName { get; set; } = "Pistol";
        public int Ammo { get; set; } = 50;
        public int MaxAmmo { get; set; } = 50;
        public bool IsMelee { get; set; }
        public bool KnifeFlash { get; set; }
        public bool InfiniteReserve { get; set; }
        public bool Reloading { get; set; }
        public double GraceRemaining { get; set; }
        public int ActiveZombies { get; set; }
        public double DamageFlash { get; set; }
        public double HealFlash { get; set; }
        public int HitMarker { get; set; }
        public string HitDir { get; set; } = "";
        public string WeatherId { get; set; } = "autumn";
        public string WeatherLabel { get; set; } = "Crisp Autumn";
        public bool FlashlightOn { get; set; }
        public bool GhostEnabled { get; set; } = true;
        public string WaveBanner { get; set; } = "";
        public string EventText { get; set; } = "";
        public int EventSeq { get; set; }
        public List<PoZombieKillFeedItem>? KillFeed { get; set; }
        public int DemoRestartIn { get; set; }
    }

    public sealed class PoZombieRunSummary
    {
        public int Score { get; set; }
        public int Wave { get; set; } = 1;
        public int Kills { get; set; }
        public int Headshots { get; set; }
        public double SurvivalSeconds { get; set; }
        public PoZombieHeatmapSummary? Heatmap { get; set; }
    }
}
