// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import org.junit.jupiter.api.Test
import kotlin.test.assertFailsWith

class DispatchReferenceAdmissionTest {
    @Test fun dispatchReferencesRequireExplicitModel4AndKeepClosedKeyAndDigestValidation() {
        val schema=obj("\$ref" to str("#/\$defs/work-model2--workRef"))
        val key=obj("projectId" to str("00000000-0000-0000-0000-000000000001"),
            "id" to str("00000000-0000-0000-0000-000000000002"))
        fun ref(family:String="dispatch-materializations",selectedKey:JsonValue=key,hash:String="a".repeat(64))=
            obj("family" to str(family),"key" to selectedKey,"digest" to str(hash))
        WorkProtocol.validateSchema(schema,ref(),4)
        assertFailsWith<CodecFault>{WorkProtocol.validateSchema(schema,ref(),2)}
        assertFailsWith<CodecFault>{WorkProtocol.validateSchema(schema,ref("unknown"),4)}
        assertFailsWith<CodecFault>{WorkProtocol.validateSchema(schema,ref(hash="invalid"),4)}
        assertFailsWith<CodecFault>{WorkProtocol.validateSchema(schema,ref(selectedKey=obj()),4)}
        assertFailsWith<CodecFault>{WorkProtocol.validateSchema(schema,
            JObject(ref().entries+("extra" to str("not allowed"))),4)}
    }
}
