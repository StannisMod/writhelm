// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {WorkModelContracts,normalizeModelToolSchema,prepareTypedWork,workOperationSchema,modelWorkOperations} from "../src/model-work.js"
import {registerConnectedWorkTools} from "../src/connected-tools.js"
import {createRequire} from "node:module"
const id="00000000-0000-0000-0000-000000000001"
const plan={key:{projectId:id,id,revision:"0"},task:{projectId:id,taskId:id,revision:"0"},
  expectedGeneration:null,steps:[{id,description:"Продолжить работу","state":"pending",obligations:["Точное обязательство"],blockers:[]}],
  reason:"Первая версия",previousCheckpoint:null,bodies:[],assignment:{assignmentId:id,generation:"0"}}
test("work contract selection loads one exact schema in only its originating chat",()=>{
  const contracts=new WorkModelContracts()
  const before=JSON.stringify(contracts.input("commands","ses_second"))
  const help=JSON.parse(contracts.describe("ses_first",{kind:"commands",operation:"update_plan"}))
  assert.equal(help.inputLoaded,true)
  const selected=contracts.input("commands","ses_first")
  assert.equal(selected.properties.operation.const,"update_plan")
  assert.ok(JSON.stringify(selected).includes("description"))
  assert.equal(JSON.stringify(contracts.input("commands","ses_second")),before)
  assert.ok(Buffer.byteLength(contracts.describe("ses_first",{kind:"commands"}))<5000)
  assert.ok(Buffer.byteLength(JSON.stringify(selected))<32000)
})
test("typed work preserves exact maximum Int64 and refuses rounded or excessive counters before dispatch",()=>{
  const command={operation:"update_plan",requestKey:id,payload:{...plan,expectedGeneration:"9223372036854775807"}}
  const raw=prepareTypedWork("commands",command,id)
  assert.ok(raw.includes('"expectedGeneration":9223372036854775807'))
  assert.ok(raw.includes('"description":"Продолжить работу"'))
  assert.throws(()=>prepareTypedWork("commands",{...command,payload:{...plan,expectedGeneration:9223372036854775807}},id))
  assert.throws(()=>prepareTypedWork("commands",{...command,payload:{...plan,expectedGeneration:"9223372036854775808"}},id))
  assert.throws(()=>prepareTypedWork("commands",{...command,payload:{...plan,ownerCredential:"not allowed"}},id))
  assert.throws(()=>prepareTypedWork("commands",{...command,operation:"revoke_access"},id))
})
test("all retained operation schema closures compile offline without source-code or network resolution",()=>{
  const require=createRequire(import.meta.url),Ajv=require("ajv/dist/2020.js").default
  const ajv=new Ajv({strict:false})
  assert.equal(modelWorkOperations.commands.length,34);assert.equal(modelWorkOperations.reads.length,34)
  for(const kind of ["commands","reads"] as const)
    for(const operation of modelWorkOperations[kind])assert.equal(typeof ajv.compile(workOperationSchema(kind,operation)),"function",operation)
  const validate=ajv.compile(new WorkModelContracts().input("commands"))
  assert.equal(validate({operation:"update_plan",requestKey:id,payload:plan}),true)
  const selected=new WorkModelContracts()
  selected.describe("ses_first",{kind:"commands",operation:"update_plan"})
  const exact=ajv.compile(selected.input("commands","ses_first"))
  assert.equal(exact({operation:"update_plan",requestKey:id,payload:plan}),true)
  assert.equal(exact({operation:"update_plan",requestKey:id,payload:{...plan,ownerCredential:"wrong"}}),false)
})

// Moonshot Flavored JSON Schema (MFJS) model-facing tool input normalization.
// Mirrors MoonshotAI/walle @ e5c4ecf341 checkRefTermination + TraverseAndCheckRefs (the pre-fix
// termination check observed on production api.kimi.ai). Returns null when passing, else the
// exact "At path '...': detected infinite recursion without termination condition" message.
function mfjsRefTerminationError(root:Record<string,any>):string|null {
  const resolve=(ref:string):any=>{
    let t:any=root
    for(const seg of ref.slice(2).split("/"))t=t?.[seg.replace(/~1/g,"/").replace(/~0/g,"~")]
    if(t===undefined)throw new Error("invalid $ref path: "+ref)
    return t
  }
  const expand=(schema:Record<string,any>):Record<string,any>=>{
    if(schema.$ref===undefined)return schema
    const ref=String(schema.$ref),visited=new Set([ref])
    let cur={...resolve(ref)},keep:Record<string,any>={}
    while(cur.$ref!==undefined&&cur.$ref!==null){
      if(Object.keys(cur).some(k=>k!=="$ref"&&k!=="description"&&k!=="title"))break
      const nxt=String(cur.$ref)
      if(visited.has(nxt))break
      visited.add(nxt)
      for(const k of ["description","title"])if(cur[k]!==undefined&&!(k in keep))keep[k]=cur[k]
      cur=resolve(nxt)
    }
    return {...cur,...keep}
  }
  const checkTerm=(schema:Record<string,any>,visited:Set<string>):boolean=>{
    const tv=schema.type
    let checkType:string|undefined
    if(typeof tv==="string"){
      if(tv!=="object"&&tv!=="array")return true
      checkType=tv
    } else if(Array.isArray(tv)){
      for(const typ of tv)if(typeof typ==="string"&&typ!=="object"&&typ!=="array")return true
      checkType=tv.filter(t=>typeof t==="string").pop()
    }
    if(checkType==="array"){
      const mi=schema.minItems
      if(typeof mi!=="number"||mi<=0)return true
      const items=schema.items
      if(items===undefined||items===null)return true
      if(typeof items==="object"&&Object.keys(items).length===0)return true
      if(typeof items==="object"&&checkTerm(items,new Set(visited)))return true
    }
    if(checkType==="object"){
      const req=schema.required
      if(req===undefined||req===null)return true
      if(Array.isArray(req)&&req.length===0)return true
      const props=schema.properties
      if(!props||typeof props!=="object"||Array.isArray(props)||Object.keys(props).length===0)return true
      const reqSet=new Set(Array.isArray(req)?req:[])
      for(const pn of Object.keys(props)){
        if(!reqSet.has(pn))continue
        if(!checkTerm(props[pn],new Set(visited)))return false
      }
      return true
    }
    if(Array.isArray(schema.anyOf)){
      if(schema.anyOf.length===0)return true
      for(const item of schema.anyOf)if(checkTerm(item,new Set(visited)))return true
    }
    if(typeof schema.$ref==="string"){
      const ref=schema.$ref
      if(visited.has(ref))return false
      visited.add(ref)
      return checkTerm(resolve(ref),visited)
    }
    return Object.keys(schema).length===0
  }
  const traverse=(node:any,needCheck:boolean,requiredList:string[]|undefined,path:string):string|null=>{
    if(!node||typeof node!=="object")return null
    if(!Array.isArray(node)&&"$ref" in node){
      const expanded=expand(node)
      if(needCheck&&!checkTerm(expanded,new Set()))
        return `At path '${path}': detected infinite recursion without termination condition`
    }
    for(const [key,value] of Object.entries(node)){
      if(key==="$defs")continue
      const nextPath=path?`${path}.${key}`:key
      if(value&&typeof value==="object"&&!Array.isArray(value)){
        let nc=needCheck
        const rl=requiredList
        if(key==="properties"){
          if(Array.isArray(node.required)&&node.required.length===0)nc=false
        } else if(key==="additionalProperties")nc=false
        else if(rl&&rl.length>0&&!rl.includes(key))nc=false
        const err=traverse(value,nc,rl,nextPath)
        if(err)return err
      } else if(Array.isArray(value)&&key==="anyOf"){
        for(let i=0;i<value.length;i++){
          const err=traverse(value[i],needCheck,undefined,`${nextPath}.${i}`)
          if(err)return err
        }
      }
    }
    return null
  }
  return traverse(root,true,undefined,"")
}

test("mfjs ref-termination oracle reproduces measured Moonshot incident and issue triggers (non-vacuous)",()=>{
  // Exact reproduction of our stand's schema before normalization at properties.payload.properties.data
  const incident={"type":"object","properties":{"payload":{"type":"object","properties":{
    "data":{"$ref":"#/$defs/profiles"},"tag":{"const":"E-COOP-1"}},"required":["data","tag"]}},"$defs":{
    "profiles":{"$ref":"#/$defs/profile"},
    "profile":{"type":"object","properties":{"executionAssurance":{"const":"E-COOP-1"},"variant":{"oneOf":[{"type":"null"},{"type":"string"}]}},"required":["executionAssurance","variant"]}}}
  assert.equal(mfjsRefTerminationError(incident),"At path 'properties.payload.properties.data': detected infinite recursion without termination condition")
  // issue #9581 minimal trigger fails with outer $ref, passes with inline oneOf
  const i9581={"type":"object","properties":{"c":{"$ref":"#/$defs/u"}},"$defs":{"u":{"oneOf":[
    {"type":"object","properties":{"a":{"$ref":"#/$defs/s"}}},
    {"type":"object","properties":{"a":{"$ref":"#/$defs/t"}}}]},"s":{"type":"string"},"t":{"type":"string"}}}
  assert.equal(mfjsRefTerminationError(i9581),"At path 'properties.c': detected infinite recursion without termination condition")
  assert.equal(mfjsRefTerminationError({...i9581,properties:{c:i9581.$defs.u}}),null)
  // issue #46861 trigger: $ref with sibling description into oneOf
  const i46861={"type":"object","properties":{"signal":{"description":"Quality signal to record.","$ref":"#/$defs/FeedbackKind"}},"required":["signal"],
    "$defs":{"FeedbackKind":{"oneOf":[{"type":"string","const":"helpful"},{"type":"string","const":"not_helpful"}]}}}
  assert.equal(mfjsRefTerminationError(i46861),"At path 'properties.signal': detected infinite recursion without termination condition")
  assert.equal(mfjsRefTerminationError({...i46861,properties:{signal:{oneOf:[{type:"string",const:"helpful"},{type:"string",const:"not_helpful"}]}}}),null)
})

test("mfjs normalization transforms only identity or provably disjoint shapes and never mutates input",()=>{
  assert.deepEqual(normalizeModelToolSchema({const:"E-COOP-1"}),{type:"string",const:"E-COOP-1"})
  assert.deepEqual(normalizeModelToolSchema({const:1}),{type:"integer",const:1})
  assert.deepEqual(normalizeModelToolSchema({const:null}),{type:"null",const:null})
  assert.deepEqual(normalizeModelToolSchema({const:true}),{type:"boolean",const:true})
  assert.deepEqual(normalizeModelToolSchema({enum:["a","b"]}),{type:"string",enum:["a","b"]})
  const nullable=normalizeModelToolSchema({oneOf:[{type:"null"},{type:"string",minLength:1}]})
  assert.deepEqual(nullable,{anyOf:[{type:"null"},{type:"string",minLength:1}]})
  // Overlapping branches must NOT be rewritten to anyOf (which would admit two-branch matches)
  const overlapping={"oneOf":[{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},
    {"type":"object","properties":{"a":{"type":"string"}},"required":["a"]}]}
  const kept=normalizeModelToolSchema(overlapping)
  assert.ok(Array.isArray(kept.oneOf));assert.equal(kept.anyOf,undefined)
  const require=createRequire(import.meta.url),Ajv=require("ajv/dist/2020.js").default
  const ajv=new Ajv({strict:false})
  const vKept=ajv.compile(kept)
  assert.equal(vKept({a:"x"}),false) // matches both oneOf branches -> still rejected as oneOf requires exactly one
  // Closed additionalProperties:false objects with disjoint required keys ARE provably disjoint
  const closed={"oneOf":[
    {"type":"object","additionalProperties":false,"properties":{"entry":{"type":"string"},"tasks":{"type":"array"}},"required":["entry","tasks"]},
    {"type":"object","additionalProperties":false,"properties":{"entry":{"type":"string"}},"required":["entry"]}]}
  assert.ok(Array.isArray(normalizeModelToolSchema(closed).anyOf))
  // Non-mutation on frozen input + idempotence
  const src=structuredClone(closed)
  const freeze=(x:any):any=>{if(x&&typeof x==="object"){Object.freeze(x);for(const v of Object.values(x))freeze(v)}return x}
  freeze(src)
  const once=normalizeModelToolSchema(src),twice=normalizeModelToolSchema(once)
  assert.deepEqual(once,twice)
  assert.deepEqual(src,closed)
})

test("all model-facing work command and read tool inputs pass Moonshot ref-termination check",async()=>{
  const tools=new Map<string,any>()
  let contextHook:((event:any)=>Promise<void>)|undefined
  const ctx={
    tool:{
      reload:async()=>{},
      transform:async(callback:any)=>{callback({add:(d:any)=>tools.set(d.name,d)});return {dispose:async()=>{}}},
    },
    session:{hook:async(_name:string,cb:any)=>{contextHook=cb;return {dispose:async()=>{}}}},
  }
  const resolver={resolve:async()=>({scope:"controller",projectID:id})}
  const reg=await registerConnectedWorkTools(ctx as any,resolver as any,undefined,undefined,undefined,undefined,async()=>({}) as any)
  try{
    const assertAll=(evTools:any,label:string)=>{
      for(const name of ["writhelm_work_command","writhelm_work_read"]){
        const input=evTools[name]?.input
        assert.ok(input,label+": missing "+name)
        assert.equal(mfjsRefTerminationError(input),null,label+": "+name+" failed ref termination")
        // every remaining $ref points at root $defs and never carries sibling keywords (MFJS hygiene)
        const visit=(n:any):void=>{
          if(!n||typeof n!=="object")return
          if(typeof n.$ref==="string"){
            assert.ok(n.$ref.startsWith("#/$defs/"),label+": non-local $ref "+n.$ref)
            assert.equal(Object.keys(n).length,1,label+": $ref siblings at "+n.$ref)
            assert.ok(input.$defs?.[n.$ref.slice(8)],label+": unresolved "+n.$ref)
          }
          for(const [k,v] of Object.entries(n))if(k!=="$defs")visit(v)
        }
        visit(input)
        visit(input.$defs)
      }
    }
    const baseTools={writhelm_work_command:{input:tools.get("writhelm_work_command")!.input},writhelm_work_read:{input:tools.get("writhelm_work_read")!.input}}
    assertAll(baseTools,"unspecialized")
    // Use contracts.describe via tool execute await so selected state is set per session
    for(const op of modelWorkOperations.commands){
      const sid="ses_mfjs_c_"+op
      await tools.get("writhelm_work_contract")!.execute({kind:"commands",operation:op},{sessionID:sid,signal:new AbortController().signal})
      const ev:any={sessionID:sid,tools:{writhelm_work_command:{input:{}},writhelm_work_read:{input:{}}}}
      await contextHook!(ev)
      assert.equal(ev.tools.writhelm_work_command.input.properties.operation.const,op)
      assert.equal(mfjsRefTerminationError(ev.tools.writhelm_work_command.input),null,"command "+op)
      assertAll(ev.tools,"command "+op)
    }
    for(const op of modelWorkOperations.reads){
      const sid="ses_mfjs_r_"+op
      await tools.get("writhelm_work_contract")!.execute({kind:"reads",operation:op},{sessionID:sid,signal:new AbortController().signal})
      const ev:any={sessionID:sid,tools:{writhelm_work_command:{input:{}},writhelm_work_read:{input:{}}}}
      await contextHook!(ev)
      assert.equal(ev.tools.writhelm_work_read.input.anyOf[0].properties.operation.const,op)
      assert.equal(mfjsRefTerminationError(ev.tools.writhelm_work_read.input),null,"read "+op)
      assertAll(ev.tools,"read "+op)
    }
  } finally { await reg.dispose() }
})

test("mfjs-normalized model inputs accept and reject identical instances under Ajv draft 2020-12",()=>{
  const require=createRequire(import.meta.url),Ajv=require("ajv/dist/2020.js").default
  const ajv=new Ajv({strict:false})
  let seed=20261222
  const rnd=()=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed/0x7fffffff}
  const pick=<T,>(a:T[]):T=>a[Math.floor(rnd()*a.length)]
  const deref=(root:any,ref:string):any=>{let t=root;for(const s of ref.slice(2).split("/"))t=t?.[s.replace(/~1/g,"/").replace(/~0/g,"~")];return t}
  const patSample=(pat:string):string=>{
    for(const s of [id,"a".repeat(64),"b".repeat(40),"sample text","msg_1","ses_1","0","1","-1","wr1_abcdefghijklmnopqrstuvwx","sha1","sha256"]){
      try{if(new RegExp(pat).test(s))return s}catch{}
    }
    if(pat.includes("{64}"))return "a".repeat(64)
    if(pat.includes("{40}"))return "b".repeat(40)
    return "s"
  }
  const gen=(s:any,root:any,d=0):any=>{
    if(!s||typeof s!=="object"||d>20)return null
    if(s.$ref)return gen(deref(root,s.$ref),root,d+1)
    if("const" in s)return structuredClone(s.const)
    if(Array.isArray(s.enum)&&s.enum.length)return structuredClone(pick(s.enum))
    if((s.oneOf||s.anyOf)&&!s.type){
      const b=gen(pick(s.oneOf||s.anyOf),root,d+1)
      if(s.properties&&b&&typeof b==="object"&&!Array.isArray(b)){
        for(const [k,ps] of Object.entries(s.properties))if((s.required||[]).includes(k)||rnd()<0.3)b[k]=gen(ps,root,d+1)
      }
      return b
    }
    let t=s.type||(s.properties?"object":s.items?"array":undefined)
    if(Array.isArray(t))t=pick(t)
    if(t==="string")return s.pattern?patSample(s.pattern):"x".repeat(Math.max(1,s.minLength||0))
    if(t==="integer"||t==="number")return s.minimum!==undefined?Math.max(Number(s.minimum),0):0
    if(t==="boolean")return true
    if(t==="null")return null
    if(t==="array")return Array.from({length:Math.max(Number(s.minItems)||0,rnd()<0.4?0:1)},()=>gen(s.items||{},root,d+1))
    if(t==="object"){
      const out:any={}
      for(const k of (s.required||[]))out[k]=gen(s.properties?.[k]||{},root,d+1)
      if(s.properties)for(const [k,ps] of Object.entries(s.properties))if(!(k in out)&&rnd()<0.25)out[k]=gen(ps,root,d+1)
      if(s.oneOf){const b=gen(pick(s.oneOf),root,d+1);if(b&&typeof b==="object")Object.assign(out,b)}
      return out
    }
    return null
  }
  const cases:[string,"commands"|"reads"][]=[
    ["create_profile","commands"],["create_task_revision","commands"],["record_controller_continuation","commands"],
    ["confirm_condition","commands"],["observe_integration","commands"],["update_plan","commands"],
    ["submit_verification_report","commands"],["prepare_continuation","commands"],["read_work_body","reads"],["list_work_records","reads"],
  ]
  let checks=0,accepted=0,mismatches=0
  for(const [op,kind] of cases){
    const c=new WorkModelContracts()
    c.describe("s",{kind,operation:op})
    const norm=c.input(kind,"s")
    // raw pre-normalization schema rebuilt from workOperationSchema the way input() did before normalization
    const shape=workOperationSchema(kind,op)
    const {$defs,...body}=shape
    const field=kind==="commands"?"payload":"subject"
    const raw:any={type:"object",additionalProperties:false,required:kind==="commands"?["operation","requestKey",field]:["operation",field],
      properties:{operation:{const:op},...(kind==="commands"?{requestKey:{type:"string",pattern:"^[a-f0-9-]{36}$"}}:{format:{type:"string",enum:["readable","canonical"]}}),[field]:body},...($defs?{$defs}:{})}
    const vRaw=ajv.compile(raw),vNorm=ajv.compile(norm)
    const edge=[null,true,false,0,1,1.5,"","x","other",[],[null],{}, {__extra:1}, {const:"x"}]
    const insts:any[]=[]
    for(let i=0;i<35;i++){
      const base=gen(raw,raw)
      insts.push(base,...edge.map(e=>structuredClone(e)))
      if(base&&typeof base==="object"&&!Array.isArray(base)){
        for(const k of Object.keys(base)){
          const del=structuredClone(base);delete del[k];insts.push(del)
          for(const ev of edge.slice(0,8)){const m=structuredClone(base);m[k]=structuredClone(ev);insts.push(m)}
        }
        insts.push({...structuredClone(base),__extra:1})
      }
    }
    for(const inst of insts){
      const r1=vRaw(inst),r2=vNorm(inst)
      checks++;if(r1)accepted++
      if(r1!==r2)mismatches++
    }
  }
  assert.equal(mismatches,0)
  assert.ok(accepted>100,"positive corpus must exercise accepted instances, got "+accepted)
  assert.ok(checks>10000,"corpus size "+checks)
  // Server-side wire contract is untouched: prepareTypedWork still enforces original schema
  assert.throws(()=>prepareTypedWork("commands",{operation:"create_profile",requestKey:id,payload:{key:{projectId:id,profileId:id,revision:"0"},bodies:[]}},id))
})
