// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.ImportProblem

/** Additive command3 catalogue; import namespace1 is activated by a checked migration edge. */
internal object ImportPublicationCatalog {
    const val ACTIVATE = "activate_imports"
    const val OPEN = "open_import"
    val transitions = setOf("begin_import", "record_source", "replace_source", "reopen_import",
        "record_mapping", "ask_import_question", "resolve_import_question", "inherit_rule",
        "import_historical_task", "record_survey", "record_import_continuation", "record_reconciliation",
        "prepare_cleanup", "observe_cleanup_effect", "finish_cleanup", "finalize_import",
        "freeze_ownership","activate_ownership","decline_import","reopen_declined_import").map { "import_$it" }.toSet()
    val operations = transitions + setOf(ACTIVATE, OPEN)
    val ownerOperations = setOf(ACTIVATE, OPEN, "import_begin_import", "import_resolve_import_question",
        "import_observe_cleanup_effect","import_freeze_ownership","import_activate_ownership",
        "import_decline_import","import_reopen_declined_import")
    val codes = ImportProblem.entries.map { it.name }.toSet()
    fun key(value: JsonValue): RecordKey {
        val f = value.fields("key", "generation", "digest")
        val key = RecordKey("imports", "operations", f.getValue("key"))
        val generation = f.getValue("generation").long()
        integrity(generation >= 0); digest(f.getValue("digest"))
        return key
    }
}
