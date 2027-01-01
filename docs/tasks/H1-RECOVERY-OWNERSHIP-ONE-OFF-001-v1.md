# H1-RECOVERY-OWNERSHIP-ONE-OFF-001

Revision 1, 2026-12-31. **DESIGN APPROVED BY OWNER 2026-12-31 (in chat): quoting the
H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001 residual — «Если нужен разбор — предлагаю
follow-up: сохранять корень теста при падении (сейчас он одноразовый by design)» — owner:
«да, давай. Текущее закоммить и запушь».** The same message authorized publishing the local
commit history (first push of this line; all prior P/H1 work was local-commit-only).

Origin: the first Gradle gate run of H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001 (same build
as the committed fix) failed one repetition of the pre-existing pure-JVM
`ConcurrentRecoveryOwnershipTest`
(`backend/server/src/test/kotlin/dev/writhelm/service/ConcurrentRecoveryOwnershipTest.kt`)
with `org.opentest4j.AssertionFailedError: No retained management owner reached its explicit
recovery hold` (line 104) — the 20 s wall-clock deadline expired without any authenticated
`/control/status` observation of `phase=="FAILED"` in
`twoRecoveriesAndNormalLaunchRetainOneControlOwnerAndExcludeSurvivingStoreWriter`.
Measured context: the same suite passed this test in the h1dr001 and h1tf001 full gates;
9/9 repetitions green in three isolated targeted runs; the children are pure JVM processes
on the Gradle test classpath (`RecoveryOwnershipChild` → `LinuxTestClientInstance` /
`LinuxAutomaticClientService` / `LinuxSupervisedClient`; no adapter build, no node) — no
code-path overlap with the single-flight diff. The failing run left no evidence: the
canonical gate script `rm -rf`'s the per-run /dev/shm root (including the children's stderr
logs `lifecycle/{writer,recover,normal}-N.log` and the lifecycle custody records), and the
repetition numbering appeared to disagree between the Gradle console («repetition 2 of 3»)
and the mined JUnit XML testcase name («repetition 1 of 3») — resolved below as the
parent's XML-mining bug (self-closing `<testcase/>` unhandled); correctly parsed, console
and XML agree in every captured failure.

## Mechanism context (from the test source, for hypothesis mapping)

- The management origin port is picked with a throwaway `ServerSocket(0)` (line 56) and
  freed before any child binds it; between free and bind the test spawns four JVMs
  sequentially (each `spawn` blocks on the child's `armed` line).
- `status()` polls `http://127.0.0.1:$port/control/status` (Bearer capability +
  `X-Writhelm-Generation`, 2 s timeout, asserts 200); ANY poll exception is swallowed
  (`catch(_:Exception)`), so a never-bound surface, a refusing surface and a slow election
  are indistinguishable in the assertion — only the 20 s deadline speaks.
- Expected terminal state: exactly one recover child holds ownership in `FAILED` phase
  (`NATIVE_STOP_REFUSED`, `resourcesPending=true`), the normal child and one recover child
  exit 2, one recover child stays alive, the writer stays alive.

## Objective

Make failing evidence capturable, then either capture and diagnose a recurrence or establish
a measured non-reproduction with capture armed:

1. Failure retention in the canonical Gradle gate form: on rc≠0 the per-run /dev/shm root is
   moved (not deleted) into `.private/contract-test-audit-001/env-runs/` together with the
   Gradle test-results XML; green runs keep the ephemeral-root cleanup unchanged.
2. A bounded reproduction series (≤6 full canonical Gradle gate attempts, sequential, stop
   on first failure) under the retention form.

## Pre-registered recurrence hypotheses (ranked; to be discriminated by retained evidence)

- **H1 ephemeral-port collision**: a concurrent full-gate process takes the freed origin
  port before the winning recover child binds it → no management surface → deadline.
  Predicts: a bind failure / early exit in one recover child's `$mode-N.log` while lifecycle
  custody shows an elected owner.
- **H2 child JVM failure under load**: a recover child dies before holding (e.g., JVM OOM —
  its stderr is captured in `$mode-N.log`). Predicts: exception/OOM trace in one child log.
- **H3 slow election**: all children alive at the deadline, custody mid-transition under
  multi-JVM contention. Predicts: children alive, late arming timestamps in logs.
- **H4 surface up but status refused**: the surface served but every poll failed
  (non-200 swallowed). Predicts: custody shows an owner, no child-side bind failure —
  hardest to discriminate post-hoc; relies on custody state.

## Read/write/decision scope

- Write: this task doc; the ephemeral gate scripts for the retention form and the attempt
  series (forms documented here; durable copies and receipts under
  `.private/contract-test-audit-001/env-runs/`).
- Read: `docs/tasks/H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001-v1.md` (one-off record), the
  test source.
- Decision scope: none. Any product or test-source change derived from findings is a
  separate owner decision — this task only captures evidence and diagnoses.

## Constraints

- No production or test-source changes.
- The canonical Gradle invocation (env, roots, flags) is identical to the
  H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001 gate; the only additions are per-attempt receipt
  names and the on-failure retention branch.
- Retention triggers only on rc≠0; green attempts keep `rm -rf` (dev/shm hygiene).
- Bounded series: at most 6 full attempts (~12 min each), sequential, stop on first
  failure. No unbounded flake-hunting loops.
- Local commit of this doc only, explicit-path `git add -f`, staged scan; push per the same
  owner instruction that authorized publishing this line.

## Method amendment (2026-12-31, owner cost directive)

The owner challenged the series cost («Почему они последовательны? Это ОЧЕНЬ дорого для
тестов»). Findings and pivot:

- The sequential choice was deliberate: canonical attempts share `backend/server/build`
  and `GRADLE_USER_HOME` (concurrent canonical runs collide on build outputs and on the
  test-results evidence), and under the then-unmeasured context hypothesis concurrent gates
  would distort the suspected ambient variables. Measured headroom during attempt 1:
  loadavg 4.5 on 16 cores — parallel gates were possible only via per-attempt worktrees,
  a canonical-form deviation not taken unilaterally.
- The context hypothesis was underpowered: 9/9 isolated green repetitions have 63–91%
  probability even if the isolated per-repetition rate equals the gate rate. Full-gate
  context was an assumption, not a measurement.
- Pivot: the full-gate series is suspended during attempt 1 (killed mid-run by owner
  direction; no completed attempts, no failure; partial receipts
  `gradle-test-h1ro001-attempt1.{log,rootpath}` retained) and replaced as the first
  instrument by a compile-once targeted repetition loop: per iteration
  `cleanTest test --tests dev.writhelm.service.ConcurrentRecoveryOwnershipTest`
  (3 repetitions, fresh isolated /dev/shm root, same on-failure retention), bounded 60
  iterations = 180 repetitions (~10–13 s per repetition, ~20–25× cheaper per repetition
  than a full-gate attempt). Receipts under `env-runs/cro-loop/`.
- Decision rule: if the loop fires, the retained root/XML feed the hypothesis diagnosis
  directly. If all 60 iterations are green, the isolated per-repetition rate is ≤ ~1.6%
  (rule of three, 95% confidence) and full-gate context becomes a measured open question;
  resuming the full-gate series (or a worktree-parallel variant) is then a separate owner
  cost decision.

## Acceptance criteria

1. Retention mechanism verified by execution: a real-Gradle failing control run (same
   script, `selfcheck` mode adds a `--tests` filter matching no test → genuine rc≠0) moves
   its per-run root into the receipts dir and exits 3; the XML-copy branch is executed
   against a real test-results dir and its manifest retained.
2. Each series attempt records `.log`, `.exit` and (on failure) the retained root + XML;
   attempts stop on the first failure.
3. On a captured failure: diagnosis from the retained root (child stderr logs, lifecycle
   custody records, store state, Gradle XML) recorded here and mapped to the hypotheses;
   any fix is proposed, not implemented.
4. On measured non-reproduction (all attempts green): recorded as such; root cause stays
   open; the retention form stays armed for future gates via this doc.
5. No source changes; the commit contains only this doc.

## Verification results (2026-12-31, measured)

### Acceptance 1 — retention form (verified by execution)

Selfcheck against real Gradle (a `--tests` filter matching no test → genuine rc≠0): the
runner moved the per-run root and the Gradle test-results XML into the receipts dir and
exited 3; the XML-copy branch executed against a real test-results dir (manifest: 144
XMLs). Receipts: `env-runs/gradle-test-h1ro001-selfcheck.*`.

### Acceptance 2 — recurrence captured twice under retention

- `cro-loop` (compile-once targeted loop: `cleanTest test --tests
  dev.writhelm.service.ConcurrentRecoveryOwnershipTest`, 3 repetitions per iteration,
  fresh isolated /dev/shm root per iteration, retention on rc≠0): **fired at iteration
  48, repetition 2 of 3** — the same assertion as the original one-off; 142 green
  repetitions before it in the same loop; ~14 s per iteration. Retained:
  `env-runs/cro-loop/iter48.{failed-root,failed-xml}` plus per-iteration
  `iterN.{log,exit,rootpath}` receipts.
- `cro-loop2` (same canonical form plus an in-vivo port monitor: pure ~1 kHz
  `/proc/net/tcp[6]` reads keyed on the test-written `lifecycle/service-owner.json`; the
  monitor creates no sockets and mutates nothing; script copies
  `env-runs/run-cro-loop2.sh`, `env-runs/cro-port-monitor.py`): **fired at iteration 51,
  repetition 1 of 3**. Retained: `env-runs/cro-loop2/iter51.{failed-root,failed-xml,
  portmon.jsonl}` plus `iterN.portmon.jsonl` for all 51 iterations.
- Measured isolated failure rate: **2 failures / 297 executed repetitions ≈ 0.67%**
  (144 reps in cro-loop + 153 in cro-loop2, counting all three repetitions of the failing
  iterations; 294 if counting only up to each failure); both failures in identical
  isolated conditions, no full gate running.
- Method record: loop2 was launched (bound 200 iterations) before the owner's directive
  of 2026-12-31 — «То, что не ловится гарантированно, ловить вообще не надо» — and had
  already self-stopped on the iter51 failure when the directive arrived. No further
  probabilistic catching was run; the root cause below was established by reading code
  and the already-retained bytes, per that directive. The iter51 port capture is kept as
  incidental data, not as a method.

### Acceptance 3 — root cause (found by reading; every consequential link re-verified by the parent against source and retained bytes)

**A three-way `mkdir` TOCTOU on `private/logs` in `ServiceTrace.open`, silenced by the
test child wrapper's catch, failing only in the permutation where the normal child wins
the race.**

Mechanism, citations verified by direct reading:

1. The test releases all three service children simultaneously
   (`ConcurrentRecoveryOwnershipTest.kt:96`, `(recoveries+normal).forEach(::release)` —
   three back-to-back stdin writes), so all children enter `LinuxSupervisedClient.run()`
   (`SupervisedClient.kt:63`) near-simultaneously.
2. The common pre-bind path is race-tolerant except one step: custody at :64-65 uses
   `Files.createDirectories` (JDK race-tolerant); `ServiceTrace.open` at :70 executes
   **`ServiceTrace.kt:144-150`** — for each of `private`, `logs`:
   `if(!Files.exists(current,NOFOLLOW_LINKS)) Files.createDirectory(current,"rwx------")`
   — a raw check-then-create. `Files.createDirectory` throws `FileAlreadyExistsException`
   if the directory appears between the check and the create. (The E-g-4b comment at
   :136-143 documents why levels are created manually with the explicit mode — a fix must
   preserve that property, not revert to `createDirectories`.)
3. The first child through creates `private/logs`; any child whose exists-check
   interleaves the winner's mkdir dies of `FileAlreadyExistsException`. The test child
   wrapper catches `Exception` and exits 2 with no output
   (`ConcurrentRecoveryOwnershipTest.kt:44`) — measured: all four child stderr logs are
   0 bytes in every retained rep, green and failed; the death is indistinguishable from
   every designed child death.
4. Only the normal child calls `retain`: `SupervisedClient.kt:72` reads the retained
   record only for `recoverStartup`, and :89 `if(retained==null)
   LinuxAutomaticClientService.retain(owner,bytes)` is the normal child's publish attempt,
   refused by retain's exclusive-create hardlink (`AutomaticClientService.kt:68-79`;
   the refused attempt's staging create+delete is the measured `lifecycle` mtime bump).
   Consistent with the green end-state `ConcurrentRecoveryOwnershipTest.kt:113`: the
   owner record is never replaced.
5. Failing permutation: the **normal child wins the mkdir race** → both recover children
   die at `ServiceTrace.kt:148` before the bind (`SupervisedClient.kt:79-80`) → the
   fixture port never listens; the normal child binds port 0, is refused at :89, exits 2
   (its designed outcome, test :108) → the test polls a dead port for 20 s → the
   assertion at :104 fails. If a **recover** child wins the tie, the same race is masked
   green: the other two children die at :148 with exactly the exit-2 signatures the test
   expects of the bind loser and the normal launch (:108-:110).

Measured evidence chain (both failures identical in shape; numbers re-measured by the
parent from the retained roots with `stat`, fractional epoch seconds):

| mtime (s) | iter48 FAIL | iter51 FAIL | iter48 GREEN | iter51 GREEN |
|---|---|---|---|---|
| `service-owner.json` (test retain) | 418.083 | 558.811 | 415.847 | 579.567 |
| spawn redirects rec-1/rec-2/norm-3 | 418.695/.772/.845 | 559.336/.389/.450 | 416.306/.353/.401 | 580.060/.113/.168 |
| `lifecycle/events` created | 418.918 | 559.517 | (mtime later bumped by event writes) | (same) |
| `private/logs` created (bumps `private`; mtimes equal) | 418.935 | 559.532 | 416.471 | 580.255 |
| first trace record in `private/logs` | **never** | **never** | 416.677 (+206 ms) | 580.426 (+171 ms) |
| `lifecycle` staging bump (refused retain) | 419.025 | 559.621 | — (winner never retains) | — |
| `events/*.json` | **0** | **0** | 2 (STARTING→FAILED) | 2 |
| heartbeat / service-status / witness | **absent** | **absent** | present | present |

- **Port monitor over all 153 captured repetitions of cro-loop2** (parent-aggregated from
  the 51 `iterN.portmon.jsonl` receipts): 152 green repetitions — a LISTEN on the fixture
  port appeared in every one (parent-measured latency on the iter51 pair: 0.77/0.78 s
  after the owner record); the single failed repetition (P=44733) — **no socket with
  local port P ever existed** (no LISTEN, no ESTABLISHED, no TIME_WAIT, no self-connect);
  the only P-touching sockets were the test's own SYN_SENT status polls. → no child ever
  reached the bind; every port-theft theory is refuted by measurement; the port was free
  for the entire window.
- The staging bump after the `private/logs` creation proves the logs-creating child
  reached :89 — and only the normal child calls retain in this scenario (mechanism 4) →
  the mkdir winner was the normal child → the two pre-bind deaths are the recover
  children. No alternative assignment fits all measurements simultaneously: blocking is
  excluded (the lifecycle guard was demonstrably free after the 559.621 staging bump, yet
  no LISTEN appeared in the remaining ~28 s of capture; the guard opens with
  `StandardOpenOption.CREATE` and cannot throw `FileAlreadyExistsException`), and a bind
  on the proven-free port would have succeeded and LISTENed.
- The one link established by elimination rather than direct observation: the recover
  children's exception is specifically `FileAlreadyExistsException` at
  `ServiceTrace.kt:148`. Within the pre-bind zone (`SupervisedClient.kt:64-78`) every
  other step is verified deterministic or race-tolerant (custody :64-65, ready-check :71,
  retained-record validation :73-76 on fixture bytes identical to the green reps); the
  current silent wrapper (:44) discards the stacks. Fix 2 below would make this directly
  observable.

Pre-registered hypothesis mapping: **H1 refuted by measurement** (port free the whole
window; no holder ever existed); **H2 refuted** (all child stderr logs 0 bytes — no
Error/OOM; the deaths are swallowed Exceptions with exit 2); **H3 refuted** (no LISTEN in
30 s of capture; no child stayed alive to elect late); **H4 refuted** (no surface ever
existed). The actual mechanism was not among H1-H4.

Rate reconciliation (inferred, not independently measured): failure requires both recover
children's exists-checks to interleave the winner's check→mkdir window **and** the normal
child to be first; a recover-first tie is masked green (indistinguishable exit-2
signatures, :108-:110). The measured 0.67% ≈ P(tie) × 1/3 implies P(tie) ≈ 2% —
consistent with three pipe-release wakes racing a cold-JVM path. Direct measurement would
need child-side timestamps (not run; not needed for the fix decision).

### Correction to the origin record

The «repetition numbering disagreed» note was the parent's XML-mining bug: the mining
regex did not handle self-closing `<testcase/>` elements. Correctly parsed, console and
JUnit XML agree in every captured failure (original one-off: repetition 2 of 3; cro-loop
iter48: repetition 2 of 3; cro-loop2 iter51: repetition 1 of 3 — the last verified by
parsing `iter51.failed-xml` directly).

### Fix proposals (2026-12-31; owner decision and implementation recorded below)

1. **Product root fix (recommended)**: make `ServiceTrace.open`'s per-level creation
   race-tolerant while preserving E-g-4b (explicit `rwx------` at creation, no chmod
   repair): catch `FileAlreadyExistsException` around `Files.createDirectory`
   (`ServiceTrace.kt:148`) and re-check `Files.isDirectory(current,NOFOLLOW_LINKS)` — the
   JDK `createAndCheckIsDirectory` pattern. Rationale beyond this test: the trace's own
   contract (`ServiceTrace.kt:28-29` — «A trace failure must never kill the managed
   lifetime») is violated by `open()` today: every write is guarded (`:94`) but the
   directory creation is not, and concurrent launch is a supported scenario in the same
   design (`AutomaticClientService.kt:74-76` — retain's exclusive-create hardlink exists
   precisely for concurrent owners). Any two concurrent launches/recoveries on one
   installation can silently kill each other.
2. **Test diagnosability fix**: `RecoveryOwnershipChild.main`
   (`ConcurrentRecoveryOwnershipTest.kt:44`) — print the exception and top writhelm
   frames to stderr before `exitProcess(2)`, exactly as the product wrapper
   `AutomaticTestClientService.main` already does (`AutomaticClientService.kt:224-231`).
   Both retained failures would then have been self-diagnosing.
3. **Test structural fix (optional)**: pre-create `private/logs` (mode `rwx------`) in
   the fixture before spawning — no `createDirectory` then ever races; the
   concurrent-release property the test exists to exercise is unchanged. (Staggered
   release would weaken that property; not proposed.)

Each eliminates the failure mode deterministically; none is a probability reduction.

### Owner decision and product-fix implementation (2027-01-01)

Owner approved proposal 1 in chat: «продуктовый. Коммить, чини, коммить и разворачивай
изменения на стенде». Proposals 2 (test diagnosability) and 3 (test structural) were NOT
approved and are NOT implemented.

- Implemented: `ServiceTrace.open` per-level creation is now race-tolerant — the
  `FileAlreadyExistsException` from `Files.createDirectory` is caught and the level is
  adopted only if `Files.isDirectory(current,NOFOLLOW_LINKS)`; anything else rethrows.
  E-g-4b preserved (explicit `rwx------` at creation, no chmod repair; existing levels
  still never repaired). Commit `656125f9` (pushed).
- Measured verification:
  - Targeted Gradle suites (canonical isolated form): `ServiceTraceTest` 7/7,
    `ConcurrentRecoveryOwnershipTest` 3/3, 0 failures
    (`gradle-test-servicetrace-fix-targeted.*`).
  - Full canonical gate: 144 classes, 1945 tests, 0 failures, 0 errors, 3 skipped
    (`gradle-test-h1ro001-servicetrace-fix-gate.*`, rc=0).
  - Differential stress (8 CyclicBarrier-synchronized threads × 400 shared-root rounds,
    `servicetrace-fix-stress.java`): PRE-FIX classes — 1857 escaped
    `FileAlreadyExistsException`; FIXED classes — 0 escapes, `private/logs` `rwx------`
    in every round. The kill-window itself is now measured harmless.
  - jshell behavioral checks (`servicetrace-fix-jshell-check.jsh`): pre-existing real
    directory levels still adopt via the exists-check; fresh roots still create
    `rwx------` levels; a symlink at `private/logs` never reaches the new branch
    (`exists(NOFOLLOW)` is true for the link itself — unchanged pre-existing behavior).
- Stand deployment (import-001-live-8e481402e429), measured:
  - New recipe-keyed service install
    `3d5e071b6f8bb05ee8a3ce977d10ac90c4cfe698a2bd39ac309f215376a68e15` via
    `.private/artifact-cache.py install` (inputs.json = dist file hashes + source commit
    656125f9 + base pins; 35 lib jars; server-jar sha `50780335…` matches the built dist
    byte-for-byte). Plugin/CLI/node stay at their pinned installs — the stand profile
    already mixed installs (cli `c8b502b2…`, plugin inside the base `8e481402…`
    install); both are immutable cache entries, untouched.
  - `installation/writhelm` repointed to the new install (backup
    `servicetrace-fix-writhelm-wrapper.before`; mode 700 preserved). Sanity before the
    switch: the NEW wrapper answered `--service-status` against the then-running OLD
    service (READY, gen e389deb8).
  - Contract stop via the stand's `stop-service`: rc=0; owner/ready/registration markers
    gone; CLOSED event + `closed-….json` record written; heartbeat frozen; old process
    (gen e389deb8, started 2026-12-28) exited cleanly.
  - Start via the stand's `open-project` (default no-git project): new generation
    `5c8d53d5` STARTING→READY in 15 s on attempt 1; service PID 3922217 with the ENTIRE
    classpath from the new install; paired native serve spawned from the pinned CLI;
    registration present; heartbeat cadence 5 s (seq advancing); trace records the full
    new-generation STARTING→READY path. The launcher wrapper/TUI tree was terminated
    after verification; the detached service was measured unaffected (heartbeat kept
    advancing, status READY). The desktop GUI family was untouched and stayed alive
    throughout (Dec-28 P71 precedent: the front resumes on its own after a service
    restart).
- Observed, NOT caused by this change (different artifact — plugin JS vs server jar; the
  plugin bytes and its install path are unchanged): the stand TUI reports
  «writhelm-automatic-client-ui: the presentation composition is unavailable in this
  host (Missing 'default' export in module …/plugin/build/src/generated/service.cjs)».
  The TUI host itself renders; no prior TUI-composition receipt exists for this stand,
  so this is an open stand/plugin question, left for the owner.
- Follow-up finding (same bug class, NOT fixed — outside the approved scope): raw
  check-then-`createDirectory` also exists at `LocalH1Runtime.kt:1055` (operational-root
  `directory()`), `LocalSetup.kt:66,138`, `InstalledImportRuntime.kt:58` and
  `NativeGit.kt:194`. Concurrency reachability of each needs its own analysis before
  any fix proposal.

### Remaining owner decisions from this line (independent of the root cause)

(a) TS gate `WRITHELM_NATIVE_TEST_ROOT` on `/tmp` (zfs disk) → `/dev/shm`; (b) the 29
committed test files requiring `WRITHELM_*` env roots → fully self-created roots. Both
predate this task; the root cause above does not change their assessment.

## Expected output

This doc with measured results, receipts under `.private/contract-test-audit-001/env-runs/`,
and a report separating implemented/verified/unverified.
