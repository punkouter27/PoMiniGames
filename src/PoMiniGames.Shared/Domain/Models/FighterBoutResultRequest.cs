namespace PoMiniGames.Domain.Models;

/// <summary>
/// One finished CPU-vs-CPU bout (PoFighter tournament or PoBrawl demo). On a draw the winner/loser split is
/// arbitrary and <see cref="IsDraw"/> decides the scoring. Carries who fought and who won and
/// nothing else: ratings and deltas are all resolved server-side, so there is no field here to forge a rating in.
/// </summary>
public sealed record FighterBoutResultRequest(string WinnerFighterId, string LoserFighterId, bool IsDraw);
