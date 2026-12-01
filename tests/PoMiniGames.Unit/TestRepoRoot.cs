using System.Reflection;

namespace PoMiniGames.Unit;

/// <summary>
/// Repository root stamped into the test assembly by MSBuild (<c>Directory.Build.props</c>),
/// so tests never walk parent directories or break under <c>--artifacts-path</c>.
/// </summary>
internal static class TestRepoRoot
{
    public static string Path { get; } =
        typeof(TestRepoRoot).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == "RepoRoot")?.Value
        ?? throw new InvalidOperationException("RepoRoot assembly metadata was not stamped by MSBuild.");
}
