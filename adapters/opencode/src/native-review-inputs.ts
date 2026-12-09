// SPDX-License-Identifier: AGPL-3.0-only
import {closedObject,nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import {exactJSON} from "./strict-json.js"
import {contextJSON} from "./native-context-codec.js"
import {sendContext} from "./native-context-protocol.js"
import type {BoundWorkChannel} from "./connected-tools.js"
import type {LinuxNativeCustody} from "./native-runtime-custody.js"

export type ReviewInputCommands=Readonly<{selectedJSON:string;assessmentCommandJSON:string;
  knowledgeCommandJSON:string;applicabilityCommandJSON:string}>
export type ReviewInputScope=Readonly<{projectId:string;sessionID:string;planRefJSON:string;assemblyId:string;checkPlanId:string}>
const inputKey=(scope:ReviewInputScope)=>contextJSON([scope.sessionID,scope.planRefJSON,scope.assemblyId,scope.checkPlanId])

export async function originalReviewInputJudgment(scope:ReviewInputScope,custody:Pick<LinuxNativeCustody,"read">){
  const raw=await custody.read("candidate-review-inputs",inputKey(scope))
  if(raw===undefined)nativeUnavailable()
  const frame=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","scope","rationale","proposal"])
  if(frame.formatVersion?.value!=="1"||contextJSON(frame.scope)!==contextJSON(scope)||typeof frame.rationale!=="string")nativeUnavailable()
  const proposal=closedObject(frame.proposal,["selectedJSON","assessmentCommandJSON","knowledgeCommandJSON","applicabilityCommandJSON"])
  reviewInputPreflight(scope.projectId,frame.rationale,proposal as ReviewInputCommands)
  return frame.rationale as string
}

/** Bounded mechanical preflight only: no IO, credentials, approval or semantic compatibility verdict.
 * Service authority/current-input admission is mandatory even when this check succeeds. */
export function reviewInputPreflight(projectId:string,rationale:string,proposal:ReviewInputCommands){
  if(!uuidPattern.test(projectId)||typeof rationale!=="string"||!rationale.trim()||Buffer.byteLength(rationale)>65536||
    typeof proposal.selectedJSON!=="string"||Buffer.byteLength(proposal.selectedJSON)>262144)nativeUnavailable()
  const selected=exactJSON(proposal.selectedJSON,nativeUnavailable)
  if(!Array.isArray(selected)||!selected.length||selected.length>256||
    new Set(selected.map(ref=>contextJSON(ref))).size!==selected.length||
    selected.some(ref=>ref?.family!=="results"||ref?.key?.projectId!==projectId||!/^[a-f0-9]{64}$/.test(ref?.digest)))nativeUnavailable()
  const commands=[proposal.assessmentCommandJSON,proposal.knowledgeCommandJSON,proposal.applicabilityCommandJSON]
  if(commands.some(raw=>typeof raw!=="string"||Buffer.byteLength(raw)>2*1024*1024))nativeUnavailable()
  const [assessment,pin,applicability]=commands.map(raw=>exactJSON(raw,nativeUnavailable))
  for(const command of [assessment,pin,applicability]){
    closedObject(command,["formatVersion","requestKey","projectId","operation","payload"])
    if(command.projectId!==projectId||typeof command.requestKey!=="string"||!uuidPattern.test(command.requestKey))nativeUnavailable()
  }
  if(assessment.formatVersion?.value!=="1"||pin.formatVersion?.value!=="1"||applicability.formatVersion?.value!=="3"||
    assessment.operation!=="record_assessment"||pin.operation!=="pin_consumer"||applicability.operation!=="revise_applicability"||
    assessment.payload?.rationale!==rationale||pin.payload?.assessmentId!==assessment.payload?.assessmentId||
    applicability.payload?.key?.projectId!==projectId)nativeUnavailable()
  if(!uuidPattern.test(assessment.payload?.assessmentId)||!uuidPattern.test(pin.payload?.manifestId)||
    !uuidPattern.test(pin.payload?.consumerId))nativeUnavailable()
  const entries=applicability.payload?.data?.entries,basis=applicability.payload?.data?.basis
  if(!Array.isArray(entries)||!entries.length||entries.length>256||!Array.isArray(basis)||basis.length!==entries.length||
    entries.some(entry=>entry.state!=="applicable"||entry.reason!==rationale)||
    contextJSON(entries.map(entry=>entry.source))!==contextJSON(basis))nativeUnavailable()
  return commands
}

/** Explicit planner judgment -> ordinary scoped commands, retaining original bytes before effects.
 * No provider, owner decision, reviewer start or acceptance capability is present here. */
export async function retainAndPublishReviewInputs(scope:ReviewInputScope,rationale:string,proposal:ReviewInputCommands,
  custody:Pick<LinuxNativeCustody,"read"|"retain">,work:BoundWorkChannel,knowledge:BoundWorkChannel,signal:AbortSignal){
  const commands=reviewInputPreflight(scope.projectId,rationale,proposal)
  if(signal.aborted||work.scope!=="controller"||knowledge.scope!=="controller"||
    work.projectID!==scope.projectId||knowledge.projectID!==scope.projectId)nativeUnavailable()
  const key=inputKey(scope)
  const original=contextJSON({formatVersion:1,scope,rationale,proposal})
  const previous=await custody.read("candidate-review-inputs",key)
  if(previous!==undefined&&previous!==original)nativeUnavailable()
  if(previous===undefined&&!await custody.retain("candidate-review-inputs",key,original))nativeUnavailable()
  for(let i=0;i<commands.length;i++){
    if(signal.aborted)nativeUnavailable()
    const command=exactJSON(commands[i]!,nativeUnavailable)
    const result=await sendContext(i<2?knowledge:work,"commands",commands[i]!,signal)
    if(result.kind!=="settled"||result.outcome?.kind!=="success")return {phase:"review-inputs-held",integrationAllowed:false as const}
    if(result.identity?.projectId!==scope.projectId||result.identity?.operation!==command.operation||
      result.identity?.requestKey!==command.requestKey)nativeUnavailable()
  }
  return {phase:"review-inputs-recorded",integrationAllowed:false as const}
}
