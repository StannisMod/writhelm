// SPDX-License-Identifier: AGPL-3.0-only
import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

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
export const Inputs = {
  status: closed(Schema.Struct({ session: Session })),
  connect: closed(Schema.Struct({ session: Session })),
  pending: closed(Schema.Struct({ session: Session, cursor: text(36) })),
  open: closed(Schema.Struct({ session: Session, requestId: uuid, requestDigest: digest, packetDigest: digest })),
  answer: closed(Schema.Struct({ session: Session, handle: uuid, choice: Schema.Literals(["approve", "reject", "changes-required"]), reason:Schema.optional(text(4096)), comments: Schema.Array(Schema.Struct({ itemId: uuid, text: text(4096) })).check(Schema.isMaxLength(16)) })),
  reconcile: closed(Schema.Struct({ session: Session })), rotate: closed(Schema.Struct({ session: Session })),
  setup: closed(Schema.Struct({ session: Session, origin: text(4096) })),
  dismiss: closed(Schema.Struct({ session: Session, handle: text(36) })),
  workList: closed(Schema.Struct({ session: Session, family: Schema.Literals(WorkListFamilies), cursor: text(36) })),
  workOpen: closed(Schema.Struct(workSelector)),
  workBody: closed(Schema.Struct({ ...workSelector, bodyDigest: digest })),
}
export const Review = Ipc.define({ id: "writhelm-opencode.review", methods: {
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
export const ImportPresentation=Ipc.define({id:"writhelm-opencode.import",methods:{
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
export const ApprovalPresentation=Ipc.define({id:"writhelm-opencode.approval-presentation",methods:{
  requested:{input:PresentationRequest,output:Reply},
  shown:{input:PresentationShown,output:Reply},
}})
export const PlannerIncidentInput=closed(Schema.Struct({session:Session,
  stage:Schema.Literals(["approval-poll","approval-render","approval-ack","review-operation","owner-order"]),
  code:text(64).check(Schema.isPattern(/^[A-Z_]{1,64}$/)),reference:Schema.optional(text(1024))}))
export const PlannerIncident=Ipc.define({id:"writhelm-opencode.planner-incident",methods:{
  report:{input:PlannerIncidentInput,output:Reply},
}})
const draftComments=Schema.Array(Schema.Struct({itemId:uuid,text:text(4096)})).check(Schema.isMaxLength(16))
const draftRef={session:Session,requestId:uuid,requestDigest:digest,packetDigest:digest}
export const DraftInputs={
  load:closed(Schema.Struct(draftRef)),
  save:closed(Schema.Struct({...draftRef,expectedDigest:text(64).check(Schema.isPattern(/^(|[a-f0-9]{64})$/)),
    comments:draftComments,reason:text(4096)})),
}
export const ReviewDrafts=Ipc.define({id:"writhelm-opencode.review-drafts",methods:{
  load:{input:DraftInputs.load,output:Reply},save:{input:DraftInputs.save,output:Reply},
}})
export const OwnerOrderInputs={
  view:Inputs.status,
  select:closed(Schema.Struct({session:Session,proposalId:uuid,proposalDigest:digest,expectedDecision:text(64)})),
}
export const OwnerOrderPresentation=Ipc.define({id:"writhelm-opencode.owner-order",methods:{
  view:{input:OwnerOrderInputs.view,output:Reply},
  select:{input:OwnerOrderInputs.select,output:Reply},
}})
/** The app's ServerRef.id of this plugin's contributed native server entry (the GUI bundle
 * registers Server entry id "native"; the host keys plugin servers `${plugin}:${id}`, and this
 * package's name is writhelm-opencode). Governed planner chats live on that serve, so desktop
 * IPC session checks accept exactly it or the app's own "sidecar" — nothing else. */
export const NATIVE_SERVER_ID="writhelm-opencode:native"
/** Desktop governed-planner entry. The window only passes its current view's preferred
 * directories; native-main intersects them with the enrollment-custody governed set and performs
 * the one original governed creation. No window input can name a session id, grant, folder
 * outside the governed set or a second native effect. nativeServer takes no input at all: it
 * surfaces the installation's own registered native serve for the app's server list, because
 * governed chats must live on the serve the service's enrollment actually observes (the
 * desktop app's own managed serve is a satellite and cannot host them). landing reports where
 * the user landed: an admitted planner chat (custody binding for its exact id) and a chat
 * outside the governed set are reported as-is, never replaced; an ordinary chat inside an
 * enrolled governed project is replaced by the one governed creation for that exact directory —
 * the desktop equivalent of the TUI, where every new session is the planner. The reported
 * session is verified before any decision, and the creation target always comes from the
 * verified directory intersected with the governed set. */
export const PlannerSessionInputs={
  create:closed(Schema.Struct({directories:Schema.Array(text(4096)).check(Schema.isMaxLength(8))})),
  nativeServer:closed(Schema.Struct({})),
  landing:closed(Schema.Struct({session:Session})),
}
export const PlannerSession=Ipc.define({id:"writhelm-opencode.planner-session",methods:{
  create:{input:PlannerSessionInputs.create,output:Reply},
  nativeServer:{input:PlannerSessionInputs.nativeServer,output:Reply},
  landing:{input:PlannerSessionInputs.landing,output:Reply},
}})
/** Desktop human-interface planner registration (H1-PLANNER-REGISTRATION-001). The window names
 * only the primary session it wants registered — never a serve URL, credential, folder or grant:
 * the main process fills this app's own serve's endpoint and password itself, and the serve-side
 * registration RPC plus the service control plane independently re-read that serve (session
 * exists, agent primary, directory matches) before any binding is written. Registration is only
 * reachable through this interface path; no writhelm_* tool can invoke it. */
export const PlannerRegistrationInput=closed(Schema.Struct({session:Schema.Struct({
  id:text(132),directory:text(4096)})}))
export const PlannerRegistrationIpc=Ipc.define({id:"writhelm-opencode.planner-registration",methods:{
  register:{input:PlannerRegistrationInput,output:Reply},
}})
export type Input<K extends keyof typeof Inputs> = (typeof Inputs)[K]["Type"]
export const reply = (code: Code = "OK", fields: Partial<Reply> = {}): Reply => ({ ok: code === "OK", code, handle: "", bundleJSON: "", pageJSON: "", resultJSON: "", pending: false, ...fields })
export class Fault extends Error { constructor(readonly code: Code) { super(code) } }
export function requireThat(ok: unknown, code: Code = "INVALID_INPUT"): asserts ok { if (!ok) throw new Fault(code) }
