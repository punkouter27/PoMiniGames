using FluentAssertions;
using PoMiniGames.Shared.Games.PoMule;

namespace PoMiniGames.Unit;

/// <summary>The Monte Carlo land-auction bids (<see cref="PoMuleBidding"/>) against the old flat-share rule.</summary>
public sealed class PoMuleBiddingTests(ITestOutputHelper output)
{
    private static MatchState Auction(ulong seed, int month, int cash)
    {
        var match = MatchState.New(seed, humanSpecies: null);
        match.Month = month;
        foreach (var p in match.Players) p.Cash = cash;
        var plot = Enumerable.Range(0, match.Owner.Length).First(i => PoMuleLand.Claimable(match, i));
        PoMuleLand.OpenAuction(match, plot);
        return match;
    }

    [Fact]
    public void Bids_Rules()
    {
        Bids_AreDeterministicFromTheMatchSeed_AndDoNotTouchTheMatchRandomStream();
        Bids_NeverExceedTheColonistsMoney_AndKeepBackWhatAMuleCosts();
        RolloutBidders_BeatTheFlatShareRule_HeadToHeadOverManySeeds();
    }

    private static void Bids_AreDeterministicFromTheMatchSeed_AndDoNotTouchTheMatchRandomStream()
    {
        var a = Auction(41, 4, 1_200);
        var b = Auction(41, 4, 1_200);
        var before = a.Rng.State;

        for (var seat = 0; seat < a.Players.Length; seat++)
        {
            PoMuleAi.AuctionLimit(a, seat).Should().Be(PoMuleAi.AuctionLimit(b, seat), $"seat {seat}");
            PoMuleAi.AuctionLimit(a, seat).Should().Be(PoMuleAi.AuctionLimit(a, seat), "cached for the auction");
        }
        a.Rng.State.Should().Be(before);

        var other = Auction(42, 4, 1_200);
        Enumerable.Range(0, 16).Select(s => PoMuleAi.AuctionLimit(other, s))
            .Should().NotEqual(Enumerable.Range(0, 16).Select(s => PoMuleAi.AuctionLimit(a, s)), "another seed is another match");
    }

    private static void Bids_NeverExceedTheColonistsMoney_AndKeepBackWhatAMuleCosts()
    {
        var bids = 0;
        for (ulong seed = 1; seed <= 30; seed++)
        {
            foreach (var cash in new[] { 0, 100, 160, 300, 700, 1_500, 6_000 })
            {
                var match = Auction(seed, 2 + (int)(seed % 6) * 2, cash);
                for (var seat = 0; seat < match.Players.Length; seat++)
                {
                    var limit = PoMuleAi.AuctionLimit(match, seat);
                    if (limit >= PoMuleTuning.AuctionOpeningBid)
                    {
                        bids++;
                        limit.Should().BeLessThanOrEqualTo(cash - match.Store.MulePrice, $"seed {seed} cash {cash}");
                    }
                    else
                    {
                        limit.Should().Be(PoMuleLand.AuctionFloor, "a colonist that will not bid stays at the floor");
                    }
                }
            }
        }
        bids.Should().BeGreaterThan(100, "rich colonists do bid");
    }

    private void RolloutBidders_BeatTheFlatShareRule_HeadToHeadOverManySeeds()
    {
        const int seeds = 150;
        double newWorth = 0, oldWorth = 0;
        int newWins = 0, oldWins = 0, seatPairs = 0;
        for (ulong seed = 1; seed <= seeds; seed++)
        {
            foreach (var swap in new[] { 0, 1 })
            {
                var match = PoMuleMatch.New(seed, humanSpecies: null, headless: true, fast: true);
                // Even seats bid by rollouts and odd seats by the old rule (swapped on the second run).
                var legacy = 0;
                for (var s = 0; s < PoMuleTuning.Seats; s++)
                    if ((s + swap) % 2 == 1) legacy |= 1 << s;
                match.State.LegacyBidMask = legacy;
                while (match.State.Phase != Phase.Finished) match.Advance(50);

                var standings = PoMuleScoring.Standings(match.State);
                double nSum = 0, oSum = 0;
                int nCount = 0, oCount = 0;
                foreach (var st in standings)
                {
                    if ((legacy >> st.Seat & 1) != 0) { oSum += st.NetWorth; oCount++; }
                    else { nSum += st.NetWorth; nCount++; }
                }
                newWorth += nSum / nCount;
                oldWorth += oSum / oCount;
                if ((legacy >> standings[0].Seat & 1) != 0) oldWins++; else newWins++;
                seatPairs++;
            }
        }

        var summary = $"over {seatPairs} matches ({seeds} seeds x 2 swaps): mean final Net Worth rollouts {newWorth / seatPairs:F0} vs flat-share {oldWorth / seatPairs:F0}; match winner bid by rollouts {newWins}, by flat-share {oldWins}";
        output.WriteLine(summary);
        (newWorth / seatPairs).Should().BeGreaterThan(oldWorth / seatPairs, summary);
        newWins.Should().BeGreaterThan(oldWins, summary);
    }
}
