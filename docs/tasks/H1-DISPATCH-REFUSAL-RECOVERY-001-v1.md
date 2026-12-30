# H1-DISPATCH-REFUSAL-RECOVERY-001

Revision 1, 2026-12-30. **DESIGN APPROVED BY OWNER 2026-12-30 (in chat): «Хорошо. Формируй в
таску и делай» — approving the P1–P3 proposal with the test package as acceptance criteria.**
Origin: owner directive 2026-12-29/30 — diagnose the live dispatch failure of 2026-12-29
(owner selected launch order 19:22:53, `activate_dispatch` OK 19:23:20, worker never started),
then fix it with regression coverage in tests, not only live verification.

## Measured incident summary (2026-12-29, live stand)

Diagnosis was established by read-only measurement (RPC/HTTP probes, custody/store reads,
socket counters; no live mutations). Full evidence chain lives in the chat session and stand
logs; the mechanism, not the stand specifics, is the contract input here:

1. Server preparation chain completed fully through bind/reserve settle success; assignment
   reserved, native intent `prepare` outcome `pending`. The prepare operation then never
   reached its first native `project()` call — zero serve connections for the whole incident.
2. The dispatch frontier re-executed the prepare operation idempotently for ~66 minutes
   (re-retained identical bind/reserve commands each cycle; identical re-retain rewrites
   custody files, producing directory churn with a constant file set).
3. Direct probe of the native ingress in the storm's peak: instant
   `429 {"code":"RATE_LIMIT"}` with authenticated credentials. Backend `HttpAdmission` is
   global per process: ≤4 concurrent leases, ≤32 messages/second, 16 MB reply-byte budget
   with a 128 KB reservation per entry, lease lifetime 90 s.
4. **Every admission refusal except FENCED is reported on the wire as the same
   `429 {"code":"RATE_LIMIT"}`** (`HttpAdapter.handle`): a client cannot distinguish
   "wait a second" (RATE) from "leases/budget are held" (TOTAL/BYTES).
5. The plugin client retries 429 up to 48 times (250 ms→1 s spread) inside one deadline,
   then throws `NativeRuntimeReadHold`; the frontier's `drain()` restarts the operation
   immediately (`wake()` in `finally`) with no attempt budget or restart backoff — a
   self-sustaining ingress-saturation loop.
6. The loop was invisible everywhere: `scan()` clears `failure` on every successful scan
   (oscillation), held phases return silently, the plugin writes no log lines at all, and
   both `writhelm_recovery_status` and the owner-facing owner-order status showed
   `dispatchHeld:false, recoveryHolds:0, state:"unknown"`.
7. The loop ended only when the host evicted idle location services and reloaded the plugin
   (20:28:35 local). The new instance's `restore()` path swallowed the read failure into an
   in-memory `orderStatus="dispatch-restore-held"` (not surfaced to the owner-facing
   status), the 5 s order loop kept retrying activation, and the task remains permanently
   `unknown` with no surfaced hold.
8. Test coverage gap confirmed: the client is tested only against fakes, `HttpAdmission`
   only in-process, the wire refusal mapping is pinned nowhere (0 `RATE_LIMIT` matches in
   Kotlin tests), and no test runs the real client against the real service admission.

## Owner-approved design decisions (2026-12-30)

- **P1a — refusal-kind fidelity on the wire.** `HttpAdapter` keeps FENCED→503
  `UNAVAILABLE`; RATE stays 429 `RATE_LIMIT`; TOTAL/STATEFUL/CONTROL/BYTES become 429 with
  distinct body codes `ADMISSION_TOTAL` / `ADMISSION_STATEFUL` / `ADMISSION_CONTROL` /
  `ADMISSION_BYTES`. Status codes and error JSON shape are unchanged otherwise.
- **P1b — frontier observability.** The frontier retains `lastFailure` with a timestamp and
  a consecutive-failure count instead of clearing it on every successful scan; held phases
  (`attempt-binding-held`, `reservation-held`, `enrollment-held`, `binding-held`) retain a
  bounded per-(preparationId, phase) custody record (read-before-retain, so idempotent
  re-execution does not churn); `writhelm_recovery_status` and the owner-facing owner-order
  status surface lastFailure/count/held records.
- **P1c — one bounded log line.** Final ReadHold exhaustion and frontier budget-escalation
  write one redacted, size-bounded `process.stderr.write` line (existing registered-worker
  pattern).
- **P2 — bounded failure budget with backoff and an explicit hold.** Per task, after 5
  consecutive failed executions (thrown errors, not held phases) the frontier stops
  re-executing that task and surfaces it as a held task; drain failures apply an
  exponential restart backoff 1 s→60 s (reset on successful scan); the client distinguishes
  refusal kinds after P1a: `RATE_LIMIT` keeps the existing bounded spread, the new
  `ADMISSION_*` codes get no aggressive retry (at most a small bounded number of attempts
  with second-scale spacing, then `NativeRuntimeReadHold`).
- **P3 — restore-hold persistence.** `CanonicalDispatchActivation.restore()` failures that
  are not owner-order holds retain a `dispatch-restore-hold` custody record (same pattern as
  the existing `candidate-recovery-hold`) instead of only an in-memory status; the 5 s order
  loop keeps its existing retry role.
- **Test package as acceptance (owner: «Верификация после фиксов должна быть в тестах»)**:
  T1 sustained-refusal client behavior; T2 frontier bounded budget/backoff/hold; T3 failure
  visibility under scan/operation oscillation; T4 restore resilience; T5 held-phase custody
  records; K1 Kotlin wire-mapping pin; a shared refusal-code cross-table pinned in both
  suites; a native-ingress driver pair in the existing Gradle cross pattern (real client
  against the real service admission).

Out of scope (separately tasked if approved): SDK event-SSE reconnect after idle eviction,
GUI admitController flood, any change to `nativeUnavailable` semantics (not measured as the
throwing site), admission quota values themselves.

## Objective

Make an ingress-refusal storm during dispatch preparation impossible to sustain, always
visible on every observation surface, and recoverable after plugin reload — with regression
tests that fail if any of these properties regress.

## Read/write/decision scope

- Write: `backend/server/src/main/kotlin/dev/writhelm/service/HttpAdapter.kt` (refusal wire
  mapping only), `backend/server/src/test/...` (K1 pin, driver-pair test),
  `adapters/opencode/src/native-runtime-client.ts` (code-aware 429 handling),
  `adapters/opencode/src/native-worker-preparation.ts` (frontier failure persistence, held
  records, budget/backoff), `adapters/opencode/src/native-plan-activation.ts` (restore-hold),
  `adapters/opencode/src/native-runtime.ts` and `adapters/opencode/src/registered-runtime.ts`
  (status surfacing), `adapters/opencode/tests/*` (T1–T5, driver, cross-table), this task doc.
- Read: everything needed for those changes; stand evidence only via retained records.
- Decision scope: none beyond the approved design above; any deviation escalates.

## Constraints

- No live-stand mutations from this task; verification is tests + gates first. Live
  redeployment is a separate owner decision.
- Local commits only, no push; explicit-path `git add`; staged scan (no private roots,
  stands, tokens; `RecoveryDriver.kt`, `.private/**`, `build/**`, `dist/**` never staged).
- Existing wire shapes stay closed: no new fields in success responses; only the refusal
  body `code` set widens (pinned by tests on both sides).
- No model calls; test workers use scripted/local providers only.
- Idempotent re-execution must not churn custody (read-before-retain for new records).

## Dependencies/readiness

None blocking. Approved design; base = current local HEAD with P73.

## Acceptance criteria

1. K1: Kotlin test pins every `HttpAdmission.Refusal` → (HTTP status, body code) exactly.
2. Cross-table: TS and Kotlin tests pin the same refusal-code table literals.
3. T1: client under sustained `ADMISSION_TOTAL`/`ADMISSION_BYTES` 429 makes at most the
   bounded small number of attempts then throws `NativeRuntimeReadHold`; `RATE_LIMIT`
   behavior unchanged (identical bytes, bounded spread).
4. T2: frontier with a permanently failing operation: bounded consecutive failures (5),
   exponential restart backoff, stopped re-execution surfaced as held task in status.
5. T3: scan succeeds while operations fail: `lastFailure` + count remain visible (no
   oscillation clearing).
6. T4: `restore()` with failing observe retries/holds: `dispatch-restore-hold` custody
   record retained; activation still succeeds when reads recover.
7. T5: held phases retain per-(preparationId, phase) custody records exactly once; repeated
   identical held outcomes do not rewrite them.
8. Driver pair: a Gradle test runs the real TS native-ingress client driver against the real
   service with admission pressure and asserts bounded, terminating behavior.
9. Gates: canonical TS gate and Gradle gate both pass (rc=0) with the new tests included.

## Escalation

Any conflict with existing pin tests on refusal shapes, any need to change admission
semantics/quotas, any observed incompatibility of the driver pair with the Gradle harness
conventions — stop and ask the owner.

## Expected output

Implementation + tests as scoped, one local commit (or a small series) with the task doc,
gate receipts under the private evidence root, and a report distinguishing
implemented/verified/integrated and what remains unverified.

## Execution/verification profiles

Execution: planner-authored changes in the main repo tree; no worktree delegation needed.
Verification: T1–T5/K1/cross-table/driver in the two existing gates; results parsed from the
gate logs; mutation-style spot checks (kill a guard, expect a test failure) for the budget
and visibility properties. Live stand deployment/browser check remains a separate step.

## Implementation note (P3 scope, 2026-12-30)

The durable `dispatch-restore-hold` record is retained for `NativeRuntimeReadHold` failures —
the measured incident class (saturated-ingress 429/503 read refusal inside `restore()`'s
observe). Any other non-owner-order failure — including revoked canonical authority and
record validation — keeps the baseline loud propagation, as pinned by the existing test
"wrong project, session, missing canonical authority and aborted activation never start a
frontier" (`tests/native-plan-activation.test.ts`). This is the only reading consistent with
both the approved design and the existing pin tests; the caller-side in-memory
`orderStatus="dispatch-restore-held"` swallow in `registered-workers.ts` (outside this task's
write scope) is unchanged, but the hold is now durable in custody and surfaced through
`writhelm_recovery_status` (`dispatchRestoreHolds`) instead of in-memory only.

## Verification results (2026-12-30)

All numbers below are measured outcomes, receipts under
`.private/contract-test-audit-001/env-runs/`:

- K1: `HttpAdapterRefusalWirePinTest` — 2/2 green (real socket, custom `HttpAdmission`).
- Cross-table: same refusal-code literals pinned in `HttpAdapterRefusalWirePinTest.kt`
  (full wire table incl. FENCED→503 `UNAVAILABLE`, null→`RATE_LIMIT`) and
  `tests/native-runtime-client.test.ts` (held `ADMISSION_*` set, `RATE_LIMIT` spread,
  `UNAVAILABLE` immediate hold), with mutual comments.
- T1: `admission-held refusals are not re-entered in a sub-second spread and recover on one
  recheck` — green (sustained `ADMISSION_TOTAL`/`ADMISSION_BYTES` → exactly 2 attempts →
  `NativeRuntimeReadHold`; `RATE_LIMIT`/legacy bodies keep the spread; `UNAVAILABLE` holds
  after 1 attempt).
- P1c: `final read-hold exhaustion writes exactly one bounded redacted stderr line` — green.
- T2: `MOCK frontier stops re-executing a task after five consecutive failed preparations and
  surfaces the hold` — green (exactly 5 attempts, `frontier-task-hold` custody record,
  observation, no re-execution on later polls, single retain).
- T2 (drain): `MOCK frontier backs off drain restarts after failing scans` — green
  (exponential restart backoff, reset on recovered scan).
- T3: `MOCK frontier keeps the last operation failure visible while scans succeed between
  failures` — green (no oscillation clearing; held phases are progress, not failures).
- T4: `dispatch activation restore retains a durable hold when reads fail and still activates
  later` — green (`NativeRuntimeReadHold` → `dispatch-restore-hold`, later pass activates).
- T5: `held preparation phases retain one bounded visibility record per phase` — green
  (per-(preparationId,phase) record, exactly one retain on identical repeats).
- Mutation spot checks (mutated `build/` output only, source untouched, rebuilt after):
  budget guard `count<5`→`count<9999` → T2 fails (9≠5); scan-success failure clearing
  re-added → T3 fails; client recheck bound `>1`→`>3` → T1 fails (4≠2). All restored and
  green after rebuild.
- Canonical TS gate `canonical-ts-h1dr001.log`: 734 tests, 728 pass, 3 fail — exactly the
  three pre-existing env-gated file failures of the accepted P73 baseline
  (`link-route.test.js` `OC004_HOST_ROUTE`, `native.test.js` `WRITHELM_NATIVE_ROOT`,
  `retention-regression.test.js` `OC002_TEST_ROOT`); +7 new tests green. Two earlier runs each
  had one rotating timing flake, both modules untouched by this change: the `native-primary`
  UI registration race (second async registration vs an immediate `registers.length` assert)
  has measured precedent — it also failed in the retained accepted gate logs
  `canonical-ts-p65.log`, `canonical-ts-p65-seq.log` and `canonical-ts-p69-final.log`, long
  before this task; the `planner-registration` redemption grace test races a fixed 120 ms
  sleep against alive-window bookkeeping (load-sensitive, first observed here, green at P73
  and in isolation). Final clean run reproduced the baseline failure set exactly.
- Driver pair: `NativeIngressDriverPinTest` — 2/2 green (real TS client via
  `WRITHELM_NATIVE_INGRESS_DRIVER` against real service admission over a socket: sustained
  pressure → `read-hold` in 2 calls/2.3 s with the bounded P1c stderr line present; released →
  passes admission in 1 call with no exhaustion line). First full-gate run caught a real
  protocol defect: the driver harness merged stderr into the JSON stdout line
  (`redirectErrorStream`) and the new P1c client line broke `StrictJson.decode` — fixed by
  separating the streams; the pair now also pins that the P1c line is written exactly on
  exhaustion.
- Gradle gate `gradle-test-h1dr001.log`: full `gradlew test --offline --rerun-tasks` with the
  native-ingress driver env — rc=0, BUILD SUCCESSFUL in 11 m 6 s, 1945 tests, 0 failures/
  errors, 3 skipped (opt-in env-gated, as at the P73 baseline); all 5 new Kotlin tests green
  (K1 ×3 + driver pair ×2; driver pair measured 2.192 s bounded under sustained pressure,
  0.169 s released).
