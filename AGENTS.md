# Contributor and agent instructions

Read README.md and the document relevant to the assigned task. Do not load all documentation by default.

## Work contracts

- No unescapable states (owner directive, stated repeatedly, recorded as binding 2027-01-02):
  every fail-closed, hold, BLOCKED or abnormal lifecycle state MUST have a supported, exercised
  exit route reachable through installed management verbs. A correct safety refusal is not a
  completion. If exiting a state requires uncommitted one-off tooling, manual marker edits or
  process-identity games, that is a defect in our own contract — record it and fix the exit.
- Design changes require explicit owner approval before implementation.
- Each delegation needs a separate versioned task: objective, inputs, read/write/decision scope,
  constraints, dependencies, acceptance criteria, escalation conditions and expected output.
- Give workers the canonical task and exact knowledge references, not a rewritten parent transcript.
- Treat worker reports as claims. Independently check consequential findings and reproducible evidence.
- Separate proposed/accepted knowledge and implemented/verified/integrated work.
- Live model calls, embeddings and paid experiments require explicit authorization.
- Do not modify user-wide harness configuration or unrelated repositories.
- Cache heavy campaign artifacts across sessions/worktrees. Use the private local
  `.private/artifact-cache.py` workflow when available; the shared default is
  `~/.cache/writhelm/artifacts`, not disposable `/tmp` campaign roots. Reuse verified
  SHA256 downloads and complete recipe-keyed installations; do not repeatedly
  download, extract or copy large tools into each test root. Recipe keys must cover
  inputs, tool versions and configuration. Reuse Docker images/layers keyed by the
  full build inputs and pinned base digest; no routine `--no-cache`, prune, pull or
  image tar export. Freeze prepared VM bases and use qcow2 COW overlays instead of
  full disk copies/reinstallation. Never overwrite active disks or delete existing
  caches/artifacts without scoped authorization. Cache reuse does not qualify a
  platform or waive the VM aggregate CPU/RAM limits.

## Chat-bound planners

- Every ordinary harness chat has its own planner session. Bind planner state, continuation and
  unfinished operations to that exact chat/controller, never to a window, folder or shared service.
- Planner sessions communicate only through documents/records in the shared store, primarily
  versioned tasks and linked reports/results/decisions. No hidden cross-chat messages, shared planner
  memory or transcript-as-assignment shortcuts. Notifications refer to retained records.
- Shared infrastructure is not a shared planner. Two views of one chat retain one planner; distinct
  chats retain distinct planners, even in one project. Worker/reviewer assignment scopes stay separate.
- Follow the binding [H1-10 rule](docs/contracts/agent-workflow.md#h1-10--one-planner-per-harness-chat-document-mediated-coordination)
  and [context continuity contract](docs/contracts/context-continuity.md).

## Session permission invariant

- Agent/session permissions are determined BEFORE the session starts and are NEVER changed after
  start. No post-start permission mutation (arming, release, widening, narrowing, revoke, rebase or
  repair writes) is ever required by a Writhelm contract.
- If a design, fix or test appears to need a permission change after start, treat that as a likely
  error in our own contract and review it as such — the correct question is why the pre-start
  permission set was wrong, not how to make the post-start write safe, atomic or conditional.
  Making an illegitimate post-start write "safer" (CAS, locking, retry, latest-policy rebase,
  deny re-append) is fixing the wrong thing; this has come up repeatedly and is by design.
- Owner-side restriction still applies: an owner can stop/hold a session or refuse admission at
  service boundaries. That is admission control, not permission mutation, and must not be
  implemented as a runtime permission overwrite racing other writers.

## Cross-platform development

- Linux, Windows and macOS are target service platforms, not Linux plus remote clients only.
- Keep domain logic and wire/storage formats platform-independent. Put OS-specific process,
  permissions, filesystem, executable discovery and secret-storage behavior behind explicit adapters.
- Do not introduce unguarded Unix paths, shell utilities, POSIX permissions or one-OS launch assumptions
  as portable defaults. Unsupported/unqualified adapters must fail explicitly, not weaken guarantees.
- Qualify build/run, Git publication, locking/synchronization and abnormal recovery separately for
  each OS/profile. A JVM build, mocked test or successful Linux run is not cross-platform verification.
- Record platform scope of evidence and held gates. Implementation order requires an explicit plan;
  a first Linux profile must not silently redefine the supported product as Linux-only.
- Follow the approved [launch/recovery contract](docs/contracts/launch-recovery.md). Do not claim
  platform support before its relevant acceptance checks pass.

## Stand surfaces: GUI vs TUI vs service — never conflate them

A live stand has exactly ONE persistent owner-facing surface: the **GUI**, the OpenCode
desktop application. When the owner reports a problem «in the GUI» / «в GUI», it always
means this surface, and the evidence must come from it:

- **GUI** — Electron app `<stand>/desktop-bin/ai.opencode` (main/zygote/gpu/renderer
  processes) rooted at `<stand>/gui-242/` (own `home/ config/ data/ session/`), talking
  to its own `opencode-cli serve --service` under `gui-242/desktop/cli/<version>/`
  (find the listener via `ss -ltn`). Evidence: `gui-242/data/opencode/log/opencode.log`
  (its server log — writhelm RPC calls and their statuses land here) and
  `gui-242/desktop/logs/<ts>/main.log` + `renderer.log` (writhelm toasts appear as
  `[writhelm-toast]`). The writhelm plugin DOES compose in the GUI host (measured:
  success toasts on 2026-12-29).
- **TUI** — terminal host started only transiently by `<stand>/open-project` or
  `installation/writhelm` (renders into the launcher's stdout via inheritIO; XDG roots
  at stand root, so its CLI log is `data/opencode/log/opencode.log`). It dies with its
  launcher tree and is normally not running. TUI-host plugin composition failures (e.g.
  the `service.cjs` default-export error) are TUI artifacts and are never the answer to
  a GUI report.
- **service** — detached `dev.writhelm.service.AutomaticTestClientService` java child
  (lifecycle/, heartbeat, `private/logs/service-trace.log`) plus its paired native
  `opencode serve` child registered in `state/opencode/service.json`. Neither GUI nor TUI.

Stand bring-up is an ordinary agent operation, not an owner-only one (owner decision
2027-01-02): when work needs the stand running, the agent starts it by default —
`open-project` brings up the java service + native serve (+ a transient TUI), `open-gui`
brings up the GUI. Abnormal lifecycle states (e.g. a supervisor lost to a reboot while
STOPPING) go through the stand's own management verbs (`--service-status`,
`--retry-service`, `--recover-service`, `stop-service`) — never manual marker edits,
PID matching or timestamp comparisons (K-RUN RUN-04/RUN-07).

Rule: for any owner report about the stand UI, gather GUI evidence first
(`pgrep -af 'ai[.]opencode'`, `gui-242/**` logs). Substituting TUI or service checks for
a GUI report is a measured, recurring error — do not repeat it.

## Public repository boundary

Follow [docs/publication.md](docs/publication.md). This repository must never become an export of
private project material, session history or local evaluation workspaces.

Use explicit file staging, inspect the complete staged diff and track only files allowed by the
publication manifest. New publication paths require an explicit scoped decision. Never assume that
access to a file authorizes publishing it. Preserve upstream license notices when reusing code.
