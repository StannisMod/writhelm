// SPDX-License-Identifier: AGPL-3.0-only
import protocol from "./generated/model-knowledge.js"
import {nativeUnavailable} from "./native-runtime-client.js"
type Schema=Record<string,any>
export class ModelContractFault extends Error {
  constructor(readonly field:string,detail?:string){
    super("INVALID_MODEL_INPUT at "+field+(detail?"; "+detail:"")+"; follow the typed operation schema. No command was sent.")}
}
/** Model-facing input fault outside structural schema evaluation: unknown, missing, misplaced or
 * ambiguous flat parameters, operations, definitions or namespaces. Precise and recoverable so
 * the model corrects its next call without reading diagnostic sources; never a capability grant. */
export class ModelSurfaceFault extends Error {
  constructor(readonly code:string,detail:string){super("INVALID_MODEL_INPUT "+code+": "+detail+" No command was sent.")}
}
export const knowledgeProtocol=protocol as unknown as {formatVersion:number;commands:Record<string,Schema>;reads:Record<string,Schema>;authoring:Record<string,Schema>;help:Record<string,string>}
/** No eval/compilation or independent handwritten shape rules. Interprets the bounded generated
 * structural vocabulary only. Unknown schema features fail closed; service domain admission remains
 * authoritative. Exact numbers elsewhere retain their existing lossless wire path. */
export function validateModelContract(schema:Schema,value:unknown):void {
  let nodes=0
  let field="$"
  let detail=""
  // Check every schema branch before evaluation: an unsupported feature must not disappear
  // behind a successful union arm or an unselected conditional. Property/definition names
  // and const/enum values are data, not schema keywords.
  const keywords=new Set(["$defs","$ref","type","const","enum","anyOf","oneOf","allOf","if","then","else",
    "minLength","maxLength","pattern","minimum","maximum","items","minItems","maxItems","uniqueItems",
    "properties","required","additionalProperties","description"])
  const inspect=(s:any,depth=0):void=>{
    if(++nodes>100000||depth>40||!s||typeof s!=="object"||Array.isArray(s)||
      Object.keys(s).some(key=>!keywords.has(key)))throw new ModelContractFault("$","unsupported schema feature")
    if(s.type!==undefined&&!["null","boolean","string","integer","array","object"].includes(s.type))
      throw new ModelContractFault("$","unsupported type")
    if(s.additionalProperties!==undefined&&typeof s.additionalProperties!=="boolean")
      throw new ModelContractFault("$","additionalProperties must be boolean")
    for(const key of ["$defs","properties"])for(const child of Object.values(s[key]??{}))inspect(child,depth+1)
    for(const key of ["anyOf","oneOf","allOf"])if(s[key]!==undefined){
      if(!Array.isArray(s[key]))throw new ModelContractFault("$")
      for(const child of s[key])inspect(child,depth+1)
    }
    for(const key of ["items","if","then","else"])if(s[key]!==undefined)inspect(s[key],depth+1)
  }
  inspect(schema)
  nodes=0
  const identity=(v:any):string=>Array.isArray(v)?"["+v.map(identity).join(",")+"]":
    v&&typeof v==="object"?"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+identity(v[k])).join(",")+"}":JSON.stringify(v)
  const check=(s:Schema,v:any,depth=0,path="$"):boolean=>{
    field=path;detail=""
    if(++nodes>100000||depth>40)return false
    if(s.$ref){
      if(typeof s.$ref!=="string"||!s.$ref.startsWith("#/$defs/")){detail="invalid $ref";return false}
      const target=schema.$defs?.[s.$ref.slice(8)]
      if(!target){detail="unresolved $ref "+String(s.$ref);return false}
      if(!check(target,v,depth+1,path))return false
    }
    if(s.anyOf&&!s.anyOf.some((part:Schema)=>check(part,v,depth+1,path))){detail="value matches no anyOf arm";return false}
    if(s.oneOf&&s.oneOf.filter((part:Schema)=>check(part,v,depth+1,path)).length!==1){detail="value must match exactly one oneOf arm";return false}
    if(s.allOf&&!s.allOf.every((part:Schema)=>check(part,v,depth+1,path))){detail="an allOf branch failed";return false}
    if(s.if){const branch=check(s.if,v,depth+1,path)?s.then:s.else;if(branch&&!check(branch,v,depth+1,path)){detail="conditional branch failed";return false}}
    if(Object.hasOwn(s,"const")&&identity(v)!==identity(s.const)){detail="expected const "+JSON.stringify(s.const);return false}
    if(s.enum&&!s.enum.some((item:any)=>identity(item)===identity(v))){detail="expected one of "+JSON.stringify(s.enum);return false}
    if(s.type!==undefined&&!({
      null:v===null,boolean:typeof v==="boolean",string:typeof v==="string",
      integer:Number.isSafeInteger(v),array:Array.isArray(v),
      object:v!==null&&typeof v==="object"&&!Array.isArray(v),
    } as Record<string,boolean>)[s.type]){detail="expected type "+s.type;return false}
    if(typeof v==="string"){
      if(!v.isWellFormed()){detail="string is not well-formed Unicode";return false}
      if((s.minLength!==undefined&&[...v].length<s.minLength)||(s.maxLength!==undefined&&[...v].length>s.maxLength)){
        detail="string length outside "+(s.minLength??0)+".."+(s.maxLength??"unbounded");return false}
      if(s.pattern!==undefined&&!new RegExp(s.pattern,"u").test(v)){detail="string does not match pattern "+s.pattern;return false}
    }
    if(typeof v==="number"&&!((s.minimum===undefined||v>=s.minimum)&&(s.maximum===undefined||v<=s.maximum))){
      detail="number outside "+(s.minimum??"-")+".."+(s.maximum??"+");return false}
    if(Array.isArray(v)){
      if((s.minItems!==undefined&&v.length<s.minItems)||(s.maxItems!==undefined&&v.length>s.maxItems)){detail="array length outside bounds";return false}
      if(s.items!==undefined&&!v.every((item,index)=>check(s.items,item,depth+1,path+"["+index+"]")))return false
      if(s.uniqueItems&&new Set(v.map(identity)).size!==v.length){detail="array items are not unique";return false}
    }
    if(v!==null&&typeof v==="object"&&!Array.isArray(v)){
      for(const key of (s.required??[]) as string[])if(!Object.hasOwn(v,key)){
        field=path+"."+key;detail="missing required property '"+key+"'";return false}
      for(const key of Object.keys(v)){
        if(Object.hasOwn(s.properties??{},key)){if(!check(s.properties[key],v[key],depth+1,path+"."+key))return false}
        else if(s.additionalProperties===false){field=path+"."+key;detail="unexpected property '"+key+"'";return false}
      }
      return true
    }
    return true
  }
  if(!check(schema,value))throw new ModelContractFault(field,detail)
}
/** Export only the referenced definition closure, not all unrelated protocol vocabulary. */
export function operationSchema(kind:"commands"|"reads"|"authoring",operation:string):Schema {
  const original=knowledgeProtocol[kind][operation]
  if(!original)throw new ModelSurfaceFault("UNKNOWN_OPERATION",`'${String(operation)}' is not a ${kind} operation of this protocol`)
  const {$defs,...shape}=original,definitions:Schema={}
  const visit=(value:any)=>{
    if(!value||typeof value!=="object")return
    if(typeof value.$ref==="string"){
      const name=value.$ref.slice(8)
      if(!Object.hasOwn(definitions,name)){
        if(!$defs?.[name])nativeUnavailable()
        definitions[name]=$defs[name];visit($defs[name])
      }
    }
    for(const [key,child]of Object.entries(value))if(key!=="$defs")visit(child)
  }
  visit(shape)
  return {...shape,...(Object.keys(definitions).length?{$defs:definitions}:{})}
}
/** Flat model-facing read surface: the model never authors nested JSON. It supplies the operation
 * and its named parameters (or an exact wr1_ reference); the adapter composes the exact wire
 * subject, injects project identity and validates the composed value against the generated
 * operation schema. Everything is derived from the bounded generated vocabulary only. */
const readReferencePattern="^wr1_[A-Za-z0-9_-]{24}$"
const readParameterDefaults:Record<string,unknown>={cursor:null,pageSize:32,pendingOnly:false}
type ReadArm={kind:unknown;properties:Record<string,Schema>;required:readonly string[];flat:Record<string,readonly string[]>}
type ReadComposition={parameters:readonly string[];arms:ReadArm[]}
const readSurface=(()=>{
  const compositions:Record<string,ReadComposition>={}
  const parameterSchemas:Record<string,Schema>={}
  for(const operation of Object.keys(knowledgeProtocol.reads)){
    const closed=operationSchema("reads",operation)
    const defs=(closed.$defs??{}) as Record<string,Schema>
    const resolve=(schema:Schema):Schema=>{
      let current=schema
      while(current.$ref!==undefined){
        const target=defs[current.$ref.slice(8)]
        if(!target)throw new ModelContractFault("$","unresolvable protocol reference "+String(current.$ref))
        current=target
      }
      return current
    }
    const subject=resolve(closed)
    const parameters=new Set<string>()
    const arms:ReadArm[]=[]
    for(const arm of subject.anyOf??[subject]){
      const resolved=resolve(arm)
      const flat:Record<string,readonly string[]>={}
      for(const [name,property] of Object.entries(resolved.properties??{}) as Array<[string,Schema]>){
        const target=resolve(property)
        if(name==="kind"&&target.const!==undefined){flat[name]=[];continue}
        if(target.properties?.revisionId!==undefined&&target.properties?.document?.$ref==="#/$defs/documentKey"){
          const documentKey=resolve(target.properties.document)
          if(documentKey.properties?.documentId){parameters.add("documentId");parameterSchemas.documentId=documentKey.properties.documentId}
          parameters.add("revisionId");parameterSchemas.revisionId=target.properties.revisionId
          flat[name]=["documentId","revisionId"]
          continue
        }
        if(target.type!==undefined||target.anyOf!==undefined){parameters.add(name);parameterSchemas[name]=property;flat[name]=[name]}
      }
      arms.push({kind:resolved.properties?.kind?.const,properties:resolved.properties??{},
        required:(resolved.required??[]) as string[],flat})
    }
    compositions[operation]={parameters:[...parameters],arms}
  }
  return {compositions,parameterSchemas}
})()
export const typedKnowledgeReadInput={
  type:"object",additionalProperties:false,
  properties:{
    operation:{type:"string",enum:Object.keys(knowledgeProtocol.reads)},
    reference:{type:"string",pattern:readReferencePattern},
    format:{type:"string",enum:["readable","canonical"]},
    ...readSurface.parameterSchemas}}
export function composeReadSubject(operation:string,input:Record<string,unknown>,projectId:string):Record<string,unknown>{
  const composition=readSurface.compositions[operation]
  if(!composition)throw new ModelSurfaceFault("UNKNOWN_OPERATION",`'${String(operation)}' is not a current-authorized knowledge read; available: ${Object.keys(readSurface.compositions).join(", ")}`)
  const supplied=Object.keys(input).filter(key=>key!=="operation"&&key!=="format")
  const unknown=supplied.filter(key=>!composition.parameters.includes(key))
  if(unknown.length)throw new ModelSurfaceFault("UNKNOWN_PARAMETER",`'${unknown.join("', '")}' is not a parameter of knowledge read '${operation}'; it takes: ${composition.parameters.join(", ")}`)
  const arm=composition.arms.find(candidate=>candidate.required.every(name=>
    (candidate.flat[name]??[]).every(parameter=>input[parameter]!==undefined||readParameterDefaults[parameter]!==undefined)))
    ??composition.arms[0]!
  const subject:Record<string,unknown>={}
  const consumed=new Set<string>()
  for(const name of arm.required){
    if(name==="kind"&&arm.kind!==undefined){subject.kind=arm.kind;continue}
    const parameters=arm.flat[name]??[]
    const missing=parameters.filter(parameter=>input[parameter]===undefined&&readParameterDefaults[parameter]===undefined)
    if(missing.length)throw new ModelSurfaceFault("MISSING_PARAMETER",
      `knowledge read '${operation}' requires ${missing.join(" and ")}${parameters.length===2?" (the adapter composes the exact revision key and injects projectId)":""}`)
    if(parameters.length===2){
      subject[name]={document:{projectId,documentId:input.documentId},revisionId:input.revisionId}
      consumed.add("documentId");consumed.add("revisionId")
    }else{
      subject[name]=input[name]!==undefined?input[name]:readParameterDefaults[name]!
      consumed.add(name)
    }
  }
  for(const [name] of Object.entries(arm.properties)){
    const parameters=arm.flat[name]
    if(parameters?.length===1&&!(name in subject)&&input[name]!==undefined){subject[name]=input[name];consumed.add(name)}
  }
  const unconsumed=supplied.filter(key=>!consumed.has(key))
  if(unconsumed.length)throw new ModelSurfaceFault("AMBIGUOUS_PARAMETER",
    `'${unconsumed.join("', '")}' does not belong to the selected exact shape of knowledge read '${operation}'; supply the parameters of one exact reference`)
  return subject
}
export function typedReadInput(input:any,projectId:string){
  if(input?.json!==undefined)return input // exact retained legacy wire call, never model-advertised
  if(!input||typeof input!=="object"||Array.isArray(input))
    throw new ModelSurfaceFault("NOT_AN_OBJECT","the knowledge read tool takes flat parameters (operation plus named values) or an exact wr1_ reference; never a nested or JSON-encoded subject")
  const allowed=["operation","reference","format",...Object.keys(readSurface.parameterSchemas)]
  const unknown=Object.keys(input).filter(key=>!allowed.includes(key))
  if(unknown.length)throw new ModelSurfaceFault("UNKNOWN_PARAMETER",
    `'${unknown.join("', '")}' is not a knowledge read parameter; available: ${allowed.join(", ")}. The adapter composes the exact subject; never nest or JSON-encode parameters`)
  if(input.format!==undefined&&input.format!=="readable"&&input.format!=="canonical")
    throw new ModelSurfaceFault("INVALID_PARAMETER",`format must be "readable" or "canonical", not ${JSON.stringify(input.format)}`)
  if(input.reference!==undefined){
    if(input.operation!==undefined)throw new ModelSurfaceFault("AMBIGUOUS_PARAMETER","supply either operation or an exact wr1_ reference, not both")
    if(typeof input.reference!=="string"||!new RegExp(readReferencePattern,"u").test(input.reference))
      throw new ModelSurfaceFault("INVALID_PARAMETER","reference must be an exact wr1_ reference string")
    const extra=Object.keys(input).filter(key=>key!=="reference"&&key!=="format")
    if(extra.length)throw new ModelSurfaceFault("AMBIGUOUS_PARAMETER",`'${extra.join("', '")}' cannot be combined with an exact reference read`)
    return {reference:input.reference,...(input.format?{format:input.format}:{})}
  }
  if(input.operation===undefined)throw new ModelSurfaceFault("MISSING_PARAMETER",
    `supply operation (one of: ${Object.keys(readSurface.compositions).join(", ")}) or an exact wr1_ reference`)
  if(typeof input.operation!=="string")throw new ModelSurfaceFault("INVALID_PARAMETER","operation must be a string")
  const subject=composeReadSubject(input.operation,input,projectId)
  validateModelContract(operationSchema("reads",input.operation),subject)
  return {json:JSON.stringify({formatVersion:1,projectId:input.operation==="list_projects"?null:projectId,
    operation:input.operation,subject}),...(input.format?{format:input.format}:{})}
}
/** Compact diagnostics use explicit operation/definition/file selection; never return the source
 * bundle by default or direct an agent to a spill file outside its granted filesystem scope. */
export function modelContractHelp(schemas:Readonly<Record<string,string>>,input:any):string {
  if(!input||typeof input!=="object"||Object.keys(input).some(k=>!["name","operation","definition","file","offset"].includes(k)))
    throw new ModelSurfaceFault("INVALID_PARAMETER","schema help takes name and optional operation, definition, file, offset")
  if(typeof input.name!=="string"||!Object.hasOwn(schemas,input.name))
    throw new ModelSurfaceFault("UNKNOWN_NAMESPACE",`'${String(input?.name)}' is not a schema namespace; available: ${Object.keys(schemas).join(", ")}`)
  const kind=input.name==="knowledge-command1"?"commands":input.name==="knowledge-read1"?"reads":undefined
  if(input.file!==undefined){
    if(typeof input.file!=="string")throw new ModelSurfaceFault("INVALID_PARAMETER","file must be a path from the namespace's diagnostic file list")
    if(input.operation!==undefined||input.definition!==undefined)
      throw new ModelSurfaceFault("AMBIGUOUS_PARAMETER","file selection cannot be combined with operation or definition")
    const bundle=JSON.parse(schemas[input.name]!),file=bundle.files?.find((f:any)=>f.path===input.file)
    const offset=input.offset??0
    if(!file)throw new ModelSurfaceFault("UNKNOWN_FILE",`'${input.file}' is not a diagnostic file of '${input.name}'; available: ${(bundle.files??[]).map((f:any)=>f.path).join(", ")}`)
    if(!Number.isSafeInteger(offset)||offset<0||offset>file.source.length)
      throw new ModelSurfaceFault("INVALID_PARAMETER",`offset must be an integer between 0 and ${file.source.length}`)
    if(offset>0&&/[\uDC00-\uDFFF]/u.test(file.source[offset]??"")&&/[\uD800-\uDBFF]/u.test(file.source[offset-1]))
      throw new ModelSurfaceFault("INVALID_PARAMETER","offset must not split a surrogate pair")
    let end=Math.min(offset+4000,file.source.length)
    if(end<file.source.length&&/[\uD800-\uDBFF]/u.test(file.source[end-1]))end--
    return JSON.stringify({kind:"diagnostic-source-page",namespace:input.name,path:file.path,sha256:file.sha256,
      offset,nextOffset:end<file.source.length?end:null,source:file.source.slice(offset,end)})
  }
  if(input.offset!==undefined)throw new ModelSurfaceFault("MISSING_PARAMETER","offset requires file selection")
  if(kind&&input.operation!==undefined){
    const route=Object.hasOwn(knowledgeProtocol.authoring,input.operation)?"authoring":kind
    const schema=operationSchema(route,input.operation)
    if(input.definition!==undefined){
      const definition=schema.$defs?.[input.definition]
      if(!definition)throw new ModelSurfaceFault("UNKNOWN_DEFINITION",
        `'${input.definition}' is not a definition of ${route} operation '${input.operation}'; available: ${Object.keys(schema.$defs??{}).join(", ")}`)
      return JSON.stringify({operation:input.operation,definition:input.definition,schema:definition})
    }
    const {$defs,...shape}=schema
    return JSON.stringify({formatVersion:knowledgeProtocol.formatVersion,operation:input.operation,
      description:knowledgeProtocol.help[input.operation]??"Exact current-authorized read. No latest fallback, cached rights or canonical mutation.",
      schema:shape,definitions:Object.keys($defs??{}),
      detail:"Select definition by name through this same tool. Sources are optional diagnostics, not required authoring input."})
  }
  if(input.definition!==undefined||input.operation!==undefined)
    throw new ModelSurfaceFault("AMBIGUOUS_PARAMETER",`'${input.name}' has no inline operation/definition help; work operations load through writhelm_work_contract`)
  const bundle=JSON.parse(schemas[input.name]!)
  return JSON.stringify({namespace:input.name,operations:kind?Object.keys(knowledgeProtocol[kind]):[],
    authoring:kind==="commands"?["writhelm_propose_document","writhelm_request_review"]:[],
    diagnosticFiles:(bundle.files??[]).map((f:any)=>({path:f.path,sha256:f.sha256})),
    detail:input.name.startsWith("work-")
      ?"Use writhelm_work_contract with kind commands/reads, then operation and optional definition. It loads one exact typed operation into this chat, not the whole work protocol. Sources are optional diagnostics."
      :"Use flat named parameters for reads: operation plus cursor/pageSize/ids/digests, never a nested or JSON-encoded subject. For details select operation, then definition; optional sources use file and offset (4000-character pages). No external filesystem read required."})
}
