// SPDX-License-Identifier: AGPL-3.0-only
import { Schema } from "effect"
import type { Ipc, IpcSpec } from "@opencode/plugin/gui"

// Host-neutral equivalent of Ipc.define (SDK gui/core.js returns { kind: "ipc", id: spec.id, spec } with
// signature <const S extends IpcSpec>(spec: S) => Ipc<S>). Keeps contracts free of a runtime gui import.
const defineIpc = <const S extends IpcSpec>(spec: S): Ipc<S> => ({ kind: "ipc", id: spec.id, spec })

// Actual SDK codecs, not host declarations. Strictness is retained even if a host's default Struct
// decoding strips excess fields: the declaration validates the original input with strict options.
function closed<S extends Schema.ConstraintCodec<unknown, unknown>>(s: S) {
  return Schema.declare<S["Type"]>((u): u is S["Type"] => {
    try {
      if (new TextEncoder().encode(JSON.stringify(u)).length > 4 * 1024 * 1024 + 65536) return false
      Schema.decodeUnknownSync(s, { onExcessProperty: "error" })(u)
      return true
    } catch { return false }
  })
}
const text = (n: number) => Schema.String.check(Schema.isMaxLength(n))
const uuid = text(36).check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/))
const digest = text(64).check(Schema.isPattern(/^[0-9a-f]{64}$/))
export const WorkFamilies = ["task-heads", "task-revisions", "assignments", "assignment-replacements", "plans", "profiles", "conditions", "condition-confirmations", "continuations", "memory", "controller-continuations", "results", "verification-plans", "verification-reports", "evidence", "dispositions", "acceptances", "integration-intents", "integrations", "checkpoints", "retrospectives", "deliveries", "claims", "recoveries"] as const
// Closed read2 listing registry, deliberately narrower than the exact-record registry.
export const WorkListFamilies = ["task-heads", "task-revisions", "profiles", "assignments", "results", "verification-reports", "acceptances", "integrations", "controller-continuations", "assignment-replacements", "conditions", "condition-confirmations", "continuations"] as const
export type WorkFamily = typeof WorkFamilies[number]
const workFamily = Schema.Literals(WorkFamilies)
export const Session = Schema.Struct({ key: text(256), id: text(256), server: text(256), directory: text(4096), projectRoot: text(4096) })
const workSelector = { session: Session, family: workFamily, keyJSON: text(4096),
  digest: text(64).check(Schema.isPattern(/^(|[0-9a-f]{64})$/)),
  generation: text(19).check(Schema.isPattern(/^(|0|[1-9][0-9]{0,18})$/)) }
export type Session = typeof Session.Type
export const Codes = ["OK", "UNCONFIGURED", "INVALID_INPUT", "FORBIDDEN", "UNAUTHENTICATED", "STALE_VIEW", "EXPIRED_VIEW", "BUSY", "UNAVAILABLE", "INCOMPLETE", "UNSUPPORTED_PLATFORM", "PROTECTION_FAILED", "HELPER_UNAVAILABLE", "SETUP_UNKNOWN", "ROTATION_UNKNOWN", "PUBLICATION_UNKNOWN", "IDENTITY_CONFLICT", "INTEGRITY", "DOMAIN_REJECTED"] as const
export type Code = typeof Codes[number]
export const Reply = closed(Schema.Struct({ ok: Schema.Boolean, code: Schema.Literals(Codes), handle: text(36), bundleJSON: text(4 * 1024 * 1024), pageJSON: text(4 * 1024 * 1024), resultJSON: text(4 * 1024 * 1024), pending: Schema.Boolean }))
export type Reply = typeof Reply.Type
export const MAX_REVIEW_COMMENTS = 128
export const Inputs = {
  status: closed(Schema.Struct({ session: Session })),
  connect: closed(Schema.Struct({ session: Session })),
  pending: closed(Schema.Struct({ session: Session, cursor: text(36) })),
  open: closed(Schema.Struct({ session: Session, requestId: uuid, requestDigest: digest, packetDigest: digest })),
  answer: closed(Schema.Struct({ session: Session, handle: uuid, choice: Schema.Literals(["approve", "reject", "changes-required"]), reason:Schema.optional(text(4096)), comments: Schema.Array(Schema.Struct({ itemId: uuid, text: text(4096) })).check(Schema.isMaxLength(MAX_REVIEW_COMMENTS)) })),
  reconcile: closed(Schema.Struct({ session: Session })), rotate: closed(Schema.Struct({ session: Session })),
  setup: closed(Schema.Struct({ session: Session, origin: text(4096) })),
  dismiss: closed(Schema.Struct({ session: Session, handle: text(36) })),
  workList: closed(Schema.Struct({ session: Session, family: Schema.Literals(WorkListFamilies), cursor: text(36) })),
  workOpen: closed(Schema.Struct(workSelector)),
  workBody: closed(Schema.Struct({ ...workSelector, bodyDigest: digest })),
}
export const Review = defineIpc({ id: "writhelm-opencode.review", methods: {
  status: { input: Inputs.status, output: Reply }, connect: { input: Inputs.connect, output: Reply },
  pending: { input: Inputs.pending, output: Reply }, open: { input: Inputs.open, output: Reply },
  answer: { input: Inputs.answer, output: Reply }, reconcile: { input: Inputs.reconcile, output: Reply },
  rotate: { input: Inputs.rotate, output: Reply }, setup: { input: Inputs.setup, output: Reply },
  dismiss: { input: Inputs.dismiss, output: Reply },
  workList: { input: Inputs.workList, output: Reply }, workOpen: { input: Inputs.workOpen, output: Reply },
  workBody: { input: Inputs.workBody, output: Reply },
} })
export const ImportInputs={
  view:closed(Schema.Struct({session:Session})),
  start:closed(Schema.Struct({session:Session,intentId:uuid,warningDigest:digest,editorsClosed:Schema.Boolean})),
  answer:closed(Schema.Struct({session:Session,requestKey:uuid,importId:uuid,version:text(19),generation:text(19),
    questionId:uuid,subject:digest,answer:text(8192)})),
  cleanup:closed(Schema.Struct({session:Session,sourceId:uuid,version:text(19),recover:Schema.Boolean})),
  checkpoint:closed(Schema.Struct({session:Session,version:text(19)})),
  decline:closed(Schema.Struct({session:Session,warningDigest:digest,version:text(19)})),
  freeze:closed(Schema.Struct({session:Session,version:text(19),targetControllerId:uuid,targetSessionId:text(256),hostId:uuid})),
  activate:closed(Schema.Struct({session:Session,version:text(19)})),
}
export const ImportPresentation=defineIpc({id:"writhelm-opencode.import",methods:{
  view:{input:ImportInputs.view,output:Reply},start:{input:ImportInputs.start,output:Reply},
  answer:{input:ImportInputs.answer,output:Reply},
  cleanup:{input:ImportInputs.cleanup,output:Reply},checkpoint:{input:ImportInputs.checkpoint,output:Reply},
  recoverCheckpoint:{input:ImportInputs.checkpoint,output:Reply},
  decline:{input:ImportInputs.decline,output:Reply},
  freeze:{input:ImportInputs.freeze,output:Reply},activate:{input:ImportInputs.activate,output:Reply},
}})
/** Native GUI/main only. A rendered acknowledgement does not submit an owner decision. */
export const PresentationRequest=closed(Schema.Struct({session:Session,
  language:Schema.optional(text(12).check(Schema.isPattern(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-[0-9]{3})?$/)))}))
export const PresentationShown=closed(Schema.Struct({session:Session,requestId:uuid,requestDigest:digest,packetDigest:digest,
  language:text(12).check(Schema.isPattern(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-[0-9]{3})?$/))}))
export const ApprovalPresentation=defineIpc({id:"writhelm-opencode.approval-presentation",methods:{
  requested:{input:PresentationRequest,output:Reply},
  shown:{input:PresentationShown,output:Reply},
}})
export const PlannerIncidentInput=closed(Schema.Struct({session:Session,
  stage:Schema.Literals(["approval-poll","approval-render","approval-ack","review-operation","owner-order"]),
  code:text(64).check(Schema.isPattern(/^[A-Z_]{1,64}$/)),reference:Schema.optional(text(1024))}))
export const PlannerIncident=defineIpc({id:"writhelm-opencode.planner-incident",methods:{
  report:{input:PlannerIncidentInput,output:Reply},
}})
const draftComments=Schema.Array(Schema.Struct({itemId:uuid,text:text(4096)})).check(Schema.isMaxLength(MAX_REVIEW_COMMENTS))
const draftRef={session:Session,requestId:uuid,requestDigest:digest,packetDigest:digest}
export const DraftInputs={
  load:closed(Schema.Struct(draftRef)),
  save:closed(Schema.Struct({...draftRef,expectedDigest:text(64).check(Schema.isPattern(/^(|[a-f0-9]{64})$/)),
    comments:draftComments,reason:text(4096)})),
}
export const ReviewDrafts=defineIpc({id:"writhelm-opencode.review-drafts",methods:{
  load:{input:DraftInputs.load,output:Reply},save:{input:DraftInputs.save,output:Reply},
}})
export const OwnerModelChoice=closed(Schema.Struct({
  providerID:text(256),
  id:text(256),
  variant:Schema.NullOr(text(128)),
}))
export const OwnerOrderInputs={
  view:Inputs.status,
  select:closed(Schema.Struct({session:Session,proposalId:uuid,proposalDigest:digest,expectedDecision:text(64)})),
  selectModel:closed(Schema.Struct({
    session:Session,proposalDigest:digest,expectedModelDigest:text(64),
    scope:Schema.Literals(["global","task"]),taskId:Schema.optional(uuid),
    model:Schema.NullOr(OwnerModelChoice),requireVision:Schema.optional(Schema.Boolean),
  })),
  /** P71 service launch: the window asks the service to start the plan it rendered. The window
   * pins only the exact proposal id/digest of that render — never a worker, credential or
   * admission claim; the main boundary re-reads the fresh view and requires the owner decision
   * to already cover this exact proposal before any wake crosses to the serve. */
  launch:closed(Schema.Struct({session:Session,proposalId:uuid,proposalDigest:digest})),
  /** P72 implementation status: the window polls the same serve-side owner-order RPC for a
   * read-only D10 projection of the selected order (per-task canonical assignment states, worker
   * identities, last event times, hold counts). The window pins only its session; the serve
   * derives everything else from the authenticated binding, and nothing it returns is authority. */
  status:closed(Schema.Struct({session:Session})),
  /** P72 owner dispatch hold/release: stop starting NEW workers for the rendered order (hold)
   * or lift the hold and nudge the dispatch loop (release). The window pins only the decision
   * digest it rendered; the serve re-validates the binding and CAS before any write. Running
   * workers are never interrupted by this path. */
  hold:closed(Schema.Struct({session:Session,expectedDecision:text(64)})),
  release:closed(Schema.Struct({session:Session,expectedDecision:text(64)})),
  /** P72 owner assignment control: pause/resume/stop the assignment(s) of one selected task
   * through the canonical state machine. The window pins its rendered decision digest and the
   * task; the serve re-validates both, then issues the transition command — the service's own
   * prior-state validation stays the only authority, and a refusal changes nothing. */
  control:closed(Schema.Struct({session:Session,expectedDecision:text(64),taskId:uuid,
    transition:Schema.Literals(["pause","resume","stop"])})),
}
export const OwnerOrderOpenShown=closed(Schema.Struct({session:Session,token:uuid}))
export const OwnerOrderPresentation=defineIpc({id:"writhelm-opencode.owner-order",methods:{
  view:{input:OwnerOrderInputs.view,output:Reply},
  select:{input:OwnerOrderInputs.select,output:Reply},
  selectModel:{input:OwnerOrderInputs.selectModel,output:Reply},
  launch:{input:OwnerOrderInputs.launch,output:Reply},
  status:{input:OwnerOrderInputs.status,output:Reply},
  hold:{input:OwnerOrderInputs.hold,output:Reply},
  release:{input:OwnerOrderInputs.release,output:Reply},
  control:{input:OwnerOrderInputs.control,output:Reply},
  requested:{input:OwnerOrderInputs.view,output:Reply},
  shown:{input:OwnerOrderOpenShown,output:Reply},
}})
/** Desktop human-interface planner registration (H1-PLANNER-REGISTRATION-001). The window names
 * only the primary session it wants registered — never a serve URL, credential, folder or grant:
 * the main process fills this app's own serve's endpoint and password itself, and the serve-side
 * registration RPC plus the service control plane independently re-read that serve (session
 * exists, agent primary, directory matches) before any binding is written. Registration is only
 * reachable through this interface path; no writhelm_* tool can invoke it. availability is the
 * window's one-shot context probe: it reports whether this installation can register the app's
 * own serve at all (trusted automatic root plus that serve's credentials), never a grant.
 * Task E adds the draft-first project surfaces: projectOpen is the project-window sensor (the
 * main boundary resolves the canonical project, silently retains an EMPTY unregistered one and
 * reports an offer-needed state for a non-empty one — never the other way round), and
 * projectRegister is the explicit registration-offer consent for the named directory. The
 * window still names only a directory; no serve credential, URL or session crosses to it. */
export const PlannerRegistrationInput=closed(Schema.Struct({session:Schema.Struct({
  id:text(132),directory:text(4096)})}))
export const PlannerRegistrationAvailability=closed(Schema.Struct({}))
export const PlannerProjectInput=closed(Schema.Struct({directory:text(4096)}))
/** P2 (H1-PLANNER-REGISTRATION-001, owner approval 2026-12-20): one chat's settled
 * registration state. The main boundary projects it into the session's own plugin storage
 * (key `registration.<sessionID>`, the SDK's documented per-session dynamic-key pattern)
 * at the moment the redemption settles; the window opens the same key reactively, so the
 * state lives in the opencode server's storage and the bridge stays a channel for actions,
 * never for state. The states are exactly the ones the status surface surfaced from the
 * former polling window. */
export const RegistrationStates=["unknown","planner","unregistered","unavailable","error-unresolved"] as const
export const RegistrationState=Schema.Struct({state:Schema.Literals(RegistrationStates)})
export type RegistrationStateValue=typeof RegistrationState.Type["state"]
export const PlannerRegistrationIpc=defineIpc({id:"writhelm-opencode.planner-registration",methods:{
  register:{input:PlannerRegistrationInput,output:Reply},
  availability:{input:PlannerRegistrationAvailability,output:Reply},
  projectOpen:{input:PlannerProjectInput,output:Reply},
  projectRegister:{input:PlannerProjectInput,output:Reply},
  sessionStatus:{input:PlannerRegistrationInput,output:Reply},
  redeemRetry:{input:PlannerRegistrationInput,output:Reply},
}})
/** E-g-6 lifecycle surface (owner-approved 2026-12-18): the renderer reads the installation's
 * managed-service instances and may request exactly the pinned installation CLI's fixed
 * management actions. The renderer never names an executable, a path or arguments — only this
 * enum crosses for actions; the main process owns the pinned CLI path (from the installation's
 * own environment manifest) and the fixed argv, spawns without a shell and logs every call. */
export const PlannerServiceStatusInput=closed(Schema.Struct({directory:text(4096)}))
export const PlannerServiceActionInput=closed(Schema.Struct({action:Schema.Literals(["stop","retry","recover"])}))
export const PlannerServiceIpc=defineIpc({id:"writhelm-opencode.planner-service",methods:{
  status:{input:PlannerServiceStatusInput,output:Reply},
  action:{input:PlannerServiceActionInput,output:Reply},
}})
/** E-g-1 single bridge channel (H1-PLANNER-REGISTRATION-001): every gui→main call that used to
 * cross its own Ipc token now crosses one versioned envelope — {v, method, payload} — over one
 * Ipc id. The method string is `<token>.<method>` of the former per-contract surface; the payload
 * keeps the ORIGINAL per-method input schema, validated by our own dispatch on the main side and
 * our own wrapper on the gui side instead of per-token host codecs: a host that renames, adds or
 * drops one surface now breaks one row of one table instead of a schema wired into the bridge,
 * and `v` migrates the envelope shape without ever opening a second channel. */
export const BridgeVersion=1
export const BridgeEnvelope=closed(Schema.Struct({
  v:Schema.Literals([BridgeVersion]),
  method:text(96).check(Schema.isPattern(/^[a-z][a-z0-9-]{0,63}\.[a-zA-Z][a-zA-Z0-9]{0,63}$/)),
  payload:Schema.Unknown}))
export type BridgeEnvelope=typeof BridgeEnvelope.Type
export const Bridge=defineIpc({id:"writhelm-opencode.bridge",methods:{
  call:{input:BridgeEnvelope,output:Reply}}})
/** The one runtime table of envelope methods — the whole wire surface after the E-g-1 collapse.
 * Rows are the former per-contract input schemas; the main-side dispatch and the gui-side wrapper
 * both validate against the same row, and main's registration refuses any handler without one,
 * so a method can never exist on one side of the bridge and not the other. */
type BridgeInputCodec=Parameters<typeof Schema.decodeUnknownSync>[0]
export const BridgeMethods:Readonly<Record<string,BridgeInputCodec>>={
  "review.status":Inputs.status,"review.connect":Inputs.connect,"review.pending":Inputs.pending,
  "review.open":Inputs.open,"review.answer":Inputs.answer,"review.reconcile":Inputs.reconcile,
  "review.rotate":Inputs.rotate,"review.setup":Inputs.setup,"review.dismiss":Inputs.dismiss,
  "review.workList":Inputs.workList,"review.workOpen":Inputs.workOpen,"review.workBody":Inputs.workBody,
  "import.view":ImportInputs.view,"import.start":ImportInputs.start,"import.answer":ImportInputs.answer,
  "import.cleanup":ImportInputs.cleanup,"import.checkpoint":ImportInputs.checkpoint,
  "import.recoverCheckpoint":ImportInputs.checkpoint,"import.decline":ImportInputs.decline,
  "import.freeze":ImportInputs.freeze,"import.activate":ImportInputs.activate,
  "approval-presentation.requested":PresentationRequest,"approval-presentation.shown":PresentationShown,
  "planner-incident.report":PlannerIncidentInput,
  "review-drafts.load":DraftInputs.load,"review-drafts.save":DraftInputs.save,
  "owner-order.view":OwnerOrderInputs.view,"owner-order.select":OwnerOrderInputs.select,
  "owner-order.selectModel":OwnerOrderInputs.selectModel,
  "owner-order.launch":OwnerOrderInputs.launch,
  "owner-order.status":OwnerOrderInputs.status,
  "owner-order.hold":OwnerOrderInputs.hold,"owner-order.release":OwnerOrderInputs.release,
  "owner-order.control":OwnerOrderInputs.control,
  "owner-order.requested":OwnerOrderInputs.view,"owner-order.shown":OwnerOrderOpenShown,
  "planner-registration.register":PlannerRegistrationInput,
  "planner-registration.availability":PlannerRegistrationAvailability,
  "planner-registration.projectOpen":PlannerProjectInput,
  "planner-registration.projectRegister":PlannerProjectInput,
  "planner-registration.sessionStatus":PlannerRegistrationInput,
  "planner-registration.redeemRetry":PlannerRegistrationInput,
  "planner-service.status":PlannerServiceStatusInput,
  "planner-service.action":PlannerServiceActionInput,
}
export type Input<K extends keyof typeof Inputs> = (typeof Inputs)[K]["Type"]
export const reply = (code: Code = "OK", fields: Partial<Reply> = {}): Reply => ({ ok: code === "OK", code, handle: "", bundleJSON: "", pageJSON: "", resultJSON: "", pending: false, ...fields })
export class Fault extends Error { constructor(readonly code: Code) { super(code) } }
export function requireThat(ok: unknown, code: Code = "INVALID_INPUT"): asserts ok { if (!ok) throw new Fault(code) }
