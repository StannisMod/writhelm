// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.InetSocketAddress
import java.nio.file.*
import java.nio.file.attribute.FileTime
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import kotlin.test.*

/** Observation parameterization by a retained .serve record (H1-PLANNER-REGISTRATION-001 B1,
 * design decision D4): a controller registered through the planner interface is observed on its
 * own serve with the credentials retained at registration, not with the paired installation's
 * registration file. The record is re-read per observation exactly like the paired file; the
 * fake serve asserts the record's Basic credentials on /api/info, /api/config and /api/agent,
 * the version pin comes from the record, only literal-loopback origins are accepted, and
 * malformed or unconfirmed records refuse honestly instead of falling back to any other
 * credential source. The paired path keeps the registration-file environment byte-identically. */
class RegisteredServeRuntimeEnvironmentTest {
    @TempDir lateinit var root:Path

    private fun directory(name:String):Path=Files.createDirectories(root.resolve(name)).also {
        Files.setPosixFilePermissions(it,PosixFilePermissions.fromString("rwx------"))}
    private fun write(file:Path,bytes:ByteArray) {Files.write(file,bytes)
        Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))}

    /** Retain a well-formed registered-serve record exactly the way the registration endpoint
     * writes it, optionally pinning its modification time for recency selection. */
    private fun retain(url:String,password:String="pw-serve-123",version:String="2.4.2",
        sessions:List<String> = listOf("ses_serve_one"),modified:FileTime?=null):RegisteredServeRecord {
        val custody=directory("private/registered-serves")
        val file=custody.resolve("${Digest.of(url.toByteArray(Charsets.UTF_8)).hex}.serve")
        write(file,StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("registered-serve"),
            "url" to str(url),"password" to str(password),"version" to str(version),
            "sessions" to JArray(sessions.map(::str)))))
        modified?.let {Files.setLastModifiedTime(file,it)}
        return registeredServeRecord(file)
    }

    /** One observation fixture: a source project with a Git directory, a controller area with a
     * retained passive deployment, a synthetic deployed plugin, and a fake serve that answers
     * /api/info, /api/config and /api/agent only to the credentials the fixture expects. */
    private inner class Observation(version:String):AutoCloseable {
        val source=directory("source")
        val gitRoot=directory("source/.git") // observe() requires a real .git directory in the source root
        val privateRoot=directory("private")
        val controllerId=UUID.randomUUID()
        val controllerRoot=directory("private/controllers/controller-$controllerId")
        val worktrees=directory("worktrees")
        val plugin=directory("plugin")
        val pluginBuild=directory("plugin/build")
        init {
            write(plugin.resolve("package.json"),"""{"exports":{".":"./build/index.js"}}""".toByteArray())
            write(plugin.resolve("build/index.js"),"export default 1".toByteArray())
            AutomaticPassiveDeployment(worktrees,privateRoot,Path.of("/usr/bin/git").toRealPath(),
                Digest.of(Files.readAllBytes(Path.of("/usr/bin/git")))).provision(UUID.randomUUID(),controllerId,source,controllerRoot)
        }
        var expectedAuthorization="Basic "+java.util.Base64.getEncoder().encodeToString("opencode:pw-serve-123".toByteArray())
        var serveVersion=version
        var requests=0
        val server=com.sun.net.httpserver.HttpServer.create(InetSocketAddress("127.0.0.1",0),0)
        init {
            server.createContext("/api/") {exchange ->
                requests++
                val authorized=exchange.requestHeaders.getFirst("Authorization")==expectedAuthorization
                assertTrue(exchange.requestHeaders.entries.any {it.key.equals("x-opencode-directory",true) && it.value.isNotEmpty()},
                    "Serve observation must name the observed project directory")
                if(!authorized) {exchange.sendResponseHeaders(401,-1);return@createContext}
                val body=when(exchange.requestURI.path) {
                    "/api/info"->"""{"pid":${ProcessHandle.current().pid()},"version":"$serveVersion"}"""
                    "/api/config"->"[]"
                    "/api/agent"->"""{"data":[]}"""
                    else->error("Unexpected observer endpoint")
                }.toByteArray()
                exchange.sendResponseHeaders(200,body.size.toLong())
                exchange.responseBody.use {it.write(body)}
            }
            server.start()
        }
        val origin="http://127.0.0.1:${server.address.port}"
        val profile=LinuxAutomaticClientProfile(root,plugin,root.resolve("node"),Digest.parse("1".repeat(64)),
            root.resolve("cli"),Digest.parse("2".repeat(64)),Path.of("/usr/bin/git").toRealPath(),
            Digest.of(Files.readAllBytes(Path.of("/usr/bin/git"))),emptyMap())
        val configuration=controllerRuntimeConfiguration(profile,privateRoot.resolve("state/opencode/service.json"),
            origin,privateRoot)
        fun binding(sessionId:String)=LinuxTestClientEnrollment.Controller(source,UUID.randomUUID(),controllerId,
            UUID.randomUUID(),UUID.randomUUID(),"wh1.${UUID.randomUUID()}.${UUID.randomUUID()}."+
                java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32)),sessionId)
        val epoch=Digest.of("registered serve fixture".toByteArray()).hex
        override fun close(){server.stop(0)}
    }

    private fun observation(version:String="2.4.2",block:(Observation)->Unit) {
        Observation(version).use(block)
    }

    @Test fun registeredControllerObservesItsOwnServeThroughTheRetainedRecord() {
        observation {fixture->
            retain(fixture.origin)
            // A control-plane-only installation is the registered path's reason to exist: the
            // paired registration file never appears there and must never be read.
            val environment=fixture.configuration(fixture.binding("ses_serve_one"),fixture.controllerRoot)
            val observed=assertNotNull(environment.observe(fixture.epoch),"The retained record must authorize observation")
            assertEquals(observed,assertNotNull(environment.observe(fixture.epoch)),
                "An unchanged serve and record must observe identically")
            // The record is re-read per observation: rotated credentials on the same origin are
            // picked up without reconstructing the environment.
            retain(fixture.origin,password="pw-serve-456")
            fixture.expectedAuthorization="Basic "+java.util.Base64.getEncoder().encodeToString("opencode:pw-serve-456".toByteArray())
            assertEquals(observed,assertNotNull(environment.observe(fixture.epoch)))
            assertTrue(fixture.requests>0)
            environment.close()
        }
    }

    @Test fun newestRecordNamingTheSessionSelectsTheMostRecentlyConfirmedServe() {
        observation {fixture->
            val stale=retain("http://127.0.0.1:18682",password="pw-old",sessions=listOf("ses_serve_one"),
                modified=FileTime.fromMillis(System.currentTimeMillis()-3600000L))
            val fresh=retain(fixture.origin)
            val custody=root.resolve("private/registered-serves")
            val selected=assertNotNull(registeredServeForSession(custody,"ses_serve_one"))
            assertEquals(fresh.url,selected.url,"The newest record naming the session wins")
            assertEquals(fresh.file,selected.file)
            // A relaunching desktop that re-registers on a rotated origin makes that origin newest.
            // The touch must land strictly above the fresh record's write time: on fast storage
            // (tmpfs) the fresh write and this touch routinely share a millisecond, and a
            // ms-truncated currentTimeMillis is then <= the fresh ns-precision mtime, making the
            // "newest" selection legitimately keep the fresh record. Bump past the fresh time
            // instead of relying on scheduler timing; the recency assertion itself is unchanged.
            val freshTime=Files.getLastModifiedTime(fresh.file)
            var touch=FileTime.fromMillis(System.currentTimeMillis())
            while(touch.compareTo(freshTime)<=0)touch=FileTime.fromMillis(touch.toMillis()+1)
            Files.setLastModifiedTime(stale.file,touch)
            assertEquals(stale.url,assertNotNull(registeredServeForSession(custody,"ses_serve_one")).url)
            assertNull(registeredServeForSession(custody,"ses_unknown_one"),
                "No record naming the session means the paired admission path owns the controller")
        }
    }

    @Test fun serveVersionAndCredentialMismatchesObserveNothingInsteadOfFallingBack() {
        observation(version="2.4.2") {fixture->
            retain(fixture.origin)
            val environment=fixture.configuration(fixture.binding("ses_serve_one"),fixture.controllerRoot)
            // The serve's actual version must match the record's pinned version.
            fixture.serveVersion="2.2.5"
            assertNull(environment.observe(fixture.epoch))
            fixture.serveVersion="2.4.2"
            assertNotNull(environment.observe(fixture.epoch))
            // Refused credentials observe nothing; there is no other source to fall back to.
            fixture.expectedAuthorization="Basic "+java.util.Base64.getEncoder().encodeToString("opencode:wrong".toByteArray())
            assertNull(environment.observe(fixture.epoch))
            environment.close()
        }
    }

    @Test fun malformedOrForeignServeRecordsRefuseInsteadOfSelectingASource() {
        observation {fixture->
            val custody=directory("private/registered-serves")
            fun broken(name:String,record:JsonValue) {
                val file=custody.resolve(name)
                write(file,StrictJson.encode(record))
                assertFailsWith<Exception> {registeredServeRecord(file)}
            }
            // Unsupported retained version, non-loopback origin, wrong password shape, wrong
            // closed shape and non-session entries all refuse; nothing falls back.
            fun record(url:String,password:String,version:String,sessions:JsonValue,extra:JsonValue?=null)=
                JObject(if(extra==null)linkedMapOf("formatVersion" to num(1),"kind" to str("registered-serve"),
                    "url" to str(url),"password" to str(password),"version" to str(version),"sessions" to sessions)
                else linkedMapOf("formatVersion" to num(1),"kind" to str("registered-serve"),
                    "url" to str(url),"password" to str(password),"version" to str(version),"sessions" to sessions,
                    "extra" to extra))
            broken("a.serve",record(fixture.origin,"pw","9.9.9",JArray(listOf(str("ses_serve_one")))))
            broken("b.serve",record("http://10.0.0.5:1","pw","2.4.2",JArray(listOf(str("ses_serve_one")))))
            broken("c.serve",record(fixture.origin,"pw\n123","2.4.2",JArray(listOf(str("ses_serve_one")))))
            broken("d.serve",record(fixture.origin,"pw","2.4.2",JArray(listOf(str("ses_serve_one"))),extra=num(1)))
            broken("e.serve",record(fixture.origin,"pw","2.4.2",JArray(listOf(str("not_a_session")))))
            // A control-plane-only installation refuses the paired source honestly for an
            // admission-born controller: no record names its session, and the never-existing
            // paired registration file is guarded exactly as before (A5).
            for(name in listOf("a","b","c","d","e"))Files.deleteIfExists(custody.resolve("$name.serve"))
            val controlPlaneOnlyProfile=LinuxAutomaticClientProfile(root,fixture.plugin,root.resolve("node"),
                Digest.parse("1".repeat(64)),root.resolve("cli"),Digest.parse("2".repeat(64)),
                Path.of("/usr/bin/git").toRealPath(),Digest.of(Files.readAllBytes(Path.of("/usr/bin/git"))),emptyMap(),true)
            val controlPlaneOnlyConfiguration=controllerRuntimeConfiguration(controlPlaneOnlyProfile,
                fixture.privateRoot.resolve("state/opencode/service.json"),fixture.origin,fixture.privateRoot)
            val refusal=assertFailsWith<IllegalStateException> {
                controlPlaneOnlyConfiguration(fixture.binding("ses_paired_one"),fixture.controllerRoot)}
            assertEquals("Paired native runtime configuration is unavailable in a control-plane-only installation",refusal.message)
        }
    }

    @Test fun admissionBornControllersKeepThePairedRegistrationFileEnvironment() {
        observation(version="2.2.5") {fixture->
            // The paired topology is unchanged: an admission-born controller (no retained record
            // naming its session) observes through the paired registration file, and the same
            // serve observed with the same credentials through a retained record yields the
            // identical configuration digest — the credential source is the only delta.
            directory("private/state/opencode")
            val pairedFile=fixture.privateRoot.resolve("state/opencode/service.json")
            write(pairedFile,StrictJson.encode(obj("url" to str(fixture.origin),
                "password" to str("pw-paired"),"version" to str("2.2.5"))))
            fixture.expectedAuthorization="Basic "+java.util.Base64.getEncoder().encodeToString("opencode:pw-paired".toByteArray())
            val paired=fixture.configuration(fixture.binding("ses_paired_one"),fixture.controllerRoot)
            val pairedDigest=assertNotNull(paired.observe(fixture.epoch))
            assertEquals(pairedDigest,assertNotNull(paired.observe(fixture.epoch)))
            retain(fixture.origin,password="pw-paired",version="2.2.5")
            val registered=fixture.configuration(fixture.binding("ses_serve_one"),fixture.controllerRoot)
            assertEquals(pairedDigest,assertNotNull(registered.observe(fixture.epoch)),
                "The credential source is the only delta between the paired and registered environments")
            paired.close();registered.close()
        }
    }
}
