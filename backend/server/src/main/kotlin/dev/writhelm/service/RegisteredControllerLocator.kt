// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID

/** Registered-controller locator (H1-PLANNER-REGISTRATION-001 B2): the contract-first record the
 * service retains at configure time so a satellite plugin on the user's own serve can reach this
 * controller's /internal/native/v1 endpoint and host its native transport. It mirrors the
 * retained dispatch profile's non-root fields plus the store and the service origin, is written
 * only for controllers whose session a retained registered-serve record names (the same B1
 * lookup-only mechanism), and never changes the registration reply shape. Original intent is
 * never overwritten: a conflicting existing record is an explicit migration hold, and re-
 * registration retains byte-identical bytes as a no-op. */
internal class RegisteredControllerLocator private constructor(val file:Path,val storeId:UUID,val projectId:UUID,
    val controllerId:UUID,val hostId:UUID,val serviceOrigin:String,val transportOrigin:String,
    val serviceProof:String,val transportProof:String) {
    companion object {
        val kind="registered-controller-locator-v1"
        fun file(bootstrap:Path,controllerId:UUID):Path=
            bootstrap.resolve("registered-controller-${Digest.of(controllerId.toString().toByteArray(Charsets.UTF_8)).hex}.json")
        /** Closed-shape reader of one retained locator: exactly the fields the writer retains, the
         * same literal-loopback origins, UUID identities and base64url 32-byte proofs the writer
         * enforced before retention. Malformed or foreign records fail honestly; no caller may
         * fall back to another credential source. */
        fun read(file:Path):RegisteredControllerLocator {
            val fields=(StrictJson.decode(protectedRuntimeBytes(file.parent,file,16384)) as JObject).entries
            require(fields.keys==setOf("formatVersion","kind","storeId","projectId","controllerId","hostId",
                "serviceOrigin","transportOrigin","serviceProof","transportProof"))
            require(fields.getValue("formatVersion").long()==1L && fields.getValue("kind").string()==kind)
            HttpProfile(fields.getValue("serviceOrigin").string())
            HttpProfile(fields.getValue("transportOrigin").string())
            fun proof(name:String):String {
                val value=fields.getValue(name).string()
                require(value.length==43 && value.none {it=='/'||it=='+'} && value.toByteArray(Charsets.UTF_8).size==43)
                val decoded=java.util.Base64.getUrlDecoder().decode(value)
                try {require(decoded.size==32 && java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)==value)}
                finally {decoded.fill(0)}
                return value
            }
            return RegisteredControllerLocator(file,uuid(fields.getValue("storeId")),uuid(fields.getValue("projectId")),
                uuid(fields.getValue("controllerId")),uuid(fields.getValue("hostId")),
                fields.getValue("serviceOrigin").string(),fields.getValue("transportOrigin").string(),
                proof("serviceProof"),proof("transportProof"))
        }
        /** Retain the closed-shape locator under the shared primary bootstrap custody. Idempotent:
         * an existing record must be byte-identical (explicit migration otherwise), and a fresh
         * record is published atomically through a staged file exactly like the approval-client
         * records a concurrent satellite reader may already be polling. */
        fun retain(bootstrap:Path,binding:LinuxTestClientEnrollment.Controller,profile:JsonValue,
            storeId:UUID,serviceOrigin:String) {
            require(System.getProperty("os.name")=="Linux" && bootstrap.isAbsolute && binding.nativeSessionId!=null)
            LinuxConnectedCustody(bootstrap)
            val dispatch=profile.fields("root","hostId","transportOrigin","serviceProof","transportProof")
            val bytes=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str(kind),
                "storeId" to uuid(storeId),"projectId" to uuid(binding.projectId),"controllerId" to uuid(binding.controllerId),
                "hostId" to dispatch.getValue("hostId"),"serviceOrigin" to str(HttpProfile(serviceOrigin).origin),
                "transportOrigin" to str(HttpProfile(dispatch.getValue("transportOrigin").string()).origin),
                "serviceProof" to str(dispatch.getValue("serviceProof").string()),
                "transportProof" to str(dispatch.getValue("transportProof").string())))
            val file=file(bootstrap,binding.controllerId)
            if(Files.exists(file,LinkOption.NOFOLLOW_LINKS)) {
                require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(file) && Files.size(file)<=16384 &&
                    protectedRuntimeBytes(bootstrap,file,16384).contentEquals(bytes)) {
                    "Existing registered-controller locator differs; explicit migration required"}
                return
            }
            val staged=bootstrap.resolve(".registered-controller-${binding.controllerId}.installing")
            FileChannel.open(staged,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel ->
                    val buffer=java.nio.ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
                }
            try {
                require(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))
                Files.move(staged,file,StandardCopyOption.ATOMIC_MOVE)
                FileChannel.open(bootstrap,StandardOpenOption.READ).use {it.force(true)}
            } finally {
                try {Files.deleteIfExists(staged)} catch(_:Exception) {}
            }
            require(protectedRuntimeBytes(bootstrap,file,16384).contentEquals(bytes))
        }
    }
}

/** Registration-time controller activation with locator retention (B2): the same B1 configure
 * trigger, followed — only when a retained registered-serve record names the controller's session
 * — by the locator retention a satellite worker runtime needs. Admission-born controllers keep
 * the byte-identical activation without a locator: their native host is the paired serve, whose
 * bootstrap already carries everything the paired runtime reads. */
internal fun registeredControllerActivation(manager:SharedH1ControllerRuntime,privateRoot:Path,
    storeId:UUID,serviceOrigin:String):(LinuxTestClientEnrollment.Controller)->JsonValue={binding->
    val profile=manager.configure(binding)
    val session=binding.nativeSessionId
    if(session!=null && registeredServeForSession(privateRoot.resolve("registered-serves"),session)!=null)
        RegisteredControllerLocator.retain(privateRoot.resolve("bootstrap"),binding,profile,storeId,serviceOrigin)
    profile
}
