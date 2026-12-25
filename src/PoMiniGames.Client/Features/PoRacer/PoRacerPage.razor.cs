using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Routing;
using Microsoft.JSInterop;
using System.Runtime.InteropServices;
using PoMiniGames.Shared.Games;
using PoMiniGames.Client.Features.Shared;
using PoMiniGames.Client.Models;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;

namespace PoMiniGames.Client.Features.PoRacer;

public partial class PoRacerPage
{
    /// <summary>The route's mode segment (1player, multi, demo); <see cref="ApplyRouteAsync"/> reads the mode from the address itself.</summary>
    [Parameter] public string? Mode { get; set; }

    /// <summary>
    /// The online race in the address (<c>?code=</c>), read from the URL by <see cref="ApplyRouteAsync"/>.
    /// Not a [SupplyParameterFromQuery] parameter: see that method for why the page cannot wait
    /// for the framework to set it.
    /// </summary>
    private string? MatchCode { get; set; }
    private enum RacePhase { Start, Racing, Finished }
    private enum RaceMode { Solo, Online, Demo }
    /// <summary>Numbers per car in a pushed snapshot; js/poracer/snapshot.js STRIDE reads the same seventeen.</summary>
    private const int Stride = 17;
    private RacePhase _phase;
    private RaceMode _mode;
    private PoRacerSession? _session;
    private LobbyClient<PoRacerLobbyPlayer>? _lobby;
    private readonly CancellationTokenSource _lifetime = new();
    private CancellationTokenSource? _connecting;
    private DotNetObjectReference<PoRacerPage>? _reference;
    private PoButton? _resumeButton;
    private bool _disposed, _engineReady, _isStarting, _trial, _pauseOpen, _focusResume, _showResults;
    // The opening card (GameIntro) gates everything: no lobby seat is taken and no race is
    // joined until it is dismissed. _routed tells the first route apart from a later one.
    private bool _introDone, _routed;
    private string _playerName = "", _selectedTrackId = PoRacerCatalog.DefaultTrackId, _difficulty = "medium";
    private string? _error, _connectionStatus, _submitStatus;
    private string _announcement = "", _gameCode = "";
    // What the race in progress actually is. The start card can change underneath it (the
    // server picks an online race's track), and results must describe the race that was run.
    private string _raceTrackId = PoRacerCatalog.DefaultTrackId;
    // The weather the server is racing this race in (PoRacerWeather); the HUD says so.
    private string _raceWeather = PoRacerWeather.Clear;
    private bool _raceTrial, _raceOnline;
    private double _previousBest;
    private int? _localCarId;
    private int _totalLaps = PoRacerCatalog.TotalLaps;
    private double _elapsed;
    private int _countdown, _countdownMs, _hudKey;
    private bool _raceStarted;
    private IReadOnlyList<PoRacerCarState> _cars = [];
    private byte[] _snapshotBytes = [];
    private IReadOnlyList<PoRacerCarInfo> _roster = [];
    private Dictionary<string, double> _bests = [];
    private PoRacerCarState? Player => _cars.FirstOrDefault(c => c.Id == _localCarId);
    private PoRacerCarCustomization _customization = PoRacerCarCustomization.Default;
    private PoRacerFinalResult? _result;
    private PoRacerScoreDto? _score;
    private bool _submitting;

    /// <summary>Start lamps lit, 0-5: one per half second, all five held for the last half second.</summary>
    private int Lit => _raceStarted ? 0 : Math.Clamp((3000 - _countdownMs) / 500, 0, 5);
    /// <summary>Only a solo race can stop its clock; a shared one keeps running under the menu.</summary>
    private bool CanPause => !IsDemo && !_raceOnline;
    private bool IsDemo => _mode == RaceMode.Demo;

    protected override void OnInitialized()
    {
        _playerName = PlayerNameService.GetPlayerName();
        _selectedTrackId = PoRacerPreferences.LoadTrack();
        _customization = PoRacerPreferences.LoadCustomization();
        _difficulty = PoRacerPreferences.LoadDifficulty();
        _trial = PoRacerPreferences.LoadTrial();
        _bests = PoRacerPreferences.LoadBests();
        Nav.LocationChanged += OnLocationChanged;
    }

    protected override Task OnInitializedAsync() => ApplyRouteAsync();

    private void OnLocationChanged(object? sender, LocationChangedEventArgs e) => _ = InvokeAsync(ApplyRouteAsync);

    /// <summary>
    /// Read the mode and the race code off the address. The four routes are one component with
    /// no route parameters, so moving between /1player, /multi and /demo changes nothing the
    /// framework would call OnParametersSet for (a query parameter is only re-supplied when
    /// the query string itself changes). The tabs therefore did nothing at all in-app; this
    /// listens for the navigation itself.
    /// </summary>
    private async Task ApplyRouteAsync()
    {
        var uri = new Uri(Nav.Uri);
        // On the way out to another page: this component is about to be disposed.
        if (_disposed || !uri.AbsolutePath.StartsWith("/poracer", StringComparison.OrdinalIgnoreCase)) return;
        var mode = uri.AbsolutePath.Contains("/poracer/demo", StringComparison.OrdinalIgnoreCase) ? RaceMode.Demo
            : uri.AbsolutePath.Contains("/poracer/multi", StringComparison.OrdinalIgnoreCase) ? RaceMode.Online
            : RaceMode.Solo;
        if (mode != RaceMode.Online) MatchCode = null;
        var changed = mode != _mode;
        _mode = mode;
        // Another mode of this page, reached in place (leaving the lobby lands on the solo
        // card): that mode's own card opens.
        if (changed && _routed) ReopenIntro();
        _routed = true;
        if (_engineReady && changed && _phase != RacePhase.Start) await ResetAsync();
        await SyncModeAsync();
        if (!_disposed) StateHasChanged();
    }

    protected override async Task OnAfterRenderAsync(bool firstRender)
    {
        if (_focusResume)
        {
            _focusResume = false;
            try { if (_resumeButton is not null) await _resumeButton.Element.FocusAsync(); } catch (JSException) { /* the menu closed again before it rendered */ }
        }
        if (!firstRender) return;
        _reference = DotNetObjectReference.Create(this);
        try
        {
            _engineReady = await JS.InvokeAsync<bool>("loadEngine", "poracer");
            if (!_engineReady) { _error = "The track could not load. Reload this page to try again."; StateHasChanged(); return; }
            await JS.InvokeVoidAsync("PoRacer.start", "racerCanvas", _reference);
            StateHasChanged();
            await SyncModeAsync();
        }
        catch (JSException)
        {
            _error = "The track could not load. Reload this page to try again.";
            StateHasChanged();
        }
    }

    /// <summary>
    /// Bring the connections in line with the tab being shown: the Online tab holds a lobby seat
    /// (until its race starts); a solo race, a demo and a joined online race start.
    /// </summary>
    private async Task SyncModeAsync()
    {
        var wantsLobby = _introDone && _mode == RaceMode.Online && string.IsNullOrWhiteSpace(MatchCode) && _phase == RacePhase.Start;
        if (!_introDone || !_engineReady || _phase != RacePhase.Start || _isStarting) return;
        if (IsDemo) Kiosk.SetCurrent("poracer-demo");
        // Everything but the lobby races as soon as the card is gone and the track is loaded,
        // whichever comes second.
        if (!wantsLobby) await StartRaceAsync();
    }

    // ── Online lobby ──────────────────────────────────────────────────────

    private Task OnLobbyClient(LobbyClient<PoRacerLobbyPlayer> lobby)
    {
        _lobby = lobby;
        lobby.EventReceived += ev => ToastService.Show(ev.Message, ev.Kind == "left" ? ToastType.Warning : ToastType.Info);
        return Task.CompletedTask;
    }

    // Start the multiplayer race in place without exposing an internal match code in the URL.
    private async Task OnLobbyStarted(OnlineLobbyStart start)
    {
        MatchCode = start.MatchCode;
        await SyncModeAsync();
        if (!_disposed) StateHasChanged();
    }

    private void LeaveLobby() => Nav.NavigateTo("/poracer/1player");

    // ── Start card ────────────────────────────────────────────────────────

    private string IntroObjective => _mode switch
    {
        RaceMode.Demo => $"{PoRacerCatalog.SoloCarCount} bots, {PoRacerCatalog.TotalLaps} laps, nothing to drive.",
        RaceMode.Online => $"Race the room: up to {PoRacerCatalog.CarCount} drivers, bots in the empty seats. Your best lap goes on the board.",
        _ => $"{PoRacerCatalog.TotalLaps} laps round the circuit. Finish first, and set a lap worth keeping: your best one goes on the board.",
    };

    private async Task OnIntroStartAsync()
    {
        _introDone = true;
        StateHasChanged();
        await SyncModeAsync();
    }

    private void ReopenIntro()
    {
        _introDone = false;
    }

    private async Task StartRaceAsync()
    {
        if (_isStarting || !_engineReady || _disposed) return;
        _isStarting = true;
        _error = null;
        _connecting = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        _connecting.CancelAfter(TimeSpan.FromSeconds(10));
        var session = new PoRacerSession(Endpoints);
        _session = session;
        session.Joined += snapshot => InvokeAsync(async () =>
        {
            if (_disposed || !ReferenceEquals(_session, session)) return;
            try
            {
                await ApplyJoinAsync(snapshot);
            }
            catch (Exception ex) when (ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException)
            {
                if (!_disposed && ReferenceEquals(_session, session)) ClientLog.Error($"[PoRacer] join interop failed: {ex.Message}");
            }
        });
        session.SnapshotReceived += bytes => InvokeAsync(async () =>
        {
            if (_disposed || !ReferenceEquals(_session, session)) return;
            try
            {
                var hud = await JS.InvokeAsync<PoRacerRaceSnapshot?>("PoRacer.pushSnapshotMessage", bytes);
                if (hud is null || _disposed || !ReferenceEquals(_session, session)) return;
                await ApplySnapshotAsync(hud, pushed: true);
            }
            catch (Exception ex) when (ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException)
            {
                if (!_disposed && ReferenceEquals(_session, session)) ClientLog.Error($"[PoRacer] snapshot interop failed: {ex.Message}");
            }
        });
        session.RosterChanged += roster => InvokeAsync(async () =>
        {
            if (_disposed || !ReferenceEquals(_session, session)) return;
            try
            {
                await ApplyRosterAsync(roster);
            }
            catch (Exception ex) when (ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException)
            {
                if (!_disposed && ReferenceEquals(_session, session)) ClientLog.Error($"[PoRacer] roster interop failed: {ex.Message}");
            }
        });
        session.Finished += result => InvokeAsync(async () =>
        {
            if (_disposed || !ReferenceEquals(_session, session)) return;
            try
            {
                await FinishAsync(result);
            }
            catch (Exception ex) when (ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException)
            {
                if (!_disposed && ReferenceEquals(_session, session)) ClientLog.Error($"[PoRacer] finish interop failed: {ex.Message}");
            }
        });
        session.StatusChanged += status => InvokeAsync(() => { if (!_disposed) { _connectionStatus = status; StateHasChanged(); } });
        try
        {
            _raceOnline = !IsDemo && !string.IsNullOrWhiteSpace(MatchCode);
            _raceTrial = !IsDemo && !_raceOnline && _trial;
            _raceTrackId = _selectedTrackId;
            _gameCode = IsDemo ? "DEMO" : _raceOnline ? MatchCode! : "solo-" + Guid.NewGuid().ToString("N");
            await JS.InvokeVoidAsync("PoRacer.start", "racerCanvas", _reference);
            var options = new PoRacerJoinOptions
            {
                Mode = _raceTrial ? "trial" : "race",
                Difficulty = _difficulty,
                ColorHex = _customization.ColorHex,
                Livery = _customization.LiveryPattern,
            };
            await session.ConnectAsync(_gameCode, !IsDemo, _selectedTrackId, options, _connecting.Token);
            if (_result is null) _phase = RacePhase.Racing;
            await JS.InvokeVoidAsync("PoRacer.setInputEnabled", !IsDemo && _result is null);
        }
        catch (OperationCanceledException)
        {
            if (!_disposed) _error = "The connection timed out. Try starting the race again.";
            await session.DisposeAsync();
            if (ReferenceEquals(_session, session)) _session = null;
        }
        catch (Exception ex) when (ex is HttpRequestException or InvalidOperationException or Microsoft.AspNetCore.SignalR.HubException)
        {
            _error = "Could not join this race. Try again from the Online tab.";
            await session.DisposeAsync();
            if (ReferenceEquals(_session, session)) _session = null;
        }
        finally
        {
            _connecting?.Dispose();
            _connecting = null;
            _isStarting = false;
            // DisposeAsync skips a session that is still starting, so a page torn down mid-start
            // hands the cleanup to here; otherwise a connect that won the race leaks its hub.
            if (_disposed && ReferenceEquals(_session, session))
            {
                _session = null;
                await session.DisposeAsync();
            }
            // The start failed: the card comes back, with the reason on it.
            if (_error is not null && _phase == RacePhase.Start) ReopenIntro();
            if (!_disposed) StateHasChanged();
        }
    }

    // ── Race ──────────────────────────────────────────────────────────────

    private async Task ApplyJoinAsync(PoRacerRaceSnapshot snapshot)
    {
        if (_disposed) return;
        _localCarId = snapshot.LocalCarId;
        if (snapshot.Static is { } world)
        {
            _raceTrackId = world.TrackId;
            _totalLaps = world.TotalLaps;
            _raceWeather = world.Weather;
            await JS.InvokeVoidAsync("PoRacer.setStatic", world.CenterXY, world.TrackWidth, world.WallsXY,
                world.BoostPads, world.SurfaceZones, world.Theme, world.TotalLaps, world.Weather);
            if (_disposed) return;
            await ApplyRosterAsync(world.Roster);
        }
        if (_disposed) return;
        await ApplySnapshotAsync(snapshot);
    }

    private async Task ApplyRosterAsync(IReadOnlyList<PoRacerCarInfo> roster)
    {
        if (_disposed) return;
        _roster = roster;
        try { await JS.InvokeVoidAsync("PoRacer.setRoster", roster, _localCarId); }
        catch (Exception ex) when (_disposed && ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException) { return; }
        if (!_disposed) StateHasChanged();
    }

    private async Task ApplySnapshotAsync(PoRacerRaceSnapshot snapshot, bool pushed = false)
    {
        if (_disposed) return;
        _cars = snapshot.Cars;
        _elapsed = snapshot.ElapsedRaceTime;
        _countdown = snapshot.CountdownSeconds;
        _countdownMs = snapshot.CountdownMs;
        _raceStarted = snapshot.Started;

        if (!pushed)
        {
            // Join/rejoin still uses the typed snapshot; transfer its numbers without JSON.
            var byteCount = _cars.Count * Stride * sizeof(double);
            if (_snapshotBytes.Length != byteCount) _snapshotBytes = new byte[byteCount];
            var flat = MemoryMarshal.Cast<byte, double>(_snapshotBytes.AsSpan());
            for (var i = 0; i < _cars.Count; i++)
            {
                var c = _cars[i];
                var o = i * Stride;
                flat[o] = c.X; flat[o + 1] = c.Y; flat[o + 2] = c.Heading; flat[o + 3] = c.Speed;
                flat[o + 4] = c.BoostGlow; flat[o + 5] = c.SkidIntensity; flat[o + 6] = c.Damage;
                flat[o + 7] = c.Surface == "sand" ? 1 : 0;
                flat[o + 8] = c.Position; flat[o + 9] = c.Lap; flat[o + 10] = c.Finished ? 1 : 0;
                flat[o + 11] = c.Drafting ? 1 : 0; flat[o + 12] = c.Drift; flat[o + 13] = c.BoostTimer;
                flat[o + 14] = c.Slip; flat[o + 15] = c.TireHeat; flat[o + 16] = c.Draft;
            }
            var running = snapshot.Started && !snapshot.Paused && !snapshot.Finished;
            try
            {
                await JS.InvokeVoidAsync("PoRacer.pushBytes", snapshot.ServerTimeMs, snapshot.ElapsedRaceTime,
                    Player?.CurrentLapSeconds ?? 0, snapshot.CountdownMs, running, _snapshotBytes);
            }
            catch (Exception ex) when (_disposed && ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException)
            {
                return;
            }
        }
        if (_disposed) return;
        var me = Player;
        if (_raceStarted) await UpdateAudioAsync();

        // Speed and the two running clocks are written by the engine straight into the HUD,
        // so the page only has to render when something a person would call a change happens:
        // a lamp, a place, a lap, a lap time. That is a handful of renders a lap, not 20 Hz.
        var key = new HashCode();
        key.Add(_raceStarted); key.Add(Lit); key.Add(_countdown); key.Add(_elapsed < 0.9);
        foreach (var c in _cars) { key.Add(c.Id); key.Add(c.Position); key.Add(c.Lap); key.Add(c.Finished); }
        key.Add(me?.LastLapSeconds); key.Add(me?.BestLapSeconds);
        var hud = key.ToHashCode();
        if (hud == _hudKey) return;
        _hudKey = hud;
        StateHasChanged();
    }

    private async Task TogglePauseAsync()
    {
        if (_phase != RacePhase.Racing || _disposed) return;
        _pauseOpen = !_pauseOpen;
        _focusResume = _pauseOpen;
        await JS.InvokeVoidAsync("PoRacer.setInputEnabled", !_pauseOpen && !IsDemo);
        if (CanPause && _session is { } session) await session.SetPausedAsync(_pauseOpen);
        StateHasChanged();
    }

    [JSInvokable]
    public Task OnPauseKey() => InvokeAsync(TogglePauseAsync);

    private async Task FinishAsync(PoRacerFinalResult result)
    {
        if (_disposed || _result is not null) return;
        _result = result;
        _phase = RacePhase.Finished;
        _pauseOpen = false;
        try { await JS.InvokeVoidAsync("PoRacer.setInputEnabled", false); }
        catch (Exception ex) when (_disposed && ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException) { return; }
        if (_disposed) return;
        if (IsDemo)
        {
            StateHasChanged();
            return;
        }
        // The chequered wipe and the camera pulling back over the circuit run while the
        // result is recorded and the lap is saved; the results arrive when both are done.
        var hold = Task.Delay(await JS.InvokeAsync<int>("PoRacer.finish"), _lifetime.Token);
        StateHasChanged();

        var mine = result.Standings.FirstOrDefault(s => s.CarId == _localCarId);
        if (mine is not null)
        {
            // A time trial has no one to beat, so it moves no win/loss record.
            if (!_raceTrial)
            {
                var tier = _raceOnline ? Difficulty.Medium : Enum.Parse<Difficulty>(_difficulty, ignoreCase: true);
                await GameResults.RecordAsync("poracer", _playerName, tier, mine.Position == 1 ? GameResult.Win : GameResult.Loss);
            }
            if (double.IsFinite(mine.BestLapSeconds) && mine.BestLapSeconds > 0)
            {
                _previousBest = PoRacerPreferences.SaveBest(_raceTrackId, mine.BestLapSeconds);
                _bests = PoRacerPreferences.LoadBests();
                // The server stores the lap it timed for this race code; these numbers only
                // have to pass validation and tell it which race is meant.
                _score = new PoRacerScoreDto
                {
                    BestLapSeconds = mine.BestLapSeconds,
                    FinalPosition = mine.Position,
                    TrackId = _raceTrackId,
                    GameCode = _gameCode,
                    AchievedAtUtc = result.FinishedAtUtc
                };
            }
            await SubmitScoreAsync();
        }
        try { await hold; } catch (OperationCanceledException) { return; }
        // Restarted (or left) during the hold: these results belong to a race that is gone.
        if (_disposed || !ReferenceEquals(_result, result)) return;
        await JS.InvokeVoidAsync("PoRacer.reveal", _reference);
    }

    /// <summary>Called by the engine from inside its View Transition, so the results are the "after" picture.</summary>
    [JSInvokable]
    public void RevealResults()
    {
        if (_disposed || _result is null) return;
        _showResults = true;
        StateHasChanged();
    }

    private async Task SubmitScoreAsync()
    {
        if (_submitting || _score is null || _submitStatus is "Saved" or "Queued") return;
        _submitting = true;
        _submitStatus = "Saving";
        StateHasChanged();
        try
        {
            _submitStatus = await GameResults.SubmitPoRacerLapAsync(_score, _lifetime.Token);
        }
        finally { _submitting = false; if (!_disposed) StateHasChanged(); }
    }

    [JSInvokable]
    public Task OnInputChange(bool up, bool down, bool left, bool right, bool space, double steer, double throttle, double brake) =>
        _session?.SendInputAsync(new PoRacerInput
        {
            Up = up,
            Down = down,
            Left = left,
            Right = right,
            Space = space,
            Steer = steer,
            Throttle = throttle,
            Brake = brake,
        }) ?? Task.CompletedTask;

    /// <summary>Back to the start card: drop the race connection and every trace of the race on this page.</summary>
    private async Task ResetAsync()
    {
        _connecting?.Cancel();
        if (_session is { } session) { _session = null; await session.DisposeAsync(); }
        try { await JS.InvokeVoidAsync("PoRacer.stop"); }
        catch (Exception ex) when (ex is JSException or JSDisconnectedException or ObjectDisposedException or OperationCanceledException) { }
        _phase = RacePhase.Start;
        _cars = [];
        _roster = [];
        _result = null;
        _score = null;
        _submitStatus = null;
        _localCarId = null;
        _elapsed = 0;
        _countdown = _countdownMs = _hudKey = 0;
        _raceStarted = _pauseOpen = _showResults = false;
        _previousBest = 0;
        _connectionStatus = null;
        _announcement = "";
        _lastLap = _lastPosition = 0;
    }

    private async Task RestartRaceAsync()
    {
        if (_isStarting) { _connecting?.Cancel(); return; }
        await ResetAsync();
        // An online race is left through the lobby it came from: dropping the code from the
        // address re-renders this page on its lobby, which takes a seat again. Solo and
        // demo reopen the opening card (a demo then starts itself again).
        if (!string.IsNullOrWhiteSpace(MatchCode)) Nav.NavigateTo("/poracer/multi");
        else ReopenIntro();
        StateHasChanged();
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;
        Nav.LocationChanged -= OnLocationChanged;
        await _lifetime.CancelAsync();
        var session = _session;
        _session = null;
        if (!_isStarting && session is not null) await session.DisposeAsync();
        try { await JS.InvokeVoidAsync("PoRacer.stop"); } catch (Exception ex) when (ex is JSDisconnectedException or JSException or ObjectDisposedException or OperationCanceledException) { }
        _reference?.Dispose();
        _lifetime.Dispose();
        GC.SuppressFinalize(this);
    }
}
