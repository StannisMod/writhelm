# Cross-platform launch and abnormal recovery

Contract K-RUN, revision 2. Status: six disclosed decisions approved by owner; not implemented or
process-fault/platform-qualified. Revision 1's Linux/systemd-only direction was not approved.
Dependencies: [K-PUBLISH](command-publication.md) PB-07–09, [K-AUTH](authentication-access.md),
[K-API revision 2](service-interface.md). Git SSOT, authority, command identity and exact data stay unchanged.

## RUN-01 — Target service platforms

Linux, Windows and macOS are target service platforms. Remote clients are independent of server OS;
remote-client compatibility alone does not establish service support on that client's OS. Qualify
each service platform separately; running on a JVM does not establish operational qualification.

## RUN-02 — Common operational guarantees

One active instance per private store, controlled publication-capable child processes, safe shutdown
and no new instance admitted until prior writers have terminated or are reliably fenced from further
publication. A dead parent, elapsed time or free owner lock alone is not proof. Platform-specific
mechanisms must preserve these common guarantees rather than silently weaken them.

## RUN-03 — Platform adapters

Linux systemd/cgroups and Windows Job Objects are implementation candidates. macOS needs a separately
selected and qualified mechanism. None is asserted to provide equivalent guarantees without evidence.
Executable discovery, process ownership/containment, permissions, filesystem locks and synchronization
must be qualified in the actual OS/runtime/filesystem profile. A platform unable to meet the guarantee
remains unqualified and fails explicitly, not a permissive fallback.

## RUN-04 — Fail-closed recovery

Recovery excludes old writers and concurrent normal launch, then validates the designated published
state before safely clearing abnormal runtime/publication markers. Inability to establish safety
leaves recovery blocked. No automatic ref reset, orphan promotion or deletion of ambiguous Git locks.
Exact operator tools, interruption-safe sequences and fencing mechanisms are readiness inputs, not
implemented procedures authorized by this document. Unknown publication remains unknown until
qualified reconciliation; confirmed F-001 cannot be waived by launch/transport code.

## RUN-05 — Original-command reconciliation

Clients retain and retry original key/payload/guards under current authorization. Only a receipt on
the validated published line establishes the original durable outcome; orphan objects do not. Missing
client acknowledgement does not justify automatic new keys, fabricated success or claimed rollback.

## RUN-06 — Per-platform acceptance

Qualify file locks, actual Git invocation/configuration, write synchronization, process containment,
normal stop/restart and abnormal recovery for each supported OS/profile. Tests must cover old writers
surviving parent death and exclude concurrent restart; mocked process success is not such evidence.
Implementation order is a separate explicit plan; Linux must not silently become the sole target.
Real process-fault/checkpoint execution still requires its designated authorization. No current
Windows/macOS support, host/power-loss, remote filesystem, HA or backup guarantee follows.

## Approval provenance and implementation status

On 2026-11-04 the owner challenged the proposed Linux-only K-RUN v1. The planner replaced it with
the six-point cross-platform K-RUN v2; the owner explicitly approved that version and requested
cross-platform project principles and an impact assessment of existing contracts. RUN-01–06 map
those disclosed decisions, not blanket approval of OS mechanism details or release sequencing.
This is a manual pre-service decision record, not a fabricated service approval event.

Existing NativeGit/RuntimeOwner at 05d1b9e2 use Linux-only qualification, POSIX permission checks,
/usr/bin/git and /dev/null and unqualified directory synchronization on other OSes. They need separate
adapter implementation and verification. Existing Linux evidence retains exactly its original scope.
No source/runtime change, new live key, deployment, commit/push or process-fault run is claimed here.

The owner subsequently explicitly approved the disclosed cross-platform clarifications to the
existing contracts and requested that the implementation worker apply them. Their scope is OS-adapter
boundaries and per-platform qualification; canonical bytes, authority and publication laws are not
weakened. It is not a claim that all three adapters have been implemented or verified.

## Owner-approved system Git compatibility correction (2026-11-19)

SYSTEM-GIT-COMPAT-001 replaces exact system-Git version/hash gates with operation-specific
compatibility admission. Writhelm is not an executable sandbox; ordinary compatible OS Git updates
do not require owner repinning or a private bundled Git. Legacy recorded Git hashes remain immutable
historical observations, not current execution permits. Node/native-harness pins are unchanged.

Linux adapters select an explicit absolute executable without shell or inherited Git configuration.
Bounded probes observe version, required commands and relevant options/configuration support.
Filesystem identity changes invalidate disposable capability observations, not canonical commands or
installation identities. This is not immutable executable attestation or proof of future Git behavior:
actual operations still validate results and retain normal publication/uncertainty rules.
The current store profile requires bare SHA-1 initialization/object IO/ref CAS and fsync configuration;
project/worktree profiles additionally use their explicit preparation/merge/diff operations.

Normal stop checks installation-scoped control authority and readiness, not OS-process identity,
not Git compatibility. A missing/incompatible Git holds affected work with GIT_UNAVAILABLE or
GIT_INCOMPATIBLE where non-effect is established; it must not prevent normal owned-service shutdown.
Unknown publication/children/ownership remain held under RUN-02–05. No marker reset, broader
execution permission, abnormal recovery, other-OS qualification or production-readiness claim follows.

## RUN-07 — Logical ownership without OS-process identity

Owner approved on 2026-11-20. Ownership, authority, readiness and recovery MUST NOT depend on
PID, process start instant, kernel start ticks, boot ID, executable path/hash or combinations thereof.
Normal lifecycle control uses an installation-scoped protected control channel or a selected platform
service manager. Logical ownership generations are not derived from OS-process properties. Process
metadata is diagnostic only, not a retained admission condition. OS-issued child handles/groups may
be used internally for direct lifecycle control; they are not Writhelm contractual identities.

RUN-02/04 clarification: exclusivity is established by resource ownership and control of write access.
Shutdown/recovery requires completion or reliable exclusion of further writes, not matching process
metadata. An unavailable control channel exposes unavailable management and a qualified recovery
route; owners must not identify PIDs, compare timestamps or edit markers. No ambiguous lock deletion
or conflicting writer is permitted. Previous process-attestation implementation choices are superseded.

Acceptance: ordinary service/native-host restart needs no process rebinding; wall-clock changes do
not affect ownership/stop; PID reuse cannot grant control of another service; reconnect cannot duplicate
execution; surviving writers cannot publish conflicting state; recovery requires no process selection.
Platform mechanisms and abnormal recovery retain their separate qualification gates.

## RUN-08 — Management survives application startup failure

Owner approved this amendment on 2026-11-21 in H1-LIFECYCLE-RECOVERY-002-v1. Implementation and
qualification are separate; this is not a claim of a successful operational recovery.

Publish/start the protected supervisor control channel before application/native initialization.
STARTING, READY, FAILED, STOPPING and CLOSED are distinct logical states. An application startup
exception must not terminate management or leave an owner to identify processes/edit markers.
Retain original attempts, safe stages, outcomes and unresolved effects. Readiness is published only
after actual application/native readiness, not from management availability or preparation.

Provide a supported, exercised restoration or last-known-good rollback path that preserves exact
published data, credentials, approvals, requests, drafts and history. A correct safety refusal alone
does not complete recovery or authorize abandoning an installation. Supervisor status/continuation
must remain usable while conflicting launch waits for missing safety evidence.

Retry/recovery remains subject to RUN-02/04/07: take actual resource/control ownership and establish
completion or reliable exclusion of previous effects; neither a free lock, elapsed time nor missing
registration alone suffices. No OS-process identity, manual marker reset, invented business command,
ref reset, unknown-effect waiver or unrelated OS/user-wide configuration change. A logical generation
may be recovered through qualified resource/control takeover without pretending it is a process ID.
Direct original child handles may be used for cooperative lifecycle control, not retained identity.

Read-only startup correction approved through H1-STORE-STARTUP-REPAIR-001 (2026-11-23):
exhausted validation is availability failure, not evidence of an uncertain publication. The adapter
must establish the exact invocation's read-only capability under the verified repository profile
and positive completion of its original child and IO before releasing owned runtime resources.
Potential mutation, incomplete cleanup and pre-existing ambiguous witnesses retain their safety
holds. Neither a command-name guess, timeout, free lock nor absence of a publication marker alone
authorizes clearing a retained failure. Old failures need separately established recovery evidence.

For the owner-approved one-time H1-STORE-STARTUP-REPAIR-001 continuation, authenticated exact
installation-control-resource retirement plus positive original kernel-handle completion and a
continuously held replacement control-resource fence may supply the trusted adapter's exclusion
evidence. This does not infer safety from a PID, free lock or old marker text. The explicitly
admitted known-read-only failed attempt is reconciled under actual store ownership, exact
head/witness binding and full published-history validation; failed or withdrawn admission leaves
the original witness intact. No generic automatic recovery of ambiguous historical markers follows.

The Linux supervisor/socket/store/native profile needs its own positive and negative checks before
use. No Windows/macOS, hostile same-UID confinement, arbitrary process-fault, power-loss or hardware
availability guarantee follows. Necessary physical repair may remain a real external dependency;
it must be diagnosed honestly rather than disguised as successful startup or an instruction to
perform unsupported cleanup.

## RUN-09 — No unescapable states (owner amendment 2027-01-02)

Owner directive, recorded as binding on 2027-01-02 (H1-FOLLOWUPS-EXECUTION-001 stand blocker,
stand import-001-live-8e481402e429): «У нас НЕ должно быть состояний, из которых writhelm не
в состоянии выйти». RUN-08's supported restoration path is strengthened: the exit must be
reachable through INSTALLED management verbs, not only through uncommitted one-off operator
tooling. A retained safety refusal that no installed verb can positively resolve is a defect
in this contract, not a completed recovery.

Measured incident defining the obligation: a machine reboot (2027-01-01T17:04:37Z) killed a
generation during STOPPING/resource-reconciliation after the store audit had rewritten
`runtime-active` but before its clean close; the recovered supervisor stayed
FAILED/admission on `check(!runtime-active)`, and every installed verb (--retry-service,
--recover-service, --stop-service, --audit-store) refused or failed on the same unreconciled
witness — an exit existed only as the H1-STORE-STARTUP-REPAIR-001 precedent's uncommitted
one-off driver. Qualification of the supervised fenced read-only reconciliation exit:
H1-STORE-WITNESS-EXIT-001.
