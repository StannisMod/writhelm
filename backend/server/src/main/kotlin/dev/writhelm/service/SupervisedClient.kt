// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import dev.writhelm.core.app.H1Application
import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.store.GitOid
import java.nio.channels.FileChannel
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Linux resource/control adapter. The application may fail; its management server must not. */
internal object LinuxSupervisedClient {
    private fun atomicStatus(file:Path,value:ByteArray)=atomicReplace(file,value)
    private fun environment(root:Path)=mapOf("HOME" to root.resolve("home").toString(),"PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8",
        "XDG_CONFIG_HOME" to root.resolve("config").toString(),"XDG_DATA_HOME" to root.resolve("data").toString(),
        "XDG_STATE_HOME" to root.resolve("state").toString(),"XDG_CACHE_HOME" to root.resolve("cache").toString(),
        "XDG_RUNTIME_DIR" to root.resolve("runtime").toString(),"OPENCODE_DESKTOP_TEST_ROOT" to root.toString(),
        "OPENCODE_DB" to root.resolve("data/opencode/client.db").toString(),"WRITHELM_PRIMARY_ROOT" to root.resolve("private").toString())

    private fun reconcile(profile:LinuxAutomaticClientProfile,children:OwnedServiceChildren,beforeApplication:Boolean,
        fence:()->Unit,trace:ServiceTrace){
        children.stopAndJoin()
        if(beforeApplication &&
            !Files.exists(profile.root.resolve("state/opencode/service.json"),LinkOption.NOFOLLOW_LINKS) &&
            !Files.exists(profile.root.resolve("private/instance/store/data.git"),LinkOption.NOFOLLOW_LINKS))return
        LinuxConnectedCustody(profile.root.resolve("home"))
        LinuxConnectedCustody(profile.root.resolve("logs"))
        if(!profile.controlPlaneOnly){
            // Native's installation-scoped normal stop, including positive completion of our invocation.
            // Neither its PID nor absence of a registration alone establishes completion.
            val builder=ProcessBuilder(profile.cli.toString(),"service","stop").directory(profile.root.resolve("home").toFile())
                .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(profile.root.resolve("logs/native-cli.log").toFile()))
            builder.environment().clear();builder.environment().putAll(environment(profile.root))
            val child=children.retain(builder.start())
            if(!child.waitFor(90,TimeUnit.SECONDS))throw ServicePhaseFault("NATIVE_STOP_COMPLETION_PENDING")
            children.completed(child)
            if(child.exitValue()!=0)throw ServicePhaseFault("NATIVE_STOP_REFUSED")
            if(Files.exists(profile.root.resolve("state/opencode/service.json"),LinkOption.NOFOLLOW_LINKS))
                throw ServicePhaseFault("NATIVE_STOP_NOT_CONFIRMED")
        }
        // A control-plane-only installation (H1-PLANNER-REGISTRATION-001 A5) never started a paired
        // serve, so there is nothing to cli-stop here; the store reconciliation below still runs.
        val store=profile.root.resolve("private/instance/store")
        // RUN-09 (H1-STORE-WITNESS-EXIT-001): an unknown publication keeps the held refusal; a
        // runtime-active witness left by a killed read-only audit or application close is exited
        // below through the trusted fenced read-only reconciliation under this supervisor's
        // continuously held control socket — never by marker edits or generic adoption.
        check(!Files.exists(store.resolve("publication-in-flight"),LinkOption.NOFOLLOW_LINKS)){"Store effects require reconciliation"}
        Files.walk(store.resolve("data.git")).use {files->
            check(files.noneMatch{it.fileName.toString().endsWith(".lock")}){"Git lock requires qualified reconciliation"}
        }
        if(Files.exists(store.resolve("runtime-active"),LinkOption.NOFOLLOW_LINKS))
            reconcileWitness(profile.root.resolve("private"),store,fence,trace)
        // Actual store resource ownership + full published-state audit, not a copied-store result.
        // The original control socket remains exclusively held for this entire recovery.
        // The audit must open the store with the writer's full namespace surface: the
        // application registers the imports namespace (InstalledImportRuntime) and the
        // retained stage-boundary originals root, so a bare SharedH1ControllerFacts()
        // open refuses any real store holding imports records (GitCommandStore
        // validatePhysicalPath -> StoreFault UNSUPPORTED) and the stop/restart
        // reconciliation could never reach CLOSED.
        val auditPrivateRoot=profile.root.resolve("private")
        LinuxTestClientInstance.open(auditPrivateRoot.resolve("instance"),SharedH1ControllerFacts(
            InstalledImportRuntime(auditPrivateRoot.resolve("imports")),auditPrivateRoot.resolve("controllers")).options()).use {}
    }

    /** RUN-09 (H1-STORE-WITNESS-EXIT-001) exit for a leftover runtime-active witness: exact
     * captured head/witness binding, the store's own ownership and full temporal audit, the
     * witness cleared only by the trusted ordinary close after the final fence/head/witness
     * recheck. Any failure retains it. The fence is this supervisor's control socket: bound
     * before the owner marker is published and held for the entire recovery (the reconcile
     * callback awaits the listening latch), with the marker-bytes recheck refusing a foreign
     * generation takeover. This is not a generic legacy-marker recovery: publication-in-flight,
     * git locks or an occupied store lock keep the held refusal, and no mutation is possible
     * while the original witness is held. */
    private fun reconcileWitness(privateRoot:Path,store:Path,fence:()->Unit,trace:ServiceTrace){
        trace.info("recovery","runtime-active witness reconciliation beginning under held control fence")
        val witness=Files.readAllBytes(store.resolve("runtime-active"))
        val head=publishedHead(store.resolve("data.git"))
            ?:throw IllegalStateException("Store effects require reconciliation")
        val descriptor=privateRoot.resolve("instance").resolve(
            "${UUID.nameUUIDFromBytes("writhelm.test-client.instance.v1".toByteArray(Charsets.UTF_8))}.command")
        val fields=StrictJson.decode(LinuxAutomaticClientService.metadata(descriptor))
            .fields("formatVersion","kind","storeId","anchorProjectId","ownerPrincipalId","ownerCredentialId","ownerToken","ownerVerifier")
        check(fields.getValue("formatVersion").long()==1L && fields.getValue("kind").string()=="test-client-instance-v1")
        H1Application.reconcileReadOnlyStartup(store,uuid(fields.getValue("storeId")),
            SharedH1ControllerFacts(InstalledImportRuntime(privateRoot.resolve("imports")),
                privateRoot.resolve("controllers")).options(),head,witness,fence)
        trace.info("recovery","runtime-active witness reconciled; published ref unchanged")
    }

    /** Independent read-only file observation of the published ref, never the store's own
     * command path. This store profile never packs refs (gc.auto=0, maintenance disabled);
     * packed-refs is a fallback, absence is a held refusal. */
    internal fun publishedHead(git:Path):GitOid?{
        val loose=git.resolve("refs/heads/state")
        if(Files.isRegularFile(loose,LinkOption.NOFOLLOW_LINKS)){
            val hex=Files.readString(loose).trim()
            if(hex.matches(Regex("[0-9a-f]{40}")))return GitOid("sha1",hex)
        }
        val packed=git.resolve("packed-refs")
        if(Files.isRegularFile(packed,LinkOption.NOFOLLOW_LINKS)){
            for(line in Files.readAllLines(packed)){
                val match=Regex("^([0-9a-f]{40}) refs/heads/state$").find(line.trim())
                if(match!=null)return GitOid("sha1",match.groupValues[1])
            }
        }
        return null
    }

    fun run(profile:LinuxAutomaticClientProfile,recoverStartup:Boolean,traceDebug:Boolean=false){
        val directory=profile.root.resolve("lifecycle");LinuxConnectedCustody(directory)
        val events=directory.resolve("events");LinuxConnectedCustody(events)
        val owner=directory.resolve("service-owner.json");val ready=directory.resolve("service-ready.json")
        val descriptor=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toRealPath()
        // E-g-4: the bounded installation trace — supervisor transitions, stops and management
        // RPC refusals become visible in private/logs without any unbounded growth.
        val trace=ServiceTrace.open(profile.root,debug=traceDebug)
        check(!Files.exists(ready,LinkOption.NOFOLLOW_LINKS)){"Existing ready service requires its original normal control"}
        val retained=if(recoverStartup)LinuxAutomaticClientService.metadata(owner) else null
        val old=retained?.let {StrictJson.decode(it).fields("formatVersion","origin","capability","generation","profile")}
        if(old!=null)check(old.getValue("formatVersion").long()==2L && old.getValue("profile").string()==descriptor.toString())
        val origin=old?.getValue("origin")?.string()?.let {java.net.URI(HttpProfile(it).origin)}
        if(origin!=null)check(origin.host=="127.0.0.1" && origin.port in 1..65535)
        // In v2 the original owner bound this socket BEFORE publishing its owner record and kept it
        // through startup. Exclusive rebinding is resource takeover, not elapsed-time/PID inference.
        val server=com.sun.net.httpserver.HttpServer.create(
            java.net.InetSocketAddress("127.0.0.1",origin?.port?:0),8)
        val capability=old?.getValue("capability")?.string() ?: java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
            ByteArray(32).also {java.security.SecureRandom().nextBytes(it)})
        val generation=old?.getValue("generation")?.string() ?: UUID.randomUUID().toString()
        check(java.util.Base64.getUrlDecoder().decode(capability).size==32)
        UUID.fromString(generation)
        val bytes=retained ?: StrictJson.encode(obj("formatVersion" to num(2),
            "origin" to str("http://127.0.0.1:${server.address.port}"),"capability" to str(capability),
            "generation" to str(generation),"profile" to str(descriptor.toString())))
        if(retained==null)LinuxAutomaticClientService.retain(owner,bytes)
        else check(LinuxAutomaticClientService.metadata(owner).contentEquals(bytes))
        val children=OwnedServiceChildren()
        val stopped=CountDownLatch(1)
        val listening=CountDownLatch(1)
        val executor=Executors.newFixedThreadPool(4)
        server.executor=executor
        fun statusBytes(status:SupervisorStatus)=StrictJson.encode(obj("formatVersion" to num(1),
            "generation" to str(generation),"phase" to str(status.phase.name),"attempt" to JNumber(status.attempt),
            "stage" to str(status.stage),"problem" to (status.problem?.let(::str)?:JNull),
            "resourcesPending" to JBoolean(status.resourcesPending)))
        val supervisor=ServiceSupervisor<LinuxAutomaticTestClient>(
            {stage->
                check(listening.await(5,TimeUnit.SECONDS)){"Management listener did not start"}
                stage("application-contracts")
                LinuxAutomaticTestClient.start(profile.copy(schemas=PackagedClientContracts.load()),stage,children,
                    events={kind,detail ->trace.info(kind,detail)})
            },
            {previous->
                check(listening.await(5,TimeUnit.SECONDS)){"Management listener did not start"}
                reconcile(profile,children,!previous.resourcesPending ||
                    previous.stage in setOf("application-contracts","profile-validation"),
                    // RUN-09 fence: this JVM bound the control socket before publishing the
                    // owner marker and holds it for the whole recovery; changed marker bytes
                    // mean a foreign writer took the generation and nothing is reconciled.
                    {check(LinuxAutomaticClientService.metadata(owner).contentEquals(bytes))},trace)
            },
            {status->
                trace.transition(status)
                val encoded=statusBytes(status)
                LinuxAutomaticClientService.retain(events.resolve("${UUID.randomUUID()}.json"),StrictJson.encode(
                    obj("formatVersion" to num(1),"kind" to str("supervisor-state-intent"),"state" to StrictJson.decode(encoded))))
                atomicStatus(directory.resolve("service-status.json"),encoded)
                if(status.phase==SupervisorPhase.READY){
                    if(!Files.exists(ready,LinkOption.NOFOLLOW_LINKS))LinuxAutomaticClientService.retain(ready,bytes)
                    else check(LinuxAutomaticClientService.metadata(ready).contentEquals(bytes))
                }else if(Files.exists(ready,LinkOption.NOFOLLOW_LINKS)){
                    check(LinuxAutomaticClientService.metadata(ready).contentEquals(bytes));Files.delete(ready)
                    FileChannel.open(directory,StandardOpenOption.READ).use {it.force(true)}
                }
            },restoredFailure=recoverStartup)
        // H1-SERVICE-OBSERVABILITY-001: observability-only heartbeat. A beat is never a safety or
        // authority proof and never triggers recovery; a broken sink must not kill the management
        // lifetime, and the «dead after 3 missed beats» rule belongs to observers, not the service.
        val heartbeat=ServiceHeartbeat(directory,generation,supervisor::status){code->trace.defect("heartbeat",code)}
        heartbeat.start()
        fun retire(){
            check(supervisor.status().phase==SupervisorPhase.CLOSED)
            check(LinuxAutomaticClientService.metadata(owner).contentEquals(bytes))
            val archive=directory.resolve("closed-$generation.json")
            if(!Files.exists(archive,LinkOption.NOFOLLOW_LINKS))LinuxAutomaticClientService.retain(archive,bytes)
            else check(LinuxAutomaticClientService.metadata(archive).contentEquals(bytes))
            Files.delete(owner)
            FileChannel.open(directory,StandardOpenOption.READ).use {it.force(true)}
        }
        server.createContext("/control/"){exchange->exchange.use {e->
            val authenticated=java.security.MessageDigest.isEqual(
                (e.requestHeaders.getFirst("Authorization")?:"").toByteArray(),("Bearer "+capability).toByteArray()) &&
                e.requestHeaders.getFirst("X-Writhelm-Generation")==generation
            if(!authenticated || e.requestMethod!="POST"){e.sendResponseHeaders(403,-1);return@use}
            trace.debug("control","${e.requestURI} authenticated")
            try{
                val response=when(e.requestURI.toString()){
                    "/control/status" -> statusBytes(supervisor.status())
                    "/control/ready" -> {
                        check(supervisor.status().phase==SupervisorPhase.READY &&
                            LinuxAutomaticClientService.metadata(ready).contentEquals(bytes));bytes
                    }
                    "/control/retry" -> {
                        check(LinuxAutomaticClientService.metadata(owner).contentEquals(bytes))
                        trace.info("control","retry requested");supervisor.start();bytes
                    }
                    "/control/stop" -> {
                        trace.info("stop","control-stop requested")
                        check(supervisor.stop().get(120,TimeUnit.SECONDS).phase==SupervisorPhase.CLOSED)
                        retire();trace.info("stop","retired generation=$generation");bytes
                    }
                    else -> {e.sendResponseHeaders(404,-1);return@use}
                }
                e.sendResponseHeaders(200,response.size.toLong());e.responseBody.write(response)
                if(e.requestURI.toString()=="/control/stop")stopped.countDown()
            }catch(_:Exception){e.sendResponseHeaders(503,-1);trace.defect("control","CONTROL_REFUSED")}
        }}
        // Standing operator surface (H1-SERVICE-OBSERVABILITY-001): secret-free shell at /panel,
        // authenticated data endpoints beside /control. Bounded, fail-closed, never a recovery path.
        ServicePanelSurface.attach(server,profile,directory,generation,
            "http://127.0.0.1:${server.address.port}",capability,supervisor::status,trace)
        val hook=Thread({
            try{
                trace.info("stop","shutdown hook beginning")
                check(supervisor.stop().get(120,TimeUnit.SECONDS).phase==SupervisorPhase.CLOSED)
                if(Files.exists(owner,LinkOption.NOFOLLOW_LINKS))retire()
                trace.info("stop","shutdown hook closed the service")
            }catch(_:Exception){System.err.println("Managed recovery remains pending; original logical witness retained")
                trace.defect("stop","SHUTDOWN_RECOVERY_PENDING")}
        },"writhelm-supervisor-stop")
        Runtime.getRuntime().addShutdownHook(hook)
        trace.info("service","start generation=$generation origin=http://127.0.0.1:${server.address.port} controlPlaneOnly=${profile.controlPlaneOnly} recoverStartup=$recoverStartup")
        supervisor.start()
        server.start()
        listening.countDown() // Management is live before any application/native effect.
        stopped.await()
        heartbeat.close()
        supervisor.close()
        Runtime.getRuntime().removeShutdownHook(hook)
        server.stop(1);executor.shutdown()
        trace.info("service","closed generation=$generation")
    }
}
