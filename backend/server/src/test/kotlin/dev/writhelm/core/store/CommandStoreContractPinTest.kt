// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import java.nio.file.Path
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/**
 * Independent behavioural pins for PB-02 (store identity, manifest, genesis) and PB-03 (command
 * identity and admission) against the real Git-backed store. Synthetic trusted ports/evaluators
 * only: they never qualify credential verification or auth laws.
 */
class CommandStoreContractPinTest {
    private fun pinPorts()=StorePorts(
        mapOf("auth" to NamespaceValidator(obj("formatVersion" to num(1),"profileVersion" to num(1))) { },
            "policy" to NamespaceValidator(obj("formatVersion" to num(1))) { }),
        { _,_,_,_-> },{ _,_-> })
    private fun pinGenesis()=listOf(
        StoreFile("core/format.json",StrictJson.encode(CoreRecordCodec.header())),
        StoreFile("auth/format.json",StrictJson.encode(obj("formatVersion" to num(1),"profileVersion" to num(1)))),
        StoreFile("policy/format.json",StrictJson.encode(obj("formatVersion" to num(1)))))
    private fun pinAccess()=CommandAccess { _,_-> AuthenticatedActor(id(3),id(4)) }
    private fun pinReject()=CommandEvaluator { _,_,_-> Evaluation(LogicalOutcome.Rejected("core","NOT_FOUND"),emptyList()) }
    private fun pinRevision(n: Int,x: String="X0"): DocumentRevision {
        val text="Scope\n$x\nY0\n"; val a="Scope\n".toByteArray().size; val b="$x\n".toByteArray().size
        return DocumentRevision(RevisionKey(DocumentKey(id(2),id(20)),id(n)),Utf8Content.fromText(text),
            StructureIndex(listOf(ClauseSpan(ClauseId("X"),ByteSpan(a,a+b)),ClauseSpan(ClauseId("Y"),ByteSpan(a+b,text.toByteArray().size))),listOf(ByteSpan(0,a))))
    }
    private fun pinCommand(key: UUID,payload: CommandPayload)=
        StoreCommand.decode(CommandCodec().encode(CoreCommand(key,id(2),payload)))
    /** Test-only direct Git writer on a disposable designated repo; never a qualified service instance. */
    private fun editStore(dir: Path,modify: (NativeGit,MutableMap<String,Pair<String,GitOid>>)->Unit) {
        RuntimeOwner.acquire(dir).use { owner ->
            val git=NativeGit(owner); git.qualify(); git.verifyRepository(); val h=git.head()
            val files=git.call(listOf("ls-tree","-rz","--full-tree",h.hex)).checked().toString(Charsets.US_ASCII).split('\u0000').filter { it.isNotEmpty() }.associate { line ->
                val split=line.split('\t'); split[1] to (split[0].substringBefore(' ') to GitOid("sha1",split[0].substringAfterLast(' ')))
            }.toMutableMap()
            modify(git,files)
            fun tree(prefix: String): GitOid {
                val names=files.keys.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix).substringBefore('/') }.distinct().sorted()
                val bytes=names.joinToString("") { name ->
                    val path=prefix+name; val file=files[path]
                    if(file==null)"040000 tree ${tree("$path/").hex}\t$name\u0000" else "${file.first} blob ${file.second.hex}\t$name\u0000"
                }.toByteArray(Charsets.US_ASCII)
                return git.oid(git.call(listOf("mktree","-z"),bytes).checked())
            }
            git.update(h,git.commit(tree(""),h)).checked()
        }
    }
    private fun readHead(dir: Path): GitOid=RuntimeOwner.acquire(dir).use { owner ->
        val git=NativeGit(owner); git.qualify(); git.verifyRepository(); git.head()
    }

    @Test fun `genesis store manifest is the closed identity registry with no receipts or business paths`() {
        GitCommandStore.initialize(storeTestDirectory("pin-store-"),id(1),pinGenesis(),pinPorts()).use { s ->
            val snapshot=s.read(id(2),ReadAccess { _,_->true }) { it }
            assertEquals(setOf("store.json","core/format.json","auth/format.json","policy/format.json","policy/admission.json","commands/format.json"),snapshot.entries.keys)
            val bytes=snapshot.file("store.json")!!
            val h=StrictJson.decode(bytes).fields("formatVersion","storeId","gitObjectFormat","namespaces")
            assertEquals(1L,h.getValue("formatVersion").long())
            assertEquals(id(1),uuid(h.getValue("storeId")))
            assertEquals("sha1",h.getValue("gitObjectFormat").string())
            val registry=(h.getValue("namespaces") as JObject).entries
            assertEquals(setOf("core","commands","auth","policy"),registry.keys)
            assertContentEquals(StrictJson.encode(obj("formatVersion" to num(1),"modelVersion" to num(1))),StrictJson.encode(registry.getValue("core")))
            assertContentEquals(StrictJson.encode(obj("formatVersion" to num(2))),StrictJson.encode(registry.getValue("commands")))
            assertContentEquals(StrictJson.encode(obj("formatVersion" to num(1),"profileVersion" to num(1))),StrictJson.encode(registry.getValue("auth")))
            assertContentEquals(StrictJson.encode(obj("formatVersion" to num(1))),StrictJson.encode(registry.getValue("policy")))
            assertContentEquals(StrictJson.encode(obj("formatVersion" to num(2))),snapshot.file("commands/format.json")!!)
            assertEquals(1,AdmissionPolicy.decode(snapshot.file("policy/admission.json")!!).formatVersion)
            assertTrue(snapshot.entries.keys.none { it.startsWith("commands/receipts/") })
            assertFalse(bytes.toString(Charsets.UTF_8).contains("core/"))
            assertEquals("sha1",snapshot.oid.algorithm); assertEquals(40,snapshot.oid.hex.length)
            assertFalse(bytes.toString(Charsets.UTF_8).contains(snapshot.oid.hex))
        }
    }

    @Test fun `manifest object format or deployment binding mismatch blocks open without moving the ref`() {
        val dir=storeTestDirectory("pin-store-")
        GitCommandStore.initialize(dir,id(1),pinGenesis(),pinPorts()).use { }
        GitCommandStore.open(dir,id(1),pinPorts()).use { }
        val h0=readHead(dir)
        assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> { GitCommandStore.open(dir,id(999),pinPorts()) }.problem)
        assertEquals(h0,readHead(dir))
        editStore(dir) { git,files ->
            val original=git.readBlob(files.getValue("store.json").second)
            val fields=(StrictJson.decode(original) as JObject).entries
            files["store.json"]="100644" to git.blob(StrictJson.encode(JObject(fields+("gitObjectFormat" to str("sha256")))))
        }
        val h1=readHead(dir)
        assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> { GitCommandStore.open(dir,id(1),pinPorts()) }.problem)
        assertEquals(h1,readHead(dir))
    }

    @Test fun `namespace registry drift blocks the whole store writer as unsupported`() {
        val dir=storeTestDirectory("pin-store-")
        GitCommandStore.initialize(dir,id(1),pinGenesis(),pinPorts()).use { }
        GitCommandStore.open(dir,id(1),pinPorts()).use { }
        editStore(dir) { git,files ->
            val original=git.readBlob(files.getValue("store.json").second)
            val fields=(StrictJson.decode(original) as JObject).entries
            val registry=(fields.getValue("namespaces") as JObject).entries
            files["store.json"]="100644" to git.blob(StrictJson.encode(JObject(fields+("namespaces" to JObject(registry-"policy")))))
        }
        val h=readHead(dir)
        assertEquals(StoreProblem.UNSUPPORTED,assertFailsWith<StoreFault> { GitCommandStore.open(dir,id(1),pinPorts()) }.problem)
        assertEquals(h,readHead(dir))
    }

    @Test fun `same request key different operations settle two independent command identities`() {
        GitCommandStore.initialize(storeTestDirectory("pin-store-"),id(1),pinGenesis(),pinPorts()).use { s ->
            val key=id(50)
            val propose=pinCommand(key,CommandPayload.Propose(pinRevision(100)))
            val revoke=pinCommand(key,CommandPayload.Revoke(id(3)))
            val first=assertIs<CommandResult.Settled>(s.execute(propose,pinAccess(),pinReject()))
            assertFalse(first.commandReplayed); assertNotNull(first.publication)
            assertEquals(CommandIdentity(id(3),id(2),"propose_revision",key).path,first.receipt.path)
            assertEquals(key,first.receipt.identity.requestKey)
            assertEquals("propose_revision",first.receipt.identity.operation)
            val second=assertIs<CommandResult.Settled>(s.execute(revoke,pinAccess(),pinReject()))
            assertFalse(second.commandReplayed)
            assertEquals(CommandIdentity(id(3),id(2),"revoke_access",key).path,second.receipt.path)
            assertNotEquals(first.receipt.path,second.receipt.path)
            val replayPropose=assertIs<CommandResult.Settled>(s.execute(propose,pinAccess(),pinReject()))
            assertTrue(replayPropose.commandReplayed); assertNull(replayPropose.publication)
            assertEquals(first.receipt.validatedAt,replayPropose.receipt.validatedAt)
            assertEquals(first.receipt.fingerprint,replayPropose.receipt.fingerprint)
            val replayRevoke=assertIs<CommandResult.Settled>(s.execute(revoke,pinAccess(),pinReject()))
            assertTrue(replayRevoke.commandReplayed)
            assertEquals("NOT_FOUND",(replayPropose.receipt.outcome as LogicalOutcome.Rejected).code)
            val snapshot=s.read(id(2),ReadAccess { _,_->true }) { it }
            assertEquals(setOf(first.receipt.path,second.receipt.path),snapshot.entries.keys.filter { it.startsWith("commands/receipts/") }.toSet())
            assertEquals(second.publication,snapshot.oid)
        }
    }

    @Test fun `changed payload under the same identity conflicts without any published effect`() {
        GitCommandStore.initialize(storeTestDirectory("pin-store-"),id(1),pinGenesis(),pinPorts()).use { s ->
            val key=id(51)
            val settled=assertIs<CommandResult.Settled>(s.execute(pinCommand(key,CommandPayload.Propose(pinRevision(100))),pinAccess(),pinReject()))
            val head=s.read(id(2),ReadAccess { _,_->true }) { it.oid }
            val receiptBytes=s.read(id(2),ReadAccess { _,_->true }) { it.file(settled.receipt.path)!! }
            assertIs<CommandResult.IdentityConflict>(s.execute(pinCommand(key,CommandPayload.Propose(pinRevision(101,"X1"))),pinAccess(),pinReject()))
            val after=s.read(id(2),ReadAccess { _,_->true }) { it }
            assertEquals(head,after.oid)
            assertEquals(1,after.entries.keys.count { it.startsWith("commands/receipts/") })
            assertContentEquals(receiptBytes,after.file(settled.receipt.path)!!)
        }
    }

    @Test fun `unauthorized or unadmitted commands allocate no receipt and change nothing`() {
        GitCommandStore.initialize(storeTestDirectory("pin-store-"),id(1),pinGenesis(),pinPorts()).use { s ->
            val key=id(52)
            val command=pinCommand(key,CommandPayload.Propose(pinRevision(100)))
            assertIs<CommandResult.Denied>(s.execute(command,CommandAccess { _,_->null },pinReject()))
            val splitWire=StrictJson.encode(obj("formatVersion" to num(1),"requestKey" to uuid(key),"projectId" to uuid(id(2)),"operation" to str("split_section"),"payload" to obj()))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { StoreCommand.decode(splitWire) }.problem)
            val snapshot=s.read(id(2),ReadAccess { _,_->true }) { it }
            assertTrue(snapshot.entries.keys.none { it.startsWith("commands/receipts/") })
            assertIs<CommandResult.Settled>(s.execute(command,pinAccess(),pinReject()))
        }
    }
}
