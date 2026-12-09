// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

/** Onboarding hints only: inspect directory metadata/names, never file content.
 * This is not the complete semantic survey required before cleanup. A bounded
 * incomplete scan offers import instead of claiming that no material exists. */
internal data class ImportCandidateHints(val paths:List<String>,val incomplete:Boolean)
internal fun importCandidateHints(access:ImportSourceAccess):ImportCandidateHints {
    val pending=ArrayDeque<String>();pending.add("")
    val hints=ArrayList<String>();var entries=0
    while(pending.isNotEmpty()){
        val directory=pending.removeFirst()
        if(directory.count {it=='/'}>=64)return ImportCandidateHints(hints,true)
        val children=try{access.list(directory)}catch(_:Exception){return ImportCandidateHints(hints,true)}
        for(entry in children){
            if(++entries>4096 || hints.size>=128)return ImportCandidateHints(hints,true)
            if(entry.kind==ImportFileKind.DIRECTORY)pending.add(entry.relativePath)
            if(entry.kind==ImportFileKind.FILE){
                val name=entry.relativePath.substringAfterLast('/').lowercase()
                if(name.endsWith(".md") || name.endsWith(".rst") ||
                    name in setOf(".cursorrules","agents","claude","copilot-instructions"))
                    hints.add(entry.relativePath)
            }
        }
    }
    return ImportCandidateHints(hints,false)
}
