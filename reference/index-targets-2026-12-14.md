# A fixed-weight or shrunken index from a session's first games, on six targets: no gain established (2026-12-14)

[replay-index-2026-12-13.md](replay-index-2026-12-13.md) found that a
least-squares index of the five core replay signals from a session's first
game gains no held-out accuracy over its move tempo alone, for the rest of
the session's move tempo. It left two questions open: would a
fixed-weight or shrunken index do better, and what about targets other
than move tempo? This study asks both, on the same sessions and the same
nested cross-fitted signals.

- Script: `analysis/state_drift/index_targets.py`, with its method in
  [analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md),
  step 10.
- Snapshot: `analysis/state_drift/index-targets-2026-12-14.json`
  (aggregates only).
- The design and its primary test were committed (`0b26584`) before the
  script was run. A pre-run audit then found that the ridge penalty
  search leaked the inner validation days. Ridge was therefore changed to
  a fixed path (`abed5de`), still before any run.
- The study is **exploratory**. Every game was already used by the
  earlier state-drift studies.
- The data is the 2026-12-11 extract. Games reserved for the frozen live
  confirmations are not looked at.

## Design

**Sessions and signals.** These are replay_index's, unchanged:
- 5 outer play-day folds, with nested cross-fitting: no signal used for a
  fold comes from a model that saw that fold.
- Only games carrying all five core signals count. A session's "first
  game" is its first such game.
- Signals are centered per board size by the training games.
- A session needs at least n + 3 such games and stays within one play
  day.

**Targets.** The rest of the session's mean of each of:
- the five core signals: move tempo, tempo spread, move surprise, detour
  share, and no-op share;
- loss share, counting only games that carry all five signals. A game too
  short to carry them, often an early loss, is in no session.

**Predictors.** Each is fitted on the outer fold's training sessions and
predicts its held-out sessions:
- **own:** least squares on the target's own first-games value.
- **own + PC1 (fixed weights):** adds the first-games score on the first
  principal component of the training games' five scaled signals. The
  component is fitted without seeing any target, so this predictor has
  one extra fitted weight.
- **ridge path (shrunken):** ridge regression on the five scaled signals,
  plus own loss share for the loss target, at each of 9 fixed penalties
  from 0.1 to 1000.
  - No penalty is chosen from the data, and the intervals are pointwise.
  - Picking the best penalty after seeing the path is optimistic.

**Score.** The held-out sum of squared errors over all 5 outer folds.
- A change is a predictor's error minus own's, as a percentage of own's.
- The 95% intervals come from 2,000 play-day resamples of the held-out
  sessions. Every target uses the same resampled days, and the weights
  are not refitted.

**Primary test, fixed in advance.** With the first game (n = 1), take
the mean over the six targets of own + PC1's change against own. The
fixed-weight index predicts better if this interval lies entirely below
0.

**Reproduction check (passed).**
- At every prefix, own's held-out error for move tempo equals
  replay_index's tempo-only error, with the same sessions. For example,
  -26.3% against the training mean with one first game.
- At the smallest penalty, ridge on move tempo gives replay_index's
  -8.8% with one first game.

## Result of the fixed test

With the first game (134 sessions over 57 play days), own + PC1 changes
the held-out squared error by `-6.5% [-12.3, +3.8]` on average over the
six targets. The interval includes 0, so **no gain from the fixed-weight
index is established**.

## Secondary results

**Own + PC1 by target, one first game:**

| Target | Change | 95% interval |
| --- | --- | --- |
| Move tempo | -5.1% | -12.9 to +6.2 |
| Tempo spread | -0.5% | -2.9 to +2.0 |
| Move surprise | -3.7% | -13.3 to +13.8 |
| Detour share | -14.6% | -29.2 to +17.7 |
| No-op share | -15.5% | -28.7 to +2.0 |
| Loss share | +0.4% | -0.1 to +1.0 |

**Own + PC1 at other prefixes** (mean over targets):
- 2 first games: `-3.0% [-7.1, +3.0]`.
- 3 first games: `-4.0% [-8.8, +3.6]`.
- 5 first games: `-8.5% [-16.2, -1.2]`, an interval below 0. This is one
  of several secondary comparisons, with no multiplicity control.
- With 5 first games, detour share alone is `-32.0% [-48.9, -11.3]`.

**Ridge path, one first game.**
- Mean change over targets against own:
  - `-13.6%` to `-13.7%` for penalties 0.1 to 10;
  - `-12.1%` at 30, `-7.2%` at 100, `+0.1%` at 300, `+8.6%` at 1000.
- The pointwise mean intervals lie entirely below 0 at three of the 9
  penalties: `[-22.3, -1.1]` at 10, `[-17.9, -4.3]` at 30, and
  `[-10.7, -4.2]` at 100. At the smaller penalties they reach just above
  0, and at the two largest they include 0. The path was seen before any
  penalty was singled out, so none of these is a finding.
- At penalties 30 and 100, three targets have pointwise intervals below 0:
  - move surprise: `-23.0% [-33.8, -7.7]` and `-12.9% [-21.6, -3.4]`;
  - detour share: `-23.6% [-34.1, -2.0]` and `-18.6% [-25.1, -7.9]`;
  - no-op share: `-17.5% [-31.2, -0.8]` and `-15.3% [-26.3, -2.9]`.
  Move tempo, tempo spread, and loss share include 0 at both.
- At penalty 0.1, which is nearly least squares, the per-target changes
  are:
  - move surprise `-27.3% [-45.6, +2.1]`;
  - detour share `-26.5% [-42.4, +5.0]`;
  - no-op share `-18.5% [-34.9, +2.6]`;
  - move tempo `-8.8% [-25.5, +10.9]`;
  - tempo spread `-1.9% [-7.2, +3.1]`;
  - loss share `+1.4% [-5.3, +8.6]`.
- With 2, 3, or 5 first games, the best mean on the path is `-1.6%`,
  `-2.6%`, and `-5.0%`, with intervals that include 0. At the largest
  penalties the point estimates are higher than own.

**Own against the training mean, one first game:**
- move tempo `-26.3% [-37.6, -9.2]`;
- tempo spread `-31.8% [-48.0, +15.5]`;
- move surprise `-13.3% [-27.7, +11.7]`;
- detour share `-5.3% [-14.9, +14.2]`;
- no-op share `+0.4% [-7.5, +10.5]`;
- loss share `+1.0% [-2.2, +4.0]`.

The first game's own value predicts the rest of the session's move tempo
better than the training mean. For the other targets, no own gain is
established.

**PC1 loadings.** These are stable across the 5 outer folds:
- move tempo `0.46` to `0.50`;
- tempo spread `0.54` to `0.55`;
- move surprise `0.37` to `0.41`;
- detour share `0.45` to `0.47`;
- no-op share `-0.29` to `-0.33`.

They are close to the per-day component in
[internal-state-2026-12-13.md](internal-state-2026-12-13.md) section 5.

## What this means

- **Fixed weights.** The fixed-weight axis from a session's first game
  adds no established accuracy across these six targets.
- **Loss share.** No predictive gain is established for the rest of a
  session's loss share, among these models and for games long enough to
  carry all five signals. At every prefix, own's interval against the
  training mean includes 0, and no interval of own + PC1 or the ridge
  path against own lies below 0. One lies above 0: ridge penalty 3 with
  three first games. The indexes are not compared with the training mean
  directly.
- **Leads.** The largest gains point at the targets where a game's own
  value is weakest: move surprise, detour share, and no-op share.
  - With one first game, a moderately shrunken five-signal index (ridge
    penalties 30 and 100, the only ones tested between 10 and 300)
    lowers their held-out error by 13% to 24%, with
    pointwise intervals below 0. Unshrunk, it lowers them by 18% to 27%,
    with intervals reaching just above 0.
  - With five first games, the axis lowers detour-share error by a third.
  - These are leads for a confirming test on games not yet used, not
    findings.
- **Move tempo.** For the rest of the session's move tempo, replay_index's
  answer stands: the first game's own move tempo is the signal with
  held-out support.

## Limits

- **Exploratory.** All games were used by the earlier studies. Only the
  primary test was fixed in advance; the per-target, ridge, and prefix
  results have no multiplicity control.
- **Intervals.** They resample held-out sessions with the weights fixed,
  so they leave out the variation from fitting the weights. The ridge
  path's intervals are pointwise.
- **Averaging.** Averaging percentage changes gives each target equal
  weight, whatever its noise.
- **Loss share.** It counts only games long enough to carry all five
  signals, so most early losses are left out.
- **Mechanical overlap.** Part of the shared axis is shared measurement:
  a detour adds time to its gap, and tempo spread comes from the same
  residuals as move tempo
  ([internal-state-2026-12-13.md](internal-state-2026-12-13.md)
  section 5).
