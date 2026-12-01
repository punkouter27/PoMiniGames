using Microsoft.JSInterop;

namespace PoMiniGames.Client.Services.Ui;

/// <summary>
/// Logs a failure a page has already handled (it shows its own retry card or message).
/// <para>
/// Not <c>Console.Error.WriteLine</c>: Blazor WebAssembly routes .NET's stderr through a hook
/// that also opens the red "An unhandled error has occurred · Reload app" bar, so every handled
/// failure looked like a crash (Voxel Strike's "engine failed to start" card had the bar under it).
/// This writes to the browser's <c>console.error</c> directly, which errorReporter.js still
/// reports to the server.
/// </para>
/// </summary>
public static class ClientLog
{
    private static IJSInProcessRuntime? _js;

    /// <summary>Called once from Program.cs after the host is built.</summary>
    public static void SetJSRuntime(IJSRuntime js) => _js = js as IJSInProcessRuntime;

    public static void Error(string message)
    {
        try
        {
            if (_js is not null)
            {
                _js.InvokeVoid("console.error", message);
                return;
            }
        }
        catch (JSException)
        {
            // fall through to stdout
        }
        Console.WriteLine(message);
    }
}
