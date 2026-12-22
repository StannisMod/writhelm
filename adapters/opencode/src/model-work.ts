// SPDX-License-Identifier: AGPL-3.0-only
import contract from "./generated/model-work.js"
import {validateModelContract,ModelContractFault} from "./model-contracts.js"
import {contextJSON} from "./native-context-codec.js"
type Schema=Record<string,any>
const protocol=contract as unknown as {commands:Record<string,Schema>;reads:Record<string,Schema>;$defs:Record<string,Schema>}
export const modelWorkOperations={commands:Object.keys(protocol.commands),reads:Object.keys(protocol.reads)}
const long=(s:Schema)=>s.type==="integer"&&(s.maximum===undefined||!Number.isSafeInteger(s.maximum))
const minimum=(s:Schema)=>s.minimum===undefined?-9223372036854775808n:Number.isSafeInteger(s.minimum)?BigInt(s.minimum):-9223372036854775808n
const maximum=(s:Schema)=>s.maximum===undefined||!Number.isSafeInteger(s.maximum)?9223372036854775807n:BigInt(s.maximum)
function external(schema:any):any {
  if(Array.isArray(schema))return schema.map(external)
  if(!schema||typeof schema!=="object")return schema
  if(long(schema))return {type:"string",pattern:minimum(schema)<0n?"^(0|-?[1-9][0-9]*)$":"^(0|[1-9][0-9]*)$",
    maxLength:20,description:"Exact Int64 decimal string, not a JavaScript number. Wire encoding remains the original integer."}
  return Object.fromEntries(Object.entries(schema).map(([k,v])=>[k,external(v)]))
}
export function workOperationSchema(kind:"commands"|"reads",operation:string,model=true):Schema {
  const selected=protocol[kind][operation];if(!selected)throw new ModelContractFault("$.operation")
  const defs:Schema={}
  const visit=(s:any)=>{
    if(!s||typeof s!=="object")return
    if(s.$ref){const name=s.$ref.slice(8);if(!Object.hasOwn(defs,name)){defs[name]=protocol.$defs[name];if(!defs[name])throw Error("Invalid packaged work contract");visit(defs[name])}}
    for(const child of Object.values(s))visit(child)
  }
  const root=selected.$ref?protocol.$defs[selected.$ref.slice(8)]!:selected
  visit(root)
  return model?external({...root,$defs:defs}):{...root,$defs:defs}
}
/** Int64 strings are normalized only where the authoritative schema declares an integer.
 * No global string/number coercion, hashing by the model, lossy JSON parse or change to wire bytes. */
export function prepareTypedWork(kind:"commands"|"reads",input:any,projectId:string):string {
  const field=kind==="commands"?"payload":"subject",keys=kind==="commands"?["operation","requestKey","payload"]:["operation","subject","format"]
  if(!input||typeof input!=="object"||Object.keys(input).some(k=>!keys.includes(k)))throw new ModelContractFault("$")
  if(kind==="commands"&&(typeof input.requestKey!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.requestKey)))throw new ModelContractFault("$.requestKey")
  if(input.format!==undefined&&!["readable","canonical"].includes(input.format))throw new ModelContractFault("$.format")
  const schema=workOperationSchema(kind,input.operation,false)
  validateModelContract(external(schema),input[field])
  let nodes=0
  const convert=(s:Schema,v:any):any=>{
    if(++nodes>100000)throw new ModelContractFault("$")
    if(s.$ref)return convert(schema.$defs[s.$ref.slice(8)],v)
    if(long(s)){const n=BigInt(v);if(n<minimum(s)||n>maximum(s))throw new ModelContractFault("$.Int64");return n}
    const variants=s.oneOf??s.anyOf
    if(variants){
      const branch=variants.find((part:Schema)=>{try{validateModelContract({...external(part),$defs:external(schema.$defs)},v);return true}catch{return false}})
      if(!branch)throw new ModelContractFault("$")
      return convert(branch,v)
    }
    if(Array.isArray(v))return v.map(x=>convert(s.items,x))
    if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,s.properties?.[k]?convert(s.properties[k],x):x]))
    return v
  }
  return contextJSON({formatVersion:kind==="commands"?3:2,projectId,operation:input.operation,
    ...(kind==="commands"?{requestKey:input.requestKey}:{}),[field]:convert(schema,input[field])},kind==="commands"?2*1024*1024:16384)
}
/** Per-chat disposable documentation selection, not shared planner state, authority or a source cache.
 * Loading one operation specializes only that chat's next model-facing schema. Runtime always checks
 * the actual requested operation against this same packaged contract and current service rights. */
export class WorkModelContracts {
  private selected=new Map<string,Partial<Record<"commands"|"reads",string>>>()
  input(kind:"commands"|"reads",sessionID?:string):Schema {
    const operation=sessionID?this.selected.get(sessionID)?.[kind]:undefined
    const field=kind==="commands"?"payload":"subject"
    const shape=operation?workOperationSchema(kind,operation):{type:"object"}
    const {$defs,...body}=shape
    return normalizeModelToolSchema({type:"object",additionalProperties:false,required:kind==="commands"?["operation","requestKey",field]:["operation",field],
      properties:{operation:operation?{const:operation}:{type:"string",enum:modelWorkOperations[kind]},
        ...(kind==="commands"?{requestKey:{type:"string",pattern:"^[a-f0-9-]{36}$"}}:{format:{type:"string",enum:["readable","canonical"]}}),
        [field]:body},...($defs?{$defs}:{})})
  }
  describe(sessionID:string,input:any):string {
    if(!input||typeof input!=="object"||Object.keys(input).some(k=>!["kind","operation","definition"].includes(k))||
      !["commands","reads"].includes(input.kind))throw new ModelContractFault("$")
    const kind=input.kind as "commands"|"reads"
    if(input.operation===undefined)return JSON.stringify({kind,operations:modelWorkOperations[kind],
      next:"Select operation. Its typed input will be loaded into this chat's next work tool. Details use definition, never external files."})
    const schema=workOperationSchema(kind,input.operation),{$defs,...shape}=schema
    if(input.definition!==undefined){
      if(!Object.hasOwn($defs??{},input.definition))throw new ModelContractFault("$.definition")
      return JSON.stringify({operation:input.operation,definition:input.definition,schema:$defs[input.definition]})
    }
    if(this.selected.size>=128&&!this.selected.has(sessionID))this.selected.delete(this.selected.keys().next().value!)
    this.selected.set(sessionID,{...this.selected.get(sessionID),[kind]:input.operation})
    return JSON.stringify({operation:input.operation,schema:shape,definitions:Object.keys($defs??{}),
      inputLoaded:true,integerRule:"Int64 fields are canonical decimal strings in typed tools; adapter preserves exact original integer wire encoding.",
      limits:"Shape is not authority, approval, readiness or execution permission. Current service domain checks remain mandatory."})
  }
}

/** Model-facing JSON Schema normalization for Moonshot Flavored JSON Schema (MFJS).
 * Measured root cause (2026-12-22, stand satellite CLI 2.4.2, kimi-code-plan-global/k3.2-flash):
 * Moonshot's gateway validates tool `parameters` with walle's pre-fix ref-termination check
 * (MoonshotAI/walle @ e5c4ecf341 `checkRefTermination`), where only `type`, `anyOf` (not `oneOf`)
 * and `$ref` drive termination, and a node without scalar `type` (`{const:...}` or `{oneOf:[...]}`)
 * falls through to `return false` ("detected infinite recursion without termination condition"),
 * reported at the `$ref` property path that reached it (ours: `properties.payload.properties.data`).
 * Host 2.4.2 passes plain JSON Schema tool `input` unchanged, so model-facing `input` must be clean.
 * Semantics-preserving steps:
 *  1. `const` without `type` gains the exact JSON type of its literal (identity);
 *  2. homogeneous `enum` without `type` gains its common element type (identity);
 *  3. `oneOf` becomes `anyOf` ONLY when all branch pairs are provably pairwise disjoint by sound
 *     structural rules over `$ref` resolution; non-proven `oneOf` nodes stay untouched.
 * Server-side validation (`prepareTypedWork`, `validateModelContract`) never reads this `input`
 * and keeps validating the original packaged contract unchanged. */
const mfjsSchemaMapKeys=new Set(["properties","$defs","definitions","patternProperties","dependentSchemas"])
const mfjsSchemaListKeys=new Set(["oneOf","anyOf","allOf","prefixItems"])
const mfjsSchemaNodeKeys=new Set(["items","additionalProperties","unevaluatedProperties","unevaluatedItems","contains","not","if","then","else","propertyNames"])
const isPlainSchema=(v:unknown):v is Schema=>typeof v==="object"&&v!==null&&!Array.isArray(v)
const literalType=(v:unknown):string|undefined=>{
  if(v===null)return "null"
  if(typeof v==="boolean")return "boolean"
  if(typeof v==="number")return Number.isInteger(v)?"integer":"number"
  if(typeof v==="string")return "string"
  return undefined
}
function typesOverlap(a:Set<string>,b:Set<string>):boolean {
  for(const x of a)for(const y of b){
    if(x===y)return true
    if((x==="integer"&&y==="number")||(x==="number"&&y==="integer"))return true
  }
  return false
}
function intersectTypes(a:Set<string>|undefined,b:Set<string>):Set<string> {
  if(!a)return new Set(b)
  const out=new Set<string>()
  for(const x of a)for(const y of b){
    if(x===y)out.add(x)
    else if((x==="number"&&y==="integer")||(x==="integer"&&y==="number"))out.add("integer")
  }
  return out
}
function resolveSchemaPtr(root:Schema,ref:string):unknown {
  let t:unknown=root
  for(const raw of ref.slice(2).split("/")){
    const seg=raw.replace(/~1/g,"/").replace(/~0/g,"~")
    if(!isPlainSchema(t)&&!Array.isArray(t))return undefined
    t=(t as Record<string,unknown>)[seg]
  }
  return t
}
function schemaTypeSet(node:unknown,root:Schema,depth=0):Set<string>|undefined {
  if(!isPlainSchema(node)||depth>30)return undefined
  if(typeof node.$ref==="string"&&node.$ref.startsWith("#/")){
    const base=schemaTypeSet(resolveSchemaPtr(root,node.$ref),root,depth+1)
    if(!base)return undefined
    const sibs:Schema={...node};delete sibs.$ref
    if(Object.keys(sibs).length===0)return base
    const st=schemaTypeSet(sibs,root,depth+1)
    return st?intersectTypes(base,st):base
  }
  let ts:Set<string>|undefined
  if(typeof node.type==="string")ts=new Set([node.type])
  else if(Array.isArray(node.type))ts=new Set(node.type.filter((x:unknown):x is string=>typeof x==="string"))
  if("const" in node){
    const ct=literalType(node.const)
    if(!ct)return undefined
    ts=ts?intersectTypes(ts,ct==="integer"?new Set(["integer","number"]):new Set([ct])):(ct==="integer"?new Set(["integer","number"]):new Set([ct]))
  } else if(Array.isArray(node.enum)&&node.enum.length){
    const ets=new Set<string>()
    for(const v of node.enum){
      const ct=literalType(v)
      if(!ct)return undefined
      ets.add(ct);if(ct==="integer")ets.add("number")
    }
    ts=ts?intersectTypes(ts,ets):ets
  }
  if(ts)return ts
  for(const key of ["oneOf","anyOf"]){
    const br=(node as Schema)[key]
    if(Array.isArray(br)&&br.length){
      const acc=new Set<string>()
      for(const b of br){
        const bts=schemaTypeSet(b,root,depth+1)
        if(!bts)return undefined
        for(const t of bts)acc.add(t)
      }
      return acc
    }
  }
  return undefined
}
function forbidsProperty(node:Schema,key:string):boolean {
  if(node.additionalProperties!==false)return false
  if(isPlainSchema(node.properties)&&Object.hasOwn(node.properties,key))return false
  if(isPlainSchema(node.patternProperties)){
    for(const pat of Object.keys(node.patternProperties)){
      try{if(new RegExp(pat).test(key))return false}catch{return false}
    }
  }
  return true
}
/** Sound sufficient condition: no JSON instance can satisfy both a and b. */
function schemaDisjoint(a:unknown,b:unknown,root:Schema,depth=0):boolean {
  if(!isPlainSchema(a)||!isPlainSchema(b)||depth>30)return false
  for(const side of [0,1]){
    const x=side===0?a:b,y=side===0?b:a
    if(!("$ref" in x)&&Object.keys(x).every(k=>["oneOf","anyOf","description","title"].includes(k))){
      const br=Array.isArray(x.oneOf)&&x.oneOf.length?x.oneOf:Array.isArray(x.anyOf)&&x.anyOf.length?x.anyOf:undefined
      if(br)return br.every(item=>schemaDisjoint(item,y,root,depth+1))
    }
  }
  if(typeof a.$ref==="string"&&a.$ref.startsWith("#/"))
    return Object.keys(a).length===1?schemaDisjoint(resolveSchemaPtr(root,a.$ref),b,root,depth+1):false
  if(typeof b.$ref==="string"&&b.$ref.startsWith("#/"))
    return Object.keys(b).length===1?schemaDisjoint(a,resolveSchemaPtr(root,b.$ref),root,depth+1):false
  if("const" in a&&"const" in b)return JSON.stringify(a.const)!==JSON.stringify(b.const)
  const ta=schemaTypeSet(a,root),tb=schemaTypeSet(b,root)
  if(ta&&tb&&ta.size>0&&tb.size>0&&!typesOverlap(ta,tb))return true
  if("const" in a&&Array.isArray(b.enum)&&b.enum.every(v=>JSON.stringify(a.const)!==JSON.stringify(v)))return true
  if("const" in b&&Array.isArray(a.enum)&&a.enum.every(v=>JSON.stringify(b.const)!==JSON.stringify(v)))return true
  const objA=ta?.size===1&&ta.has("object"),objB=tb?.size===1&&tb.has("object")
  if(objA&&objB&&!("$ref" in a)&&!("$ref" in b)){
    const ra=Array.isArray(a.required)?a.required:[],rb=Array.isArray(b.required)?b.required:[]
    for(const k of ra)if(typeof k==="string"&&forbidsProperty(b,k))return true
    for(const k of rb)if(typeof k==="string"&&forbidsProperty(a,k))return true
    if(isPlainSchema(a.properties)&&isPlainSchema(b.properties)){
      for(const k of ra)if(typeof k==="string"&&rb.includes(k)&&k in a.properties&&k in b.properties&&schemaDisjoint(a.properties[k],b.properties[k],root,depth+1))return true
    }
  }
  return false
}
export function normalizeModelToolSchema(schema:Schema):Schema {
  const root:Schema=structuredClone(schema)
  const walk=(node:unknown):unknown=>{
    if(!isPlainSchema(node))return node
    const out:Schema={}
    for(const [k,v] of Object.entries(node)){
      if(mfjsSchemaMapKeys.has(k)&&isPlainSchema(v)){
        const mapped:Schema={}
        for(const [nk,nv] of Object.entries(v))mapped[nk]=walk(nv)
        out[k]=mapped
      } else if(mfjsSchemaListKeys.has(k)&&Array.isArray(v))out[k]=v.map(item=>walk(item))
      else if(mfjsSchemaNodeKeys.has(k))out[k]=walk(v)
      else out[k]=v
    }
    if("$ref" in out)return out
    if("const" in out&&!("type" in out)){
      const ct=literalType(out.const)
      if(ct)return {type:ct,...out}
    }
    if(Array.isArray(out.enum)&&out.enum.length&&!("type" in out)){
      const cts=new Set(out.enum.map(literalType))
      if(!cts.has(undefined)){
        if(cts.size===1)return {type:[...cts][0],...out}
        if([...cts].every(t=>t==="integer"||t==="number"))return {type:"number",...out}
      }
    }
    if(Array.isArray(out.oneOf)&&!("anyOf" in out)){
      const br=out.oneOf
      const ok=br.length>0&&br.every((bi,i)=>br.every((bj,j)=>i===j||schemaDisjoint(bi,bj,root)))
      if(ok){const {oneOf,...rest}=out;return {...rest,anyOf:oneOf}}
    }
    return out
  }
  return walk(root) as Schema
}
