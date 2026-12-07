// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock

/** Installation-scoped filesystem resource exclusion, not OS-process identity or writer recovery. */
internal object LinuxServiceResourceGuard {
    private val localGuards=ConcurrentHashMap<Path,ReentrantLock>()
    fun <T> withLock(directory:Path,body:()->T):T {
        LinuxConnectedCustody(directory)
        val local=localGuards.computeIfAbsent(directory){ReentrantLock()}
        local.lock()
        try{
            val file=directory.resolve(".resource-guard")
            FileChannel.open(file,setOf(StandardOpenOption.CREATE,StandardOpenOption.WRITE,LinkOption.NOFOLLOW_LINKS),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel->
                require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file &&
                    (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
                    Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(directory,"unix:uid") &&
                    Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
                channel.lock().use{return body()}
            }
        }finally{local.unlock()}
    }
}
