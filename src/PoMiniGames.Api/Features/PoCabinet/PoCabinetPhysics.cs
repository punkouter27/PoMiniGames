using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.PoCabinet;

/// <summary>Resolved per-tick controls: throttle and brake in [0, 1], steer in [-1, 1] (+ = right).</summary>
public readonly record struct PoCabinetControls(double Throttle, double Brake, double Steer)
{
    /// <summary>A player's analog input, clamped; no input coasts.</summary>
    public static PoCabinetControls From(PoCabinetInput? input) => input is null ? default : new PoCabinetControls(
        Clamp01(input.Throttle),
        Clamp01(input.Brake),
        Math.Clamp(double.IsFinite(input.Steer) ? input.Steer : 0, -1, 1));

    private static double Clamp01(double v) => double.IsFinite(v) ? Math.Clamp(v, 0, 1) : 0;
}

/// <summary>Physical state of one car — everything <see cref="PoCabinetPhysics.Step"/> reads or writes.</summary>
public class PoCabinetCarBody
{
    public double X { get; set; }
    public double Y { get; set; }
    /// <summary>Radians; forward is (cos h, sin h). Right-hand side is (-sin h, cos h).</summary>
    public double Heading { get; set; }
    /// <summary>Units per second along the heading; negative while reversing.</summary>
    public double Speed { get; set; }
    public int SegHint { get; set; } = -1;
    /// <summary>Arc-length position on the loop, in [0, Length).</summary>
    public double Along { get; set; }
    /// <summary>Unwrapped race distance: starts negative on the grid, one lap = track length.</summary>
    public double Distance { get; set; }
    public double Lateral { get; set; }
    public bool Sliding { get; set; }
    /// <summary>Sideways speed a contact left behind, units/s (+ = to the car's right). The tyres scrub it off.</summary>
    public double Slip { get; set; }
    /// <summary>Yaw rate a contact left behind, rad/s. Bleeds off the same way.</summary>
    public double Spin { get; set; }
    /// <summary>Structure the hits have cost, 0..1 (see <see cref="PoCabinetPhysics.Hurt"/>): grip.</summary>
    public double Damage { get; set; }
    /// <summary>Engine the hits have cost, 0..1: power and top speed.</summary>
    public double Engine { get; set; }
    /// <summary>Misalignment, -1..1 (+ pulls right): a steady pull on the wheel and lost lock.</summary>
    public double Pull { get; set; }
    /// <summary>Structure or engine gone: the engine is dead but for a limp off the road.</summary>
    public bool Wrecked { get; set; }
    /// <summary>What it is on (<see cref="PoCabinetPhysics.SurfRoad"/> …), set at the end of each step for the next.</summary>
    public int Surface { get; set; }
    /// <summary>All four wheels past the track limits on the last step.</summary>
    public bool Wide { get; set; }
    /// <summary>Body style index (0..4), mass ratio, and yaw inertia for physics collisions.</summary>
    public int Style { get; set; }
    public double Mass { get; set; } = 1;
    public double Inertia { get; set; } = PoCabinetPhysics.YawInertia;
    /// <summary>2.5D vertical height, vertical velocity, and normalized suspension compression (-1..1).</summary>
    public double Z { get; set; }
    public double Vz { get; set; }
    public double Susp { get; set; }
    /// <summary>Always-automatic 6-speed gearbox, tyre temperature (0..1) and threshold brake lockup (0..1).</summary>
    public int Gear { get; set; } = 1;
    public double Rpm { get; set; } = PoCabinetPhysics.IdleRpm;
    public double ShiftCut { get; set; }
    public double TyreTemp { get; set; } = 0.55;
    public double BrakeLock { get; set; }
    /// <summary>AI steering slew-rate memory and reverse-recovery tick counter (deterministic).</summary>
    public double LastSteer { get; set; }
    public int ReverseTicks { get; set; }
}

/// <summary>Race conditions for <see cref="PoCabinetPhysics.Step"/>: rain, and how much rubber is
/// down (<see cref="PoCabinetTrack.RubberAt"/>). Default: dry, green track.</summary>
public readonly record struct PoCabinetConditions(bool Wet, double Rubber);

/// <summary>
/// Arcade car physics shared by every PoCabinet race: a speed-along-heading model with a
/// lateral-grip cap (understeer past it), grass run-off with extra drag, and a barrier that
/// removes the outward velocity component.
///
/// <para>
/// Contacts are between car-shaped hulls, not circles: a capsule 39 long and 17
/// wide, the body the client draws. A hit is an impulse along the contact normal (equal masses,
/// a little restitution) applied where the hulls touch, so it shoves a car sideways
/// (<see cref="PoCabinetCarBody.Slip"/>) and turns it (<see cref="PoCabinetCarBody.Spin"/>) as
/// well as changing its speed; <see cref="Step"/> then bleeds both off through the tyres.
/// </para>
/// <para>
/// Damage is sim state (<see cref="Hurt"/>): every barrier hit and contact harder than a nudge
/// costs structure, engine and alignment by how hard it closed and where on the body it landed.
/// A bent car pulls and has less lock, power, top speed and grip; a wrecked one has a dead
/// engine but for a limp off the racing line, then stops.
/// </para>
/// <para>
/// Hills and banking are physics too: gravity along the road's grade speeds a car downhill and
/// slows it uphill (with drag past top speed, so a descent tops out), a banked turn holds it in,
/// and braking takes grip from cornering (a friction circle).
/// </para>
/// <para>
/// <b>Mirror contract:</b> <c>wwwroot/js/pocabinet/physics.js</c> ports <see cref="Step"/>,
/// <see cref="Hurt"/>, <see cref="ResolveContacts"/>, <see cref="GridBack"/> and <see cref="GridSlot"/> line for
/// line, with the same constants. Solo races run the JS copy; multiplayer runs this one on the server while the
/// browser runs the JS copy to predict its own car and replays unacknowledged inputs on top of
/// each snapshot. If the two diverge, every correction becomes a visible snap.
/// </para>
/// </summary>
public static class PoCabinetPhysics
{
    public const double TickSeconds = 1.0 / 30.0;
    /// <summary>Top speed on tarmac at full throttle, units/s (560 u/s = 56.0 m/s = 201.6 km/h at 10 u/m).</summary>
    public const double MaxSpeed = 560;
    /// <summary>True 1:1 HUD conversion: 10 sim units = 1 m, so 1 u/s = 0.36 km/h.</summary>
    public const double KmhPerUnit = 0.36;
    public const double Accel = 160;
    public const double BrakeDecel = 310;
    public const double CoastDecel = 32;
    public const double ReverseAccel = 65;
    public const double ReverseMax = 65;
    /// <summary>Yaw rate at full lock once rolling, rad/s.</summary>
    public const double SteerRate = 3.2;
    /// <summary>Below this speed the available lock scales down linearly — no pivoting on the spot.</summary>
    public const double SteerFullSpeed = 48;
    /// <summary>Lateral acceleration cap (speed × yaw rate). Asking for more understeers.</summary>
    public const double GripAccel = 310;
    public const double ScrubDecel = 75;
    public const double GrassDecel = 120;
    public const double GrassGrip = 0.6;
    /// <summary>Grass strip between the road edge and the barrier.</summary>
    public const double RunOff = 26;
    public const double CarRadius = 14;
    public const double WallRestitution = 0.25;
    public const double WallFriction = 0.85;
    /// <summary>Most negative speed a contact may leave a car with.</summary>
    public const double ContactSpeedFloor = ReverseMax * 1.5;
    /// <summary>Hull: a spine of ±<see cref="HullHalf"/> along the heading, <see cref="HullRadius"/> thick (39 x 17 overall).</summary>
    public const double HullHalf = 11;
    public const double HullRadius = 8.5;
    public const double ContactRestitution = 0.2;
    /// <summary>Yaw inertia over mass: the square of a 39 x 17 body's radius of gyration.</summary>
    public const double YawInertia = 150;
    public const double SlipDecel = 260;
    public const double SpinDecel = 5;
    public const double MaxSlip = 140;
    public const double MaxSpin = 2.5;
    public const double MaxContactSpin = 4.0;
    public const double SlipSliding = 20;
    public const double WallScrapeTorque = 0.65;
    public const double WallSlipRetain = 0.35;
    public const double ContactFriction = 0.16;
    public const double VerticalClearance = 16.0;
    public const double GravityZ = 98.1;
    public const double SuspK = 48.0;
    public const double SuspDamp = 9.0;
    public const int SolverIterations = 3;
    public const double CcdSpeedSq = 16000.0;
    /// <summary>Cars further apart than this along the road never touch: where a course
    /// crosses over itself they are on different levels.</summary>
    public const double SameRoad = 120;
    public const double GridColumn = 26;
    public const double GridRow = 58;
    public const double GridStagger = 18;
    /// <summary>Always-automatic 6-speed gearbox constants (mirrors physics.js and audio.js).</summary>
    public const double IdleRpm = 950;
    public const double RedlineRpm = 8200;
    public const double ShiftUpRpm = 7700;
    public const double ShiftDownRpm = 3700;
    public const double ShiftCutSecs = 0.065;
    private static readonly double[] GearTopSpeed = [135, 220, 310, 405, 495, 585];
    /// <summary>Damage: closing speed a body shrugs off, and the square of the excess over it that
    /// takes all of a car's structure (a square hit on the barrier at ~420 u/s = 150 km/h).</summary>
    public const double DamageFloor = 45;
    public const double DamageScale = 140000;
    /// <summary>Engine share of a hit on the nose and of one anywhere else.</summary>
    public const double EngineNose = 1.25;
    public const double EngineOther = 0.3;
    /// <summary>Misalignment from a hit on a front corner and from one further back.</summary>
    public const double PullNose = 2.2;
    public const double PullOther = 0.6;
    /// <summary>What full damage costs: power and top speed (engine), grip (structure), lock and pull (alignment).</summary>
    public const double PowerLoss = 0.5;
    public const double TopLoss = 0.2;
    public const double GripLoss = 0.2;
    public const double LockLoss = 0.3;
    public const double PullSteer = 0.14;
    /// <summary>A wrecked car limps at no more than this, and only until it is this far off the tarmac.</summary>
    public const double LimpSpeed = 45;
    public const double LimpThrottle = 0.5;
    public const double WreckClear = 16;
    /// <summary>Hills: gravity along the road (u/s² per unit of grade) and the drag on speed past
    /// a car's top speed, so a long descent tops out.</summary>
    public const double SlopeGravity = 150;
    public const double OverspeedDrag = 1.4;
    /// <summary>Grip a turn banked into it adds per unit of bank (off-camber takes up to half that).</summary>
    public const double BankGrip = 0.6;
    /// <summary>The friction circle: the share of cornering grip full brake pressure takes.</summary>
    public const double TrailLoss = 0.25;
    /// <summary>What a car is on (<see cref="PoCabinetCarBody.Surface"/>): the road, an apex kerb
    /// (flat or raised), or the run-off. Gravel beaches a car fast; tarmac run-off costs nothing
    /// but the lap; a raised kerb scrubs speed and throws the car out. Gravel and tarmac run-off
    /// are deeper than grass: the barrier stands <see cref="RunOffWide"/> out there.</summary>
    public const int SurfRoad = 0, SurfKerb = 1, SurfSausage = 2, SurfGrass = 3, SurfGravel = 4, SurfRunoff = 5;
    public const double RunOffWide = 40;
    /// <summary>How far an apex kerb reaches onto the tarmac, and out past the edge line.</summary>
    public const double KerbInner = 5;
    public const double KerbOuter = 12;
    public const double KerbGrip = 0.97;
    public const double KerbWetGrip = 0.8;
    public const double SausageGrip = 0.85;
    public const double SausageScrub = 110;
    public const double SausageKick = 1.1;
    public const double GravelGrip = 0.45;
    public const double GravelDecel = 240;

    /// <summary>Barrier distance from the centerline on the track's nominal width.</summary>
    public static double WallLateral(PoCabinetTrack track) => track.HalfWidth + RunOff - CarRadius * 0.5;

    /// <summary>How deep the run-off is at sample <paramref name="i"/> on <paramref name="side"/>. Mirrors physics.js <c>runOffAt</c>.</summary>
    public static double RunOffAt(PoCabinetTrack track, int i, int side) => track.RunoffAt(i, side) == 0 ? RunOff : RunOffWide;

    /// <summary>Where a car's centre meets the barrier at sample <paramref name="i"/> on <paramref name="side"/>. Mirrors physics.js <c>wallAt</c>.</summary>
    public static double WallAt(PoCabinetTrack track, int i, int side) => track.HalfWidthAt(i) + RunOffAt(track, i, side) - CarRadius * 0.5;

    /// <summary>What a car <paramref name="lateral"/> off the centerline at sample <paramref name="i"/> is on. Mirrors physics.js <c>surfaceAt</c>.</summary>
    public static int SurfaceAt(PoCabinetTrack track, int i, double lateral)
    {
        double hw = track.HalfWidthAt(i);
        double l = Math.Abs(lateral);
        int s = lateral > 0 ? 1 : -1;
        int k = track.KerbAt(i);
        if (k != 0 && (k > 0 ? 1 : -1) == s && l > hw - KerbInner && l < hw + KerbOuter)
        {
            return k == 2 || k == -2 ? SurfSausage : SurfKerb;
        }
        if (l <= hw) return SurfRoad;
        int kind = track.RunoffAt(i, s);
        return kind == 1 ? SurfGravel : kind == 2 ? SurfRunoff : SurfGrass;
    }

    /// <summary>Track limits: all four wheels past the edge (the kerb counts as track). Mirrors physics.js <c>beyondLimits</c>.</summary>
    public static bool Beyond(PoCabinetTrack track, int i, double lateral)
    {
        if (!track.TrackLimits) return false;   // no track limits here (the house)
        int s = lateral > 0 ? 1 : -1;
        int k = track.KerbAt(i);
        double edge = track.HalfWidthAt(i) + (k != 0 && (k > 0 ? 1 : -1) == s ? KerbOuter : 0);
        return Math.Abs(lateral) - HullRadius > edge;
    }

    /// <summary>Where the car ends up this step and how it is moving (<see cref="Bounce"/>'s state).</summary>
    private struct StepState
    {
        public double X, Y, Heading, V2, Slip, Spin;
    }

    /// <summary>
    /// The car has gone <paramref name="excess"/> into a barrier on side <paramref name="s"/> of it
    /// at <paramref name="proj"/>: put it back on the face and, if it was closing, damage it and
    /// take the closing speed off while preserving tangential scrape slip and induced yaw torque.
    /// Shared by the edge barriers and the dividers. Mirrors physics.js <c>bounce</c>.
    /// </summary>
    private static void Bounce(PoCabinetCarBody car, PoCabinetTrackProjection proj, double s, double excess, ref StepState st)
    {
        double nx = -proj.Ty * s, ny = proj.Tx * s;
        st.X -= nx * excess;
        st.Y -= ny * excess;
        double ch = PoCabinetDetMath.Cos(st.Heading), sh = PoCabinetDetMath.Sin(st.Heading);
        double vx = ch * st.V2 - sh * st.Slip, vy = sh * st.V2 + ch * st.Slip;
        double vn = vx * nx + vy * ny;
        if (vn > 0)
        {
            // The part of the body facing the barrier takes it, pushed straight back from it.
            double fn = nx * ch + ny * sh, sn = ny * ch - nx * sh;
            Hurt(car, vn, fn * (HullHalf + HullRadius), sn * HullRadius);
            double tx = vx - nx * vn, ty = vy - ny * vn;
            vx = tx * WallFriction - nx * vn * WallRestitution;
            vy = ty * WallFriction - ny * vn * WallRestitution;
            double speed = Math.Sqrt(vx * vx + vy * vy);
            if (speed > 1)
            {
                double travelH = st.V2 >= 0 ? PoCabinetDetMath.Atan2(vy, vx) : PoCabinetDetMath.Atan2(-vy, -vx);
                st.Heading = PoCabinetDetMath.WrapAngle(st.Heading + PoCabinetDetMath.WrapAngle(travelH - st.Heading) * 0.35);
            }
            double ch2 = PoCabinetDetMath.Cos(st.Heading), sh2 = PoCabinetDetMath.Sin(st.Heading);
            st.V2 = ch2 * vx + sh2 * vy;
            double newSlip = (-sh2 * vx + ch2 * vy) * WallSlipRetain;
            st.Slip = Math.Clamp(newSlip, -MaxSlip, MaxSlip);
            double torque = sn * WallScrapeTorque * Math.Min(1.5, vn / 50.0);
            st.Spin = Math.Clamp(st.Spin + torque, -MaxContactSpin, MaxContactSpin);
        }
    }

    /// <summary>Body style mass, yaw inertia, traction and engine-braking tables (0..4: coupe, hatchback, pickup, van, muscle). Mirrors physics.js.</summary>
    private static readonly double[] StyleMass = [1.0, 0.90, 1.18, 1.35, 1.08];
    private static readonly double[] StyleInertia = [YawInertia, 132, 184, 212, 165];
    private static readonly double[] StyleTraction = [1.02, 0.99, 1.05, 0.97, 1.03];
    private static readonly double[] StyleEngineBrake = [1.0, 0.92, 1.08, 1.12, 1.05];

    private static double SurfaceGripOf(int s, bool wet) =>
        s == SurfGrass ? GrassGrip : s == SurfGravel ? GravelGrip
        : s == SurfKerb ? (wet ? KerbWetGrip : KerbGrip) : s == SurfSausage ? SausageGrip : 1;

    private static double SurfaceDragOf(int s) =>
        s == SurfGrass ? GrassDecel : s == SurfGravel ? GravelDecel : s == SurfSausage ? SausageScrub : 0;

    /// <summary>Assign deterministic mass and yaw inertia from body style (0..4). Mirrors physics.js <c>setBodyStyle</c>.</summary>
    public static void SetStyle(PoCabinetCarBody body, int style)
    {
        int n = StyleMass.Length;
        int s = ((style % n) + n) % n;
        body.Style = s;
        body.Mass = StyleMass[s];
        body.Inertia = StyleInertia[s];
    }

    /// <summary>
    /// Advance one car by <paramref name="dt"/> in four continuous sub-steps (120 Hz internal integration
    /// at 30 Hz ticks) so kerbs, weight transfer, automatic gear shifts and fast contacts stay crisp.
    /// Mirrors physics.js <c>step</c>.
    /// </summary>
    public static void Step(PoCabinetTrack track, PoCabinetCarBody car, PoCabinetControls c, double dt, double grip, PoCabinetConditions cond = default)
    {
        double subDt = dt * 0.25;
        StepSub(track, car, c, subDt, grip, cond);
        StepSub(track, car, c, subDt, grip, cond);
        StepSub(track, car, c, subDt, grip, cond);
        StepSub(track, car, c, subDt, grip, cond);
    }

    private static void StepSub(PoCabinetTrack track, PoCabinetCarBody car, PoCabinetControls c, double dt, double grip, PoCabinetConditions cond)
    {
        double throttle = c.Throttle, brake = c.Brake, steer = c.Steer;
        double v = car.Speed;
        // The road under it (last tick's segment and surface): what it is on, and the grip the
        // patches, the rubber and the kerbs there give.
        int seg = car.SegHint;
        int surf = car.Surface;
        if (seg < 0) car.Z = track.HeightAt(car.Along);
        double surfaceGrip = SurfaceGripOf(surf, cond.Wet);
        // R07: Per-wheel left/right surface sampling (flank offset ±7 u) for realistic curb/grass bite.
        int surfL = surf, surfR = surf;
        if (seg >= 0)
        {
            surfL = SurfaceAt(track, seg, car.Lateral - 7.0);
            surfR = SurfaceAt(track, seg, car.Lateral + 7.0);
            surfaceGrip = surfaceGrip * 0.5 + (SurfaceGripOf(surfL, cond.Wet) + SurfaceGripOf(surfR, cond.Wet)) * 0.25;
            surfaceGrip *= track.GripAt(seg, car.Lateral, cond.Wet, cond.Rubber);
        }
        double groundNow = track.HeightAt(car.Along);
        bool airborne = car.Z > groundNow + 2.2;
        if (airborne) surfaceGrip *= 0.7;
        // What the hits have cost: a wrecked engine gives only a limp, and only until the car is
        // clear of the tarmac; a bent car pulls and has lost lock, power, top speed and grip.
        if (car.Wrecked)
        {
            throttle = Math.Abs(car.Lateral) > (seg >= 0 ? track.HalfWidthAt(seg) : track.HalfWidth) + WreckClear || v >= LimpSpeed ? 0 : Math.Min(throttle, LimpThrottle);
        }
        steer = Math.Min(1, Math.Max(-1, steer * (1 - LockLoss * Math.Abs(car.Pull)) + PullSteer * car.Pull));
        double power = 1 - PowerLoss * car.Engine;
        double top = MaxSpeed * (1 - TopLoss * car.Engine);
        grip = grip * (1 - GripLoss * car.Damage);
        // How steep the way it is pointing, how banked.
        double roadDot = seg >= 0 ? PoCabinetDetMath.Cos(car.Heading) * track.TangentX(seg) + PoCabinetDetMath.Sin(car.Heading) * track.TangentY(seg) : 0;
        double slope = seg >= 0 ? track.Grade(seg) * roadDot : 0;
        double bank = seg >= 0 ? track.Bank(seg) : 0;

        // ── Always-automatic 6-speed gearbox + RPM torque curve ─────────
        int g = car.Gear > 0 ? car.Gear : 1;
        double fwdV = Math.Max(0, v);
        static double RpmIn(double speed, int gearIdx) => speed / GearTopSpeed[gearIdx - 1] * RedlineRpm;
        int prevG = g;
        while (g < 6 && RpmIn(fwdV, g) > ShiftUpRpm) g++;
        while (g > 1 && RpmIn(fwdV, g) < ShiftDownRpm && RpmIn(fwdV, g - 1) < ShiftUpRpm - 600) g--;
        if (g > prevG) car.ShiftCut = ShiftCutSecs;
        car.Gear = g;
        double rpm = RpmIn(fwdV, g);
        if (g == 1 && fwdV < 20) rpm = Math.Max(rpm, IdleRpm + throttle * 4200 * (1 - fwdV / 20));
        car.Rpm = Math.Min(RedlineRpm, Math.Max(IdleRpm, rpm));
        double rpmNorm = Math.Clamp((car.Rpm - IdleRpm) / (RedlineRpm - IdleRpm), 0, 1);
        double gearBoost = 1.16 - (g - 1) * 0.05;
        double torqueFactor = (0.78 + 0.28 * PoCabinetDetMath.Sin(rpmNorm * Math.PI)) * gearBoost;
        if (car.ShiftCut > 0)
        {
            car.ShiftCut = Math.Max(0, car.ShiftCut - dt);
            torqueFactor *= 0.2;
        }

        // ── Threshold braking & progressive front wheel lockup ──────────
        double lockTarget = !airborne && brake > 0.84 && v > 28
            ? Math.Min(1, (brake - 0.84) / 0.16 * (0.45 + 0.55 * Math.Abs(steer)))
            : 0;
        car.BrakeLock += (lockTarget - car.BrakeLock) * Math.Min(1, dt * 10);

        // ── Longitudinal ────────────────────────────────────────────────
        double v2;
        if (v < -0.01)
        {
            // Rolling backwards: brake keeps reversing, throttle (or nothing) pulls back to zero.
            if (brake > 0 && throttle == 0)
            {
                v2 = Math.Max(-ReverseMax, v - ReverseAccel * brake * dt);
            }
            else
            {
                v2 = v + (throttle * Accel + CoastDecel) * dt;
                if (throttle == 0) v2 = Math.Min(v2, 0);
            }
        }
        else if (v <= 0.5 && throttle == 0 && brake > 0)
        {
            // Stopped with the brake held: that is the reverse gear.
            v2 = Math.Max(-ReverseMax, v - ReverseAccel * brake * dt);
        }
        else
        {
            int stIdx = Math.Clamp(car.Style, 0, StyleTraction.Length - 1);
            double ratio = v / top;
            // R04: Brake thermal fade when tyres/brakes are overheated and locking.
            double brakeFade = car.TyreTemp > 0.88 && car.BrakeLock > 0.25 ? (car.TyreTemp - 0.88) * 0.65 : 0;
            double brakeEff = 1 - 0.14 * car.BrakeLock - brakeFade;
            // R08: Per-style engine braking and drivetrain launch traction.
            double engineBrake = CoastDecel * StyleEngineBrake[stIdx] * (1 - throttle) * (1 + (6 - g) * 0.14);
            double a = throttle * Accel * StyleTraction[stIdx] * torqueFactor * power * grip * Math.Max(0, 1 - ratio * ratio)
                       - brake * BrakeDecel * brakeEff
                       - engineBrake;
            // Grass drags, gravel beaches the car, a raised kerb scrubs it.
            if (surf == SurfGrass && v > 25) a -= GrassDecel;
            else if (surf == SurfGravel && v > 8) a -= GravelDecel;
            else if (surf == SurfSausage && v > 15) a -= SausageScrub;
            // Downhill pulls the car on and uphill holds it back; past its top speed the air
            // takes the excess back.
            a -= SlopeGravity * slope;
            if (v > top) a -= OverspeedDrag * (v - top);
            v2 = Math.Max(0, v + a * dt);
        }

        // ── Steering with R01 Pacejka slip, R02 weight transfer, R03 crest unloading & R04 thermal window ──
        double speedAbs = Math.Abs(v2);
        double lockScale = Math.Min(1, speedAbs / SteerFullSpeed);
        double omegaWanted = steer * SteerRate * lockScale * (v2 < 0 ? -1 : 1);
        double heatIn = (Math.Abs(steer) * (speedAbs / MaxSpeed) * 0.08 + brake * 0.06 + (car.Sliding ? 0.14 : 0) + car.BrakeLock * 0.12) * dt;
        double coolOut = (0.015 + 0.015 * (speedAbs / MaxSpeed)) * Math.Max(0, car.TyreTemp - 0.45) * dt;
        car.TyreTemp = Math.Clamp(car.TyreTemp + heatIn - coolOut, 0.3, 1.0);
        // R04: Optimal thermal window peak at 0.78 (cold < 0.52, graining > 0.90).
        double tempDelta = car.TyreTemp - 0.78;
        double overheat = car.TyreTemp > 0.90 ? (car.TyreTemp - 0.90) * 0.8 : 0;
        double coldPen = car.TyreTemp < 0.52 ? (0.52 - car.TyreTemp) * 0.22 : 0;
        double tempGrip = Math.Max(0.85, 1.04 - 0.18 * tempDelta * tempDelta - overheat - coldPen);
        // R03: Crest unloading / valley compression normal force from vertical curvature.
        double crestLoad = 1.0;
        if (seg >= 0)
        {
            int nextSeg = (seg + 1) % track.Count;
            double dGrade = (track.Grade(nextSeg) - track.Grade(seg)) / Math.Max(10.0, track.SegLen(seg));
            crestLoad = Math.Clamp(1.0 + dGrade * v * v / GravityZ, 0.45, 1.30);
        }
        // R02: Banked load + dynamic longitudinal/lateral weight transfer + friction circle + lockup washout.
        double camber = omegaWanted > 0 ? -bank : bank;
        double longLoad = Math.Clamp((v2 - v) / (Accel * dt + 1e-6), -0.45, 0.45);
        double trailBonus = brake > 0.05 && brake < 0.70 ? 0.10 : 0.0;
        double loadFactor = Math.Max(0.62, 1.0 - TrailLoss * brake * brake - Math.Max(0, longLoad) * 0.06 + trailBonus - 0.28 * car.BrakeLock);
        double omegaGrip = GripAccel * grip * surfaceGrip * tempGrip * Math.Sqrt(crestLoad) * (1 + BankGrip * Math.Min(1, Math.Max(-0.5, camber)))
            * loadFactor / Math.Max(speedAbs, 1);
        double absWanted = Math.Abs(omegaWanted);
        double omega;
        if (absWanted <= omegaGrip)
        {
            omega = omegaWanted;
        }
        else
        {
            // R01: Smooth Pacejka peak-and-falloff slip curve (bite 1.03 near sr=1.08 -> 0.82 at high slip).
            double sr = absWanted / Math.Max(omegaGrip, 1e-5);
            double over = Math.Min(1.2, sr - 1.0);
            double tail = 1.0 + 0.03 * PoCabinetDetMath.Sin(Math.Min(1.0, over / 0.16) * Math.PI) - 0.18 * (over / 1.2) * (over / 1.2);
            omega = (omegaWanted > 0 ? 1 : -1) * omegaGrip * tail;
        }
        car.Sliding = (absWanted > omegaGrip * 1.02 && speedAbs > 30) || car.BrakeLock > 0.35;
        if (car.Sliding)
        {
            double excess = Math.Clamp(absWanted / Math.Max(omegaGrip, 1e-5) - 0.65, 0.35, 1.5);
            v2 = v2 > 0 ? Math.Max(0, v2 - ScrubDecel * excess * dt) : Math.Min(0, v2 + ScrubDecel * excess * dt);
        }

        // What a contact left behind: tyres scrub slip/spin off (R01 counter-steer bonus bleeds slip 18% faster).
        double counterSteer = Math.Abs(car.Slip) > 6 && steer * car.Slip < 0 ? 1.18 : 1.0;
        double slipGrip = SlipDecel * grip * surfaceGrip * counterSteer * dt;
        double slip = car.Slip > 0 ? Math.Max(0, car.Slip - slipGrip) : Math.Min(0, car.Slip + slipGrip);
        double spin = car.Spin > 0 ? Math.Max(0, car.Spin - SpinDecel * dt) : Math.Min(0, car.Spin + SpinDecel * dt);
        // R07: Asymmetric left/right off-tarmac wheel drag yaw pull.
        if (seg >= 0 && (surfL >= SurfGrass || surfR >= SurfGrass) && surfL != surfR && speedAbs > 20)
        {
            double dragDiff = SurfaceDragOf(surfR) - SurfaceDragOf(surfL);
            spin = Math.Clamp(spin + dragDiff * 0.00055 * Math.Min(1.0, speedAbs / 140.0) * dt * 30.0, -MaxContactSpin, MaxContactSpin);
        }
        // A raised kerb throws the car out, away from the apex, by how fast it takes it.
        if (surf == SurfSausage && speedAbs > 15) slip += (car.Lateral > 0 ? 1 : -1) * roadDot * SausageKick * speedAbs * dt;
        if (Math.Abs(slip) > SlipSliding) car.Sliding = true;

        double heading = car.Heading + (omega + spin) * dt;
        double ch = PoCabinetDetMath.Cos(heading), sh = PoCabinetDetMath.Sin(heading);
        var st = new StepState
        {
            X = car.X + (ch * v2 - sh * slip) * dt,
            Y = car.Y + (sh * v2 + ch * slip) * dt,
            Heading = heading,
            V2 = v2,
            Slip = slip,
            Spin = spin,
        };

        // ── Track: the barriers at the edge of the run-off (deeper where it is gravel or
        // tarmac), and a road divider, faced from whichever side the car is on ──
        var proj = track.Project(st.X, st.Y, car.SegHint);
        int side = proj.Lateral > 0 ? 1 : -1;
        double wallLat = WallAt(track, proj.Index, side);
        if (Math.Abs(proj.Lateral) > wallLat)
        {
            Bounce(car, proj, side, Math.Abs(proj.Lateral) - wallLat, ref st);
            proj = track.Project(st.X, st.Y, proj.Index);
        }
        if (track.IslandIndexAt(proj.Index) >= 0)
        {
            double lo = track.IslandLo(proj.Index) - CarRadius * 0.5, hi = track.IslandHi(proj.Index) + CarRadius * 0.5;
            if (proj.Lateral > lo && proj.Lateral < hi)
            {
                double toLo = proj.Lateral - lo, toHi = hi - proj.Lateral;
                if (toLo < toHi) Bounce(car, proj, 1, toLo, ref st);
                else Bounce(car, proj, -1, toHi, ref st);
                proj = track.Project(st.X, st.Y, proj.Index);
            }
        }

        car.X = st.X;
        car.Y = st.Y;
        car.Heading = PoCabinetDetMath.WrapAngle(st.Heading);
        car.Speed = st.V2;
        car.Slip = st.Slip;
        car.Spin = st.Spin;
        car.SegHint = proj.Index;
        car.Lateral = proj.Lateral;
        car.Surface = SurfaceAt(track, proj.Index, proj.Lateral);
        car.Wide = Beyond(track, proj.Index, proj.Lateral);
        AdvanceDistance(track, car, proj.Along);

        // 2.5D vertical clearance & suspension spring-damper integration
        double groundZ = track.HeightAt(car.Along) + (car.Surface == SurfSausage ? 0.55 : 0.0);
        double targetZ = groundZ;
        double dz = car.Z - targetZ;
        if (dz > 0.8)
        {
            car.Vz -= GravityZ * dt;
            car.Z += car.Vz * dt;
            if (car.Z <= targetZ)
            {
                // It lands moving with the road, not stopped dead: on a long descent the road is
                // falling away under it, and a car left at Vz = 0 took off again the next tick and
                // skipped the whole way down. Mirrors physics.js.
                double roadVz = track.Grade(proj.Index) * Math.Max(0, car.Speed) * roadDot;
                double impactV = roadVz - car.Vz;
                car.Z = targetZ;
                car.Vz = roadVz;
                car.Susp = Math.Clamp(impactV * 0.08, -1, 1);
            }
            else
            {
                car.Susp += (-0.35 - car.Susp) * Math.Min(1, dt * 8.0);
            }
        }
        else
        {
            double gradeVz = track.Grade(proj.Index) * Math.Max(0, car.Speed) * roadDot;
            double compAccel = -SuspK * dz - SuspDamp * (car.Vz - gradeVz);
            car.Vz += compAccel * dt;
            car.Z += car.Vz * dt;
            // Bottomed out: it cannot be sinking faster than the road itself is falling (0 on the flat).
            if (car.Z < targetZ - 0.8) { car.Z = targetZ - 0.8; if (car.Vz < Math.Min(0, gradeVz)) car.Vz = Math.Min(0, gradeVz); }
            if (Math.Abs(car.Z - targetZ) < 1e-7 && Math.Abs(car.Vz) < 1e-5) { car.Z = targetZ; car.Vz = 0; }
            car.Susp = Math.Clamp((targetZ - car.Z) * 1.4, -1, 1);
        }
    }

    /// <summary>Unwrap the loop position into race distance (so reversing over the line un-counts it).</summary>
    private static void AdvanceDistance(PoCabinetTrack track, PoCabinetCarBody car, double along)
    {
        double delta = along - car.Along;
        double half = track.Length * 0.5;
        if (delta > half) delta -= track.Length;
        else if (delta < -half) delta += track.Length;
        car.Distance += delta;
        car.Along = along;
    }

    /// <summary>
    /// Where two hulls touch: false when they are apart, else the unit normal (a → b), the
    /// overlap depth and the contact point. Mirrors physics.js <c>hullContact</c> (slack 0).
    /// </summary>
    internal static bool HullContact(PoCabinetCarBody a, PoCabinetCarBody b,
        out double nx, out double ny, out double depth, out double cx, out double cy)
    {
        nx = ny = depth = cx = cy = 0;
        double reach = (HullHalf + HullRadius) * 2;
        double dx = b.X - a.X, dy = b.Y - a.Y;
        if (dx > reach || dx < -reach || dy > reach || dy < -reach) return false;
        double ahx = PoCabinetDetMath.Cos(a.Heading), ahy = PoCabinetDetMath.Sin(a.Heading);
        double bhx = PoCabinetDetMath.Cos(b.Heading), bhy = PoCabinetDetMath.Sin(b.Heading);
        // Closest points of the two spines: a + s·ha and b + t·hb, s and t in ±HullHalf.
        double dot = ahx * bhx + ahy * bhy;
        double da = -(ahx * dx + ahy * dy), db = -(bhx * dx + bhy * dy);
        double denom = 1 - dot * dot;
        // Within ~10° of parallel the sides meet along their overlap, not at one end: take its
        // middle, or every side-by-side rub would turn both cars.
        double s = denom > 0.03 ? (dot * db - da) / denom : -da * 0.5;
        s = Math.Min(HullHalf, Math.Max(-HullHalf, s));
        double t = dot * s + db;
        if (t < -HullHalf)
        {
            t = -HullHalf;
            s = Math.Min(HullHalf, Math.Max(-HullHalf, t * dot - da));
        }
        else if (t > HullHalf)
        {
            t = HullHalf;
            s = Math.Min(HullHalf, Math.Max(-HullHalf, t * dot - da));
        }
        double px = a.X + ahx * s, py = a.Y + ahy * s;
        double qx = b.X + bhx * t, qy = b.Y + bhy * t;
        double ex = qx - px, ey = qy - py;
        double d = Math.Sqrt(ex * ex + ey * ey);
        if (d <= 1e-6 || d >= HullRadius * 2) return false;
        nx = ex / d;
        ny = ey / d;
        depth = HullRadius * 2 - d;
        cx = (px + qx) * 0.5;
        cy = (py + qy) * 0.5;
        return true;
    }

    private static void ClampBarrier(PoCabinetTrack track, PoCabinetCarBody car)
    {
        var proj = track.Project(car.X, car.Y, car.SegHint);
        int side = proj.Lateral > 0 ? 1 : -1;
        double wallLat = WallAt(track, proj.Index, side);
        double absLat = Math.Abs(proj.Lateral);
        if (absLat > wallLat)
        {
            double excess = absLat - wallLat;
            double nx = -proj.Ty * side, ny = proj.Tx * side;
            car.X -= nx * excess;
            car.Y -= ny * excess;
            double ch = PoCabinetDetMath.Cos(car.Heading), sh = PoCabinetDetMath.Sin(car.Heading);
            double vx = ch * car.Speed - sh * car.Slip, vy = sh * car.Speed + ch * car.Slip;
            double vn = vx * nx + vy * ny;
            if (vn > 0)
            {
                vx -= nx * vn * (1 + WallRestitution);
                vy -= ny * vn * (1 + WallRestitution);
                car.Speed = ch * vx + sh * vy;
                car.Slip = Math.Clamp((-sh * vx + ch * vy) * WallSlipRetain, -MaxSlip, MaxSlip);
            }
            proj = track.Project(car.X, car.Y, proj.Index);
        }
        if (track.IslandIndexAt(proj.Index) >= 0)
        {
            double lo = track.IslandLo(proj.Index) - CarRadius * 0.5, hi = track.IslandHi(proj.Index) + CarRadius * 0.5;
            if (proj.Lateral > lo && proj.Lateral < hi)
            {
                double toLo = proj.Lateral - lo, toHi = hi - proj.Lateral;
                int iside = toLo < toHi ? 1 : -1;
                double excess = toLo < toHi ? toLo : toHi;
                double nx = -proj.Ty * iside, ny = proj.Tx * iside;
                car.X -= nx * excess;
                car.Y -= ny * excess;
                proj = track.Project(car.X, car.Y, proj.Index);
            }
        }
        car.SegHint = proj.Index;
        car.Lateral = proj.Lateral;
        car.Along = proj.Along;
    }

    private static readonly double[] CcdBackFracs = [0.75, 0.50, 0.25];

    /// <summary>
    /// Broadphase sort-and-sweep + multi-iteration PGS solver with swept TOI CCD, tangential friction,
    /// velocity-adaptive crush restitution, 2.5D vertical clearance, and simultaneous wall projection.
    /// Identically mirrored in JS (<c>resolveContacts</c>).
    /// </summary>
    public static void ResolveContacts(PoCabinetTrack track, PoCabinetCarBody[] cars)
    {
        int n = cars.Length;
        if (n < 2) return;
        Span<int> order = n <= 256 ? stackalloc int[n] : new int[n];
        for (int k = 0; k < n; k++) order[k] = k;
        for (int i = 1; i < n; i++)
        {
            int key = order[i];
            double keyAlong = cars[key].Along;
            int p = i - 1;
            while (p >= 0)
            {
                int cur = order[p];
                double curAlong = cars[cur].Along;
                if (curAlong < keyAlong || (curAlong == keyAlong && cur < key)) break;
                order[p + 1] = cur;
                p--;
            }
            order[p + 1] = key;
        }

        for (int iter = 0; iter < SolverIterations; iter++)
        {
            bool anyMoved = false;
            for (int ii = 0; ii < n; ii++)
            {
                int aIdx = order[ii];
                var a = cars[aIdx];
                if (track.Parked(a.Distance)) continue;
                for (int step = 1; step < n; step++)
                {
                    int jj = ii + step;
                    if (jj >= n) jj -= n;
                    int bIdx = order[jj];
                    var b = cars[bIdx];
                    double gap = b.Along - a.Along;
                    if (gap < 0) gap += track.Length;
                    if (gap > SameRoad) break;
                    if ((gap == 0 && bIdx <= aIdx) || track.Parked(b.Distance)) continue;
                    if (Math.Abs(a.Z - b.Z) > VerticalClearance) continue;

                    double ahx = PoCabinetDetMath.Cos(a.Heading), ahy = PoCabinetDetMath.Sin(a.Heading);
                    double bhx = PoCabinetDetMath.Cos(b.Heading), bhy = PoCabinetDetMath.Sin(b.Heading);
                    double nx, ny, depth, cx, cy;
                    bool hasHit = HullContact(a, b, out nx, out ny, out depth, out cx, out cy);
                    double toiBack = 0;
                    if (!hasHit && iter == 0)
                    {
                        double avx = ahx * a.Speed - ahy * a.Slip, avy = ahy * a.Speed + ahx * a.Slip;
                        double bvx = bhx * b.Speed - bhy * b.Slip, bvy = bhy * b.Speed + bhx * b.Slip;
                        double rvx0 = avx - bvx, rvy0 = avy - bvy;
                        if (rvx0 * rvx0 + rvy0 * rvy0 > CcdSpeedSq)
                        {
                            double ax0 = a.X, ay0 = a.Y, ah0 = a.Heading;
                            double bx0 = b.X, by0 = b.Y, bh0 = b.Heading;
                            for (int c = 0; c < CcdBackFracs.Length; c++)
                            {
                                double tb = CcdBackFracs[c] * TickSeconds;
                                a.X = ax0 - avx * tb; a.Y = ay0 - avy * tb; a.Heading = PoCabinetDetMath.WrapAngle(ah0 - a.Spin * tb);
                                b.X = bx0 - bvx * tb; b.Y = by0 - bvy * tb; b.Heading = PoCabinetDetMath.WrapAngle(bh0 - b.Spin * tb);
                                if (HullContact(a, b, out nx, out ny, out depth, out cx, out cy))
                                {
                                    hasHit = true;
                                    toiBack = tb;
                                    ahx = PoCabinetDetMath.Cos(a.Heading); ahy = PoCabinetDetMath.Sin(a.Heading);
                                    bhx = PoCabinetDetMath.Cos(b.Heading); bhy = PoCabinetDetMath.Sin(b.Heading);
                                    break;
                                }
                            }
                            if (!hasHit)
                            {
                                a.X = ax0; a.Y = ay0; a.Heading = ah0;
                                b.X = bx0; b.Y = by0; b.Heading = bh0;
                            }
                        }
                    }
                    if (!hasHit) continue;

                    double rax = cx - a.X, ray = cy - a.Y;
                    double rbx = cx - b.X, rby = cy - b.Y;
                    double invMa = 1.0 / (a.Mass > 0 ? a.Mass : 1.0);
                    double invMb = 1.0 / (b.Mass > 0 ? b.Mass : 1.0);
                    double invIa = 1.0 / (a.Inertia > 0 ? a.Inertia : YawInertia);
                    double invIb = 1.0 / (b.Inertia > 0 ? b.Inertia : YawInertia);
                    double invMassSum = invMa + invMb;
                    double shareA = invMa / invMassSum, shareB = invMb / invMassSum;
                    a.X -= nx * depth * shareA;
                    a.Y -= ny * depth * shareA;
                    b.X += nx * depth * shareB;
                    b.Y += ny * depth * shareB;

                    double vax = ahx * a.Speed - ahy * a.Slip - a.Spin * ray, vay = ahy * a.Speed + ahx * a.Slip + a.Spin * rax;
                    double vbx = bhx * b.Speed - bhy * b.Slip - b.Spin * rby, vby = bhy * b.Speed + bhx * b.Slip + b.Spin * rbx;
                    double rvx = vax - vbx, rvy = vay - vby;
                    double closing = rvx * nx + rvy * ny;
                    if (closing <= 0)
                    {
                        if (toiBack > 0)
                        {
                            a.X += (ahx * a.Speed - ahy * a.Slip) * toiBack;
                            a.Y += (ahy * a.Speed + ahx * a.Slip) * toiBack;
                            a.Heading = PoCabinetDetMath.WrapAngle(a.Heading + a.Spin * toiBack);
                            b.X += (bhx * b.Speed - bhy * b.Slip) * toiBack;
                            b.Y += (bhy * b.Speed + bhx * b.Slip) * toiBack;
                            b.Heading = PoCabinetDetMath.WrapAngle(b.Heading + b.Spin * toiBack);
                        }
                        continue;
                    }
                    double rest = closing <= 42 ? ContactRestitution : Math.Max(0.08, ContactRestitution - (closing - 42) * 0.002);
                    double armA = rax * ny - ray * nx, armB = rbx * ny - rby * nx;
                    double impulse = (1 + rest) * closing / (invMassSum + armA * armA * invIa + armB * armB * invIb);

                    double tx = -ny, ty = nx;
                    double vt = rvx * tx + rvy * ty;
                    double armTa = rax * ty - ray * tx, armTb = rbx * ty - rby * tx;
                    double denomT = invMassSum + armTa * armTa * invIa + armTb * armTb * invIb;
                    double jt = Math.Clamp(-vt / denomT, -impulse * ContactFriction, impulse * ContactFriction);

                    double jx = impulse * nx + jt * tx, jy = impulse * ny + jt * ty;
                    a.Speed -= invMa * (jx * ahx + jy * ahy);
                    a.Slip -= invMa * (jy * ahx - jx * ahy);
                    a.Spin -= (impulse * armA + jt * armTa) * invIa;
                    b.Speed += invMb * (jx * bhx + jy * bhy);
                    b.Slip += invMb * (jy * bhx - jx * bhy);
                    b.Spin += (impulse * armB + jt * armTb) * invIb;

                    a.Speed = Math.Min(MaxSpeed * 1.08, Math.Max(-ContactSpeedFloor, a.Speed));
                    b.Speed = Math.Min(MaxSpeed * 1.08, Math.Max(-ContactSpeedFloor, b.Speed));
                    a.Slip = Math.Min(MaxSlip, Math.Max(-MaxSlip, a.Slip));
                    b.Slip = Math.Min(MaxSlip, Math.Max(-MaxSlip, b.Slip));
                    a.Spin = Math.Min(MaxContactSpin, Math.Max(-MaxContactSpin, a.Spin));
                    b.Spin = Math.Min(MaxContactSpin, Math.Max(-MaxContactSpin, b.Spin));

                    if (toiBack > 0)
                    {
                        double ah1 = PoCabinetDetMath.WrapAngle(a.Heading + a.Spin * toiBack);
                        double bh1 = PoCabinetDetMath.WrapAngle(b.Heading + b.Spin * toiBack);
                        double ac1 = PoCabinetDetMath.Cos(ah1), as1 = PoCabinetDetMath.Sin(ah1);
                        double bc1 = PoCabinetDetMath.Cos(bh1), bs1 = PoCabinetDetMath.Sin(bh1);
                        a.X += (ac1 * a.Speed - as1 * a.Slip) * toiBack;
                        a.Y += (as1 * a.Speed + ac1 * a.Slip) * toiBack;
                        a.Heading = ah1;
                        b.X += (bc1 * b.Speed - bs1 * b.Slip) * toiBack;
                        b.Y += (bs1 * b.Speed + bc1 * b.Slip) * toiBack;
                        b.Heading = bh1;
                    }

                    if (iter == 0)
                    {
                        Hurt(a, closing * Math.Sqrt(2 * shareA), rax * ahx + ray * ahy, ray * ahx - rax * ahy);
                        Hurt(b, closing * Math.Sqrt(2 * shareB), rbx * bhx + rby * bhy, rby * bhx - rbx * bhy);
                    }
                    if (n > 2)
                    {
                        ClampBarrier(track, a);
                        ClampBarrier(track, b);
                    }
                    anyMoved = true;
                }
            }
            if (!anyMoved) break;
        }
    }

    /// <summary>
    /// A hit on <paramref name="car"/> closing at <paramref name="closing"/> u/s, landing
    /// (<paramref name="fwd"/>, <paramref name="side"/>) from its centre in its own frame (+ =
    /// ahead, + = right). What it costs goes as the square of the closing speed over
    /// <see cref="DamageFloor"/>: structure wherever it lands, the engine mostly from the nose,
    /// and the alignment from a corner (the car pulls toward it). Mirrors physics.js <c>hurt</c>
    /// (which also reports the hit to the renderer for the dents).
    /// </summary>
    public static void Hurt(PoCabinetCarBody car, double closing, double fwd, double side)
    {
        double e = closing - DamageFloor;
        if (!(e > 0) || car.Wrecked) return;
        double s = e * e / DamageScale;
        bool nose = fwd > HullHalf;
        double across = Math.Min(1, Math.Max(-1, side / HullRadius));
        car.Damage = Math.Min(1, car.Damage + s);
        car.Engine = Math.Min(1, car.Engine + s * (nose ? EngineNose : EngineOther));
        car.Pull = Math.Min(1, Math.Max(-1, car.Pull + across * s * (nose ? PullNose : PullOther)));
        if (car.Damage >= 1 || car.Engine >= 1) car.Wrecked = true;
    }

    /// <summary>Columns of the starting grid: realistic 2-wide F1/GT staggered formation.</summary>
    public static int GridColumns(PoCabinetTrack _) => 2;

    /// <summary>
    /// Distance behind the line of grid row <paramref name="row"/>. Rows are
    /// <see cref="GridRow"/> apart, but none stands on a bend tighter than one and a half road
    /// widths: there the slots of neighbouring rows fan into each other, so the row moves back
    /// to where the road has straightened.
    /// </summary>
    public static double GridBack(PoCabinetTrack track, int row)
    {
        double limit = 1 / (track.HalfWidth * 1.5);
        double back = 18;
        for (int r = 0; back < track.Length;)
        {
            double at = track.Length - back;
            if (track.MaxCurvature(at - 25, at + 25) > limit)
            {
                back += 8;
                continue;
            }
            if (r == row) break;
            r++;
            back += GridRow;
        }
        return back;
    }

    /// <summary>
    /// Starting-grid slot <paramref name="slot"/>: staggered 2-by-2 F1/GT rows across the tarmac,
    /// pole just behind the line, so every car's race distance starts negative and lap 1 ends at one lap length.
    /// </summary>
    public static void GridSlot(PoCabinetTrack track, PoCabinetCarBody car, int slot)
    {
        int cols = GridColumns(track);
        int col = slot % cols;
        double back = GridBack(track, slot / cols) + (col == 1 ? GridStagger : 0);
        double spacing = Math.Max(GridColumn, track.HalfWidth * 0.68);
        double lateral = (col - (cols - 1) / 2.0) * spacing;
        var p = track.PointAt(track.Length - back);
        car.X = p.X + -p.Ty * lateral;
        car.Y = p.Y + p.Tx * lateral;
        car.Heading = PoCabinetDetMath.Atan2(p.Ty, p.Tx);
        car.Speed = 0;
        car.Slip = 0;
        car.Spin = 0;
        // Hinted with where the slot is: a long grid runs back over other parts of a course
        // that crosses itself, and a blind nearest-point search can land on the wrong level.
        var proj = track.Project(car.X, car.Y, track.IndexAt(track.Length - back));
        car.SegHint = proj.Index;
        car.Along = proj.Along;
        car.Lateral = proj.Lateral;
        car.Z = track.HeightAt(proj.Along);
        car.Vz = 0;
        car.Susp = 0;
        car.Surface = SurfRoad;
        car.Wide = false;
        car.LastSteer = 0;
        car.ReverseTicks = 0;
        // Race distance starts negative: the slot's own distance behind the line, corrected by
        // where the car projects (a bend moves an outer slot a little along the road). Not
        // "along minus a lap": a front-row slot on a tight last bend can project past the line.
        double off = proj.Along - (track.Length - back);
        if (off > track.Length * 0.5) off -= track.Length;
        else if (off < -track.Length * 0.5) off += track.Length;
        car.Distance = off - back;
    }
}
