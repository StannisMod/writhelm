# Publication policy

## P70 — Owner model selection on the launch-order panel (2026-12-28)

Continuation of P48–P69 under the owner-approved owner-order model-selection design (global model,
per-task override, `requireVision`; canonical `WProfile.model` authority; fail-closed validation;
local commits ONLY, NO push). `RecoveryDriver.kt`, `.private/**`, `docs/tasks/**`, `build/**` and
`dist/**` are never staged or committed. This amendment admits explicit staging and local commit of
exactly these paths:

- `docs/publication.md` — this P70 amendment record.
- `.gitignore` — whitelist of the two new adapter paths below (no other ignore changes).
- `adapters/opencode/src/owner-model-selection.ts` — new owner-model selection domain: custody
  (`owner-model-selection`, CAS `apply`/`updatePreference`/`markApplied`, cold-reopen persistence),
  `OWNER_MODEL_MESSAGES` Russian owner-facing texts, inventory fail-closed validation
  (`MODEL_INVENTORY_UNAVAILABLE`, `MODEL_TOOLS_UNSUPPORTED`, `MODEL_CAPABILITY_MISMATCH`,
  unknown/disabled/variant/baseURL refusals; zero model calls), panel state build (pure read),
  and `applyOwnerModelPreference`: preflight deployment provisioning + authoritative
  verification/manifest reconstruction BEFORE the first canonical command, then immutable derived
  profiles/tasks/manifests/task-heads and a derived dispatch plan + derived owner-order proposal
  preserving `after` edges, retry-idempotent by deterministic seeds. The derived
  `record_dispatch_plan` always carries `futureDependencies` on every entry for `formatVersion`
  2/3 (deleted only for v1) — the Kotlin `DispatchPlanCandidateCodec` requires that field — and the
  plan seed domain is `owner-model-dispatch-plan-v2` so a retained v1-domain command can never pin
  superseded bytes under the same `requestKey` (derived profile/task/manifest keys are unchanged
  and therefore reused, not duplicated).
- `adapters/opencode/src/contracts.ts` — `OwnerModelChoice` closed schema and the
  `owner-order.selectModel` bridge method (global/task scope, optional `requireVision`).
- `adapters/opencode/src/automatic-approval.ts` — native-main-only `ownerModelContext`: revalidates
  the chat binding and protected controller profile, resolves `deploymentRoot`/`service` from
  `automatic-worker-runtime` or the registered-controller locator, and reads the controller-scoped
  token from `<deploymentRoot>/native` custody (never the assignment/agent token; the token never
  crosses to a renderer and is never used for model calls).
- `adapters/opencode/src/presentation-core.ts` — bridge wiring: `view` enriches the owner-order view
  with optional read-only model state, `selectModel` persists the preference to custody with
  hold-reply semantics, `select` keeps the exact historical path when no model preference was ever
  saved and otherwise derives+selects the derived proposal, rewrites task preferences to derived
  taskIds and records `markApplied` only when the model path actually ran.
- `adapters/opencode/src/primary-bootstrap.ts` — `provisionHarnessExecutionDeployment` takes the
  worker model from canonical `WProfile.model` (provider/model/variant) instead of
  `session.model`/model.default; `session.model` is only required to be stable across provisioning.
- `adapters/opencode/src/project-preparation.ts` — extracts the shared exact approved-packet loader
  (`approvedKnowledgePackets`) and the pure prepared-verification builder
  (`buildPreparedVerification`) so owner-model task derivation reproduces identical
  criteria/gate/verification identities; behavior of the existing preparation flow is unchanged.
- `adapters/opencode/src/owner-order-panel.ts` — launch-order panel model UI: global default model
  select, per-task model select with «Общая модель панели» inherit option, per-task vision
  requirement checkbox, capability badges (vision/tools, «без tools»), Russian hold notices from
  `OWNER_MODEL_MESSAGES`, model-dirty button labels («Выбрать этот порядок запуска» /
  «Применить модели и порядок» / «Порядок уже выбран») and rollback to custody state on refusal.
- `adapters/opencode/tests/owner-model-selection.test.ts` — new suite (10 tests + panel/integration
  cases): custody CAS/cold-reopen, fail-closed inventory validation without model calls or
  canonical writes, derived canonical publication with gate/edge preservation and retry
  idempotency, `futureDependencies` producer remapping, the v3-entries regression below, panel DOM
  rendering and single-bridge `createPresentationCore` integration for both the
  automatic-worker-runtime and registered-controller paths.
- `adapters/opencode/tests/native-primary.test.ts` — provisioning test updated for canonical
  `WProfile.model` authority (session model intentionally different, mid-provision flip refused,
  retained deployment records model/baseURL, no credential retention).

Measured gates on this exact tree (final build compiled from these sources; logs retained under
`.private/contract-test-audit-001/env-runs`):
- TypeScript `tsc6 -p tsconfig.json` — exit 0; `vite build` — exit 0.
- Targeted `node --conditions=browser --test build/tests/owner-model-selection.test.js
  build/tests/native-primary.test.js` (clean env) — 56/56 pass.
- Canonical TS (`node --conditions=browser --test --test-concurrency=1 --test-reporter=spec
  build/tests/*.test.js`, clean `env -i`) — 721 tests, 715 pass, 3 pre-existing environment
  failures (`link-route.test.js`, `native.test.js`, `retention-regression.test.js`), 3 skipped
  (`TS_RC=1` from those baseline failures); comparator reports `GATE: PASS`
  (`removed=0`, `flips=0`, `new-failures=0`).
- Gradle `bash ./gradlew installDist test --offline` (canonical env, workers.max=7) — 1940 tests,
  1937 pass, 0 failures, 0 errors, 3 skipped (`rc=0`; XML totals recorded in
  `.private/contract-test-audit-001/env-runs/gradle-test-p70-model-results.json`).

Regression measurement (red/green) for the v3-entries fix: the new test
«record_dispatch_plan formatVersion 3 with candidateChecks and empty futureDependencies keeps
futureDependencies: [] on every entry» was run against the pre-fix build (conditional field
emission restored) and failed exactly at `record_dispatch_plan` with
`OwnerModelHold MODEL_CANONICAL_REJECTED` / `detailCode INVALID_INPUT`; after the fix it passes.

Live measurement on stand `<SN2>` (recipe
`8e481402e429e6f0d6969b6b9057f44aa74f4cebfa6331ba7b3719868a44f681`; Java service on 127.0.0.1:44005,
registered native serve on 127.0.0.1:46145, patched Desktop 2.4.2 with CDP, desktop sidecar on
127.0.0.1:55431, `localstub` OpenAI-compatible stub on 127.0.0.1:55791; evidence retained in
`.private/contract-test-audit-001/env-runs/p70-live-sn2-evidence.json`; the shared recipe-keyed
installation plugin cache was NOT modified — the fixed plugin ran from the stand-local copy
`<stand>/p70-plugin-fix`):
- The planner chat (registered controller `d3a9309b…`, project `dac7411e…`, clean git project)
  had an approved contract, prepared execution deployment, two executable tasks and a pending
  owner-order proposal, all prepared without model calls; planner model GLM-5.3
  (`excepto/appfactory-glm-glm-5.3`) was the only external LLM used anywhere.
- Panel DOM checks on the real GUI: initial defaults (global = GLM-5.3, tasks inherit, vision
  off, 16 model options, «без tools» badge, no UUID/hex leaks in visible text); picking the
  no-tools model shows the exact `MODEL_TOOLS_UNSUPPORTED` Russian text and reverts the select;
  picking a non-vision model for a vision-required task shows the exact `MODEL_CAPABILITY_MISMATCH`
  text and reverts; successful `selectModel` persists custody with zero canonical writes and zero
  model calls; unknown/disabled/variant models are refused fail-closed.
- The first live `select` exposed the v3-entries defect measured above on the real service (8
  create/head commands settled; the retained `record_dispatch_plan` bytes replay returns HTTP 400
  `INVALID_INPUT`; the panel held with the `MODEL_COMMAND_HELD` owner text and preserved the
  original identifiers). After the fix, the same GUI flow completed in ~2.0 s: derived proposal
  `139d1c56-1667-51ee-82d0-54ccdd421596` on derived plan `3e41e749-7f13-5aff-bd87-fa6459173195`
  (`formatVersion 3`, 1 candidate check, `futureDependencies: []` on both entries), derived
  profiles/manifests reused (no duplicates; task count 4→5 only because the vision-requiring task
  got a fresh deterministic task key), task preferences rewritten to the derived taskIds,
  `markApplied` decision digest equal to the selected order's decision digest, and the panel shows
  «Порядок уже выбран» (disabled).
- Worker start with the selected models actually happened on `localstub`:
  `<stand>/local-stub/requests.jsonl` records `"model":"stub-vision"` (task 1, vision+tools,
  maxTokens 8192) and, ~26 s later following the `after` edge, `"model":"stub-text"` (task 2);
  `dispatch-context` for the derived plan returns 200 with both entries, 2 active assignments and
  2 dispatch attempts; `decodeNativeExecutionDeployment` over the retained
  `<deploymentRoot>/bootstrap` execution-profile records yields exactly
  `localstub/stub-vision`+`high` and `localstub/stub-text` with the stub baseURL and routes
  `native:localstub:stub-vision` / `native:localstub:stub-text`.

## P69 — Item-2 NCT journey fixture alignment, durable evidence and documented held defects (2026-12-28)

Continuation of P48–P68 under the owner's explicit scope instruction «Делаем только пункт 2, потом
коммитим и запускаем стенд на финальной версии кода. С GUI.» (local commits ONLY, NO push).
Scope of this amendment is test/fixture alignment only; production `backend/server/src/main` and
`adapters/opencode/src` are unchanged. `RecoveryDriver.kt`, `.private/**`, `docs/tasks/**`,
`build/**` and `dist/**` are never staged or committed.
All five files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `docs/publication.md` — this P69 amendment record.
- `adapters/opencode/tests/candidate-review-composition-client.ts` — synthetic `runController` stub
  returns the real `assignmentSelector` reference alongside `binding`/`execution` so candidate
  review composition reaches its native boundary checks.
- `adapters/opencode/tests/worker-preparation-client.ts` — (a) v3 session permission invariant:
  fixture asserts `permissionUpdates === 0` and create-time permission preservation instead of
  post-start `session.update` arming; `arming-ack` startup fault now cuts immediately after the
  durable `initial-arming` custody retain, and recovery compares retained session permissions;
  (b) dirty-preflight probe uses a fresh never-retained `retainedLocatorId` so the non-fresh retry
  hits the read-only proof guard instead of repeating retention; (c) `installedCanonicalStages`
  drives `NativeInitialStart` through a `locationInitial` port that routes
  `prepare`/`prepareLaunch`/`deliver`/`awaitBoundary`/`release` to the worktree location's real
  `NativeInitialAdapter` (found via `register` tracking and the location's production resolver,
  cached per `sessionID`), with `restore`/`release` serialized per location adapter and `restore`
  skipped once that session is released (closing a TOCTOU where `automaticWorkerLocationResolver`
  re-closed `gate.closed` after `release()`). Worktree location activation is triggered by a real
  native client request carrying `x-opencode-directory` for the worktree. Boundary budgets for cold
  compaction and handoff observation are widened (120 s / 210 s) without weakening any assertion.
- `backend/server/src/test/kotlin/dev/writhelm/core/app/NativeWorkerPreparationJourneyTest.kt` —
  `installedStagedInitial` aligns fixture expectations with v3 create-time permission semantics
  (`receiverCreatePermissions` instead of post-start deny-all/`session.update`), supplies
  `scopeForPrivateProof` and independent `dispatch` state on the fixture registry, delivers and
  observes the held witness before opening the gate, observes `context` tool keys in a hook
  registered before `adapter.register()` (so `heldInterruptProbe` records `["read"]` before
  `admitContext` parks on `gate.wait`), and passes `receiverCreatePermissions` at probe session
  creation; imported knowledge read uses the registered tool's `{json: ...}` envelope; startup
  fault recovery asserts `permissions == 0L` post-start updates.
- `backend/server/src/test/kotlin/dev/writhelm/core/app/LocalH1SetupTest.kt` — adds test-local
  `selectOwnerOrder` that proposes and selects an explicit owner order through the real
  `NativeOwnerOrder` custody (`private/owner-orders`, `propose` + `select` with current
  `decisionDigest` precondition), never through a model tool and without changing production
  `NativeLaunchAdmission`. It is invoked for a published plan covering `taskKey` before the
  `start_worker` missing-execution-profile check and for `dispatchPlan` before `activate_dispatch`.

Measured local gates on this exact test bytecode (outputs newer than all four sources):
- TypeScript `tsc6 -p tsconfig.json` — exit 0.
- Gradle `bash ./gradlew installDist test --offline` — 1940 tests, 1937 pass, 0 failures, 0 errors,
  3 skipped (`rc=0`; XML totals recorded in `.private/contract-test-audit-001/env-runs`).
- Canonical TS (`node --conditions=browser --test --test-concurrency=1 --test-reporter=spec
  build/tests/*.test.js`, clean `env -i`) — 704 pass, 3 pre-existing environment failures
  (`link-route.test.js`, `native.test.js`, `retention-regression.test.js`), 3 skipped; comparator
  against `baseline-before-coverage-ts.tap` and `canonical-ts-after-coverage-clean.log` reports
  `GATE: PASS` (`removed=0`, `flips=0`, `new-failures=0`).

Item-2 NCT measurement (isolated single-method runs via `.private/contract-test-audit-001/env-runs/run_nct_isolated.py`
with durable scratch/logs/stderr copied into `.private/contract-test-audit-001/env-runs/*-evidence`):
- **28 of the 35** originally failing methods now have measured isolated single-method **PASS** on
  this exact code: 8 `canonical*` authority/binding/restoration/startup-ack-loss cases (run with
  their required isolated native `canonical`/`death` server fixture), 4 of 7 stage-family methods
  (`installedCanonicalStagesPrepare...`, `canonicalRebindPrepares...`,
  `productionAutomaticWorkerLocationStages...`, `productionWorkerCompaction...`), 6
  `installedStaged*`/snapshot/interrupt probes, 3 review/diff/candidate-composition cases
  (`actualNativeDiffTransport...`, `attributedComposedInputs...`, `authenticatedReviewIssuancePacket...`),
  3 `automatic*` client/controller cases, plus `contractCoverageReviewerIncludesTestAdequacy...`,
  `installedNoGitImport...`, `nativeEnrolledRegisteredDispatch...` and
  `producerResultAutomaticallyStartsDependentSuccessor`. Neighbour regression pins
  (`reservedTaskGetsExactPassiveReceiverAndScopedCredentialWithoutModelWake`,
  `firstNormalPromptLostReplyPreparesBeforeActiveAndNeverWakesTwice`,
  `frontierUsesRealPreparationAndFullContextStart`) and
  `GroupedAcceptance` (`ordinaryScriptedJourneyJoinsIndependentProducersThroughExactAcceptance`,
  solo on final code, 811.4 s) also **PASS** with durable evidence.
- **7 of the 35 remain reproducibly failing** and are NOT claimed green (all first-party stacks and
  logs retained in `.private/contract-test-audit-001/env-runs/`; consolidated summary in
  `.private/contract-test-audit-001/env-runs/p69-item2-consolidated-summary.json`):
  1. Three `canonicalSuccessor*` methods (`canonicalSuccessorRequiresExplicitNativeHandoffBeforeRestoringCurrentGenerationContext`,
     `canonicalSuccessorAdvancesOnlyItsRemainingInstalledStageThroughProductionRetention`,
     `canonicalSuccessorCooperativeContinuationColdRestoresExactOriginalWithoutDuplicatePromptOrStage`):
     after the predecessor stage completes, the generation-1 successor's prompt enters
     `SessionModelRequest.prepare` → `stageContext`, and `NativeRuntimeAccess.stageContext`
     (`NativeRuntimeAccess.kt:73`) refuses `INCOMPLETE_HANDOFF` because `a.checkpoint` still points
     to the generation-0 checkpoint while `subject` is generation 1. `admitContext` calls
     `configure`/`stageContext` before `gate.heldResolve()`, so the adapter throws
     `native runtime unavailable or forbidden` (`native-runtime-client.js:289` from
     `stageContext`, `opencode.log` stack at `21:15:32.831Z`) before parking on `gate.wait`, and
     `runController` fails `awaitBoundary` after 30 s (`initial boundary wait cancelled` /
     `initial boundary outcome unknown`). The fixture records the generation-1 `record_checkpoint`
     only after `runController` returns, so `stageContext` cannot pass before handoff under current
     server ordering without changing production `admitContext` or handoff contracts.
  2. Two import methods (`installedGitImportReturnsToProductionPlannerPreparationWithoutModelCalls`,
     `installedImportedTaskDispatchPublishesResultAndColdRestoresWithLocalResponses`):
     `check-discovery-result.json` records `Project preparation held: TASK_VERIFICATION_PROFILE_REQUIRED`
     for legacy `terms` in `prepareImportedTask`. Switching to `contract-coverage-v1` cannot
     disposition an imported-only `inheritedDecisionReferences` clause under current production
     code: `selection.packets` is built only from `approvalRequestIds` while imported clauses are
     admitted only via `inheritedDecisionReferences` (`requireInheritedDecision` requires
     `observation === "IMPORTED"` and `trace.kind === "imported"`), and `materializeVerification`
     resolves both `criteria[].clauses` and `contextualClauses` selectors exclusively from
     `packets`. Executed direct measurement on canonical `ClauseReference` shapes
     (`p69-inherited-clause-proof.json`): owner-only coverage leaves imported undispositioned →
     `CLAUSE_DISPOSITION_REQUIRED`; placing the imported clause in `criteria[].clauses` or
     `contextualClauses` with any `approvalRequestId` → `CRITERION_CLAUSE_UNAVAILABLE_OR_AMBIGUOUS`.
     This is a production contract gap in `contract-verification.ts` vs `project-preparation.ts`,
     not bypassed by fake selectors.
  3. `registeredCandidateRemediationRejectsPriorChecksAndReviewWithoutModelCalls`: manual
     `writhelm_prepare_worker` for a raw `task(...)`-created `repeatedReview` with
     `reviewSubjects:[amendedResult]` bypasses `NativeAutomaticCandidateReview` and fails inside
     `NativeLaunchAdmission.preparation` with `OWNER_ORDER_REQUIRED` before `reserve_assignment`,
     so the test's intended `reserve_assignment` `NOT_READY` outcome is never reached. Selecting an
     owner order cannot admit fresh non-empty `reviewSubjects` here: `dispatchPreparationSelection`
     (`ExecutionDescriptors.kt:619`) hardcodes `reviewSubjects:[]` for plan rows (mismatch →
     `OWNER_ORDER_INPUTS_CHANGED` for fresh `assignmentId == null`), and `derivedSelection` admits
     non-plan review selections only with protected `candidate-review-automatic` provenance.
  4. `registeredDispatchDisplaysReadHoldAndResumesOriginalPlanWithoutModelCalls`: advances past the
     original `start_worker` failure through the first `activate_dispatch` (`dispatch-activated`),
     activation file immutability and 16-entry replay provenance checks to line 1100
     (`readHoldChecks` under `client.holdReads(true)` injecting immediate HTTP 429 on
     `/internal/native/v1`). `NativeRuntimeClient.request` (`native-runtime-client.ts:223–229`)
     retries HTTP 429 up to 48 times (`min(250*(r+1),1000)` + jitter backoff, ~46.5 s cumulative
     delay) and rejects the `wait` on caller signal abort (~35–36 s) with
     `AbortError("The operation was aborted")` instead of `NativeRuntimeReadHold(429)`.
     `writhelm_activate_dispatch` catches only `NativeRuntimeReadHold`, so it never emits
     `phase:"dispatch-held"` (`httpStatus:429`, `reason:"native-service-read-admission-limit"`) and
     `invoke` times out at 30 s. Measured in `native-boundary-diagnostics.jsonl`
     (`NativeLaunchAdmission.preparation` 35021 ms; `NativeWorkerPreparation.execute` 36313 ms
     `The operation was aborted.`).

No production gate, permission contract or negative assertion was weakened; held gates remain held.
This is not authorization for a public push, live/paid model calls or changes outside the five
listed paths.

## P68 — Non-Bearer seven-character prefix refusal and bearer-scheme bypass mutant kill (2026-12-27)

Continuation of P48–P67 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
Both files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `docs/publication.md` — this P68 amendment record.
- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — new real-socket
  test `nonBearerSevenCharPrefixesRefuseBeforeBodyParsingAndLeaveStateUnchanged` in class
  `HttpSecurityTransportPinTest` (now 12 tests). Positive controls: `Bearer` and case-insensitive
  `bearer` on `/api/v1/reads` return 200, and `Bearer` `initialize` on `/mcp` with exact
  `Accept: application/json, text/event-stream` returns 200. Negative cases on real CIO loopback
  HTTP/1.1 sockets: seven-character non-Bearer prefixes immediately before the exact 121-character
  token (`1234567<token>`, `BasicX <token>`, `BearerX<token>`, `Digest <token>`), bare token without
  scheme, and `Basic <token>` all refuse with byte-identical
  `{"code":"UNAUTHENTICATED","formatVersion":1,"kind":"error"}` HTTP 401; a declared
  `Content-Length: 99999999` with `1234567<token>` refuses 401 before body reading (never 413/415);
  `/mcp` with `1234567<token>`, `BasicX <token>` and `Digest <token>` refuses 401 before MCP Accept
  negotiation (never 406). Response bodies never contain token secret, full token or credential key
  and authoritative `HttpPinState` (access basis plus revision/request/resolution/core-record
  counts) is unchanged. Measured motivation: previously surviving shadow mutant
  `M-K4-AU10-bearer-shape-bypass` (removing the Bearer regex from `HttpAdapter.kt` line 53 while
  keeping `v.substring(7)` and `v.length > 512`) was misclassified as redundant/equivalent; an
  isolated shadow probe on real CIO sockets measured pristine 401 versus mutant 200 (returning the
  project list) on all four seven-character prefixes, mutant 413 versus pristine 401 on the
  declared-oversize case, and mutant 406 versus pristine 401 on `/mcp` (authentication bypassed).
  After adding the pin (test-only; `src/main` unchanged), isolated shadow run against pristine main
  classes gave `HttpSecurityTransportPinTest` 12/12 pass on pristine and killed
  `M-K4-AU10-bearer-shape-bypass` `12/0 -> 11/1` with only the new test failing. On this updated
  12-test class, four additional boundary-removal mutants were also killed behaviorally on clean
  12/0 baselines: Host check off (`11/1`), `X-Forwarded-*`/`Forwarded` check off (`11/1`), query/cookie
  check off (`10/2`) and duplicate `Authorization` allowed (`11/1`). Full local gates: Gradle
  `bash ./gradlew test --offline --no-daemon --rerun-tasks` — 1940 tests, 1937 pass, 0 failures,
  0 errors, 3 skipped (`rc=0`); canonical TS — 704 pass, 3 pre-existing environment failures,
  3 skipped, comparison gate `GATE: PASS` (`removed=0, flips=0, new-failures=0`).

## P67 — API-05 schema/tool-surface/domain-parity pins and AU-07 trace secret substring pin (2026-12-27)

Continuation of P48–P66 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
All three files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `docs/publication.md` — this P67 amendment record.
- `backend/server/src/test/kotlin/dev/writhelm/service/McpProtocolContractPinTest.kt` — new real-socket
  test `closedSchemasUnlistedToolRefusalAndStrictDomainFailuresMatchHttpOverRealSocket`:
  `tools/list` `inputSchema`/`outputSchema` carry JSON Schema 2020-12 `$schema`, boolean
  `additionalProperties:false` on inputs, exact `command`/`read` single property and `required`,
  every `$ref` is a local `#/...` JSON pointer that resolves in its root schema, and no `urn:` refs;
  READ-only `readerToken` calling unlisted `writhelm_command` gets `isError=true` `FORBIDDEN` error
  `structuredContent` with unchanged state; `ownerToken` calling `resolve_approval` via MCP gets
  `isError=true` `FORBIDDEN` with no resolution recorded, whereas the exact same command over human
  `POST /api/v1/commands` settles with HTTP 200 (`commandReplayed=false`) and approves; literal
  duplicate `requestKey`, escaped duplicate `"reques\u0074Key"`, overflowing `formatVersion` integer
  and unknown `payload` field are all refused over HTTP (400 `INVALID_INPUT`, no `outcome`/secret) and
  MCP (JSON-RPC error or `isError:true` error `structuredContent`, no `outcome`/secret) with unchanged
  authoritative state, followed by HTTP publish-once + MCP replay (`commandReplayed=true`) positive
  control. Shadow mutation checks (isolated temp dirs, clean baselines): single-layer mutants
  `M-API05-agent-operation-surface-bypass` killed (22 pass / 1 fail, only the new test fails),
  `M-CD01-duplicate-key-both-layers-disabled` killed (22/1, only the new test fails) and
  `M-API05-both-closed-field-validators-bypassed` killed (22/1, only the new test fails); single-layer
  removals on redundant pairs survived with refusal preserved.
- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — new test
  `authTokenAndCancellationReasonNeverAppearInTraceSurfaces`: asserts `HttpAdapter`/`McpAdapter`
  declared fields and constructors hold no `ServiceTrace` reference; drives real HTTP 401/403 and
  MCP 202 `notifications/cancelled` carrying canary token secrets and a canary cancellation reason;
  writes production-shaped fixed-code `ServiceTrace` lifecycle records (debug enabled); reads all
  `private/logs` files and asserts substring absence of full tokens, 43-char secret segments, canary
  tokens, canary cancel reason, `Authorization`, `Bearer ` and request body text.

## P66 — AU-07 byte-exact uniform 401 / bind-origin refusal and WF-09 canonical followup derivation pins (2026-12-27)

Continuation of P48–P65 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
Both files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `docs/publication.md` — this P66 amendment record.
- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — strengthens
  `authorizationVariantsRefuseUniformlyBeforeBodyParsing` with byte-exact equality of the HTTP 401
  error envelope across missing/duplicate/joined/flipped/ID-only/unknown/foreign-store Bearer variants
  plus `HttpProfile` `IllegalArgumentException` refusal of wildcard (`0.0.0.0`), non-loopback
  (`192.0.2.10`) and non-plaintext (`https://`) origins; adds
  `serviceDerivedFollowupProjectionComesFromCanonicalOldRecordsOverRealHttp` proving over the real
  CIO loopback socket that `read_review_bundle` derives `followupJSON` (`link`, canonical prior
  `request` and `resolution` including the prior `ChangesRequired` comment marker, and prior
  `materials` rather than new packet materials) with unchanged authoritative state and exact HTTP 400
  (`INVALID_INPUT` envelope, no token leak, unchanged state) on wrong `packetDigest`.

## P65 — API-03/04/05/07 transport pins and verification-plan canonical-set digest driver fix (2026-12-27)

Continuation of P48–P64 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
All six code/test files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `adapters/opencode/tests/project-preparation-client.ts` — test-driver fix (not production code):
  compute the `read_verification_plans` expected digest over the canonical unique set order of
  `gates[].criterionIds` (`WorkCodec` `workSet` sorts by unsigned byte order of canonical JSON), so
  a verification plan with two random criterion UUIDs no longer fails with `DIGEST_MISMATCH` (~50%
  of runs) when client list order differs from canonical set order. Remove the broken diagnostic
  `.catch` that called `list_work_records` with a nonexistent `"verification-plans"` family (which
  masked the original error) and assert exact canonical `contextJSON` equality of the stored plan
  payload with the canonical sent payload. All success-path assertions unchanged or strengthened.
- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — two new tests
  over the real CIO loopback socket (`HttpPinServer` gains optional `AppOptions` parameter):
  `integrityFaultMapsToExactSafe500WithoutStateChangeAndCleanRetry` (armed
  `AppOptions.fileRead` throwing `StoreFault(INTEGRITY)` on `StoreSnapshot.file` yields exact HTTP 500
  `{"code":"INTEGRITY","formatVersion":1,"kind":"error"}`, no stack/token/CORS leak, unchanged store
  state and clean unarmed retry) and `domainRejection409CarriesConfirmedOutcomeAndDiffersFromIdentityConflictOverHttp`
  (real HTTP 409 published `SubmitReview` domain rejection `UNAPPROVED_INPUT` with confirmed
  receipt/outcome/publication and `commandReplayed` on retry, distinct from HTTP 409 exact
  `IDENTITY_CONFLICT` error envelope with no outcome and unchanged state).
- `backend/server/src/test/kotlin/dev/writhelm/service/McpProtocolContractPinTest.kt` — four new tests:
  `initializeCapabilitySurfaceAndClientMetadataNonDereferenceArePinned` (capabilities advertise
  only `tools` with `listChanged=false`, no `tasks`/resources/prompts capabilities, JSON Content-Type,
  no fabricated `/.well-known/oauth-*` endpoints, untrusted `clientInfo`/`websiteUrl`/`icons`/`_meta`
  URLs with a live loopback canary socket receive zero network connections), plus OAuth non-fabrication;
  `rotationPreservesSessionForNewCredentialAndDeniesOldKeyOverRealHttp` (planner credential rotated in
  the real store: old key 401 on existing session, new active credential of same principal/project
  continues the same session and executes a domain read); `crossTransportSharedKeyProducesSingleEffectAndConsistentReplayOverRealHttp`
  (same command requestKey over MCP `tools/call` and HTTP `/api/v1/commands` produces one effect,
  identical receipt identity/fingerprint, `commandReplayed:true` on cross-transport replay, HTTP 409
  `IDENTITY_CONFLICT` and MCP `isError:true` on same-key different-payload conflict); and
  `protocolRestartLosesSessionsButRetainsReceiptForNewRpcRetryOverRealHttp` (fresh `SharedMcpServer` /
  `McpAdapter` over retained store: old session ID 404, new session retry of the exact same command
  with a new RPC ID replays original receipt with `commandReplayed:true` and no state change).
- `adapters/opencode/tests/project-check-runtime-pin.test.ts` — add `PP-05` test refusing secret/linker/
  dynamic-linker and lowercase environment keys (`LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `BASH_ENV`,
  `ENV`, token/secret/auth/password/API_KEY names, lowercase) at profile decode/construction with zero
  `shell.create` and unchanged protected custody, plus safe-key positive control executing to pass.
- `adapters/opencode/tests/review-display.test.ts` — add `WF-12` test on real `LinuxNativeCustody`:
  a `source-language` declaration stored under chat B's exact key but carrying chat A's `scope` bytes
  inside is refused (`rejects`), while an unlisted key returns `undefined` and chat A's own declaration
  remains intact.
- `adapters/opencode/tests/planner-continuation.test.ts` — add `CT-09`/`CT-06` test on real
  `LinuxNativeCustody`: tampered `pc-dispatched` bytes diverging from retained `pc-original` (with no
  `pc-ack`) return `"conflict"` with no native resend, no ack marker and unchanged custody bytes; after
  restoring exact `pc-dispatched` bytes the normal reconcile path resumes without resending.
- This `docs/publication.md` amendment.

Measured verification before commit:
- `LocalH1SetupTest` full class with Gradle heap/CPU limits (`-Xmx128m -XX:ActiveProcessorCount=2`,
  `umask 0077`): 16/16 pass (including `realServiceExactApprovalPanelJourneyWithoutModels`); the
  previously flaky preparation method passed 10/10 solo runs under the same limits (previously ~50–67% fail).
- Full Gradle `test` (`bash ./gradlew test --offline --console=plain --no-daemon --rerun-tasks`, clean
  `env -i`, `WRITHELM_NODE`/model-free clients set, no Electron): **1936 tests, 1933 pass, 0 fail,
  0 errors, 3 skipped** (pre-existing skips: 2 Electron cases, 1 source-probe provider case).
- Canonical TS (`node --conditions=browser --test --test-concurrency=1 --test-reporter=spec
  build/tests/*.test.js` from `adapters/opencode`, `umask 0022`, protected `0700`
  `WRITHELM_NATIVE_TEST_ROOT`, `WRITHELM_NATIVE_CLI` set): **710 tests, 704 pass, 3 fail, 3 skipped**
  (3 fails are the unchanged pre-existing env-fixture file failures `link-route`, `native`,
  `retention-regression`). Against same-day pre-coverage baseline: **GATE: PASS**, `removed=0`,
  `flips=0`, `new-failures=0`, `healed=0`, `added=57` (all 57 added tests pass), common-name order identical.
- Kotlin shadow mutants on P65 tests (`kotlin_shadow_mutate.py`, clean shadow baselines): 7/7 new
  mutants `killed-behavioral` (500→503 wire mapping; 409 rejected→200; `IDENTITY_CONFLICT` code
  changed; session bound to born token; null-safe client `websiteUrl` socket connect caught by canary;
  session principal binding removed; `listChanged=true`). Earlier equivalent mutant
  `M-API04-session-caches-first-token` survived and is proven equivalent (`s.token` is reset to
  `null` in `finally` of every `post()` exchange).
- TS mutants on P65 tests and previously surviving needles (`mutation_probe.py`, green full-file or
  full-suite baselines): 5/5 `killed-assert`, each failing only the intended test (`PP-05`
  decode-time env-key filter removal; `WF-12` `sourceLanguage` inner-scope check removal; `CT-09`
  `dispatched !== undefined` branch bypass; `DP-10` combined workspace-binding `||` condition on
  post-P58 tests; `EX-07` `native-context-policy` `p.platform !== "linux"` on its own policy suite).
- Separately measured CD-04 two-file symmetric rename of `proposals.principalId` in both
  `CoreRecordCodec` and `CoreSnapshotCodec` (`M-CD04-symmetric-proposals-rename`): `killed-behavioral`
  (10/0 baseline → 8/2 mutant; fails the literal 12-family field-key oracle and per-family rename refusal).

## P64 — AU-10 matrix row 9 transport and client redirect pins from mutation probe (2026-12-27)

Continuation of P48–P63 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
All files below are already tracked; no new paths and no `.gitignore` changes are needed.
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — add one
  test `exactOriginCookieQueryBodyAndCorsBoundariesArePinned` (real CIO loopback socket, unchanged
  `HttpPinState` assertion, no secret reflection, no `Access-Control-*` on data plane, exact positive
  Origin controls, case-insensitive Bearer scheme positives and case-sensitive token negative) and
  an optional `scheme` parameter (default `"Bearer"`) on private `HttpPinServer.raw`.
- `adapters/opencode/tests/owner-order-custody-and-presenter-pin.test.ts` — add one `AU-10 pin` test
  pinning `loopback`/`httpRaw` (`src/wire.ts`) and `workRead` (`src/work-read.ts`) non-loopback refusal
  with zero `fetcher` calls, `redirect: "error"` and `credentials: "omit"` on loopback requests.
- This `docs/publication.md` amendment.

Measured verification before commit:
- Kotlin class baseline 7/7 pass (`RunSelectedTests` on isolated `/tmp` test classes, shadow script
  `kotlin_shadow_mutate.py`); TS file 6/6 pass (plus canonical TS suite against same-day pre-coverage
  baseline: `GATE: PASS`, `removed=0`, `flips=0`, `new-failures=[]`, `healed=[]`, order identical).
- Kotlin `HttpAdapter` shadow mutants 4/4 `killed-behavioral`, each `ok=6 fail=1` failing ONLY in
  `exactOriginCookieQueryBodyAndCorsBoundariesArePinned` (`origin-startsWith` prefix acceptance,
  `cookie-only-token` non-token cookie acceptance, `cors-header` wildcard CORS header emission, and
  `bearer-case-sensitive` scheme regex — the last one survived 7/7 before the Bearer-scheme positive
  was added, proving a real test gap and then its closure).
- TS shadow mutants 4/4 `killed-assert` (`wire.js` `redirect:"follow"`, `credentials:"include"`,
  skipped `loopback(origin)` pre-check, `work-read.js` `redirect:"follow"`).

## P63 — Non-redundant WF-09 previousItemId completeness negative from mutation survivor (2026-12-27)

Continuation of P48–P62 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/knowledge/KnowledgeWorkflowDispositionPinTest.kt` —
  in existing test `broken correspondence and wrong digests refuse without any state change` add one
  `INVALID_REFERENCE` negative before the unchanged whole-snapshot equality block: a follow-up item
  `ReviewFollowupItem(null, nextY.id, "added", ...)` that disguises prior item `oldY` as a fresh added
  item (dropping `previousItemId` while keeping `itemId` unchanged). All `snapshot` equality checks
  (`requests`, `resolutions`, `approvals`, `heads`, `continuity`, `assessments`) and the positive
  `f.answer(request).approved` control are unchanged.
- This `docs/publication.md` amendment.

Motivation and measured verification (mutation testing caught a real redundancy-masking test gap):
- First mutation round left `M-K2-WF09-correspondence-completeness-bypass` (`previousItemId` set check
  in `ReviewPacket.kt:152` replaced by `false`) surviving 7/7. Root cause established by reading
  `validReviewFollowup`: the existing "skip Y" negative was caught by the independent `itemId` set
  check (since `nextY` remained in `packet.items`), and the existing `removed` negative with a random
  `previousItemId` was caught later by `"removed" -> before != null`. Both masked the first check.
- With the added disguised-`added` negative, pristine baseline passes 7/7 and the same mutant is now
  **`killed-behavioral`** (`mutant ok=6 fail=1 rc=1`, `baselineStatus=ok`, `linkageFailure=false`).
- Also measured for `AU-10` after explaining why bypassing the `HttpAdapter` Bearer pre-check regex
  survived (`service.access` authoritatively parses token format and still returns `401` with zero
  effect, satisfying `AU-10` "Cannot authenticate" at `authentication-access.md:280`): a mutant that
  actually breaks token bytes by not stripping `Bearer ` (`v.substring(7)` → `v`) is
  **`killed-behavioral`** (killed by 6/6 `HttpSecurityTransportPinTest` tests, baseline 6/6 green).

All P48–P62 exclusions and held gates remain in force.

## P62 — HTTP security transport and MCP protocol pins plus API-04 bound pins (2026-12-27)

Continuation of P48–P61 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/service/HttpSecurityTransportPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (6 tests) over real sockets against `HttpAdapter` on CIO bound to
  `127.0.0.1:0` (raw sockets use `shutdownOutput()` half-close where declared Content-Length is not
  sent; every negative checks exact status, unchanged store basis/records and absence of bearer
  secret in body, with positive controls):
  (a) uniform 401 (`AU-07`/`AU-10`/`API-03`) for missing/duplicate/comma-joined Authorization, case
      change of secret, ID-only token, foreign store/credential, and 401 before 413 on oversized
      declared body; Bearer scheme case-insensitive;
  (b) 403 Host/Origin/`?token=`/Cookie/`X-Forwarded-*`/`Forwarded` before dispatch (`AU-07`/`API-02`);
  (c) exact route/method/media/protocol surface (`API-02`): 405 on GET/PUT/DELETE wrong methods,
      404 unknown path, 415 wrong media/content-encoding, 406 missing stream Accept;
  (d) ingress budgets (`AU-07`/`API-03`/`API-02`): aggregate >16384 header bytes → adapter 413
      `INGRESS_TOO_LARGE`; single >8192 line accepted refusal set `{400,413}` due to CIO parser line
      limit firing first (layering recorded honestly);
  (e) exact absent reads (`API-03`/`API-02`): unknown id/revision key 404 `NOT_FOUND`, mismatched
      digest 400 `INVALID_INPUT`, exact read 200; and READ-only credential POSTing command refused 403
      `FORBIDDEN` with zero receipt/state change.
- `backend/server/src/test/kotlin/dev/writhelm/service/McpProtocolContractPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (**7 tests**: 5 worker transport tests + 2 parent unit-bound pins):
  (a) real official Kotlin SDK client (`API-05`/`API-04`): initialize handshake, `tools/list` filtered
      by current usable capability, byte parity `structuredContent` vs compatibility text, settled
      publish and `commandReplayed` idempotence;
  (b) lifecycle/version/session binding (`API-04`) over real HTTP: negotiated `2025-11-25`, opaque
      session id, request before initialized refused, version header validation, 404 unknown session,
      403 foreign principal on same session id, `DELETE` 204 then 404;
  (c) notifications (`API-04`/`API-07`) accepted 202 with empty body and never execute tools —
      `notifications/cancelled` with untrusted `SECRET_REASON_MARKER_XYZ` and `tools/call` notification
      mutation cause no domain effect and marker never appears in later responses;
  (d) `API-05`/`API-03` error split: domain failure (`formatVersion:1.0`) is a `tools/call` result with
      `isError:true` and `INVALID_INPUT`, while malformed JSON (`-32700`), invalid envelope (`-32600`)
      and unknown method (`-32601`) are JSON-RPC protocol errors;
  (e) `API-04` session count bound over HTTP: 8 initializes succeed, 9th is explicit 503 `UNAVAILABLE`,
      `DELETE` frees exactly one slot and store never moves;
  (f) two parent-added `McpAdapter` unit-seam pins with injected clock (closing the two `API-04` bound
      subparts that the HTTP layer could not observe without sleeps/rate-limit trips, without touching
      `src/main`): (i) `sessionLifetimeBoundExpiresAt300SecondsAndReleasesSlotExplicitly` — session
      serves at `born+299_999 ms` (200), at `born+300_000 ms` explicitly ends `404 NOT_FOUND`, is already
      removed from the session table (`DELETE` also 404), slot immediately reusable by 8 fresh
      sessions, store state unchanged; (ii) `sessionRpcIdHistoryBoundEndsSessionAt256IdsAndAllowsReinitialize` —
      `"s:init"` + `"n:2"`..`"n:256"` = 256 distinct IDs all accepted (200), replay of an old ID returns
      `-32600` without ending the session, 257th distinct ID explicitly ends session with 404
      `NOT_FOUND` and removes it (`DELETE` 404), explicit reinitialize creates a clean working
      replacement session, store state unchanged.
- This `docs/publication.md` amendment.

Measured parent verification before commit (isolated `K2JVMCompiler` into `/tmp/wh-k4b-classes` with
`-Xfriend-paths`, `RunSelectedTests` in clean `env -i` with `0o700` roots in `/tmp`): **13/13 pass,
0 failed, 0 skipped, 0 aborted**, 0 compile errors. Parent fixed only test-source defects from worker
delivery: `List<Pair<String,String>>=emptyList()` `>=` lexer spacing, `assertEquals` `JsonElement?`
type-inference annotation, and `suspend` modifier on local helper in the new unit test. Assertions
were not weakened.

Adjudication of worker's 4 `suspectedBugs` (all reviewed against primary sources; NONE is a contract
violation requiring a `src/main` change under unchanged contracts):
1. `API-03` query/cookie/forwarded returns 403 before Authorization check: sending credentials via
   forbidden carriers (`?token=`, Cookie, `X-Forwarded-*`) is itself forbidden transport misuse
   refused with 403 (`AU-07`/`API-03` forbidden class), evaluated before bearer validation by design;
   it leaks neither token validity nor protected content and returns zero effect. Kept as pinned
   (403); no change to frozen `HttpAdapter` refusal order.
2. Single-header >8192 returns CIO 400 before adapter 413: engine parser's 8192 line limit refuses
   earlier and harder (no large line read/allocated), which is stricter, not weaker. Aggregate >16384
   bytes, count >64 and body length still produce adapter 413. Recorded as layer ordering, not a
   security bug; no synthetic bypass of CIO.
3. `API-04` 300000 ms lifetime hardcoded with non-injectable clock on HTTP path: `McpAdapter` enforces
   `now()-born>=300000` and already exposes `now: ()->Long` in its constructor; parent pinned both
   lifetime expiry and 256-ID history at that exact seam with zero sleeps (tests (f) above). No design
   change needed to make the bounds testable.
4. `API-05` unknown tool returns `CallToolResult(isError=true)` from pinned `kotlin-sdk-server 0.13.0`
   instead of JSON-RPC `-32602`: contract text explicitly says *"Unknown methods/invalid envelope/
   unknown tool use the pinned protocol's error rules, not an approval/default fallback"*. The pinned
   protocol SDK's rule IS `isError=true` with "Tool ... not found" and no fallback execution. That is
   compliant with the unchanged contract text, not a divergence.

Remaining honest held subparts (NOT claimed strong): cancellation reason absence in server process
logs (logger output not observable from test JVM), redirect-credential non-forwarding (client-side
obligation; server profile issues no 3xx routes), and Windows/macOS transport qualification (held OS
gates). All P48–P61 exclusions and held gates remain in force.

## P61 — Supervisor lifecycle/RUN-07 control, real OS crash PB-01, SETUP-01, WA-04, TASK-02 pins (2026-12-27)

Continuation of P48–P60 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/service/SupervisorLifecyclePinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (4 tests):
  (a) three tests for `RUN-08`: every phase transition retained before becoming visible and `READY`
      only after application construction; startup failure kept inside future (`FAILED`, problem is
      simple exception class name only — secret marker message never escapes) with restart via exact
      `reconcile` of failed attempt; `STOPPING` stays observable while `application.close()` teardown
      is blocked on a latch and stop-future is still incomplete;
  (b) `RUN-07` (`@EnabledOnOs(LINUX)`, `@Timeout(120)`): real `LinuxSupervisedClient.run` in child JVM
      (`PanelSurfaceChild`, `/bin/false` native port on loopback ephemeral port) with application
      `FAILED`/`NATIVE_STOP_REFUSED`: management surface stays alive, 403 matrix (bad bearer, wrong
      `X-Writhelm-Generation`, non-POST) and 404 unknown path refuse byte-neutrally (foreign pid in body
      ignored), valid capability+generation POST succeeds and is audited, retry reaches attempt=2,
      stop during `NATIVE_STOP_REFUSED` gives 503 without retiring retained metadata, heartbeat live.
- `backend/server/src/test/kotlin/dev/writhelm/core/store/RealCrashRecoveryPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (2 tests for `PB-01`) with top-level `RealCrashChild` entry point (no
  `@Test`, never committed `RecoveryDriver.kt` used): child JVM executes `Runtime.getRuntime().halt(137)`
  inside the `PublicationDriver` seam either BEFORE or AFTER `update-ref`:
  (a) before ref: independent `/usr/bin/git` observation proves `refs/heads/state` unmoved and zero new
      commits, `publication-in-flight` marker present, subsequent `open` refuses
      `StoreFault(RECOVERY_REQUIRED)` byte-neutrally (repeated), ordinary replay never re-applies;
  (b) after ref: ref advanced by exactly one commit (`rev-list --parents` count=2, sole parent is
      pre-crash head), exactly one receipt for exact command identity in tree, matching marker and
      `open` → `RECOVERY_REQUIRED` byte-neutral, positive control after clean close.
- `backend/server/src/test/kotlin/dev/writhelm/core/app/SetupAndOwnerOrderPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (6 tests):
  (a) two tests for `SETUP-01`: real `LocalSetup` child JVM (`initialize-h1` exit 0 `initialized`, store
      dir `rwx------`, `verify-h1` verified, byte-identical store across verify/re-init attempts,
      re-init and wrong-storeId refused exit 2 `refused` without reset; incomplete/conflicting H1
      stores refuse typed `StoreFault(RECOVERY_REQUIRED)`/`INTEGRITY` without auto-initializing `data.git`);
  (b) three tests for `WA-04` (`Auth2Policy.authorizeWork` on real `Auth2` state): Controller-scope
      planner with `{TASK_PLAN, TARGET_INTEGRATE}` admitted to `PREPARE_INTEGRATION`/`OBSERVE_INTEGRATION`;
      `{RESULT_ACCEPT}` grants `ACCEPT_RESULT` only, never `PREPARE_INTEGRATION`/`OBSERVE_INTEGRATION`;
      Assignment-scope reviewer/executor admitted to own role operation but refused integration,
      `ACCEPT_RESULT` and unauthorized `CONFIRM_CONDITION`;
  (c) one test for `TASK-02`: knowledge `Capability.PLAN` (`state.allows(planner, PLAN)` premise verified
      true) does not silently expand into work `TASK_PLAN`/`TASK_DISPATCH`/`TARGET_INTEGRATE`.
- This `docs/publication.md` amendment.

Measured parent verification before commit (isolated `K2JVMCompiler` into `/tmp/wh-k7-classes` with
`-Xfriend-paths`, `RunSelectedTests` in clean `env -i` with `0o700` roots in `/tmp` and
`-Dwrithelm.test.childClasspath` including `/tmp/wh-k7-classes` so child JVMs resolve
`RealCrashChild`/`PanelSurfaceChild`): **12/12 pass, 0 failed, 0 skipped, 0 aborted**, 0 compile
errors. Parent fixed only mechanical test-source defects: non-existent 3-argument `File(a,b,c)`
replaced with `Path.of(...)` (3 files), `CredentialScope` import corrected from `core.auth` to
`core.auth2`, and `assertTrue(cond) { msg }` trailing-lambda misbinding changed to `assertTrue(cond, msg)`
(2 places). No assertion weakened.

Honest held / non-promoted subparts (from worker manifest `K7.json`, unchanged):
- `PB-01`: OS power-loss/host-crash (as opposed to JVM `halt(137)`), operator-qualified recovery
  replay/reconcile adapter workflow, and HA multi-writer failover remain held.
- `SETUP-01`: OS power-loss injection and non-Linux store setup qualification remain held.
- `TASK-02`: Node `NativeOwnerOrder` pre-launch checkpoint path outside Kotlin scope (not pinned here).
- `WA-04`: end-to-end integration side-effect execution not claimed by these admission pins.
- `RUN-07`: graceful native stop path (native stop here deliberately refused `/bin/false` port); `RUN-08`
  multi-instance failover held.

All P48–P60 exclusions and held gates remain in force (`RecoveryDriver.kt` never committed).

## P60 — Candidate review identity, verification criteria/lineage, EV-10 compatibility hold pins (2026-12-27)

Continuation of P48–P59 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/app/CandidateReviewIdentityPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (5 tests; also provides internal `K5CandidateReviewFixture` shared with
  `ReviewCompatibilityHoldPinTest` in the same `test` compilation module):
  (a) `EV-06`/`EV-10` identity domains: 4 domains v1–v4 × task/review = 8 pairwise distinct UUIDs
      matching precomputed Python goldens; legacy subject bytes exclude `"selected"` while composed
      include full selected set;
  (b) conflicting producer inputs hold compatibility assessment; equal producers produce legacy v1
      and lineage v4 plans on all producer basis (`derivedGateId != sourceGateId`, whole-candidate gate);
  (c) `EV-10`: retained historical v1 review is not reinterpreted as lineage v4/v3; coverage profile
      uses distinct v2 domain and adds `testAdequacy` criterion.
- `backend/server/src/test/kotlin/dev/writhelm/core/work/VerificationCriteriaAndLineagePinTest.kt` —
  new AGPL-3.0-only JUnit 5 suite (5 tests, synthetic reducer-driven model-4 graphs via
  `ReviewProbeFixture`, zero model/network/env):
  (a) `EV-06` grouped lineage report covers nothing unless complete selected set: partial `subjects`,
      missing derived gate, missing whole-candidate gate, reviewer sharing producer's execution, or
      wrong `readOnlySnapshotBasis` all yield `inheritedGateCovered == false` while full independent
      report yields `true`; `validateReviewGateLineage` refuses `INVALID_SUBJECT`/`BLOCKED_INPUT` on
      broken/cross-producer mappings; legacy plan encoding without `lineage` round-trips identically;
  (b) `EV-03` marker (`contract-coverage-v1`) reviewer final report omitting a mandatory non-deferred
      gate refuses `INCOMPLETE_HANDOFF` with unchanged state and zero recorded report (positive full
      gate set control succeeds);
  (c) `EV-03` acceptance evidence must match declared `caseId`, `testId` AND `boundary`: three separate
      negatives (`eWrongCase`, `eWrongTest`, `eWrongBoundary` alongside valid native evidence) all
      refuse `BLOCKED_INPUT` with `assertSame(before, state)`; exact `eCase + eNative` control accepts
      and state restores cleanly;
  (d) `EV-03`/`EV-06` self-exclusion: producer cannot self-accept via `CAcceptResult` (`BLOCKED_INPUT`
      with unchanged state) and cannot reserve a reviewer session for its own result execution
      (`reserve_assignment` public refusal code `INVALID_REFERENCE`, unchanged state; positive
      planner acceptance control succeeds).
- `backend/server/src/test/kotlin/dev/writhelm/service/ReviewCompatibilityHoldPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (2 tests on real `H1Application` + native endpoint over model-4 two
  producer graph, synthetic `CandidateReviewTicketIssuer`):
  (a) `EV-10` missing/conflicting input compatibility assessment holds preparation as
      `ServiceFault("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED", 409)` after assembly permit:
      work records byte-identical (`assertEquals(before, after.records)`), no `reviewer-v1` assignment
      created, no verification report recorded, `issue()` never called (`issueCalls == 0`);
  (b) positive control: agreeing producers return HTTP 200 `candidate-review-preparation` with
      `taskCommandJSON`/`manifestCommandJSON`, read-only state unchanged and `issueCalls == 0`.
- This `docs/publication.md` amendment.

Measured parent verification before commit (single `K2JVMCompiler` compilation of all three files
together into `/tmp/wh-k5-classes` with `-Xfriend-paths` so `K5CandidateReviewFixture` resolves across
the two packages; `RunSelectedTests` in clean `env -i` with `0o700` roots in `/tmp`): **12/12 pass,
0 failed, 0 skipped, 0 aborted**, 0 compile errors.

Parent fixes applied to worker delivery before verification (no contract weakened):
1. Added missing `import java.util.UUID` to `VerificationCriteriaAndLineagePinTest.kt`.
2. Added `clause` to `f.facts.knowledgeSources` in `MarkerFixture.init`: `criterion` declares
   `clauseSource` (`WSourceVariant0Value`), and `WorkTransaction.source()` (`WorkReduction.kt:129`)
   rightly refuses unadmitted knowledge sources with `BLOCKED_INPUT`. This is a fixture precondition
   fix, not a relaxation of source admission.
3. In `producerCannotSelfReviewOrSelfAcceptItsOwnResult`, changed expected public refusal code for
   the reserve-self-review case from `INVALID_SUBJECT` to `INVALID_REFERENCE` (`state` immutability
   check and positive control unchanged): `reserve()` (`WorkReduction.kt:295`) does raise
   `INVALID_SUBJECT` when `result.producer.executionId == intendedExecution.executionId`, and the
   frozen public refusal registry (`WorkRefusalRegistry.kt:17`, `WorkFailures.kt:26-29`) explicitly
   maps `reserve_assignment` `INVALID_SUBJECT` → `INVALID_REFERENCE`. The test now pins the actual
   contract-published refusal code instead of an internal un-published code.

Honest non-promotion / held subparts (from `K5.json` `heldOrUnimplementedSubParts`):
- `EV-03`: semantic oracle-adequacy judgment behind `testAdequacy` (whether a reviewer actually
  assessed oracle provenance, boundary and negative scenarios) is semantic work, pinned here only
  structurally (criterion presence, mandatory independent gate, exact case/test/boundary match).
  Full negative matrix of `validateContractVerificationPlan` is covered by existing
  `ContractVerificationCoverageTest`; live native/Node check journeys and live service ticket-journal
  issuance remain held here.
- `EV-06`/`EV-10`: published composed review composition (v3 domain) through retained independent-input
  assessment (`composeCandidateReviewInputs` + `PublishedReviewComposition`) is only partially
  pinned (v3 domain pinned pairwise, full composition flow not executed here); `EV-10` is NOT claimed
  fully `strong` on that basis.

All P48–P59 exclusions and held gates remain in force.

## P59 — NativeWorkerPreparationJourneyTest A4 ordinary-birth session permission assertion (2026-12-27)

Continuation of P48–P58 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/app/NativeWorkerPreparationJourneyTest.kt` —
  updates the pre-A4 session permission assertion in
  `automaticClientRestartsExistingGitProjectWithoutDuplicateEnrollment` (around line 2323) to match
  the owner-approved A4 goodwill rule (`H1-PLANNER-REGISTRATION-001` owner decision 3, commit
  `19f52b40`, and the session permission invariant in `AGENTS.md`): owner chats created with only
  `{location}` and ordinary birth must never receive injected/mutated session permission rules after
  enrollment, compaction, cold restart or reopen. The obsolete assertion required an injected
  `edit: deny` rule in `session.permissions`; the corrected assertion requires `permissions` to remain
  `null`/`JNull`/empty and fails if any rule (such as injected `edit: deny`) was injected. This is a
  contract-alignment fix (strengthening A4 non-mutation), not a relaxation.
- This `docs/publication.md` amendment.

Measured verification before commit:
- Isolated shadow compilation of this test file (`/tmp/wh-nwp-shadow`) against `build/classes/kotlin/main`
  carrying the P54 `H1-06` fix and repository `adapters/opencode/build` carrying the P55
  `controllerAdmission` fix; `RunSelectedTests` in clean `env -i` with `0o700` roots in `/tmp`,
  `-Xmx128m -XX:ActiveProcessorCount=2`, canonical native CLI/launcher env:
  - `automaticClientActivatesTwoProjectsWithoutAnyModelRequest` → pass
  - `automaticClientRestartsExistingGitProjectWithoutDuplicateEnrollment` → pass
  - `automaticControllerNoTaskContinuationPreservesProgressAcrossColdRestartWithoutPromptReplay` → pass
    (SUMMARY `successful=3 failed=0 skipped=0 aborted=0`).
- Solo recheck of `NativeScriptedGroupedAcceptanceJourneyTest` (single failure in loaded NCT attempt 3,
  `Native scripted preparation did not reach its actual tool result` after ~2985s, load-related):
  **1/1 pass** (`successful=1 failed=0 skipped=0 aborted=0`). Its red set deviation in attempt 3 is
  therefore fully accounted for (load flake), and the NCT attempt-3 red-set deviations against the
  historical `forks7` baseline are all resolved.

All P48–P58 exclusions and held gates remain in force (`RecoveryDriver.kt` never committed).

## P58 — Execution isolation and dispatch authority TS pins: EX-01/02/04–07, DP-04/07/08/10 (2026-12-27)

Continuation of P48–P57 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths (and their `!`
exceptions in `.gitignore`):

- `adapters/opencode/tests/execution-isolation-pin.test.ts` — new AGPL-3.0-only `node:test` suite
  (10 tests) with real custody/git/subprocess child checks:
  (a) `EX-01`: `observePreparationProfile` reports honest `E-COOP-1`/`linux`/`unqualified` pilot profile
      with exact six cooperative workspace permissions and session identity recheck; and
      `executionDeploymentSelection` accepts only `E-COOP-1` bundle, refusing `E-SANDBOX-1` label with
      zero filesystem effects;
  (b) `EX-02`/`EX-04`: `LinuxNativeCustody.requireOutside`/`initialize` refuse both nesting directions,
      symlinked roots and symlinked/0777 ancestors; retained originals are `0o600` owner-only,
      idempotent on identical bytes, refuse changed bytes, chmod-writable (`mode & 0o077`) and
      hardlinked (`nlink != 1`) reads with original identity unchanged;
  (c) `EX-04`: `retainAndPublishReviewInputs` retains exact judgment original bytes before publishing
      settled commands, returns `review-inputs-recorded` with `integrationAllowed:false`, refuses
      changed judgment/tampered selection/non-applicable entries with zero sends;
  (d) `EX-05`: retained R1 snapshot (commit/tree/ref/file bytes) stays immutable and exact while live
      worktree advances to R2; `NativeCandidateReviewLifecycle` reconciles held start via the same
      `startId` with byte-identical `selectionJSON` (exactly one native prompt — idempotent
      reconciliation, never a fresh dispatch) and refuses R2-tree attribution/integration;
  (e) `EX-06`: `restoreRetainedWorkerSessions` recovers healthy retained assignments and on lost
      connection/changed binding holds attached sessions as `state:"held"` (never claimed stop/release);
  (f) `EX-07`: `executionDeploymentSelection` refuses `platform:"win32"` bundle with zero filesystem
      effects; in a spoofed-`win32` child process `openProtected` throws `UNSUPPORTED_PLATFORM` and
      custody/passive prepare refuse with native-unavailable before any filesystem effect.
- `adapters/opencode/tests/dispatch-authority-pin.test.ts` — new AGPL-3.0-only `node:test` suite
  (12 tests) over real loopback service/custody/git where noted:
  (a) `DP-04`/`EX-01`: `receiverCreatePermissions`/`nativeProfilePermissions` deny-all baseline first,
      canonical vocabulary only, `external_directory`/`subagent` denied, four writhelm tools allowed
      from creation, reviewer `edit`/`shell`/`execute` ending denied, non-Linux profile refused;
      `deliverNativeAssignmentContext` installs only `^writhelm-[a-z0-9-]+$` packet entries via
      `instructions.entry.put` (`executionGranted:false`, owner secret never leaks, no redundant
      rewrite); `assignmentContext` transport closed frame refuses `pid`/`startTime`/
      `executableDigest`/`ownerTokenSecret`; lost/refusing service contact (503 → read hold, 403 → no
      channel, unreachable → sanitized hold) grants no new authority;
  (b) `DP-10`: `NativeCredentialRegistry.bind` joins credential/service identity/exact session and
      workspace before persisting session record; refused binding persists nothing;
      non-vacuous single-factor negatives for `statusSession`, `executionGeneration`, SDK directory,
      workspace inside custody root, `workRoot` containing custody root (`requireOutside`) and symlinked
      `workRoot` both when SDK reports physical root and symlink path (each paired with a positive
      control); host restart with new epoch rechecks session/authority without rewriting history;
  (c) `DP-07`/`DP-10`: `NativeCandidateReviewLifecycle` keeps produced/review-pending/review-recorded/
      review-blocked phases distinct with `integrationAllowed:false` and refuses R2 attribution;
      `NativeAutomaticCandidateReview.prepare` refuses basis/candidate mismatch before any retain/send;
  (d) `DP-08`/`EX-02`: `NativeRoleContinuation.recoveryStatus` exposes `dispatch-unknown` with exact
      selector and preserve-claims/do-not-resend actions, `effectsAsserted:false`,
      `permissionsGranted:false`, no prompt text leak; in-harness `servicePanel`/`workPanel` render
      literal `STOPPING` and "not physical completion" without actions; `OrderOpenDelivery` shows token
      once and never re-opens on poll until explicit new request; lost passive receiver
      `session.create` ack reconciles exact retained receiver once with no model wake.
- `.gitignore` — `!` exceptions for the two new test files above.
- This `docs/publication.md` amendment.

Measured parent verification before commit:
- `tsc6` on `src/` and `tests/`: 0 errors.
- Clean `env -i` run of both compiled suites (`--test-concurrency=1`): **22 pass, 0 fail, 0 skipped**.
- Parent mutation probes (`mutation_probe.py`, isolated `/dev/shm` scratch copies, pristine baseline
  verified green first, `baseFail=[]`): **11 single-module mutants `killed-assert`** — `EX-01`
  assurance bypass, `EX-02/04` custody `mode & 0o077` bypass, `DP-04` reviewer write-deny bypass,
  `EX-05/DP-07` candidate-tree binding bypass (killed by BOTH suites), `DP-08` `effectsAsserted:true`,
  `nativeProfilePermissions` `platform !== "linux"` gate bypass, and five `DP-10` `bind` branch mutants
  (`actual.location.directory !== physical`, `physical !== path.resolve(workRoot)`,
  `identity.executionGeneration !== subject.executionGeneration`, `current.nativeSessionId !== sessionID`,
  `this.#custody.requireOutside(physical)`).
- Test-quality defect found and fixed by parent via mutation testing: the original `DP-10` refusal loop
  called `bind("ses_pin_refused", ...)` while `knobs.statusSession` reset to `"ses_pin_worker"`, so every
  iteration refused on `current.nativeSessionId !== sessionID` before reaching its target condition
  (3 single-branch mutants survived). After pairing each negative with a positive control and matching
  `statusSession`, all five `bind` branch mutants are `killed-assert` and baseline is 22/22 green.
  Also note: `EX-07` `platform` gate has two independent checks on the `executionDeploymentSelection`
  path (`nativeProfilePermissions` and `decodeNativeContextPolicy`); removing only one is redundant
  defense-in-depth (survives), while removing BOTH simultaneously kills `EX-07` (`not ok` on EX-07
  test) and the `nativeProfilePermissions` layer alone is killed by `dispatch-authority-pin`.

Honest non-promotion / remaining partial subparts (NOT claimed closed by this commit alone):
- `EX-04`: read-only `0o444` snapshot files on disk and separate writable report/scratch/build output
  directories are not materialized by audited modules (custody `0o600` level pinned only).
- `EX-05`: authorized integration changes from an accepted result — review side pinned `integrationAllowed:false`,
  actual service integration command path outside these modules.
- `EX-06`: quarantine/revocation as confirmed physical shutdown/resource isolation is not implemented;
  only honest `state:"held"` blocking records pinned.
- `EX-07`: positively qualified Windows/macOS native adapters do not exist; only fail-closed refusal
  pinned (held cross-OS qualification gate).
- `DP-04`: replaced-generation full resume/submit refusal through `initialContext`/packet stale-generation
  path outside these modules (generation exactness pinned at binding and review-subject layers).
- `DP-08`: exclusive resource-claim acquisition visibility (`DP-01` service surface) and full
  pause/resume/rebind control flow outside these modules.

All P48–P57 exclusions and held gates remain in force.

## P57 — K2 real-store/knowledge pins: PB-02, PB-03, K-APP-04/05/06, AU-09, WF-08, WF-09 (2026-12-27)

Continuation of P48–P56 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/store/CommandStoreContractPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (6 tests) on the real Git command store:
  (a) three tests for `PB-02` (genesis `store.json` closed manifest identity/formatVersion/sha1/registry
      of namespaces with zero receipts/business paths; wrong operator `storeId` or tampered
      `gitObjectFormat`/deployment binding refuses `StoreProblem.INTEGRITY` without moving ref;
      namespace registry drift refuses `StoreProblem.UNSUPPORTED`);
  (b) three tests for `PB-03` (same `requestKey` for different operations settles two independent
      command identities with separate receipts; changed payload under same identity conflicts with
      `IdentityConflict` and zero published effect; unauthorized command returns `Denied` before
      receipt lookup, unknown operation refuses without state change).
- `backend/server/src/test/kotlin/dev/writhelm/core/app/KnowledgeRealStorePinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (7 tests) on real `MechanismApp` + Git store:
  (a) `K-APP-04`: revision-bound `readClause` returns exact UTF-8/CRLF/no-final-newline bytes across
      restart, and denial never falls back to latest;
  (b) `AU-09`: whole-service export spans every namespace while core-only export stays core with
      byte-identical shared entries;
  (c) four tests for `K-APP-06`/`O7`: settled command publishes body+approval provenance+receipt as
      one whole state (`validatedAt` == pre-H basis, publication == H'); failure before ref update
      leaves old state fenced `Unknown` with publication-in-flight barrier; ambiguous reply after a
      real update reconciles to original receipt without duplicate; lost response after real update
      keeps new state durable but fenced (`Unknown`, reopen fenced).
- `backend/server/src/test/kotlin/dev/writhelm/core/knowledge/KnowledgeWorkflowDispositionPinTest.kt` —
  new AGPL-3.0-only JUnit 5 suite (7 tests):
  (a) four tests for `WF-09`/`K-APP-05` (follow-up `removed` is a declared removal from the new proposal
      and never revokes historical approval; `added` enumerates a new decision point without implicit
      approval; broken correspondence/wrong digests/false `unchanged` refuse `INVALID_REFERENCE` with
      zero state change; `split`/`merge` refuse at wire closed-set and disposition boundaries);
  (b) three tests for `WF-08`/`K-APP-05` (planner `record_assessment` is a claim only and grants no
      approval authority — `approvalTrace` stays `UNAPPROVED_INPUT`; continuity `Y` retains original
      approval provenance and assessing identity; `blocked` consequence yields `BLOCKED_INPUT` scoped
      to the declared reference only, sibling clause trace unchanged).
- This `docs/publication.md` amendment.

Measured parent verification before commit (isolated `K2JVMCompiler` into `/tmp` with `-Xfriend-paths`,
`RunSelectedTests` JUnit launcher in clean `env -i` with `0o700` roots in `/tmp`): 20/20 pass,
0 failed, 0 skipped, 0 aborted. Worker's `suspectedBugs` is empty (all four initial test failures were
fixture/assert bugs — byte-array `assertContentEquals`, Kotlin `>=` lexer spacing, ambiguous
`CommandIdentity` star-import, continuity byte-identity precondition — fixed by worker, re-verified
independently by parent).

Honest non-promotion / held gates explicitly NOT claimed `strong` here:
- `K-APP-06`/`O7` real OS-process crash kill and operator-confirmed `reconcileReadOnlyStartup` remain
  held (in-process `PublicationDriver` fault seams only).
- `K-APP-04`/`O5` corrupt pinned-blob body surgery is not staged in these files (denial branch only).
- `WF-09` split/merge positive explicit-lineage operation is unimplemented in the first slice; only
  refusal is pinned (unimplemented positive subpart stays held, not claimed strong).
- `WF-08` T1 approval-channel impersonation / code-test evidence re-qualification boundary is outside
  the pure workflow unit (harness/auth boundary, held here).
- `PB-02` real `gitObjectFormat=sha256` repository is unimplemented (refusal of non-sha1 format pinned
  via manifest tampering).
- `AU-09` full v2 operational journeys (`replace_grants`/`revoke_credential`/`rotate_credential`) and
  journal-v2 credential-ID provenance rely on existing auth suites, not pinned here.

All P48–P56 exclusions and held gates remain in force (`RecoveryDriver.kt` never committed).

## P56 — Local machine-rule pins: HTTP loopback profile, SYSTEM-GIT hold/stop, stream order, EX-09 (2026-12-27)

Continuation of P48–P55 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/service/HttpAndStopBoundaryExtraPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (4 tests):
  (a) two tests for `authentication-access.md:L298-L310`: `HttpProfile` refuses wildcard `0.0.0.0`/`[::]`,
      non-loopback hosts, `localhost` and path/query/fragment before any bind on a reserved loopback
      port; adapter opens no listener at construction; native engine binds only `127.0.0.1:<ephemeral>`
      and closes via canonical `stop(0, 5000)`/`mcp.close()`;
  (b) two tests for `launch-recovery.md:L71-L90` (`SYSTEM-GIT-COMPAT-001`): `GIT_INCOMPATIBLE`/`GIT_UNAVAILABLE`
      hold with exact problem code and zero effect on owner bytes/inventory; owned stop under hold completes
      <5s, reopens cleanly and preserves honest hold after restart; one-shot observation invalidation on
      executable file identity change with re-observation and read-only repository reuse.
- `backend/server/src/test/kotlin/dev/writhelm/core/codec/SnapshotAndWitnessExtraPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (5 tests):
  (a) two tests for `state-codec.md:L68-82` closing the exact out-of-order gap: every adjacent transposition
      of stream entries after header and header relocation refuse with `CodecProblem.INVALID_GRAPH`;
      unsigned byte order verified on the real ASCII key alphabet (schema grammar admits only ASCII keys,
      non-ASCII divergence is unreachable by construction); positive controls pass;
  (b) three tests for `execution.md:L175-L181` (`EX-09 clarification`) closing the exact missing negative:
      closed schemas of `bind_assignment`/`reserve_assignment`/witness records refuse six OS-process keys
      (`pid` etc.) at payload, envelope and nested-observation levels with `INVALID_SHAPE`; admission bind
      matches only trusted logical execution identity (`INVALID_BINDING` with zero effect, positive control).
- This `docs/publication.md` amendment.

Measured verification before commit (isolated `K2JVMCompiler` into `/tmp` with `-Xfriend-paths`,
`RunSelectedTests` JUnit launcher in clean `env -i` with 0o700 roots in `/tmp`): 9/9 pass, 0 failed,
0 skipped, 0 aborted.

Honest non-promotion note: `state-codec.md:L68-82` additionally requires "capture the source Git commit H
once ... read all core entries from H only" which belongs to the future Git adapter and is NOT implemented
(recorded in CORE-003 status / `gapDescription`). It is therefore NOT claimed `strong` by these pins; its
partial order/unsigned subparts are strengthened only. Store-side `NativeGit` executable is hardwired to
the system default (`/usr/bin/git` on Linux) without an injection seam, so store-side git-incompatibility
hold is not synthetically staged; store bare SHA-1/CAS/fsync subparts rely on existing green store suites.

All P48–P55 exclusions and held gates remain in force.

## P55 — NativeInitialAdapter.controllerAdmission A4 ordinary-birth bug fix and unit pins (2026-12-27)

Continuation of P48–P54 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `adapters/opencode/src/native-initial.ts` — confirmed code bug fix in `controllerAdmission` under
  the unchanged owner-approved A4 goodwill rule (H1-PLANNER-REGISTRATION-001 owner decision 3, commit
  `19f52b40`: automatic client/owner controller chats are born ordinary via plain client-side create
  without pre-start permission set, and nobody mutates their session rights) and session permission
  invariant. The pre-A4 check `before.permissions?.slice(-primaryPermissionRules.length)` unconditionally
  required the legacy session `deny` tail, deterministically throwing `nativeUnavailable` for A4
  ordinary-born controller chats (`before.permissions === undefined`) and cascading through
  `safeAccess`/`nativeReady` into controller context/compaction admission failure. Fix accepts exactly
  two birth shapes — A4 ordinary (`permissions` null/undefined or empty) and legacy pre-A4
  (`primaryPermissionRules` tail) — and refuses any other session permission override (e.g. injected
  `shell: allow` or `edit: allow`). Model/epoch/scope/bound/location/revert/NativeContextPolicy checks
  unchanged.
- `adapters/opencode/tests/native-initial.test.ts` — strengthened the existing tracked unit test
  `controller admission checks current chat/profile without imposing historical native lifecycle or
  metadata holds` to vary `sessionPermissions` explicitly: `undefined` and `[]` admitted via
  `assert.doesNotReject`, legacy `primaryPermissionRules` admitted, appended `shell: allow` tail and
  non-legacy `edit: allow` rules refused via `assert.rejects`; existing `mutations === 0` (zero native
  state mutation) check still asserted.
- This `docs/publication.md` amendment. (`native-initial.test.ts` is already tracked; no new `.gitignore`
  exception needed.)

Measured verification before commit:
- `tsc6` on `src/` and `tests/`: 0 errors. `native-initial.test.js` run: 54 pass, 0 fail, 3 skipped (the 3
  skips are pre-existing `WRITHELM_NATIVE_PERMISSION_REGISTRATION` / `WRITHELM_TEST_POLICY_NARROWING`
  external-service opt-in gates, unchanged from pristine baseline).
- TS mutation probe (`mutation_probe.py`, isolated `/dev/shm` scratch copies, whole 57-test file green on
  pristine baseline first, `baseFail=[]`): mutant forcing `ordinaryBirth = false` → `killed-assert`
  (`killedAssertBy=['native-initial']`); mutant dropping `(!ordinaryBirth && !legacyDenyBirth)` gate →
  `killed-assert` (`survivedIn=[]`).
- Model-free JVM journey `automaticControllerNoTaskContinuationPreservesProgressAcrossColdRestartWithoutPromptReplay`,
  which deterministically failed solo before this fix with `nativeReady !== true` in `context-server`
  (observed in native `opencode.log` `SessionModelRequest.prepare` and `SessionCompaction.compact`),
  passed 1/1 against isolated candidate adapter build carrying this exact change.

All P48–P54 exclusions and held gates remain in force.

## P54 — H1-06/EV-09 native reviewer principal-exclusion bug fix and K6 contract pins (2026-12-27)

Continuation of P48–P53 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/main/kotlin/dev/writhelm/core/work/WorkReduction.kt`,
  `backend/server/src/main/kotlin/dev/writhelm/core/work/WorkVerification.kt` and
  `backend/server/src/main/kotlin/dev/writhelm/core/work/WorkState.kt` — confirmed code bug fix under
  the unchanged contracts H1-06 («no ... original producer or merely renamed role/session may
  independently verify») and EV-09 («renaming a role/session ... is not independence»), and matching
  the already-implemented `nonAuthorCandidate` (ExecutionDescriptors.kt) and mechanical checks:
  native reviewer paths compared only `executionId`, admitting a reviewer sharing the result
  producer's `principalId` under a fresh session/execution. Added native `principalId` exclusion at:
  `bind` reducer (`INVALID_BINDING`, in frozen `bind_assignment` vocabulary), `submit_verification_report`
  reducer (`INVALID_SUBJECT`), `acceptanceChecks` (`report.reviewer.principalId !in authors`, where
  `authors` for native results is `setOf(producer.principalId)`), and `WVerificationReportsPayload`
  graph audit on restore. No schema, wire format or contract text changed.
- `backend/server/src/test/kotlin/dev/writhelm/core/work/AuthorExclusionContractPinTest.kt` — K6 pin
  suite extended from 4 to 7 tests (H1-06): candidate/gate/inherited-gate exclusion by principalId and
  executionId, reserve execution exclusion, positive independent reviewer journey through real
  reserve→bind→start→observe→report and restore, plus 3 new principalId tests (bind domain refusal with
  unchanged H and independent-principal control; submit_verification_report domain refusal on an
  isolated derived state with unchanged H; restore graph audit refusal on a consistently forged
  binding+assignment+report graph while the honest graph restores cleanly).
- `backend/server/src/test/kotlin/dev/writhelm/core/store/CanonicalJournalContractPinTest.kt` — K6
  pin suite (3 tests) over real `GitCommandStore` and read-only `/usr/bin/git` pinning WS-01, EV-07 and
  H1-01 store boundaries: commit C with exactly one parent H carrying record and receipt together
  (journalVersion=3, validatedAt=H), byte-identical superseded H, settled replay adding no commit
  (`commandReplayed=true`), linear first-parent append, frozen canonical path prefixes (no DB/dump/
  export/transcript artifacts), frozen reference/body key shapes, and real `ServiceHeartbeat` outside
  store root that never moves the head.
- This `docs/publication.md` amendment.

Measured verification before commit:
- RED on unmodified `src/main`: the 3 new principalId tests failed because no exception was thrown
  (`bind` bound, `submit_report` persisted report, `restore` accepted forged graph; 4 pre-existing
  tests passed, 0 skipped). After the fix: 7/7 pass and all related regression classes
  (`ReviewGateLineageTest`, `ReviewerHandoffRemediationTest`, `TaskStagesTest`,
  `WorkTransitionContractTest`) pass — 41/41 total, 0 skipped.
- 3 shadow-classpath mutants disabling one layer at a time (bind principalId bypass while report/graph
  checks stay active; report reducer principalId bypass while bind/graph stay active; report graph
  principalId bypass while both reducers stay active) were all measured `killed-behavioral` (3/3).
- `CanonicalJournalContractPinTest`: 3/3 pass, 0 skipped (combined K6 run 7/7 before principalId
  extension, 10/10 counting final suites: 7 AuthorExclusion + 3 CanonicalJournal verified).

All P48–P53 exclusions and held gates remain in force (`RecoveryDriver.kt`, `.private/**`, `build/**`
excluded; native principal gap at `reserve` remains schema-bound to executionId by WExecutionIntent
and is enforced at bind/report/acceptance/restore).

## P53 — Project-preparation, H1 surface/packet, TASK-02 custody and API-06 pins (2026-12-27)

Continuation of P48–P52 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `adapters/opencode/tests/project-preparation-pin.test.ts` — new AGPL-3.0-only `node:test` suite
  (5 tests) pinning PP-01 preparation profile observation, PP-03 executor/reviewer role restriction
  separation on a shared canonical profile via last-match-wins effective permission evaluation
  (self-tested helper) and create-time purity (input payload unmutated), and PP-08 Git/non-Git project
  preparation refusals/controls.
- `adapters/opencode/tests/h1-surface-and-packet-pin.test.ts` — new AGPL-3.0-only suite (4 tests)
  pinning H1-11 (planner completion ends in explicit owner launch-order question; native hook surface
  is prompt/context/tool/model, never Goal UI), H1-02 assignment-context delivery installs only exact
  service packet entries and grants no execution, H1-03 complete fixed service packet (no summary or
  partial install), H1-01 TS plugin entry with closed work catalogue and no owner-decision primitive.
- `adapters/opencode/tests/owner-order-custody-and-presenter-pin.test.ts` — new AGPL-3.0-only suite
  (6 tests) pinning TASK-02 owner-selected launch order on real `LinuxNativeCustody` (list order never
  becomes dependency; invalid graphs leave no custody rows) and API-06 exact review bundle read /
  `resolve_approval` changes-required nonblank comments / dismiss leaves pending.
- Matching `!` entries in `.gitignore` and this `docs/publication.md` amendment.

Measured verification before commit (parent independent re-run after worker closed-loop):
- `tsc6` on `src/` and all 3 files: 0 errors.
- Isolated `node --test` run (`env -i`, 0o700 roots in `/tmp`): 15 pass, 0 fail, 0 skipped.
- `partialSubPartsRemaining` in `T4.json` records held parts honestly (Desktop presenter
  OC-CHECK-UI-001, live LLM/native host non-use, H1-01 TS-only scope); none claimed by this commit.

All P48–P52 exclusions and held gates remain in force.

## P52 — Retrospective (canonical and mechanical) and EX-03 diff-scope boundary pins (2026-12-27)

Continuation of P48–P51 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/work/RetrospectiveContractPinTest.kt` and
  `RetrospectiveMechanicalPinTest.kt` — new AGPL-3.0-only JUnit 5 suites (15 tests total) pinning
  the mechanically implemented parts of RT-01, RT-02, RT-04, RT-06, RT-07, RT-08 and CT-04 on both
  the canonical `record_retrospective` reducer/admission/handoff-hook path and the model3
  `record_mechanical_retrospective` reducer path: closed field/outcome/observation coupling,
  observation/evidence source membership, normative-decision membership in `approvedDecisions`,
  task/assignment binding, duplicate identity refusal, immutability of existing records and
  handoff gating. Semantic SOP-diagnosis categories (`RT-03`), SOP proposal body content and
  counterexample evaluation (`RT-05`) and norm retirement/lifecycle content are explicitly
  recorded in the manifest as NOT mechanically implemented and are NOT given fake tests.
- `backend/server/src/test/kotlin/dev/writhelm/core/work/DiffReviewScopeBoundaryPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (5 tests) pinning the machine boundary of EX-03: `submit_result`
  accepts a diff containing files outside declared plan filenames while preserving full lossless
  artifact bytes; substituted tree-OID, `repositoryId` or diff digest refuse with exact
  `INVALID_SUBJECT` and unchanged state; substituted attachment digest refuses with
  `DIGEST_MISMATCH`; repo-editable reason text and unauthorized work grants give no authority;
  unknown permission/role fields refuse at codec admission.
- This `docs/publication.md` amendment.

Measured verification before commit (isolated `K2JVMCompiler` into `/tmp` with `-Xfriend-paths`,
repository `build/` untouched; `RunSelectedTests` JUnit launcher in clean `env -i`):
- Retrospective suites: 15/15 pass, 0 failed, 0 skipped, 0 aborted.
- Diff-scope boundary suite: 5/5 pass, 0 failed, 0 skipped, 0 aborted.

All P48–P51 exclusions and held gates remain in force.

## P51 — Independent state/record/command codec and work-authority closed-set pins (2026-12-27)

Continuation of P48–P50 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `backend/server/src/test/kotlin/dev/writhelm/core/codec/StateCodecIndependentPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (10 tests) pinning CD-01 closed `kind` / extra-field refusal, CD-03
  unsigned UTF-8 byte ordering (literal indices and byte positions, independent of signed compare),
  CD-04 literal field sets of 12 record families and renamed-field refusal, CD-06 literal command
  field sets, absence of actor/actorId/caller fields and independent SHA-256 fingerprint recomputation,
  CD-07 all 8 `CodecProblem` categories on concrete negatives with no secret/body echo.
- `backend/server/src/test/kotlin/dev/writhelm/core/auth2/WorkAuthorityClosedSetPinTest.kt` — new
  AGPL-3.0-only JUnit 5 suite (4 tests) pinning WA-01 exact 4-permission closed set, closed wire
  decoding of `permissions` and `work-grants`, and byte-identical state on refused
  `replace_work_grants` carrying an unknown permission.
- This `docs/publication.md` amendment.

Measured verification before commit (isolated compilation into `/tmp` via `K2JVMCompiler` with
`-Xfriend-paths`, repository `build/` untouched; `RunSelectedTests` JUnit launcher in clean `env -i`):
- 14/14 tests pass, 0 failed, 0 skipped, 0 aborted.
- 5 adversarial shadow-classpath mutants (`M-CD01-unknown-kind`, `M-CD03-signed-compare`,
  `M-CD04-encoder-field-rename`, `M-CD06-symmetric-rename`, `M-WA01-permission-fallback`) compiled
  cleanly, had green same-copy baselines, and were all measured `killed-behavioral` (5/5).
- Held remainder explicitly recorded in `.private` manifest (not claimed strong by this pin alone):
  CD-07 store-layer affected-write instrumentation and imported-namespace approval trace variant.

All P48–P50 exclusions and held gates remain in force.

## P50 — Execution, credential and storage boundary pins killing all remaining surviving TS mutants (2026-12-27)

Continuation of P48/P49 under the owner's instruction «Коммить и доводи покрытие контрактов до
полного» and scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY, NO push).
This amendment admits explicit staging and local commit of exactly these paths:

- `adapters/opencode/tests/project-check-runtime-pin.test.ts` — new AGPL-3.0-only suite (2 tests)
  pinning PP-05 group-writable executable refusal before shell dispatch (with unchanged sha256
  and 0755 positive control) and real `env -i` command construction / parent canary scrubbing.
- `adapters/opencode/tests/credential-storage-pin.test.ts` — new AGPL-3.0-only suite (8 tests)
  pinning AU-03 canonical base64url secret decode/re-encode equality (non-canonical pad bits,
  padding, whitespace, length, cross-store) and positive verifier digest, SETUP-03 absence of
  browser localStorage/sessionStorage and clean mode 0600/0700 storage outside project root,
  and SETUP-06/PB-09 explicit `UNSUPPORTED_PLATFORM` refusal with zero file creation on stubbed
  win32/darwin (fail-closed branch only; real Windows/macOS qualification remains held).
- Matching `!` entries in `.gitignore` and this `docs/publication.md` amendment.

Measured verification before commit:
- `tsc6` compile of both files and `src/`: 0 errors; isolated `node --test` runs: 2/2 pass and 8/8
  pass, 0 skipped.
- Mutation probe (`mutation_probe.py`, isolated scratch copies, whole new suites verified green on
  pristine baseline first): `AU-03` secret predicate mutant, `PP-05` pin `0o022` mutant and `PP-05`
  missing `-i` mutant are all measured `killed-assert` (`survivedIn=[]`, `baseFail=[]`).
- Together with P49, all six surviving/unconfirmed TS mutants from the contract-test audit are
  now measured `killed-assert`. Redundant-neighbor mutants excluded by the audit remain unchanged.

All P48 exclusions and held gates remain in force (`RecoveryDriver.kt`, `.private/**`, `build/**`,
`dist/**` excluded; no push; contracts and held gates not weakened).

## P49 — Wave 1 of verified contract-coverage pins and journey fixture repairs (2026-12-27)

Continuation of P48 under the owner's unchanged instruction «Коммить и доводи покрытие контрактов
до полного» with scope rule «Реализованное — до strong, held не ослаблять» (local commits ONLY,
NO push). This amendment admits explicit staging and local commit of exactly these paths:

- `adapters/opencode/tests/approval-service-client.ts` — updated the GUI `setup`/`main` mock
  contexts to current `Plugin` SDK contract (added required P2 `storage`/`serverEndpoints`/`log`
  fields and settled `planner` state for the already-enrolled planner session; updated item comment
  placeholder literal and exact 3-heading literal assertion to current `src/panel.ts` markup).
  No canonical approval/resolution/authority/revocation assertion was weakened.
  Verified by execution: `LocalH1SetupTest#realServiceExactApprovalPanelJourneyWithoutModels`
  passes 1/1 (all 6 end-to-end model-free service/HTTP/GUI journeys PASS).
- `adapters/opencode/tests/integration-client.ts` — updated stale UI text expectations in
  `NativeControllerJourneyTest` driver: verifies both default exact-language presentation and
  exact source body after clicking «Оригинал» (preserving BOM/CRLF), and verifies the honest
  pending/reconcile surface (`Проверить отправку решения`) on a lost post-publication response
  instead of a non-existent "исходная команда сохранена" message. Existing custody/replay/rotation/
  token-isolation assertions unchanged. Verified by execution: `NativeControllerJourneyTest`
  passes 1/1 (java exit 0).
- `adapters/opencode/tests/context-authority-and-budget-pin.test.ts` — new AGPL-3.0-only
  `node:test` suite (6 tests) pinning CT-10 binding workRoot/scope/controllerSessionID checks and
  CT-02/CT-07 byte-envelope/compaction-reserve boundaries. Verified: 6/6 pass on pristine; all 3
  previously-surviving CT-10 mutants measured `killed-assert` via `mutation_probe.py`.
- `.gitignore` entry `!/adapters/opencode/tests/context-authority-and-budget-pin.test.ts` and this
  `docs/publication.md` amendment.

All P48 exclusions remain in force (`RecoveryDriver.kt`, `.private/**`, `build/**`, `dist/**`
excluded; `OCQ-*` / `RUN-01/03/06` / Win-macOS held gates unchanged). Further coverage pins will be
admitted by subsequent exact-path amendments.

## P48 — Owner-requested checkpoint and contract-coverage test strengthening (2026-12-27)

The owner explicitly instructed «Коммить и доводи покрытие контрактов до полного» on 2026-12-27,
and chose the scope rule «Реализованное — до strong, held не ослаблять»: implemented contract
behavior is pinned to strong test coverage, local implementation defects found along the way are
fixed to satisfy the unchanged contracts, and contract clauses or held gates are NOT weakened or
rewritten to manufacture green tests. Unimplemented mechanisms and physically unavailable
platform/host qualifications remain explicitly held, with fail-closed refusal tests where
required by the unchanged contract.

This admits local commit(s) ONLY (NO push, no private export) of:
- accumulated tracked source/test modifications in `adapters/opencode/src` and
  `adapters/opencode/tests` (G1 shared execution baseURL validation, G2 project-check node/npm
  toolchain, owner-order reopen delivery, delegate worker hot-swap and related tests);
- these exact additional Writhelm-owned AGPL-3.0-only source and synthetic test paths:
  - `adapters/opencode/src/execution-base-url.ts`
  - `adapters/opencode/src/order-open-delivery.ts`
  - `adapters/opencode/tests/execution-base-url.test.ts`
  - `adapters/opencode/tests/owner-clean-gui.test.ts`
  - `adapters/opencode/tests/project-check-toolchain.test.ts`
  - `adapters/opencode/tests/registered-worker-hotswap.test.ts`
  (`project-check-toolchain.test.ts` was made host-portable before publication: portable npm/node
  toolchain discovery without personal absolute paths, clean skip when no npm toolchain is
  present, self-created deterministic broken `bin/npm` and group-writable fixture copies);
- subsequent contract-coverage tests added under this task, admitted only by exact paths recorded
  in follow-up amendments to this section and explicit `.gitignore` entries (for `backend/server`
  test sources, covered by P44's tracked source-tree rule, explicit file staging is used; new
  adapter `.ts` tests additionally require `!` lines in `.gitignore`).

Explicit exclusions and limits:
- `backend/server/src/test/kotlin/dev/writhelm/service/RecoveryDriver.kt` is NOT admitted: its own
  header records owner decision «А+» (2026-12-24) that this one-time operator driver is never
  committed. It stays untracked and untouched.
- `.private/**` (including audit outputs, baseline logs, private tasks/evidence), compiled bundles
  (`adapters/opencode/build/**`, `adapters/opencode/dist/**`, `backend/server/build/**`),
  credentials, stand state, toolchains and caches remain excluded.
- Stage explicit file paths only, inspect the complete staged diff, scan for personal absolute
  paths/usernames/secrets/session data, preserve SPDX AGPL-3.0-only notices, and run green
  regression checks before each commit. No platform qualification or held gate closure is
  claimed by committing tests.

## P47 — Owner-authorized IMPORT-001 local implementation checkpoint (renumbered from feature-branch P45 at the import merge)

The owner explicitly approved the exact additional source/generated-protocol/native-helper
and synthetic-test paths enumerated in `docs/tasks/IMPORT-001.md`, checkpoint 13,
“Proposed publication paths”, and the corresponding explicit `.gitignore` entries.
Related changes to previously allowed files may be included in this local checkpoint.
This is not approval of private source corpora, credentials, session/history records,
installed state, dependencies, toolchains, build outputs or retained local evidence.
No push, completed IMPORT-001, staged-execution readiness, independent review or
cross-platform/installed qualification is implied. Stage explicit files and inspect
the complete staged diff. Keep remaining implementation and acceptance work open.

## P46 — Owner-requested import design task checkpoint (renumbered from feature-branch P44 at the import merge)

The owner explicitly requested a local commit of `docs/tasks/IMPORT-001.md`.
This scoped decision admits that exact path and its `.gitignore` exception as a
Writhelm-owned AGPL-3.0-only design preparation record: product decisions, current-code
references and outstanding design questions. It is not a transcript, imported SOP,
private evidence or another project's content. The external procedure is referenced
only by name/relative document path; no personal filesystem paths or source text are included.
No implementation approval, completed task schema, independent verification or push is implied.
Stage only this task, `.gitignore` and this policy amendment, and inspect the full staged diff.
## P45 — Owner-requested current-state checkpoint and push

The owner's 2026-12-07 instruction ("commit the current state, and push") authorizes a local
checkpoint of all accumulated tracked modifications and a push to origin. This lands the
work-in-progress across open task lines: the service-supervisor locking/atomic-publication redesign
(LinuxServiceResourceGuard.withLock in AutomaticClientService), the WVerificationPlans review-gate
lineage field, contract-verification coverage and composed inputs, lifecycle audit/recovery journey
coverage, split-host preparation facts, adapter source updates and AGENTS.md workflow contract
updates. The complete diff (9889 lines, 116 files) was inspected and scanned for private material
(absolute paths, usernames, hostnames, private workspace references, credentials): clean. Private
task docs, evidence and workspaces remain excluded by the repo-root default-deny. This closes the
two known standalone-compile couplings held open by P44.

## P44 — Owner decision: backend/server becomes a normal tracked source tree

The owner's 2026-12-07 instruction ("commit backend/server normally, cleaning .gitignore of these
exceptions and of the directory ignore itself; this dates from the TaskOrchestrator-fork era")
retires the per-file publication whitelist for backend/server. The `/backend/server/**` ignore and
all `!`-exception lines for backend/server paths are removed from .gitignore; the directory is now
un-ignored as a whole, and only build artifacts (`backend/server/build/`, `backend/server/.gradle/`,
`backend/server/.kotlin/`) remain untracked. This checkpoint publishes the 25 previously unlisted
source/test files under backend/server/src that the whitelist never covered (journey and lifecycle
test infrastructure, contract-verification and service-supervisor sources, review-gate lineage).
The repo-root default-deny and the docs/tasks restrictions are unchanged; no push, private
task/evidence export or session history is authorized. Stage explicit files, inspect the complete
staged diff, and preserve upstream license notices.

## P43 — Owner-requested fresh-chat polling fix checkpoint

The owner's follow-up commit instruction authorizes a local checkpoint of the fresh-chat idle
approval polling and atomic initial owner-client file publication fix, with its synthetic and
connected model-free regression tests. All changed paths were previously allowed. No push, private
task/evidence/session export, or full H1/cross-platform acceptance is authorized. Stage explicit
source/test paths and inspect the complete staged diff; preserve original notices.

## P42 — Owner-requested preparation/lifecycle/error-handling source checkpoint

The owner's 2026-11-20 instruction to commit the current state authorizes a local checkpoint of
project preparation, logical lifecycle without OS-process identity, model4 reference validation and
explicit approval-preparation errors. It does not authorize push or claim that the newly reported
fresh-project UNAVAILABLE notification is fixed. Previously allowed source/test/contract paths remain
in scope. These exact additional Writhelm-owned AGPL-3.0-only paths are authorized:

```text
adapters/opencode/generate-project-preparation-contracts.mjs
adapters/opencode/src/project-preparation.ts
adapters/opencode/src/project-check-preparation.ts
adapters/opencode/src/project-check-executable.ts
adapters/opencode/tests/project-preparation-client.ts
adapters/opencode/tests/project-preparation.test.ts
backend/server/src/test/kotlin/dev/writhelm/core/app/DispatchReferenceAdmissionTest.kt
docs/contracts/project-preparation.md
```

Stage explicit files and inspect the complete staged diff. Private tasks, application requirements,
session/history records, screenshots, credentials, installed state, toolchains/dependencies, local
operational scripts and retained evidence remain excluded. Preserve upstream license notices.

## P41 — Owner-requested review-panel checkpoint and push

The owner's 2026-11-20 commit and subsequent push instructions authorize the accumulated
fresh-review preparation, separate feedback/draft eligibility and mandatory exact user-language
display source checkpoint. The owner reports the panel acceptable for an initial iteration.
This is bounded usability feedback, not full H1, independent, production or cross-platform
acceptance. Subsequent environment/base/profile/project-check launch blockers remain unresolved.

Previously allowed source/test/contract paths remain in scope. These exact additional paths are
Writhelm-owned AGPL-3.0-only implementation and synthetic tests:

```text
adapters/opencode/src/review-display.ts
adapters/opencode/src/review-display-custody.ts
adapters/opencode/tests/review-display.test.ts
```

Only source, generated structural projections, synthetic tests and public contracts/documentation
are authorized. No application clauses, canonical owner decisions, private tasks, chat/session
records, screenshots, credentials, stand/dependency/toolchain state or retained local evidence.
Stage explicit files, inspect the complete staged diff, and retain upstream license notices.

## P40 — Owner-requested local implementation checkpoint

The owner's 2026-11-19 instruction to commit the current state authorizes a local source checkpoint
of the accumulated localized review/delivery, typed review submission, explicit diagnostic-contract
release and system-Git compatibility changes. It does not authorize push, publication of private
project/task/session/stand data, or UI usability/production acceptance. The owner has reported a new
fresh-project failure: oversized decision points, unresponsive context-menu objections and an
unhelpful detached rationale/scope section. This checkpoint preserves that incomplete state; it is
not a claim that those defects are fixed.

Previously allowed implementation/test/contract/build paths remain in scope. These exact additional
paths are Writhelm-owned AGPL-3.0-only source, generation tooling and synthetic tests:

```text
adapters/opencode/generate-review-submission-schemas.mjs
adapters/opencode/src/contract-release.ts
adapters/opencode/src/linux-system-git.ts
adapters/opencode/tests/contract-release.test.ts
adapters/opencode/tests/linux-system-git.test.ts
adapters/opencode/tests/model-knowledge.test.ts
backend/server/src/main/kotlin/dev/writhelm/core/codec/ReviewSubmission.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/LinuxSystemGit.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/ReviewSubmissionTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/SystemGitCompatibilityTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/ReviewPresentationTest.kt
backend/server/src/test/kotlin/dev/writhelm/service/SystemGitLegacyProfileTest.kt
backend/server/src/test/kotlin/dev/writhelm/service/SystemGitLifecycleTest.kt
```

Use explicit file staging and inspect the complete staged diff, including generated descriptions.
Private tasks/plans, actual application clauses, retained evidence, installation state, credentials,
dependencies/toolchains and build outputs remain excluded. Preserve upstream notices.

## P39 — Owner-requested source checkpoint and push

The owner's 2026-11-18 push instruction authorizes this scoped public checkpoint of the accumulated
native review, exact drafts/re-review, typed model protocol and controller-delivery source changes.
It does not publish private tasks/reports, actual application contracts, installation state, chat
history, screenshots, credentials, build outputs or toolchain/dependency copies. It is not release,
full H1, cross-platform or completed localization acceptance.

In addition to changes under previously allowed source/test/contract/build paths, the exact new
paths below are Writhelm-owned AGPL-3.0-only implementation, generated structural descriptions and
synthetic tests. The portable work protocol resource is a reference-closed structural projection of
Writhelm's own retained schema definitions with source digests and two explicit closed-field omission
corrections, not an export of a private application, dataset, model conversation or environment.
Generators are source-owned build tooling; ordinary builds require no private readiness workspace.
No third-party implementation or license notice is removed.

```text
adapters/opencode/generate-model-contracts.mjs
adapters/opencode/import-work-contracts.mjs
adapters/opencode/src/approval-delivery.ts
adapters/opencode/src/automatic-approval.ts
adapters/opencode/src/generated/model-knowledge.ts
adapters/opencode/src/generated/model-work.ts
adapters/opencode/src/knowledge-preparation.ts
adapters/opencode/src/model-contracts.ts
adapters/opencode/src/model-knowledge.ts
adapters/opencode/src/model-read-knowledge.ts
adapters/opencode/src/model-read.ts
adapters/opencode/src/model-work.ts
adapters/opencode/src/native-launch-admission.ts
adapters/opencode/src/native-owner-order.ts
adapters/opencode/src/native-planner-progress.ts
adapters/opencode/src/native-planner-wait.ts
adapters/opencode/src/native-role-continuation.ts
adapters/opencode/src/owner-order-panel.ts
adapters/opencode/src/read-families.ts
adapters/opencode/src/review-drafts.ts
adapters/opencode/tests/approval-service-client.ts
adapters/opencode/tests/automatic-approval.test.ts
adapters/opencode/tests/gui-approval-delivery.test.ts
adapters/opencode/tests/gui-owner-order.test.ts
adapters/opencode/tests/model-contracts.test.ts
adapters/opencode/tests/model-read.test.ts
adapters/opencode/tests/model-work.test.ts
adapters/opencode/tests/native-launch-admission.test.ts
adapters/opencode/tests/native-owner-order.test.ts
adapters/opencode/tests/native-planner-progress.test.ts
adapters/opencode/tests/native-role-continuation.test.ts
adapters/opencode/tests/review-drafts.test.ts
backend/server/src/main/kotlin/dev/writhelm/core/codec/KnowledgeProtocol.kt
backend/server/src/main/kotlin/dev/writhelm/core/codec/WorkProtocol.kt
backend/server/src/main/resources/writhelm/model-work-v1.json
backend/server/src/test/kotlin/dev/writhelm/core/codec/KnowledgeProtocolTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/ReasonedRejectionTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/WorkProtocolParityTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/WorkProtocolTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/ReviewFollowupTest.kt
```

English-source/user-language presentation is an owner-approved requirement, not implemented in
this checkpoint. Source records distinguish that open work from tested typed preparation and the
current panel. Use explicit staging and inspect the full staged diff, including generated content,
before commit/push. All private delegation tasks/reports and installed verification evidence remain
excluded. This scope does not authorize publication of future worker output or arbitrary new paths.

## P38 — H1 composition and EX-09 local source checkpoint

The owner's 2026-11-16 commit instruction after the EX-09 implementation authorizes this local
checkpoint and its accumulated H1 source dependencies. It does not authorize push, live inference,
operational integration, or acceptance of the complete H1 journey.

The exact additional paths below are newly authored Writhelm AGPL-3.0-only implementation,
synthetic tests and model-free test drivers. They provide ordinary-client lifecycle, exact candidate
checks/review plumbing and phase-specific runtime admission. They are not private project exports,
installed profiles, session transcripts, credentials, runtime records or test-run evidence.
Test helpers construct disposable synthetic projects; no real instance content is included.
Preserve dependency/license notices and review the complete staged diff before committing.

```text
adapters/opencode/src/native-automatic-review.ts
adapters/opencode/src/native-candidate-activation.ts
adapters/opencode/src/native-candidate-review.ts
adapters/opencode/src/native-plan-activation.ts
adapters/opencode/src/native-project-checks.ts
adapters/opencode/src/native-session-creation.ts
adapters/opencode/src/primary-rpc.ts
adapters/opencode/src/primary-tui.ts
adapters/opencode/tests/candidate-review-composition-client.ts
adapters/opencode/tests/candidate-review-preparation-client.ts
adapters/opencode/tests/candidate-review-receipts-client.ts
adapters/opencode/tests/enrolled-candidate-activation-client.ts
adapters/opencode/tests/native-candidate-activation.test.ts
adapters/opencode/tests/native-candidate-review.test.ts
adapters/opencode/tests/native-plan-activation.test.ts
adapters/opencode/tests/native-project-checks.test.ts
adapters/opencode/tests/native-session-creation.test.ts
backend/server/src/main/kotlin/dev/writhelm/core/app/AutomaticCandidateReviewPlan.kt
backend/server/src/main/kotlin/dev/writhelm/core/app/CandidateReviewTicket.kt
backend/server/src/main/kotlin/dev/writhelm/core/app/RuntimeQualification.kt
backend/server/src/main/kotlin/dev/writhelm/service/AutomaticClientService.kt
backend/server/src/main/kotlin/dev/writhelm/service/AutomaticPassiveDeployment.kt
backend/server/src/main/kotlin/dev/writhelm/service/AutomaticProjectCheckDeployment.kt
backend/server/src/main/kotlin/dev/writhelm/service/NativeCandidateReviewInputFacts.kt
backend/server/src/main/kotlin/dev/writhelm/service/NativeCandidateReviewReceipts.kt
backend/server/src/main/kotlin/dev/writhelm/service/NativeCheckpointPreparation.kt
backend/server/src/main/kotlin/dev/writhelm/service/NativeRuntimeEnvironment.kt
backend/server/src/main/kotlin/dev/writhelm/service/ServiceCandidateReviewTickets.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/AutomaticPassiveDeploymentTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/AutomaticProjectCheckDeploymentTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/CandidateReviewServiceJourney.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/CandidateReviewTicketTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/InstalledCompositionHarness.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/NativeCheckpointPreparationTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/NativeRuntimeEnvironmentTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/ReviewerKnowledgeInputsTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/RuntimeQualificationTest.kt
backend/server/src/test/resources/h1/automatic-ui-client.py
backend/server/src/test/resources/h1/parallel-ui-client.py
```

Previously allowed H1 source, tests, build configuration, README/status and the owner-approved
chat-bound planner/EX-09 contract amendments are part of the same reviewed checkpoint. The local
canonical task, private evidence, build outputs, installation profiles and instance stores remain
excluded. Tracking these sources is not operational acceptance or a claim of other-OS support.

## Default deny

Repository publication is an explicit allowlist, not a copy or synchronization of existing projects.
Permission to inspect or use material locally does not imply permission to publish it.

Initial publication manifest:

```text
.gitignore
README.md
AGENTS.md
LICENSE
docs/architecture.md
docs/publication.md
docs/roadmap.md
```

These documents are newly prepared public project descriptions and generic architecture/process rules.
No implementation, evaluation archive, private project export or historical session material is included.
The manifest also includes the unmodified GNU AGPLv3 license text from the Free Software Foundation.

## Never import by default

- Other projects' source, requirements, designs, examples, datasets or proprietary terminology.
- Chat/session transcripts, checkpoints, task histories, local reports, logs or temporary workspaces.
- Personal filesystem paths, machine identities, credentials, configuration exports or account metadata.
- Real fixtures, screenshots, attachments, generated artifacts, databases, embeddings or backups.
- Skills and prompts copied from another workspace without explicit review and approval.

Architecture, skills, SOPs and implementation can be added only through a scoped publication decision:
identify exact files, provenance, sanitization, rights/license and intended public purpose. Derived
examples must be genuinely synthetic, not renamed versions of confidential data.

## Before each push

1. Check the exact tracked file list against the approved publication manifest.
2. Inspect the complete staged diff and any new history, not just the working tree.
3. Check for private identifiers, local paths, secrets, embedded artifacts and external content rights.
4. Stage named files only; do not force-add ignored files to bypass the boundary.
5. Publish only reviewed material. Automated checks help but do not prove the absence of private content.

The root ignore rules reinforce this allowlist but are not a security boundary: tracked files remain
tracked, force-add can bypass ignores, and later changes still require review. No local evidence
archive or private checkout is ever configured as the public repository's source directory.

## Standalone backend build launcher

The owner authorized the standalone backend layout and relocation of its standard Gradle launcher
on 2026-11-16. The following exact paths extend the local tracking manifest; no push is authorized:

```text
backend/server/gradlew
backend/server/gradlew.bat
backend/server/gradle/wrapper/gradle-wrapper.jar
backend/server/gradle/wrapper/gradle-wrapper.properties
```

Preserve the standard launcher license notices. The wrapper JAR SHA-256 is
`91a239400bb638f36a1795d8fdf7939d532cdc7d794d1119b7261aac158b1e60`;
its properties select Gradle 8.11.1. Build artifacts, caches and local reference projects remain
outside the publication manifest. Third-party source requires its own scoped provenance/license
review before future reuse; no broad source import is authorized.

## Specification/contract/task scope P2 — local tracking and commit authorized

Status: the owner authorized committing the completed work on 2026-11-03. The exact paths below
are approved for local tracking/commit after content/diff review; `.gitignore` reflects this scope.
This does not ratify every surrounding draft requirement/design or authorize a public push. Raw
scratch evidence, sessions, prototypes and generated outputs remain excluded. Publication to the
remote still needs an explicit push instruction and the normal boundary review.

```text
docs/specification.md
docs/acceptance.md
docs/workflow.md
docs/tasks/SPEC-001.md
docs/contracts/accepted-knowledge.md
docs/tasks/DESIGN-001.md
docs/design/foundation.md
docs/tasks/DESIGN-002.md
docs/design/knowledge-model.md
docs/tasks/DESIGN-003.md
docs/design/publication-recovery.md
docs/design/git-state.md
docs/tasks/DESIGN-004.md
docs/design/first-slice.md
docs/tasks/DESIGN-005.md
docs/design/approval-interface.md
docs/contracts/knowledge-content.md
docs/tasks/CORE-001.md
docs/contracts/knowledge-workflow.md
docs/tasks/CORE-002.md
```

Purpose: freshly authored public product requirements, synthetic acceptance scenarios, the temporary
self-application procedure, canonical preparation/design tasks, an initial contract and a
public-source-grounded foundation comparison, own-core knowledge representation and publication /
recovery designs, the bounded first-slice record/authority/verification design, and the structured
approval completeness/capability design. Synthetic scratch prototypes and raw local harness evidence
are excluded from this proposed publication scope.

## Own-core source scope P3 — local tracking and commit authorized

Status: the owner's 2026-11-03 commit instruction authorizes local tracking/commit of the exact
completed own-core paths below, not a public push or independent implementation acceptance. This is newly authored
Writhelm AGPL-3.0-only code, not an export of private project code.
Track only the named source/build files after full review; keep
build artifacts, caches, evidence and unlisted future files ignored. No force-add or broad source export.

Exact proposed source/build paths:

```text
backend/server/settings.gradle.kts
backend/server/build.gradle.kts
backend/server/gradle.properties
backend/server/src/main/kotlin/dev/writhelm/core/knowledge/Content.kt
backend/server/src/main/kotlin/dev/writhelm/core/knowledge/StructureIndex.kt
backend/server/src/main/kotlin/dev/writhelm/core/knowledge/References.kt
backend/server/src/main/kotlin/dev/writhelm/core/knowledge/DocumentRevision.kt
backend/server/src/main/kotlin/dev/writhelm/core/knowledge/RevisionCatalog.kt
backend/server/src/main/kotlin/dev/writhelm/core/workflow/WorkflowRecords.kt
backend/server/src/main/kotlin/dev/writhelm/core/workflow/ReviewPacket.kt
backend/server/src/main/kotlin/dev/writhelm/core/workflow/ApprovalWorkflow.kt
backend/server/src/test/kotlin/dev/writhelm/core/knowledge/ContentTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/knowledge/StructureTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/knowledge/RevisionCatalogTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/WorkflowFixture.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/ApprovalWorkflowTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/ContinuityManifestTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/workflow/WorkflowRecordsTest.kt
```

The independent small build reuses the already qualified wrapper/cache as development tooling;
no external implementation or fixture is copied into the core. Dependency versions/tooling are
public inputs, not permission to distribute dependencies without notice review. Exclude build/JAR
outputs, Gradle/Kotlin caches, local test reports, machine paths, raw evidence and prototype artifacts.
Inspect the exact source diff/provenance and the complete staged diff before committing. Future new
paths need another scoped tracking/publication decision; this does not broadly allow `backend/server/**`.
These are not exported private project
documents, evaluation reports, session transcripts or historical task records. No external code is
included; Writhelm's AGPL-3.0-only terms apply. Review the full proposed bytes and provenance before
approval. Existing `docs/architecture.md` and `README.md` may record the confirmed own-core direction
and checkpoint; they must not imply acceptance or implementation of the new specification.

## Codec/contracts scope P4 — local commit authorized

The owner's subsequent commit instruction authorizes local tracking/commit of the exact completed
codec and freshly authored service-contract/readiness paths below, after boundary and complete diff
review. This does not authorize push, publication of raw evidence/prototypes/session history, future
worker output or blanket ratification of unaccepted transport design. New source is Writhelm-owned
AGPL-3.0-only; synthetic fixture keys are fixed public test vectors, never live service credentials.

```text
docs/contracts/state-codec.md
docs/contracts/command-publication.md
docs/contracts/authentication-access.md
docs/design/core-codec-readiness.md
docs/design/auth-service-readiness.md
docs/tasks/DESIGN-006.md
docs/tasks/DESIGN-007.md
docs/tasks/DESIGN-008.md
docs/tasks/CORE-003.md
docs/tasks/AUTH-001.md
docs/schemas/core-codec-v1.json
docs/schemas/core-codec-goldens-v1.json
docs/schemas/auth-service-v1.json
docs/schemas/auth-service-goldens-v1.json
backend/server/src/main/kotlin/dev/writhelm/core/codec/StrictJson.kt
backend/server/src/main/kotlin/dev/writhelm/core/codec/CoreRecordCodec.kt
backend/server/src/main/kotlin/dev/writhelm/core/codec/CommandCodec.kt
backend/server/src/main/kotlin/dev/writhelm/core/codec/CoreSnapshotCodec.kt
backend/server/src/main/kotlin/dev/writhelm/core/workflow/WorkflowSnapshot.kt
backend/server/src/main/kotlin/dev/writhelm/core/workflow/WorkflowSnapshotValidator.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/StrictJsonTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/RecordCommandCodecTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/SnapshotCodecTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/codec/CodecFixture.kt
```

Accompanying existing-path changes are limited to `.gitignore`, this publication record,
`backend/server/build.gradle.kts`, `RevisionCatalog.kt`, `ApprovalWorkflow.kt` and `WorkflowRecords.kt`
under their already named P3 paths. They add the pinned JSON dependency, internal snapshot access and
the accepted checked-generation refusal; existing tests and settings remain unchanged.
The new direct dependency is referenced, not vendored or distributed. Artifact license/security
qualification remains open. Build output, caches, raw XML/logs and worker/reviewer scratch stay ignored.
Later reviewer/implementation tasks and worker source paths need their own scoped tracking decision.

## Auth/store/app scope P5 — local commit authorized

The owner's next commit instruction authorizes local tracking/commit of the exact completed paths
below and the listed status updates, after content/diff review. This is no push permission, no
approval of proposed K-API behavior, and no release/crash/whole-service qualification. All new code
is Writhelm-owned AGPL-3.0-only; test credentials are explicit fixed public synthetic vectors.

```text
docs/contracts/service-interface.md
docs/tasks/REVIEW-CORE-001.md
docs/tasks/AUTH-002.md
docs/tasks/STORE-001.md
docs/tasks/STORE-001-result.md
docs/tasks/STORE-002.md
docs/tasks/APP-001.md
docs/tasks/DESIGN-009.md
backend/server/src/main/kotlin/dev/writhelm/core/auth/Credentials.kt
backend/server/src/main/kotlin/dev/writhelm/core/auth/AuthCodec.kt
backend/server/src/main/kotlin/dev/writhelm/core/auth/Authority.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/AdmissionPolicy.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/StoreTypes.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/JournalCodec.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/NativeGit.kt
backend/server/src/main/kotlin/dev/writhelm/core/store/GitCommandStore.kt
backend/server/src/main/kotlin/dev/writhelm/core/app/AppState.kt
backend/server/src/main/kotlin/dev/writhelm/core/app/AppReduction.kt
backend/server/src/main/kotlin/dev/writhelm/core/app/MechanismApp.kt
backend/server/src/test/kotlin/dev/writhelm/core/auth/AuthTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/auth/AuthBoundaryTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/JournalContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/StoreContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/EffectContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/PublicationSafetyTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/IntegrityContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/PolicyContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/StoreTestRoot.kt
backend/server/src/test/kotlin/dev/writhelm/core/store/HistoryCapacityTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/AppFixture.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/AppContractTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/AuthorityBindingTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/CurrentHeadBindingTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/KnowledgeJourneyTest.kt
backend/server/src/test/kotlin/dev/writhelm/core/app/NamespaceBindingTest.kt
```

Accompanying existing-path changes are only `.gitignore`, this record, `README.md`, the status /
evidence appendices in `docs/contracts/{state-codec,command-publication,authentication-access}.md`
and `docs/tasks/CORE-003.md`. Accepted CD-01–08/PB-01–09/AU-01–10 laws remain unchanged.
Original core/import/build/dependency/settings/test bytes remain unchanged. Raw logs/XML, worker/
reviewer evidence, private Git test repositories and handoff/session context are NOT publication
inputs. The requested Markdown context handoff is prepared outside public source Git and is not
included in this commit. No broad directory wildcard, future task or generated artifact is admitted.

## Cross-platform contract documentation scope P6

The owner approved the six-point K-RUN revision 2 and explicitly requested project-wide cross-platform
principles and contract impact assessment. Admit the single newly authored documentation path
`docs/contracts/launch-recovery.md` for this canonical public-safe contract; allow its exact ignore
exception. Existing README/AGENTS/architecture/specification/acceptance and codec/auth/publication/API
contract paths may record that scoped decision, clarifications and remaining qualification gates.
No runtime/source export, private evidence, platform qualification, commit or push is authorized by
this documentation scope. Historical task/test reports retain their exact assessed platform scope.

## Client setup contract documentation scope P7

The owner approved the six-point K-SETUP revision 1. Admit the single newly authored canonical
documentation path `docs/contracts/client-setup.md` and its exact ignore exception to record that
public-safe design. Existing API/task references may link the accepted setup decision. This scope
does not admit implementation paths, secret files, private task/evidence archives or generated keys,
and does not authorize a commit or push. Implementation/testing/qualification remain distinct.

## OpenCode checkpoint documentation scope P8

The owner approved K-OC-CHECK revision 1. Admit only newly authored
`docs/contracts/opencode-qualification.md` and its exact ignore exception for this public-safe
checkpoint contract. Raw GUI/host evidence, sessions, screenshots, synthetic secret files, SDK/cache/
display packages and private execution tasks remain excluded. No plugin/source publication, commit,
push or installation into the owner's live profile is authorized by this documentation scope.

## H1 boundary documentation scope P9

The owner approved the disclosed H1 boundary and service-control/native-execution split. Admit only
newly authored `docs/contracts/agent-workflow.md` and its exact ignore exception for that canonical
public-safe decision. Existing roadmap may reference its scoped approval. This does not admit future
task/runtime source, private design/execution workspaces or raw worker/session evidence, and does
not authorize commit/push, live-model experiments or automatic installation into the owner's harness.

## Task contract documentation scope P10

The owner approved K-TASK revision 1 with the explicit planner exact-result acceptance clarification.
Admit only newly authored `docs/contracts/task-contract.md` and its exact ignore exception to record
that public-safe scope. Existing H1 contract may link it. No task implementation paths, new capability/
namespace migration, private evidence/session material, model call or commit/push is authorized by
this documentation record. Component implementation/verification and publication remain distinct.

## Dispatch contract documentation scope P11

The owner approved K-DISPATCH revision 2 with its native-first clarification. Admit only newly
authored `docs/contracts/dispatch.md` and its exact ignore exception; existing H1 contract may link
the decision. This public-safe record does not admit task/adapter implementation paths, private
research/evidence/session material or runtime configuration. No commit/push/live call or standalone
M1/native checkpoint follows from this documentation scope.

## Retrospective/context documentation scope P12

The owner explicitly approved the separately named K-RETRO revision 1 and K-CONTEXT revision 2.
Admit only newly authored `docs/contracts/retrospective.md`, `docs/contracts/context-continuity.md`
and their exact ignore exceptions for canonical public-safe decisions; existing H1 contract may
reference them. No private source SOP, incident, session, raw evidence, extraction workspace, new
implementation path, runtime/live-call authorization or commit/push is admitted by this record.

## Practical H1 amendments and execution documentation scope P13

Owner approved the disclosed per-contract amendment table on 2026-11-05. Existing H1/task/dispatch/
context/specification/acceptance/roadmap paths may record their scoped changes; K-RETRO1 unchanged.
Admit only new `docs/contracts/execution.md` and its exact ignore exception for approved E-COOP-1/
worktree/read-only-review/integration scope. No implementation, private prior revisions/evidence,
raw sessions/runtime config, commit/push/live experiment or host install authorized. Old evidence
keeps its original assessed scope.

## Evidence/integration contract documentation scope P14

Owner approved K-EVIDENCE revision 2 including explicit contract/condition/test/executed-result
traceability. Admit only new `docs/contracts/evidence-integration.md` and its exact ignore exception;
existing H1 contract may link it. This public-safe decision doesn't admit private source SOPs, raw
reports/logs/sessions, implementation/runtime profiles or fixtures, and doesn't authorize commit/
push, host changes, model calls or another native/M1 campaign.

## H1 work-authority documentation scope P15

The owner agreed to K-WORK-AUTH revision 1 after explicit planner-permission clarification. Admit
only new `docs/contracts/work-authority.md` and its exact ignore exception; existing auth/H1 records
may reference that scoped extension. No private key/profile/session/research/evidence, implementation
path, capability migration, live/native test, host install or commit/push is authorized by this record.

## H1 work-state documentation scope P16

Owner approved K-WORK-STATE revision 1. Admit only new `docs/contracts/work-state.md` and its exact
ignore exception; existing H1 documentation may reference the decision. No concrete future schema/
implementation paths, private artifact/session/evidence, live keys, migration/native run, host install,
commit/push or broad public export is authorized by this documentation record.

## Local checkpoint of approved contracts and existing source paths P17

The owner subsequently requested a commit of the current working state and a plan before further
implementation. This authorizes local commit of the already admitted P6–P16 documentation paths and
existing tracked README/AGENTS/architecture/specification/acceptance/API/task/publication/ignore-rule
updates, plus current changes to the already admitted server build, AppState, MechanismApp and
GitCommandStore paths. The connected-work amendment is recorded in the existing admitted H1/task/
dispatch/context/evidence contracts; the roadmap records proposed next work, not its execution.

This checkpoint does not import the isolated H1 implementation, adapter sources, private worktrees,
readiness catalogues, handoffs, sessions, logs, generated bundles, fixture archives or local paths.
The accepted portable candidate requires a separate exact source-path/content review and target
integration checkpoint before tracking; this commit is not that integration. No push, working-profile
installation, live-model or pilot permission follows from the local commit instruction.

## Portable H1 source integration scope P18

The owner approved autonomous execution of the completion plan, including exact source/content review,
target integration and a separate local commit. Admit only the individually enumerated file exceptions
under the `P18: exact reviewed portable H1 source paths` section of `.gitignore`. Those 121 explicit
paths extend the earlier manifest; they are not directory globs or permission for future files.
Previously admitted source/build paths may receive the corresponding accepted H1 implementation.
The following P18 synthetic-prerequisite section admits its 47 named JSON fixtures and README only.
These are bounded code/schema examples and mathematical vectors, not copies of readiness reports,
task/session histories, run evidence or instance stores. The server test task may default to these
in-repository fixtures while retaining explicit input overrides; native component execution has its
own prerequisite-checked task, not a silent passing native gate in the portable selection.

Provenance: Writhelm-owned AGPL-3.0-only portable work/auth/publication/application and OpenCode adapter
source, plus synthetic tests and structural schemas. Preserve third-party license notices and standard wrapper
bytes. The four individually named `src/generated` validators/declarations are code generated from the
selected synthetic service/profile schemas for this adapter, not an export of runtime state or a
bundled dependency tree. Package manifests/lock and build scripts identify the original dependency
versions; qualification of a distributed dependency bundle remains a release gate.

Content review selects exact source bytes and synthetic records, not worker histories or local artifact
directories. No private filesystem paths, live keys, raw sessions/reports, test repositories, logs,
cache/toolchain/dependency directories or compiled GUI `dist` bundle are admitted. The missing previous
GUI build is not silently represented as recovered or tested; a new build requires its own evidence.
Source identity recovery is not a passing behavioral test. Target checks and exact integration state
are recorded separately. Real native custody/fencing, other platforms and the full H1 pilot remain
unqualified. This local tracking/integration decision does not authorize a public push or live profile.

## Native bridge candidate scope P19 — local commit authorized

The owner requested committing the checked native bridge candidate and continuing implementation.
Admit only the 24 individually enumerated exceptions in `.gitignore`'s P19 section, alongside the
candidate's changes to ten already admitted source/test/build paths and this publication/ignore
record. This is authorization for a local source checkpoint, not independent review, acceptance,
target integration, a public push or installation into the working harness.

Provenance: newly authored Writhelm AGPL-3.0-only service/native adapter code and synthetic tests.
The scope includes private-transport implementations, protected operational custody and scoped
credential resolution, exact assignment-packet rendering, explicit fresh H1 setup and composition.
Tests include actual local HTTP/Git/application boundaries with explicitly mocked external native
effects. Preserve third-party notices; no dependency binaries or external implementation are added.

Private candidates, task handoffs, manifests, review drafts, logs/XML, runtime stores, generated
credentials/proofs, compiled output, toolchains and session history remain excluded. The checked
source is not a qualified installed service: full task-shaped context/compaction, physical effects,
abnormal recovery, other-platform qualification and the remaining pilot/release gates stay open.

## Task-context and workflow presentation scope P20 — local commit authorized

The owner explicitly requested committing the completed context and workflow presentation work.
Admit only the 23 individually enumerated exceptions in `.gitignore`'s P20 section, corresponding
changes to already admitted adapter/service/tests/build paths, and this publication/ignore record.
This is a local source checkpoint, not independent acceptance, target integration, public push or
permission to install a working profile or run live models.

Provenance: newly authored Writhelm AGPL-3.0-only task-shaped source/checkpoint/compaction/restoration
and read-only native workflow presentation code, with deterministic synthetic test inputs. Existing
third-party notices remain unchanged. Tests distinguish actual checked service/Git/HTTP boundaries
from mocked native/provider effects and DOM fixtures. No dependency implementation is imported.

Source/content review excludes private candidates, tasks/checkpoints/manifests, session histories,
logs/XML, instance stores, credentials, machine paths, toolchains, dependencies and compiled GUI
bundles. Author checks do not establish installed native ordering, provider accounting/cancellation,
physical writer/source safety, abnormal recovery, Windows/macOS support or an operational H1 pilot.
Independent review/acceptance, combined native qualification and release/license gates remain open.

## Governed primary and bounded worker lifecycle scope P21 — local commit authorized

The owner requested a local commit and continued implementation. Admit only the 23 exact P21
exceptions in `.gitignore`, corresponding changes to already admitted source/test/build paths,
and this publication/ignore record. This does not authorize a push, live inference, stand restart
or installation into the working harness.

Provenance: newly authored Writhelm AGPL-3.0-only primary admission/policy, passive Git/native
preparation, scoped enrollment, distinct initial-start protocol and synthetic tests. The context
coordinators also separate dispatcher execution from scoped hook registration and filter sessions.
Tests distinguish real local service/Git/HTTP checks from mocked OpenCode/provider effects.
No external dependency implementation or binary is imported; preserve existing notices.

Private tasks, reports, session histories, stand configuration/stores, keys/proofs, machine paths,
logs/XML, generated output and dependencies remain excluded. Author checks do not establish
installed lifecycle ordering, provider accounting/cancellation, physical source/writer safety,
abnormal recovery, other-platform qualification or complete H1 operation. Effect-native runtime
composition and remaining pilot/release gates are not represented as complete by this checkpoint.

## Effect-native context composition scope P22 — local source checkpoint

Under the owner's instruction to commit and continue implementation, admit the three exact P22
source exceptions in `.gitignore`, accompanying changes to admitted adapter sources/tests/package
exports/README and this publication/ignore record. Newly authored AGPL-3.0-only code composes the
existing approved task-context protocols in the native Effect lifetime; synthetic tests do not call
a provider. Real service/Git/HTTP component fixtures retain explicit mocked native/profile effects.

No private task/evidence/session/stand material, generated output, credentials, dependency source
or binary is admitted. This source checkpoint does not establish installed module sharing/hook
ordering, request cancellation/accounting, source/writer safety, abnormal recovery, Windows/macOS
qualification or full H1 operation. No push, live model call or stand restart is authorized here.

## Read-only native policy guard scope P23 — local source checkpoint

Admit the two exact P23 exceptions in `.gitignore` and accompanying changes to admitted adapter
sources/tests/README and this publication/ignore record under the owner's continued implementation
instruction. Newly authored AGPL-3.0-only code conservatively checks normalized OpenCode config
DTOs against a protected selected foreground policy. Tests use synthetic normalized config/client
fixtures. No external implementation, distribution bytes or source-review archive is imported.

Private static distribution observations, tasks/reports, session material, actual configuration,
credentials, artifacts/logs and compiled output remain excluded. This checker only adds refusal:
it does not create nativeReady, profile qualification, source/writer safety, request-budget proof,
historical N-case acceptance or installed-host evidence. No live/model call, stand restart or push.

## Exact-text correction kernel scope P24 — local source checkpoint

Following the owner's approved deterministic non-LLM correction direction, admit only the two exact
P24 exceptions in `.gitignore`, corresponding changes to admitted primary instructions/tests/README
and this publication/ignore record. Newly authored AGPL-3.0-only pure text preparation and synthetic tests; no external source
or dependencies are imported. The kernel has no filesystem, process, session, model or service effect.

Private design/task/evidence/session material, actual project patches, source inventories, artifacts
and generated output remain excluded. This is not an operational apply tool, contributor/authority
schema, filesystem containment, independent verification or full correction-workflow qualification.
No public push, live inference, stand launch or user-wide configuration change follows.

## Mechanical descriptors and authorship scope P25 — local source checkpoint

The owner explicitly approved a separate mechanical execution kind without LLM profile/session,
explicit authors and continued legacy readability. Admit the four exact P25 exceptions in
`.gitignore`, corresponding admitted contract/status changes and this publication/ignore record.
Newly authored AGPL-3.0-only bounded profile/producer/result descriptor codecs, contributor-closure
predicates and synthetic tests; no external source, binaries, private fixtures or histories.

This is staged format/read compatibility work, not a newly enabled store/writer profile, command,
native apply tool or authority grant. New record2 shapes are not silently admitted by legacy
record1/command3. Mechanical result descriptors require explicit patch/source/author attribution;
legacy producer identity is not represented as complete contributor knowledge. Required runtime,
whole-state/history, rights/claims/effect, review/acceptance and per-platform gates remain separate.
Private designs/tasks/evidence, logs, stores and generated outputs stay excluded. No push/live call,
stand restart, migration/history rewrite or operational qualification follows from this checkpoint.

## Exact-file native primitive scope P26 — local source checkpoint

The owner's instruction to continue the approved deterministic applicator extends the two already
admitted paths `adapters/opencode/src/exact-text-correction.ts` and its existing test file, with
corresponding README/status updates. No new publication path or imported code is introduced.
Newly authored AGPL-3.0-only Linux exact-file application/read-only observation primitive and
synthetic temporary-filesystem tests; no actual patches, project files, paths, keys or run evidence.

The pure preparation export remains effect-free. The new primitive is not wired to an admission
route/tool and supplies no authority itself. Retention/admission ports are unconnected; component
tests mock them explicitly. Pending effects, non-atomic writes, cooperative path checks and held
Windows/macOS qualification are explicit. Service state/history/authorship/claims, permitted check
execution and operational tool integration remain unfinished. No push, install, stand restart,
live model call or process-fault qualification follows from this local source checkpoint.

## Candidate profile graph scope P27 — local source checkpoint

Extend existing admitted work codec/state/registry/query/reducer, execution descriptor and descriptor
test paths for explicit candidate model3 profile restoration in the same bounded graph. No new path,
external source, private fixtures or generated output is introduced. Legacy model2 bytes/readers stay
unchanged; the legacy command3 reducer/registration and read2 codecs do not become model3 writers.
Mechanical profiles cannot masquerade as native assignment/binding/controller profiles. Record2
result/service-operation admission and new store/journal/service selection remain held, not silently enabled.

## Mechanical assignment/effect graph scope P28 — local source checkpoint

Extend the existing execution-descriptor, work codec/state/registry/query and descriptor-test paths
with closed candidate record2 mechanical assignment, immutable binding and retained original-operation
shapes. Newly authored source and synthetic graph fixtures only; no new public path, external code,
actual patch/identity/witness, native store or private run artifact. Shared claims, source-result author
closure, cross-kind workspace exclusion and immutable original-effect edges are structural checks.
Stored writerCompleted metadata is not verified physical termination; no command4/read3/journal4,
store writer, authenticated admission, native port connection or primary tool is enabled here.

## Mechanical result graph scope P29 — local source checkpoint

Extend already admitted mechanical descriptor/codec/state/query/model2-semantics and synthetic test paths to decode
record2 results under candidate model3 and validate their exact assignment, binding, retained applied
operation, patch, declared authors, retrospective and criteria. A consistent graph is not proof of
physical effects or authenticated current authority. Candidate graph review bindings, reports and
acceptance checks exclude declared contributors, but actual review/acceptance admission remains
explicitly held until contributor exclusion is enforced through every relevant path. Candidate
acceptance conservatively requires the same exact task and verification plan for a mechanical
result's report; cross-task grouped coverage remains held pending explicit applicability proof. Legacy formats,
store writer, service operation and current access selection remain unchanged. No new public path,
external source, real patch, fixture, credential or local history is introduced.

## Mechanical row-edge validation scope P30 — local source checkpoint

Extend the already admitted execution-descriptor, state and synthetic descriptor-test paths with a
candidate mechanical record-edge validator for initial rows, original identity, generation and
immutable operation/binding transitions. This is not a store-history auditor or authenticated receipt
validator; model3 publication and physical-effect observation remain held. No new paths or private
run artifacts are published.

## Protected original-effect custody scope P31 — local source checkpoint

Extend the existing exact-text primitive and synthetic test paths to retain bounded original-effect
bytes in the existing protected Linux native custody as chunks plus an immutable manifest, and to
read back verified exact bytes. Partial retention remains held; an existing or missing manifest is
not an authorization for replay, proof of absence or writer fencing. Retention rechecks that custody
is outside the actual selected work area. The helper is not connected to
an authenticated service/controller route; closed-effect validation, actual operation admission,
recovery and per-platform qualification remain separate. No new paths, external source, actual
patches, identities, worktrees or private custody contents are published.

## Current mechanical-controller prerequisite scope P32 — local source checkpoint

Extend the already admitted auth2 state and synthetic policy-test paths with an internal current
credential/controller/TASK_DISPATCH prerequisite for a future mechanical operation. This is not a
new permission, command, replay rule, endpoint, task/claim authorization or native effect. The
expected controller must come from validated canonical bindings, not a body identity. No new
publication path, external source, credential, real store data or private evidence is introduced.

## Frozen H1 projection refusal scope P33 — local source checkpoint

Extend the existing H1 state and namespace-binding test paths to refuse candidate model3 explicitly
at the frozen model2 AUTH2 projection boundary. The old H1 writer cannot skip or reinterpret a
mechanical assignment; this adds no model3 authority projection, writer, service route or permission.
Only synthetic tests and existing project-authored source are included; no new path or private data.

## Candidate mechanical command codec scope P34 — local source checkpoint

Extend the existing mechanical descriptor and synthetic test paths with a closed candidate command4
codec for reservation, binding, prepare/observe effect, retrospective and result, including bounded digest-checked
prepare attachments, separate framed fingerprint domain, exact resource expectations and project/
identity checks. No attachment publication, store catalogue, journal, authenticated admission, new
endpoint or tool is enabled. Independently derived
goldens, historical audit, complete authority matrix and writer compatibility remain held. Legacy command3 meaning is
unchanged. No new path, external source, actual credentials, patch or private run material is added.

## Candidate mechanical reservation transition scope P35 — local source checkpoint

Extend the existing mechanical descriptor and synthetic test paths with pure candidate reservation,
binding, original-effect prepare/observe and retrospective/result transitions over model3 WorkState. They check exact remediation task/manifest, selected
dependencies, known authors, shared claims and service-supplied profile/workspace/source facts. The caller must perform
current same-H controller/dispatch authentication and receipt/publication; no route or writer is
enabled and synthetic qualification/native observations are not host evidence. Nondeferred dispatch-stage gates
remain held until exact earlier evidence mapping exists; grouping never moves them. Terminal effect
transitions require separately supplied writer-fencing observations and do not release claims. Result
transitions require exact service-supplied capture facts and allow at most one result per completed
mechanical assignment; they do not publish a result. Store publication, runtime integration and per-platform qualification remain held. No new path, external
source, actual credentials, patch or private run material is introduced.

## Candidate mechanical transition audit scope P36 — local source checkpoint

Extend the existing mechanical descriptor and synthetic test paths with a candidate exact H-to-C
row/body footprint validator and successful-command reconstruction for the six command4 operations.
Prepare rejects redundant previously retained attachments so newly supplied bodies are reconstructible
from the actual C-minus-H body set; exact-key replay remains a receipt lookup, not re-execution.
The validator checks original identities, generation edges, claimed actor/controller binding and unchanged unrelated records/bodies. This is
not a Git journal auditor: actual receipts, historical/current authority, readiness and native
capture/fencing facts still require separate original-H verification before model3 publication.
No store writer, service route or primary applying tool is enabled; no new paths or private data.

## H1 dispatcher and result checkpoint scope P37 — local commit requested

For the owner's requested local checkpoint of current H1 work, admit only these two newly authored
Writhelm source paths and their exact ignore exceptions, alongside changes to already admitted source,
synthetic tests and existing documentation:

```text
adapters/opencode/src/native-result-retention.ts
backend/server/src/main/kotlin/dev/writhelm/core/work/CandidateInputs.kt
```

They are AGPL-3.0-only project code: an unqualified native result-retention coordinator and a
read-only candidate-input selector. Their purpose is to keep the dependent checkpoint source complete;
neither is evidence of production retention, candidate assembly or H1 acceptance. No external source,
private task or session history, runtime store, actual result/worktree, credentials, logs, generated
output or toolchain is admitted. Local task records remain ignored. This is not authorization for a
public push, live model call, installed host or pilot. Exact staged contents require review.

## Host-neutral Ipc contracts regression scope P38 — local source checkpoint

Admit the single newly authored test path `adapters/opencode/tests/contracts-host-neutral.test.ts`
(already matched by its exact `.gitignore` exception) alongside changes to already admitted
`contracts.ts`, `primary-tui.ts` and publication bookkeeping. It verifies that shared Ipc contracts,
presentation core, bridge and the TUI composition load under a host module policy that withholds
`@opencode/plugin/gui`. No production endpoint, credential, store schema or permission is introduced;
it is not evidence of live Bun/terminal compatibility or host qualification. This is not authorization
for a public push, live model call or installed host update. Exact staged contents require review.
