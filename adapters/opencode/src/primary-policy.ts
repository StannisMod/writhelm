// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"

export const primaryPermissionRules = [
  ...["shell","edit","subagent","execute","external_directory"].map(action=>({action,resource:"*",effect:"deny" as const})),
]
export const primaryPolicyStatements = [
  {action:"tool.use",resource:"*",effect:"deny"},
  {action:"tool.use",resource:"question:*",effect:"allow"},
  {action:"tool.use",resource:"read:*",effect:"allow"},
  {action:"tool.use",resource:"glob:*",effect:"allow"},
  {action:"tool.use",resource:"grep:*",effect:"allow"},
  {action:"tool.use",resource:"writhelm_*:*",effect:"allow"},
]
/** The planner role is a product system prompt, never AGENTS.md or chat prose. It is a compact
 * identity pointer: the full governed planner/importer instructions are still delivered per
 * request by the automatic governor's context hook (primaryInstructions/importerInstructions),
 * which also filters the model-visible tool list. This agent layer gives the role before any
 * hook runs (titles, drafts), pins the deny-set at agent level and marks the chat in the UI. */
export const plannerAgentId = "writhelm-planner"
export const plannerAgentSystem = [
  "You are the Writhelm planner for this exact chat. The owner orders work; you plan and drive it exclusively through the Writhelm tools (writhelm_*), following the governed Writhelm instructions delivered with this chat's context.",
  "Explicit launch, import or acceptance requires a separate owner decision. When a tool reply requires owner selection, tell the owner and wait; never answer as the owner.",
  "Read state through the writhelm_* read/schema/recovery tools; project files through read/glob/grep.",
  "Project files are created by the Writhelm import/worker flow, never by you. Browser, shell, execute and other built-in tools are unavailable in this governed location: do not call them and do not probe for workarounds.",
  "Be concise and answer in the owner's language. The next step is always a writhelm_* tool call or a question to the owner, never a long text plan instead of the tool call.",
].join("\n")
/** Trusted fresh-profile installer content only; the same wx/EEXIST discipline as
 * the policy itself. Existing project configuration is never overwritten. */
export const plannerAgentConfig = {
  name: "Writhelm Planner",
  mode: "primary" as const,
  system: plannerAgentSystem,
  permissions: primaryPermissionRules,
}
/** Required native fallback policy: failure/unload of the server plugin must not restore ordinary
 * shell/edit/subagent access to the primary project. Does not grant service or worker authority. */
export async function requirePrimaryPolicy(workRoot:string):Promise<void>{
  const file=path.join(workRoot,"opencode.json")
  await requirePrimaryPolicyFile(file)
}
/** Automatic test-client profile policy is outside user projects. This validates an explicitly
 * selected protected profile; it never edits or merges a user's project configuration. */
export async function requirePrimaryPolicyFile(file:string):Promise<void>{
  if(await fs.realpath(file)!==file)throw new Error("Primary policy path is not qualified")
  const value=JSON.parse(await fs.readFile(file,"utf8"))
  const policies=value.policies?.slice(-primaryPolicyStatements.length)
  if(!Array.isArray(policies)||policies.length!==primaryPolicyStatements.length||
    policies.some((rule,index)=>!rule||typeof rule!=="object"||Object.keys(rule).length!==3||
      rule.action!==primaryPolicyStatements[index].action||rule.resource!==primaryPolicyStatements[index].resource||
      rule.effect!==primaryPolicyStatements[index].effect))
    throw new Error("Native primary fallback policy missing; refuse GUI-only governance")
}
/** Trusted fresh-profile installer only. Existing project configuration is never overwritten or
 * permissively merged; the owner must review that integration separately. No credentials in repo. */
export async function installFreshPrimaryPolicy(workRoot:string):Promise<void>{
  if(process.platform!=="linux")throw new Error("Primary policy installation adapter is qualified for Linux only")
  const file=path.join(workRoot,"opencode.json")
  try {
    await fs.writeFile(file,JSON.stringify({$schema:"https://opencode.ai/config.json",permissions:primaryPermissionRules,
      policies:primaryPolicyStatements,agent:{[plannerAgentId]:plannerAgentConfig}},null,2)+"\n",{flag:"wx",mode:0o600})
  }catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error}
  await requirePrimaryPolicy(workRoot)
}
