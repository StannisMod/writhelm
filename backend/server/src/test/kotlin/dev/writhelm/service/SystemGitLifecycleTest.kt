// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.nio.file.*
import java.io.File
import java.util.concurrent.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import kotlin.test.*

/** Disposable protected-control peer; native discovery is mocked, no process identity is used. */
object SystemGitStopChild {
    @JvmStatic fun main(args:Array<String>){
        val root=Path.of(args[1]);val profile=Path.of(args[2])
        val server=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),8)
        val token=java.util.UUID.randomUUID().toString();val generation=java.util.UUID.randomUUID().toString()
        val raw=StrictJson.encode(obj("formatVersion" to num(2),
            "origin" to str("http://127.0.0.1:${server.address.port}"),"capability" to str(token),
            "generation" to str(generation),"profile" to str(profile.toRealPath().toString())))
        val owner=root.resolve("lifecycle/service-owner.json");val ready=root.resolve("lifecycle/service-ready.json")
        Files.write(owner,raw);Files.write(ready,raw)
        for(file in listOf(owner,ready))Files.setPosixFilePermissions(file,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
        val stopped=CountDownLatch(1)
        server.createContext("/control/"){e ->
            e.use {
                if(e.requestHeaders.getFirst("Authorization")!="Bearer $token" ||
                    e.requestHeaders.getFirst("X-Writhelm-Generation")!=generation){
                    e.sendResponseHeaders(403,-1)
                }else{
                    val stop=e.requestURI.path=="/control/stop"
                    if(stop){Files.delete(ready);Files.delete(owner)}
                    e.sendResponseHeaders(200,raw.size.toLong());e.responseBody.write(raw)
                    if(stop)stopped.countDown()
                }
            }
        }
        server.start()
        println("ready");System.out.flush();stopped.await();server.stop(0)
    }
}
@EnabledOnOs(OS.LINUX)
@Timeout(40)
class SystemGitLifecycleTest {
    @Test fun concurrentLifecyclePublicationHasOneCompleteImmutableWinner(){
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"lifecycle-publication-")
        val owner=root.resolve("service-owner.json")
        val pool=Executors.newFixedThreadPool(4)
        try{
            val attempts=(0 until 24).map { number->pool.submit(Callable {
                try{
                    LinuxAutomaticClientService.retain(owner,"complete-owner-$number".toByteArray())
                    true
                }catch(_:FileAlreadyExistsException){false}
            })}
            assertEquals(1,attempts.count{it.get(10,TimeUnit.SECONDS)})
            val original=LinuxAutomaticClientService.metadata(owner)
            assertTrue(original.toString(Charsets.UTF_8).matches(Regex("complete-owner-[0-9]+")))
            repeat(20){assertContentEquals(original,LinuxAutomaticClientService.metadata(owner))}
            assertEquals(1,Files.getAttribute(owner,"unix:nlink"))
        }finally{pool.shutdown()}
    }
    @Test fun normalOwnedStopDoesNotDependOnMissingOrIncompatibleGitAndStillRefusesUnknownOwnership(){
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"git-stop-")
        Files.setPosixFilePermissions(root,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))
        Files.createDirectory(root.resolve("lifecycle"),java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
            java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")))
        val descriptor=root.resolve("profile.command");Files.writeString(descriptor,"synthetic identity")
        val java=Path.of(System.getProperty("java.home")).resolve("bin/java")
        val classpath=listOf(SystemGitStopChild::class.java,StrictJson::class.java,kotlin.Unit::class.java,
            com.fasterxml.jackson.core.JsonFactory::class.java).map { Path.of(it.protectionDomain.codeSource.location.toURI()).toString() }
            .distinct().joinToString(File.pathSeparator)
        for(git in listOf(root.resolve("missing-git"),Path.of("/bin/false"))){
            val child=ProcessBuilder(java.toString(),"-cp",classpath,
                SystemGitStopChild::class.java.name,"dev.writhelm.service.AutomaticTestClientService",root.toString(),descriptor.toString())
                .redirectError(ProcessBuilder.Redirect.INHERIT).start()
            try {
                assertEquals("ready",child.inputStream.bufferedReader().readLine())
                val d=Digest.parse("0".repeat(64))
                val profile=LinuxAutomaticClientProfile(root,root,java,d,java,d,git,d,emptyMap())
                assertFails { LinuxAutomaticClientService.stop(profile,descriptor){false} }
                assertTrue(child.isAlive)
                val owner=root.resolve("lifecycle/service-owner.json");val ready=root.resolve("lifecycle/service-ready.json")
                val original=Files.readAllBytes(owner)
                val fields=(StrictJson.decode(original) as JObject).entries
                assertFalse(fields.keys.any {it in setOf("pid","started","bootId","executable")})
                for(field in listOf("capability","generation")){
                    val wrong=StrictJson.encode(JObject(fields+(field to str("wrong"))))
                    Files.write(owner,wrong);Files.write(ready,wrong)
                    try{
                        assertFails { LinuxAutomaticClientService.stop(profile,descriptor){true} }
                        assertTrue(child.isAlive,"Wrong scoped authority must not stop another service")
                    }finally{Files.write(owner,original);Files.write(ready,original)}
                }
                val legacy=StrictJson.encode(obj("formatVersion" to num(1),"pid" to num(1),
                    "started" to str("not an admission input"),"profile" to str(descriptor.toString())))
                Files.write(owner,legacy);Files.write(ready,legacy)
                try{
                    assertFails { LinuxAutomaticClientService.stop(profile,descriptor){true} }
                    assertTrue(child.isAlive,"Legacy metadata must never authorize a PID fallback")
                }finally{Files.write(owner,original);Files.write(ready,original)}
                LinuxAutomaticClientService.stop(profile,descriptor){true}
                assertTrue(child.waitFor(5,TimeUnit.SECONDS))
                assertFalse(Files.exists(root.resolve("lifecycle/service-owner.json")))
                assertFails { LinuxAutomaticClientService.stop(profile,descriptor){true} }
            }finally{if(child.isAlive){child.destroy();child.waitFor(5,TimeUnit.SECONDS)}}
        }
    }
}
