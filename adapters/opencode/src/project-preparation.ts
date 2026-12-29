// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import type {OpenCodeClient} from "@opencode/client"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {LinuxGitWitness,type GitSnapshot} from "./linux-git-witness.js"
import {contextJSON} from "./native-context-codec.js"
import {exactJSON} from "./strict-json.js"
import {closedObject,nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import {knowledgeIntentIdentity} from "./knowledge-preparation.js"
import type {BoundWorkChannel} from "./connected-tools.js"
import {provisionHarnessExecutionDeployment} from "./primary-bootstrap.js"
import {workOperationSchema} from "./model-work.js"
import {validateModelContract,ModelSurfaceFault} from "./model-contracts.js"
import {verificationInputProperties,materializeVerification,verificationProfileConstraint} from "./contract-verification.js"
import {sendContext} from "./native-context-protocol.js"

const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
type Native=Pick<OpenCodeClient,"session"|"model"|"config">
export type PreparationScope=Readonly<{storeId:string;projectId:string;controllerId:string;sessionID:string;root:string;workRoot:string;worktreeParent:string;repositoryId:string}>
export class ProjectPreparationHold extends Error {
  constructor(readonly code:string,guidance?:string){super(guidance??`Project preparation held: ${code}. Preserve the original intentId; no launch authorized.`)}
}
/** Imported authority is not an owner request/resolution. Never synthesize either to use it. */
export function requireInheritedDecision(read:any,reference:any){
  if(read.kind!=="read"||read.data?.observation!=="IMPORTED"||
    contextJSON(read.data.reference)!==contextJSON(reference))throw new ProjectPreparationHold("IMPORTED_DECISION_UNAVAILABLE")
  const trace=closedObject(read.data.trace,["kind","origin","importId","sourceId","sourceDigest","start","end","scopeDecisionId","assessmentIds"])
  const start=Number(trace.start?.value),end=Number(trace.end?.value)
  if(trace.kind!=="imported"||![trace.importId,trace.sourceId,trace.scopeDecisionId].every(id=>
    typeof id==="string"&&uuidPattern.test(id))||typeof trace.sourceDigest!=="string"||
    !/^[0-9a-f]{64}$/.test(trace.sourceDigest)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
    start<0||end<=start||end>1048576||!Array.isArray(trace.assessmentIds)||
    trace.assessmentIds.some((id:unknown)=>typeof id!=="string"||!uuidPattern.test(id)))
    throw new ProjectPreparationHold("IMPORTED_DECISION_UNAVAILABLE")
  return reference
}
export function preparationIdentity(scope:Pick<PreparationScope,"storeId"|"projectId"|"controllerId"|"sessionID">,intentId:string,purpose:string){
  if(typeof intentId!=="string"||!intentId.length||intentId.length>128)nativeUnavailable()
  return knowledgeIntentIdentity(contextJSON([scope.storeId,scope.projectId,scope.controllerId,scope.sessionID,"project-preparation-v1"]),intentId,purpose)
}
/** Writhelm's explicit bounded preparation defaults, not an assertion about a native default or
 * historical qualification. Actual model inventory supplies limits and available model identity. */
export async function observePreparationProfile(native:Native,scope:PreparationScope){
  const before=await native.session.get({sessionID:scope.sessionID})
  if(before.id!==scope.sessionID||before.revert||before.location.directory!==scope.workRoot)nativeUnavailable()
  const selected:{providerID:string;id:string;variant?:string}|undefined=before.model??
    await native.model.default({location:{directory:scope.workRoot}}).then(r=>r.data?{providerID:r.data.providerID,id:r.data.id}:undefined)
  if(!selected)throw new ProjectPreparationHold("EXECUTION_MODEL_UNAVAILABLE")
  const inventory=await native.model.list({location:{directory:scope.workRoot}})
  const model=inventory.data.find(m=>m.enabled&&m.providerID===selected.providerID&&m.id===selected.id)
  if(!model)throw new ProjectPreparationHold("EXECUTION_MODEL_UNAVAILABLE")
  const variant=selected.variant??"default"
  if(variant!=="default"&&!model.variants.some(v=>v.id===variant))nativeUnavailable()
  const context=model.limit.context,output=Math.min(8192,model.limit.output,Math.floor(context/8))
  if(!Number.isSafeInteger(context)||context<1024||!Number.isSafeInteger(output)||output<1)nativeUnavailable()
  const after=await native.session.get({sessionID:scope.sessionID})
  if(after.revert||after.location.directory!==scope.workRoot||contextJSON(before.model??null)!==contextJSON(after.model??null))nativeUnavailable()
  return {nativeProfileId:"writhelm-preparation-v1",qualificationEvidence:[],
    model:{providerId:selected.providerID,modelId:selected.id,variant:variant==="default"?null:variant},
    route:`native:${selected.providerID}:${selected.id}`,effort:"native-default",contextTokens:context,
    outputReserveTokens:output,toolReserveTokens:output,compactionReserveTokens:output,
    compactionPolicyId:"native-foreground-v1",requestAccountingProfileId:"native-request-v1",
    executionAssurance:"E-COOP-1",permissions:["read","glob","grep","edit","shell","question"]
      .map(tool=>({tool,scope:"workspace",action:"allow"})),
    platform:"linux",qualification:"unqualified"}
}

/** Shared exact packet loader for ProjectPreparation and owner-model task derivation. */
export async function approvedKnowledgePackets(
  read:(operation:string,subject:unknown)=>Promise<any>,projectId:string,ids:readonly string[],
){
  if(!Array.isArray(ids)||ids.length>32||new Set(ids).size!==ids.length||ids.some(id=>!uuidPattern.test(id)))nativeUnavailable()
  const refs:any[]=[],packets=new Map<string,readonly any[]>()
  for(const id of ids){
    const readOne=async(operation:string)=>read(operation,{id})
    const resolution=(await readOne("read_resolution")).data?.record,request=(await readOne("read_request")).data?.record
    if(resolution?.family!=="resolutions"||resolution.key!==id||resolution.payload?.answer?.kind!=="approve"||
      request?.family!=="requests"||request.key!==id||
      request.payload?.projectId!==projectId)throw new ProjectPreparationHold("REQUIRED_APPROVAL_UNAVAILABLE")
    if(!Array.isArray(resolution.payload.approved)||!resolution.payload.approved.length)nativeUnavailable()
    const packet=request.payload.packet
    if(!Array.isArray(packet?.items)||!Array.isArray(packet.contexts)||!Array.isArray(packet.dependencies)||
      contextJSON(packet.items.map((i:any)=>i.target).sort((a:any,b:any)=>contextJSON(a).localeCompare(contextJSON(b))))!==
        contextJSON([...resolution.payload.approved].sort((a:any,b:any)=>contextJSON(a).localeCompare(contextJSON(b)))))nativeUnavailable()
    const selected=[...resolution.payload.approved,...packet.contexts,...packet.dependencies]
    packets.set(id,selected)
    refs.push(...selected)
  }
  return {references:[...new Map(refs.map(ref=>[contextJSON(ref),ref])).values()],packets}
}

/** Pure exact task terms derived from retained task input and its approved packets. Keeping one
 * builder for ProjectPreparation and owner-model recovery guarantees identical criteria/gate IDs. */
export function buildPreparedVerification(scope:Pick<PreparationScope,"storeId"|"projectId"|"controllerId"|"sessionID">,input:any,selection:{references:any[];packets:Map<string,readonly any[]>},
  inherited:readonly any[],taskKey:unknown){
  const id=(purpose:string)=>preparationIdentity(scope,input.intentId,purpose)
  const approved=[...new Map([...selection.references,...inherited].map(reference=>[contextJSON(reference),reference])).values()]
  const sources=approved.map(reference=>({kind:"knowledge",reference}))
  const materialized=input?.verificationProfile===undefined?undefined:materializeVerification(input,selection.packets,sources,
    purpose=>id(purpose),code=>{throw new ProjectPreparationHold(code)})
  const criteria=materialized?.criteria??input.criteria.map((statement:string,i:number)=>({id:id(`criterion:${i}`),statement,clauses:sources}))
  const verificationKey={projectId:scope.projectId,id:id("verification"),revision:0}
  const verification={task:taskKey,previous:null,criteria,gates:materialized?.gates??[
      {id:id("tests-gate"),criterionIds:criteria.map((c:any)=>c.id),boundary:"native",independent:false,stage:"acceptance",groupId:null,deferred:false,
        reason:"Required actual project checks on the exact assembled candidate; missing or failed checks block acceptance, not passive preparation"},
      {id:id("review-gate"),criterionIds:criteria.map((c:any)=>c.id),boundary:"native",independent:true,stage:"acceptance",groupId:null,deferred:false,
        reason:"Fresh-context non-author whole-candidate review against complete selected contracts"}],
    reason:materialized?.reason??input.assessmentRationale,authorizedChanges:[]}
  return {approved,sources,criteria,verificationKey,verification}
}

export type PreparedProject=Readonly<{formatVersion:1;intentId:string;snapshot:GitSnapshot;profileRecord:Record<string,any>}>
export function projectTaskSchema(staged=false,legacy=false){  const work=workOperationSchema("commands","create_task_revision")
  const dependency=work.$defs["work-model2--dependency"]
  const definitions={...work.$defs,"work-model2--dependency":{...dependency,properties:{...dependency.properties,
    selectedResult:{anyOf:[{type:"null"},{type:"object",additionalProperties:false,required:["family","key","digest"],
      properties:{family:{const:"results"},key:{$ref:"#/$defs/work-model2--idKey"},digest:{$ref:"#/$defs/core-codec-v1--digest"}}}]}}}}
  const text={type:"string",minLength:1,maxLength:65536}
  const texts={type:"array",items:text,minItems:1,maxItems:128}
  const root={type:"object",additionalProperties:false,
    required:["intentId","projectIntentId","taskId","revision","title","approvalRequestIds","objective","scope","constraints",
       "criteria","escalation","expectedOutput","dependencies","assessmentRationale",
       ...(legacy?[]:["verificationProfile","contextualClauses","reviewScope","acceptanceRationale"])],
    properties:{intentId:{...text,maxLength:128},projectIntentId:{...text,maxLength:128},
      taskId:{anyOf:[{type:"null"},{type:"string",pattern:uuidPattern.source}]},
      revision:{type:"string",pattern:"^(0|[1-9][0-9]{0,18})$"},title:{...text,maxLength:256},
       approvalRequestIds:{type:"array",minItems:0,maxItems:32,uniqueItems:true,items:{type:"string",pattern:uuidPattern.source}},
       inheritedDecisionReferences:{type:"array",minItems:1,maxItems:256,items:{$ref:"#/$defs/core-codec-v1--reference"}},
      objective:text,scope:{$ref:"#/$defs/work-model2--scope"},constraints:{...texts,minItems:0},criteria:texts,escalation:texts,
      expectedOutput:text,dependencies:{type:"array",minItems:0,maxItems:128,items:{$ref:"#/$defs/work-model2--dependency"}},
      ...(staged?{stages:work.$defs["work-model2--task-revisions"].properties.stages}:{}),
      assessmentRationale:text,...(legacy?{}:verificationInputProperties(uuidPattern.source))},
    anyOf:[{properties:{approvalRequestIds:{minItems:1}}},
      {required:["inheritedDecisionReferences"]}]}
  const selected:Record<string,any>={}
  const visit=(value:any)=>{
    if(!value||typeof value!=="object")return
    if(value.$ref){
      const name=value.$ref.slice(8)
      if(!selected[name]){selected[name]=definitions[name];if(!selected[name])nativeUnavailable();visit(selected[name])}
    }
    for(const child of Object.values(value))visit(child)
  }
  visit(root)
  return {...root,$defs:selected}
}
/** No owner key, arbitrary command executor or launch operation. Every canonical step goes through
 * the current scoped service channel, with exact original bytes retained before submission. */
export class ProjectPreparation {
  constructor(readonly scope:PreparationScope,private readonly custody:LinuxNativeCustody,
    private readonly git:LinuxGitWitness,private readonly native:Native,
    private readonly activity?:{before(raw:string):Promise<void>;after(raw:string,reply:string):Promise<void>}){}
  private async sendCommand(channel:BoundWorkChannel,raw:string,signal:AbortSignal){
    await this.activity?.before(raw)
    const reply=await sendContext(channel,"commands",raw,signal)
    await this.activity?.after(raw,contextJSON(reply))
    return reply
  }
  private id(intent:string,purpose:string){return preparationIdentity(this.scope,intent,purpose)}
  private key(intent:string){return contextJSON([this.scope.storeId,this.scope.projectId,this.scope.controllerId,this.scope.sessionID,intent])}
  private async command(channel:BoundWorkChannel,intent:string,purpose:string,version:1|3,operation:string,payload:unknown,signal:AbortSignal){
    const key=this.id(intent,purpose)
    const raw=contextJSON({formatVersion:version,projectId:this.scope.projectId,requestKey:key,operation,payload})
    await this.custody.retain("preparation-command",key,raw)
    const result=await this.sendCommand(channel,raw,signal)
    if(result.kind!=="settled"||result.outcome?.kind!=="success"){
      const code=result.code??result.outcome?.code??result.outcome?.problem
      throw new ProjectPreparationHold(typeof code==="string"&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:"SERVICE_COMMAND_NOT_SETTLED")
    }
    return result
  }
  async load(intent:string):Promise<PreparedProject>{
    await this.custody.initialize()
    const raw=await this.custody.read("prepared-project",this.key(intent))
    if(raw===undefined)throw new ProjectPreparationHold("PROJECT_NOT_PREPARED")
    return parse(raw) as PreparedProject
  }
  /** Private service observation only. No service callbacks (the service holds its captured H),
   * new retention, profile qualification, packet verification or native execution. */
  async preparedSourceProof(snapshotJSON:string,signal:AbortSignal){
    const snapshot=parse(snapshotJSON) as GitSnapshot
    if(snapshot.repositoryId!==this.scope.repositoryId)nativeUnavailable()
    const matches=[]
    for(const row of await this.custody.scan("prepared-project")){
      const prepared=closedObject(parse(row.raw),["formatVersion","intentId","snapshot","profileRecord"])
      if(typeof prepared.intentId!=="string"||contextJSON(prepared.snapshot)!==contextJSON(snapshot))continue
      if(await this.custody.read("prepared-project",this.key(prepared.intentId))!==row.raw)continue
      if(prepared.formatVersion?.value!=="1"||prepared.snapshot.retainedLocatorId!==this.id(prepared.intentId,"source")||
        prepared.profileRecord?.key?.projectId!==this.scope.projectId)nativeUnavailable()
      matches.push(prepared)
    }
    if(matches.length!==1)nativeUnavailable()
    await this.git.verifyRetainedInput(this.scope.workRoot,snapshot,signal)
    return contextJSON(snapshot)
  }
  async prepare(intent:string,work:BoundWorkChannel,signal:AbortSignal){
    await this.custody.initialize()
    if(work.scope!=="controller"||work.projectID!==this.scope.projectId)nativeUnavailable()
    let old=await this.custody.read("prepared-project",this.key(intent))
    if(old===undefined){
      // Owner decision 2026-12-23 (explicit `prepare_project`, never onboarding/import open):
      // a brand-new EMPTY project directory without Git initializes its repository by default here,
      // with one empty root commit and zero files staged; non-empty non-Git and existing repos are
      // refused/observed without creating `.git`; `discover` and `observeSource` stay read-only.
      await this.git.initializeSourceForPreparation(this.scope.workRoot,signal)
      const snapshot=await this.git.observeSource(this.scope.workRoot,this.scope.repositoryId,this.id(intent,"source"),signal)
      const payload=await observePreparationProfile(this.native,this.scope)
      const profileRecord={formatVersion:1,family:"profiles",key:{projectId:this.scope.projectId,profileId:this.id(intent,"profile"),revision:0},payload}
      await this.custody.retain("prepared-project",this.key(intent),contextJSON({formatVersion:1,intentId:intent,snapshot,profileRecord}))
      old=await this.custody.read("prepared-project",this.key(intent))
    }
    const prepared=parse(old!),record=prepared.profileRecord
    // An older selected clean base remains valid; never silently retarget it to current HEAD.
    await this.git.qualifySource(this.scope.workRoot,prepared.snapshot,signal)
    await this.git.retainSource(this.scope.workRoot,prepared.snapshot,signal)
    await this.command(work,intent,"create-profile",3,"create_profile",{key:record.key,data:record.payload,bodies:[]},signal)
    const profileReference={family:"profiles",key:record.key,digest:hash(contextJSON(record))}
    const read=parse(await work.send("reads",contextJSON({formatVersion:2,projectId:this.scope.projectId,operation:"read_profiles",
      subject:{key:record.key,digest:profileReference.digest}}),signal))
    if(read.kind!=="read")throw new ProjectPreparationHold("PROFILE_READ_UNAVAILABLE")
    let deployment:{kind:string;code?:string;reasonCode?:string;reason?:string}={kind:"held",code:"NATIVE_CONFIGURATION_UNAVAILABLE"}
    try{
      await provisionHarnessExecutionDeployment({...this.scope,forbiddenAreas:[this.scope.workRoot,this.scope.worktreeParent],
        profileRecordJSON:contextJSON(record)},this.native)
      deployment={kind:"prepared"}
    }catch(error){
      // Keep the established compatibility code for existing consumers, and attach a bounded,
      // secret-redacted specific reason so an endpoint/profile hold is never masked as generic settings unavailability.
      const compaction=error instanceof Error&&error.message.includes("foreground compaction")
      const rawMessage=error instanceof Error?error.message:""
      const cleaned=rawMessage.replace(/wh1\.\S*/gi,"[redacted]").replace(/wh1\./gi,"[redacted]")
        .replace(/[\u0000-\u001f\u007f]+/g," ").replace(/\s+/g," ").trim()
      const reason=(cleaned||"Execution settings are unavailable").slice(0,512)
      const propertyCode=(error as {code?:unknown}|null)?.code
      const explicitCode=typeof propertyCode==="string"&&/^[A-Z][A-Z0-9_]{1,63}$/.test(propertyCode)?propertyCode:
        /^([A-Z][A-Z0-9_]{2,63})(?::|\s|$)/.exec(rawMessage)?.[1]
      deployment={kind:"held",code:compaction?"NATIVE_COMPACTION_POLICY_REQUIRED":"NATIVE_EXECUTION_SETTINGS_UNAVAILABLE",
        ...(explicitCode?{reasonCode:explicitCode}:{}),reason}
      // Passive planning remains available; current start admission independently holds.
    }
    return {formatVersion:1,kind:"project-prepared",projectIntentId:intent,snapshot:prepared.snapshot,profile:record.key,
      profileReference,settings:record.payload,executionDeployment:deployment,launchAuthorized:false,
      next:"Prepare task contracts with writhelm_prepare_task. A prepared profile is not qualification or launch permission."}
  }
  /** Full selected approval packets, not a convenience subset of their clauses. Additional norms
   * may be included by their separately approved request IDs. Current pin_consumer checks closure. */
  private async approved(channel:BoundWorkChannel,ids:readonly string[],signal:AbortSignal){
    return approvedKnowledgePackets(async(operation,subject)=>
      parse(await channel.send("reads",contextJSON({formatVersion:1,projectId:this.scope.projectId,operation,subject}),signal)),
      this.scope.projectId,ids)
  }
  async resumeTask(intentId:string,work:BoundWorkChannel,knowledge:BoundWorkChannel,signal:AbortSignal){
    await this.custody.initialize()
    const original=await this.custody.read("task-preparation",this.key(intentId))
    if(original===undefined)throw new ProjectPreparationHold("TASK_PREPARATION_NOT_RETAINED")
    return this.task(parse(original),work,knowledge,signal)
  }
  async task(input:any,work:BoundWorkChannel,knowledge:BoundWorkChannel,signal:AbortSignal){
    await this.custody.initialize()
    const legacy=input?.verificationProfile===undefined
    const retained=typeof input?.intentId==="string"?await this.custody.read("task-preparation",this.key(input.intentId)):undefined
    if(legacy&&(retained===undefined||retained!==contextJSON(input)))
      throw new ProjectPreparationHold("TASK_VERIFICATION_PROFILE_REQUIRED")
    validateModelContract(projectTaskSchema(input?.stages!==undefined,legacy),input)
    closedObject(input,["intentId","projectIntentId","taskId","revision","title","approvalRequestIds","objective","scope","constraints",
      "criteria","escalation","expectedOutput","dependencies","assessmentRationale",
      ...(legacy?[]:["verificationProfile","contextualClauses","reviewScope","acceptanceRationale"]),
      ...(Object.hasOwn(input,"inheritedDecisionReferences")?["inheritedDecisionReferences"]:[]),
      ...(Object.hasOwn(input,"stages")?["stages"]:[])])
    if(work.scope!=="controller"||knowledge.scope!=="controller"||work.projectID!==this.scope.projectId||knowledge.projectID!==this.scope.projectId)nativeUnavailable()
    // Canonical key order for the in-memory object too: custody stores contextJSON (sorted keys),
    // while materializeVerification embeds JSON.stringify(cases/contextualClauses) into command bytes.
    // Without this, identical inputs differing only in JSON key order (or resumeTask's re-parse)
    // produce different command bytes under the same requestKey and fail custody retain.
    input=parse(contextJSON(input))
    const intent=input.intentId
    const inputRaw=contextJSON(input)
    if(retained!==undefined&&retained!==inputRaw)
      throw new ProjectPreparationHold("TASK_PREPARATION_CONFLICT",
        "Project preparation held: TASK_PREPARATION_CONFLICT. This intentId is already retained with different task content. Retry with identical content to recover the retained original, or use a new intentId for an unpublished correction (or pass its taskId with a successor revision for an already published task). No launch authorized.")
    const key={projectId:this.scope.projectId,taskId:input.taskId??this.id(intent,"task"),revision:BigInt(input.revision)}
    if(!uuidPattern.test(key.taskId)||key.revision<0n||key.revision>9223372036854775807n)nativeUnavailable()
    await this.custody.initialize()
    const prepared=await this.load(input.projectIntentId)
    await this.git.qualifySource(this.scope.workRoot,prepared.snapshot,signal)
    const selection=await this.approved(knowledge,input.approvalRequestIds,signal)
    const inherited:any[]=[]
    for(const reference of input.inheritedDecisionReferences??[]){
      const read=parse(await knowledge.send("reads",contextJSON({formatVersion:1,projectId:this.scope.projectId,
        operation:"read_approval_trace",subject:reference}),signal))
      inherited.push(requireInheritedDecision(read,reference))
    }
    // Validate the full criterion/disposition plan before any canonical task-side effect.
    const built=buildPreparedVerification(this.scope,input,selection,inherited,key)
    const {approved,sources}=built
    // Retain authored terms only after validation passes and before the first canonical task command.
    // A validation hold (e.g. CLAUSE_DISPOSITION_REQUIRED) must never poison intentId in custody, so
    // the model can correct the mapping under the same intentId without conflicting retained bytes.
    // Changing authored terms on an already retained original remains TASK_PREPARATION_CONFLICT above.
    await this.custody.retain("task-preparation",this.key(intent),inputRaw)
    const assessmentId=this.id(intent,"assessment"),manifestId=this.id(intent,"knowledge-manifest")
    await this.command(knowledge,intent,"assess",1,"record_assessment",{assessmentId,references:approved,rationale:input.assessmentRationale,links:[],blocked:[]},signal)
    await this.command(knowledge,intent,"pin-knowledge",1,"pin_consumer",{manifestId,consumerId:key.taskId,
      clauses:approved.filter(r=>r.kind==="clause"),contexts:approved.filter(r=>r.kind==="context"),dependencies:[],assessmentId},signal)
    const observed=parse(await knowledge.send("reads",contextJSON({formatVersion:1,projectId:this.scope.projectId,
      operation:"read_manifest",subject:{id:manifestId}}),signal))
    const manifest=observed.data?.record
    if(observed.kind!=="read"||manifest?.family!=="manifests"||manifest.key!==manifestId)nativeUnavailable()
    const base={code:[prepared.snapshot],knowledgeManifestId:manifestId,knowledgeManifestDigest:hash(contextJSON(manifest))}
    const applicability={projectId:this.scope.projectId,id:this.id(intent,"applicability"),revision:0}
    const applicabilityData={previous:null,
      entries:sources.map(source=>({source,areas:[input.scope.read],dependencies:[],state:"applicable",reason:input.assessmentRationale})),basis:sources}
    await this.command(work,intent,"applicability",3,"revise_applicability",{key:applicability,data:applicabilityData,bodies:[]},signal)
    const applicabilityReference={family:"applicability",key:applicability,
      digest:hash(contextJSON({formatVersion:1,family:"applicability",key:applicability,payload:applicabilityData}))}
    const {criteria,verificationKey,verification}=built
    const data={kind:"implementation",state:"executable",objective:input.objective,base,scope:input.scope,
       constraints:legacy?input.constraints:[...new Set([...input.constraints,verificationProfileConstraint])],
       dependencies:input.dependencies.map((d:any)=>({...d,producer:{...d.producer,revision:BigInt(d.producer.revision)}})),
      criteria,escalation:input.escalation,expectedOutput:input.expectedOutput,
      executionProfile:prepared.profileRecord.key,verificationPlan:verificationKey,approvedDesign:approved,unresolved:[],
      ...(input.stages?{stages:input.stages}:{})}
    await this.command(work,intent,"create-task",3,"create_task_revision",{key,data,newVerificationPlan:{key:verificationKey,data:verification},bodies:[]},signal)
    const inputKey={projectId:this.scope.projectId,id:this.id(intent,"inputs")}
    const stageSources=(input.stages??[]).flatMap((stage:any)=>stage.inputs)
    const mandatory=[...new Map([...sources,...stageSources].map(source=>[contextJSON(source),source])).values()]
    const inputData={task:key,base,applicability,items:mandatory.map(source=>({source,mandatory:true,reason:input.assessmentRationale,exactFragments:[]})),
      declaredClosureAssessment:{kind:"work",reference:applicabilityReference},knownGaps:[]}
    await this.command(work,intent,"pin-inputs",3,"pin_input_manifest",{key:inputKey,data:inputData,bodies:[]},signal)
    const inputRecord={formatVersion:1,family:"input-manifests",key:inputKey,payload:inputData}
    const taskRecord={formatVersion:1,family:"task-revisions",key,payload:data}
    // Retain the exact observed head update before dispatch. No retry silently adopts a later
    // generation or overwrites another chat's selected executable revision.
    const headCommandKey=this.id(intent,"publish-head")
    let originalHead=await this.custody.read("preparation-command",headCommandKey)
    if(originalHead===undefined){
      let cursor:string|null=null,head:any
      do{
        const page=parse(await work.send("reads",contextJSON({formatVersion:2,projectId:this.scope.projectId,
          operation:"list_work_records",subject:{family:"task-heads",taskId:key.taskId,cursor,pageSize:32}}),signal))
        if(page.kind!=="read"||!Array.isArray(page.data?.items))nativeUnavailable()
        const selector=page.data.items.find((r:any)=>r.key?.taskId===key.taskId)
        if(selector){
          const read=parse(await work.send("reads",contextJSON({formatVersion:2,projectId:this.scope.projectId,operation:"read_task_heads",
            subject:{key:selector.key,generation:selector.generation}}),signal))
          if(read.kind!=="read")nativeUnavailable()
          head=read.data?.payload??read.data?.record?.payload
          if(!head)nativeUnavailable()
        }
        cursor=page.data.nextCursor??null
      }while(cursor!==null&&!head)
      if(head?.executable&&BigInt(head.executable.revision.value)>=key.revision)
        throw new ProjectPreparationHold("TASK_REVISION_NOT_SUCCESSOR")
      const remainingDraft=head?.draft&&BigInt(head.draft.revision.value)>key.revision?head.draft:null
      const payload={key:{projectId:this.scope.projectId,taskId:key.taskId},expectedGeneration:head?.generation??null,
        title:input.title,draft:remainingDraft,executable:key,bodies:[]}
      originalHead=contextJSON({formatVersion:3,projectId:this.scope.projectId,requestKey:headCommandKey,operation:"set_task_head",payload})
      await this.custody.retain("preparation-command",headCommandKey,originalHead)
    }
    const published=await this.sendCommand(work,originalHead,signal)
    if(published.kind!=="settled"||published.outcome?.kind!=="success")throw new ProjectPreparationHold("TASK_HEAD_PUBLICATION_HELD")
    const result={kind:"task-prepared",task:key,taskReference:{family:"task-revisions",key,digest:hash(contextJSON(taskRecord))},
      manifest:{family:"input-manifests",key:inputKey,digest:hash(contextJSON(inputRecord))},profile:prepared.profileRecord.key,
      verificationPlan:verificationKey,launchAuthorized:false,
      next:"Use writhelm_prepare_dispatch with the prepared task intent IDs, then request the owner's native launch-order selection. Missing project-check support blocks verification, not safe task preparation."}
    await this.custody.retain("prepared-task",this.key(intent),contextJSON({result,dependencies:data.dependencies}))
    return result
  }
  async plan(intent:string,taskIntents:readonly string[],checks:readonly {id:string;safeRepeat:boolean;after:readonly string[]}[],
    allowedChecks:readonly string[],work:BoundWorkChannel,signal:AbortSignal){
    await this.custody.initialize()
    if(work.scope!=="controller"||work.projectID!==this.scope.projectId||!Array.isArray(taskIntents)||!taskIntents.length||
      taskIntents.length>128||new Set(taskIntents).size!==taskIntents.length||!Array.isArray(checks)||!checks.length||
      checks.length>128)nativeUnavailable()
    // The tool schema cannot express uniqueness of a nested field, so duplicate check ids are
    // model-reachable input semantics (typed, recoverable), not an environment fault. Every other
    // shape above is schema-enforced defense in depth and stays opaque.
    if(new Set(checks.map(c=>c.id)).size!==checks.length){
      const ids=checks.map(c=>c.id),duplicated=ids.find((id,_,all)=>all.indexOf(id)!==all.lastIndexOf(id))!
      throw new ModelSurfaceFault("DISPATCH_CHECK_DUPLICATE",`checks contain duplicate id '${duplicated}'; each check id may appear once`)
    }
    const entries=[]
    for(const taskIntent of taskIntents){
      const raw=await this.custody.read("prepared-task",this.key(taskIntent))
      if(raw===undefined)throw new ProjectPreparationHold("TASK_NOT_PREPARED_IN_THIS_CHAT")
      const {result,dependencies}=parse(raw)
      const futureDependencies=dependencies.filter((d:any)=>d.selectedResult===null).map((d:any)=>{
        if(d.readiness!=="implemented")throw new ProjectPreparationHold("FUTURE_DEPENDENCY_READINESS_UNSUPPORTED")
        return {producer:d.producer,readiness:d.readiness}
      })
      entries.push({task:result.task,manifest:result.manifest,profile:result.profile,
        resources:[{projectId:this.scope.projectId,resourceId:this.id(intent,"workspace:"+taskIntent)}],
        preparationId:this.id(intent,"prepare:"+taskIntent),startId:this.id(intent,"start:"+taskIntent),futureDependencies})
    }
    const candidateChecks=checks.map((check,index)=>{
      closedObject(check,["id","safeRepeat","after"])
      if(typeof check.safeRepeat!=="boolean"||!Array.isArray(check.after)||
        new Set(check.after).size!==check.after.length)nativeUnavailable()
      if(!allowedChecks.includes(check.id))
        throw new ModelSurfaceFault("DISPATCH_CHECK_UNKNOWN",`checks[${index}].id '${check.id}' is not an allowed check; allowed: ${allowedChecks.join(", ")}`)
      if(check.after.some((id:string)=>id===check.id||!checks.some(c=>c.id===id))){
        const reference=check.after.find((id:string)=>id===check.id||!checks.some(c=>c.id===id))!
        throw new ModelSurfaceFault("DISPATCH_CHECK_DEPENDENCY",`checks[${index}].after references '${reference}', which is not another check id in this plan; 'after' orders checks only (use [] for a single check); task ordering belongs to the task graph and launch-order edges`)
      }
      return {checkId:check.id,command:["project-check-v1",check.id],safeRepeat:check.safeRepeat,dependencies:check.after}
    })
    const planId=this.id(intent,"dispatch-plan"),payload={formatVersion:3,projectId:this.scope.projectId,planId,
      controllerId:this.scope.controllerId,entries,candidateChecks}
    const receipt=await this.command(work,intent,"record-plan",3,"record_dispatch_plan",payload,signal)
    const ref=receipt.outcome.result
    if(ref?.key?.id!==planId||typeof ref.digest!=="string"||!/^[a-f0-9]{64}$/.test(ref.digest))nativeUnavailable()
    return {kind:"dispatch-prepared",planId,planReference:{family:"dispatch-plans",key:ref.key,digest:ref.digest},
      tasks:entries.map(e=>e.task),checks:candidateChecks,launchAuthorized:false,
      next:"Show the concise task/dependency graph. Call writhelm_request_launch_order with this planId and the proposed owner ordering; only an explicit native owner selection permits launch."}
  }
}
