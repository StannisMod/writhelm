// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.service.*
import java.nio.file.*
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import kotlin.test.*

/** Runs in a disposable child JVM: exit=0 is measured outside the service/store lifecycle. */
object HeadlessJourneyTeardownChild {
    @JvmStatic fun main(args:Array<String>){
        val root=Path.of(args.single())
        val trace=JourneyLifecycleTrace(root.resolve("lifecycle.jsonl"))
        val watchdog=java.util.concurrent.Executors.newSingleThreadScheduledExecutor {r->
            Thread(r,"teardown-diagnostic-watchdog").apply {isDaemon=true}
        }
        val pending=watchdog.schedule({
            Files.writeString(root.resolve("unfinished-thread-dump.txt"),
                Thread.getAllStackTraces().entries.joinToString("\n\n"){(t,s)->t.name+"\n"+s.joinToString("\n")})
        },70,TimeUnit.SECONDS)
        try{
            val node=requireNotNull(System.getenv("WRITHELM_NODE"))
            val build=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
            val script=root.resolve("provider.mjs")
            Files.writeString(script,"""
                import fs from 'node:fs';
                import {scriptedNativeProvider,scriptedNativeCompletion} from ${StrictJson.encode(str(build.resolve("tests/scripted-native-provider.js").toUri().toString())).decodeToString()};
                const stage=(name,phase)=>fs.appendFileSync(new URL('./provider-lifecycle.jsonl',import.meta.url),
                  JSON.stringify({stage:name,phase})+'\n');
                const provider=await scriptedNativeProvider([()=>({text:'Finite teardown fixture, not a model call',complete:true})],{allowEarlyCompletion:true});
                try{
                  const response=await fetch(provider.url+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({model:'offline',messages:[{role:'user',content:'finite local protocol probe'}],
                      tools:Array.from({length:1500},(_,i)=>({function:{name:'test_'+i+'_'+'x'.repeat(80)}}))})});
                  if(response.status!==200)throw Error('Finite provider request refused');
                  await response.text();
                  stage('provider-completion','entered');
                  const receipt=await scriptedNativeCompletion(provider,new URL('./observed-turns.json',import.meta.url));
                  stage('provider-completion','returned');
                  console.log(JSON.stringify(receipt));
                }finally{
                  stage('provider-close','entered');await provider.close();stage('provider-close','returned');
                }
            """.trimIndent())
            val provider=ProcessBuilder(node,script.toString()).redirectOutput(root.resolve("provider.stdout").toFile())
                .redirectError(root.resolve("provider.stderr").toFile()).apply{
                    environment().clear();environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8"))
                }.start()
            provider.outputStream.close()
            trace.measure("provider-child-join"){
                try{assertTrue(provider.waitFor(20,TimeUnit.SECONDS));assertEquals(0,provider.exitValue())}
                finally{if(provider.isAlive){provider.destroyForcibly();assertTrue(provider.waitFor(5,TimeUnit.SECONDS))}}
            }
            assertTrue(Files.size(root.resolve("observed-turns.json"))>65536)
            assertTrue(Files.size(root.resolve("provider.stdout"))<512)
            assertTrue(Files.readString(root.resolve("provider.stdout")).contains("\"passed\":true"))
            val workspace=Files.createDirectory(root.resolve("source"))
            val git=Path.of("/usr/bin/git").toRealPath()
            // This composition fixture needs a retained Git base. Import-aware production enrollment
            // deliberately does not initialize user Git; create the test-owned empty base explicitly.
            for(args in listOf(listOf("init","--quiet"),listOf("-c","user.name=Composition fixture",
                "-c","user.email=fixture@invalid","commit","--allow-empty","--quiet","-m","Test-owned composition base"))) {
                val child=ProcessBuilder(listOf(git.toString(),"-C",workspace.toString())+args).redirectErrorStream(true).start()
                val output=child.inputStream.readAllBytes().decodeToString()
                assertTrue(child.waitFor(10,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),output)
            }
            val modelRequests=java.util.concurrent.atomic.AtomicInteger()
            val refusal=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),4).apply{
                createContext("/"){e->e.use {modelRequests.incrementAndGet();it.sendResponseHeaders(503,-1)}}
                start()
            }
            var instance=LinuxTestClientInstance.open(root.resolve("instance"),SharedH1ControllerFacts().options())
            val native=InstalledCompositionHarness(root.resolve("harness"),workspace,instance,
                AutomaticProjectCheckDeployment(root.resolve("installation")),"http://127.0.0.1:${refusal.address.port}/v1")
            try{
                val session=trace.measure("stack-start"){native.start()}
                val original=native.broker.session(session);native.awaitConnected(original.controllerId)
                val worker=native.prepareWorkerHostProfile(original)
                trace.measure("worker-bootstrap"){native.startUnassignedWorkerHost(original,worker)}
                val storeId=instance.storeId
                trace.measure("service-suspend"){native.suspendService()}
                trace.measure("initial-store-close"){instance.close()}
                instance=trace.measure("store-reopen"){LinuxTestClientInstance.open(root.resolve("instance"),native.trustedOptions)}
                assertEquals(storeId,instance.storeId)
                trace.measure("service-resume"){native.resumeService(instance,restartWorkers=true)}
                val restored=native.broker.session(session)
                assertEquals(original.projectId,restored.projectId)
                assertEquals(original.controllerId,restored.controllerId)
                assertEquals(original.principalId,restored.principalId)
                assertEquals(original.credentialId,restored.credentialId)
                assertEquals(original.token,restored.token)
                assertEquals(original.workRoot,restored.workRoot)
                native.awaitConnected(restored.controllerId)
            }finally{
                try{trace.measure("native-stack-close"){native.close()}}
                finally{
                    try{trace.measure("final-store-close"){instance.close()}}
                    finally{trace.measure("model-refusal-server-stop"){refusal.stop(0)}}
                }
            }
            trace.measure("post-close-instance-reopen"){
                LinuxTestClientInstance.open(root.resolve("instance"),native.trustedOptions).use {}
            }
            assertEquals(0,modelRequests.get(),"Native teardown qualification may not invoke the finite provider")
            trace.record("child-completed","returned")
            println("""{"passed":true,"providerJoined":true,"stackClosed":true,"instanceReopened":true}""")
        }finally{pending.cancel(false);watchdog.shutdown()}
    }
}

@EnabledOnOs(OS.LINUX)
class HeadlessJourneyTeardownTest {
    @Test @Timeout(600) fun installedBoundWorkersSourceReconnect(){
        assumeTrue(System.getenv("WRITHELM_SOURCE_PROBE_PROVIDER")!=null,"Explicit isolated native runner required")
        installedScriptedPreparationJourney(launchAfterOwner=true,grouped=true,sourceReconnect=true)
    }
    @Test @Timeout(120) fun isolatedProviderAndRestartedServiceCloseStoreAndExitNormally(){
        assumeTrue(listOf("WRITHELM_NODE","WRITHELM_NATIVE_CLI","WRITHELM_NATIVE_ADAPTER","WRITHELM_NATIVE_TEST_ROOT")
            .all{System.getenv(it)!=null},"Explicit isolated native prerequisites required")
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"headless-teardown-")
        val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),"-Xmx192m",
            "-XX:ActiveProcessorCount=2","-cp",requireNotNull(System.getProperty("writhelm.test.childClasspath")),
            HeadlessJourneyTeardownChild::class.java.name,root.toString())
            .redirectOutput(root.resolve("child.stdout").toFile()).redirectError(root.resolve("child.stderr").toFile()).apply{
                val prerequisites=environment().filterKeys{it.startsWith("WRITHELM_")}
                environment().clear();environment().putAll(prerequisites)
                environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8"))
            }.start()
        try{
            assertTrue(child.waitFor(100,TimeUnit.SECONDS),"Teardown child held; stage/stack evidence: $root")
            assertEquals(0,child.exitValue(),Files.readString(root.resolve("child.stderr")))
            assertTrue(Files.readString(root.resolve("child.stdout")).contains("\"passed\":true"))
            Files.writeString(root.resolve("process-exit.json"),"""{"exit":0,"normalExitObservedByParent":true}""")
            println("HEADLESS_TEARDOWN_EVIDENCE $root")
        }finally{if(child.isAlive){child.destroyForcibly();assertTrue(child.waitFor(5,TimeUnit.SECONDS))}}
    }
}
