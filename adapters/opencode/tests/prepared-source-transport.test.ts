// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {createServer} from "node:http"
import {randomBytes} from "node:crypto"
import {listenNativeTransport} from "../src/native-transport.js"

test("prepared-source private observation requires the exact peer proof and closed bounded envelope",async()=>{
  const probe=createServer()
  await new Promise<void>(resolve=>probe.listen(0,"127.0.0.1",resolve))
  const address=probe.address();assert.ok(address&&typeof address!=="string")
  await new Promise<void>((resolve,reject)=>probe.close(error=>error?reject(error):resolve()))
  const origin=`http://127.0.0.1:${address.port}`,secret=randomBytes(32),requests:string[]=[]
  const transport=await listenNativeTransport(origin,secret,{} as never,{} as never,undefined,undefined,
    undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,
    async(raw:string,signal:AbortSignal)=>{
      assert.equal(signal.aborted,false);requests.push(raw)
      return {formatVersion:1,requestJSON:raw,snapshotJSON:"exact-original"}
    })
  const send=(credential:string,body:unknown)=>fetch(origin+"/native/v1",{method:"POST",
    headers:{"content-type":"application/json","x-writhelm-native-proof":credential},body:JSON.stringify(body)})
  const body={formatVersion:1,operation:"prepared-source-proof",requestJSON:"exact-canonical-request"}
  try{
    assert.equal((await send(randomBytes(32).toString("base64url"),body)).status,403)
    assert.equal((await send(secret.toString("base64url"),{...body,path:"/arbitrary-model-path"})).status,403)
    assert.equal((await send(secret.toString("base64url"),{...body,requestJSON:"x".repeat(32769)})).status,403)
    assert.deepEqual(requests,[],"Rejected observation requests cannot invoke the native proof port")
    const response=await send(secret.toString("base64url"),body)
    assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store")
    assert.deepEqual((await response.json() as any).result,
      {formatVersion:1,requestJSON:body.requestJSON,snapshotJSON:"exact-original"})
    assert.deepEqual(requests,[body.requestJSON])
  }finally{await transport.close()}
})
