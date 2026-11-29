using System.Text.RegularExpressions;

using Microsoft.AspNetCore.Components;

namespace PoMiniGames.Client.Features.PoCapitol;

/// <summary>
/// Lets through only the chart markup <c>js/pocapitol/report.js toSvg</c> writes, for the report's
/// Charts tab (rendered as a <see cref="MarkupString"/>). An allowlist: the elements and attributes
/// that function uses and nothing else, attribute values in double quotes, and no <c>&amp;</c>
/// anywhere, so no character reference can spell a URL scheme or a handler past the check (a
/// denylist of "&lt;script", "javascript:" and on*= did not stop <c>javascript&amp;#58;</c>).
/// Anything else and the chart is simply not shown.
/// </summary>
public static partial class PoCapitolSafeSvg
{
    private static readonly HashSet<string> Elements = ["svg", "title", "rect", "line", "text", "polyline"];

    private static readonly HashSet<string> Attributes =
    [
        "xmlns", "id", "viewBox", "width", "height", "role", "fill", "opacity", "x", "y", "x1", "y1", "x2", "y2",
        "points", "stroke", "stroke-width", "stroke-dasharray", "font-size", "font-family", "text-anchor",
    ];

    [GeneratedRegex("""\G<(/?)([a-z]+)((?:\s+[A-Za-z][A-Za-z0-9-]*="[^"<>&]*")*)\s*/?>""")]
    private static partial Regex Tag();

    [GeneratedRegex("""\s+([A-Za-z][A-Za-z0-9-]*)=""")]
    private static partial Regex AttributeName();

    public static MarkupString Render(string? svg) => IsAllowed(svg) ? new MarkupString(svg!.Trim()) : default;

    public static bool IsAllowed(string? svg)
    {
        if (string.IsNullOrWhiteSpace(svg)) return false;
        var s = svg.Trim();
        if (!s.StartsWith("<svg ", StringComparison.Ordinal)) return false;
        var at = 0;
        while (at < s.Length)
        {
            if (s[at] != '<')
            {
                var next = s.IndexOf('<', at);
                var end = next < 0 ? s.Length : next;
                if (s.AsSpan(at, end - at).IndexOfAny('&', '>') >= 0) return false;
                at = end;
                continue;
            }
            var tag = Tag().Match(s, at);
            if (!tag.Success || !Elements.Contains(tag.Groups[2].Value)) return false;
            foreach (Match a in AttributeName().Matches(tag.Groups[3].Value))
                if (!Attributes.Contains(a.Groups[1].Value)) return false;
            at += tag.Length;
        }
        return true;
    }
}
