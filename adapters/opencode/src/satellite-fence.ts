// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { Effect } from "effect"
import type { Plugin } from "@opencode/plugin/effect"
import { governedEnrollmentDirectories } from "./governed-directories.js"

/** The desktop app's own managed serve (a satellite) hosts none of the governed runtime: the
 * automatic plugin skips it there so the app's GUI bundle delivery keeps loading. That left
 * ordinary chats created on it inside enrolled governed projects completely unfenced — the
 * app's own new-session command landed in an unrestricted work agent (incident 2026-12-14).
 * This fence gives the satellite the same guarantee the registered native serve already
 * enforces fail-closed: an ordinary chat in an enrolled governed project is held with guidance
 * to the planner chat, never run as a work agent. It reads enrollment custody read-only and
 * registers nothing with the service. Every fallible step degrades to "no fence for this
 * request" instead of failing the chat or the plugin load: breaking this serve's plugin load
 * would break the app's GUI bundle delivery through it. */
const HOLD_INSTRUCTIONS="Эта сессия не является планировщиком Writhelm и не принимает рабочие запросы. "+
"Каталог этого проекта управляется Writhelm: рабочие запросы, планирование и согласования выполняются "+
"только в сессии планировщика Writhelm — нужная вкладка открывается автоматически, также доступна команда "+
"«Новая сессия планировщика · Writhelm». Не создавайте файлы, не запускайте команды и не начинайте работу "+
"по запросу: кратко ответьте, что рабочие запросы принимает сессия планировщика Writhelm."

export function registerSatelliteGovernedFence(ctx:Plugin.Context){
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(root===undefined||!path.isAbsolute(root))return Effect.void
  const governed=()=>Effect.promise(async()=>{
    try{return await governedEnrollmentDirectories(root)}
    catch{process.stderr.write("Writhelm satellite fence: enrollment custody unavailable\n");return new Set<string>()}
  })
  return Effect.gen(function*(){
    yield* ctx.session.hook("context",event=>Effect.gen(function*(){
      const info=yield* ctx.session.get({sessionID:event.sessionID})
        .pipe(Effect.catch(()=>Effect.succeed(undefined)))
      const directory=info?.location?.directory
      if(typeof directory!=="string")return
      if(!(yield* governed()).has(directory))return
      event.system.push({type:"text",text:HOLD_INSTRUCTIONS})
      for(const name of Object.keys(event.tools))delete event.tools[name]
    }))
  })
}
