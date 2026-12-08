# Writhelm native OpenCode V2 adapter — author candidate

This is a **native GUI plugin candidate**, not an installed-host acceptance claim. It targets the
experimental GUI contracts of OpenCode Desktop **2.2.5**, using actual `@opencode/plugin` **2.2.5**
GUI/main/Vite exports. CLI 2.2.2 is a different profile. TUI/web/other Desktop versions refuse rather
than use a standalone or external-browser approval fallback.

## Boundaries

### Typed model protocol

Normal document authoring uses `writhelm_propose_document` (`intentId`, explicit clause
`id/title/text`, optional context/document identity) and `writhelm_request_review` (exact
read references and clause IDs). The adapter prepares text, UTF-8 ranges, digests and operation
identities; it rereads the actual immutable service revision before returning its reference.
Same-intent retries retain the original command; new meaning requires a new intent/revision.

Review submission uses one `submit_review` command: protected local aliases are converted to exact
immutable selectors without per-source HTTP reads. The service checks current access and resolves
the complete packet and predecessor on validation state H, then atomically journals/publishes the
request. Same-key retries reconcile the retained outcome; changed input conflicts. Existing retained
`request_approval` originals keep their legacy recovery route and are never migrated or replaced.
Native panel delivery remains a separate post-success read/delivery, not an owner decision.
After Gradle `generateModelContracts`, regenerate the typed declaration with
`generate-model-contracts.mjs`, the legacy service projections with
`generate-review-submission-schemas.mjs`, and the pinned Ajv validators with `build-schemas.mjs`.

### Explicit diagnostic-contract releases

Normal startup never accepts changed source-description bundles implicitly. A trusted installer may
select a content-addressed release using
`node build/src/primary-bootstrap.js provision-contract-release < approved-release.json`.
Input names the explicit protected `root`/`forbiddenAreas`, exact `expectedBootstrapDigest`,
`previousBundleDigest`, `previousReleaseDigest` (null only for the original bundle), and full next
`schemas` map. Do not derive approval from a startup mismatch. No credentials belong in this input.
The original bootstrap and old release bytes remain unchanged. Sources/digests, namespace inventory,
bootstrap/store binding and predecessor chain are checked; release retention precedes CAS selection.
The loader uses only that exact selection and startup compares it with the packaged bundle.
Retries reuse the identical input; missing/corrupt/stale state holds instead of selecting the newest
record. This is a Linux protected-storage adapter, not other-OS or abnormal-recovery qualification.

### System Git compatibility

System Git is an ordinary external dependency, not a pinned sandbox binary. Linux Git witnesses
recheck bounded command/merge capability observations when executable filesystem identity changes;
they do not compare the binary with a legacy profile's `sha256`. That field remains well-formed
historical metadata, and old profile bytes are preserved. Content/object/source digests, native/Node
pins, exact operation custody and publication checks are unchanged. Capability checks are not an
authorization grant or an assurance that a process still runs the same executable after an OS update.
Actual failed/ambiguous operations retain their existing refusal/reconciliation behavior.

### Connected project preparation

`writhelm_prepare_project` observes this chat's clean Git base and available native model, creates
an immutable **unqualified** canonical settings profile and separately reports deployment readiness.
It never stages/commits owner files or launches a model. Dirty/untracked source is an explicit hold.
Same intent retries restore the original selection, not a new HEAD or another chat's profile.

`writhelm_prepare_task` takes authored scope/criteria and complete selected approved request packets.
It pins the core knowledge manifest, applicability, executable task, verification plan and mandatory
work inputs, then publishes an exact task head. The planner remains responsible for discovering all
applicable norms and assessing semantic closure. Use an existing draft's task ID plus a new revision.
`list_work_records` supports immutable `task-revisions` and `profiles`, including drafts without heads.

`writhelm_prepare_checks` selects fixed Linux recipes (`node-test`, `python-unittest`, `npm-test`,
`npm-build`) within the agreed design. It prepares a protected command policy; it does not execute
tests, install dependencies or accept arbitrary paths/argv/environment. New empty projects need not
contain their future tests. Unsupported executables or conflicting existing policies hold explicitly.
Existing exact-folder installer policies remain supported and are never overwritten.
Prepared recipe policies use format v2 capability admission for their fixed operations; recorded
discovery hashes are historical, not a request to repin ordinary compatible OS updates. Actual
invocation toolchain digests are retained per run. Existing format v1 installer policies retain
their original exact-pin semantics. Capability observations are not an executable sandbox.

### Logical lifecycle and native reconnect

K-RUN RUN-07 / K-DISPATCH DP-10 remove OS-process attestation. Native admission uses the protected
scoped channel, exact session/workspace/assignment generation and current service authority, not
PID, executable hashes, boot IDs or process start times. Historical epoch fields remain readable and
original operation namespaces remain retained; they are not permission to execute. Unknown native
effects still reconcile the original operation and do not authorize a second launch.

The Linux detached-service lifecycle v2 uses a separate installation-scoped protected control channel.
Its descriptor contains a secret capability and must never be shown to a model or committed. Ready
and normal stop authenticate that capability and logical generation; stop closes the owned runtime
before acknowledging cleanup. A legacy service without that channel is explicitly held, never
adopted/signalled by PID or repaired by deleting markers. Other-OS adapters and abnormal recovery
remain separately unqualified. Installer executable-selection integrity is not process identity.

Preparation/binding/start/acceptance remain separate. Check results and non-author review gate
acceptance, not harmless initial preparation. Native owner launch-order selection is still mandatory.
`writhelm_prepare_dispatch` composes selected prepared task intents and bounded candidate-check IDs
into the exact canonical graph, generating original resource/preparation/start identities without
reserving or starting anything. Check repeatability is an explicit planner assessment. A recorded
plan still needs the owner's native launch-order selection; missing check deployment stays visible.
Fresh private client policies explicitly configure foreground compaction; existing conflicting or
missing native settings remain a visible deployment hold, never automatic user-config rewriting.
See [K-PREPARE](../../docs/contracts/project-preparation.md). Linux is the first adapter; no
Windows/macOS or abnormal-recovery qualification follows from model-free checks.

### Fresh review preparation and feedback

Author one independently discussable norm per permanent clause, not a topic section; canonical
source titles/text are English. `context` is normative revision context, not introductory prose.
Initial unapproved context must be both declared and selected as a decision item. General framing
belongs in question/scope. New friendly reviews require `reviewLanguage` plus a matching complete
presentation declaring `sourceLanguage: "en"`; retained original commands keep their exact route.
This checks declared coverage, not semantic language/translation correctness.

Alternatives/consequences describe substantive product choices/effects; empty arrays honestly
declare none identified. Do not fill them with approve/reject buttons or workflow narration.
Optional presentation-item `explanation` binds a rule-specific reason to that item, distinct from
normative text (packet-v4 only when present; historical v1/v2/v3 preserved).
Service `approvalBlockers` reports packet readiness independently of caller approval authority;
`feedbackAllowed` controls exact negative feedback/drafts. Unapproved context holds approval, not
comments in a prepared user-language view. Current authorization, complete source, unresolved request and pending
original-command barriers still apply. Legacy servers retain conservative behavior.
Creation/delivery and readiness are separately reported; neither proves semantic adequacy or approval.

User-language display is mandatory before native delivery, contract rendering or shown acknowledgement.
The GUI records its actual language as exact-chat UI preference; new preparation must match it.
No raw-source/other-language fallback or "translation absent" user decision is offered.
An exact same-language legacy source needs no duplicate translation, but its language must be explicitly
bound to the immutable request. The trusted stdin installer command
`provision-review-source-language` takes root/forbiddenAreas, expectedBootstrapDigest, language and
scope (storeId/projectId/sessionID/requestId/requestDigest/packetDigest). It retains only protected,
immutable metadata, not source text, a translation, an owner answer or a modified request.
Every view reauthorizes its sources. Wrong/missing/stale declaration never enables fallback.

Knowledge tools take typed operation/payload or operation/subject inputs. Work tools load one
operation's exact schema with `writhelm_work_contract`; only that chat's next outgoing tool
schema is specialized, avoiding an always-loaded catalogue of every work type. Int64 fields
use decimal strings at this model boundary and remain exact integers on the canonical wire.
Old retained raw invocations retain the protected original-command path but are not the
advertised authoring interface.

`writhelm_schema` returns a compact index or selected operation/definition. Optional diagnostic
sources are paged through the tool, never required external spill-file reads. These descriptions
are not authority, approval or proof of semantic completeness.

Structural knowledge declarations live in `KnowledgeProtocol.kt`. The retained portable
`model-work-v1.json` resource supplies work structural admission and model schemas; existing
domain constructors and wire serializers remain independent. Generate service model contracts
with Gradle `generateModelContracts`, then run `generate-model-contracts.mjs` from this adapter
directory (or supply `WRITHELM_MODEL_PROTOCOL` pointing at the generated knowledge JSON).
`generate-model-contracts.mjs --check` refuses stale generated TypeScript. Ordinary builds need
no private readiness workspace. Source-update importer inputs must be explicitly selected;
it is not a runtime/network schema fetch.

### Exact review panel

Review comments address canonical item IDs and permanent named clause anchors. Full source and
diagnostics are collapsed by default. Nonblank comments allow only changes-required; otherwise
approve or reject are available, with a required canonical rejection reason. Linked re-reviews
carry exact predecessor digests and complete item correspondence; unchanged unapproved points
remain in decision scope. Legacy monolithic clauses are not silently split or rewritten.
Point titles are visible independently of feedback. Right-click a point (or Shift+F10 on its
focused card) exposes the sole menu action `возразить`, opening an inline field with native
placeholder `возражение`. Empty points have no permanent visible comment field; restored nonempty
drafts reveal only their exact point's field.

Private native-main drafts are scoped to store/project/controller/chat/request and both digests,
freshly source-authorized, and optimistically guarded against concurrent overwrites. Closing a
tab or restoring a draft is never a decision. Drafts contain no canonical source cache.

The Linux installed Desktop 2.2.5 synthetic review/draft/revision journey and preserving update
of the owner's existing stand were exercised. This is not full H1 acceptance, cross-platform
qualification, or approval of the owner's application contract.

### Governed primary entrypoint (uninstalled source implementation)

The package now exports an actual server entrypoint, `build/src/primary-server.js`, alongside the
GUI. A GUI panel is not a governed primary session. Trusted local provisioning must supply
`WRITHELM_PRIMARY_ROOT` pointing to qualified protected custody, already enrolled controller
credentials, fixed service/native origins and registration file, peer proofs and exact operation
schemas. No `ctx.options` actor/token, owner-profile import or default service discovery is used.
`preparePrimaryBootstrap` rechecks actual controller scope before retaining the key; it does not
issue grants or register a new owner. Native client discovery reads only the explicitly selected
registration file and never starts a service. Production startup pins the real2.2.5 executable/PID.

Trusted provisioning installs a fresh `opencode.json` native policy in the primary project before
enabling the server part: deny ordinary tool actions except native reads/questions and the separately service-
authorized Writhelm tools. Existing project config is never overwritten or permissively merged.
Integrating an existing configuration requires explicit review. The policy is a native fallback
against plugin failure; model/tool/permission hooks independently enforce current bindings while
loaded. It is NOT OS containment or a claim that arbitrary third-party plugins are sandboxed.

The first ordinary prompt in a fresh root session elects one immutable controller/session binding
in protected custody; concurrent candidates, children, moved/reverted sessions and unmanaged old
history refuse. Original user input is not rewritten. Primary context explains requirements/design
clarification, structured exact owner approval, draft versus executable tasks, separate workers,
independent review, acceptance and integration. Shell/edit/Code Mode/unbound subagents are
removed from its outgoing tools AND refused at live execution/permission boundaries. Native deny
rules persist on that primary session; selecting another agent does not make it an executor.

Primary project inspection reuses native `read`, preserving its configured secret/owner permission
decisions instead of implementing a filesystem reader that bypasses them. External-directory access
is denied; protected profiles/canonical Git must remain outside the coding work area. Knowledge tools use only the same current
controller's v1 propose/request/assessment/pin and exact read operations; owner approval and grant
administration cannot pass them. Work tools retain existing command3/read2 authorization. Missing
bootstrap, missing native fallback policy, service/current READ loss or an unenrolled stand location
cannot silently become ordinary unrestricted coding. Unknown location instances hold and ask the
operator to open the explicitly governed project; they do not select another controller.

After primary binding the server composes the existing protected native transport and scoped work
tools, then requests the service's existing runtime connection. The private startup identity witness
does NOT reenter service HTTP while its connect request owns admission. Current controller identity/
rights remain independently checked by the service; duplicate connection cannot create two engines.

This implements initial primary admission/contract tooling, not an operational full-H1 claim.
Semantic clarification/approval sufficiency still belongs to planner and independent verification,
not a field or finite fixture. Generic primary compaction holds without the Effect-native companion
and qualified task-shaped controller deployment; it never silently discards obligations. Native
worker/work-area qualification, profiles, physical/source safety, incarnation adoption, end-to-end
compaction/restore and installed pilot gates still require their respective qualification.
Unqualified execution stays held. No actual model request or working-profile install follows from
building this package. A live stand must not be restarted implicitly to test the new entrypoint.

The primary's default delivery policy is executor work -> planner bearing-point diagnostic control
-> any determined attributed mechanical correction -> targeted checks -> local commit-candidate.
Independent non-author review is planned for a bounded coherent umbrella/MR result set before its
acceptance/integration, not automatically a new reviewer per small patch. Commit/produced state is
not acceptance; grouping cannot waive existing earlier gates or establish coverage by a groupId.
After findings/fixes, retain justified unaffected evidence and assess affected deltas under exact
new-subject bindings. This policy does not enable the unfinished operational patch applicator.

`exact-text-correction.ts` also contains a non-exposed Linux filesystem primitive. It checks actual
single-link regular-file identity and exact preimage, retains an original effect with patch and
before/after witnesses before writing, and rechecks the same admission intent. Writes are non-atomic;
retention/later failures preserve a pending original operation, not permission for another attempt.
Read-only reconciliation reports observed before/after/unknown bytes only, never canonical completion,
writer termination or claim release. Admission/retention are trusted integration ports, currently
unconnected and mocked in tests. No check runner or primary tool is exposed. This is E-COOP-1
cooperative path checking, not hostile same-user path-race confinement. Windows/macOS native effects
explicitly refuse; their adapters and all operational qualification remain outstanding.

The primitive has a separate protected-custody helper for the exact original effect: bounded chunks
are retained before an immutable manifest, and partial/conflicting retention refuses instead of
retrying or authorizing a write. An existing manifest is not permission to dispatch again; a missing
manifest is not proof that no partial effect or writer exists. A read verifies chunk and aggregate
digests; retention also rechecks that custody is outside the actual selected work area. This leaves
closed-effect decoding, current authority and writer fencing to the future
controller integration. Tests connect these pieces with synthetic inputs; no service route uses them.

### Reserved worker preparation and distinct initial start

`writhelm_prepare_worker` is controller-only orchestration over the existing canonical reserve,
bounded delegation registration and bind commands. Native IDs, credential/intent/request IDs are
retained privately before posting or creating anything. Every passive native effect rechecks the
actual service preparation projection: own controller/host/generation, READ/TASK_DISPATCH, current
required inputs/claims and trusted native safety. Canonical profile `qualified` text is not enough.
Unavailable native safety remains a production refusal, not a permissive file/RPC flag.

The optional protected `passive-profile/current` record selects repository/native-project mapping,
worktree parent, pinned Git executable digest and native executor/reviewer agent IDs. The first
Linux adapter accepts one exact clean Git base; dirty/multiple repositories, unqualified strategy,
startup commands, collisions and changed source/receiver attributes refuse rather than omit inputs.
Actual commit/tree/blob bytes and ownership are checked. Original create markers mean reconcile
only, never another create based on missing inbox/path. Scoped credentials are enrolled/bound only
through current canonical policy. Passive preparation/binding does not wake a model or fence writers.

`writhelm_start_worker` then uses a DISTINCT retained normal user prompt for the canonical start
intent. It never fabricates a continuation, synthetic notification or result. Mandatory instruction
packet and explicit protected `execution-profile/<exact profile-key JSON>` deployment are required.
Deployment pins model/provider/variant, route/baseURL, effort key/options and output reserve; no
inherited planner defaults. Native permission translation currently supports the known native
actions and explicit workspace/wildcard scopes only; other scopes remain unqualified and refuse.
Reviewer mutation/shell/Code Mode and unmanaged subagents remain denied.

The matching promoted context is held before model dispatch. Its private immutable witness can be
consumed by the service without HTTP reentry; only then can the existing observe-start command
confirm canonical ACTIVE and release native admission. Lost acknowledgements retain original IDs;
replay/active restoration cannot send a second wake. ACTIVE is admission, not model completion or
writer fencing. Connected-work synthetic continuation retains its separate protocol and takes over
the same worker's admission when its actual continuation gate exists.

On a same-incarnation plugin reload, bounded protected initial-original inventory rebuilds closed
gates. Only the exact still-bound generation, unchanged profile/deployment/packet, original held
boundary and current canonical ACTIVE may restore admission; this sends no prompt or canonical
start/observe command. Pending, revoked, changed or another-incarnation receivers stay held. Invalid
protected original records are not treated as absence. New-process incarnation adoption and actual
writer recovery remain separate unimplemented/unqualified gates, not implied by plugin reload.

EX-09 runtime admission does not consume a historical campaign registry. Passive preparation may
use an `unqualified` profile while keeping the receiver deny-all and issuing no model request.
The private read-only `execution-admission` observation binds the service-selected profile and
canonical receiver to the connected epoch, protected deployment, actual native model and applied
permissions. Initial start requires the fresh passive surface; active reads/retention require the
original held lifecycle and matching immutable packet/role restrictions. Missing/changed facts hold,
never rewrite permissions or retry an uncertain effect. This initial adapter refuses resume rather
than treating a paused/unknown operation as a new initial start. Existing native prompt, context,
model and execute-before hooks still enforce current service authority at the actual effect boundary.

### Automatic native approval delivery

In managed automatic mode, the trusted enrollment broker prepares a protected approval client for
each native chat. The Desktop main process selects it by the actual chat/project binding, not a
model-supplied path or a globally last-selected profile. Owner credentials stay in native-main
protected custody; controller/model tool replies contain none. Existing unresolved answers are
never replaced during enrollment, project switching or reopening. Automatic mode refuses legacy
setup/profile switching and owner-key rotation through this view.

Successful `request_approval` requests native presentation automatically. `writhelm_open_approval`
reopens an existing request using only `requestId`: the adapter reads and pins its exact request and
packet digests under current access. The ordinary tool content reports `requested` or historically
`rendered`; the full exact fallback reference is retained as tool metadata, not required manual input.
Neither status is owner approval. The GUI opens only the routed originating chat's panel, validates
the complete exact bundle and acknowledges loading separately from an explicit owner answer.
Pending intents survive reopen and a cut before current-pointer publication; preparing another
contract does not erase an earlier unrendered intent. Source text stays visible in full, with raw
canonical detail and administrative controls in closed diagnostic sections.

Review packets may carry explicitly authored `presentations`, bound by a distinct packet-v3 digest
to every exact item ID. Typed authoring uses the item's existing `itemKey`; the adapter resolves IDs.
English contract source remains immutable; the ordinary panel shows one document in the interface
language, with permanent clause IDs and human titles. English source and packet explanations are
collapsed disclosures, not a second main document/card plane. Language preparation is mandatory
before owner display/delivery; an unprepared contract is never shown as a source-language fallback.
Explicitly declared exact same-language legacy source needs no duplicate translation.
Old packets retain their v1/v2 bytes and digests.
Localized request records require current source access, including metadata read paths.

Text is selectable. Right-click a point offers only `возразить`; selecting it opens a textarea
immediately below that point with native placeholder `возражение`. The menu uses the browser top
layer to escape transformed/clipped Desktop panes. Exact loaded links are retained per native chat
for reopening; they are UI pointers, not planner state or authorization. Current access is checked
again on load. The installed Linux owner-case check exercised real mouse selection/right-click,
the inline field and full Desktop reopen without submitting an owner decision.

A confirmed `resolve_approval` receipt for the exact displayed project/request closes the native
panel and clears only that chat's saved UI pointer. Pending, refused or mismatched responses do not
close it; original-command reconciliation can complete the same transition without a new decision.
The originating planner observes canonical resolutions and reacts once with the next plan/graph or
genuine question, even while other retained requests remain pending. Decision notification is not
permission to launch, an inference that older requests were superseded, or a retry of an unknown
native admission.

Model-free coverage includes the real JVM authorization/Git/HTTP service, controller command,
built GUI/native-main code, protected per-chat files, exact panel, rendering acknowledgement and a
synthetic explicit owner click resulting in a canonical resolution. Native session observation,
IPC host transport and DOM rendering are explicit doubles; this is not installed Electron or live
model acceptance, nor Windows/macOS qualification. The approval driver is an explicit optional
offline prerequisite (`WRITHELM_APPROVAL_CLIENT`); Gradle tracks its compiled code and GUI as inputs.

### Exact native launch-order selection

Managed runtime composition now shares one owner-order admission check across dispatch activation/
restore, direct/planned preparation, passive native preparation, initial start/restore, native
continuation dispatch and automatic/legacy frontiers. Raw structured launch commands through
`writhelm_work_command` also pass preflight on their retained original bytes. This governs the
Writhelm API paths: it is **not** a detector of arbitrary shell behavior, a sandbox or writer fencing.
Bash and existing service/native permission restrictions remain unchanged.

The planner proposes a service-derived exact dispatch plan with `writhelm_request_launch_order`.
The originating native panel shows the exact tasks and explicit owner ordering edges. Only its
owner button submits the selection; proposing, polling, rendering or approving contracts does not.
The choice binds store/project/controller/chat and exact plan/task versions. Native main rereads
the task records on display and selection; the runtime independently checks current plan/task/input
identity and authority before launch effects. Changed manifest/profile/resources cannot use a
direct preparation command to escape the selected plan. Missing/stale/changed choices hold.

An ordinary displayed task list imposes no serial barrier. Explicit `after` edges wait for service
evidence of a prior launch, not its completion or acceptance. Unknown prior launch outcomes hold.
Task dependencies, exclusive resource claims, approval and runtime/profile checks remain independent.
Dependency closure creating a new task revision requires a new exact choice, not silent retargeting.
An old native view cannot overwrite a newer selection. Retained originals survive uncertain native
effects; current-assignment authorization reads do not rewrite the recovered command or generation.

After selection a model-free lifecycle watcher admits the selected reconciler without another
planner nudge. It cannot authorize a worker by itself; effect boundaries still perform current
checks. Non-managed legacy compositions without the trusted owner surface remain held, not
implicitly authorized. Evidence is Linux model-free tests with explicit native/service doubles,
not installed Desktop rendering or live-role qualification.

### Worker/reviewer pre-idle continuation

The managed runtime uses pinned `experimental.idle` at successful native pre-idle boundaries, not
Goal UI, failure/interruption polling or a separate model API. The service's `finishedHandoff`
predicate is the completion witness; canonical reviewer handoffs already validate the report's
own assignment and exact reviewed subjects. The adapter does not infer semantic review coverage
or completion from prose, a check pass or the native session becoming idle.

Incomplete ready assignments may admit one retained native synthetic continuation per obligation
frontier. Own background work, explicit sourced blocked waits, pause/readiness loss and pending
effects hold instead. Cosmetic plan-generation/text changes do not reset no-progress control.
An unchanged frontier stalls after the one admitted continuation; lost native admission replies
remain unknown across reopen, even if subsequent canonical progress changes. No new IDs or
automatic resends repair an uncertain native effect. Normal model/provider/effort/permission
admission still applies to any subsequent native turn.

This is mechanical worker/reviewer continuation coverage, not proof of actual role efficacy.
Missing/inaccessible canonical worker context is held rather than fabricated. Planner-specific
outcome/wait continuation now uses this chat/controller's retained exact command selectors and
owner selection, with private current-admission/task-progress observations. Successful wait
recovery must match the retained native execution and binding; failed/interrupted,
archived/reverted or newer executions cannot automatically wake it.

A Linux installed Desktop2.2.5 synthetic model-free journey has exercised the actual approval
panel/native-main/HTTP service, explicit exact order selection and persistence across full Desktop
close/reopen. Canonical metadata and delivery/proposal intents were fixture-injected, not generated
by a model. The unqualified no-call profile intentionally did not exercise worker execution.
This is not live-role efficacy, qualification on other platforms or complete H1 acceptance.

### Readable model reads and exact adapter references

Managed `writhelm_knowledge_read` and `writhelm_work_read` now return readable text by default.
Start with the existing `json` read envelope, then follow the returned `wr1_...` handle using the
same tool's `reference` field. Do not supply both. Set `format: "canonical"` explicitly when exact
original wire metadata is needed; command bytes, receipts and result/dispatch preflight are unchanged
by this read projection. Read handles are navigation references, not canonical task inputs or grants.

The protected adapter retains only exact selectors, binding identity and integrity guards—not source
bodies, bearer credentials or cached authority. References bind store/project/controller, principal,
chat and, for workers, exact delegation/assignment generation/binding. Each resolution rechecks that
binding and makes a fresh authorized service read. Unknown/cross-scope/stale references refuse; no
fallback to latest revision, generation, another project's profile or an old cached body occurs.
The same supported binding can reopen retained references after an adapter restart.

References are labelled by meaning: `exact` pins source/record versions or generations; `query`
explicitly re-lists current navigation; `page` preserves the original snapshot/cursor; `live-status`
observes current status for its exact subject. Pagination/completeness and current approval/provenance
remain visible. An expired page does not restart the listing, and historical approval provenance is
not promoted to current approval. Full revision text is not a whole-document accepted flag.

Complete source text, UTF-8 spans, Unicode/CRLF, Int64 spellings and unknown adjacent task text are
preserved. Knowledge digest framing and work record/body guards are checked; missing/inconsistent
material or an oversized projection holds rather than truncating. Body links retain their authorized
exact parent selector—knowing a bare body hash grants nothing. The primitive scalar/JSON transport
is unchanged; readable output does not execute or promote embedded text into tool/role instructions.
These are model-free adapter/service checks, not live-model comprehension or installed Desktop proof.

### Packaged read contracts

Read tools have separate packaged contracts: `writhelm_schema(name="knowledge-read1")` for
knowledge reads and `writhelm_schema(name="work-read2")` for work reads. Command contracts are not
read schemas. Listing requires the full versioned envelope and an exact operation such as
`list_documents` or `list_work_records` (family `task-heads`); there is no generic `list`.
Managed malformed read envelopes report `INVALID_READ_INPUT`, with read-contract guidance in the
tool description, not a claim of service unavailability. Current rights and
cross-project refusals remain enforced. Existing automatic installations can add these two missing
read contracts as protected supplements without rewriting original bootstrap/command contract bytes;
conflicting existing contracts still hold.

### Trusted execution deployment provisioning

The package's `./bootstrap` export provides `provisionExecutionDeployment`. The built module also
has an operator/installer-only entrypoint:

```sh
node build/src/primary-bootstrap.js provision-execution < trusted-deployment.json
```

Its closed stdin object contains `root` (the selected controller runtime root), `projectId`,
`forbiddenAreas` (source/worker areas), `profileRecordJSON` (the exact canonical profile envelope),
`executionJSON` and `contextPolicyJSON`. The last two use the existing runtime formats:

- Execution: `formatVersion:1`, exact canonical `profileKeyJSON`, explicit native `model`,
  `baseURL` (or explicit `null`), `routeID`, `effortOptionKey`, and `nativeOptions`.
- Context policy: `formatVersion:1`, the same `profileKeyJSON`, matching `policyId`/`nativeProfileId`,
  `auto:true`, `background:false`, positive `keepTokens`/`bufferTokens` within the profile context.

In this operator-input API no model, route, effort, option or context threshold is guessed. Request options must
fit both output and compaction reserves; credentials/headers are not accepted as native options.
The immutable original deployment bundle precedes publication of protected `execution-profile`
and `native-context-policy` records. Matching retries complete that same bundle; conflicts never
overwrite it or mix two installs. An authenticated `preparePrimaryBootstrap` caller may alternatively
supply `executionDeployments` with these three JSON strings per profile.

The automatic-client installer's optional seventh policy file may include `executionDeployments`
alongside `formatVersion:1` and `policies`. This list uses the same three JSON strings per entry.
Installation retains it separately from the existing installation descriptor; automatic provisioning
validates and retains a separate protected policy record. Enrollment materializes only entries for
the actual enrolled project in that controller's runtime root before native runtime connection.
Omitting the list preserves existing descriptor bytes and any explicitly installed policy. Conflicting
lists hold instead of silently replacing approved deployment parameters.

This is initial trusted setup, not a work tool or a per-assignment qualification. It retains bash
when the canonical executor profile permits it. The command starts no service, native session or
model and changes no native config; it returns only profile identity/deployment digest and context
bounds. It grants no authority or readiness. Actual effective native foreground-compaction settings,
session/model/route, role restrictions, current service rights and original outcomes are still
checked at their runtime boundaries. Use only approved isolated installation parameters; do not
put credentials, installation files or runtime receipts into the source repository.

Normal worker preparation can now provision a missing deployment from the controller's current
OpenCode session and materialized native model registry (`provisionHarnessExecutionDeployment`).
Model/variant, endpoint and observable effort come from OpenCode, not a second operator-entered
provider configuration. Credentials stay native-owned; no credential-resolution API is called.
Only the endpoint/effort and bounded output options are projected, never native headers/body or
the full settings object. Existing explicit deployments remain immutable.

Canonical profile identity must match this selection; inheritance cannot rewrite a task's frozen
inputs. Canonical `effort:"native-default"` selects native-owned effort: deployment has
`effortOptionKey:null` and only the bounded `maxTokens` override. No fabricated effort value or
effort option is sent; the selected native model/variant and its native defaults/settings apply.
This representation is validated by both initial execution and context extraction; it cannot
satisfy an explicit canonical effort or smuggle extra request overrides.
Explicit effort still matches native `effort` or `reasoningEffort` string settings (including
variant overrides). Conflicting profiles, unavailable models and unsupported context policies hold.
Context policy currently requires explicit numeric foreground compaction thresholds.
This path neither grants live-call authorization nor establishes successful start/compaction.

Same-binding cooperative continuation may follow an already completed continuation: the engine
links a successor at the current canonical checkpoint only while paused. Native packet replacement
requires the original cooperative witness, a closed managed gate and current service authorization.
Only exact known predecessor/new service entries may change; unrelated mandatory entries hold.
Unknown pause/wait outcomes retain the original intent and cannot be replayed or adopted from a
receipt after adapter restart. Model-free service/transport journeys exercise these mechanisms;
native SDK doubles in those journeys are not installed/live lifecycle acceptance.

Native permission release retains its exact original target before the first update. Reconciliation
of the same target does not post another update. An observed changed permission set, including a
new deny-all or stricter owner restriction, holds instead of being overwritten; a lost reply with an
unchanged passive deny is unknown, not permission to repeat. Local close/release barriers invalidate
in-flight admission checks. This is not a native compare-and-swap guarantee: actual simultaneous
external permission edits and host serialization still require installed-profile qualification.

Automatic worker-location instances resolve protected versioned installation locators and restore
their exact credential/binding custody when the source runtime is not locally visible. In-process
references route only within the shared plugin runtime; reference/metadata presence grants nothing.
Missing/stale/other-host bindings hold, and every admission rechecks current binding, packet and
service policy. Pinned context/message DTOs lack
sessionID and are checked under the exact queried receiver; inbox DTOs still require their explicit
sessionID. Actual host module sharing, lifecycle ordering, request options/accounting and physical
source/writer safety remain installed-qualification gates. Missing task-context composition refuses
generic compaction rather than falling back to a narrative summary.

### Shared primary / Effect-native task-context runtime

The main `build/src/primary-server.js` entrypoint composes primary admission and the context
pipeline in **one Effect plugin**. The pinned SDK's `fromPromise` adapter preserves existing
Promise registrations in the same host lifetime Scope; extraction itself remains a direct
foreground host Effect, never `runPromise` nested inside a Promise hook. Load the main package
once, not a separate `./task-context` companion: separate plugin instances must not be assumed
to share module-local admission registries. The `./task-context` export remains an explicit
composition primitive for tests/specialized embeddings, not a second required plugin.
Both parts read protected bootstrap metadata, start no model or second compaction scheduler,
and refuse missing or mismatched deployment/profile configuration.

Automatic controllers can enroll after plugin setup. The main entrypoint therefore registers a
source-controller foreground hook before Promise role guards, then lazily resolves the **exact
chat's** current runtime and protected locator. This is not another scheduling trigger: native
compaction alone executes the existing dispatcher/coordinator. `AWAITING_CONSENT`/held roles,
foreign identities and missing explicit profiles refuse before extraction. The controller's
`controller-context/current` deployment may use `{formatVersion:2,profileKeyJSON,governingTaskJSON:null}`;
no placeholder task or executor is created. Normal context assembly installs the canonical own-chat
packet and, when present, restores the canonical residual with its original statuses/progress.
The profile/deployment selector does not qualify physical/native safety by itself.

The installed Linux 2.2.5 no-task controller test exercises actual automatic enrollment, one original
prompt and an explicit native compaction request, canonical publication, full native/service cold
restart and exact restoration of completed/remaining work. It uses one local deterministic work
response plus one extraction response, and an explicitly synthetic controller-safety fixture;
it does not qualify a live model, arbitrary production safety or automatic threshold behavior.

Automatic worker locations restore only their exact retained native binding and current canonical
authority. The protected locator is installation metadata, not planner memory or a launch permit.
Initial admission and its retained driver preserve the binding's exact nonnegative Int64 execution
generation, including successor bindings; they do not rewrite it to zero or reuse the predecessor's
initial witness. Worker-location recovery inventories originals by exact session/assignment/
generation/binding. A confirmed ACTIVE cooperative continuation can rebuild local admission only
after its complete packet and exact native original/observation match. Recovery issues no prompt,
synthetic input, interrupt or dispatch claim. A known pause/connected original without a confirmed
current delivery stays held instead of falling back to the initial gate. Old-generation credentials
and originals do not select a successor; inherited old checkpoint/memory disclosure remains held
under the existing controller-mediated continuity rules.

The installed generation-1 cooperative pause/resume test uses actual 2.2.5 SDK input, interruption,
wait, context and admission APIs with explicit synthetic canonical frames. It observes one initial
normal prompt, one original synthetic continuation, no repeated input on restoration and zero
provider/tool effects. It is not a full real-H1 rebind-to-worker-location acceptance journey.
Additional real-canonical installed journeys now perform the explicit rebind, reuse the exact
owned workspace, prepare/bind a new passive successor and reject its predecessor credential.
Context runtime references are keyed by exact native session as well as installation/location:
two chats sharing the rebound area cannot share a planner/context coordinator. A controller-selected
native handoff fixture first demonstrates inherited-checkpoint refusal, then publishes an attributed
current-generation checkpoint through ordinary scoped commands. Its successor runs only the remaining
stage through production preflight, retains its result and replays the original result receipt;
full native-host cold restoration retains the checkpoint and handoff without new input/effects.
Diff, stage-original and result-retention producers preserve exact Int64 generation/execution and
require their own current preparation/permit; they cannot borrow the predecessor's originals.
The fixture explicitly qualifies completion/safety and supplies mechanical handoff/model responses.
It does not qualify automatic semantic extraction, physical fencing, other platforms or canonical
blocker-driven cooperative resume after that rebind.
The later canonical cooperative journey also passes through an actual condition, owned-byte check,
confirmation and native pause/resume after rebind, then cold-restores the single ACTIVE continuation
original and read-tool admission without replaying prompts or stages. Its explicit fixture
completion/safety and mechanical content selection remain limited evidence, not physical fencing.

Production controller continuation now has a profile-specific current native admission port.
It checks only the exact retained controller chat, protected deployment, observed explicit/inherited
native model, primary deny-write permissions and foreground context policy.
The session's explicit model or native default is checked; unused agents and past shell history do
not block continuation. Usage/cost/UI metadata changes are not authority changes. The callback neither calls
service policy under its captured snapshot nor mutates native state; canonical authority and
applicability remain separate current service checks. Installed no-task cold-continuation evidence
uses this port rather than a synthetic controller-safety predicate. Local response fixtures still
do not establish semantic extraction or real-provider qualification.
Model variant omission matches only pinned 2.2.5's explicit `default`. ID-less rendered tool-result
messages resolve to exact prior call IDs/names and stored completed/error assistant tool originals;
unresolved/duplicate/anonymous non-tool messages refuse. Stored native originals are not rewritten.
Native post-hook `model.request(kind=compaction)` is admitted only for an already confirmed replacement
whose exact checkpoint/continuation remains current; generic uncorrelated summary requests hold.

For a worker, its current canonical profile key selects the protected `execution-profile` record.
For the controller, `controller-context/current` contains `{formatVersion:1,profileKeyJSON,
governingTaskJSON}`; the task must belong to the actual captured frontier. Its exact profile key
selects the same explicit deployment shape described above. Output must fit both canonical output
and compaction reserves. Configuration is a deployment selector, never qualification evidence.

On native compaction the dispatcher checks actual current scope/READ, worker binding/admission,
profile and native safety; lazily registers the per-session coordinator's extraction hooks in the
plugin lifetime Scope; then invokes its foreground worker/controller protocol. Current-source cuts,
checkpoint publication/confirmation, late-input detection and full-controller frontier retain their
existing independent checks before any replacement result is set. Finished-worker retirement makes
no extraction call; persisted native retirement metadata is checked before lazy coordinator creation
on later ordinary context/tool events too.

Promise guards use lifecycle-owned routing references to require the exact extraction lease plus
current admission for auxiliary generation. Effect hooks independently validate source correlation,
model/route/options and current scope. Missing/closed/other-host or replaced-runtime routes cannot
authorize a request. Different per-session profiles do not reject each other's correlated extraction.
The installed Linux 2.2.5 staged worker fixture exercises shared-plugin hook ordering, exact
checkpoint publication, compaction replacement, adapter replacement and full native-host cold
recovery with one original prompt/effect. Its two provider requests use a local deterministic
HTTP response fixture (work output and extraction), not live inference or semantic qualification.
General cancellation/accounting, other execution generations/profiles/platforms and complete
product acceptance remain separate qualification gates.

Production composition also requires a protected `native-context-policy/<exact profile-key JSON>`
record: `{formatVersion:1,profileKeyJSON,policyId,nativeProfileId,auto:true,background:false,
keepTokens,bufferTokens}`. The IDs must match the current canonical profile; positive integer-token
keep/buffer must fit its declared context. Authenticated native `config.get` reads the exact current
location. Every explicit normalized document layer must agree on auto/keep/buffer and foreground
mode; missing settings, conflicting overrides, percentages and background extraction refuse. The
adapter never writes config or exposes raw config/provider fields. Initial/context/model admission,
task-context dispatch and the explicit context-plugin builder use this read-only guard.

Matching config is not qualification or an actual request-accounting/threshold proof. Canonical
nativeReady/current rights and source/writer/profile evidence remain independently required. The
conservative layer rule may refuse an otherwise valid overriding configuration; it never guesses
how to repair it or modifies user-wide settings. Historical source-pin/N-case and installed-profile
gates remain held; static observation of current distribution bytes is not their recovered evidence.

### Deterministic correction kernel (not an operational tool)

The approved TASK-08 / EX-08 / EV-09 route allows an attributed exact correction to be applied without
a second LLM reasoning pass. `src/exact-text-correction.ts` currently implements only pure bounded
preparation for one existing regular text file. It checks the supplied preimage SHA256, exact unified
diff positions/context/counts and unchanged file mode; preserves UTF8/BOM/CRLF/final-newline bytes;
and returns immutable prepared text/digests. No fuzzy matching, conflict repair, commands, filesystem
write, native session, provider call or model fallback. A conservative ASCII relative path subset
and text/line/hunk/output limits refuse unsupported input rather than silently retarget it.

This is NOT a registered primary patch tool or canonical result producer. The input hash does not
prove actual worktree contents, and path syntax does not prove filesystem identity/containment.
Canonical task/base/claims/authority, mechanical execution identity, complete applicable authorship,
qualified file/write/recovery adapter, permitted checks, new exact result and independent assessment
must be composed before operational application. Current single-producer/model-profile formats are
not silently repurposed to hide patch authors or invent a mechanical LLM session.

- `src/gui.ts`: native session panel, command and exact nonsecret link handler.
- `src/main.ts`: native main-process Ipc provider and file choosers; no model tool or server RPC.
- `src/controller.ts`: exact view/answer/current-session binding and retained original retries.
- `src/protected.ts`: explicit Linux/procfs protected-file adapter, 0700 private root/0600 files,
  ownership/link/bounded-read/atomic-write checks. Windows/macOS adapters fail explicitly and remain
  required target-platform work, not a Linux-only product decision.
- `src/helper.ts` + `backend/server/.../service/LocalSetup.kt`: OS-CSPRNG/verifier-only new-store setup
  through the real existing initialization API; persisted replacement-secret/exact rotation recovery.
- `src/generated`: deterministic Ajv standalone validators from pinned own schemas. No runtime eval
  is needed in the renderer. Their small declarations describe OWN generated validators, not SDK stubs.

### Governed work presentation (uninstalled implementation)

The native **Writhelm tasks and governed workflow** command opens a separate read-only panel.
It lists bounded selector pages only for the closed read2 listing families (task heads, assignments,
results/review reports, blockers/confirmations, continuations, replacements, acceptance and integration).
Related checkpoints, reports and evidence are opened through exact references in returned records,
not unsupported listing requests or invented latest selectors. It does not combine pages or
families into an allegedly atomic all-work view. Each page, record and explicitly requested body
shows its own service basis. Expired/partial/denied/unavailable views require explicit refresh;
there is no latest-record or cached-body fallback. The service's retained-snapshot limits still apply.

Mutable selectors preserve exact Int64 generations; immutable records are checked against their
selected digest. Body reads carry the exact parent selector, recheck service access and verify UTF-8
length/digest in the main process. Report text is rendered as text, not HTML or privileged instructions.
Only the first 64 body-navigation candidates are linked; a visible partial notice and full original
record retain the remaining identities. New selections/session changes discard delayed responses;
concurrent page clicks cannot duplicate selectors.

`workList`, `workOpen` and `workBody` are closed READ-only main-process IPC methods. The renderer
cannot choose a token, origin, project, actor or command operation. The selected protected human
profile supplies credentials inside main memory only. This adds no generic owner-command forwarding,
automatic work acceptance/integration or new mutation controls. Existing exact knowledge approval
remains separate. Passed component/DOM/build checks do not qualify installed native rendering,
physical completion, cross-platform adapters or an operational H1 pilot.

New setup also writes a separate protected `agent.json` containing ONLY the independent agent key;
never hand the owner `profile.json` to an agent client. No live MCP configuration is installed by this
task. A compliant non-model agent client can load its own file without reading the owner profile.

Owner credentials remain in protected non-project files and native main memory. The renderer receives
canonical bounded material/status/outcomes, never the profile or token. No browser persistence, token
paste form, raw secret CLI argument, embedded key, generic owner proxy or session-text side channel.
Only the nonsecret profile-root pointer is remembered in native main storage. T1 remains cooperative;
no physical-human proof, hostile same-user/admin isolation or secure string/disk erasure is claimed.

Desktop2.2.5's delivered Markdown route supports this **virtual native reference as standalone inline
code** (surround the whole literal with backticks in a settled assistant-rendered message):

```text
writhelm-review/v1/<project UUID>/<request UUID>/<request SHA256>/<packet SHA256>
```

Do not put it in a Markdown `[label](destination)` or invent an HTTPS/file URL. The pinned host
classifies standalone inline-code paths, asks the plugin's `LinkHandler.exists`, and routes an ordinary
click through that handler with the originating session. It is NOT a real project/host file: the plugin
consumes its reserved namespace before the default file handler and performs no file read/creation or
URL fetch. Strict lowercase UUID/digest spelling and v1 are required; no extra fields, encoding,
query/fragment, traversal or alternate destination. The host trims inline-code text; the plugin does
not decode or normalize accepted identities. The old `writhelm://review/...` parser input remains
strict compatibility input only, NOT a working delivered-message link: the host strips its href.

The native LinkHandler opens only in the same explicit originating/current session; it does not
authorize a submission or choose a service/store. The configured protected profile remains the sole
destination; current rights and exact request/packet/guard checks are unchanged. Invalid/stale routed
references refuse visibly, and a different project refuses in the panel. Unconfigured, denied,
incomplete, stale, unsupported and oversized views cannot enable new assent. Closing an unsubmitted
view leaves pending; closing after submission does not imply rollback. Reconcile the ORIGINAL retained
command after disconnection. Native delivered-reference qualification and recovery remain held; the
finite OC003 scroll correction does not establish these cases or explain historical L001.

Source/SDK/synthetic routing tests establish this route's implementation, not an actual delivered
native-click pass. The next separately approved host checkpoint must verify the settled inline-code
reference is visibly clickable and opens the exact panel. Do not claim keyboard activation of the
inline-code reference from the host's separate anchor-Enter handler, or bypass with callback/href
injection. No external-app fallback or stronger physical-human assurance is supplied.

## Build and focused verification

Use the exact lock and task-local dependency cache. Acquisition was explicitly authorized with
ignore-scripts; no Electron runtime/browser download or dependency installation script was run.
The SDK's official Vite preset/shared-module guard remains active. Rollup uses its pinned WASM backend;
already compiled JS needs no native esbuild executable. Build subprocess/native-addon execution is
fenced by `build-guard.cjs`.

```text
node --require ./build-guard.cjs ./build-schemas.mjs
node --max-old-space-size=1024 --require ./build-guard.cjs ./node_modules/typescript/bin/tsc6 -p tsconfig.json
node --require ./build-guard.cjs ./node_modules/vite/bin/vite.js build --configLoader native
node --max-old-space-size=128 --conditions=browser --test --test-concurrency=1 build/tests/native.test.js
```

Set `WRITHELM_NATIVE_ROOT` to a fresh owned synthetic test root. Worker-level reproduction scripts
pin actual cached executables, CPU/heap limits and the real JVM/HTTP journey. Compiler application
types are checked against real SDK declarations; vendor declaration internals use normal consumer
`skipLibCheck`, not invented host definitions. This is not requalification of every vendor package.

`dist/gui-experimental.cjs` is the actual single-file bundle. Do not load it into the user's live
OpenCode as part of this handoff. A later **isolated** host run must verify native panel registration,
main/window Ipc, real session/location binding, link handling, file dialogs, complete rendering,
dismissal and same-command recovery. Component/DOM tests are not that pass.

## Setup runtime configuration (future isolated install only)

The connected-work adapter is an uninstalled candidate with a required protected bridge. Its
`current` projection must recapture the actual service continuation permit (complete condition
frontier, checkpoint context, authority, generation and claims), not just assignment state. A new
blocker after release uses explicit `rehold` before the durable existing pause intent. Rehold blocks
next managed tool/context admission; it neither fences existing writers nor confirms physical pause.
`claimPauseDispatch` must validate that exact current pause intent and retain the original dispatch
before `session.interrupt`; lost replies reconcile without a second interrupt or synthetic wake.
Only separately qualified retained native writer observations can confirm the canonical pause.
No default bridge or installed/native/platform qualification is supplied by these interfaces/tests.

### Task-shaped context composition (uninstalled implementation)

`native-context-runtime.ts` supplies an explicit Effect-native server entrypoint builder. Trusted
bootstrap provides the authenticated pinned native client, protected store/host/session binding and
explicit model/route/effort/reserve profiles; model arguments and `ctx.options` cannot choose them.
It neither discovers/starts a server nor installs a working profile. Production's service safety
observers remain explicitly unavailable until the separate native qualification gate passes.

- `native-context-source.ts` retains adapter-owned source-format1 privately: exact serialized native
  observations, prepared extraction instructions/draft and required-packet rendering. CD03 outer
  framing preserves domain Int64 bytes; native numeric metadata is not claimed as domain precision.
  Public source reads recheck current scoped READ; immutable proof callbacks never reenter service.
- `native-context-extraction.ts` composes direct `yield* ctx.session.generate` through the actual
  Effect hooks. It requires the exact scoped draft/model/route, removes inherited tools/history and
  refuses unknown concurrent generation. Cancellation does not create a nested runtime or orphan
  fork. Retained reports/proposals are not promoted to norms; actual usage remains native-owned.
- Worker checkpoint and controller-continuation publishers retain original commands before posting
  and confirm exact records under current policy. The controller keeps the complete own canonical
  assignment/task frontier, not a fabricated executor assignment or the most recent chat topic.
- Foreground compaction sets its native result only after canonical confirmation and source/packet
  recapture. A late unrecorded input retains old native context rather than falling back to a generic
  summary. Persisted/uninstalled is not silently reported as installed/acknowledged.
- Restoration reads exact canonical selectors and verifies private source availability/hashes. Exact
  mandatory instructions restore separately from attributed residual facts. Reading/restoring a
  checkpoint never wakes execution or grants review/acceptance/integration rights.
- A finished executor can retire after a complete durable own handoff without another extraction or
  waiting for downstream acceptance. New model/tool admission is held; physical completion and resource
  release still need their independent protocol. Proposals and uncertainties retain their status.

Component tests use real checked Git/HTTP/service boundaries and explicit MOCK native/provider
effects. They do not qualify installed compaction ordering, provider cancellation/accounting, all
native append paths, profile reload/incarnation adoption, physical writer custody, abnormal recovery
or Windows/macOS operation. An inherited old-generation checkpoint is not recursively disclosed to
a successor worker; unqualified rebind restoration holds for controller-mediated reconciliation.

The package's nonsecret `javaRuntime` option takes a qualified absolute Java executable and absolute
classpath entries for the compiled Writhelm helper and dependencies. No hard-coded Unix production
default or downloaded executable fallback. The helper currently explicitly requires the frozen Linux
store adapter. Its public stdin carries identifiers/verifiers only; raw secrets never go to bootstrap.
The native setup UI selects parents for NEW client/store directories and never resets an existing store.
Unknown/interrupted setup verifies the exact existing store ID rather than reinitializing or deleting
runtime markers. Production launch/supervision/recovery remains governed by K-RUN and is not installed.

Registered/current project roots are excluded from secret storage; the operator must also select a
location outside unregistered coding projects. Real Linux file checks are finite development evidence,
not exhaustive concurrent namespace/ACL qualification. Other-OS and production resource/operational
profiles, dependency release/security/notice review and fresh non-author review remain held.

All code/build outputs/evidence are scratch candidates. This directory is not implicitly authorized
for public tracking or distribution; do not publish node_modules, caches, synthetic private client/store
files, raw logs/XML or historical task material.
