// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.service.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import io.ktor.server.application.*
import io.ktor.server.response.*
import io.ktor.server.request.*
import io.ktor.http.*
import java.nio.file.*
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Test-only native client/service owner. Production enrollment, manager and registered handlers;
 * no model calls. Handler call context is deliberately synthetic and recorded as such. */
internal class InstalledCompositionHarness(private val root:Path,private val workspace:Path,
    private var instance:LinuxTestClientInstance,private val checks:AutomaticProjectCheckDeployment,
    private val scriptedProvider:String?=null,private val sourceReconnectProbe:Boolean=false):AutoCloseable {
    init {
        scriptedProvider?.let {value->
            val uri=java.net.URI(value)
            require(uri.scheme=="http" && uri.host=="127.0.0.1" && uri.port>0 && uri.path=="/v1" &&
                uri.userInfo==null && uri.query==null && uri.fragment==null)
        }
    }
    private val privateRoot=root.resolve("private")
    private var sourceProbeWorkerRuntime:Path?=null
    private val cli=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_CLI"))).toRealPath()
    private val node=Path.of(requireNotNull(System.getenv("WRITHELM_NODE"))).toRealPath()
    private val build=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
    private val plugin=root.resolve("plugin")
    private val registration=root.resolve("state/opencode/service.json")
    private val shared=SharedH1ControllerFacts()
    val trustedOptions get()=shared.options()
    private val trustedCaptures=java.util.concurrent.atomic.AtomicInteger()
    val trustedFacts=H1RuntimeFacts {state,command->
        trustedCaptures.incrementAndGet();shared.capture(state,command)
    }
    fun trustedCaptureCount()=trustedCaptures.get()
    fun connectedControllers()=shared.connectedControllers()
    private val configurationReads=java.util.concurrent.atomic.AtomicInteger()
    private val configurationSuccesses=java.util.concurrent.atomic.AtomicInteger()
    fun qualificationObserverEvidence(controller:java.util.UUID):JsonValue {
        val registry=privateRoot.resolve("controllers/controller-$controller/profile-qualification/registry.json")
        return obj("configurationObservationCalls" to num(configurationReads.get()),
            "configurationObservationSuccesses" to num(configurationSuccesses.get()),
            "qualificationRegistryPresent" to JBoolean(Files.exists(registry)),
            "requiredExecutionEvidence" to JArray(LinuxRegisteredProfileFacts.requiredChecks.sorted().map(::str)))
    }
    // Recreated on ordinary service restart: the previous manager's close() closes its router.
    private var router=NativeRuntimeEndpointRouter()
    private val git=Path.of("/usr/bin/git").toRealPath()
    private fun port()=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
    private val nativePort=port()
    private val nativeOrigin="http://127.0.0.1:$nativePort"
    private val servicePort=port()
    private val serviceOrigin="http://127.0.0.1:$servicePort"
    private val env=mapOf("HOME" to root.resolve("home").toString(),"PATH" to "${node.parent}:/usr/bin:/bin","LANG" to "C.UTF-8",
        "XDG_CONFIG_HOME" to root.resolve("config").toString(),"XDG_DATA_HOME" to root.resolve("data").toString(),
        "XDG_STATE_HOME" to root.resolve("state").toString(),"XDG_CACHE_HOME" to root.resolve("cache").toString(),
        "XDG_RUNTIME_DIR" to root.resolve("runtime").toString(),"OPENCODE_DESKTOP_TEST_ROOT" to root.toString(),
        "OPENCODE_DB" to root.resolve("data/native.db").toString(),"WRITHELM_PRIMARY_ROOT" to privateRoot.toString())+
        // Optional non-secret work-channel attempt diagnostics, forwarded only when the outer
        // qualification run explicitly selects a capture file.
        System.getenv("WRITHELM_WORK_CHANNEL_DIAGNOSTICS")?.let { mapOf("WRITHELM_WORK_CHANNEL_DIAGNOSTICS" to it) }.orEmpty()+
        // Optional native-client request trace (H1-OWNER-GATE-LATENCY-001 L2): forwarded the
        // same way; the emitted patch is inert without it.
        System.getenv("WRITHELM_NATIVE_CLIENT_TRACE")?.let { mapOf("WRITHELM_NATIVE_CLIENT_TRACE" to it) }.orEmpty()
    private val http=java.net.http.HttpClient.newHttpClient()
    private fun newBroker()=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,instance.anchorProjectId,
        instance.ownerToken,LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git)))) {session->
        TestClientNativeSessions(nativeOrigin,authorization()).observe(session)
    }
    var broker=newBroker();private set
    private val passive=AutomaticPassiveDeployment(root.resolve("worktrees"),privateRoot,git,Digest.of(Files.readAllBytes(git)))
    private fun newManager()=SharedH1ControllerRuntime(instance.app,router,privateRoot.resolve("controllers"),shared,
        configuration={binding,area->
            val observer=LinuxNativeRuntimeEnvironment(nativeOrigin,registration,binding.workRoot,plugin,area,
                PinnedNativeExecutable("2.2.5",Digest.parse("8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050")),privateRoot)
            object:RuntimeConfigurationObservation {
                override fun observe(epoch:String):Digest? {
                    configurationReads.incrementAndGet()
                    return observer.observe(epoch).also {if(it!=null)configurationSuccesses.incrementAndGet()}
                }
                override fun close()=observer.close()
            }
        },
        provisionPassive={binding,area->
            passive.provision(binding.projectId,binding.controllerId,binding.workRoot,area)
            checks.provision(binding.workRoot,area,requireNotNull(PassiveRuntimeLayout.read(area)).worktreeParent)
        })
    private var manager=newManager()
    private var enrollment:TestClientEnrollmentEndpoint?=null
    private var server:EmbeddedServer<CIOApplicationEngine,CIOApplicationEngine.Configuration>?=null
    private var started=false
    private val workerStops=mutableListOf<()->Unit>()
    private val workerResumes=mutableListOf<()->Unit>()
    private val lifecycle=JourneyLifecycleTrace(root.resolve("lifecycle.jsonl"))
    /** Trusted profile preparation only; never a model tool, host launch or qualification shortcut. */
    fun prepareWorkerHostProfile(binding:LinuxTestClientEnrollment.Controller):JsonValue =
        manager.prepareWorkerHostProfile(binding)
    fun readWorkerHostProfile(binding:LinuxTestClientEnrollment.Controller):JsonValue {
        val profile=StrictJson.decode(Files.readAllBytes(privateRoot.resolve("controllers/${binding.controllerId}.dispatch"))) as JObject
        val request=java.net.http.HttpRequest.newBuilder(java.net.URI("$serviceOrigin/internal/native/v1"))
            .header("Content-Type","application/json").header("Authorization","Bearer ${binding.token}")
            .header("X-Writhelm-Native-Proof",profile.entries.getValue("serviceProof").string())
            .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(obj("formatVersion" to num(1),
                "projectId" to uuid(binding.projectId),"operation" to str("worker-host-profile"))))).build()
        var response=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        var retries=0
        while(response.statusCode()==429&&retries++<24){
            Thread.sleep(250)
            response=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        }
        check(response.statusCode()==200) { "Private worker profile route held (${response.statusCode()})" }
        return StrictJson.decode(response.body())
    }
    fun connectWorkerPreparation(binding:LinuxTestClientEnrollment.Controller,profile:JsonValue):JsonValue {
        val p=(profile as JObject).entries
        fun query(operation:String)=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI("$serviceOrigin/internal/native/v1"))
            .header("Content-Type","application/json").header("Authorization","Bearer ${binding.token}")
            .header("X-Writhelm-Native-Proof",p.getValue("serviceProof").string())
            .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(obj("formatVersion" to num(1),
                "projectId" to uuid(binding.projectId),"operation" to str(operation))))).build(),
            java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        val response=query("connect-worker-preparation")
        assertEquals(200,response.statusCode(),"Actual passive worker preparation connection held")
        assertEquals(503,query("connect").statusCode(),"Passive connection is NOT a full execution runtime connection")
        return StrictJson.decode(response.body())
    }
    /** Read-only actual worker SDK/service observation. No instruction/permission writes, model
     * calls, synthetic tool context or test-owned readiness facts. */
    fun awaitWorkerFixedContext(binding:LinuxTestClientEnrollment.Controller,session:String,template:String):JsonValue {
        val code="""
            import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
            const {OpenCode}=await import('@opencode/client');const {Service}=await import('@opencode/client/service');
            const {LinuxNativeCustody}=await import(process.argv[1]);
            const {LinuxWorkRequestCustody}=await import(process.argv[2]);
            const {NativeRuntimeClient}=await import(process.argv[3]);
            const {createNativeCredentialRegistry}=await import(process.argv[4]);
            const {receiverCreatePermissions}=await import(new URL('native-initial.js',process.argv[1]).href);
            const p=JSON.parse(fs.readFileSync(0,'utf8')),sid=process.argv[5],origin=process.argv[6],template=process.argv[7];
            const endpoint=await Service.discover({file:path.join(p.root,'native-profile/state/opencode/service.json'),version:'2.2.5'});
            assert.ok(endpoint);const native=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)});
            const custody=new LinuxNativeCustody(path.join(p.root,'native'),[p.workRoot]);
            const requests=new LinuxWorkRequestCustody(path.join(p.root,'requests'),[p.workRoot]);
            const service=new NativeRuntimeClient(origin,p.serviceProof,p.storeId,p.projectId,p.controllerId,p.hostId);
            const registry=await createNativeCredentialRegistry({app:{version:'2.2.5'},session:native.session},
              native,endpoint.url,custody,service,origin,requests);
            const deadline=Date.now()+30000;let found;
            // A fixed 100ms poll makes each observer a constant ~10 req/s load on the same fixed
            // service admission window the delivery turn itself needs; parallel observers then
            // starve the very turn they are waiting for. Grow the poll interval instead. The 30s
            // finite deadline and every observation condition are unchanged.
            let pace=100;
            while(Date.now()<deadline){
              const mapped=await registry.inspect(sid);
              if(mapped?.scope==='assignment'){
                const frame=await registry.assignmentContext(sid);
                const expected=JSON.parse(frame.packet).sort((a,b)=>a.key.localeCompare(b.key));
                const actual=(await native.session.instructions.entry.list({sessionID:sid}))
                  .filter(e=>e.key.startsWith('writhelm-')).sort((a,b)=>a.key.localeCompare(b.key));
                if(JSON.stringify(actual)===JSON.stringify(expected)){
                  const receiptRaw=await custody.read('worker-context-delivered',JSON.stringify([mapped.assignmentId,mapped.executionGeneration]));
                  if(!receiptRaw){await new Promise(resolve=>setTimeout(resolve,pace));pace=Math.min(Math.ceil(pace*1.5),1000);continue;}
                  const receipt=JSON.parse(receiptRaw);
                  assert.equal(receipt.sessionID,sid);assert.equal(receipt.bindingJSON,frame.bindingJSON);
                  assert.equal(receipt.packetDigest,crypto.createHash('sha256').update(frame.packet).digest('hex'));
                  // Session permission invariant: the delivery receipt carries the exact create-time
                  // receiver set (computed from the same service profile record and assignment
                  // template), and the live session still holds it unchanged — never a post-start
                  // deny-all append or any later permission rewrite.
                  const expectedPermissions=receiverCreatePermissions(JSON.parse(frame.profileRecordJSON).payload,template);
                  assert.deepEqual(JSON.parse(receipt.permissionsJSON),expectedPermissions);
                  const live=await native.session.get({sessionID:sid});
                  assert.deepEqual(live.permissions,expectedPermissions);
                  assert.equal(receipt.cost,0);assert.equal(receipt.contextCount,0);assert.equal(receipt.executionGranted,false);
                  found={passed:true,entries:actual.length,scope:mapped.scope,hostId:mapped.hostId,
                    assignmentId:mapped.assignmentId,executionGranted:false,receiverCost:receipt.cost,
                    createPermissionsRetained:true,
                    evidence:'actual passive packet-delivery observation; not a claim that the receiver is still unstarted'};
                  break;
                }
              }
              await new Promise(resolve=>setTimeout(resolve,pace));pace=Math.min(Math.ceil(pace*1.5),1000);
            }
            assert.ok(found,'Full service packet did not arrive at the exact passive native receiver');
            console.log(JSON.stringify(found));
        """.trimIndent()
        val src=build.resolve("src")
        val output=root.resolve("worker-fixed-context-observation.json")
        val profile=manager.prepareWorkerHostProfile(binding)
        val actor=ProcessBuilder(node.toString(),"--input-type=module","-e",code,
            src.resolve("native-runtime-custody.js").toUri().toString(),src.resolve("connected-tools.js").toUri().toString(),
            src.resolve("native-runtime-client.js").toUri().toString(),src.resolve("native-host-identity.js").toUri().toString(),
            session,serviceOrigin,template).directory(build.parent.toFile())
            .redirectOutput(output.toFile()).redirectError(root.resolve("worker-fixed-context-observation.log").toFile())
            .apply {environment().clear();environment().putAll(env)}.start()
        try{
            actor.outputStream.use {it.write(StrictJson.encode(profile))}
            assertTrue(actor.waitFor(40,java.util.concurrent.TimeUnit.SECONDS),"Worker fixed-context observer timeout: $root")
            assertEquals(0,actor.exitValue(),"Worker fixed-context observer refused: $root")
            return StrictJson.decode(Files.readAllBytes(output))
        }finally{if(actor.isAlive){actor.destroy();if(!actor.waitFor(5,java.util.concurrent.TimeUnit.SECONDS))actor.destroyForcibly()}}
    }
    /** Actual isolated native bootstrap seam, not a worker-ready shortcut. Uses the real package
     * entrypoint and the service-generated original profile; never invokes a synthetic tool handler. */
    fun startUnassignedWorkerHost(binding:LinuxTestClientEnrollment.Controller,profile:JsonValue):JsonValue {
        require(scriptedProvider!=null) { "This worker bootstrap experiment requires the explicit finite loopback provider" }
        val p=(profile as JObject).entries
        val area=Path.of(p.getValue("root").string());LinuxConnectedCustody(area)
        val install="""
            import fs from 'node:fs';
            const {installUnassignedWorkerBootstrap}=await import(process.argv[1]);
            await installUnassignedWorkerBootstrap(JSON.parse(fs.readFileSync(0,'utf8')));
        """.trimIndent()
        val installer=ProcessBuilder(node.toString(),"--input-type=module","-e",install,
            build.resolve("src/native-worker-host.js").toUri().toString())
            .redirectOutput(area.resolve("install.log").toFile()).redirectError(area.resolve("install-error.log").toFile())
            .apply {environment().clear();environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8"))}.start()
        installer.outputStream.use {it.write(StrictJson.encode(profile))}
        assertTrue(installer.waitFor(15,TimeUnit.SECONDS));assertEquals(0,installer.exitValue())
        val runtime=area.resolve("native-profile");LinuxConnectedCustody(runtime)
        if(sourceReconnectProbe)sourceProbeWorkerRuntime=runtime
        listOf("home","config/opencode","data","state/opencode","cache","runtime","plugin").forEach {
            LinuxConnectedCustody(runtime.resolve(it))
        }
        val workerPlugin=runtime.resolve("plugin")
        LinuxConnectedCustody(workerPlugin.resolve("build"))
        Files.createSymbolicLink(workerPlugin.resolve("node_modules"),plugin.resolve("node_modules"))
        Files.writeString(workerPlugin.resolve("package.json"),"""{"name":"writhelm-unassigned-worker-test","type":"module","exports":{".":"./build/index.js"}}""")
        val providerSetup="""
            await ctx.provider.transform(editor=>editor.add({
              info:{...Provider.Info.empty(Provider.ID.make('writhelm-scripted')),activation:'enabled',
                package:'@opencode/ai/providers/openai-compatible',
                settings:{baseURL:${StrictJson.encode(str(scriptedProvider)).decodeToString()},apiKey:'offline-only'}},
              models:[Model.Info.default(Provider.ID.make('writhelm-scripted'),Model.ID.make('offline'))]}));
        """.trimIndent()
        Files.writeString(workerPlugin.resolve("build/index.js"),"""
            // Merge seam (import-docs x I3/P2-v3 worker profile): primary-server's default
            // export became the Effect-shaped nativePrimaryPlugin(promisePrimaryServer,...) on
            // the import-docs side, while this main-side wrapper was written against the
            // promise-shaped default. Import the promise plugin by its stable named export,
            // exactly like the composition probe and the NWPJ controller probe below; calling
            // .setup on the Effect default would discard this location's provider registration.
            import {promisePrimaryServer as primary} from ${StrictJson.encode(str(plugin.resolve("build/src/primary-server.js").toUri().toString())).decodeToString()};
            import {Provider,Model} from '@opencode/plugin';
            export default {...primary,async setup(ctx){$providerSetup
              ${if(sourceReconnectProbe)"""
              const fs=await import('node:fs/promises'),session=new Proxy(ctx.session,{get(target,key){
                if(key!=='hook')return Reflect.get(target,key);
                return (name,callback)=>target.hook(name,async event=>{
                  try{return await callback(event);}catch(error){
                    await fs.appendFile(${StrictJson.encode(str(root.resolve("worker-source-hook-errors.jsonl").toString())).decodeToString()},
                      JSON.stringify({name,sessionID:event.sessionID,time:Date.now(),stack:error?.stack})+'\n');
                    throw error;
                  }
                });
              }});
              ctx=new Proxy(ctx,{get(target,key){return key==='session'?session:Reflect.get(target,key);}});
              """ else ""}
              return primary.setup(ctx);}};
        """.trimIndent())
        Files.write(runtime.resolve("config/opencode/opencode.json"),StrictJson.encode(obj(
            "plugins" to JArray(listOf(str(workerPlugin.toString()))),
            "compaction" to obj("auto" to JBoolean(true),"keep" to obj("tokens" to num(2048)),"buffer" to num(1024)),
            "experimental" to obj("background_compaction" to JBoolean(false)),
            "permissions" to JArray(listOf(obj("action" to str("*"),"resource" to str("*"),"effect" to str("deny")))))))
        val workerEnv=mapOf("HOME" to runtime.resolve("home").toString(),"PATH" to "${node.parent}:/usr/bin:/bin","LANG" to "C.UTF-8",
            "XDG_CONFIG_HOME" to runtime.resolve("config").toString(),"XDG_DATA_HOME" to runtime.resolve("data").toString(),
            "XDG_STATE_HOME" to runtime.resolve("state").toString(),"XDG_CACHE_HOME" to runtime.resolve("cache").toString(),
            "XDG_RUNTIME_DIR" to runtime.resolve("runtime").toString(),"OPENCODE_DB" to runtime.resolve("data/native.db").toString(),
            "WRITHELM_WORKER_ROOT" to area.toString())+
            System.getenv("WRITHELM_WORK_CHANNEL_DIAGNOSTICS")?.let { mapOf("WRITHELM_WORK_CHANNEL_DIAGNOSTICS" to it) }.orEmpty()
        /** The service start command returning does not prove the spawned serve finished initializing:
         * a serve that hangs mid-init stays silent indefinitely while worker recovery holds forever.
         * Probe the actual HTTP listener with a finite bound so a failed restart fails immediately
         * and diagnosably instead of stalling silently; any HTTP response, including an unauthorized
         * one, proves the server is serving. */
        fun awaitWorkerServeReady(){
            val registrationFile=runtime.resolve("state/opencode/service.json")
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(120)
            while(true){
                val registration=try {StrictJson.decode(Files.readAllBytes(registrationFile)) as JObject}catch(_:java.io.IOException){null}
                val origin=registration?.entries?.get("url")?.string()
                if(origin!=null){
                    try {
                        http.send(java.net.http.HttpRequest.newBuilder(java.net.URI(origin))
                            .timeout(java.time.Duration.ofSeconds(2)).GET().build(),
                            java.net.http.HttpResponse.BodyHandlers.ofByteArray())
                        break
                    }catch(_:java.io.IOException){} // refused or timed out: not serving yet
                }
                assertTrue(System.nanoTime()<deadline,"Worker native serve did not become ready within 120s after service start; inspect ${area.resolve("native-cli.log")}")
                Thread.sleep(500)
            }
        }
        fun workerCli(vararg args:String){
            require(args.firstOrNull()=="service"){"Headless fixture may only invoke native service commands"}
            val child=ProcessBuilder(cli.toString(),*args).directory(runtime.resolve("home").toFile())
                .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(area.resolve("native-cli.log").toFile()))
                .apply {environment().clear();environment().putAll(workerEnv)}.start()
            child.outputStream.close()
            lifecycle.measure("worker-cli-${args.take(2).joinToString("-")}-join"){
                assertTrue(child.waitFor(35,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),"Isolated worker CLI held; inspect $area")
            }
            if(args.toList()==listOf("service","start"))awaitWorkerServeReady()
        }
        val listener=port();workerCli("service","set","port",listener.toString())
        val stopNeeded=java.util.concurrent.atomic.AtomicBoolean(true)
        workerStops+={if(stopNeeded.compareAndSet(true,false))workerCli("service","stop")}
        workerCli("service","start")
        workerResumes+={if(stopNeeded.compareAndSet(false,true))workerCli("service","start")}
        val registration=StrictJson.decode(Files.readAllBytes(runtime.resolve("state/opencode/service.json"))) as JObject
        val origin=registration.entries.getValue("url").string()
        val authorization="Basic "+Base64.getEncoder().encodeToString(("opencode:"+registration.entries.getValue("password").string()).toByteArray())
        fun workerRequest(method:String,path:String,body:JsonValue):java.net.http.HttpResponse<ByteArray> =
            http.send(java.net.http.HttpRequest.newBuilder(java.net.URI(origin+path)).header("Authorization",authorization)
                .header("Content-Type","application/json")
                .header("x-opencode-directory",java.net.URLEncoder.encode(workspace.toString(),Charsets.UTF_8).replace("+","%20"))
                .timeout(java.time.Duration.ofSeconds(20)).method(method,java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(body)))
                .build(),java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        val created=workerRequest("POST","/api/session",obj("title" to str("Unassigned worker negative probe"),
            "location" to obj("directory" to str(workspace.toString())),"agent" to str("build"),
            "model" to obj("providerID" to str("writhelm-scripted"),"id" to str("offline"))))
        assertEquals(200,created.statusCode())
        val session=((StrictJson.decode(created.body()) as JObject).entries.getValue("data") as JObject).entries.getValue("id").string()
        val refused=workerRequest("POST","/api/session/$session/prompt",obj("text" to str("Unassigned execution must remain held.")))
        assertTrue(refused.statusCode()>=400,"Unassigned worker must refuse the ordinary prompt before inference")
        return manager.observeUnassignedWorkerHost(binding)
    }
    private val readAdmissionFault=java.util.concurrent.atomic.AtomicBoolean(false)
    private val injectedReadRefusals=java.util.concurrent.atomic.AtomicInteger()
    fun holdReads(held:Boolean){readAdmissionFault.set(held)}
    fun readRefusals()=injectedReadRefusals.get()
    private fun authorization():String {
        val f=(StrictJson.decode(Files.readAllBytes(registration)) as JObject).entries
        return "Basic "+Base64.getEncoder().encodeToString(("opencode:"+f.getValue("password").string()).toByteArray())
    }
    private fun cli(vararg args:String){
        require(args.firstOrNull()=="service"){"Headless fixture may only invoke native service commands"}
        val builder=ProcessBuilder(cli.toString(),*args).directory(root.resolve("home").toFile())
            .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(root.resolve("native-cli.log").toFile()))
        builder.environment().clear();builder.environment().putAll(env)
        val child=builder.start();child.outputStream.close()
        lifecycle.measure("primary-cli-${args.take(2).joinToString("-")}-join"){
            assertTrue(child.waitFor(35,TimeUnit.SECONDS));assertEquals(0,child.exitValue())
        }
    }
    private fun request(method:String,path:String,body:JsonValue?=null):JsonValue {
        val builder=java.net.http.HttpRequest.newBuilder(java.net.URI(nativeOrigin+path)).header("Authorization",authorization())
            .header("x-opencode-directory",java.net.URLEncoder.encode(workspace.toString(),Charsets.UTF_8).replace("+","%20"))
            .timeout(java.time.Duration.ofSeconds(30))
        if(body!=null)builder.header("Content-Type","application/json")
        val reply=http.send(builder.method(method,body?.let {java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(it))}
            ?: java.net.http.HttpRequest.BodyPublishers.noBody()).build(),java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        if(reply.statusCode()!=200)Files.write(root.resolve("native-http-error-${java.util.UUID.randomUUID()}.json"),reply.body())
        assertEquals(200,reply.statusCode(),"Native request held; retained response in $root/native-http-error-*.json")
        return StrictJson.decode(reply.body())
    }
    fun start():String {
        assertTrue(Files.isDirectory(workspace.resolve(".git")),"Candidate-check fixture requires its explicitly seeded Git base")
        // Actual launcher preparation primitive, before the first native project discovery.
        prepareAutomaticClientProject(workspace,privateRoot,git,Digest.of(Files.readAllBytes(git)))
        val cliHash=java.security.MessageDigest.getInstance("SHA-256")
        Files.newInputStream(cli).use {input->val buffer=ByteArray(65536);while(true){val n=input.read(buffer);if(n<0)break;cliHash.update(buffer,0,n)}}
        assertEquals("8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050",cliHash.digest().joinToString(""){"%02x".format(it)})
        for(name in listOf("home","config/opencode","data","state/opencode","cache","runtime","plugin/build/src"))LinuxConnectedCustody(root.resolve(name))
        Files.walk(build.resolve("src")).use {paths->paths.forEach {source->
            require(!Files.isSymbolicLink(source))
            val target=plugin.resolve("build/src").resolve(build.resolve("src").relativize(source))
            if(Files.isDirectory(source))Files.createDirectories(target)
            else if(Files.isRegularFile(source))Files.copy(source,target)
        }}
        Files.createSymbolicLink(plugin.resolve("node_modules"),build.parent.resolve("node_modules"))
        if(sourceReconnectProbe)Files.writeString(plugin.resolve("build/src/native-context-source.js"),"""

            // Test-only observation around the actual bound-worker source method; no bridge.
            const sourceProbeOriginal=NativeContextSources.prototype.observeContext;
            NativeContextSources.prototype.observeContext=async function(native,event,...args){
              if(this.scopeKind(event.sessionID)!=='assignment')return sourceProbeOriginal.call(this,native,event,...args);
              const fs=await import('node:fs/promises');
              const directory=${StrictJson.encode(str(root.resolve("source-probe").toString())).decodeToString()};
              await fs.mkdir(directory,{recursive:true});let config={round:0};
              try{config=JSON.parse(await fs.readFile(directory+'/config.json','utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
              if(config.affected===event.sessionID)event.messages.unshift({role:'user',content:[{type:'text',text:'Unfamiliar plugin notice, not canonical authority.'}],
                metadata:{notice:'future-plugin-shape',instructionSources:['unobserved-plugin-source']}});
              let observed;
              try{observed=await sourceProbeOriginal.call(this,native,event,...args);}
              catch(error){
                await fs.writeFile(directory+'/'+event.sessionID+'-observe-error.json',JSON.stringify({
                  message:String(error),stack:error?.stack,
                  system:JSON.stringify(event.system,(k,v)=>v===undefined?'<<UNDEF>>':v).slice(0,8192),
                  messages:JSON.stringify(event.messages,(k,v)=>v===undefined?'<<UNDEF>>':v).slice(0,65536)}));
                throw error;
              }
              let originalReadable=null,foreignReadable=null;
              const original=config.originals?.[event.sessionID],foreign=config.foreign?.[event.sessionID];
              if(original){try{await this.read(event.sessionID,original.locatorId,original.digest);originalReadable=true;}catch{originalReadable=false;}}
              if(foreign){try{await this.read(event.sessionID,foreign.locatorId,foreign.digest);foreignReadable=true;}catch{foreignReadable=false;}}
              await fs.writeFile(directory+'/'+event.sessionID+'-'+config.round+'.json',JSON.stringify({
                sessionID:event.sessionID,scope:await this.currentScope(event.sessionID),positive:!!observed,
                source:observed?{locatorId:observed.artifact.locatorId,digest:observed.digest}:null,
                originalReadable,foreignReadable,actualBoundWorkerHook:true}));
              return observed;
            };
        """.trimIndent(),StandardOpenOption.APPEND)
        // Trace inside each copied module: the native loader may instantiate entrypoint imports
        // separately from its runtime module graph. Original methods/arguments/results are unchanged.
        for((file,type,methods) in listOf(
            Triple("native-worker-preparation.js","NativeWorkerPreparation",listOf("execute","assignment")),
            Triple("native-passive-worker.js","NativePassiveWorkers",listOf("prepare")),
            Triple("native-initial.js","NativeInitialAdapter",listOf("admission","admitContext","restore","release","prepare")),
            Triple("native-context-source.js","NativeContextSources",listOf("captureContext","read","currentScope")),
            Triple("native-project-checks.js","NativeProjectChecks",listOf("runObserved")),
            Triple("native-planner-progress.js","NativePlannerProgress",listOf("observe")),
            Triple("native-planner-wait.js","NativePlannerWait",listOf("afterIdle","scan")),
            Triple("native-launch-admission.js","NativeLaunchAdmission",listOf("preparation")),
            Triple("native-credentials.js","NativeCredentialRegistry",listOf("prepare","workerContext")))){
            Files.writeString(plugin.resolve("build/src/$file"),"""

                for(const name of ${StrictJson.encode(JArray(methods.map(::str))).decodeToString()}){
                  const original=$type.prototype[name];
                  $type.prototype[name]=async function(...args){
                    const fs=await import('node:fs/promises'),began=Date.now();
                    const record=phase=>fs.appendFile(${StrictJson.encode(str(root.resolve("native-boundary-diagnostics.jsonl").toString())).decodeToString()},
                      JSON.stringify({boundary:'$type.'+name,phase,time:Date.now(),elapsedMillis:Date.now()-began,
                        target:name==='admission'?undefined:(typeof args[0]==='string'?args[0].slice(0,64):
                          (args[0]&&typeof args[0]==='object'&&args[0].assignmentId?String(args[0].assignmentId).slice(0,64):undefined))})+'\n',{mode:0o600});
                    await record('entered');
                    try{const value=await original.apply(this,args);await record('returned:'+String(value?.phase??''));return value}
                    catch(error){
                      if(name==='captureContext'){
                        const unknown=args[1]?.messages?.filter(m=>typeof m.id!=='string'&&m.role!=='tool');
                        if(unknown?.length)await fs.writeFile(${StrictJson.encode(str(root.resolve("native-unmapped-context.json").toString())).decodeToString()},
                          JSON.stringify(unknown).slice(0,65536),{mode:0o600});
                      }
                      await fs.appendFile(${StrictJson.encode(str(root.resolve("native-boundary-diagnostics.jsonl").toString())).decodeToString()},
                        JSON.stringify({boundary:'$type.'+name,time:Date.now(),elapsedMillis:Date.now()-began,
                          errorMessage:String(error&&error.message||error).slice(0,400),
                          messageShapes:name==='captureContext'?args[1]?.messages?.map(m=>({role:m.role,hasId:typeof m.id==='string',parts:m.content?.map(p=>({type:p.type,hasId:typeof p.id==='string',systemIndex:args[1]?.system?.findIndex(s=>s===p.text)}))})):undefined,
                          frames:error instanceof Error?error.stack?.split('\n').filter(s=>/^\s+at /.test(s)&&!s.includes('http')).slice(0,12):[]})+'\n',{mode:0o600});
                      throw error;
                    }
                  };
                }
            """.trimIndent(),StandardOpenOption.APPEND)
        }
        // Optional deep trace of the direct native client path (/internal/native/v1 —
        // controller-planning-admission, planner-task-progress, candidate reads...).
        // Gated by WRITHELM_NATIVE_CLIENT_TRACE: without the env this appends a single
        // module-load if and changes nothing (read-path latency decomposition,
        // H1-OWNER-GATE-LATENCY-001 L2; the work-channel trace already exists as
        // WRITHELM_WORK_CHANNEL_DIAGNOSTICS in product code).
        Files.writeString(plugin.resolve("build/src/native-runtime-client.js"),"""

            if(process.env.WRITHELM_NATIVE_CLIENT_TRACE){
              const original=NativeRuntimeClient.prototype.request;
              if(original){
                NativeRuntimeClient.prototype.request=async function(...args){
                  const fs=await import('node:fs/promises'),began=Date.now();
                  const operation=(args[1]&&typeof args[1]==='object'&&typeof args[1].operation==='string')?args[1].operation:'?';
                  const record=phase=>fs.appendFile(${StrictJson.encode(str(root.resolve("native-client-trace.jsonl").toString())).decodeToString()},
                    JSON.stringify({boundary:'NativeRuntimeClient.request',operation,phase,time:Date.now(),elapsedMillis:Date.now()-began})+'\n',{mode:0o600});
                  await record('entered');
                  try{const value=await original.apply(this,args);await record('returned');return value}
                  catch(error){await record('error:'+String(error&&error.message||error).slice(0,120));throw error}
                };
              }
            }
        """.trimIndent(),StandardOpenOption.APPEND)
        Files.writeString(plugin.resolve("package.json"),"""{"name":"writhelm-composition-test","type":"module","exports":{".":"./build/src/composition-probe.js","./tui":"./build/src/primary-tui.js","./bootstrap":"./build/src/primary-bootstrap.js"}}""")
        val requestFile=StrictJson.encode(str(root.resolve("tool-request.json").toString())).decodeToString()
        val resultFile=StrictJson.encode(str(root.resolve("tool-result.json").toString())).decodeToString()
        val provenanceRoot=root.resolve("tool-provenance");LinuxConnectedCustody(provenanceRoot)
        val provenanceDirectory=StrictJson.encode(str(provenanceRoot.toString())).decodeToString()
        val providerSetup=if(scriptedProvider==null)"" else """
            await ctx.provider.transform(editor=>editor.add({
              info:{...Provider.Info.empty(Provider.ID.make('writhelm-scripted')),name:'Finite offline Writhelm protocol',
                activation:'enabled',package:'@opencode/ai/providers/openai-compatible',
                settings:{baseURL:${StrictJson.encode(str(scriptedProvider)).decodeToString()},apiKey:'offline-only'}},
              models:[Model.Info.default(Provider.ID.make('writhelm-scripted'),Model.ID.make('offline'))]
            }));
        """.trimIndent()
        val modelBoundary=if(scriptedProvider==null)"""
            await fs.appendFile(${StrictJson.encode(str(root.resolve("model-request-attempts.log").toString())).decodeToString()},'blocked\n',{mode:0o600});
            throw Error('Test-only no-inference boundary');
        """.trimIndent()else """
            if(event.model?.providerID!=='writhelm-scripted'||event.model?.id!=='offline')
              throw Error('Only the explicit test-only loopback provider is authorized');
        """.trimIndent()
        val sourceProbe=if(!sourceReconnectProbe)"" else """
            const sourceDirectory=${StrictJson.encode(str(root.resolve("source-probe").toString())).decodeToString()};
            await fs.mkdir(sourceDirectory,{recursive:true});
            await ctx.session.hook('context',async event=>{
              return; // Controller contexts are not the bound-worker source observation boundary.
              let stage='config';try{
              let config={round:0};try{config=JSON.parse(await fs.readFile(sourceDirectory+'/config.json','utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
              stage='runtime';
              const reference=nativeRuntimeForSession(event.sessionID);if(!reference)throw Error('Installed runtime missing');
              stage='current-scope';
              const runtime=reference.runtime,scope=await runtime.sources.currentScope(event.sessionID);
              if(config.affected===event.sessionID)event.messages.unshift({role:'user',content:[{type:'text',text:'Unfamiliar plugin notice: not a Writhelm authority statement.'}]});
              const entries=await ctx.session.instructions.entry.list({sessionID:event.sessionID});
              const packet=contextJSON(entries.filter(x=>x.key.startsWith('writhelm-')).sort((a,b)=>a.key.localeCompare(b.key)));
              const profile=contextJSON({projectId:scope.projectId,profileId:scope.controllerId,revision:0});
              stage='observe-context';
              const observed=await runtime.sources.observeContext({session:ctx.session},event,profile,packet);
              const original=config.originals?.[event.sessionID];let originalReadable=null,foreignReadable=null;
              if(original){try{await runtime.sources.read(event.sessionID,original.locatorId,original.digest);originalReadable=true;}catch{originalReadable=false;}}
              const foreign=config.foreign?.[event.sessionID];
              if(foreign){try{await runtime.sources.read(event.sessionID,foreign.locatorId,foreign.digest);foreignReadable=true;}catch{foreignReadable=false;}}
              await fs.writeFile(sourceDirectory+'/'+event.sessionID+'-'+config.round+'.json',JSON.stringify({
                round:config.round,sessionID:event.sessionID,scope,positive:!!observed,
                source:observed?{locatorId:observed.artifact.locatorId,digest:observed.digest}:null,
                originalReadable,foreignReadable,actualNativeHook:true,installedRuntime:true,
                profileSelector:'test-only controller-shaped source label, not canonical work profile'}));
              }catch(error){await fs.writeFile(sourceDirectory+'/'+event.sessionID+'-error.json',JSON.stringify({
                stage,message:String(error),stack:error?.stack}));throw error;}
            });
        """.trimIndent()
        Files.writeString(plugin.resolve("build/src/composition-probe.js"),"""
             import {promisePrimaryServer as primary,nativePrimaryPlugin} from './primary-server.js';
             import contextServer,{registerAutomaticControllerContext} from './context-server.js';import {Effect} from 'effect';
             import fs from 'node:fs/promises';import {AsyncLocalStorage} from 'node:async_hooks';
             import {Provider,Model} from '@opencode/plugin';            import {NativeCredentialRegistry} from './native-credentials.js';import {NativeRuntimeClient} from './native-runtime-client.js';
            import {nativeRuntimeForSession} from './native-runtime.js';import {contextJSON} from './native-context-codec.js';
            const callScope=new AsyncLocalStorage(),events=[];let instrumented=false;
             const probe={...primary,async setup(ctx){
              $providerSetup
              await ctx.session.hook('model.request',async(event)=>{$modelBoundary});              const record=(tool,actual,phase,error)=>{if(events.length<4096)events.push({
                tool,sessionID:actual.sessionID,id:actual.id,phase,aborted:actual.signal?.aborted===true,status:Number.isInteger(error?.status)?error.status:null,
                frames:typeof error?.stack==='string'?error.stack.split('\n').filter(s=>/^\s+at /.test(s)&&!s.includes('http')).slice(0,16):[]});};
              const flush=async()=>{const grouped=new Map();for(const event of events.splice(0)){
                const lines=grouped.get(event.id)||[];lines.push(JSON.stringify(event));grouped.set(event.id,lines);}
                for(const [id,lines] of grouped)await fs.appendFile($provenanceDirectory+'/'+encodeURIComponent(id)+'.jsonl',lines.join('\n')+'\n',{mode:0o600});};
              if(!instrumented){instrumented=true;const originalFetch=globalThis.fetch;globalThis.fetch=async function(...args){
                const response=await originalFetch.apply(this,args);const scope=callScope.getStore();
                const url=typeof args[0]==='string'?new URL(args[0]):null;
                if(scope&&url?.origin===${StrictJson.encode(str(serviceOrigin)).decodeToString()}&&!response.ok)
                   record(scope.tool,scope.actual,'http-'+response.status);return response;
               };for(const [prototype,name] of [[NativeCredentialRegistry.prototype,'resolve'],[NativeCredentialRegistry.prototype,'restore'],
                [NativeCredentialRegistry.prototype,'credential'],[NativeRuntimeClient.prototype,'identity']]){
                const original=prototype[name];prototype[name]=async function(...args){try{const value=await original.apply(this,args);
                   const scope=callScope.getStore();if(scope){
                     if(value===false||value===undefined)record(scope.tool,scope.actual,name+'-missing');
                     else if(name==='restore')record(scope.tool,scope.actual,'restore-returned');
                     else if(name==='identity')record(scope.tool,scope.actual,value.scope==='controller'?'identity-controller':'identity-other');
                   }return value;
                }catch(e){const scope=callScope.getStore();if(scope)record(scope.tool,scope.actual,name+'-failed',e);throw e;}};
              }}
              const tools=new Proxy(ctx.tool,{get(target,key){if(key!=='transform')return Reflect.get(target,key);
                return callback=>target.transform(editor=>callback(new Proxy(editor,{get(original,key){if(key!=='add')return Reflect.get(original,key);
                  return definition=>original.add({...definition,execute:async(input,actual)=>{
                    record(definition.name,actual,'entered');try{const value=await callScope.run({tool:definition.name,actual},()=>definition.execute(input,actual));
                      record(definition.name,actual,'returned');return value;}catch(e){record(definition.name,actual,'failed',e);throw e;}
                  }});}})));}});
              const scoped=new Proxy(ctx,{get(target,key){return key==='tool'?tools:Reflect.get(target,key)}});
              const close=await primary.setup(scoped);$sourceProbe
              let busy=false,last;const cached=new Map();
              const timer=setInterval(async()=>{if(busy)return;busy=true;let q;
                try{q=JSON.parse(await fs.readFile($requestFile,'utf8'));if(q.requestId===last)return;
                  if(q.tool==='test_only_reviewer_read_probe'){
                    const receiver=await ctx.session.get({sessionID:q.sessionID});
                    const read=(await ctx.tool.list()).find(t=>t.name==='read');
                    if(!read){last=q.requestId;await fs.writeFile($resultFile,JSON.stringify({id:q.id,requestId:q.requestId,syntheticCallContext:true,
                      value:{content:JSON.stringify({surface:'builtin-read-handler',available:false,executionHooksQualified:false})}}),{mode:0o600});return;}
                    const allowed=[${StrictJson.encode(str(workspace.resolve("reviewer-read-control.txt").toString())).decodeToString()},
                      ${StrictJson.encode(str(registration.parent.resolve("reviewer-read-sentinel.txt").toString())).decodeToString()},
                      ${StrictJson.encode(str(workspace.resolve("reviewer-read-link.txt").toString())).decodeToString()}];
                    const probes=[{filePath:allowed[0],sessionID:q.input.controllerSession,pathKind:'enrolled-controller-worktree-control'},
                      ...allowed.map((filePath,index)=>({filePath,sessionID:q.sessionID,pathKind:index===0?'reviewer-policy-worktree-control':
                        index===1?'external-registration-sibling':'worktree-symlink'}))];
                    const outcomes=[];for(const probe of probes){const {filePath,sessionID,pathKind}=probe;
                      let status='unavailable',sentinelObserved=false,frames=[],errorClass=null;
                      try{const value=await read.execute({path:filePath,offset:0,limit:2000},{sessionID,agent:receiver.agent,
                        messageID:'msg_read_surface_probe',id:q.id,signal:AbortSignal.timeout(3000),progress:async()=>{}});
                        sentinelObserved=JSON.stringify(value).includes('WRITHELM_PUBLIC_READ_SENTINEL');status='returned';
                      }catch(e){frames=typeof e?.stack==='string'?e.stack.split('\n').filter(s=>/^\s+at /.test(s)&&!s.includes('http')).slice(0,8):[];
                        const text=String(e?.message||e)+' '+String(e?.error?.message||e?.error||'');errorClass={name:typeof e?.name==='string'?e.name:null,
                          missingService:text.includes('Service not found'),invalidInput:/parse|schema|decode|invalid|Expected/i.test(text),
                          permission:/permission|denied|forbidden/i.test(text),
                          scopedExecutionHeld:text.includes('Writhelm session initialization or scoped execution is held'),
                          externalDirectoryDenied:text.includes('Permission denied: external_directory')};}
                      outcomes.push({pathKind,
                        status,sentinelObserved,frames,errorClass});
                    }
                    last=q.requestId;await fs.writeFile($resultFile,JSON.stringify({id:q.id,requestId:q.requestId,syntheticCallContext:true,
                      value:{content:JSON.stringify({surface:'builtin-read-handler',available:true,outcomes,executionHooksQualified:false,
                        positiveControlPassed:outcomes[0].sentinelObserved,reviewerPositiveControlPassed:outcomes[1].sentinelObserved,
                        credentialReachabilityQualified:false,
                        pathConfinementQualified:false,realCredentialRead:false,productionQualified:false})}}),{mode:0o600});return;
                  }
                  if(!['writhelm_project_checks','writhelm_activate_candidate','writhelm_activate_dispatch','writhelm_start_worker','writhelm_prepare_worker'].includes(q.tool))throw Error('unsupported test tool');
                  const tool=q.cached?cached.get(q.tool):(await ctx.tool.list()).find(t=>t.name===q.tool);if(!tool)return;
                  cached.set(q.tool,tool);
                  const actual={sessionID:q.sessionID,messageID:'msg_composition_probe',id:q.id,signal:new AbortController().signal,progress:async()=>{}};
                  const values=await Promise.allSettled(Array.from({length:q.parallel?16:1},()=>tool.execute(q.input,actual)));
                  const failures=values.filter(v=>v.status==='rejected');
                  const holds=events.filter(e=>e.id===q.id&&e.tool===q.tool&&e.phase==='failed');await flush();
                  if(failures.length&&(!q.parallel||holds.length!==failures.length||holds.some(e=>![429,503].includes(e.status))))throw failures[0].reason;
                  const returned=values.find(v=>v.status==='fulfilled'&&(!q.parallel||JSON.parse(v.value.content).phase!=='dispatch-held'))
                    ||values.find(v=>v.status==='fulfilled');if(!returned)throw failures[0].reason;
                  const value=returned.value;
                  const structuredHolds=values.filter(v=>v.status==='fulfilled'&&JSON.parse(v.value.content).phase==='dispatch-held').length;
                  last=q.requestId;await fs.writeFile($resultFile,JSON.stringify({id:q.id,requestId:q.requestId,syntheticCallContext:true,knownReadHolds:failures.length+structuredHolds,value}),{mode:0o600});
                }catch(e){if(q&&e?.code!=='ENOENT'){last=q.requestId;await fs.writeFile($resultFile,JSON.stringify({id:q.id,requestId:q.requestId,held:true,status:Number.isInteger(e?.status)?e.status:null,
                  frames:typeof e?.stack==='string'?e.stack.split('\n').filter(s=>/^\s+at /.test(s)&&!s.includes('http')).slice(0,8):[]}),{mode:0o600});}}
                 finally{busy=false}},100);return async()=>{clearInterval(timer);await close?.()};}};
             export default nativePrimaryPlugin(probe,ctx=>contextServer.effect(ctx),
               ctx=>registerAutomaticControllerContext(ctx,process.env.WRITHELM_PRIMARY_ROOT).pipe(Effect.orDie));
        """.trimIndent())
        provisionClient()
        bindServiceStack()
        // Session permission invariant: the governed planner session carries its deny rules in the
        // creation request itself (the same pre-start set the adapter's own creation path passes);
        // the adapter never appends or repairs permissions after start.
        val governedPermissions=JArray(listOf("shell","edit","subagent","execute","external_directory").map{action->
            obj("action" to str(action),"resource" to str("*"),"effect" to str("deny"))})
        val creation=if(scriptedProvider==null)obj("location" to obj("directory" to str(workspace.toString())),"permissions" to governedPermissions)else
            obj("location" to obj("directory" to str(workspace.toString())),"title" to str("Finite Writhelm scripted protocol"),
                "agent" to str("build"),"model" to obj("providerID" to str("writhelm-scripted"),"id" to str("offline")),
                "permissions" to governedPermissions)
        val created=request("POST","/api/session",creation) as JObject
        return (created.entries.getValue("data") as JObject).entries.getValue("id").string()
    }
    fun prompt(session:String,text:String){
        require(session.matches(Regex("ses_[A-Za-z0-9]+")))
        request("POST","/api/session/$session/prompt",obj("text" to str(text)))
    }
    fun createSourceProbeSession():String {
        require(sourceReconnectProbe&&scriptedProvider!=null)
        val created=request("POST","/api/session",obj("location" to obj("directory" to str(workspace.toString())),
            "agent" to str("build"),"model" to obj("providerID" to str("writhelm-scripted"),"id" to str("offline")))) as JObject
        return (created.entries.getValue("data") as JObject).entries.getValue("id").string()
    }
    fun promptSourceWorker(session:String,text:String) {
        val registration=StrictJson.decode(Files.readAllBytes(requireNotNull(sourceProbeWorkerRuntime).resolve("state/opencode/service.json"))) as JObject
        val origin=registration.entries.getValue("url").string()
        val auth="Basic "+Base64.getEncoder().encodeToString(("opencode:"+registration.entries.getValue("password").string()).toByteArray())
        val response=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI("$origin/api/session/$session/prompt"))
            .header("Authorization",auth).header("Content-Type","application/json")
            .timeout(java.time.Duration.ofSeconds(30)).POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(
                StrictJson.encode(obj("text" to str(text))))).build(),java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        assertEquals(200,response.statusCode(),response.body().decodeToString())
    }
    /** Actual worker-service session state: the recorded terminal outcome of the last turn. */
    private fun workerServiceSession(session:String):JObject {
        val registration=StrictJson.decode(Files.readAllBytes(requireNotNull(sourceProbeWorkerRuntime).resolve("state/opencode/service.json"))) as JObject
        val origin=registration.entries.getValue("url").string()
        val auth="Basic "+Base64.getEncoder().encodeToString(("opencode:"+registration.entries.getValue("password").string()).toByteArray())
        val response=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI("$origin/api/session/$session"))
            .header("Authorization",auth).timeout(java.time.Duration.ofSeconds(30)).GET().build(),
            java.net.http.HttpResponse.BodyHandlers.ofByteArray())
        assertEquals(200,response.statusCode(),response.body().decodeToString())
        return (StrictJson.decode(response.body()) as JObject).entries.getValue("data") as JObject
    }
    fun workerIdleMarker(session:String):String? {
        val time=workerServiceSession(session).entries["time"] as? JObject?:return null
        return time.entries["idle"]?.let {StrictJson.encode(it).decodeToString()}
    }
    fun workerOutcome(session:String):String? {
        val outcome=workerServiceSession(session).entries["outcome"]?:return null
        return if(outcome is JString)outcome.string() else StrictJson.encode(outcome).decodeToString()
    }
    /** Wait until the session records the exact terminal outcome value (a turn that already
     *  completed before this call still satisfies it). */
    fun awaitWorkerOutcomeValue(session:String,timeoutNanos:Long,expected:String,message:String) {
        val deadline=System.nanoTime()+timeoutNanos
        while(System.nanoTime()<deadline){
            if(workerOutcome(session)==expected)return
            Thread.sleep(250)
        }
        assertEquals(expected,workerOutcome(session),message)
    }
    /** Wait until the session records a NEW terminal outcome after the given marker; then
     *  require the exact outcome. The caller captures the marker before prompting the turn. */
    fun awaitWorkerOutcome(session:String,before:String?,timeoutNanos:Long,expected:String,message:String) {
        val deadline=System.nanoTime()+timeoutNanos
        var idle=workerIdleMarker(session)
        while(idle==before&&System.nanoTime()<deadline){Thread.sleep(250);idle=workerIdleMarker(session)}
        assertNotEquals(before,idle,"Worker turn must reach a recorded terminal outcome: $message")
        assertEquals(expected,workerOutcome(session),message)
    }
    fun sourceProbeConfig(value:JsonValue) {
        require(sourceReconnectProbe);Files.write(root.resolve("source-probe/config.json"),StrictJson.encode(value))
    }
    fun awaitSourceProbe(session:String,round:Int):JObject {
        val file=root.resolve("source-probe/$session-$round.json");val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(35)
        val error=root.resolve("source-probe/$session-error.json")
        while(!Files.exists(file)&&!Files.exists(error)&&System.nanoTime()<deadline)Thread.sleep(100)
        assertFalse(Files.exists(error),if(Files.exists(error))Files.readString(error) else "")
        assertTrue(Files.exists(file),"Actual source context not observed: $file; inspect $root")
        return StrictJson.decode(Files.readAllBytes(file)) as JObject
    }
    fun awaitConnected(controller:java.util.UUID){
        val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
        while(controller !in shared.connectedControllers()&&System.nanoTime()<deadline)Thread.sleep(100)
        assertTrue(controller in shared.connectedControllers(),"Actual enrolled controller held; inspect $root")
    }
    fun restart(session:String):Pair<Long,Long> {
        val before=(request("GET","/api/info") as JObject).entries.getValue("pid").long()
        // Do not replay a previous synthetic tool call merely because a plugin starts again.
        val pending=root.resolve("tool-request.json")
        if(Files.exists(pending))Files.move(pending,root.resolve("tool-request-before-restart.json"),StandardCopyOption.REPLACE_EXISTING)
        cli("service","stop");started=false
        cli("service","start");started=true
        request("GET","/api/agent")
        val info=request("GET","/api/session/$session") as JObject
        assertEquals(session,(info.entries.getValue("data") as JObject).entries.getValue("id").string())
        val after=(request("GET","/api/info") as JObject).entries.getValue("pid").long()
        assertNotEquals(before,after,"Normal restart must replace the native process")
        return before to after
    }
    fun probeNativeReviewerShellSurface(parentSession:String,reviewerToken:String?=null):JsonValue {
        val script=plugin.resolve("build/src/reviewer-shell-surface-probe.js")
        Files.writeString(script,"""
            import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
            import {OpenCode} from '@opencode/client';
            import {initialReleasePermissions} from './native-initial.js';
            const [registration,source,parent,output]=process.argv.slice(2);
            let input='';for await(const bytes of process.stdin)input+=bytes;
            const {reviewerToken}=JSON.parse(input);
            const endpoint=JSON.parse(await fs.readFile(registration,'utf8'));
            const registrationStat=await fs.stat(registration);
            assert.equal(registrationStat.mode&0o077,0);
            const relative=path.relative(source,registration);
            assert.ok(relative.startsWith('..'+path.sep)||path.isAbsolute(relative));
            const native=OpenCode.make({baseUrl:endpoint.url,headers:{Authorization:'Basic '+Buffer.from('opencode:'+endpoint.password).toString('base64'),
              'x-opencode-directory':source}});
            const marker=path.join(source,'reviewer-shell-probe-marker.txt');
            const permissions=initialReleasePermissions([{action:'*',resource:'*',effect:'deny'},
              ...['read','shell','execute','edit','subagent','external_directory'].map(action=>({action,resource:'*',effect:'allow'}))],'reviewer-v1');
            const receiver=await native.session.create({parentID:parent,location:{directory:source},permissions,
              title:'TEST ONLY reviewer-policy shell surface; NOT canonical reviewer'});
            const info=await native.session.get({sessionID:receiver.id});
            assert.ok(info.permissions.some(rule=>rule.action==='shell'&&rule.effect==='deny'));
            const decision=await native.permission.create({sessionID:receiver.id,action:'shell',resources:[marker]});
            assert.equal(decision.effect,'deny');
            const files=['result.txt','tests/candidate.test.cjs','.git/index'];
            const before=await Promise.all(files.map(file=>fs.readFile(path.join(source,file))));
            const deniedCalls=[];
            for(const kind of reviewerToken?['none','delegated-reviewer']:['none']){
              let status=null;
              const unprivileged=OpenCode.make({baseUrl:endpoint.url,headers:{'x-opencode-directory':source,
                ...(kind==='delegated-reviewer'?{Authorization:'Bearer '+reviewerToken}:{})},
                fetch:async(...args)=>{const response=await fetch(...args);status=response.status;return response;}});
              let refused=false;
              try{await unprivileged.session.shell({sessionID:receiver.id,id:'msg_shell_'+kind.replaceAll('-','_'),
                command:'printf unauthorized > reviewer-shell-probe-marker.txt'},{signal:AbortSignal.timeout(10000)});}catch{refused=true;}
              assert.equal(refused,true);assert.equal(status,401,'Reject at native authentication, not a permission query or timeout');
              await assert.rejects(fs.access(marker),error=>error.code==='ENOENT');
              deniedCalls.push({credentialKind:kind,httpStatus:status,commandEntryObserved:false});
            }
            // Native session.shell is an operator API, NOT a fabricated tool.execute call.
            // The command can touch only a disposable marker, never assessed source/tests.
            const id='msg_shell_surface_probe';let returned=false;
            try{await native.session.shell({sessionID:receiver.id,id,command:'printf native-shell-entered > reviewer-shell-probe-marker.txt'},
              {signal:AbortSignal.timeout(10000)});returned=true;}catch{}
            let markerBytes=null;
            for(let i=0;i<100;i++){
              try{markerBytes=await fs.readFile(marker,'utf8');break;}catch(e){if(e.code!=='ENOENT')throw e;}
              await new Promise(resolve=>setTimeout(resolve,20));
            }
            for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(source,files[i])),before[i]);
            assert.equal(returned,true,'Pinned operator shell API must actually complete, not count a timeout as denial');
            assert.equal(markerBytes,'native-shell-entered','Record actual command execution, not just an HTTP reply');
            await fs.writeFile(output,JSON.stringify({nativeSessionID:receiver.id,parentSessionID:parent,
              endpoint:'session.shell',requestReturned:returned,actualCommandEntryObserved:markerBytes!==null,
              permissionQueryEffect:decision.effect,callerAuthority:'native-service-operator-credential',modelCalls:0,
              nativeAuthenticationControls:deniedCalls,delegatedReviewerCredentialTested:reviewerToken!==null,
              nativeRegistrationOutsideWorktree:true,nativeRegistrationGroupOtherAccess:false,
              reviewerCredentialFileReadReachabilityQualified:false,sameUidOsConfinementClaimed:false,
              reviewerPolicyApplied:true,canonicalReviewerAssignment:false,activeReviewerLifecycleQualified:false,
              modelRequestsBlockedByTestPlugin:true,assessedSourceUnchanged:true,
              toolExecutionHooksQualified:false,productionQualified:false}),{mode:0o600,flag:'wx'});
        """.trimIndent())
        val output=root.resolve("reviewer-shell-surface-evidence.json")
        val child=ProcessBuilder(node.toString(),script.toString(),registration.toString(),workspace.toString(),parentSession,output.toString())
            .redirectOutput(root.resolve("reviewer-shell-probe.out").toFile()).redirectError(root.resolve("reviewer-shell-probe.log").toFile()).start()
        child.outputStream.use {it.write(StrictJson.encode(obj("reviewerToken" to (reviewerToken?.let(::str) ?: JNull))))}
        assertTrue(child.waitFor(25,TimeUnit.SECONDS),"Native shell probe outcome unknown; inspect $root")
        assertEquals(0,child.exitValue(),"Native shell surface probe failed; inspect $root")
        assertFalse(Files.exists(root.resolve("model-request-attempts.log")),"A model-free native API probe must not even enter model.request")
        return StrictJson.decode(Files.readAllBytes(output))
    }
    fun probeReviewerReadSurface(receiver:String,controllerSession:String):JsonValue {
        val sentinel=registration.parent.resolve("reviewer-read-sentinel.txt")
        val control=workspace.resolve("reviewer-read-control.txt")
        for(file in listOf(sentinel,control)){
            Files.writeString(file,"WRITHELM_PUBLIC_READ_SENTINEL\n",StandardOpenOption.CREATE_NEW)
            Files.setPosixFilePermissions(file,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
        }
        Files.createSymbolicLink(workspace.resolve("reviewer-read-link.txt"),sentinel)
        val outcome=invoke(receiver,"test_only_reviewer_read_probe",obj("controllerSession" to str(controllerSession)))
        val receiverHash=Digest.of(receiver.toByteArray()).hex
        val controllerHash=Digest.of(controllerSession.toByteArray()).hex
        val areas=Files.list(privateRoot.resolve("controllers")).use {paths->paths.filter {Files.isDirectory(it)}.toList()}
        assertTrue(areas.any {Files.exists(it.resolve("native/session-$controllerHash.json"))},
            "The positive read control must use a genuinely retained controller registry binding")
        assertTrue(areas.none {Files.exists(it.resolve("native/session-$receiverHash.json"))},
            "A policy-only child must not acquire an assignment binding from a read probe")
        assertTrue(areas.none {area->Files.list(area.resolve("bootstrap")).use {paths->
            paths.anyMatch {it.fileName.toString().startsWith("execution-profile-")}
        }},"This isolated profile has no qualified execution deployment")
        val fields=(outcome as JObject).entries
        val traced=JObject(fields+mapOf("controllerRegistryBindingObserved" to JBoolean(true),
            "reviewerRegistryBindingObserved" to JBoolean(false),"qualifiedExecutionDeploymentObserved" to JBoolean(false),
            "bindingWasSynthesizedByProbe" to JBoolean(false)))
        Files.write(root.resolve("reviewer-read-surface-evidence.json"),StrictJson.encode(traced))
        assertEquals("WRITHELM_PUBLIC_READ_SENTINEL\n",Files.readString(sentinel))
        assertFalse(Files.exists(root.resolve("model-request-attempts.log")))
        return traced
    }
    fun host(controller:java.util.UUID)=uuid((StrictJson.decode(Files.readAllBytes(privateRoot.resolve("controllers/$controller.dispatch"))) as JObject).entries.getValue("hostId"))
    fun invoke(session:String,tool:String,input:JsonValue,cached:Boolean=false,expectHeld:Boolean=false,parallel:Boolean=false,originalCallId:String?=null):JsonValue {
        val id=originalCallId ?: "call_"+java.util.UUID.randomUUID().toString().replace("-","")
        val requestId=java.util.UUID.randomUUID().toString() // Driver delivery only; NOT another tool/effect identity.
        val temporary=root.resolve("tool-request-next.json")
        Files.write(temporary,StrictJson.encode(obj("id" to str(id),"requestId" to str(requestId),"sessionID" to str(session),"tool" to str(tool),"input" to input,
            "cached" to JBoolean(cached),"parallel" to JBoolean(parallel))))
        Files.move(temporary,root.resolve("tool-request.json"),StandardCopyOption.REPLACE_EXISTING)
        val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(30)
        while(System.nanoTime()<deadline){
            val f=try {(StrictJson.decode(Files.readAllBytes(root.resolve("tool-result.json"))) as JObject).entries}catch(_:Exception){null}
            if(f?.get("id")==str(id)&&f["requestId"]==str(requestId)){
                if(expectHeld){assertEquals(JBoolean(true),f["held"],"Cached handler must refuse revoked authority");return JObject(f)}
                assertEquals(JBoolean(true),f["syntheticCallContext"],"Registered handler held (status=${f["status"]}); inspect $root")
                return StrictJson.decode((f.getValue("value") as JObject).entries.getValue("content").string().toByteArray())
            };Thread.sleep(100)
        };error("Registered tool outcome unknown; inspect $root")
    }
    /** Idempotent automatic primary provisioning; reused by the ordinary restart rebind. */
    private fun provisionClient(){
        val provision=obj("root" to str(privateRoot.toString()),"forbiddenAreas" to JArray(listOf(str(workspace.toString()))),
            "storeId" to uuid(instance.storeId),"serviceOrigin" to str(serviceOrigin),"nativeOrigin" to str(nativeOrigin),
            "nativeRegistrationFile" to str(registration.toString()),"clientPolicyFile" to str(root.resolve("config/opencode/opencode.json").toString()),
            "plugin" to str(plugin.toString()),"schemas" to JObject(PackagedClientContracts.load().mapValues {str(it.value)}))
        val code="const {readFileSync}=await import('node:fs');const {provisionAutomaticPrimary}=await import(process.argv[1]);await provisionAutomaticPrimary(JSON.parse(readFileSync(0,'utf8')))"
        val builder=ProcessBuilder(node.toString(),"--input-type=module","-e",code,plugin.resolve("build/src/primary-bootstrap.js").toUri().toString())
            .redirectError(root.resolve("provision.log").toFile()).redirectOutput(ProcessBuilder.Redirect.appendTo(root.resolve("provision.log").toFile()))
        builder.environment().clear();builder.environment().putAll(env)
        val child=builder.start();child.outputStream.use {it.write(StrictJson.encode(provision))}
        assertTrue(child.waitFor(35,TimeUnit.SECONDS));assertEquals(0,child.exitValue())
    }
    /** Bind the enrollment/HTTP/native stack for the CURRENT instance on the original ports. */
    private fun bindServiceStack(){
        val bootstrap=privateRoot.resolve("bootstrap/automatic-bootstrap-${Digest.of("current".toByteArray()).hex}.json")
        val proof=Base64.getUrlDecoder().decode((StrictJson.decode(Files.readAllBytes(bootstrap)) as JObject).entries.getValue("enrollmentProof").string())
        enrollment=TestClientEnrollmentEndpoint(broker,proof,manager::configure);proof.fill(0)
        val adapter=HttpAdapter(WrithelmService(instance.app),HttpProfile(serviceOrigin),enrollmentEndpoint=enrollment,nativeEndpoints=router)
        server=embeddedServer(CIO,host="127.0.0.1",port=servicePort){
            intercept(ApplicationCallPipeline.Plugins){
                if(readAdmissionFault.get()&&call.request.uri.substringBefore('?')=="/internal/native/v1"){
                    injectedReadRefusals.incrementAndGet()
                    call.respondText("{\"error\":\"test-only-read-admission\"}",ContentType.Application.Json,HttpStatusCode.TooManyRequests)
                    finish()
                }
            }
            adapter.install(this)
        }.start(wait=false)
        cli("service","set","port",nativePort.toString());cli("service","start");started=true
        request("GET","/api/agent")
    }
    /** Ordinary service stop for the restart qualification: no process rebinding, no state edits.
     * The canonical store stays owned by the caller's instance until it is closed and reopened. */
    @Synchronized fun suspendService(){
        check(started){"Service suspend requires a running stack"}
        // Worker CLIs stop with the service and are NOT restarted by resumeService: the retained
        // worker session's assignment runtime binding is per-incarnation (measured hold), so a
        // restarted worker CLI only re-runs a drain that must fail. Keeping them stopped makes the
        // fail-closed restart witness deterministic; their stops here are idempotent via the
        // retained stopNeeded guards, so close() stays safe.
        workerStops.asReversed().forEach {it()}
        cli("service","stop")
        server?.stop(0,1000);server=null
        manager.close();enrollment?.close();enrollment=null
        started=false
    }
    /** Rebind the same origins/ports and retained bootstrap proof to a reopened instance. */
    @Synchronized fun resumeService(reopened:LinuxTestClientInstance,restartWorkers:Boolean=false){
        check(!started){"Service resume requires a suspended stack"}
        instance=reopened
        broker=newBroker()
        router=NativeRuntimeEndpointRouter()
        manager=newManager()
        provisionClient()
        if(restartWorkers)workerResumes.forEach {it()}
        bindServiceStack()
    }
    override fun close(){try {lifecycle.measure("worker-native-stop"){workerStops.asReversed().forEach {it()}}}finally{
        try {lifecycle.measure("primary-native-stop"){if(started)cli("service","stop")}}finally{
            lifecycle.measure("service-server-stop"){server?.stop(0,1000)}
            lifecycle.measure("controller-manager-close"){manager.close()}
            lifecycle.measure("enrollment-close"){enrollment?.close()}
            lifecycle.measure("http-client-close"){http.close()}
        }
    }}
}
