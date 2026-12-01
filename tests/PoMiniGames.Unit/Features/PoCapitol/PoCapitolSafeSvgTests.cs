using FluentAssertions;
using PoMiniGames.Client.Features.PoCapitol;
using Xunit;

namespace PoMiniGames.Unit.Features.PoCapitol;

public sealed class PoCapitolSafeSvgTests
{
    /// <summary>Real output of js/pocapitol/report.js toSvg for a three-sample attempt.</summary>
    private const string Chart = """
<svg xmlns="http://www.w3.org/2000/svg" id="pocapitol-report-chart" viewBox="0 0 640 220" width="640" height="220" role="img"><title>Line integrity and crowd pressure over the attempt</title><rect width="640" height="220" fill="#0d1520"/><line x1="36" y1="194.0" x2="628" y2="194.0" stroke="#2a3d55" stroke-width="1"/><text x="30" y="197" fill="#7f95ad" font-size="9" text-anchor="end" font-family="monospace">0</text><line x1="36" y1="106.0" x2="628" y2="106.0" stroke="#2a3d55" stroke-width="1"/><text x="30" y="109" fill="#7f95ad" font-size="9" text-anchor="end" font-family="monospace">50</text><line x1="36" y1="18.0" x2="628" y2="18.0" stroke="#2a3d55" stroke-width="1"/><text x="30" y="21" fill="#7f95ad" font-size="9" text-anchor="end" font-family="monospace">100</text><line x1="36.0" y1="18" x2="36.0" y2="194" stroke="#c9a227" stroke-width="1" stroke-dasharray="3 3"/><line x1="272.8" y1="18" x2="272.8" y2="194" stroke="#c9a227" stroke-width="1" stroke-dasharray="3 3"/><text x="275.8" y="27" fill="#c9a227" font-size="8" font-family="monospace">1</text><polyline points="36.0,156.3 272.8,80.9 628.0,18.0" fill="none" stroke="#ff9f43" stroke-width="1.4" stroke-dasharray="4 3" opacity="0.9"/><polyline points="36.0,18.0 272.8,84.9 628.0,158.8" fill="none" stroke="#54a0ff" stroke-width="2"/><text x="36" y="212" fill="#7f95ad" font-size="9" font-family="monospace">0 min</text><text x="628" y="212" fill="#7f95ad" font-size="9" text-anchor="end" font-family="monospace">5 min</text><text x="628" y="27" fill="#54a0ff" font-size="9" text-anchor="end" font-family="monospace">— integrity</text><text x="628" y="38" fill="#ff9f43" font-size="9" text-anchor="end" font-family="monospace">- - pressure (max 14)</text></svg>
""";

    [Fact]
    public void TheReportChart_IsShown_AndAnythingElseIsNot()
    {
        PoCapitolSafeSvg.IsAllowed(Chart).Should().BeTrue();
        foreach (var svg in Rejected)
            PoCapitolSafeSvg.IsAllowed(svg).Should().BeFalse(svg);
    }

    private static readonly string[] Rejected =
    [
        "<svg xmlns=\"x\"><script>alert(1)</script></svg>",
        "<svg xmlns=\"x\"><a href=\"javascript&#58;alert(1)\"><text>x</text></a></svg>",
        "<svg xmlns=\"x\" onload=\"alert(1)\"></svg>",
        "<svg xmlns=\"x\"><rect fill=\"url(javascript&colon;x)\"/></svg>",
        "<svg xmlns=\"x\"><foreignObject><img src=x onerror=alert(1)></foreignObject></svg>",
        "<svg xmlns=\"x\"><text fill='red'>single quotes</text></svg>",
        "<svg xmlns=\"x\"><text>&lt;b&gt;</text></svg>",
        "<div>not svg</div>",
        "",
    ];
}
