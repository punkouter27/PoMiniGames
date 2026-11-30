using System.Runtime.CompilerServices;

namespace PoMiniGames.Shared.Games.PoMule;

/// <summary>
/// How much an AI colonist is willing to pay for the plot on the auction block, found by Monte
/// Carlo rollouts instead of a flat share of its purse.
/// </summary>
/// <remarks>
/// For the plot on the block the colonist samples <see cref="Samples"/> seeded outcomes: what
/// the plot will be worth to it (output over the months left, plus what land and a M.U.L.E. add
/// to Net Worth, less outfitting) and how high the strongest rival will climb (each rival's
/// own bidding rule, <see cref="PoMuleAi.LegacyAuctionLimit"/>, with noise). Every candidate
/// bid on the auction's ten-credit steps is replayed against all the samples with the real
/// auction rule (the highest bid wins and pays one step over the runner-up). It keeps the bid
/// with the best expected value less a quarter of its standard deviation, never one that would
/// leave too little for the M.U.L.E. and outfit the plot needs, and never more than its cash.
/// <para>
/// Everything is integer arithmetic on a private <see cref="PoMuleRng"/> seeded from the match
/// seed, the month, the plot and the seat, so the answer is the same on every machine and on
/// the server's replay, and it never touches the match's own random stream. The work (a few
/// thousand multiplications) is done once per colonist per plot and cached for the auction.
/// </para>
/// </remarks>
public static class PoMuleBidding
{
    public const int Samples = 64;

    /// <summary>Percent more than its price a credit of cash is worth to a colonist (it could have bought a M.U.L.E.).</summary>
    private const int CashPremiumPercent = 15;

    private static readonly ConditionalWeakTable<MatchState, Dictionary<(int Plot, int Seat, int Cash, int Month), int>> Cache = [];

    /// <summary>The highest bid this colonist will walk up to for the plot on the block.</summary>
    public static int Limit(MatchState match, int seat)
    {
        var plot = match.AuctionPlot;
        var cash = match.Players[seat].Cash;
        var memo = Cache.GetOrCreateValue(match);
        var key = (plot, seat, cash, match.Month);
        lock (memo)
        {
            if (memo.TryGetValue(key, out var cached)) return cached;
            var limit = Compute(match, seat, plot, cash);
            if (memo.Count > 64) memo.Clear();
            memo[key] = limit;
            return limit;
        }
    }

    /// <summary>What owning the plot is worth to this colonist, in credits, before the price is paid.</summary>
    public static int PlotValue(MatchState match, int seat, int plot)
    {
        var months = Math.Max(0, PoMuleTuning.Months - match.Month);
        var best = 0;
        var bestGood = 0;
        for (var g = 0; g < 4; g++)
        {
            var units = PoMuleAi.ExpectedYield(match, seat, plot, (Good)g);
            if (units <= 0) continue;
            var perMonth = units * PoMuleAi.ForecastFor(match, (Good)g).Price;
            // Food and Energy are worth their price only when the colony actually needs more of them.
            if (g < 2) perMonth = perMonth * 3 / 4;
            if (perMonth > best) (best, bestGood) = (perMonth, g);
        }
        var production = months * best * 60 / 100;
        var upkeep = match.Store.MulePrice + PoMuleTuning.OutfitCost[bestGood];
        return PoMuleTuning.LandValue + PoMuleTuning.MuleValue - upkeep + production;
    }

    private static int Compute(MatchState match, int seat, int plot, int cash)
    {
        var floor = PoMuleLand.AuctionFloor;
        var step = PoMuleTuning.AuctionStep;
        if (plot < 0) return floor;

        var value = PlotValue(match, seat, plot);
        // Keep what a M.U.L.E. and its outfit cost, plus a little Food money, out of the bid.
        var reserve = match.Store.MulePrice + PoMuleTuning.OutfitCost[(int)Good.Energy] + 4 * match.Store.Price[(int)Good.Food];
        var ceiling = Math.Min(cash - reserve, value * 100 / (100 + CashPremiumPercent)) / step * step;
        if (ceiling < PoMuleTuning.AuctionOpeningBid) return floor;

        var rng = new PoMuleRng(Mix(match.Seed, match.Month, plot, seat));
        var rivals = new List<int>();
        for (var r = 0; r < match.Players.Length; r++)
        {
            if (r == seat || match.Players[r].Cash < PoMuleTuning.AuctionOpeningBid) continue;
            rivals.Add(PoMuleAi.LegacyAuctionLimit(match, r, plot));
        }

        // Samples: the strongest rival's bid (to the step, never below the floor) and how the plot turns out.
        var top = new int[Samples];
        var worth = new int[Samples];
        for (var k = 0; k < Samples; k++)
        {
            var strongest = floor;
            foreach (var limit in rivals)
            {
                var noisy = limit * (70 + rng.Next(61)) / 100 / step * step;
                if (noisy > strongest) strongest = noisy;
            }
            top[k] = strongest;
            worth[k] = value * (85 + rng.Next(31)) / 100;
        }

        var bestBid = floor;
        var bestScore = long.MinValue;
        for (var bid = PoMuleTuning.AuctionOpeningBid; bid <= ceiling; bid += step)
        {
            long sum = 0, sumSquares = 0;
            for (var k = 0; k < Samples; k++)
            {
                long u = 0;
                if (bid >= top[k] + step)
                {
                    var price = Math.Max(PoMuleTuning.AuctionOpeningBid, top[k] + step);
                    u = worth[k] - price * (100 + CashPremiumPercent) / 100;
                }
                sum += u;
                sumSquares += u * u;
            }
            var mean = sum / Samples;
            var variance = Math.Max(0, sumSquares / Samples - mean * mean);
            var score = mean - ISqrt(variance) / 4;
            // At equal value the higher bid is as cheap (the winner pays the runner-up's price) and safer.
            if (score >= bestScore) (bestScore, bestBid) = (score, bid);
        }
        return bestScore > 0 ? bestBid : floor;
    }

    private static ulong Mix(ulong seed, int month, int plot, int seat)
    {
        var h = seed ^ 0xA0761D6478BD642FUL;
        h = (h ^ (ulong)(month + 1)) * 0x9E3779B97F4A7C15UL;
        h = (h ^ (ulong)(plot + 1)) * 0xBF58476D1CE4E5B9UL;
        h = (h ^ (ulong)(seat + 1)) * 0x94D049BB133111EBUL;
        return h ^ (h >> 31);
    }

    private static long ISqrt(long n)
    {
        if (n <= 0) return 0;
        var x = (long)Math.Sqrt(n);
        while (x * x > n) x--;
        while ((x + 1) * (x + 1) <= n) x++;
        return x;
    }
}
