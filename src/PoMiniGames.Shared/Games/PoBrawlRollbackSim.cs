namespace PoMiniGames.Shared.Games;

/// <summary>
/// The online PoBrawl fight as a pure, integer-only, frame-stepped simulation: the rules
/// the server referees and both browsers predict with. It is implemented twice — here
/// and in <c>wwwroot/js/pobrawl/rollbackSim.js</c> — and the two must stay bit-identical:
/// the same <see cref="PoBrawlSimState"/> and the same inputs give the same next state and
/// the same <see cref="Checksum"/> in both languages (a golden script asserts it on each side).
/// </summary>
/// <remarks>
/// <para>
/// <b>Why 60 Hz.</b> It matches the display, so the presenter shows the newest frame
/// with no interpolation; input lands on a 16.7 ms grid instead of 33 ms; and a two-frame input
/// delay is the classic GGPO 33 ms. A step is a few dozen integer operations, so even a
/// two-second rollback (120 frames) costs well under a millisecond, and the network cost does
/// not change with the rate: inputs go out on change only and snapshots stay at 10 Hz.
/// </para>
/// <para>
/// <b>Units.</b> Positions are integer millimetres, energy is in sixths of a point
/// (<see cref="EnergyScale"/>, so the old 10 Hz regen of 1–2 points a tick is a whole number
/// per frame), and the damage roll uses mulberry32 seeded from the match id
/// (<see cref="SeedFromMatchId"/>). No floating point anywhere: a double that rounds one way
/// in .NET and the other in V8 is a desync.
/// </para>
/// <para>
/// <b>Inputs.</b> Per frame, each corner has at most one input event: the new HELD state
/// (Idle, MoveForward, MoveBack, Block — it persists in the state until the next event) and/or
/// a PRESS (a punch, kick, special, grab or taunt, buffered one deep behind the cooldown). "No
/// event" is the prediction for a corner whose input has not arrived: keep holding what it held,
/// press nothing.
/// </para>
/// </remarks>
public static class PoBrawlRollbackSim
{
    /// <summary>
    /// The version of the online rules and of the packed state. A browser and a server that
    /// disagree cannot play each other, so the lobby hub refuses a browser whose number differs
    /// and asks it to reload (<c>PoBrawlLobbyHub</c>, <see cref="LobbyRefusal.ReloadPrefix"/>).
    /// Raise it with every change to a rule here, to an input's bits or to <c>Pack</c>: 1 was the
    /// 26-int state, 2 the 38-int one, 3 the 42-int one with the grab and the taunt.
    /// </summary>
    public const int WireVersion = 3;

    /// <summary>Frames per second.</summary>
    public const int Hz = 60;

    /// <summary>Frames a client stamps its own input ahead of its current frame (GGPO's input delay).</summary>
    public const int InputDelayFrames = 2;

    /// <summary>Round length, frames (the 60 s bell).</summary>
    public const int RoundFrames = 60 * Hz;

    public const int MaxHp = 100;

    // ── Ring (millimetres) ────────────────────────────────────────────────
    /// <summary>Half-width of the ring (arena.js RING_HALF, 5.2 m).</summary>
    public const int RingHalfMm = 5200;
    /// <summary>Spawn distance from centre (game.js SPAWN_X_BY_SIDE): the fight opens 3.2 m apart.</summary>
    public const int SpawnXMm = 1600;
    /// <summary>Closest the corners can stand (game.js MIN_SEPARATION).</summary>
    public const int MinGapMm = 950;
    /// <summary>Walk per frame: 2.4 m/s in, 1.92 m/s out (the 10 Hz server's 2.4 / 1.9).</summary>
    public const int WalkInMm = 40;
    public const int WalkOutMm = 32;

    /// <summary>Largest gap at which each attack still connects.</summary>
    public const int PunchReachMm = 1500;
    public const int KickReachMm = 1750;
    public const int SpecialReachMm = 1750;

    /// <summary>How far a landed hit shoves the defender (halved through a guard).</summary>
    public const int PunchKnockbackMm = 150;
    public const int KickKnockbackMm = 450;
    public const int SpecialKnockbackMm = 900;

    // ── Timing (frames) ──────────────────────────────────────────────────
    /// <summary>Frames after a swing before that corner can swing again (0.3 / 0.5 / 0.8 s).</summary>
    public const int PunchCooldown = 18;
    public const int KickCooldown = 30;
    public const int SpecialCooldown = 48;

    // ── Energy (sub-units: <see cref="EnergyScale"/> per displayed point) ──
    public const int EnergyScale = 6;
    public const int EnergyMax = 100 * EnergyScale;
    /// <summary>Regen per frame: 20 points/s standing, 10 walking, none in a guard.</summary>
    public const int EnergyRegenIdle = 2;
    public const int EnergyRegenWalk = 1;
    public const int PunchEnergyCost = 3 * EnergyScale;
    public const int KickEnergyCost = 6 * EnergyScale;
    public const int EnergyOnHit = 6 * EnergyScale;

    // ── Damage ───────────────────────────────────────────────────────────
    public const int PunchDamage = 6;
    public const int KickDamage = 10;
    public const int SpecialDamage = 18;
    /// <summary>Each landed hit rolls ±this percent.</summary>
    public const int DamageVariancePct = 20;

    // ── Both hands ───────────────────────────────────────────────────────
    /// <summary>A punch within this many frames of a jab is the cross (the right hand).</summary>
    public const int OneTwoFrames = 42;
    /// <summary>The lead jab's and the cross's share of <see cref="PunchDamage"/>, percent.</summary>
    public const int JabDamagePct = 90;
    public const int CrossDamagePct = 120;
    public const int ArmNone = 0, ArmLeft = 1, ArmRight = 2;

    // ── The canvas ───────────────────────────────────────────────────────
    /// <summary>Daze added per point of damage taken; one drains every frame.</summary>
    public const int DazePerDamage = 10;
    /// <summary>Daze at which a corner is knocked down.</summary>
    public const int DazeAt = 140;
    /// <summary>Earliest a downed corner may rise (on any input), and when it rises regardless.</summary>
    public const int DownMinFrames = 42;
    public const int DownMaxFrames = 120;
    /// <summary>Frames from starting to rise to standing.</summary>
    public const int GetupFrames = 27;
    /// <summary>Frames after standing in which no daze builds.</summary>
    public const int DazeImmuneFrames = 96;
    /// <summary>Extra shove on the blow that knocks a corner down.</summary>
    public const int KnockdownSlideMm = 500;
    /// <summary>Distance a get-up roll (BACK held while rising) covers each frame.</summary>
    public const int RollStepMm = 45;
    public const int FloorNone = 0, FloorDown = 1, FloorGetup = 2, FloorRoll = 3;

    // ── The grab ─────────────────────────────────────────────────────────
    // The answer to a corner that stays behind its guard. A grab ignores the guard and throws the
    // corner GrabThrowMm, but it only takes hold of a STANDING corner: one that is not on the
    // canvas, did not swing this frame and is not still recovering from a swing (its cooldown is
    // 0), or one that is taunting. So any strike beats it. Grabbing air costs the long cooldown; a
    // throw that lands, the short one. It rolls no dice (flat damage, the RNG does not move) and is
    // never the knockout: it always leaves a point of health. Two grabs on one frame break: both
    // are shoved GrabBreakMm apart, unhurt. No back throw: P1 is always the left corner.
    /// <summary>Largest gap at which a grab takes hold.</summary>
    public const int GrabReachMm = 1300;
    /// <summary>How far a grab throws the corner it takes.</summary>
    public const int GrabThrowMm = 1500;
    /// <summary>How far two grabs that meet shove each corner back.</summary>
    public const int GrabBreakMm = 300;
    /// <summary>Frames after a grab before that corner can swing again: on air, and after a throw.</summary>
    public const int GrabCooldown = 36;
    public const int GrabHitCooldown = 24;
    public const int GrabEnergyCost = 4 * EnergyScale;
    public const int GrabDamage = 9;

    // ── The taunt ────────────────────────────────────────────────────────
    // TauntFrames of showing off: no walking, no guard, no swing (a press made during it is
    // dropped). It is only taken with the other corner on its feet and further away than
    // KickReachMm + TauntClearMm, and not again for TauntCooldownFrames; a press that fails those
    // is simply spent. Finish it and the bar gains TauntEnergy (here the bar is the special's
    // meter). A blow or a grab that lands during it does TauntPunishPct percent and ends it with
    // nothing gained.
    public const int TauntFrames = 66;
    public const int TauntCooldownFrames = 420;
    public const int TauntClearMm = 350;
    public const int TauntEnergy = 30 * EnergyScale;
    public const int TauntPunishPct = 125;

    // ── Codes (the PoBrawlMatchAction values) ────────────────────────────
    public const int HeldIdle = 0, HeldForward = 1, HeldBack = 2, HeldBlock = 3;
    public const int PressNone = 0, PressPunch = 4, PressKick = 5, PressSpecial = 6, PressGrab = 7, PressTaunt = 8;
    public const int OutcomeNone = 0, OutcomeHit = 1, OutcomeBlocked = 2, OutcomeWhiff = 3, OutcomeBreak = 4;
    public const int ReasonNone = 0, ReasonKo = 1, ReasonTime = 2;

    /// <summary>Ints per corner in <see cref="Pack"/>'s array.</summary>
    public const int CornerLength = 18;

    /// <summary>Length of <see cref="Pack"/>'s array (6 globals + <see cref="CornerLength"/> per corner).</summary>
    public const int PackedLength = 6 + (2 * CornerLength);

    /// <summary>A fresh fight: both corners on their marks, <paramref name="fightStartFrame"/> frames of pre-roll.</summary>
    public static PoBrawlSimState Create(uint seed, int fightStartFrame) => new()
    {
        Frame = 0,
        FightStart = fightStartFrame,
        Rng = unchecked((int)seed),
        P1 = NewCorner(-SpawnXMm),
        P2 = NewCorner(SpawnXMm),
    };

    private static PoBrawlSimCorner NewCorner(int x) => new() { Hp = MaxHp, X = x, SwingFrame = -1 };

    /// <summary>FNV-1a over the id's UTF-16 code units — the same seed in .NET and JavaScript.</summary>
    public static uint SeedFromMatchId(string matchId)
    {
        var h = 2166136261u;
        foreach (var ch in matchId)
        {
            h = unchecked((h ^ ch) * 16777619u);
        }
        return h;
    }

    /// <summary>mulberry32: advances <paramref name="state"/> and returns the next 32 bits.</summary>
    public static uint NextRandom(ref int state)
    {
        unchecked
        {
            var a = (uint)state + 0x6D2B79F5u;
            state = (int)a;
            var t = (a ^ (a >> 15)) * (1u | a);
            t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
            return t ^ (t >> 14);
        }
    }

    /// <summary>
    /// One input event as an int: 0 = none; bits 0–2 hold held+1 (0 = unchanged), bits 3–6 the press.
    /// Pass <paramref name="held"/> = -1 for "press only, keep holding".
    /// </summary>
    public static int EncodeInput(int held, int press) => (held + 1) | (press << 3);

    public static int HeldOf(int input) => (input & 7) - 1;

    public static int PressOf(int input) => (input >> 3) & 15;

    /// <summary>Two events on one frame: the later one's held wins if it set one, and its press if it pressed.</summary>
    public static int MergeInput(int earlier, int later)
    {
        var held = (later & 7) != 0 ? later & 7 : earlier & 7;
        var press = PressOf(later) != 0 ? PressOf(later) : PressOf(earlier);
        return held | (press << 3);
    }

    /// <summary>Seconds since the bell (negative through the pre-roll).</summary>
    public static double ElapsedSeconds(in PoBrawlSimState s) => (s.Frame - s.FightStart) / (double)Hz;

    /// <summary>Advance one frame with each corner's input event (0 = none). A finished fight only counts frames.</summary>
    public static void Step(ref PoBrawlSimState s, int input1, int input2)
    {
        s.Frame++;
        if (s.Over != 0) return;
        ApplyInput(ref s.P1, input1);
        ApplyInput(ref s.P2, input2);

        // Pre-roll: held keys are remembered (a player already holding forward walks on the bell),
        // but nothing moves and a press made during the count is dropped.
        if (s.Frame <= s.FightStart)
        {
            s.P1.Pending = PressNone;
            s.P2.Pending = PressNone;
            return;
        }

        // 1. Swings, both against the START-of-frame gap, so neither side's knockback moves the
        //    other out of range first. Swinging drops the guard: you cannot attack and block at once.
        var gap = s.P2.X - s.P1.X;
        var a1 = TakeSwing(ref s.P1, s.P2.Floor, s.Frame, gap);
        var a2 = TakeSwing(ref s.P2, s.P1.Floor, s.Frame, gap);
        var p1Guarding = a1 == PressNone && s.P1.Held == HeldBlock && s.P1.Floor == FloorNone && s.P1.Taunt == 0;
        var p2Guarding = a2 == PressNone && s.P2.Held == HeldBlock && s.P2.Floor == FloorNone && s.P2.Taunt == 0;
        if (a1 == PressGrab && a2 == PressGrab)
        {
            ResolveBreak(ref s, gap);
            EnforceSpacing(ref s);
        }
        else
        {
            if (a1 == PressGrab) ResolveGrab(ref s, attackerIsP1: true, otherSwing: a2, gap);
            else if (a1 != PressNone) ResolveSwing(ref s, a1, attackerIsP1: true, p2Guarding, gap);
            if (a2 == PressGrab) ResolveGrab(ref s, attackerIsP1: false, otherSwing: a1, gap);
            else if (a2 != PressNone) ResolveSwing(ref s, a2, attackerIsP1: false, p1Guarding, gap);
        }

        // 2. Footwork. A guard plants you; a swing roots you for its frame; the canvas and a taunt hold you.
        if (a1 == PressNone && s.P1.Floor == FloorNone && s.P1.Taunt == 0) s.P1.X += WalkStep(s.P1.Held);
        if (a2 == PressNone && s.P2.Floor == FloorNone && s.P2.Taunt == 0) s.P2.X -= WalkStep(s.P2.Held);
        TickFloor(ref s.P1, -1);
        TickFloor(ref s.P2, +1);
        TickTaunt(ref s.P1);
        TickTaunt(ref s.P2);
        EnforceSpacing(ref s);

        // 3. Energy regen from what is held, and the cooldown clocks.
        Regen(ref s.P1);
        Regen(ref s.P2);

        // 4. The bell: simultaneous KO is a draw; otherwise higher HP wins, a tie is a draw.
        if (s.P1.Hp <= 0 && s.P2.Hp <= 0)
        {
            s.Over = 1; s.Winner = 0; s.Reason = ReasonKo;
        }
        else if (s.P1.Hp <= 0)
        {
            s.Over = 1; s.Winner = 2; s.Reason = ReasonKo;
        }
        else if (s.P2.Hp <= 0)
        {
            s.Over = 1; s.Winner = 1; s.Reason = ReasonKo;
        }
        else if (s.Frame - s.FightStart >= RoundFrames)
        {
            s.Over = 1;
            s.Winner = s.P1.Hp > s.P2.Hp ? 1 : s.P2.Hp > s.P1.Hp ? 2 : 0;
            s.Reason = ReasonTime;
        }
    }

    private static void ApplyInput(ref PoBrawlSimCorner c, int input)
    {
        if (input == 0) return;
        var held = HeldOf(input);
        if (held is >= HeldIdle and <= HeldBlock) c.Held = held;
        var press = PressOf(input);
        if (press is >= PressPunch and <= PressTaunt) c.Pending = press;
    }

    private static int WalkStep(int held) => held switch
    {
        HeldForward => WalkInMm,
        HeldBack => -WalkOutMm,
        _ => 0,
    };

    private static void Regen(ref PoBrawlSimCorner c)
    {
        var regen = c.Held switch
        {
            HeldIdle => EnergyRegenIdle,
            HeldForward or HeldBack => EnergyRegenWalk,
            _ => 0,
        };
        c.Energy = Math.Min(EnergyMax, c.Energy + regen);
        if (c.Cooldown > 0) c.Cooldown--;
        if (c.Daze > 0) c.Daze--;
        if (c.Immune > 0) c.Immune--;
    }

    /// <summary>
    /// One frame on the canvas: lie, start to rise (rolling if BACK is held), stand.
    /// <paramref name="away"/> is -1 for P1 and +1 for P2.
    /// </summary>
    private static void TickFloor(ref PoBrawlSimCorner c, int away)
    {
        if (c.Floor == FloorNone) return;
        c.FloorT++;
        if (c.Floor == FloorDown)
        {
            var wants = c.Held != HeldIdle || c.Pending != PressNone;
            if (c.FloorT >= DownMaxFrames || (wants && c.FloorT >= DownMinFrames))
            {
                c.Floor = c.Held == HeldBack ? FloorRoll : FloorGetup;
                c.FloorT = 0;
            }
            return;
        }
        if (c.Floor == FloorRoll) c.X += away * RollStepMm;
        if (c.FloorT >= GetupFrames)
        {
            c.Floor = FloorNone;
            c.FloorT = 0;
            c.Immune = DazeImmuneFrames;
        }
    }

    /// <summary>One frame of the taunt's clocks: the cooldown, and the gesture itself (its reward on the last frame).</summary>
    private static void TickTaunt(ref PoBrawlSimCorner c)
    {
        if (c.TauntCd > 0) c.TauntCd--;
        if (c.Taunt == 0) return;
        if (c.Floor != FloorNone)
        {
            c.Taunt = 0;
            return;
        }
        c.Taunt--;
        if (c.Taunt == 0) c.Energy = Math.Min(EnergyMax, c.Energy + TauntEnergy);
    }

    /// <summary>
    /// The buffered press, if this corner may swing this frame; consumes it, starts the cooldown, spends the energy.
    /// A taunt is not a swing: it starts here (or its press is spent) and the answer is <see cref="PressNone"/>.
    /// </summary>
    private static int TakeSwing(ref PoBrawlSimCorner c, int otherFloor, int frame, int gap)
    {
        // On the canvas nothing swings; the press waits and is thrown on standing (the wake-up strike).
        if (c.Floor != FloorNone) return PressNone;
        // Mid-taunt nothing swings either, and a press made during it is dropped.
        if (c.Taunt > 0)
        {
            c.Pending = PressNone;
            return PressNone;
        }
        var swing = c.Pending;
        if (swing == PressNone || c.Cooldown > 0) return PressNone;
        c.Pending = PressNone;
        // A special without a full bar is simply refused; the press is spent.
        if (swing == PressSpecial && c.Energy < EnergyMax) return PressNone;
        if (swing == PressTaunt)
        {
            // Recorded like a swing so the presenter plays it once.
            if (c.TauntCd == 0 && otherFloor == FloorNone && gap > KickReachMm + TauntClearMm)
            {
                c.Taunt = TauntFrames;
                c.TauntCd = TauntCooldownFrames;
                c.SwingFrame = frame;
                c.Swing = PressTaunt;
                c.Outcome = OutcomeNone;
                c.Damage = 0;
            }
            return PressNone;
        }
        switch (swing)
        {
            case PressPunch:
                c.Cooldown = PunchCooldown;
                c.Energy = Math.Max(0, c.Energy - PunchEnergyCost);
                break;
            case PressKick:
                c.Cooldown = KickCooldown;
                c.Energy = Math.Max(0, c.Energy - KickEnergyCost);
                break;
            case PressGrab:
                c.Cooldown = GrabCooldown;
                c.Energy = Math.Max(0, c.Energy - GrabEnergyCost);
                break;
            default:
                c.Cooldown = SpecialCooldown;
                c.Energy = 0;
                break;
        }
        return swing;
    }

    private static void ResolveSwing(ref PoBrawlSimState s, int swing, bool attackerIsP1, bool guarded, int gap)
    {
        if (attackerIsP1) ResolveSwing(ref s.P1, ref s.P2, ref s.Rng, s.Frame, swing, guarded, gap, +1);
        else ResolveSwing(ref s.P2, ref s.P1, ref s.Rng, s.Frame, swing, guarded, gap, -1);
        EnforceSpacing(ref s);
    }

    private static void ResolveSwing(ref PoBrawlSimCorner attacker, ref PoBrawlSimCorner defender, ref int rng,
        int frame, int swing, bool guarded, int gap, int shoveDir)
    {
        int baseDmg, reach, knockback;
        switch (swing)
        {
            case PressPunch: baseDmg = PunchDamage; reach = PunchReachMm; knockback = PunchKnockbackMm; break;
            case PressKick: baseDmg = KickDamage; reach = KickReachMm; knockback = KickKnockbackMm; break;
            default: baseDmg = SpecialDamage; reach = SpecialReachMm; knockback = SpecialKnockbackMm; break;
        }
        attacker.SwingFrame = frame;
        attacker.Swing = swing;
        attacker.Damage = 0;
        if (swing == PressPunch)
        {
            var cross = attacker.Arm == ArmLeft && frame - attacker.ArmFrame <= OneTwoFrames;
            attacker.Arm = cross ? ArmRight : ArmLeft;
            attacker.ArmFrame = frame;
            baseDmg = ((PunchDamage * (cross ? CrossDamagePct : JabDamagePct)) + 50) / 100;
        }

        // Out of reach, or over a corner on the canvas: nothing lands and the RNG does not move.
        if (gap > reach || defender.Floor != FloorNone)
        {
            attacker.Outcome = OutcomeWhiff;
            return;
        }

        // ±20% (whole percent, round half up). Only a swing in reach rolls, so a whiff never moves the RNG.
        var variance = (int)(NextRandom(ref rng) % (uint)(2 * DamageVariancePct + 1)) - DamageVariancePct;
        var damage = (baseDmg * (100 + variance) + 50) / 100;

        // Caught showing off: the blow lands harder and the taunt is over.
        if (defender.Taunt > 0)
        {
            damage = ((damage * TauntPunishPct) + 50) / 100;
            defender.Taunt = 0;
        }

        // A guard negates a punch, chips a kick to a quarter (knockback halved), and does nothing
        // against the unblockable special (full knockback and hit outcome).
        if (guarded)
        {
            damage = swing switch
            {
                PressPunch => 0,
                PressKick => Math.Max(1, damage / 4),
                _ => damage,
            };
            if (swing != PressSpecial) knockback /= 2;
        }

        // Shove the defender away (P1 is always the left corner).
        defender.X += shoveDir * knockback;

        attacker.Outcome = (guarded && swing != PressSpecial) ? OutcomeBlocked : OutcomeHit;
        if (damage <= 0) return;
        var dealt = Math.Min(defender.Hp, damage);
        defender.Hp -= dealt;
        attacker.Damage = dealt;
        attacker.Energy = Math.Min(EnergyMax, attacker.Energy + EnergyOnHit);

        // Daze, and the knockdown: never the killing blow (that is the KO), never inside the immunity.
        AddDaze(ref defender, dealt, shoveDir);
    }

    /// <summary>Daze from <paramref name="dealt"/> damage, and the knockdown it may cause (never inside the immunity, never at 0 HP).</summary>
    private static void AddDaze(ref PoBrawlSimCorner defender, int dealt, int shoveDir)
    {
        if (defender.Immune != 0) return;
        defender.Daze += dealt * DazePerDamage;
        if (defender.Daze >= DazeAt && defender.Hp > 0)
        {
            defender.Floor = FloorDown;
            defender.FloorT = 0;
            defender.Daze = 0;
            defender.Taunt = 0;
            defender.X += shoveDir * KnockdownSlideMm;
        }
    }

    private static void ResolveGrab(ref PoBrawlSimState s, bool attackerIsP1, int otherSwing, int gap)
    {
        if (attackerIsP1) ResolveGrab(ref s.P1, ref s.P2, s.Frame, otherSwing, gap, +1);
        else ResolveGrab(ref s.P2, ref s.P1, s.Frame, otherSwing, gap, -1);
        EnforceSpacing(ref s);
    }

    /// <summary>
    /// One corner's grab. <paramref name="otherSwing"/> is what the defender threw this frame: any
    /// swing beats a grab. See the grab constants for the rule.
    /// </summary>
    private static void ResolveGrab(ref PoBrawlSimCorner attacker, ref PoBrawlSimCorner defender, int frame,
        int otherSwing, int gap, int shoveDir)
    {
        attacker.SwingFrame = frame;
        attacker.Swing = PressGrab;
        attacker.Damage = 0;
        var standing = otherSwing == PressNone && defender.Floor == FloorNone
            && (defender.Cooldown == 0 || defender.Taunt > 0);
        if (gap > GrabReachMm || !standing)
        {
            attacker.Outcome = OutcomeWhiff;
            return;
        }
        var damage = GrabDamage;
        if (defender.Taunt > 0)
        {
            damage = ((damage * TauntPunishPct) + 50) / 100;
            defender.Taunt = 0;
        }
        var dealt = Math.Min(damage, Math.Max(0, defender.Hp - 1));
        defender.Hp -= dealt;
        defender.X += shoveDir * GrabThrowMm;
        attacker.Damage = dealt;
        attacker.Outcome = OutcomeHit;
        attacker.Cooldown = GrabHitCooldown;
        attacker.Energy = Math.Min(EnergyMax, attacker.Energy + EnergyOnHit);
        AddDaze(ref defender, dealt, shoveDir);
    }

    /// <summary>Both corners grabbed on the same frame: in reach they break apart unhurt, out of reach both miss.</summary>
    private static void ResolveBreak(ref PoBrawlSimState s, int gap)
    {
        var hit = gap <= GrabReachMm;
        MarkBreak(ref s.P1, s.Frame, hit);
        MarkBreak(ref s.P2, s.Frame, hit);
        if (!hit) return;
        s.P1.X -= GrabBreakMm;
        s.P2.X += GrabBreakMm;
    }

    private static void MarkBreak(ref PoBrawlSimCorner c, int frame, bool hit)
    {
        c.SwingFrame = frame;
        c.Swing = PressGrab;
        c.Damage = 0;
        c.Outcome = hit ? OutcomeBreak : OutcomeWhiff;
        if (hit) c.Cooldown = GrabHitCooldown;
    }

    /// <summary>Ring clamp, then the minimum gap, split between the corners (a corner pinned on the rope yields nothing).</summary>
    private static void EnforceSpacing(ref PoBrawlSimState s)
    {
        s.P1.X = Math.Clamp(s.P1.X, -RingHalfMm, RingHalfMm - MinGapMm);
        s.P2.X = Math.Clamp(s.P2.X, -RingHalfMm + MinGapMm, RingHalfMm);
        var deficit = MinGapMm - (s.P2.X - s.P1.X);
        if (deficit <= 0) return;
        var p1Room = s.P1.X + RingHalfMm;
        var p2Room = RingHalfMm - s.P2.X;
        var p1Share = Math.Min(p1Room, deficit / 2);
        var p2Share = Math.Min(p2Room, deficit - p1Share);
        p1Share = Math.Min(p1Room, deficit - p2Share);
        s.P1.X -= p1Share;
        s.P2.X += p2Share;
    }

    /// <summary>The state as the wire array (the layout rollbackSim.js unpacks).</summary>
    public static int[] Pack(in PoBrawlSimState s)
    {
        var a = new int[PackedLength];
        a[0] = s.Frame; a[1] = s.FightStart; a[2] = s.Rng; a[3] = s.Over; a[4] = s.Winner; a[5] = s.Reason;
        PackCorner(a, 6, s.P1);
        PackCorner(a, 6 + CornerLength, s.P2);
        return a;
    }

    public static PoBrawlSimState Unpack(IReadOnlyList<int> a)
    {
        if (a.Count != PackedLength) throw new ArgumentException($"Expected {PackedLength} ints.", nameof(a));
        return new PoBrawlSimState
        {
            Frame = a[0],
            FightStart = a[1],
            Rng = a[2],
            Over = a[3],
            Winner = a[4],
            Reason = a[5],
            P1 = UnpackCorner(a, 6),
            P2 = UnpackCorner(a, 6 + CornerLength),
        };
    }

    private static void PackCorner(int[] a, int o, in PoBrawlSimCorner c)
    {
        a[o] = c.Hp; a[o + 1] = c.Energy; a[o + 2] = c.X; a[o + 3] = c.Held; a[o + 4] = c.Pending;
        a[o + 5] = c.Cooldown; a[o + 6] = c.SwingFrame; a[o + 7] = c.Swing; a[o + 8] = c.Outcome; a[o + 9] = c.Damage;
        a[o + 10] = c.Daze; a[o + 11] = c.Floor; a[o + 12] = c.FloorT; a[o + 13] = c.Immune; a[o + 14] = c.Arm; a[o + 15] = c.ArmFrame;
        a[o + 16] = c.Taunt; a[o + 17] = c.TauntCd;
    }

    private static PoBrawlSimCorner UnpackCorner(IReadOnlyList<int> a, int o) => new()
    {
        Hp = a[o],
        Energy = a[o + 1],
        X = a[o + 2],
        Held = a[o + 3],
        Pending = a[o + 4],
        Cooldown = a[o + 5],
        SwingFrame = a[o + 6],
        Swing = a[o + 7],
        Outcome = a[o + 8],
        Damage = a[o + 9],
        Daze = a[o + 10],
        Floor = a[o + 11],
        FloorT = a[o + 12],
        Immune = a[o + 13],
        Arm = a[o + 14],
        ArmFrame = a[o + 15],
        Taunt = a[o + 16],
        TauntCd = a[o + 17],
    };

    /// <summary>FNV-1a over the packed ints (one 32-bit word at a time) — what a snapshot carries for desync detection.</summary>
    public static uint Checksum(in PoBrawlSimState s) => Checksum(Pack(s));

    /// <summary>FNV-1a over an already-packed <see cref="PackedLength"/>-int buffer (avoids a second allocation).</summary>
    public static uint Checksum(ReadOnlySpan<int> packed)
    {
        var h = 2166136261u;
        foreach (var v in packed)
        {
            h = unchecked((h ^ (uint)v) * 16777619u);
        }
        return h;
    }
}

/// <summary>
/// The whole fight in <see cref="PoBrawlRollbackSim.PackedLength"/> ints. A value type, so a copy is a clone and history is an array of them.
/// </summary>
#pragma warning disable CA1051 // Value-type rollback snapshot mutates fields directly for zero-alloc simulation.
public struct PoBrawlSimState : IEquatable<PoBrawlSimState>
{
    /// <summary>Frames stepped since the match was created.</summary>
    public int Frame;
    /// <summary>Last frame of the pre-roll; the bell rings on the frame after it.</summary>
    public int FightStart;
    /// <summary>The mulberry32 state.</summary>
    public int Rng;
    /// <summary>1 once the fight is decided by the rules (a KO or the bell). A forfeit is the server's, not the sim's.</summary>
    public int Over;
    /// <summary>0 = none or draw, 1 = P1, 2 = P2.</summary>
    public int Winner;
    /// <summary><see cref="PoBrawlRollbackSim.ReasonKo"/> or <see cref="PoBrawlRollbackSim.ReasonTime"/>.</summary>
    public int Reason;
    public PoBrawlSimCorner P1;
    public PoBrawlSimCorner P2;

    public readonly bool Equals(PoBrawlSimState other) =>
        PoBrawlRollbackSim.Pack(this).AsSpan().SequenceEqual(PoBrawlRollbackSim.Pack(other));

    public override readonly bool Equals(object? obj) => obj is PoBrawlSimState s && Equals(s);

    public override readonly int GetHashCode() => (int)PoBrawlRollbackSim.Checksum(this);

    public static bool operator ==(PoBrawlSimState a, PoBrawlSimState b) => a.Equals(b);

    public static bool operator !=(PoBrawlSimState a, PoBrawlSimState b) => !a.Equals(b);
}

/// <summary>One corner of <see cref="PoBrawlSimState"/>.</summary>
public struct PoBrawlSimCorner
{
    public int Hp;
    /// <summary>Sub-units: <see cref="PoBrawlRollbackSim.EnergyScale"/> per displayed point, full at <see cref="PoBrawlRollbackSim.EnergyMax"/>.</summary>
    public int Energy;
    /// <summary>Millimetres from the ring centre (negative = left). P1 is always left of P2.</summary>
    public int X;
    /// <summary>Idle / forward / back / block (PoBrawlMatchAction 0–3).</summary>
    public int Held;
    /// <summary>A press waiting for the cooldown (4–8: punch, kick, special, grab, taunt), or 0.</summary>
    public int Pending;
    public int Cooldown;
    // ── The most recent swing, for the 3D view: the presenter throws each (side, frame) once ──
    /// <summary>Frame the latest swing fired on, or -1 before the first.</summary>
    public int SwingFrame;
    public int Swing;
    public int Outcome;
    /// <summary>Damage that swing dealt (0 for a block or a whiff).</summary>
    public int Damage;
    // ── The canvas ──
    /// <summary>How hard this corner has just been hit; <see cref="PoBrawlRollbackSim.DazeAt"/> knocks it down.</summary>
    public int Daze;
    /// <summary>Standing, down, rising, or rising with a roll (<see cref="PoBrawlRollbackSim.FloorNone"/>…).</summary>
    public int Floor;
    /// <summary>Frames in the current <see cref="Floor"/> state.</summary>
    public int FloorT;
    /// <summary>Frames left in which no daze builds (just got up).</summary>
    public int Immune;
    // ── Both hands ──
    /// <summary>The arm of the latest punch (<see cref="PoBrawlRollbackSim.ArmLeft"/> / <see cref="PoBrawlRollbackSim.ArmRight"/>), 0 before the first.</summary>
    public int Arm;
    /// <summary>Frame that punch fired on.</summary>
    public int ArmFrame;
    // ── The taunt ──
    /// <summary>Frames left of a taunt in progress (<see cref="PoBrawlRollbackSim.TauntFrames"/> at its start), 0 otherwise.</summary>
    public int Taunt;
    /// <summary>Frames before this corner may taunt again.</summary>
    public int TauntCd;
}
