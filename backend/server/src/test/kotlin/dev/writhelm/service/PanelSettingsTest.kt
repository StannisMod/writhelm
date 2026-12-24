// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.*

private const val SATELLITE_CONFIG="""{"compaction":{"auto":true,"keep":{"tokens":2048},"buffer":1024,"background":true},"experimental":{"order":"native"},"permissions":[{"action":"shell","resource":"*","effect":"deny"}],"plugins":["/opt/plugin"],"policies":{},"providers":{}}"""

/** H1-SERVICE-OBSERVABILITY-001: the safe allowlisted settings surface, without any HTTP. */
@EnabledOnOs(OS.LINUX)
@Timeout(30)
class PanelSettingsTest {
    private fun stand(variantWithoutCompaction:Boolean=false):Path{
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"panel-settings-")
        LinuxConnectedCustody(root)
        val lifecycle=root.resolve("lifecycle")
        Files.createDirectory(lifecycle,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
        fun config(relative:String,withoutCompaction:Boolean){
            val file=root.resolve(relative)
            Files.createDirectories(file.parent,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            val content=if(withoutCompaction)"""{"experimental":{"order":"native"}}""" else SATELLITE_CONFIG
            Files.write(file,content.toByteArray(Charsets.UTF_8))
            Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))
        }
        config("config/opencode/opencode.json",false)
        config("gui-942/config/opencode/opencode.json",variantWithoutCompaction)
        return root
    }
    private fun decode(file:Path)=StrictJson.decode(Files.readAllBytes(file)) as JObject
    private fun code(reply:PanelReply)=(StrictJson.decode(reply.body) as JObject).entries.getValue("code").string()
    private fun apply(root:Path,text:String)=PanelSettings.apply(root,root.resolve("lifecycle"),text.toByteArray(Charsets.UTF_8))

    @Test fun viewListsValidatedTargetsAndEmptyAudit(){
        val root=stand()
        val reply=PanelSettings.view(root,root.resolve("lifecycle/panel-audit.jsonl"))
        assertEquals(200,reply.status)
        val view=StrictJson.decode(reply.body) as JObject
        val targets=view.entries.getValue("targets").list()
        assertEquals(2,targets.size)
        assertEquals(listOf(root.resolve("config/opencode/opencode.json").toString(),
            root.resolve("gui-942/config/opencode/opencode.json").toString()),
            targets.map {(it as JObject).entries.getValue("file").string()})
        val values=(targets.first() as JObject).entries.getValue("values") as JObject
        assertEquals(JBoolean(true),values.entries.getValue("compaction.auto"))
        assertEquals(JBoolean(true),values.entries.getValue("compaction.background"))
        assertEquals(JNumber(1024),values.entries.getValue("compaction.buffer"))
        assertEquals(JNumber(2048),values.entries.getValue("compaction.keep.tokens"))
        assertEquals(0,(view.entries.getValue("audit") as JArray).values.size)
    }

    @Test fun applyEditsEveryCopyAtomicallyWithAuditAndPreservedShape(){
        val root=stand()
        val reply=apply(root,"""{"path":"compaction.background","value":false}""")
        assertEquals(200,reply.status)
        for(relative in listOf("config/opencode/opencode.json","gui-942/config/opencode/opencode.json")){
            val file=root.resolve(relative)
            val tree=decode(file)
            assertEquals(JBoolean(false),(tree.entries.getValue("compaction") as JObject).entries.getValue("background"))
            assertEquals(JBoolean(true),(tree.entries.getValue("compaction") as JObject).entries.getValue("auto"))
            assertEquals(JNumber(1024),(tree.entries.getValue("compaction") as JObject).entries.getValue("buffer"))
            assertEquals("native",((tree.entries.getValue("experimental") as JObject).entries.getValue("order") as JString).value)
            assertEquals(1,(tree.entries.getValue("plugins") as JArray).values.size)
            assertEquals(1,(tree.entries.getValue("permissions") as JArray).values.size)
            assertEquals(0x180,(Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x1ff)
            assertEquals(1,Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS))
        }
        val audit=Files.readAllLines(root.resolve("lifecycle/panel-audit.jsonl")).filter {it.isNotBlank()}
        assertEquals(2,audit.size)
        for(line in audit){
            val entry=StrictJson.decode(line.toByteArray(Charsets.UTF_8)) as JObject
            assertEquals("compaction.background",entry.entries.getValue("setting").string())
            assertEquals(JBoolean(true),entry.entries.getValue("old"))
            assertEquals(JBoolean(false),entry.entries.getValue("new"))
            assertTrue(entry.entries.getValue("file").string().endsWith("opencode.json"))
        }
        val view=PanelSettings.view(root,root.resolve("lifecycle/panel-audit.jsonl"))
        assertEquals(2,(StrictJson.decode(view.body) as JObject).entries.getValue("audit").list().size)
    }

    @Test fun parentlessLeafIsCreatedWithRecordedNullOld(){
        val root=stand(variantWithoutCompaction=true)
        val reply=apply(root,"""{"path":"compaction.background","value":false}""")
        assertEquals(200,reply.status)
        val variant=decode(root.resolve("gui-942/config/opencode/opencode.json"))
        assertEquals(JBoolean(false),(variant.entries.getValue("compaction") as JObject).entries.getValue("background"))
        assertEquals("native",((variant.entries.getValue("experimental") as JObject).entries.getValue("order") as JString).value)
        val variantEntry=Files.readAllLines(root.resolve("lifecycle/panel-audit.jsonl")).filter {it.isNotBlank()}
            .map {StrictJson.decode(it.toByteArray(Charsets.UTF_8)) as JObject}
            .single {it.entries.getValue("file").string().endsWith("gui-942/config/opencode/opencode.json")}
        assertEquals(JNull,variantEntry.entries.getValue("old"))
        assertEquals(JBoolean(false),variantEntry.entries.getValue("new"))
    }

    @Test fun nonAllowlistedAndInvalidValuesRefuseWithoutEffects(){
        val root=stand()
        fun refused(text:String,expected:String){
            val reply=apply(root,text)
            assertEquals(400,reply.status,text)
            assertEquals(expected,code(reply))
        }
        refused("""{"path":"permissions","value":[]}""","SETTING_NOT_ALLOWLISTED")
        refused("""{"path":"plugins","value":[]}""","SETTING_NOT_ALLOWLISTED")
        refused("""{"path":"compaction","value":{}}""","SETTING_NOT_ALLOWLISTED")
        refused("""{"path":"compaction.auto.deep","value":true}""","SETTING_NOT_ALLOWLISTED")
        refused("""{"path":"","value":true}""","SETTING_NOT_ALLOWLISTED")
        refused("""{"path":"compaction.auto","value":"yes"}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.background","value":1}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.buffer","value":-5}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.buffer","value":2000000}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.keep.tokens","value":false}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.keep.tokens","value":10000001}""","SETTING_VALUE_INVALID")
        refused("""{"path":"compaction.auto"}""","MALFORMED_BODY")
        refused("""{"path":"compaction.auto","value":true,"extra":1}""","MALFORMED_BODY")
        refused("""[1,2]""","MALFORMED_BODY")
        refused("""{""]}""","MALFORMED_BODY")
        assertEquals(JBoolean(true),(decode(root.resolve("config/opencode/opencode.json"))
            .entries.getValue("compaction") as JObject).entries.getValue("background"))
        assertFalse(Files.exists(root.resolve("lifecycle/panel-audit.jsonl")))
    }

    @Test fun tamperedTargetRefusesTheWholeOperation(){
        val root=stand()
        val target=root.resolve("gui-942/config/opencode/opencode.json")
        Files.setPosixFilePermissions(target,PosixFilePermissions.fromString("rw-r-----"))
        val reply=apply(root,"""{"path":"compaction.background","value":false}""")
        assertEquals(503,reply.status)
        assertEquals("SETTING_TARGET_INVALID",code(reply))
        for(file in listOf(target,root.resolve("config/opencode/opencode.json")))
            assertEquals(JBoolean(true),(decode(file).entries.getValue("compaction") as JObject).entries.getValue("background"))
        assertEquals(503,PanelSettings.view(root,root.resolve("lifecycle/panel-audit.jsonl")).status)
        assertFalse(Files.exists(root.resolve("lifecycle/panel-audit.jsonl")))
    }
}
