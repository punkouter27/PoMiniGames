// commentaryLines.js — the ringside line bank and the no-repeat picker behind commentary.js.
//
// The lines are keyed by the kinds commentary.js fires (combo, big, perfect, counter, danger, comeback,
// clock, knockdown, grab, taunt, crate). {A} is the fighter the call is about, {B} the other one, {N} a
// hit count. Kinds that commentary.js fires with no second fighter (danger, comeback, clock, taunt, crate)
// only use {A}; the clock call has no meaningful {A} at all, so those lines use neither. Same tone as
// the originals: a hall announcer with a soft spot for Washington puns, never cruel about a real person.
//
// Text only. Captions are shown by commentary.js; PoSpeech reads them aloud if the player opted into the
// browser voice. There is no pre-rendered audio for these.
export const MORE_LINES = {
  combo: [
    '{A} just keeps filing amendments to {B}\'s ribs — that is {N} and counting!',
    '{N} straight from {A}! {B} is trapped in a rolling filibuster of fists!',
    'That is a {N}-hit string and {B} never got a word in!',
    '{A} is working through the whole agenda — {N} items so far!',
    '{N} hits! {B} has been served the full tasting menu!',
    'It is a metronome of misery! {A} has landed {N} on {B}!',
    '{A} is on a roll! {N} in a row and {B} is just along for the ride!',
    'Somebody call a recess — {A} has {B} in a {N}-hit tailspin!',
    '{A} strings {N} together like a campaign speech with no pauses!',
    'Left, right, left, kick — that is {N} for {A}, and {B} cannot find the door!',
    'Pure momentum! {A} turns {B} into a speed bag for {N} hits!',
    'The hall is counting along — {N}! {A} does not want to stop!',
    '{A} just rattled off {N} like it was a roll call vote!',
    'Nobody is blocking this! {N} unanswered for {A}!',
    '{B} is on the receiving end of a {N}-hit lecture from {A}!',
    '{A} lands {N} and {B} has not touched the floor yet. Nobody has!',
  ],
  big: [
    '{A} just rang {B}\'s bell from across the building!',
    'That one will be in the highlight reel! {A} with the big shot!',
    'Thunder from {A}! {B} is looking for the lights that went out!',
    '{B} was not ready for that — {A} landed a real one!',
    'Oh my! {A} hit {B} so hard the ropes apologized!',
    'The entire front row just flinched — what a blow from {A}!',
    '{A} lands a beauty and {B} is wearing it!',
    'That is a signed-and-sealed shot from {A}!',
    'Somebody check {B}\'s pulse and the scoreboard — {A} just detonated!',
    '{A} winds up like a town hall question and delivers a knockout one!',
    'A bruiser of a blow from {A}! {B} rocked back on their heels!',
    'Heavy artillery from {A}! {B} took it right on the chin!',
    '{A} just hit {B} with the full weight of the executive branch!',
    'Did you see that?! {A} just reorganized {B}\'s whole afternoon!',
    'That one landed in two time zones! Big hit by {A}!',
    'Everyone heard that. {A} found the sweet spot on {B}!',
  ],
  perfect: [
    'Perfect guard! {A} saw that coming from the parking lot!',
    '{A} reads {B} like the fine print and slams the door!',
    'Immaculate timing — {A} shut {B} down at the last millisecond!',
    '{B} threw it, {A} caught it, and now {B} is wide open!',
    'A wall goes up! {A} swatted that away like it was nothing!',
    'That is a masterclass in defense by {A}!',
    '{A} with a veto, and it sticks! {B} bounced right off!',
    'Not a scratch on {A}! Perfect read!',
    '{A} stood in the doorway and {B} walked right into it!',
    'Frame-perfect from {A}! {B} cannot believe it!',
    'The guard snaps up at exactly the right moment — {A} is on fire!',
    '{A} made {B} look predictable, and that is a polite word for it!',
    'Slammed shut! {A} blocks with total precision!',
    'That is how you defend it, folks — {A} makes it look easy!',
    '{B} did everything right except hit {A}!',
    'Beautifully blocked! Now {A} gets the opening!',
  ],
  counter: [
    '{B} swung, {A} answered! What a counter!',
    'Right back at you — {A} makes {B} regret that swing!',
    '{A} waited, and then {A} struck! Beautiful counter!',
    '{B} left the door open and {A} walked in with a haymaker!',
    'The counter lands clean! {A} turned {B}\'s attack into a gift!',
    'Gotcha! {A} punishes {B} on the way out!',
    '{A} counters with a smile — {B} never saw it coming!',
    'That is a punish if I have ever seen one! {A} cashes in!',
    '{A} spots the opening and takes it! {B} will not forget that one!',
    'Turnabout is fair play — {A} with the counter on {B}!',
    '{B} was committed, and {A} made them pay for it!',
    'Return fire from {A}! Right on the target!',
    'Quick hands from {A}! A counter in the blink of an eye!',
    'Patience pays off for {A}! The counter connects!',
    '{A} lets {B} overextend and punishes it instantly!',
    'You swing, you pay — {A} collects from {B}!',
  ],
  danger: [
    '{A} is wobbling badly — the corner is getting nervous!',
    'Trouble for {A}! One good exchange could end it!',
    '{A} is down to the last reserves and the crowd knows it!',
    'That is not a healthy bar for {A}! Survival mode!',
    '{A} is hanging on by a thread out there!',
    'Alarm bells ringing! {A} needs to stop taking those hits!',
    '{A} looks like a budget with no money left!',
    'The red zone for {A}! Everything hurts now!',
    'Can {A} weather this? The bar says barely!',
    '{A} is running on pride and not much else!',
    'You can feel the tension — {A} is nearly out of road!',
    '{A} is one step from the canvas, and everybody can see it!',
    'Careful, {A}! There is not much left in the tank!',
    'This could end any second for {A}!',
    '{A} is in the danger zone! Somebody hold on to something!',
    'The knees are going on {A}! Time for a miracle!',
  ],
  comeback: [
    'What a turnaround! {A} was dead in the water and now leads!',
    '{A} snatches the lead back and the hall erupts!',
    'Never count out {A}! A full reversal of fortune!',
    'From the brink to the front! {A} has flipped this fight!',
    'It was supposed to be over — {A} clearly did not get the memo!',
    '{A} is back from the dead and ahead on the scorecard!',
    'The tide has turned and {A} is riding it!',
    'Down, but never out — {A} takes the lead!',
    '{A} just pulled off the political miracle of the evening!',
    'Look at that! The underdog {A} is on top now!',
    'The momentum swings hard — {A} owns this fight now!',
    'A lead change! {A} came from way behind!',
    'Talk about a rebound! {A} has taken command!',
    'Everyone had written {A} off. Everyone was wrong!',
    '{A} refuses to lose! The lead is theirs!',
    'The biggest swing of the night — {A} has the advantage!',
  ],
  clock: [
    'Ten seconds, folks! Everything on the line!',
    'The clock is running down — someone had better throw something!',
    'We are in the closing stretch and the judges are watching!',
    'Final ten! Leave it all in the ring!',
    'Time is almost up, and the scorecards are close!',
    'Last gasp, last chance — ten seconds remain!',
    'Hear that? The crowd is counting down!',
    'Ten to go! A single punch could decide it!',
    'The bell is almost here! Make it count!',
    'The final seconds are ticking away!',
    'This is it — the last ten seconds of the round!',
    'It is going to the wire! Ten seconds left!',
    'Less than ten! The scoreboard is the only thing that matters now!',
    'The deadline is looming — ten seconds to go!',
    'Both corners are screaming now! Ten seconds!',
    'Clock watchers beware — the end of the round is near!',
  ],
  knockdown: [
    '{B} hits the canvas! {A} landed everything on that one!',
    'Timber! {B} is down and {A} is standing over them!',
    'Down goes {B}! The referee is already counting!',
    '{A} floors {B} — can they rise before ten?',
    'That is a knockdown! {B} is staring at the lights!',
    '{B} is on the mat and {A} just rewrote this fight!',
    'A heavy fall for {B}! Nobody saw that coming!',
    '{A} puts {B} on the floor in front of the whole hall!',
    'The ring shook when {B} landed! What a knockdown by {A}!',
    '{B} is down! Let us see if they can answer the count!',
    '{A} flattens {B}! The crowd is on its feet!',
    'Lights out for a moment! {B} has been dropped by {A}!',
    '{B} wanted a nap and {A} supplied the mattress!',
    'That is the end of the exchange — {A} drops {B}!',
    'Floored! {B} never recovered from that shot by {A}!',
    '{B} is down and the ref waves {A} back to the corner!',
  ],
  grab: [
    '{A} hoists {B} and sends them flying!',
    'No escape from that grip! {A} throws {B} across the ring!',
    '{B} is airborne courtesy of {A}!',
    'A big toss from {A}! {B} went for a ride!',
    '{A} grabbed on and did not let go until {B} was on the mat!',
    'Wrestling at its finest! {A} dumps {B} on the canvas!',
    '{A} found a handle and used it on {B}!',
    'Hands everywhere — and then {B} is on the ground!',
    '{A} just reminded {B} that guards do not stop grabs!',
    'There goes {B}! {A} threw them like a bad idea!',
    'A grappling clinic from {A}!',
    '{A} takes {B} for an unscheduled flight!',
    'Throw! {A} gets underneath {B} and heaves!',
    'The crowd gasps! {A} has hurled {B} halfway across the ring!',
    '{B} was caught and carried — right to the mat!',
    'Strongman stuff from {A}! {B} never touched the ropes!',
  ],
  taunt: [
    '{A} stops to wave at the crowd! Bold, bold move!',
    'It is a fight and {A} is doing a victory lap early!',
    '{A} is soaking in the applause mid-round!',
    '{A} blows kisses to the crowd while the clock ticks!',
    'Somebody tell {A} the round is still going!',
    '{A} just did a bit — and the crowd loved it!',
    '{A} has the swagger of a candidate at a rally!',
    'Showtime from {A}! Is this brave or foolish?',
    '{A} takes a moment to pose for the cameras!',
    'The audience eats it up as {A} struts around!',
    '{A} is playing the room like a pro!',
    'Confidence, or perhaps just flair — {A} is having fun!',
    'The hall roars as {A} flexes at the cheap seats!',
    '{A} takes a victory lap that has not been earned yet!',
    'A little showboating from {A}! Let us see if it costs them!',
    '{A} has time for a speech, apparently!',
  ],
  crate: [
    '{A} smashed into the crates! Wood everywhere!',
    'That is going to leave a mark — {A} met the crates the hard way!',
    'Splinters fly as {A} takes a trip into the props!',
    '{A} crashes through the crates like a runaway press bus!',
    'The crates did not stand a chance against {A}!',
    'Crates everywhere! {A} is part of the scenery now!',
    '{A} just redecorated the corner with lumber!',
    'Careful with the props, {A}! The staff will want a word!',
    'Timber! And the crates too! {A} is in the debris!',
    '{A} makes a very loud entrance into the crates!',
    'A crate-smashing crash for {A}! Whose idea was that?',
    'Out of the ring and into the lumber yard — {A} is down in the crates!',
    'Boxes everywhere! {A} has made quite a mess!',
    'That is some serious cleanup for the crew! {A} flew into the stack!',
    '{A} found the crates — or the crates found {A}!',
    'A crash, a clatter, and {A} is under a pile of crates!',
  ],
};

/** BASE + MORE as one table (arrays concatenated per kind). */
export function mergeLines(base, more = MORE_LINES) {
  const out = {};
  for (const kind of new Set([...Object.keys(base), ...Object.keys(more)])) out[kind] = [...(base[kind] || []), ...(more[kind] || [])];
  return out;
}

/**
 * A no-repeat weighted line picker: one remembered ring of recently said lines (shared by every kind),
 * and a line's weight grows with how long ago it was said (0 while it is still in the ring, 1 once it is
 * ring-length lines old or never used). One rng draw per pick, like the old uniform pick, so the
 * fight's seeded stream advances the same amount.
 *
 * @param {Record<string, string[]>} table
 * @param {number} ring how many recent lines to remember
 */
export function createLinePicker(table, ring = 18) {
  const ids = new Map();
  let next = 0;
  for (const kind of Object.keys(table)) for (const line of table[kind]) if (!ids.has(line)) ids.set(line, next++);
  const recent = new Int16Array(ring).fill(-1);   // newest at `head - 1`
  let head = 0;
  const weights = new Float32Array(Math.max(1, ...Object.values(table).map((p) => p.length)));
  const age = (id) => {
    for (let k = 1; k <= ring; k++) if (recent[(head - k + ring * 2) % ring] === id) return k;
    return ring + 1;
  };
  return {
    /** @returns {string|null} a line of `kind`; ones that need {B} are skipped when `hasB` is false. */
    pick(kind, random, hasB = true) {
      const pool = table[kind];
      if (!pool?.length) return null;
      let total = 0;
      for (let i = 0; i < pool.length; i++) {
        const ok = hasB || !pool[i].includes('{B}');
        const a = age(ids.get(pool[i]));
        weights[i] = ok ? Math.max(0.02, (a - 1) / ring) : 0;
        total += weights[i];
      }
      if (total <= 0) return null;
      let r = random() * total;
      let chosen = 0;
      for (let i = 0; i < pool.length; i++) {
        if ((r -= weights[i]) < 0) { chosen = i; break; }
        if (weights[i] > 0) chosen = i;
      }
      recent[head] = ids.get(pool[chosen]);
      head = (head + 1) % ring;
      return pool[chosen];
    },
    /** Forget the history (a new fight). */
    reset() { recent.fill(-1); head = 0; },
  };
}
