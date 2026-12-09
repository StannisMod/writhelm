// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {scriptedNativeProvider} from "./scripted-native-provider.js"

const request=(url:string)=>fetch(url+"/chat/completions",{method:"POST",
  headers:{"content-type":"application/json"},body:JSON.stringify({model:"offline",messages:[]})})

test("finite provider refuses undeclared tools and never fabricates their execution",async()=>{
  const provider=await scriptedNativeProvider([()=>({tool:"not-advertised",input:{},callId:"call_missing"})])
  try{
    const response=await request(provider.url)
    assert.equal(response.status,400)
    await provider.completed
    assert.deepEqual(provider.observed,[{turn:0,toolNames:[]}])
    assert.equal(provider.failures.length,1)
    assert.throws(()=>provider.assertComplete())
  }finally{await provider.close()}
})

test("a delayed scripted turn cannot be consumed twice by concurrent native requests",async()=>{
  let entered!:()=>void,release!:()=>void,calls=0
  const started=new Promise<void>(resolve=>{entered=resolve})
  const barrier=new Promise<void>(resolve=>{release=resolve})
  const provider=await scriptedNativeProvider([async()=>{
    calls++;entered();await barrier;return {text:"finite original response"}
  }])
  try{
    const first=request(provider.url)
    await started
    const second=await request(provider.url)
    assert.equal(second.status,400)
    release()
    assert.equal((await first).status,200)
    assert.equal(calls,1)
    assert.match(provider.failures[0]!,/Concurrent requests/)
    assert.throws(()=>provider.assertComplete(),"A concurrent unexpected request invalidates the run")
  }finally{release();await provider.close()}
})

test("bounded optional continuation turns require an explicit terminal contract",async()=>{
  const denied=await scriptedNativeProvider([()=>({text:"not authorized to finish early",complete:true}),()=>({text:"required"})])
  try{
    assert.equal((await request(denied.url)).status,400)
    assert.throws(()=>denied.assertComplete())
  }finally{await denied.close()}
  const allowed=await scriptedNativeProvider([()=>({text:"actual terminal witness",complete:true}),
    ()=>{throw Error("An unused optional turn must not execute")}],{allowEarlyCompletion:true})
  try{
    assert.equal((await request(allowed.url)).status,200)
    await allowed.completed
    allowed.assertComplete()
    assert.equal(allowed.observed.length,1)
    assert.equal((await request(allowed.url)).status,400,"A terminal run cannot accept another request")
    assert.throws(()=>allowed.assertComplete(),"An unexpected post-terminal request invalidates qualification")
  }finally{await allowed.close()}
})
