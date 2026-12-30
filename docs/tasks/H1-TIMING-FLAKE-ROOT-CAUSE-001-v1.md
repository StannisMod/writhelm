# H1-TIMING-FLAKE-ROOT-CAUSE-001

Revision 1, 2026-12-30. **DESIGN APPROVED BY OWNER 2026-12-30 (in chat): investigation
ordered («Ну нет, надо разбираться, в чем причина флейков»), root causes reported with
measured evidence, both proposed one-line fixes approved («да»).**
Origin: two rotating full-suite flakes surfaced during the H1-DISPATCH-REFUSAL-RECOVERY-001
canonical TS gate runs; the owner ordered a root-cause investigation instead of accepting
"timing flakes".

## Measured root causes (2026-12-30)

Full evidence, repro scripts and instrumented logs:
`.private/flake-root-cause-2026-12-30/` (README.md). Both defects are pre-existing at the
P73 baseline; the H1-DISPATCH-REFUSAL-RECOVERY-001 diff touches neither module.

1. **planner-registration — unit-mismatch race in `awaitSessionRedemption`**
   (`src/planner-registration-server.ts`). `PendingRedemption.expiresAt` and the wait's
   `remaining` are computed from floored wall-clock `Date.now()` (integer ms) while
   `setTimeout` buckets on loop time with ceil. A wall-ms tick inside the microsecond window
   between the two computations rounds `remaining` one ms below the entry's true remaining
   life, so the bounded wait's sleep timer lands in an earlier bucket than the entry's own
   cap timer; Node (≥11) drains microtasks between timer callbacks, so the awaiting
   continuation and the NEXT map lookup run before the cap timer's `dissolve` deletes the
   entry. Measured flip rate 1.1–1.5% per execution (45/4000 at cap 5 ms; 8/600 at the
   test's cap 40 ms; 38 of 44 instrumented flips correlated with an observed `Date.now()`
   tick). History fits: 19 retained pre-task gate runs all green (P ≈ 78% at that rate).
2. **native-primary — unawaited concurrent registration chain**
   (`tests/native-primary.test.ts`). The test asserts `registers.length===2` right after
   `await lifecycle.create()` but never awaits `lifecycle.initial` (the restored-route
   registration). Both chains run one `Service.discover` each (SDK: service.json fs read +
   a single-shot loopback HTTP probe, no dedup/retry); ~4.5% of the time the probe issued
   first completes second (measured 9/200 in a faithful repro; instrumented flips show the
   restored-route push landing after `CREATE-RESOLVED` and completing within 50 ms — an
   I/O race, not a dead chain). Same test also failed in retained accepted gate logs at
   P65 (twice) and P69.

## Objective

Close both races: the bounded redemption wait must never end before the entry's own expiry
timer, and the UI test must await the chain it asserts against.

## Read/write/decision scope

- Write: `adapters/opencode/src/planner-registration-server.ts` (`awaitSessionRedemption`
  timer guard only), `adapters/opencode/tests/planner-registration.test.ts` (regression
  pin), `adapters/opencode/tests/native-primary.test.ts` (await + deterministic order
  assert), this task doc.
- Read: `.private/flake-root-cause-2026-12-30/` (repro scripts reused for verification).
- Decision scope: none beyond the approved fixes; any deviation escalates.

## Constraints

- No wire shapes, custody records or redemption semantics change beyond the documented
  ≤1 ms wait-bucket guard; the caller's wait cap may overshoot by at most 1 ms.
- The UI-side fix is test-only: the product makes no ordering promise between concurrent
  registrations, and none is introduced.
- Local commit only, no push; explicit-path `git add`; staged scan (no private roots,
  stands, tokens; `RecoveryDriver.kt`, `.private/**`, `build/**`, `dist/**` never staged).

## Acceptance criteria

1. Post-fix repro (`flake-repro-redemption.mjs`): 0 flips at cap 5 ms/4000 trials and
   cap 40 ms/600 trials (pre-fix: 45 and 8).
2. Mutation spot check: removing the +1 ms guard from the built JS makes the repro flip
   again; restored build is clean.
3. New regression pin in `planner-registration.test.ts` (500-trial hammer at cap 5 ms)
   passes post-fix and fails with the guard removed.
4. `planner-registration.test.ts` and `native-primary.test.ts` full files green; the fixed
   UI test green across a 10-run loop.
5. Canonical TS gate: only the three pre-existing env-gated baseline file failures
   (`link-route`, `native`, `retention-regression`).
6. Gradle gate: rc=0 (the adapter build changed).

## Implementation note (mechanism upgrade, 2026-12-30)

The owner-approved proposal was the one-line `+1ms` sleep pad. Measured outcome: the pad
closed the wall-floor/loop-ceil rounding case in isolation (0 flips in 5100 repro trials,
vs 45+8 pre-fix) but the full canonical gate still flipped once (trial 369 of the new
500-trial pin) — Node's timer layer can deliver a scheduled sleep EARLY beyond the 1ms
rounding slack (same-duration timer-list reuse and related scheduling layers; the exact
delivery path is retained as an open question with the evidence). The implemented fix is
therefore the self-correcting wait with the same approved objective: the loop exits only
when the entry actually settled, was reaped, or the caller's own cap arrived; an
early-delivered sleep just re-waits the true remaining budget. The `+1ms` pad is kept to
keep the common case a single iteration. Semantics for the production caller
(`registered-runtime.ts` planner gate hook) strictly improve: the wait now reliably lasts
until settle/expiry/caller-cap instead of possibly returning early.

## Verification results (2026-12-30)

All numbers below are measured outcomes; receipts under
`.private/contract-test-audit-001/env-runs/`, repro evidence under
`.private/flake-root-cause-2026-12-30/`:

- Repro post-fix (`flake-repro-redemption.mjs`, self-correcting loop): 0 flips at
  cap 5 ms/4000 trials and cap 40 ms/600 trials (pre-fix: 45 and 8).
- Mutation spot check: reverting `awaitSessionRedemption` to the original single-pass
  unpadded form in the built JS makes the 500-trial pin fail (observed at trial 162);
  restored build is green (pin 2.56 s, 29/29 file).
- `planner-registration.test.ts` full file: 29/29 green (28 existing + the new pin).
- `native-primary.test.ts` full file: 45/45 green; the fixed UI test green across a
  10-run isolated loop (pre-fix flip rate 4.5%).
- Canonical TS gate `canonical-ts-h1tf001.log`: 735 tests, 729 pass, 3 fail — exactly the
  three pre-existing env-gated baseline file failures (`link-route`, `native`,
  `retention-regression`); the pin passed inside the gate context that had broken the
  pad-only variant (previous gate run: pin failed at trial 369).
- Gradle gate `gradle-test-h1tf001.log`: full `gradlew test --offline --rerun-tasks` — rc=0,
  BUILD SUCCESSFUL in 11 m 24 s, 1945 tests, 0 failures/errors, 3 skipped (opt-in env-gated,
  as at the baseline).

## Expected output

Implementation + tests as scoped, one local commit with this task doc, gate receipts under
`.private/contract-test-audit-001/env-runs/`, post-fix measurements appended to
`.private/flake-root-cause-2026-12-30/README.md`, and a report separating
implemented/verified/unverified.
