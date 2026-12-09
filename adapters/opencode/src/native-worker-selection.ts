// SPDX-License-Identifier: AGPL-3.0-only
import {contextJSON} from "./native-context-codec.js"
import {exactJSON} from "./strict-json.js"
import {closedObject,nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import type {LinuxNativeCustody} from "./native-runtime-custody.js"
import type {NativeWorkerPreparer} from "./native-worker-preparation.js"

/** New operations may use the explicit split deployment. Replays ALWAYS retain their original
 * target host and original IDs/bytes; a changed/missing deployment cannot migrate an old effect. */
export function selectNativeWorkerPreparation(custody:LinuxNativeCustody,
  scope:Readonly<{projectId:string;controllerId:string;controllerSessionID:string;legacyHostId:string}>,
  legacy:NativeWorkerPreparer,split:()=>Promise<Readonly<{hostId:string;driver:NativeWorkerPreparer}>|undefined>):NativeWorkerPreparer {
  const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
  const choose=async(id?:string,actual?:Parameters<NativeWorkerPreparer["run"]>[1])=>{
    if(actual&&(actual.sessionID!==scope.controllerSessionID||actual.signal.aborted))nativeUnavailable()
    if(!id&&actual){
      const raw=await custody.read("preparation-call",contextJSON([actual.sessionID,actual.messageID,actual.id]))
      if(raw!==undefined){
        const call=closedObject(parse(raw),["formatVersion","preparationId","selectionJSON"])
        if(call.formatVersion?.value!=="1"||typeof call.preparationId!=="string"||!uuidPattern.test(call.preparationId))nativeUnavailable()
        id=call.preparationId
      }
    }
    if(id){
      if(!uuidPattern.test(id))nativeUnavailable()
      const raw=await custody.read("preparation-driver",id)
      if(raw!==undefined){
        const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","reserveJSON",
          "principalId","credentialId","delegationId","enrollmentKey","bindKey"])
        if(job.formatVersion?.value!=="1"||job.id!==id||job.controllerSessionID!==scope.controllerSessionID||
          typeof job.reserveJSON!=="string")nativeUnavailable()
        const command=parse(job.reserveJSON),execution=command.payload?.intendedExecution
        if(command.operation!=="reserve_assignment"||command.projectId!==scope.projectId||
          execution?.controllerId!==scope.controllerId||typeof execution.nativeHostId!=="string"||
          !uuidPattern.test(execution.nativeHostId))nativeUnavailable()
        if(execution.nativeHostId===scope.legacyHostId)return legacy
        const selected=await split()
        if(!selected||selected.hostId!==execution.nativeHostId)nativeUnavailable()
        return selected.driver
      }
    }
    return (await split())?.driver??legacy
  }
  return Object.freeze({
    async run(selection,actual,id){return (await choose(id,actual)).run(selection,actual,id)},
    async runController(selection,id,signal){if(signal.aborted)nativeUnavailable();return (await choose(id)).runController(selection,id,signal)},
    async runPlannedController(selection,id,attempt,signal){if(signal.aborted)nativeUnavailable();return (await choose(id)).runPlannedController(selection,id,attempt,signal)},
    async restoreController(id,signal){if(signal.aborted)nativeUnavailable();return (await choose(id)).restoreController(id,signal)},
    async restorePlannedController(id,attempt,signal){if(signal.aborted)nativeUnavailable();return (await choose(id)).restorePlannedController(id,attempt,signal)},
    async retryEligibilityController(id,signal){if(signal.aborted)nativeUnavailable();return (await choose(id)).retryEligibilityController(id,signal)},
  })
}
