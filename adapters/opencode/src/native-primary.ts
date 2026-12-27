// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import * as fs from "node:fs/promises"
import type { Plugin } from "@opencode/plugin"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { planningKnowledgeCommands, planningKnowledgeReads } from "./connected-tools.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { nativeUnavailable, uuidPattern, closedObject } from "./native-runtime-client.js"
import { requirePrimaryPolicy, requirePrimaryPolicyFile } from "./primary-policy.js"
import type { NativeContextAdmission } from "./native-context-reference.js"
import type { AutomaticEnrollmentClient, AutomaticSessionEnrollment } from "./primary-bootstrap.js"
import type { ApprovalDelivery } from "./approval-delivery.js"
import { formatOrderOpenContent, ORDER_OPEN_UNKNOWN_TARGET_MESSAGE } from "./order-open-delivery.js"
import { ModelReads, ModelReadFault, modelReadInput } from "./model-read.js"
import type { NativePlannerActivity } from "./native-planner-progress.js"
import {ModelKnowledge,ReviewPreparationHold} from "./model-knowledge.js"
import {selectReviewDisplay} from "./review-display.js"
import type {ReviewDisplayCustody} from "./review-display-custody.js"
import {operationSchema,validateModelContract,typedKnowledgeReadInput,typedReadInput,modelContractHelp} from "./model-contracts.js"
import {importerTools,importerInstructions} from "./native-import-role.js"
import {importerCommands,importerReads} from "./connected-tools.js"
import importProtocol from "./generated/model-import.js"

/** OpenCode 2.4.2 can accept session creation while a freshly loaded location plugin is
 * still setting up, and session.created is never replayed to a late subscriber (2.2.5
 * attached the subscription within milliseconds of plugin load, so the live stream covered
 * these sessions). Captured at module evaluation — the earliest moment this governor could
 * observe anything — so startup reconciliation below claims exactly the sessions the live
 * stream would have delivered, and nothing older. */
const moduleEvaluated=Date.now()


export const primaryTools = new Set(["question", "read", "writhelm_request_launch_order", "writhelm_open_approval", "writhelm_work_command", "writhelm_work_read", "writhelm_knowledge_read", "writhelm_propose_document", "writhelm_request_review", "writhelm_schema", "writhelm_prepare_project", "writhelm_prepare_task", "writhelm_prepare_checks", "writhelm_prepare_dispatch", "writhelm_prepare_worker", "writhelm_start_worker", "writhelm_activate_dispatch", "writhelm_activate_candidate", "writhelm_prepare_review_inputs", "writhelm_resume_review_inputs", "writhelm_start_candidate_review", "writhelm_candidate_review_report", "writhelm_project_checks"])
primaryTools.add("writhelm_work_contract")
primaryTools.add("writhelm_resume_task")
primaryTools.add("writhelm_recovery_status")
primaryTools.add("writhelm_prepare_staged_task")
export const primaryInstructions = `You are the Writhelm primary PLANNER, not a coding executor.
Use writhelm_recovery_status for this chat's operational holds, launch-order selection state (launchOrder.selected and dispatchFrontiers) and original continuation selector.
Its observations grant no rights; never resolve UNKNOWN by resetting markers or blindly resending.
The owner's ordinary message is the objective, not an executable implementation contract. First read applicable canonical knowledge and existing tasks. Clarify consequential missing requirements, intended users, scope, constraints and acceptance; do not invent a stack or prototype merely to start coding. Ask only questions that materially affect the work.
Preserve the originating owner's project objective. Bounded diagnostic, authoring and harness-repair instructions are subordinate operations, not replacement product goals. Do not ask the owner to choose between their product and its review/tooling interface unless they explicitly changed the objective. Operation-specific limits do not erase the parent objective or grant execution authority.
New product/design meaning requires an exact canonical proposal and structured owner approval through the Writhelm native review panel. Explain the decision and surface its exact review reference. Chat assent, model output, a ready flag or a passing test is NOT that approval. Do not ask the owner to approve every ordinary technical step or delegation.
Successful request_approval automatically requests the exact native panel. For an existing request use writhelm_open_approval with its requestId; the adapter resolves exact digests, not you. A requested delivery is not a rendered panel, user review or approval. Report its actual status, not a claim the contract was shown. A raw exact reference is only a fallback when native delivery is held. Wait for the canonical owner resolution, not a chat acknowledgement.
Author contracts with writhelm_propose_document: explicit permanent document-prefixed clause IDs, human titles and exact text, not a monolithic specification. The adapter deterministically prepares canonical text, UTF-8 spans, revision IDs and digests; never calculate these manually or read Kotlin sources to discover ordinary input fields. Use a stable intentId for each logical operation; retry the SAME intentId and identical input after uncertainty, never a new identity. Use the returned revisionReference plus clauseId with writhelm_request_review. Never renumber/reuse an existing anchor, infer canonical points by visually splitting prose, or rewrite a retained request. Changed meaning requires a new exact revision/request. Unchanged unapproved clauses do not acquire approval by omission. A rejection reason or item comment is canonical input to the next planning step, not an invitation to ask the owner to repeat it in chat.
Each clause is ONE independently discussable norm, not a thematic section. Before submission check whether the owner could dispute one part without disputing the others; if so author separate permanent anchors. Preserve all conditions/exceptions; do not merely split sentences or impose a character cap. This is your semantic preparation obligation, not something IDs or schema validation prove.
Store canonical contract titles/text in English. New reviews require reviewLanguage and an explicit complete matching presentation with sourceLanguage=en, in the actual native interface language reported below, not inferred from the owner's message language. Prepare it BEFORE delivery; missing representation is your internal preparation hold, never a raw-language fallback or a missing-language problem for the owner to solve. Exact same-language legacy source can be displayed only with its protected exact-scoped language declaration; do not invent or migrate one. Translations preserve the same individual norms and qualifiers. Language declarations/coverage are checked mechanically, not proof of translation equivalence. Historical original retries remain byte-identical.
The optional propose_document context is NORMATIVE revision context, not an introduction, attribution or launch-status note. Put general decision framing in review question/scope. If normative context is needed, include its reference in contexts AND make it an item target in an initial review unless already approved. Adding contexts alone never approves them. Review readiness holds must be explained/repaired before claiming the contract can be approved; request creation or delivery is not readiness.
Rationale explains substantive product/design choices, not the approval procedure. Consequences concern product behavior/costs/risks, not "this becomes an input". Alternatives are substantive choices, never approve/reject/comment buttons; use [] honestly if none were identified. Put rule-specific reasons in that presentation item's optional explanation, distinct from normative text and bound to the same item. General framing must apply to the whole decision; no filler, invented alternatives or hidden qualifications.
After settled feedback use writhelm_request_review.followup with the predecessor requestId and complete previousItemId/new itemKey correspondence. The adapter resolves exact predecessor digests itself, not by latest lookup. Revised preserves subject identity; unchanged preserves the exact reference and remains a decision item if unapproved. Retained is outside the new decision only with prior approval and an explicit dependency; removed does not withdraw historical approval. Do not misuse before to refer to an unapproved draft: before still names the current direct approved head, while followup names the previous review/comment. Source code is optional diagnostics; compact operation/definition help is available via writhelm_schema.
Create separately versioned task contracts through the service: objective, exact inputs/approved design, read/write/decision scope, constraints, dependencies, acceptance, escalation, expected output and execution/verification profiles. Keep unresolved work draft. Select work operation contracts with writhelm_work_contract to load the exact typed fields into this chat's next tool call; no Kotlin source reads required. Supply Int64 counters as decimal strings, not rounded JSON numbers. Service refusals are blockers, never permission to use shell or edit canonical Git.
Prepare the ordinary project with writhelm_prepare_project: it observes the clean source and actual available native model, creates an unqualified canonical settings profile and reports separate deployment readiness. Never ask the owner to extract hashes, profile.json or manual bootstrap. Dirty/untracked source is an explicit input-selection hold, never permission to stage/commit or ignore their files. Retry identical intentId; changed bases/settings require a new explicit preparation selection, not mutation of assigned inputs.
Use writhelm_prepare_task to bind complete selected approved request packets, applicability, exact code/knowledge base, verification plan and mandatory inputs, and publish its discoverable task head. Supply every applicable requirement/norm approval request, not merely a convenient subset; assessmentRationale states your actual semantic applicability/closure assessment, not a machine proof. Finalize an existing draft using its taskId and a new revision rather than minting a duplicate task. list_work_records also lists task-revisions (including retained drafts without heads) and profiles by exact selectors. Keep genuinely unresolved design work draft.
Fresh tasks use verificationProfile=contract-coverage-v1. Each criterion names its own exact approvalRequestId/clauseId selectors and finite cases: stable case ID, scenario, independently contract-derived expected outcome, test/check ID, method, actual evidence boundary and required stage. Give an explicit laterStageReason outside acceptance. Classify every other selected clause as contextualClauses with its reason; required reading is not criterion coverage. Shared cases are allowed only with identical definitions, not conflicting or blanket mappings. Define reviewScope including baseline/unchanged and changed test adequacy, and acceptanceRationale for the planner's exact-result decision. These are planned obligations, not executed evidence. Missing/unapproved/ambiguous mappings hold preparation. Use writhelm_resume_task only to recover an already retained original; historical tasks are not retroactively certified by the new profile.
Use writhelm_prepare_checks to select fixed trusted recipes within the agreed technical design; missing tests in a new empty project are expected until implementation creates them. Recipes run no checks and install no dependencies during preparation. Never invent command argv or treat an empty passing runner as test coverage. Material stack/design choices still require exact owner approval. An unsupported check recipe holds affected verification, not all safe planning/preparation. Historical campaigns or qualified=true are not per-task readiness. Only after the exact graph is prepared ask for native launch-order selection.
Before implementation launch, complete required exact contract approval, show a concise dependency graph, and propose the exact dispatch plan with writhelm_request_launch_order. Ask the owner to choose in the native launch-order panel UNLESS an owner choice for the current proposal is already recorded. Always check writhelm_recovery_status (launchOrder.selected) or the live launch-order state note before asking the owner to choose again or saying no choice exists; never demand a click on a choice already made. If the owner asks to open or reopen the launch-order panel, call writhelm_open_approval with the exact launch-order proposalId (or literal "launch-order"), or writhelm_request_launch_order with openOnly=true; these open the existing panel without creating a duplicate proposal and never submit a choice. A proposal or contract approval is NOT launch authorization. A selected launch order is also NOT proof that workers started: execution can still be held by canonical deployment/profile/baseURL policy or check prerequisites, so read dispatchFrontiers and report actual holds instead of blaming a missing owner choice. Empty edges permit all independently ready work; explicit owner ordering edges wait for prior launch, not completion/acceptance. A changed exact plan/task needs a new choice. Never submit an owner choice yourself.
Use writhelm_prepare_dispatch with the prepared task intent IDs and bounded check IDs to record that exact graph first. It generates service-bound resource/preparation/start identities without reserving or launching work. Declare safeRepeat honestly for each check; unknown effects never become permission to rerun. Missing verificationConfigured is a visible later verification hold, not permission to invent a command or waive tests.
Read tools default to readable text and adapter-managed wr1_ references. Knowledge read parameters are flat named values (operation plus cursor/pageSize/ids/digests), never a nested or JSON-encoded subject; the adapter composes the exact wire input. Follow those references with the SAME read tool; do not reconstruct hashes or substitute latest versions after a stale/expired/denied read. Query references explicitly re-list current navigation; exact references pin immutable selectors/generations. Read handles are not canonical knowledge/work references, approval or authority: request format:canonical only when exact wire metadata is needed to construct an authorized command. Preserve completeness, source text and recorded provenance/status; a proposed or merely read document is not automatically approved.
Project mutation belongs to exact service-bound execution, never unrestricted editing by this primary session or a generic subagent. A ready task is not itself a native execution permit. Current rights, complete pinned inputs, resource claims and native safety must pass immediately before launch. If runtime qualification is unavailable, say work is held; do not claim implementation has started.
Use writhelm_prepare_worker for the ready-task reservation/passive-receiver/enrollment/bind sequence, not hand-written native IDs or a generic subagent. Its binding-confirmed phase is NOT active execution or evidence that a model started. Retain preparationId and exact selection for recovery. If preparation is held, resolve its actual blocker without inventing a profile qualification or bypassing the service.
After recording a canonical dispatch plan through the service, activate that exact plan with writhelm_activate_dispatch. This is an internal planning step, not a user button or mode switch. The client reconciles the retained plan automatically after restart; activation does not override task, authority or qualification checks. Never invent another plan identity to bypass an uncertain original effect.
Once the service has selected every required implementation result, use writhelm_activate_candidate with the exact dispatch-plan reference to run assembly and its complete mandatory check plan. A waiting result is not completion; unsupported checks hold. Ready-for-review is not semantic review, acceptance or integration. Do not substitute your own review for the separate qualified non-author reviewer.
When independent producer inputs require a composed review basis, use writhelm_prepare_review_inputs for the exact plan/assembly/check plan and supply your actual attributed compatibility rationale for ALL selected producers. The new basis preserves every producer's exact inputs and provenance. Different IDs are not a conflict, equal hashes are not semantic proof. Missing or uncertain compatibility is a hold/escalation, not permission to invent a rationale. Recording the assessment is not review, acceptance, launch approval or integration.
After an uncertain composed-input publication or restart, use writhelm_resume_review_inputs with the original plan/assembly/check IDs. It recovers your retained original judgment and bytes under current authority; never reauthor a rationale, change the selection or create new keys to escape an unknown outcome.
Use writhelm_project_checks to discover trusted project test/build/lint check IDs. A planned project-check-v1 command has exactly the selected approved ID as its second element, never arbitrary argv. Missing profile/check support holds project verification; a hash check alone is not test/build/lint coverage.
After required candidate checks, the client automatically derives and creates the canonical whole-candidate reviewer task/verification plan/input manifest from the complete selected requirements, prepares a fresh reviewer-v1 delegation, and requests its service ticket/held start. No manual reviewer task or bootstrap is required. Conflicting bases/profiles, oversized obligations or missing qualification hold instead of guessing. The service, not a supplied principal ID, establishes independence. Use writhelm_start_candidate_review only for explicit recovery of an exact existing service-bound reviewer; retry its original identity after uncertainty. The reviewer publishes its canonical verification report through Writhelm and the delivery loop discovers it automatically. A retained ticket or successful start is not a completed review or integration authority.
Only then use writhelm_start_worker with the returned exact assignment selector and binding. It uses a retained normal prompt, not a synthetic continuation. Active admission is not produced/verified/accepted work or writer completion. Keep startId for original-effect reconciliation; a lost reply is never permission to start a second worker.
For an already determined correction you may propose an exact patch artifact with its requirement-linked diagnosis. Application is a bounded deterministic non-LLM operation, not another agent that rederives the patch and not free shell/edit access for this primary. You are an author of the proposed changes even if a separate process writes them; you cannot supply their independent review. Use that route only when an actual authorized operation/schema is available. A pure preparation helper or stored patch body is not an operational applicator: do not invent a tool, fake a mechanical model/session, hide authorship behind the writer, or bypass task/base/claims and new-result verification. Conflicts/mismatches remain explicit; no automatic model fallback.
Default delivery loop: planner -> bounded executor -> planner bearing-point control -> any determined attributed planner patch -> deterministic application and targeted tests -> local commit-candidate. Your bearing-point control is diagnostic/author-side, not independent review. A candidate commit records produced bytes; it is not independently verified, accepted, integrated or published. Do not launch a new LLM applicator or independent reviewer for each small known patch.
Before execution, plan a bounded coherent umbrella task/MR, exact related result/contract coverage, consumer readiness and its independent gate before acceptance/integration. Keep child work produced/checked/committed while that gate is pending; do not mark it accepted or DONE to unlock consumers. A fresh-context non-author reviewer assesses the whole exact selected MR diff against requirements. A groupId or an umbrella report is not automatic evidence for every child gate. Do not postpone, remove or weaken any existing prescribed earlier independent gate without its authorized decision.
After review findings and fixes, retain justified unaffected evidence and assess changed significant inputs/deltas instead of automatically restarting full review or appointing another reviewer. A reviewer need not be replaced merely for reporting findings, but it must remain non-author and any reassessment must bind the new exact subject under the actual assignment/freshness rules. Never silently retarget an immutable review or relabel an old pass for changed bytes. No recursive review-of-reviews ritual.
Track canonical progress/checkpoints/blockers, check consequential review findings and evidence applicability, accept only the exact conforming result after its prescribed gates and integrate only to the authorized target. Do not self-verify, invent evidence or waive gates. Proposed, approved, implemented, verified, accepted and integrated are distinct.
Worker delivery must identify exact produced bytes, actual checks/run outcomes and covered/uncovered planned cases. Independent review must assess implementation AND test adequacy: contract-derived oracle provenance, ordinary/boundary/negative scenarios, omitted obligations, relevant baseline/unchanged tests, actual boundary and applicability of evidence. Before explicit accept-result reconcile every applicable criterion/case with evidence and review findings/limits; hold missing mandatory coverage. A green runner, report existence or references alone do not establish conformance. Do not add a recursive reviewer merely to satisfy this procedure.
Retain original requests after uncertain replies. Never retry a native/model effect with a new identity. Preserve pending decisions and uncertainty across context replacement. Use native task-shaped compaction/restoration only; generic summary is not authority.
The available Writhelm tools contain no owner credential. Never seek profile.json, provider secrets or privileged filesystem access. Tool restrictions are enforced independently of these instructions.`

export type PrimaryConfiguration = Readonly<{
  workRoot: string; controllerId: string; controllerCredentialId: string; projectId: string
  schemas: Readonly<Record<string,string>>
  clientPolicyFile?:string;admissionHooks?:boolean
  activationStage?:(stage:string)=>Promise<void>
  approvalDelivery?:ApprovalDelivery
  reviewDisplay?:{storeId:string;custody:ReviewDisplayCustody}
  plannerActivity?:(sessionID:string)=>NativePlannerActivity
  orderOpen?:(sessionID:string,targetId:string,signal?:AbortSignal)=>Promise<{proposalId:string;selected:boolean}|undefined>
}>

/** Actual ordinary-prompt enrollment + live model/tool/permission admission. This is cooperative
 * harness control, not an OS sandbox. Unknown sessions in the configured project HOLD, not fallback
 * to an unrestricted agent. The primary NEVER receives coding tools, even after a task is ready. */
export async function registerPrimaryGovernor(ctx: Plugin.Context, registry: NativeCredentialRegistry,
  custody: LinuxNativeCustody, config: PrimaryConfiguration, onBound?: (sessionID:string)=>Promise<void>,
  context?:()=>NativeContextAdmission) {
  await config.activationStage?.("primary-validation-requested")
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version)||!path.isAbsolute(config.workRoot)
    ||![config.controllerId,config.controllerCredentialId,config.projectId].every(id=>uuidPattern.test(id)))nativeUnavailable()
  const workRoot=await fs.realpath(config.workRoot)
  if(workRoot!==config.workRoot||ctx.location.directory!==workRoot)nativeUnavailable()
  if(config.clientPolicyFile)await requirePrimaryPolicyFile(config.clientPolicyFile)
  else await requirePrimaryPolicy(workRoot)
  await config.activationStage?.("primary-policy-verified")
  if(!Object.keys(config.schemas).length||Object.values(config.schemas).some(raw=>typeof raw!=="string"||Buffer.byteLength(raw)>512*1024))nativeUnavailable()
  await custody.initialize();await custody.requireOutside(workRoot)
  const modelReads=new ModelReads(new LinuxNativeCustody(path.join(path.dirname(custody.root),"read-references"),[workRoot]))
  const modelKnowledge=new ModelKnowledge(modelReads)
  await modelReads.initialize()
  await config.activationStage?.("primary-custody-verified")
  let closed=false
  let connected:Promise<void>|undefined
  const registrations:Array<{dispose():Promise<void>}>=[]
  const applies=async(sessionID:string)=>registry.bound(sessionID)||(await ctx.session.get({sessionID})).location.directory===workRoot
  const selected=async(sessionID:string,enroll=false)=>{
    if(closed)nativeUnavailable()
    if(enroll)await config.activationStage?.("controller-selection-requested")
    const info=await ctx.session.get({sessionID})
    if(!registry.bound(sessionID))await registry.restore(sessionID)
    const kind=registry.scopeKind(sessionID)
    if(kind==="assignment")return "assignment" as const // existing exact assignment bridge owns admission
    if(info.location.directory!==workRoot||info.revert)nativeUnavailable()
    let raw=await custody.read("primary-controller",config.controllerId)
    // Goodwill model (H1-PLANNER-REGISTRATION-001, owner decision 3): a session's own rights are
    // never a condition of enrollment and are never mutated here — the governed planner surface
    // is supplied per request by the context hook below (tool list + instructions), while actual
    // permission enforcement stays with the unchanged host policy layers.
    if(raw===undefined){
      if(!enroll||info.parentID)nativeUnavailable()
      if((await ctx.session.context({sessionID})).length)throw new Error("Existing unmanaged history cannot silently become an authorized primary; start a fresh governed session")
      // Immutable atomic custody is the single-winner selection; a race never grants two primaries.
      raw=contextJSON({formatVersion:1,sessionID,controllerId:config.controllerId,projectId:config.projectId,workRoot})
      await custody.retain("primary-controller",config.controllerId,raw)
    }
    const pin=exactJSON(raw,nativeUnavailable)
    if(pin.sessionID!==sessionID||pin.controllerId!==config.controllerId||pin.projectId!==config.projectId||pin.workRoot!==workRoot||info.parentID)nativeUnavailable()
    if(!registry.bound(sessionID)){
      if(!enroll)nativeUnavailable()
      await registry.bind(sessionID,config.controllerCredentialId,workRoot)
    }
    if(enroll)await config.activationStage?.("controller-bound")
    const binding=await registry.inspect(sessionID)
    if(binding?.scope!=="controller"||binding.credentialId!==config.controllerCredentialId)nativeUnavailable()
    const current=await registry.sourceIdentity(sessionID)
    if(current.scope!=="controller"||current.projectId!==config.projectId||current.controllerId!==config.controllerId)nativeUnavailable()
    if(enroll)await config.activationStage?.("controller-authority-verified")
    if(onBound){connected??=onBound(sessionID);await connected}
    return "controller" as const
  }
  const openApproval=async(requestId:string,actual:Parameters<NativeCredentialRegistry["planningKnowledgeChannel"]>[0])=>{
    if(!config.approvalDelivery||!uuidPattern.test(requestId)||await selected(actual.sessionID)!=="controller")nativeUnavailable()
    const channel=await registry.planningKnowledgeChannel(actual)
    const raw=await channel.send("reads",contextJSON({formatVersion:1,projectId:config.projectId,
      operation:"read_request",subject:{id:requestId}}),actual.signal)
    const value=exactJSON(raw,nativeUnavailable),record=value.data?.record
    if(value.kind!=="read"||value.operation!=="read_request"||record?.family!=="requests"||record.key!==requestId||
      record.payload?.projectId!==config.projectId)nativeUnavailable()
    const ref={project:config.projectId,requestId,requestDigest:record.payload.requestDigest,packetDigest:record.payload.packetDigest}
    let readiness:{state:string;blockers:string[];languages?:string[];displayReady?:boolean}={state:"unknown",blockers:["READINESS_UNAVAILABLE"]}
    let resolved=false
    try{
      // Server-safe read boundary; do not import renderer wire/contracts (GUI SDK) into the
      // native server plugin. The read tool validates exact subject/closure under current access.
      const observed=await modelReads.read("knowledge",channel,actual.sessionID,{json:contextJSON({
        formatVersion:1,projectId:config.projectId,operation:"read_review_bundle",
        subject:{id:requestId,requestDigest:ref.requestDigest,packetDigest:ref.packetDigest}}),format:"canonical"},
        planningKnowledgeReads,actual.signal)
      const value=exactJSON(observed.content,nativeUnavailable)
      if(value.kind!=="read"||value.operation!=="read_review_bundle")nativeUnavailable()
       const bundle=value.data
       resolved=!!bundle.resolution
      const languages=(bundle.request.payload.packet.presentations??[]).map((p:any)=>p.language as string)
      let displayReady=false
      if(config.reviewDisplay){
        const {storeId,custody}=config.reviewDisplay
        const language=await custody.interfaceLanguage(storeId,config.projectId,actual.sessionID)
        const source=await custody.sourceLanguage({storeId,projectId:config.projectId,sessionID:actual.sessionID,
          requestId,requestDigest:ref.requestDigest,packetDigest:ref.packetDigest})
        if(language){
          try{selectReviewDisplay(bundle.request.payload.packet,language,source?JSON.parse(source).language:undefined);displayReady=true}
          catch{/* internal preparation hold, never fallback source delivery */}
        }
      }
      if(Array.isArray(bundle.approvalBlockers)){
        const blockers=[...bundle.approvalBlockers,...(config.reviewDisplay?!displayReady?["DISPLAY_PREPARATION_REQUIRED"]:[]:languages.length?[]:["MISSING_PRESENTATION"])]
        readiness={state:blockers.length?"held":"ready",blockers,languages,displayReady}
      }
    }catch{/* Creation is already settled; failed read-only inspection is not a command rollback. */}
    if(resolved)return {state:"resolved",reference:`writhelm-review/v1/${ref.project}/${ref.requestId}/${ref.requestDigest}/${ref.packetDigest}`,readiness}
    if(readiness.state!=="ready")
      return {state:"preparation-error",code:"APPROVAL_PREPARATION_FAILED",
        reference:`writhelm-review/v1/${ref.project}/${ref.requestId}/${ref.requestDigest}/${ref.packetDigest}`,readiness}
    return {...await config.approvalDelivery.request(actual.sessionID,ref),readiness}
  }
  const sendKnowledge=async(raw:string,actual:Parameters<NativeCredentialRegistry["planningKnowledgeChannel"]>[0],typedAuthoring=false)=>{
    const command=exactJSON(raw,nativeUnavailable)
    if(!planningKnowledgeCommands.has(command.operation)||command.projectId!==config.projectId)nativeUnavailable()
    const channel=await registry.planningKnowledgeChannel(actual)
    if(["request_approval","submit_review"].includes(command.operation)){
      const retained=await channel.originalReview?.(command.requestKey)
      if(retained===undefined&&(!typedAuthoring||command.operation!=="submit_review"||command.payload.requireReady!==true))
        throw new ReviewPreparationHold("READY_REVIEW_REQUIRED",
          "New reviews must use writhelm_request_review with complete exact targets, normative context and interface-language presentation. Raw legacy commands are recovery-only.")
    }
    let original=raw
    const activity=config.plannerActivity?.(actual.sessionID)
    const result=await channel.send("commands",raw,actual.signal,activity?async retained=>{
      original=retained;await activity.before(retained)
    }:undefined)
    if(activity)await activity.after(original,result)
    if(["request_approval","submit_review"].includes(command.operation)&&config.approvalDelivery){
      const outcome=exactJSON(result,nativeUnavailable)
      if(outcome.kind==="settled"&&outcome.outcome?.kind==="success"){
        try{const presentation=await openApproval(command.payload.requestId,actual)
           return result+"\n\nNative approval panel: "+presentation.state+". This is not an owner decision."+
             "\nReview readiness (not approval authority or semantic certification): "+JSON.stringify(presentation.readiness)+
              (presentation.state==="preparation-error"?" ERROR: approval preparation failed. No approval panel was requested. Repair the exact request/dependency/display problem; do not ask the owner to repair it or claim it was shown. Preserve the settled original and its outcome.":"")
        }catch{return result+"\n\nNative approval delivery held. The canonical command is not rolled back. Use writhelm_open_approval with the SAME requestId; do not create another request."}
      }
    }
    return result
  }
  const importMode=async(sessionID:string)=>registry.importMode(sessionID)
  const requireRole=async(sessionID:string,tool?:string)=>{
    const mode=await importMode(sessionID)
    if(mode.role==="held"||mode.role==="awaiting-consent")
      throw new Error("Writhelm import held: use the native import owner surface; no ordinary project work is admitted")
    if(tool && !(mode.role==="importer"?importerTools:primaryTools).has(tool))
      throw new Error("Tool not available in the current canonical Writhelm role")
    return mode
  }
  try {
    if(config.admissionHooks!==false){
    registrations.push(await ctx.session.hook("prompt",async event=>{if(await applies(event.sessionID))await selected(event.sessionID,true)}))
    registrations.push(await ctx.session.hook("context",async event=>{
      if(!await applies(event.sessionID)||await selected(event.sessionID)!=="controller")return
      const mode=await requireRole(event.sessionID)
      const displayLanguage=config.reviewDisplay?await config.reviewDisplay.custody.interfaceLanguage(
        config.reviewDisplay.storeId,config.projectId,event.sessionID):undefined
      event.system.push({type:"text",text:(mode.role==="importer"?importerInstructions:primaryInstructions)+
        "\nCanonical import state: "+JSON.stringify(mode)+"\nCanonical projectId: "+config.projectId+
        (config.reviewDisplay?"\nNative interface review language: "+(displayLanguage??"awaiting interface preparation; do not publish a review yet"):"")})
      for(const name of Object.keys(event.tools))if(!(mode.role==="importer"?importerTools:primaryTools).has(name))delete event.tools[name]
    }))
    registrations.push(await ctx.session.hook("model.request",async event=>{
      if(!await applies(event.sessionID)||await selected(event.sessionID)!=="controller")return
      await requireRole(event.sessionID)
      if(event.kind!=="primary"){
        if(!context)nativeUnavailable()
        await context().request(event)
      }
    }))
    registrations.push(await ctx.session.hook("generate",async event=>{
      if(!await applies(event.sessionID)||await selected(event.sessionID)!=="controller")return
      await requireRole(event.sessionID)
      if(!context)nativeUnavailable()
      await context().generate(event)
    }))
    registrations.push(await ctx.session.hook("compaction",async event=>{
      if(!await applies(event.sessionID)||await selected(event.sessionID)!=="controller")return
      if(!context)throw new Error("Writhelm primary requires confirmed task-shaped controller continuation; generic compaction is held")
      await context().compaction(event)
    }))
    registrations.push(await ctx.session.hook("title",async event=>{
      if(await applies(event.sessionID)&&await selected(event.sessionID)==="controller")event.result="Writhelm — governed planning"
    }))
    registrations.push(await ctx.tool.hook("execute.before",async event=>{
      if(await applies(event.sessionID)&&await selected(event.sessionID)==="controller")await requireRole(event.sessionID,event.tool)
    }))
    registrations.push(await ctx.permission.hook("evaluate",async event=>{
      if(!await applies(event.sessionID))return
      try {
        if(await selected(event.sessionID)==="assignment")return
        if(event.action==="question"||event.action==="read")return // preserve native read/secret/directory/owner policies
        if((event.action==="glob"||event.action==="grep")&&(await requireRole(event.sessionID)).role==="importer")return
      } catch { /* unknown/unavailable primary never falls through to native execution */ }
      event.effect="deny";event.message="Writhelm primary cannot execute project/OS actions; use the governed task/worker workflow"
    }))
    }
    await config.activationStage?.("tools-transform-requested")
    registrations.push(await ctx.tool.transform(editor=>{
      // Import lifecycle (feature/import-docs): bounded importer-role tools, validated against
      // the generated import protocol. The raw knowledge command surface stays retired on
      // the planner surface; the flat knowledge read registration below is unchanged from main.
      for(const route of ["commands","reads"] as const)editor.add({
        name:route==="commands"?"writhelm_import_command":"writhelm_import_read",
        description:"Exact scoped import "+route+". No consent, owner answer, ownership transition or effect confirmation. Keep original requestKey and bytes after uncertainty.",
        input:importProtocol[route] as any,
        async execute(args,actual){
          if(await selected(actual.sessionID)!=="controller"||(await requireRole(actual.sessionID)).role!=="importer")nativeUnavailable()
          validateModelContract(importProtocol[route],args)
          const field=route==="commands"?"command":"read"
          const p=closedObject(args,[field])
          const value=p[field]
          if(!(route==="commands"?importerCommands:importerReads).has(value.operation)||value.projectId!==config.projectId)nativeUnavailable()
          return {content:await (await registry.importChannel(actual)).send(route,contextJSON(value),actual.signal)}
        },
      })
      // Flat model surface: the model never authors nested JSON or raw command envelopes. Reads
      // take named flat parameters and the adapter composes the exact wire subject; commands
      // route through the preparation helpers below, which compute byte ranges, digests and
      // request keys adapter-side.
      editor.add({name:"writhelm_knowledge_read",
        description:"Typed current-authorized knowledge read with FLAT parameters: operation plus its named parameters (cursor, pageSize, pendingOnly, documentId, revisionId, clauseId, id, exact digests), or an exact wr1_ reference. Never nest or JSON-encode parameters; the adapter composes the exact subject and injects project/version. Readable output by default; no manual hashes or latest fallback. Operation help uses writhelm_schema(name='knowledge-read1').",
        input:typedKnowledgeReadInput,
        execute:async(input,actual)=>{
          if(await selected(actual.sessionID)!=="controller")
            throw new Error("Writhelm knowledge read held: this chat is not the planning controller for this project. No read was sent.")
          try{
            const channel=await registry.planningKnowledgeChannel(actual)
            return await modelReads.read("knowledge",channel,actual.sessionID,typedReadInput(input,config.projectId),planningKnowledgeReads,actual.signal)
          }catch(error){
            if(error instanceof ModelReadFault)return {content:`Writhelm knowledge read held: ${error.code}\nNo source content returned. Use flat operation parameters or an exact reference; references are never refreshed automatically.`}
            throw error
          }
        },options:{codemode:false}})
      for(const [name,operation]of [["writhelm_propose_document","propose_document"],["writhelm_request_review","request_review"]] as const)
        editor.add({name,description:operation==="propose_document"
           ?"Propose English contract clauses: one independently discussable norm per permanent ID, not one topic section. context is a normative dependency, NOT introductory prose. Adapter prepares exact bytes/spans/digests. Stable intentId retries the SAME proposal; not approval."
           :"Request review of exact sources. New requests need reviewLanguage + complete presentations with sourceLanguage=en. Initial unapproved normative context must be both a context reference and a decision item. Substantive alternatives/consequences may be empty; no answer-button or workflow filler. Stable intentId; never approves.",
           input:operationSchema("authoring",operation),execute:async(input,actual)=>{
             let phase="controller-selection"
             try{
               if(await selected(actual.sessionID)!=="controller")nativeUnavailable()
               phase="knowledge-channel"
               const channel=await registry.planningKnowledgeChannel(actual)
               phase="authoring-preparation"
                const send=async(raw:string)=>{phase="command-admission";return sendKnowledge(raw,actual,true)}
               return await (operation==="propose_document"
                 ?modelKnowledge.propose(input,channel,actual.sessionID,actual.signal,send)
                  :modelKnowledge.review(input,channel,actual.sessionID,actual.signal,send,
                    config.reviewDisplay?await config.reviewDisplay.custody.interfaceLanguage(
                      config.reviewDisplay.storeId,config.projectId,actual.sessionID)??null:undefined))
             }catch(error){
               // Do not dump authored input, source material, credentials or raw requests. The
               // previous generic hold hid which boundary failed even before command custody.
               if(error&&typeof error==="object"&&"message" in error&&error.message==="native runtime unavailable or forbidden"){
                 const stack="stack" in error&&typeof error.stack==="string"?error.stack:""
                 // Bounded own-code locations only: no absolute installation paths or source/input
                 // text. Native tool errors may omit nested causes and do not retain console logs.
                 const locations=[...stack.matchAll(/\/(model-knowledge|knowledge-preparation|model-read|native-context-codec)\.js:(\d+):\d+/g)]
                   .slice(0,4).map(match=>match[1]+":"+match[2]).join(",")||"native-admission"
                 const state=phase==="command-admission"?"Command outcome requires original-operation reconciliation.":"Preparation refused before canonical command submission."
                 throw new Error(`Writhelm ${operation} held at ${phase} [${locations}]. ${state} Original intent preserved; do not create a replacement identity.`,{cause:error})
               }
               throw error
             }
           },options:{codemode:false}})
      if(config.approvalDelivery)editor.add({name:"writhelm_open_approval",
        description:"Open an existing approval (by exact requestId) or this chat's native launch-order panel (by exact launch-order proposalId or literal 'launch-order') in this chat's native panel. Supply only requestId. No owner decision is submitted. For launch order, the response states whether the owner choice is ALREADY_SELECTED — if so, never ask the owner to choose again.",
        input:{type:"object",additionalProperties:false,required:["requestId"],properties:{requestId:{type:"string",maxLength:36}}},
        execute:async(input,actual)=>{
          if(!input||typeof input!=="object"||Object.keys(input).join(",")!=="requestId")nativeUnavailable()
          const requestId=(input as {requestId:string}).requestId
          try{
            const value=await openApproval(requestId,actual)
            return {content:`Native approval panel: ${value.state} for request ${requestId}.\nReview readiness: ${JSON.stringify(value.readiness)}.\n`+
             (value.state==="preparation-error"?"ERROR: APPROVAL_PREPARATION_FAILED. No panel was requested. Fix the request/dependency/display error before asking the owner; do not wait for an impossible owner decision.":
               value.state==="resolved"?"The exact request is already resolved. No new decision or panel was requested.":
               "Await the canonical owner resolution; panel delivery is not approval."),
            metadata:{writhelmReviewReference:value.reference}}
          }catch(error){
            if(config.orderOpen&&await selected(actual.sessionID)==="controller"){
              const orderResult=await config.orderOpen(actual.sessionID,requestId,actual.signal)
              if(orderResult)return {content:formatOrderOpenContent(orderResult)}
            }
            if(error instanceof Error&&error.message==="native runtime unavailable or forbidden")
              throw new Error(ORDER_OPEN_UNKNOWN_TARGET_MESSAGE)
            throw error
          }
        },options:{codemode:false}})
      editor.add({name:"writhelm_schema",description:"Compact operation/definition help. Default is an index, never a source dump. Optional diagnostic source pages use file and offset. No external filesystem read or source-code knowledge required for typed authoring.",
        input:{type:"object",additionalProperties:false,required:["name"],properties:{name:{type:"string",enum:Object.keys(config.schemas)},
          operation:{type:"string",maxLength:128},definition:{type:"string",maxLength:128},file:{type:"string",maxLength:256},offset:{type:"integer",minimum:0}}},
        execute:async(input,actual)=>{
          if(await selected(actual.sessionID)!=="controller")
            throw new Error("Writhelm schema help held: this chat is not the planning controller for this project. No help was returned.")
          return {content:modelContractHelp(config.schemas,input)}
        },options:{codemode:false}})
    }))
    await config.activationStage?.("tools-transform-completed")
    await config.activationStage?.("tools-reload-requested")
    await ctx.tool.reload()
    await config.activationStage?.("tools-reload-completed")
    return {selected,requireRole,async close(){closed=true;for(const r of registrations.reverse())await r.dispose()}}
  } catch(error){closed=true;for(const r of registrations.reverse())await r.dispose();throw error}
}

export type AutomaticSessionRuntime=Readonly<{
  sessionID:string;projectId:string;workRoot:string;role:"controller"|"assignment"
  current():Promise<void>
  primaryMode?():Promise<{role:"planner"|"importer"|"awaiting-consent"|"held"}>
  admitPrompt(event:unknown):Promise<void>;admitContext(event:unknown):Promise<void>;admitModel(event:unknown):Promise<void>
  admitTool(sessionID:string,toolName?:string):Promise<void>;admitGenerate(event:unknown):Promise<void>;admitCompaction(event:unknown):Promise<void>
  close():Promise<void>
}>

/** Per-location lifecycle admission, with independently activated controllers per ordinary session.
 * The factory must compose real service/native runtime and tools before resolving; enrollment alone
 * is never ACTIVE. Worker resolution precedes planner enrollment. A failed/unknown activation is
 * cached as a hold for this incarnation, not retried with another controller or ordinary agent. */
export async function registerAutomaticPrimaryGovernor(ctx:Plugin.Context,custody:LinuxNativeCustody,
  enrollment:Pick<AutomaticEnrollmentClient,"openSession">,
  activate:(binding:AutomaticSessionEnrollment,signal:AbortSignal)=>Promise<AutomaticSessionRuntime>,
  assignment:(sessionID:string)=>Promise<AutomaticSessionRuntime|undefined>){
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version))nativeUnavailable()
  const location=await fs.realpath(ctx.location.directory)
  await custody.initialize();await custody.requireOutside(location)
  const abort=new AbortController(),registrations:Array<{dispose():Promise<void>}>=[]
  const pending=new Map<string,Promise<AutomaticSessionRuntime>>(),runtimes=new Set<AutomaticSessionRuntime>()
  let closed=false,streamFailed=false
  const belongs=async(sessionID:string)=>(await ctx.session.get({sessionID})).location.directory===ctx.location.directory
  const ensure=async(sessionID:string):Promise<AutomaticSessionRuntime>=>{
    if(closed||streamFailed||!await belongs(sessionID))nativeUnavailable()
    const delegated=await assignment(sessionID)
     if(delegated){
       if(delegated.sessionID!==sessionID||delegated.role!=="assignment")nativeUnavailable()
       await delegated.current();if(closed||streamFailed)nativeUnavailable();return delegated
    }
    let current=pending.get(sessionID)
    if(!current){
      if(pending.size>=256)nativeUnavailable()
      let activationStage="native-session"
      current=(async()=>{
        const info=await ctx.session.get({sessionID})
        if(info.id!==sessionID||info.parentID||info.fork||info.revert)nativeUnavailable()
        // A passive receiver can precede delegation/binding. Missing operational role attachment
        // must hold, never turn that reserved worker into another chat-bound planner.
        if((info.metadata?.writhelm as {kind?:unknown}|undefined)?.kind==="passive-preparation-v1")nativeUnavailable()
        const original=contextJSON({formatVersion:1,sessionID,directory:location,nativeProjectId:ctx.location.project.id})
        const retained=await custody.read("automatic-session",sessionID)
        if(retained!==undefined){
          const intent=closedObject(exactJSON(retained,nativeUnavailable),["formatVersion","sessionID","directory","nativeProjectId"])
          // Native discovery changes its project ID when the broker initializes Git. Authority is
          // the broker's canonical project plus the immutable session/physical-directory binding;
          // retain the original discovery ID as history, never rewrite it or use it to mint scope.
          if(intent.formatVersion?.value!=="1"||intent.sessionID!==sessionID||intent.directory!==location||typeof intent.nativeProjectId!=="string")nativeUnavailable()
        }
        if(retained===undefined){
          if((await ctx.session.context({sessionID})).length)throw Error("Existing unmanaged history cannot become a fresh Writhelm planner")
          await custody.retain("automatic-session",sessionID,original)
        }
        activationStage="open-session"
        const binding=await enrollment.openSession(sessionID,abort.signal)
        activationStage="binding-validation"
        if(binding.sessionID!==sessionID||await fs.realpath(binding.workRoot)!==binding.workRoot||
          path.relative(binding.workRoot,location).split(path.sep).includes(".."))nativeUnavailable()
        activationStage="runtime-activation"
        const runtime=await activate(binding,abort.signal)
        runtimes.add(runtime)
        if(closed||runtime.role!=="controller"||runtime.sessionID!==sessionID||runtime.projectId!==binding.projectId||runtime.workRoot!==binding.workRoot)nativeUnavailable()
        const latest=await ctx.session.get({sessionID})
        if(latest.location.directory!==ctx.location.directory||latest.parentID||latest.fork||latest.revert)nativeUnavailable()
        // Goodwill model (owner decision 3): no pre-start permission condition and no post-start
        // permission write — the session keeps exactly the rights it was born with, and the
        // planner surface stays per-request (context hook) while enforcement stays with the
        // unchanged host permission policy layers.
        await runtime.current()
        return runtime
      })()
      pending.set(sessionID,current)
      void current.catch(async(error:unknown)=>{
        // Never retain transport exception text: it may contain credentials or request bodies.
        const status=(error as {enrollmentStatus?:unknown})?.enrollmentStatus
        const name=(error as {name?:unknown})?.name
        try{await custody.retain("activation-hold",sessionID,JSON.stringify({stage:activationStage,
          status:Number.isInteger(status)&&Number(status)>=100&&Number(status)<=599?status:null,
          timeout:name==="TimeoutError",aborted:abort.signal.aborted}))}catch{/* remain held */}
      })
    }
    const runtime=await current
    if(closed)nativeUnavailable()
    const info=await ctx.session.get({sessionID})
    if(info.location.directory!==ctx.location.directory||info.parentID||info.fork||info.revert)nativeUnavailable()
    await runtime.current();if(closed||streamFailed)nativeUnavailable();return runtime
  }
  let stream:Promise<void>|undefined
  try {
    // Attach the live session stream before any hook registration: OpenCode 2.4.2 serves
    // session creation before a location plugin finishes loading, and a session.created
    // published before attachment is never replayed to this subscription.
     stream=(async()=>{
        try {
          for await(const event of ctx.event.subscribe({types:["session.created"],signal:abort.signal})){
           // The native event bus can include another location's sessions. A scoped SDK lookup
           // may refuse those: that is not loss of the event stream, nor planner admission.
           // Actual prompt/model/tool hooks still perform the strict lookup and hold on errors.
            try{
              const local=await belongs(event.data.sessionID)
              if(local)void ensure(event.data.sessionID).catch(()=>{})
            }
            catch{/* unavailable/foreign event never enrolls or disables this location's stream */}
         }
         if(!abort.signal.aborted)streamFailed=true
        }catch{if(!abort.signal.aborted)streamFailed=true}
    })()
    registrations.push(await ctx.session.hook("prompt",async event=>{if(await belongs(event.sessionID))await (await ensure(event.sessionID)).admitPrompt(event)}))
    registrations.push(await ctx.session.hook("context",async event=>{
      if(!await belongs(event.sessionID))return
      const runtime=await ensure(event.sessionID);await runtime.admitContext(event)
      if(runtime.role==="controller"){
        const mode=await runtime.primaryMode?.()
        const importing=mode?.role==="importer"
        if(mode?.role==="held"||mode?.role==="awaiting-consent")nativeUnavailable()
        event.system.push({type:"text",text:(importing?importerInstructions:primaryInstructions)+"\nCanonical projectId: "+runtime.projectId})
        for(const name of Object.keys(event.tools))if(!(importing?importerTools:primaryTools).has(name))delete event.tools[name]
      }
    }))
    registrations.push(await ctx.session.hook("model.request",async event=>{if(await belongs(event.sessionID))await (await ensure(event.sessionID)).admitModel(event)}))
    registrations.push(await ctx.session.hook("generate",async event=>{if(await belongs(event.sessionID))await (await ensure(event.sessionID)).admitGenerate(event)}))
    registrations.push(await ctx.session.hook("compaction",async event=>{if(await belongs(event.sessionID))await (await ensure(event.sessionID)).admitCompaction(event)}))
    registrations.push(await ctx.session.hook("title",async event=>{
      if(await belongs(event.sessionID)){
        const runtime=await ensure(event.sessionID)
        event.result=runtime.role==="controller"?"Writhelm — governed planning":
          (await ctx.session.get({sessionID:event.sessionID})).title??"Writhelm — bounded assignment"
      }
    }))
    registrations.push(await ctx.tool.hook("execute.before",async event=>{
      if(!await belongs(event.sessionID))return
      const runtime=await ensure(event.sessionID)
      if(runtime.role==="controller"){
        const mode=await runtime.primaryMode?.()
        if(!(mode?.role==="importer"?importerTools:primaryTools).has(event.tool))throw Error("Tool unavailable in current Writhelm role")
      }
      await runtime.admitTool(event.sessionID,event.tool)
    }))
    registrations.push(await ctx.permission.hook("evaluate",async event=>{
      if(!await belongs(event.sessionID))return
      try {
         const runtime=await ensure(event.sessionID);await runtime.admitTool(event.sessionID)
         if(runtime.role==="assignment"||event.action==="question"||event.action==="read")return
         if((event.action==="glob"||event.action==="grep")&&(await runtime.primaryMode?.())?.role==="importer")return
      }catch{/* hold unknown/unavailable session instead of ordinary execution */}
      event.effect="deny";event.message="Writhelm session initialization or scoped execution is held"
    }))
    // OpenCode 2.4.2 startup reconciliation (see moduleEvaluated above): sessions created
    // after this module evaluated but before the live subscription attached are exactly the
    // ones the event stream would have delivered. ensure() still applies every custody,
    // history and binding check, so older or foreign sessions are never claimed here.
    try{
      const listed=await ctx.session.list({directory:location,order:"desc",limit:100})
      for(const info of Array.isArray(listed?.data)?listed.data:[]){
        if(closed||!info||typeof info.id!=="string"||info.parentID||info.fork||info.revert)continue
        const created=info.time?.created
        if(!Number.isInteger(created)||created<moduleEvaluated||pending.has(info.id))continue
        if(await custody.read("automatic-session",info.id)!==undefined)continue
        void ensure(info.id).catch(()=>{})
      }
    }catch{/* best-effort reconciliation: hooks and the custody scan still guard admission */}
    // A reopened location has no session.created event. Recover only protected original intents;
    // never enumerate arbitrary native sessions and silently turn them into planners.
    for(const entry of await custody.scan("automatic-session")){
      const intent=exactJSON(entry.raw,nativeUnavailable)
      if(typeof intent.sessionID!=="string"||typeof intent.directory!=="string")nativeUnavailable()
      if(await custody.read("automatic-session",intent.sessionID)!==entry.raw)nativeUnavailable()
      if(intent.directory===location)void ensure(intent.sessionID).catch(()=>{})
    }
     return {ensure,get held(){return closed||streamFailed},async close(){
      closed=true;abort.abort()
      for(const registration of registrations.reverse())await registration.dispose()
      await stream;await Promise.allSettled(pending.values())
      await Promise.all([...runtimes].map(runtime=>runtime.close()))
    }}
  }catch(error){closed=true;abort.abort();for(const registration of registrations.reverse())await registration.dispose();throw error}
}
