// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import java.nio.file.*

/** Test-only stage evidence. An entered stage without returned is not completion. */
internal class JourneyLifecycleTrace(private val file:Path) {
    @Synchronized fun record(stage:String,phase:String,elapsedMillis:Long?=null){
        Files.createDirectories(file.parent)
        Files.writeString(file,StrictJson.encode(obj("stage" to str(stage),"phase" to str(phase),
            "elapsedMillis" to (elapsedMillis?.let{JNumber(it)}?:JNull))).decodeToString()+"\n",
            StandardOpenOption.CREATE,StandardOpenOption.APPEND)
    }
    fun <T> measure(stage:String,action:()->T):T {
        record(stage,"entered");val began=System.nanoTime()
        try{return action().also {record(stage,"returned",(System.nanoTime()-began)/1_000_000)}}
        catch(error:Throwable){record(stage,"failed",(System.nanoTime()-began)/1_000_000);throw error}
    }
}
