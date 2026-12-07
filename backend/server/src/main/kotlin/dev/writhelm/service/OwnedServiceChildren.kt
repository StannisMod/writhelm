// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.TimeUnit

/** Direct handles returned by this supervisor's own spawn operations, never discovered/adopted
 * through a PID, executable or process metadata. No claim of descendant containment. */
internal class OwnedServiceChildren {
    private val children=CopyOnWriteArraySet<Process>()
    fun retain(child:Process):Process=child.also{children.add(it)}
    fun completed(child:Process){
        if(!child.waitFor(0,TimeUnit.SECONDS))throw ServicePhaseFault("ORIGINAL_CHILD_COMPLETION_PENDING")
        children.remove(child)
    }
    fun stopAndJoin(){
        for(child in children){
            if(!child.waitFor(0,TimeUnit.SECONDS))child.destroy()
            if(!child.waitFor(15,TimeUnit.SECONDS))throw ServicePhaseFault("ORIGINAL_CHILD_COMPLETION_PENDING")
            children.remove(child)
        }
    }
}
