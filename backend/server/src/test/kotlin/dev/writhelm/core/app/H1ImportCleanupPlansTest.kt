// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth2.*
import dev.writhelm.core.auth.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.*
import dev.writhelm.service.*
import java.nio.ByteBuffer
import java.nio.file.*
import java.util.Base64
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** Real AUTH, real Git publisher/cold audit, real source reads and compiled helper.
 * Test filesystem custody implements durable create-once, not a fake admission
 * callback. This is a synthetic source campaign, not installed-host qualification. */
@org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.LINUX)
class H1ImportCleanupPlansTest {
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private var operation=id(2300)
    private val sourceId=id(2301)
    private val intent=id(2302)
    private val host=id(2303)
    private val owner=ImportActor(id(60),"ses_import_cleanup_h1",0)
    private var binding=hash("trusted synthetic root enrollment")
    private class Custody(private val root:Path):ImportObservationCustody,ImportCleanupPlanCustody,ImportCleanupReceipts {
        private fun path(key:String)=root.resolve(Digest.of(key.toByteArray()).hex)
        private fun retain(key:String,bytes:ByteArray) {
            val target=path(key)
            try { Files.write(target,bytes,StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE,StandardOpenOption.SYNC) }
            catch(_:FileAlreadyExistsException) { check(Files.readAllBytes(target).contentEquals(bytes)) }
        }
        private fun read(key:String):ByteArray?=path(key).let { if(Files.exists(it))Files.readAllBytes(it)else null }
        override fun retain(locatorId:UUID,bytes:ByteArray)=retain("observation:$locatorId",bytes)
        override fun original(locatorId:UUID)=read("observation:$locatorId")
        override fun retainCleanupPlan(key:String,bytes:ByteArray)=retain("plan:$key",bytes)
        override fun cleanupPlanOriginal(key:String)=read("plan:$key")
        fun receipt(intent:UUID,bytes:ByteArray)=retain("receipt:$intent",bytes)
        override fun cleanupReceiptOriginal(intent:UUID)=read("receipt:$intent")
    }
    private class Environment(val source:Path,val recovery:Path,val privateRoot:Path)
    private fun environment():Environment {
        val root=directory()
        return Environment(Files.createTempDirectory(root,"source"),Files.createTempDirectory(root,"recovery"),
            Files.createTempDirectory(root,"custody"))
    }
    private fun options(e:Environment):H1Options {
        val custody=Custody(e.privateRoot)
        val plans=H1ImportCleanupPlans(listOf(LinuxImportCleanupSource(project,owner,host,binding,
            e.source,e.recovery,null)),custody)
        val sources=ReadOnlyImportEvidence(listOf(RegisteredImportSource(project,owner,binding,hash("enrolled"),
            ImportSourceAccess(e.source))),custody)
        return H1Options(H1RuntimeFacts { _,_->error("No ordinary work") },workModelVersion=2,
            importEvidence=CooperativeImportEvidence(sources,plans,custody,custody),importCleanupPlans=plans)
    }
    private var request=2400
    private fun wrapper(op:String,p:JsonValue)=StrictJson.encode(obj("formatVersion" to num(3),
        "requestKey" to uuid(id(request++)),"projectId" to uuid(project),"operation" to str(op),"payload" to p))
    private fun state(app:H1Application)=ImportCodec.decode(StrictJson.encode(
        (app.readImport(ownerToken,project,operation) as JObject).entries.getValue("state"),16*1024*1024))
    private fun send(app:H1Application,p:ImportPayload,token:String=plannerToken) {
        val s=state(app);val key=id(request++)
        val command=ImportCommand(project,operation,key,s.version,s.owner.generation,p)
        val bytes=StrictJson.encode(obj("formatVersion" to num(3),"requestKey" to uuid(key),
            "projectId" to uuid(project),"operation" to str("import_"+ImportCommandCodec.tag(p)),
            "payload" to obj("command" to StrictJson.decode(ImportCommandCodec.encode(command)))))
        success(app.execute(token,bytes))
    }
    private fun success(result:CommandResult) {
        assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(result).receipt.outcome)
    }
    private fun prepare(app:H1Application,e:Environment,alreadyStarted:Boolean=false) {
        if(!alreadyStarted){
        success(app.execute(ownerToken,wrapper(ImportPublicationCatalog.OPEN,obj("importId" to uuid(operation),
            "controllerId" to uuid(owner.controllerId),"sessionId" to str(owner.sessionId),"sourceRootBinding" to digest(binding)))))
        send(app,ImportPayload.Begin(hash("owner exact warning consent")),ownerToken)
        }
        val source=ImportSource(sourceId,"AGENTS.md",ImportSourceKind.AGENT_FILE,"X0\n".toByteArray(),listOf(ImportRange(0,3)))
        Files.write(e.source.resolve(source.path),source.bytes())
        send(app,ImportPayload.Source(source))
        send(app,ImportPayload.Mapping(ImportMapping(source.id,source.digest,source.ranges.single(),listOf(revision(90).x()))))
        send(app,ImportPayload.Survey(ImportSurvey(listOf("all source folders surveyed"),mapOf(source.id to source.digest),emptyMap(),emptyList())))
        send(app,ImportPayload.Reconcile(hash("source target reconciliation")))
        send(app,ImportPayload.PrepareCleanup(mapOf(source.id to intent)))
    }
    private fun plan(app:H1Application,token:String=plannerToken):JsonValue =
        NativeRuntimeEndpoint(app,project,owner.controllerId,host,ByteArray(32){4}).use { endpoint ->
            endpoint.read(token,StrictJson.encode(obj("formatVersion" to num(1),"operation" to str("import-cleanup-plan"),
                "projectId" to uuid(project),"intentId" to uuid(intent)))).value
        }
    private fun helper():Path {
        val output=directory().resolve("cleanup")
        val build=ProcessBuilder("/usr/bin/cc","-std=c11","-O2","-Wall","-Wextra","-Werror","-DWRITHELM_TESTING",
            "-o",output.toString(),Path.of("native/import-cleanup/linux/main.c").toAbsolutePath().toString())
            .redirectErrorStream(true).start()
        val log=build.inputStream.readAllBytes().decodeToString()
        assertEquals(0,build.waitFor(),log)
        return output
    }
    private fun run(helper:Path,request:ByteArray,crash:Boolean=false):Pair<Int,String> {
        val builder=ProcessBuilder(helper.toString(),"--request")
        builder.environment().clear()
        if(crash)builder.environment()["WRITHELM_CLEANUP_TEST_STOP"]="captured"
        val process=builder.start()
        process.outputStream.use { it.write(request) }
        val output=process.inputStream.readAllBytes().decodeToString()
        val error=process.errorStream.readAllBytes().decodeToString()
        assertEquals("",error)
        return process.waitFor() to output
    }
    @Test fun `published plan produces retained native intent and cold recovery without synthetic admission`() {
        val e=environment();val store=directory();val f=JointFixture();val helper=helper()
        lateinit var original:ByteArray
        H1Application.initialize(store,storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),options(e)).use { app ->
            prepare(app,e)
            assertEquals(ImportPhase.CLEANING,state(app).phase)
            assertFails { plan(app,readerToken) }
            assertFails { plan(app,ownerToken) } // project owner is not the native controller
            assertFails { app.nativeImportCleanupPlan(plannerToken,project,owner.controllerId,id(999),intent) }
            val p=plan(app).fields("formatVersion","intentId","requestBase64","fenceBase64")
            original=Base64.getDecoder().decode(p.getValue("requestBase64").string())
            val fence=Base64.getDecoder().decode(p.getValue("fenceBase64").string())
            assertTrue(run(helper,fence).second.contains("\"FENCED\""))
            assertEquals(86,run(helper,original,true).first)
            assertFalse(Files.exists(e.source.resolve("AGENTS.md")))
            val s=state(app)
            send(app,ImportPayload.Checkpoint(ImportProgress(s.version,"recover retained cleanup",emptyList(),emptyList(),
                listOf(intent),emptyList())))
        }
        // New source adapter, custody instance, producer, application and Git cold audit.
        H1Application.open(store,storeId,options(e)).use { app ->
            val p=plan(app).fields("formatVersion","intentId","requestBase64","fenceBase64")
            val recovered=Base64.getDecoder().decode(p.getValue("requestBase64").string())
            assertContentEquals(original,recovered)
            ByteBuffer.wrap(recovered).putInt(8,4)
            val outcome=run(helper,recovered)
            assertEquals(0,outcome.first);assertTrue(outcome.second.contains("\"AFTER\""))
            assertFalse(Files.exists(e.source.resolve("AGENTS.md")))
            Files.writeString(e.source.resolve("AGENTS.md"),"new unrelated source")
            assertTrue(run(helper,original).second.contains("\"AFTER\""))
            assertEquals("new unrelated source",Files.readString(e.source.resolve("AGENTS.md")))
            val s=state(app)
            val verifier=H1ImportCleanupPlans(listOf(LinuxImportCleanupSource(project,owner,host,binding,
                e.source,e.recovery,null)),Custody(e.privateRoot))
            val context=ImportEvidenceContext(storeId,app.inspectAccess(ownerToken).basis,project,operation,owner,binding,
                s.version,intent,"receipt-verification",hash("command"))
            val receipt=StrictJson.decode(outcome.second.toByteArray()) as JObject
            for((field,value) in listOf("status" to "BEFORE","contextDigest" to "0".repeat(64),
                "effectId" to "0".repeat(32),"leaseToken" to "0".repeat(32),"rootInode" to "0")) {
                val forged=StrictJson.encode(JObject(receipt.entries+(field to str(value))))
                assertFailsWith<ImportFault> { verifier.effect(context,s,s.cleanup.getValue(sourceId),forged) }
            }
            Custody(e.privateRoot).receipt(intent,outcome.second.toByteArray())
            val originals=Custody(e.privateRoot)
            val observer=CooperativeImportEvidence(ReadOnlyImportEvidence(listOf(RegisteredImportSource(project,owner,binding,
                hash("enrolled"),ImportSourceAccess(e.source))),originals),verifier,originals,originals)
            val observed=observer.observe(context,s,ImportCommand(project,operation,intent,s.version,owner.generation,
                ImportPayload.ConfirmCleanup(sourceId,Digest.of(outcome.second.toByteArray()))))
            val facts=observed.verify(context,originals.original(observed.locatorId))
            assertEquals(1,facts.effects.size)
            assertNull(facts.fence,"Historical effect receipt is not current writer fencing")
            assertNull(facts.git,"No Git checkpoint may be inferred from file cleanup")
            send(app,ImportPayload.ConfirmCleanup(sourceId,Digest.of(outcome.second.toByteArray())),ownerToken)
            assertNotNull(state(app).cleanup.getValue(sourceId).confirmedEvidence)
            send(app,ImportPayload.FinishCleanup)
            assertEquals(ImportPhase.FINALIZING,state(app).phase)
            // Current revocation must deny even though a retained plan exists.
            val revoke=AuthCommandCodec().encode(AuthCommand(id(2500),project,AuthPayload.RevokeCredential(plannerKey,0)))
            success(app.execute(ownerToken,revoke))
            assertFails { plan(app) }
        }
        H1Application.open(store,storeId,options(e)).use { app ->
            assertEquals(ImportPhase.FINALIZING,state(app).phase)
            assertNotNull(state(app).cleanup.getValue(sourceId).confirmedEvidence)
            assertEquals("new unrelated source",Files.readString(e.source.resolve("AGENTS.md")))
        }
    }
    @Test fun `changed source before initial physical preparation refuses without a native intent`() {
        val e=environment();val f=JointFixture()
        H1Application.initialize(directory(),storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),options(e)).use { app ->
            prepare(app,e)
            Files.writeString(e.source.resolve("AGENTS.md"),"outside change")
            assertEquals(ImportProblem.SOURCE_CHANGED,assertFailsWith<ImportFault> {
                app.nativeImportCleanupPlan(plannerToken,project,owner.controllerId,host,intent)
            }.problem)
            assertNull(Custody(e.privateRoot).cleanupPlanOriginal("intent:$intent"))
            assertEquals("outside change",Files.readString(e.source.resolve("AGENTS.md")))
        }
    }
    @Test fun `missing retained generation original cannot mint a replacement token`() {
        val e=environment();val f=JointFixture()
        H1Application.initialize(directory(),storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),options(e)).use { app ->
            prepare(app,e);plan(app)
            val tokenFile=Files.list(e.privateRoot).use { files ->
                files.filter { Files.readString(it).startsWith("{\"fenceBase64\":") }.findFirst().orElseThrow()
            }
            Files.delete(tokenFile)
            assertEquals(ImportProblem.INCOMPLETE,assertFailsWith<ImportFault> {
                app.nativeImportCleanupPlan(plannerToken,project,owner.controllerId,host,intent)
            }.problem)
            assertFalse(Files.exists(tokenFile))
            assertEquals("X0\n",Files.readString(e.source.resolve("AGENTS.md")))
        }
    }
    @Test fun `packaged installed helper bootstrap and real private transport confirm after native and publisher restart`() =
        packagedJourney(false)
    @Test fun `owned Git checkpoint preserves dirty owner files and publisher replay never creates another commit`() =
        packagedJourney(true)
    @Test fun `frozen handoff survives publisher restart and fences late old native request`() =
        packagedJourney(false,true)
    @Test fun `different controller activates only after shared native journal fence`() =
        packagedJourney(false,true,true)
    @Test fun `pending cleanup remains untouched by handoff then resumes explicitly`() =
        packagedJourney(false,true,false,true)
    @Test fun `new controller explicitly recovers retained old pending intent`() =
        packagedJourney(false,true,true,true)
    @Test fun `native owner surface opens and consents through actual publisher then completes cleanup`() =
        packagedJourney(false,ownerSurface=true)

    private fun packagedJourney(gitProject:Boolean,handoff:Boolean=false,differentController:Boolean=false,
        pending:Boolean=false,ownerSurface:Boolean=false) {
        val node=System.getenv("WRITHELM_NODE")
        val driver=System.getenv("WRITHELM_IMPORT_NATIVE_DRIVER")
        org.junit.jupiter.api.Assumptions.assumeTrue(node!=null && driver!=null,
            "Explicit model-free compiled native driver and Node required")
        val e=environment();val operational=e.privateRoot;val enrollmentRoot=directory();val store=directory()
        fun git(vararg args:String):String {
            val builder=ProcessBuilder(listOf("/usr/bin/git","-c","user.name=Synthetic owner",
                "-c","user.email=owner@invalid","-C",e.source.toString())+args)
                .redirectErrorStream(true)
            builder.environment().clear()
            builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LC_ALL" to "C","GIT_CONFIG_NOSYSTEM" to "1",
                "GIT_CONFIG_GLOBAL" to "/dev/null"))
            val process=builder.start()
            val output=process.inputStream.readAllBytes().decodeToString()
            assertEquals(0,process.waitFor(),output);return output.trim()
        }
        var gitBase:String?=null
        if(gitProject) {
            git("init","-q")
            Files.writeString(e.source.resolve("AGENTS.md"),"X0\n")
            Files.writeString(e.source.resolve("owner-staged.txt"),"original staged file")
            Files.writeString(e.source.resolve("owner-unstaged.txt"),"original unstaged file")
            git("add","--","AGENTS.md","owner-staged.txt","owner-unstaged.txt");git("commit","-qm","Original owner input")
            gitBase=git("rev-parse","HEAD")
            Files.writeString(e.source.resolve("owner-staged.txt"),"owner staged change");git("add","--","owner-staged.txt")
            Files.writeString(e.source.resolve("owner-unstaged.txt"),"owner unstaged change")
            Files.writeString(e.source.resolve("owner-new.txt"),"owner untracked file")
        }
        val deployment=PackagedImportCleanup(directory())
        val shared=directory().resolve("project-resources")
        assertNotNull(deployment.provision(e.source,operational,shared))
        val proof=ByteArray(32){6};val proofText=Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
        val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val nativeOrigin="http://127.0.0.1:$port"
        val control=HttpConnectedNativeControl(nativeOrigin,proof)
        val nativeBinding=LinuxTestClientEnrollment.Controller(e.source,project,owner.controllerId,id(51),
            plannerKey,plannerToken,owner.sessionId)
        var installed=InstalledImportRuntime(enrollmentRoot)
        installed.enroll(nativeBinding,host,operational,control,shared)
        binding=digest((installed.enrollment(project,owner.controllerId,host) as JObject).entries.getValue("rootBinding"))
        var loseNextPublication=false
        var lostPublications=0
        val publication=PublicationDriver { git,h,c ->
            val reply=git.update(h,c)
            if(loseNextPublication) {
                reply.checked();loseNextPublication=false;lostPublications++
                GitReply(1,byteArrayOf(),"synthetic lost successful publication reply".toByteArray())
            }else reply
        }
        fun settings()=H1Options(H1RuntimeFacts { _,_->error("No ordinary/model execution") },
            app=AppOptions(admission=AdmissionPolicy(formatVersion=2),publication=publication),
            importEvidence=installed,importCleanupPlans=installed)
        val f=JointFixture()
        var app=H1Application.initialize(store,storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),settings())
        val server=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),0)
        server.createContext("/internal/native/v1") { exchange ->
            try {
                NativeRuntimeEndpoint(app,project,owner.controllerId,host,proof).use { endpoint ->
                    require(endpoint.accepts(exchange.requestHeaders.getFirst("X-Writhelm-Native-Proof")))
                    val token=exchange.requestHeaders.getFirst("Authorization").removePrefix("Bearer ")
                    val reply=endpoint.read(token,exchange.requestBody.readNBytes(16385))
                    val bytes=reply.bytes(4*1024*1024)
                    exchange.responseHeaders.set("Content-Type","application/json")
                    exchange.sendResponseHeaders(reply.status,bytes.size.toLong());exchange.responseBody.use {it.write(bytes)}
                }
            }catch(_:Exception) { exchange.sendResponseHeaders(403,0);exchange.responseBody.close() }
            finally{exchange.close()}
        }
        for(route in listOf("commands","reads"))server.createContext("/api/v1/$route"){exchange->
            try{
                val token=exchange.requestHeaders.getFirst("Authorization").removePrefix("Bearer ")
                val bytes=exchange.requestBody.readNBytes(2*1024*1024)
                val service=WrithelmService(app)
                val response=if(route=="commands")service.command(token,bytes)else service.read(token,bytes)
                val body=response.bytes(4*1024*1024)
                exchange.sendResponseHeaders(response.status,body.size.toLong());exchange.responseBody.use{it.write(body)}
            }catch(_:Exception){exchange.sendResponseHeaders(403,0);exchange.responseBody.close()}
            finally{exchange.close()}
        }
        server.start()
        val configuration=operational.resolve("driver.json")
        Files.createFile(configuration,java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
            java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")))
        Files.write(configuration,StrictJson.encode(obj("root" to str(operational.toString()),"source" to str(e.source.toString()),
            "serviceOrigin" to str("http://127.0.0.1:${server.address.port}"),"transportOrigin" to str(nativeOrigin),
            "serviceProof" to str(proofText),"transportProof" to str(proofText),"token" to str(plannerToken),
            "storeId" to uuid(storeId),"projectId" to uuid(project),"controllerId" to uuid(owner.controllerId),
            "hostId" to uuid(host),"sessionId" to str(owner.sessionId),"ownerToken" to str(ownerToken))))
        fun start():Process {
            val builder=ProcessBuilder(node,"--conditions=browser",driver,configuration.toString())
                .redirectError(ProcessBuilder.Redirect.appendTo(operational.resolve("driver.log").toFile()))
            builder.environment().clear();builder.environment().putAll(mapOf("LANG" to "C","LC_ALL" to "C"))
            val child=builder.start()
            val reader=java.util.concurrent.Executors.newSingleThreadExecutor { r->Thread(r).also {it.isDaemon=true} }
            try { assertEquals("READY",reader.submit<String?> {child.inputStream.bufferedReader().readLine()}
                .get(15,java.util.concurrent.TimeUnit.SECONDS)) }
            catch(error:Throwable){child.destroyForcibly();throw error}
            finally{reader.shutdownNow()}
            return child
        }
        fun stop(child:Process) {
            child.destroy()
            if(!child.waitFor(10,java.util.concurrent.TimeUnit.SECONDS)) {
                child.destroyForcibly();assertTrue(child.waitFor(5,java.util.concurrent.TimeUnit.SECONDS))
            }
        }
        var child:Process?=null
        try {
            child=start()
            if(ownerSurface){
                val process=ProcessBuilder(node,"--conditions=browser",Path.of(driver).resolveSibling("import-owner-driver.js").toString(),
                    configuration.toString()).redirectErrorStream(true).start()
                val output=process.inputStream.readAllBytes().decodeToString()
                assertEquals(0,process.waitFor(),output)
                val result=StrictJson.decode(output.trim().toByteArray()).fields("role","phase","importId")
                operation=uuid(result.getValue("importId"))
                assertEquals("importer",result.getValue("role").string())
                assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
            }
            prepare(app,e,ownerSurface)
            if(handoff){
                val replacement=if(differentController)ImportActor(id(2991),"ses_replacement_import",1) else owner.copy(generation=1)
                val replacementKey=id(2993)
                if(differentController){
                    success(app.execute(ownerToken,Auth3CommandCodec().encode(Auth3Command(id(2994),project,
                        Auth3Payload.RegisterController(replacement.controllerId,id(2992),replacementKey,
                            CredentialVerifier.digest(storeId,project,id(2992),replacementKey,secret(2993)))))))
                    installed.enroll(LinuxTestClientEnrollment.Controller(e.source,project,replacement.controllerId,id(2992),
                        replacementKey,token(replacementKey),replacement.sessionId),host,operational,control,shared)
                }
                val old=plan(app) as JObject
                val oldRequest=Base64.getDecoder().decode(old.entries.getValue("requestBase64").string())
                if(pending){
                    val binary=helper()
                    assertTrue(run(binary,Base64.getDecoder().decode(old.entries.getValue("fenceBase64").string())).second.contains("FENCED"))
                    assertEquals(86,run(binary,oldRequest,true).first)
                    assertFalse(Files.exists(e.source.resolve("AGENTS.md")))
                }
                val transfer=id(2990)
                send(app,ImportPayload.FreezeOwnership(transfer,replacement,host),ownerToken)
                assertTrue(state(app).ownershipFrozen)
                app.close()
                installed=InstalledImportRuntime(enrollmentRoot)
                app=H1Application.open(store,storeId,settings())
                installed.enroll(nativeBinding,host,operational,control,shared)
                assertTrue(state(app).ownershipFrozen)
                val fenced=if(differentController){
                    val p=app.nativeImportOwnershipPlan(token(replacementKey),project,replacement.controllerId,host,operation,transfer)
                        .fields("formatVersion","importId","transferId","requests")
                    val binary=helper()
                    val request=p.getValue("requests").list().map {Base64.getDecoder().decode(it.string())}
                        .first {run(binary,it).second.contains("\"FENCED\"")}
                    mapOf("status" to str("FENCED"),"evidence" to digest(Digest.of(request)))
                }else control.fenceImportOwnership(operation,transfer).fields("status","evidence")
                assertEquals("FENCED",fenced.getValue("status").string())
                assertEquals(!pending,Files.exists(e.source.resolve("AGENTS.md")))
                val binary=helper()
                assertEquals("STALE",StrictJson.decode(run(binary,oldRequest).second.toByteArray())
                    .fields("formatVersion","profile","status","effectId","leaseToken","contextDigest","rootDevice","rootInode")
                    .getValue("status").string())
                send(app,ImportPayload.ActivateOwnership(transfer,digest(fenced.getValue("evidence"))),ownerToken)
                assertEquals(1,state(app).owner.generation)
                assertFalse(state(app).ownershipFrozen)
                if(differentController){
                    assertEquals(replacement,state(app).owner)
                    assertFails{plan(app)}
                    app.close()
                    installed=InstalledImportRuntime(enrollmentRoot)
                    app=H1Application.open(store,storeId,settings())
                    assertEquals(replacement,state(app).owner)
                    val current=app.nativeImportCleanupPlan(token(replacementKey),project,replacement.controllerId,host,intent)
                    assertNotNull(current)
                    if(pending){
                        val p=current.fields("formatVersion","intentId","requestBase64","fenceBase64")
                        val request=Base64.getDecoder().decode(p.getValue("requestBase64").string())
                        ByteBuffer.wrap(request).putInt(8,4)
                        assertTrue(run(helper(),request).second.contains("\"AFTER\""))
                        assertFalse(Files.exists(e.source.resolve("AGENTS.md")))
                    }
                    return
                }
            }
            val outcome=control.cleanupImport(intent,pending).fields("status","receiptDigest")
            assertEquals("AFTER",outcome.getValue("status").string())
            assertFalse(Files.exists(e.source.resolve("AGENTS.md")))
            stop(child);child=null
            app.close()
            // Cold audit runs before native transport is restarted.
            installed=InstalledImportRuntime(enrollmentRoot)
            app=H1Application.open(store,storeId,settings())
            installed.enroll(nativeBinding,host,operational,control,shared)
            child=start()
            val restored=control.cleanupImportOriginal(intent);assertNotNull(restored)
            Files.writeString(e.source.resolve("AGENTS.md"),"recreated after restart")
            assertEquals("AFTER",control.cleanupImport(intent).fields("status","receiptDigest").getValue("status").string())
            send(app,ImportPayload.ConfirmCleanup(sourceId,Digest.of(restored)),ownerToken)
            send(app,ImportPayload.FinishCleanup)
            assertEquals(ImportPhase.FINALIZING,state(app).phase)
            assertEquals("recreated after restart",Files.readString(e.source.resolve("AGENTS.md")))
            // The user moves their recreated file aside; the system must not
            // include or delete it as another cleanup effect.
            Files.move(e.source.resolve("AGENTS.md"),e.source.parent.resolve("user-recreated-${UUID.randomUUID()}"))
            val checkpoint=control.checkpointImport(operation)
            val checkpointJson=StrictJson.decode(checkpoint) as JObject
            if(gitProject) {
                assertEquals("clean-owned-cleanup-commit",checkpointJson.entries.getValue("kind").string())
                assertEquals(gitBase,git("rev-parse","HEAD^"))
                assertEquals("AGENTS.md",git("diff-tree","--no-commit-id","--name-only","-r","HEAD"))
                assertEquals("owner staged change",git("show",":owner-staged.txt"))
                assertEquals("owner staged change",Files.readString(e.source.resolve("owner-staged.txt")))
                assertEquals("owner unstaged change",Files.readString(e.source.resolve("owner-unstaged.txt")))
                assertEquals("owner untracked file",Files.readString(e.source.resolve("owner-new.txt")))
                val before=git("rev-parse","HEAD")
                assertContentEquals(checkpoint,control.checkpointImport(operation)) // lost native reply
                assertEquals(before,git("rev-parse","HEAD"))
                // Dirty owner content must hold canonical completion, not be
                // discarded or silently folded into the cleanup commit.
                val v=state(app).version;val key=id(request++)
                fun completeBytes(k:UUID)=StrictJson.encode(obj("formatVersion" to num(3),"requestKey" to uuid(k),
                    "projectId" to uuid(project),"operation" to str("import_finalize_import"),"payload" to obj("command" to
                        StrictJson.decode(ImportCommandCodec.encode(ImportCommand(project,operation,k,v,0,ImportPayload.Complete(hash("summary"))))))))
                val refused=assertIs<CommandResult.Settled>(app.execute(plannerToken,completeBytes(key)))
                assertIs<LogicalOutcome.Rejected>(refused.receipt.outcome)
                assertEquals(ImportPhase.FINALIZING,state(app).phase)
                // Explicit test-user action resolves their own dirty work.
                git("add","--","owner-staged.txt","owner-unstaged.txt","owner-new.txt")
                git("commit","-qm","Owner resolves their unrelated changes")
            }else {
                assertEquals("not-a-git-project",checkpointJson.entries.getValue("kind").string())
                assertFalse(Files.exists(e.source.resolve(".git")))
            }
            val completeKey=id(request++);val version=state(app).version
            val complete=StrictJson.encode(obj("formatVersion" to num(3),"requestKey" to uuid(completeKey),
                "projectId" to uuid(project),"operation" to str("import_finalize_import"),"payload" to obj("command" to
                    StrictJson.decode(ImportCommandCodec.encode(ImportCommand(project,operation,completeKey,version,state(app).owner.generation,
                        ImportPayload.Complete(hash("exact import summary"))))))))
            loseNextPublication=true
            val completed=assertIs<CommandResult.Settled>(app.execute(plannerToken,complete))
            assertIs<LogicalOutcome.Success>(completed.receipt.outcome)
            assertTrue(completed.commandReplayed,"Lost successful CAS reply must reconcile its original receipt")
            assertEquals(1,lostPublications)
            assertEquals(ImportPhase.COMPLETED,state(app).phase)
            val head=if(gitProject)git("rev-parse","HEAD")else null
            stop(child);child=null
            app.close()
            installed=InstalledImportRuntime(enrollmentRoot)
            app=H1Application.open(store,storeId,settings())
            assertEquals(ImportPhase.COMPLETED,state(app).phase)
            assertNotNull(state(app).cleanup.getValue(sourceId).confirmedEvidence)
            val replay=assertIs<CommandResult.Settled>(app.execute(plannerToken,complete))
            assertTrue(replay.commandReplayed)
            assertEquals(1,lostPublications)
            if(gitProject)assertEquals(head,git("rev-parse","HEAD"))
        }finally{child?.let(::stop);app.close();control.close();server.stop(0)}
    }
}
