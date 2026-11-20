// SPDX-License-Identifier: AGPL-3.0-only
// Explicit additive K-PREPARE v1 navigation amendment to the retained structural projection.
// Runtime codec remains authoritative. No private records or upstream schema digest rewriting.
import {readFile,writeFile} from "node:fs/promises"
import {parse,stringify} from "lossless-json"
const file=new URL("../../backend/server/src/main/resources/writhelm/model-work-v1.json",import.meta.url)
const value=parse(await readFile(file,"utf8"))
const families=value.$defs["work-reads-v2--list_work_records"].properties.family.enum
for(const name of ["task-revisions","profiles"])if(!families.includes(name))families.push(name)
value.amendments=[...new Set([...(value.amendments??[]),"K-PREPARE-v1: immutable task/profile navigation"])]
await writeFile(file,stringify(value)+"\n")
