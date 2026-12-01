using Microsoft.AspNetCore.Components;
using Radzen;

namespace PoMiniGames.Client.Features.Shared;

/// <summary>
/// The one way the app opens and closes centred Radzen dialogs (start card, pause card, game over, Mule
/// standings, Fighter studio). Radzen's <see cref="DialogService.Close"/> closes whichever dialog is on top
/// and its <c>OnClose</c> fires for every dialog, so two cards that overlap for one render (Back to start
/// opens the start card while the pause card is still being torn down) used to close each other: the pause
/// card's dispose shut the brand-new start card and stayed on screen itself. Here every dialog has a
/// handle and <see cref="Close"/> closes exactly that one; one under others is closed by closing the
/// ones above it, then reopening them (their content is the owner's live render fragment, so nothing is
/// lost).
/// </summary>
public sealed class PoModalStack : IDisposable
{
    private readonly DialogService _dialogs;
    private readonly List<Handle> _open = [];
    private int _closing;

    public PoModalStack(DialogService dialogs)
    {
        _dialogs = dialogs;
        _dialogs.OnClose += OnRadzenClose;
    }

    /// <summary>An open dialog. Opaque to callers.</summary>
    public sealed class Handle
    {
        internal Handle(string title, RenderFragment<DialogService> content, DialogOptions options, Action? onClosed) =>
            (Title, Content, Options, OnClosed) = (title, content, options, onClosed);

        internal string Title { get; }
        internal RenderFragment<DialogService> Content { get; }
        internal DialogOptions Options { get; }
        internal Action? OnClosed { get; }
    }

    /// <summary>Opens a dialog on top. <paramref name="onClosed"/> runs once when it closes, however it closes.</summary>
    public Handle Open(string title, RenderFragment<DialogService> content, DialogOptions options, Action? onClosed = null)
    {
        var handle = new Handle(title, content, options, onClosed);
        _open.Add(handle);
        _ = _dialogs.OpenAsync(title, content, options);
        return handle;
    }

    public bool IsOpen(Handle? handle) => handle is not null && _open.Contains(handle);

    /// <summary>Closes this dialog and only this one. A handle that is already closed is ignored.</summary>
    public void Close(Handle? handle)
    {
        if (handle is null) return;
        var index = _open.IndexOf(handle);
        if (index < 0) return;
        var above = _open.GetRange(index + 1, _open.Count - index - 1);
        _closing++;
        try
        {
            for (var i = 0; i <= above.Count; i++) _dialogs.Close();
        }
        finally { _closing--; }
        _open.RemoveRange(index, _open.Count - index);
        foreach (var reopened in above)
        {
            _open.Add(reopened);
            _ = _dialogs.OpenAsync(reopened.Title, reopened.Content, reopened.Options);
        }
        handle.OnClosed?.Invoke();
    }

    /// <summary>Re-renders the open dialogs' content.</summary>
    public void Refresh()
    {
        if (_open.Count > 0) _dialogs.Refresh();
    }

    /// <summary>
    /// Re-issues OpenAsync for a handle whose underlying RadzenDialog was cleared during
    /// a synchronous NavigationManager.LocationChanged sweep without firing OnClose.
    /// </summary>
    public void Reopen(Handle? handle)
    {
        if (handle is null) return;
        if (!_open.Contains(handle)) _open.Add(handle);
        _ = _dialogs.OpenAsync(handle.Title, handle.Content, handle.Options);
    }

    // A close Radzen made by itself (Esc on a dialog that allows it) took the top dialog.
    private void OnRadzenClose(dynamic? _)
    {
        if (_closing > 0 || _open.Count == 0) return;
        var top = _open[^1];
        _open.RemoveAt(_open.Count - 1);
        top.OnClosed?.Invoke();
    }

    public void Dispose() => _dialogs.OnClose -= OnRadzenClose;
}
