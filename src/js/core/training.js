/* The training maths: how strong you are, what to lift next, and how to adjust after each set.
 *
 * Everything here is a plain function of its inputs: no screen, no database. The one outside value is
 * your current bodyweight (bodyweight(), from Settings), needed for lifts where the load includes it.
 * tests/unit.test.mjs runs these functions on their own.
 *
 * Terms
 *   set     a logged set: { w: kg added to the bar, r: reps, rir: reps in reserve (null = not tracked),
 *           sess: workout id, t: time, wu: true for a warm-up, bw: your bodyweight that day }
 *   RIR     reps in reserve: how many more reps you could have done. RPE = 10 − RIR. 6 is stored for "5+".
 *   e1RM    estimated one-rep max, worked out from a set's weight, reps and RIR
 *   step    the exercise's weight increment (ex.inc); 0 means a bodyweight-only exercise
 */

/* ---------- 1RM maths ---------- */

// The fraction of your 1RM you can lift for `reps` with `rir` reps still in the tank. This is Epley's
// formula, counting the reps you had left as reps you could have done: 1 / (1 + (reps + RIR) / 30).
// k is that formula's 30. Everything called "1RM" uses 30 (EPLEY); RIR suggestions use the exercise's learned
// rep constant instead (see learnRepConstant), because that number is about how reps trade against weight.
const EPLEY = 30;
const fractionOf1RM = (reps, rir, k = EPLEY) => 1 / (1 + (reps + rir) / k);
const estimate1RM = (weight, reps, rir, k = EPLEY) => weight / fractionOf1RM(reps, rir, k);
// The same formula solved for reps: how many reps a lifter with this 1RM can do at `weight`, leaving `rir`.
const repsAt = (oneRM, weight, rir, k = EPLEY) => k * (oneRM / weight - 1) - rir;

const hasRir = set => set.rir !== '' && set.rir != null && +set.rir >= 0 && +set.rir <= 10;
// One rep with nothing left counts as a tested 1RM.
const isMaxTest = set => +set.r === 1 && hasRir(set) && +set.rir === 0;
// Sets that say something about your strength: not warm-ups, RIR known and under 5, weight on the bar.
const isWorkingSet = s => !s.wu && s.rir != null && s.rir < 5 && s.w > 0;

// Round to the exercise's weight step. Step 0 (bodyweight only) just tidies to 2 decimals.
const roundToStep = (x, step) => (step > 0 ? +(Math.round(x / step) * step).toFixed(3) : +(+x).toFixed(2));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Average where later values count more: weights 1, 2, 3, … from oldest to newest.
function recencyWeightedAverage(values) {
  let sum = 0,
    weights = 0;
  values.forEach((x, i) => {
    sum += x * (i + 1);
    weights += i + 1;
  });
  return sum / weights;
}

/* ---------- Bodyweight lifts ----------
   With "Load includes bodyweight" on (pull-ups, dips…), the maths uses you + the plate, while you always type
   and see only the added kg. Each logged set remembers your bodyweight at the time (set.bw). */

const bodyweightFor = ex => (ex?.bwl ? bodyweight() : 0);
// A set in total-load terms: added kg + bodyweight (that day's, or today's if it wasn't recorded).
const withBodyweight = (ex, s) =>
  ex?.bwl ? { ...s, w: (s.w === '' || s.w == null ? 0 : +s.w) + (s.bw ?? bodyweight()) } : s;
// Back from total load to what you put on the bar, rounded to the step. '' = bodyweight only / no suggestion.
const toLoadedWeight = (ex, total) => {
  if (ex?.bwl) {
    const added = roundToStep(+total - bodyweight(), ex.inc);
    return added > 0 ? added : '';
  }
  return total > 0 ? roundToStep(total, ex.inc) : '';
};

/* RIR is picked from a list: 0–5 in half steps, plus "5+" (stored as 6). A 5+ set stays in history and volume
   but, like a warm-up, never feeds suggestions, the strength estimate or the next-set adjustment. */
const RIR_CHOICES = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6];

/* ---------- Strength ---------- */

// Your best e1RM in each session, oldest session first. `include` picks which working sets count.
function bestE1rmPerSession(sets, include, k = EPLEY) {
  const best = new Map();
  for (const s of sets)
    if (isWorkingSet(s) && include(s))
      best.set(s.sess, Math.max(best.get(s.sess) || 0, estimate1RM(s.w, s.r, s.rir, k)));
  return [...best.values()];
}

/* Strength = your best e1RM in each of your last 4 sessions, averaged with recent sessions counting more.
   Sets close to today's rep range (±3 reps) are preferred, so a heavy-triples day doesn't inflate a suggestion
   for a light day of 12s. Falls back to all working sets, and returns null with no history.
   `sets` must be sorted oldest first. */
function estimateStrength(sets, repsLo, repsHi, k = EPLEY) {
  const average = include => {
    const best = bestE1rmPerSession(sets, include, k).slice(-4);
    return best.length ? recencyWeightedAverage(best) : null;
  };
  return average(s => s.r >= repsLo - 3 && s.r <= repsHi + 3) ?? average(() => true);
}

/* How strong a lift has been lately compared with its longer-run level, at a similar rep count (±1):
   the last 3 sessions (recent ones counting more) against the plain average of the last 10.
   1.04 means 4% stronger than usual. Kept within ±10%. Used to nudge planned % sets. */
function strengthTrend(sets, reps) {
  const best = bestE1rmPerSession(sets, s => Math.abs(s.r - reps) <= 1);
  if (best.length < 2) return 1;
  const recent = recencyWeightedAverage(best.slice(-3));
  const longRun = best.slice(-10),
    mean = longRun.reduce((sum, x) => sum + x, 0) / longRun.length;
  return clamp(recent / mean, 0.9, 1.1);
}

// Working history: no warm-ups, oldest first.
const sortedHistory = history => history.filter(s => !s.wu).sort((a, b) => a.t - b.t);

/* The 1RM that % sets are based on: your tested 1RM if you have one, otherwise your estimated strength.
   Returns { w: kg (total load), est: true if estimated } or null when there's nothing to go on. */
function reference1RM(ex, testedPr, history) {
  if (testedPr) return { w: testedPr.w + bodyweightFor(ex), est: false };
  const sets = sortedHistory(history).map(s => withBodyweight(ex, s));
  const strength = estimateStrength(sets, -99, 999);
  return strength ? { w: Math.round(strength * 10) / 10, est: true } : null;
}

/* ---------- Learning how reps trade against weight, per exercise ----------
   The 30 in the formula is a population average that fits heavy, low-rep lifts. Many lifters (and most
   isolation exercises at high reps) lose far fewer reps when the weight goes up. So each exercise learns its
   own number k from your history:
     - evidence: two sets in a row in the same workout at different weights, both rated RIR 3 or less (ratings
       far from failure are unreliable), not warm-ups;
     - for each candidate k, predict the second set's reps from the first (1.5% fatigue between them) and keep
       the k with the smallest squared error;
     - shrink towards the starting value with the weight of REP_K_PRIOR_PAIRS pairs, so a handful of pairs only
       nudges it, and keep it within REP_K_MIN–REP_K_MAX.
   Smaller k = reps hold up better when the weight goes up. Comparing across workouts would mix in getting
   stronger or weaker, so only sets within one workout count. Nothing is stored: it's worked out from history. */
const REP_K_START = 15, // where every exercise starts (all the exercises checked pointed well below 30)
  REP_K_MIN = 6,
  REP_K_MAX = 40,
  REP_K_PRIOR_PAIRS = 5;

function repConstantPairs(ex, history) {
  const usable = s => !s.wu && hasRir(s) && +s.rir <= 3 && +s.r > 0 && +s.w > 0,
    bySession = new Map();
  for (const s of sortedHistory(history).map(s => withBodyweight(ex, s)))
    if (usable(s)) (bySession.get(s.sess) || bySession.set(s.sess, []).get(s.sess)).push(s);
  const pairs = [];
  for (const sets of bySession.values())
    for (let i = 1; i < sets.length; i++) if (sets[i].w !== sets[i - 1].w) pairs.push([sets[i - 1], sets[i]]);
  return pairs;
}

// { k, n: pairs it learned from }.
function learnRepConstant(ex, history) {
  const pairs = repConstantPairs(ex, history);
  if (!pairs.length) return { k: REP_K_START, n: 0 };
  const error = k =>
    pairs.reduce((sum, [a, b]) => {
      const predicted = repsAt(estimate1RM(a.w, +a.r, +a.rir, k) * 0.985, b.w, +b.rir, k);
      return sum + (b.r - predicted) ** 2;
    }, 0);
  let best = REP_K_MIN;
  for (let k = REP_K_MIN; k <= REP_K_MAX; k += 0.5) if (error(k) < error(best)) best = k;
  const n = pairs.length,
    k = Math.exp((n * Math.log(best) + REP_K_PRIOR_PAIRS * Math.log(REP_K_START)) / (n + REP_K_PRIOR_PAIRS));
  return { k: clamp(Math.round(k * 10) / 10, REP_K_MIN, REP_K_MAX), n };
}

// How many reps going 10% heavier costs, for showing what was learned (at `reps` reps, `rir` RIR).
const repsLostPer10Percent = (k, reps, rir) => reps - repsAt(estimate1RM(1, reps, rir, k), 1.1, rir, k);

/* ---------- Suggestions for today's sets ----------
   Double progression: keep the weight and add a rep each session; past the top of the rep range, go heavier.
   Concretely, from the last session that had a working set in today's rep range:
     - reps you could do at today's target RIR = that set's reps + its RIR − target RIR; aim for one more,
     - but stay within what your averaged strength says you can do at that weight (between that and +2),
     - above the range: go up one weight step at a time until the reps fit the range again, but only while
       the reps stay at or above hypertrophyFloor (8 in the RIR view); if even one step would drop below that,
       keep the weight and keep adding reps. Never back to the bottom of a wide range (4 kg x 26 on 5–25
       reps used to become 7 kg x 5),
     - below the range: bottom of the range at a lighter weight (at least one step down).
   With no set in range yet, the weight comes straight from your strength at the bottom of the range.
   Later sets aim for about one rep fewer every two sets, for fatigue. */

const fatigueReps = setIndex => Math.floor(setIndex / 2);

// The fewest reps a suggestion goes to when it makes the weight heavier. RIR view (hypertrophy): 8, or the
// bottom of the rep range if that's higher. % view, and ranges that top out at 8 or below (e.g. 5–8): the
// range's own bottom.
const hypertrophyFloor = ex => (ex.mode != 'pct' && ex.hi > 8 ? Math.max(ex.lo, 8) : ex.lo);

// n rows from makeRow(index). A plain loop on purpose: a set count that isn't a whole number (possible in an
// imported plan) rounds up, e.g. 2.5 -> 3 rows. Array.from({ length: n }) would round down.
function repeat(n, makeRow) {
  const out = [];
  for (let j = 0; j < n; j++) out.push(makeRow(j));
  return out;
}

// Aim one rep above last time, within [what the average says, average + 2].
const nextReps = (averageReps, lastTimeAtTarget) =>
  Math.min(averageReps + 2, Math.max(averageReps, Math.round(lastTimeAtTarget) + 1));

/* Suggested rows for `n` sets of `ex` (which carries today's target: lo–hi reps @ rir), from the exercise's
   full set history. Returns { rows: [{ w, r, rir }], hint: 'Last: … · 8–12 reps @ 2 RIR' }. */
function suggestSets(ex, n, history) {
  const sets = sortedHistory(history);
  const sessions = [...new Set(sets.map(s => s.sess))];
  const lastSession = sets.filter(s => s.sess == sessions[sessions.length - 1]);
  const hint = suggestionHint(ex, lastSession);
  const rows = (weight, reps) =>
    repeat(n, j => ({ w: weight, r: Math.max(ex.lo, reps - fatigueReps(j)), rir: ex.rir }));

  const bodyweightOnly = !(ex.inc > 0);
  const lastTimeAtBodyweight = !ex.bwl && lastSession.length && Math.max(...lastSession.map(s => s.w)) === 0;
  if (bodyweightOnly || lastTimeAtBodyweight) {
    const { weight, reps } = suggestReps(ex, sets, lastSession);
    return { rows: rows(weight, reps), hint };
  }

  const totals = sets.map(s => withBodyweight(ex, s));
  const rk = ex.repK ?? EPLEY; // the exercise's learned rep constant (callers pass it in ex.repK)
  const strength = estimateStrength(totals, ex.lo, ex.hi, rk);
  const floor = hypertrophyFloor(ex);
  if (!strength) return { rows: repeat(n, () => ({ w: '', r: ex.lo, rir: ex.rir })), hint };

  // The heaviest working set in today's rep range, from the most recent session that has one.
  let lastInRange = null;
  for (let k = sessions.length - 1; k >= 0 && !lastInRange; k--)
    lastInRange =
      totals
        .filter(s => s.sess == sessions[k] && isWorkingSet(s) && s.r >= ex.lo && s.r <= ex.hi)
        .sort((a, b) => b.w - a.w || b.r - a.r)[0] || null;

  const weightAtBottomOfRange = roundToStep(strength * fractionOf1RM(ex.lo, ex.rir, rk), ex.inc);
  const repsAtWeight = w => Math.round(repsAt(strength, w, ex.rir, rk));
  let weight, reps;
  if (lastInRange) {
    const lastWeight = lastInRange.w;
    reps = nextReps(
      Math.round(repsAt(strength, lastWeight, ex.rir, rk)),
      lastInRange.r + lastInRange.rir - ex.rir,
    );
    weight = lastWeight;
    if (reps > ex.hi) {
      // Heavier, one step at a time, while the reps are above the range and stay at or above the floor.
      for (let k = 0; k < 100 && reps > ex.hi; k++) {
        const heavier = roundToStep(weight + ex.inc, ex.inc);
        if (repsAtWeight(heavier) < floor) break;
        weight = heavier;
        reps = repsAtWeight(weight);
      }
    } else if (reps < ex.lo) {
      reps = ex.lo;
      weight = Math.min(weightAtBottomOfRange, roundToStep(lastWeight - ex.inc, ex.inc));
    }
  } else {
    reps = ex.lo;
    weight = weightAtBottomOfRange;
  }
  return { rows: rows(toLoadedWeight(ex, weight), reps), hint };
}

/* Bodyweight exercises (or ones you did at bodyweight last time) progress in reps only. "Capacity" is
   reps + RIR, the reps you could have done; it's averaged over the last 4 sessions like strength.
   Unlike isWorkingSet, sets at 0 kg count here (that's the point). */
function suggestReps(ex, sets, lastSession) {
  const capacity = new Map();
  for (const s of sets)
    if (!s.wu && s.rir != null && s.rir < 5 && (!(ex.inc > 0) || s.w === 0))
      capacity.set(s.sess, Math.max(capacity.get(s.sess) || 0, s.r + s.rir));
  const recent = [...capacity.values()].slice(-4);
  const lastBest = lastSession
    .filter(s => s.rir != null && s.rir < 5)
    .reduce((best, s) => Math.max(best, s.r + s.rir), 0);
  const weight = lastSession.length ? Math.max(...lastSession.map(s => s.w)) : '';
  let reps = ex.lo;
  if (recent.length) {
    const averageReps = Math.round(recencyWeightedAverage(recent) - ex.rir);
    reps = Math.max(ex.lo, lastBest ? nextReps(averageReps, lastBest - ex.rir) : averageReps + 1);
  }
  return { weight: weight || '', reps };
}

function suggestionHint(ex, lastSession) {
  const aim = `${ex.lo}–${ex.hi} reps @ ${ex.rir} RIR`;
  if (!lastSession.length) return `${aim} · no history yet`;
  const last = lastSession.map(
    s => `${weightLabel(s.w)}×${s.r}${s.rir != null ? ' @' + rirLabel(s.rir) : ''}`,
  );
  return `Last: ${last.join(', ')} · ${aim}`;
}

// Warm-up sets before the first working set: [fraction of the working weight, reps], by number of warm-ups.
const WARMUP_RAMP = {
  1: [[0.6, 5]],
  2: [
    [0.5, 8],
    [0.75, 4],
  ],
  3: [
    [0.45, 8],
    [0.65, 5],
    [0.85, 3],
  ],
  4: [
    [0.4, 8],
    [0.55, 5],
    [0.7, 3],
    [0.85, 2],
  ],
};

/* ---------- Adjusting the rest of the exercise after each set ----------
   After you log a set, the sets after it that you haven't edited adjust to how that set really went.
   In the % view they never move more than ±10% from the plan.
     % view:   the weights scale by today's strength compared with your usual strength at that rep count.
     RIR view: the next sets take the weight you just lifted and the reps you can do there at the target RIR;
               the weight moves one step only when the reps would leave the rep range.
               Each following set assumes you're about 1.5% weaker, for fatigue.
   Rows: { w, r, rir, pw: planned weight (total load), ownW / ownR: you typed the weight / the reps (those stay;
   the other one follows), auto: false once you've typed anything, done, wu, adj: adjusted }. */

// A logged set (in total load) that can tell us today's strength. Deliberately not the same test as
// isWorkingSet (that one is for history): here the RIR must be 0–5 (6 = "5+" doesn't count).
const tellsStrength = logged =>
  !(+logged.rir > 5 || logged.wu || !(+logged.w > 0) || !hasRir(logged) || !(+logged.r > 0));
// …and the % view also needs an exercise with a weight step, because it only moves weights.
const canAdjustFrom = (logged, ex) => tellsStrength(logged) && ex.inc > 0;

// % view. `history` is the exercise's logged sets; sets from `currentSession` (today) are left out of "usual".
function adjustRemainingSetsPct(item, j, ex, history, currentSession) {
  const logged = withBodyweight(ex, item.rows[j]);
  if (!canAdjustFrom(logged, ex)) return;
  const today = estimate1RM(+logged.w, +logged.r, +logged.rir);

  // Usual strength at this rep count (±1): best e1RM of each of the last 4 sessions, recent ones counting more.
  const best = new Map(); // session -> [time, best e1RM]
  for (const s of history.map(s => withBodyweight(ex, s)))
    if (s.sess != currentSession && isWorkingSet(s) && Math.abs(s.r - logged.r) <= 1)
      best.set(s.sess, [s.t, Math.max(best.get(s.sess)?.[1] || 0, estimate1RM(s.w, s.r, s.rir))]);
  const recent = [...best.values()]
    .sort((a, b) => a[0] - b[0])
    .slice(-4)
    .map(x => x[1]);
  let usual = null;
  if (recent.length) usual = recencyWeightedAverage(recent);
  else {
    // No history at this rep count yet: compare with today's first comparable set.
    const first = item.rows.find(
      r => r.done && !r.wu && +withBodyweight(ex, r).w > 0 && hasRir(r) && Math.abs(+r.r - logged.r) <= 1,
    );
    if (first && first !== item.rows[j]) {
      const f = withBodyweight(ex, first);
      usual = estimate1RM(+f.w, +f.r, +f.rir);
    }
  }
  if (!usual) return;

  const factor = clamp(today / usual, 0.9, 1.1);
  for (let q = j + 1; q < item.rows.length; q++) {
    const row = item.rows[q];
    if (row.done || row.wu || ownsWeight(row) || !(+row.pw > 0)) continue;
    const w = toLoadedWeight(ex, row.pw * factor);
    if (w !== row.w) {
      row.w = w;
      row.adj = true;
    }
  }
}

// RIR view.
// The next sets follow the weight you just lifted (heavier or lighter), and their reps are what that set says
// you can do at that weight, for the target RIR. Predicting at the same weight is reliable; predicting across
// a big jump (1 kg on a 4 kg dumbbell is 25%) is not. The weight only moves when the reps would leave the rep
// range: step by step towards it, never past it (if one step jumps over the whole range, it stays). Without a
// RIR on the logged set, only the weight follows; a 5+ set changes nothing.
const DEFAULT_STEP = 1; // kg, when the exercise has no weight step set

// Which fields of an upcoming set you typed yourself (an emptied field counts as not typed: "fill it in").
// Rows from before these flags existed only have auto === false for "edited", without saying which field.
// Those count as yours unless the weight was emptied: then the whole set is filled in again.
const filled = v => v !== '' && v != null;
const ownsWeight = row => row.ownW ?? (row.auto === false && filled(row.w));
const ownsReps = row => row.ownR ?? (row.auto === false && filled(row.w) && filled(row.r));

function adjustRemainingSetsRir(item, j, ex) {
  if (item.mode == 'pct') return;
  const loggedRow = item.rows[j],
    logged = withBodyweight(ex, loggedRow),
    loggedWeight = !loggedRow.wu && +logged.w > 0 ? +logged.w : 0, // total load
    canAdjust = tellsStrength(logged),
    rk = item.repK ?? EPLEY, // the exercise's learned rep constant, set when the exercise was added
    today = canAdjust ? estimate1RM(+logged.w, +logged.r, +logged.rir, rk) : 0,
    step = ex.inc > 0 ? ex.inc : DEFAULT_STEP;

  let setsAhead = 0;
  for (let q = j + 1; q < item.rows.length; q++) {
    const row = item.rows[q];
    const keepWeight = ownsWeight(row),
      keepReps = ownsReps(row);
    if (row.done || row.wu || (keepWeight && keepReps)) continue;
    const weightBefore = +withBodyweight(ex, row).w || 0;
    const base = keepWeight ? weightBefore : loggedWeight || weightBefore;

    if (!canAdjust || !(+row.r > 0) || !hasRir(row)) {
      if (!keepWeight && loggedWeight && loggedWeight !== weightBefore && !(+loggedRow.rir > 5)) {
        row.w = toLoadedWeight(ex, loggedWeight);
        row.adj = true;
      }
      continue;
    }

    const strength = today * Math.pow(0.985, ++setsAhead); // about 1.5% weaker per set, for fatigue
    const repsAtWeight = w => Math.max(1, Math.round(repsAt(strength, w, +row.rir, rk)));
    let weight = base,
      reps = +row.r;
    if (keepReps) {
      // You set the reps: the weight you can do them with at the target RIR.
      weight = roundToStep(strength * fractionOf1RM(reps, +row.rir, rk), step);
    } else if (keepWeight) {
      reps = repsAtWeight(weight); // you set the weight: the reps you can do with it
    } else {
      reps = repsAtWeight(weight);
      // Too light: step up while the reps are above the range and the next step still reaches it.
      for (let k = 0; k < 100 && reps > item.hi; k++) {
        const heavier = roundToStep(weight + step, step);
        if (repsAtWeight(heavier) < item.lo) break;
        weight = heavier;
        reps = repsAtWeight(weight);
      }
      // Too heavy: step down while the reps are below the range and the next step doesn't overshoot it.
      for (let k = 0; k < 100 && reps < item.lo; k++) {
        const lighter = roundToStep(weight - step, step);
        if (!(lighter > 0) || repsAtWeight(lighter) > item.hi) break;
        weight = lighter;
        reps = repsAtWeight(weight);
      }
    }
    if (reps !== +row.r || weight !== weightBefore) {
      row.r = reps;
      if (weight !== weightBefore) row.w = toLoadedWeight(ex, weight);
      row.adj = true;
    }
  }
}

/* ---------- What to show under a set ----------
   The set's e1RM and how it compares with your tested 1RM (`testedPr`, or undefined).
   Returns { s: text, w: 1 when the set suggests your 1RM is out of date (e1RM more than 3% above it) }. */
function setInfo(row, ex, testedPr) {
  const bw = bodyweightFor(ex),
    pr = testedPr && { ...testedPr, w: testedPr.w + bw };
  if (row.wu) return { s: 'Warm-up', w: 0 };
  const set = bw ? withBodyweight(ex, row) : row;
  if (+row.rir > 5 && row.rir !== '') return { s: '5+: not used for suggestions', w: 0 };
  if (!(set.w > 0 && set.r > 0 && hasRir(set))) return { s: '', w: 0 };
  const vs1RM = d => ` · ${d >= 0 ? '+' : ''}${d.toFixed(1)}% vs 1RM`;
  if (isMaxTest(set)) {
    let s = 'Counts as a 1RM';
    if (pr) s += vs1RM((set.w / pr.w - 1) * 100);
    return { s, w: 0 };
  }
  const e = estimate1RM(set.w, set.r, set.rir);
  let s = 'e1RM ' + fmt(e);
  if (pr) {
    const d = (e / pr.w - 1) * 100;
    s += vs1RM(d);
    if (d > 3) return { s: '⚠ ' + s, w: 1 };
  }
  return { s, w: 0 };
}
