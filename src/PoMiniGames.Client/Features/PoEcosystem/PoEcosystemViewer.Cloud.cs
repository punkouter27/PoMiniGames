using PoMiniGames.Client.Features.PoEcosystem.Models;
using PoMiniGames.Client.Services.Ui;

namespace PoMiniGames.Client.Features.PoEcosystem;

/// <summary>Cloud slots, gallery visits, thumbnails, keyframes, and printable journal helpers for <see cref="PoEcosystemViewer"/>.</summary>
public partial class PoEcosystemViewer
{
    private async Task RefreshCloudAsync(bool quiet = false)
    {
        if (_cloudBusy) return;
        _cloudBusy = true;
        await InvokeAsync(StateHasChanged);
        var worlds = Api.ListWorldsAsync();
        var gallery = Api.GalleryAsync();
        await Task.WhenAll(worlds, gallery);
        _worlds = worlds.Result;
        _gallery = gallery.Result;
        if (!quiet) _cloudMessage = "Cloud refreshed.";
        _cloudBusy = false;
        await InvokeAsync(StateHasChanged);
    }

    private Task SaveToCloudAsync(string slot)
    {
        if (_stats is null || _cloudBusy || ReadOnly) return Task.CompletedTask;
        _cloudBusy = true;
        _cloudMessage = "Packing the island…";
        return Interop.ExportSnapshotAsync(slot).AsTask();
    }

    private void OnSnapshotExported(string slot, byte[] bytes) => _ = UploadAsync(slot, bytes);

    private async Task UploadAsync(string slot, byte[] bytes)
    {
        try
        {
            if (_stats is null) return;
            var name = $"Year {_stats.Year} · {_stats.Alive} alive";
            var saved = await Api.SaveWorldAsync(slot, name, int.TryParse(_seedInput, out var s) ? s : 0, _stats.Year, _stats.Tick, _stats.Counts, bytes);
            _cloudMessage = saved is null ? "The cloud did not accept the save. Try again in a moment." : $"Saved to slot {slot} ({bytes.Length / 1024} KB).";
            if (saved is not null) _worlds = await Api.ListWorldsAsync();
        }
        finally
        {
            _cloudBusy = false;
            await InvokeAsync(StateHasChanged);
        }
    }

    private async Task LoadFromCloudAsync(string slot)
    {
        if (_cloudBusy) return;
        _cloudBusy = true;
        _cloudMessage = "Fetching the island…";
        await InvokeAsync(StateHasChanged);
        var bytes = await Api.LoadWorldAsync(slot);
        if (bytes is null) _cloudMessage = "That world could not be fetched.";
        else
        {
            _log.Clear();
            _dashboardOpen = false;
            _visiting = false;
            await Interop.ImportSnapshotAsync(bytes, ephemeral: true);
            _cloudMessage = null;
        }
        _cloudBusy = false;
        await InvokeAsync(StateHasChanged);
    }

    private async Task DeleteFromCloudAsync(string slot)
    {
        if (_cloudBusy) return;
        _cloudBusy = true;
        var ok = await Api.DeleteWorldAsync(slot);
        _cloudMessage = ok ? $"Slot {slot} cleared." : "Could not delete that world.";
        if (ok) _worlds = await Api.ListWorldsAsync();
        _cloudBusy = false;
        await InvokeAsync(StateHasChanged);
    }

    private async Task ShareAsync(string slot, bool isPublic)
    {
        if (_cloudBusy) return;
        _cloudBusy = true;
        var meta = await Api.ShareWorldAsync(slot, isPublic);
        _cloudMessage = meta is null ? "Sharing failed." : isPublic ? "Shared to the gallery." : "No longer public.";
        if (meta is not null) { _worlds = await Api.ListWorldsAsync(); _gallery = await Api.GalleryAsync(); }
        _cloudBusy = false;
        await InvokeAsync(StateHasChanged);
    }

    private async Task ShareLinkAsync(string code, string name)
    {
        var url = Navigation.ToAbsoluteUri($"poecosystem?island={Uri.EscapeDataString(code)}").ToString();
        var result = await Interop.ShareLinkAsync($"Ecosystem · {name}", "A living island — watch it without changing it.", url);
        _cloudMessage = result switch { "shared" => null, "copied" => "Link copied.", _ => $"Copy this link: {url}" };
        if (result == "copied") Toasts.Show("Link copied.", ToastType.Success);
        await InvokeAsync(StateHasChanged);
    }

    private async Task VisitAsync(string code)
    {
        if (_cloudBusy) return;
        _cloudBusy = true;
        _cloudMessage = "Sailing over…";
        await InvokeAsync(StateHasChanged);
        var bytes = await Api.GalleryBytesAsync(code);
        if (bytes is null)
        {
            _cloudMessage = "That island is no longer shared.";
            if (!_dashboardOpen) Toasts.Show("That island is no longer shared.", ToastType.Warning);
        }
        else
        {
            _log.Clear();
            _dashboardOpen = false;
            _visiting = true;
            await Interop.ImportSnapshotAsync(bytes, ephemeral: true);
            _cloudMessage = null;
        }
        _cloudBusy = false;
        await InvokeAsync(StateHasChanged);
    }

    private async Task LoadThumbsAsync(int[] seeds)
    {
        var wanted = seeds.Where(s => _thumbs.TryAdd(s, "")).ToArray();
        foreach (var seed in wanted)
        {
            _thumbs[seed] = await Interop.IslandThumbAsync(seed);
            await InvokeAsync(StateHasChanged);
            await Task.Yield();
        }
    }

    private Task OpenKeyframeAsync(int year)
    {
        if (year == _past) return Task.CompletedTask;
        _log.Clear();
        _dashboardOpen = false;
        return Interop.OpenKeyframeAsync(year).AsTask();
    }

    private Task ReturnHomeAsync()
    {
        _log.Clear();
        _dashboardOpen = false;
        _visiting = false;
        return Interop.NewWorldAsync(_seedInput).AsTask();
    }

    private Task PrintJournalAsync()
    {
        var stats = _stats;
        var counts = stats?.Counts is { Length: EcoSpeciesInfo.Count } c
            ? string.Join(" · ", Enumerable.Range(0, EcoSpeciesInfo.Count).Select(s => $"{c[s]} {EcoSpeciesInfo.PluralOf(s).ToLowerInvariant()}"))
            : "";
        var journal = new EcoJournalPrint(
            Title: $"Field journal — the {stats?.Tech?.Tribe ?? "island"} island",
            Subtitle: $"Seed {_seed} · year {stats?.Year ?? 0} · printed {DateTime.Now:d MMMM yyyy}",
            Counts: counts,
            Landmarks: (_history?.Landmarks ?? []).Select(l => $"Year {l.Year}: {l.Text}").ToArray(),
            Notes: []);
        return Interop.PrintJournalAsync(journal).AsTask();
    }
}
