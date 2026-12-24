// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.app.protectedRuntimeBytes
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions

/** Ships the production helper with the service. No PATH search, compiler at
 * runtime, downloaded executable, inherited hook environment or elevated rights. */
internal class PackagedImportCleanup(private val installation:Path) {
    private fun packaged():Pair<ByteArray,Digest> {
        require(System.getProperty("os.name")=="Linux") { "Unqualified cleanup platform" }
        fun resource(name:String,max:Int)=checkNotNull(javaClass.getResourceAsStream("/writhelm/native/linux/$name")) {
            "Packaged Linux cleanup adapter missing"
        }.use { it.readNBytes(max+1).also { bytes->require(bytes.size in 1..max) } }
        val bytes=resource("import-cleanup",4*1024*1024)
        val digest=Digest.parse(resource("import-cleanup.sha256",64).toString(Charsets.US_ASCII))
        require(Digest.of(bytes)==digest) { "Packaged cleanup pin mismatch" }
        return bytes to digest
    }
    private fun publish(directory:Path,name:String,bytes:ByteArray,executable:Boolean):Path {
        LinuxConnectedCustody(directory)
        val target=directory.resolve(name)
        if(Files.exists(target,LinkOption.NOFOLLOW_LINKS)) {
            require(protectedRuntimeBytes(directory,target,4*1024*1024).contentEquals(bytes)) { "Cleanup installation conflict" }
            require(Files.isExecutable(target)==executable)
            require((Files.getAttribute(target,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Number).toInt() and 0xe00==0)
            return target
        }
        val staged=directory.resolve(".$name.installing")
        FileChannel.open(staged,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString(if(executable)"rwx------" else "rw-------"))).use {
            val buffer=ByteBuffer.wrap(bytes);while(buffer.hasRemaining())it.write(buffer);it.force(true)
        }
        require(!Files.exists(target,LinkOption.NOFOLLOW_LINKS))
        Files.move(staged,target,StandardCopyOption.ATOMIC_MOVE)
        FileChannel.open(directory,StandardOpenOption.READ).use { it.force(true) }
        return target
    }
    @Synchronized fun install():Pair<Path,Digest> {
        val (bytes,digest)=packaged()
        val directory=installation.resolve("import-cleanup")
        LinuxConnectedCustody(directory)
        val lock=directory.resolve("install.lock")
        if(Files.exists(lock,LinkOption.NOFOLLOW_LINKS)) {
            val a=Files.readAttributes(lock,"unix:uid,mode,nlink",LinkOption.NOFOLLOW_LINKS)
            require(Files.isRegularFile(lock,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(lock) &&
                a.getValue("uid")==Files.getAttribute(directory,"unix:uid") &&
                (a.getValue("mode") as Number).toInt() and 0x3f==0 && (a.getValue("nlink") as Number).toInt()==1)
        }
        FileChannel.open(lock,setOf(StandardOpenOption.CREATE,StandardOpenOption.WRITE,LinkOption.NOFOLLOW_LINKS),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use { channel ->
            val held=channel.tryLock() ?: error("Cleanup installer already active")
            held.use { return publish(directory,"import-cleanup-${digest.hex}",bytes,true) to digest }
        }
    }
    /** Trusted controller enrollment selects the source/recovery roots. This is
     * deployment metadata, not consent and never authorization to delete. */
    @Synchronized fun provision(source:Path,controllerRoot:Path,resources:Path?=null):Path? {
        require(source.toRealPath()==source && controllerRoot.toRealPath()==controllerRoot &&
            !source.startsWith(controllerRoot) && !controllerRoot.startsWith(source) &&
            !source.startsWith(installation) && !installation.startsWith(source))
        val (helper,digest)=install()
        val recovery=resources?.resolve("recovery") ?: controllerRoot.resolve("import-recovery")
        LinuxConnectedCustody(recovery)
        // Hold only cleanup on unsupported filesystems, not ordinary work in
        // this or other projects. Absence of profile is explicit native refusal.
        if(Files.getFileStore(source)!=Files.getFileStore(recovery))return null
        val legacy=obj("formatVersion" to num(1),"profile" to str("linux-cooperative-v1"),
            "helper" to str(helper.toString()),"helperDigest" to digest(digest),"recoveryRoot" to str(recovery.toString()))
        val profile=StrictJson.encode(if(resources==null)legacy else {
            val originals=resources.resolve("originals");LinuxConnectedCustody(originals)
            JObject(legacy.entries+("custodyRoot" to str(originals.toString())))
        })
        val bootstrap=controllerRoot.resolve("bootstrap")
        // Digest-keyed record name (H1-CONTROLLER-STARTUP-REPLAY-001): the packaged helper is
        // content-addressed, but its digest is NOT stable across rebuilds of identical code (the
        // linker writes a fresh ELF build-id), so a fixed "current"-keyed record turned every
        // repackage into an explicit-migration conflict. Keying the bootstrap record by the same
        // helper digest keeps each package's provision its own immutable record — old records
        // stay history, readers select the newest valid one — while a differing record under the
        // SAME digest still refuses (real drift, never silent overwrite).
        return publish(bootstrap,"import-cleanup-bootstrap-${digest.hex}.json",profile,false)
    }
}
