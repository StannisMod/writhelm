// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.stream.Collectors

/** One panel endpoint outcome: HTTP status plus a small fixed-code JSON body — never an
 * exception message, never a credential, never a stack. */
internal class PanelReply(val status:Int,val body:ByteArray)

/**
 * Safe allowlisted settings surface (H1-SERVICE-OBSERVABILITY-001, owner-approved 2026-12-24).
 * Edits ONLY the satellite compaction policy in EXISTING OpenCode config copies under the
 * installation root — the installation source `config/opencode/opencode.json` and every
 * `<variant>/config/opencode/opencode.json` — atomically, preserving each file's exact
 * permissions, with one audit line per applied file in `lifecycle/panel-audit.jsonl`.
 * Hot reload only: nothing is started, stopped or restarted by a settings change.
 *
 * FOREVER OUT OF SCOPE: session permissions (the session-permission invariant — permissions are
 * fixed before a session starts and never mutated at runtime), custody/store crash-safety
 * settings, credentials and any recovery action. Fail-closed: a target that fails validation
 * refuses the whole operation instead of being skipped or created; a mid-apply I/O failure is
 * reported as a partial refusal and the audit journal remains the witness of what was applied.
 */
internal object PanelSettings {
    private val ALLOWLIST=setOf("compaction.auto","compaction.background","compaction.buffer","compaction.keep.tokens")
    private const val MAX_CONFIG_BYTES=1024*1024
    private const val MAX_AUDIT_TAIL_BYTES=32*1024
    const val AUDIT_NAME="panel-audit.jsonl"

    private fun reply(status:Int,code:String)=PanelReply(status,StrictJson.encode(obj("code" to str(code))))

    /** Existing config copies only, in a deterministic order; a validated target is a regular
     * owner-only single-link file. Targets are never created and never silently skipped. */
    private fun targetFiles(root:Path):List<Path>{
        val variants=Files.list(root).use {entries->
            entries.filter {Files.isDirectory(it,LinkOption.NOFOLLOW_LINKS)}.collect(Collectors.toList())
        }
        val candidates=mutableListOf(root.resolve("config/opencode/opencode.json"))
        variants.sorted().forEach {variant->candidates.add(variant.resolve("config/opencode/opencode.json"))}
        val targets=candidates.filter {Files.exists(it,LinkOption.NOFOLLOW_LINKS)}.distinct().sorted()
        targets.forEach {file->
            require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) &&
                file.toRealPath()==file.toAbsolutePath().normalize() &&
                Files.size(file)<=MAX_CONFIG_BYTES &&
                (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
                Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
                Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1){
                "Panel settings target failed validation"}
        }
        return targets
    }

    private fun valid(path:String,value:JsonValue):Boolean=when(path){
        "compaction.auto","compaction.background"->value is JBoolean
        "compaction.buffer"->value is JNumber && value.value in 0..1_000_000
        "compaction.keep.tokens"->value is JNumber && value.value in 0..10_000_000
        else->false
    }

    private fun leaf(segments:List<String>,tree:JObject):JsonValue?{
        var current:JsonValue=tree
        for(segment in segments.dropLast(1)){current=(current as? JObject)?.entries?.get(segment) ?: return null}
        return (current as? JObject)?.entries?.get(segments.last())
    }

    /** Immutable rebuild with the leaf replaced; an existing non-object intermediate refuses. */
    private fun withLeaf(tree:JObject,segments:List<String>,value:JsonValue):JObject?{
        val head=segments.first()
        if(segments.size==1)return JObject(tree.entries+(head to value))
        val child=tree.entries[head] as? JObject ?: JObject(emptyMap())
        val updated=withLeaf(child,segments.drop(1),value) ?: return null
        return JObject(tree.entries+(head to updated))
    }

    private fun audit(lifecycle:Path,setting:String,old:JsonValue?,new:JsonValue,file:Path){
        val line=StrictJson.encode(obj("time" to str(UtcStamp.now()),"setting" to str(setting),
            "old" to (old?:JNull),"new" to new,"file" to str(file.toString())))+"\n".toByteArray(Charsets.UTF_8)
        LinuxServiceResourceGuard.withLock(lifecycle){
            FileChannel.open(lifecycle.resolve(AUDIT_NAME),
                setOf(StandardOpenOption.CREATE,StandardOpenOption.WRITE,StandardOpenOption.APPEND),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel->
                channel.write(ByteBuffer.wrap(line));channel.force(true)
            }
        }
    }

    private fun auditTail(audit:Path):List<JsonValue> =try{
        if(!Files.isRegularFile(audit,LinkOption.NOFOLLOW_LINKS))return emptyList()
        FileChannel.open(audit,StandardOpenOption.READ).use {channel->
            val size=channel.size();val start=maxOf(0L,size-MAX_AUDIT_TAIL_BYTES)
            channel.position(start)
            val bytes=ByteArray((size-start).toInt())
            val buffer=ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.read(buffer)
            val lines=String(bytes,Charsets.UTF_8).split('\n')
            val complete=(if(start>0L&&lines.isNotEmpty())lines.drop(1) else lines).filter {it.isNotBlank()}
            complete.takeLast(20).mapNotNull {line->
                try{StrictJson.decode(line.toByteArray(Charsets.UTF_8)) as? JObject}catch(_:Throwable){null}}
        }
    }catch(_:Throwable){emptyList()}

    fun view(root:Path,audit:Path):PanelReply=try{
        val targets=targetFiles(root)
        val views=targets.map {target->
            val tree=StrictJson.decode(Files.readAllBytes(target)) as? JObject
                ?:return reply(503,"SETTING_TARGET_INVALID")
            obj("file" to str(target.toString()),
                "values" to JObject(ALLOWLIST.sorted().associateWith {path->leaf(path.split('.'),tree)?:JNull}))
        }
        PanelReply(200,StrictJson.encode(obj("targets" to JArray(views),"audit" to JArray(auditTail(audit)))))
    }catch(_:Throwable){reply(503,"SETTING_TARGET_INVALID")}

    fun apply(root:Path,lifecycle:Path,request:ByteArray):PanelReply{
        if(request.size>4096)return reply(400,"MALFORMED_BODY")
        val fields=try{(StrictJson.decode(request) as? JObject)?.also {it.fields("path","value")}
            ?:return reply(400,"MALFORMED_BODY")}catch(_:Throwable){return reply(400,"MALFORMED_BODY")}
        val path=try{fields.entries.getValue("path").string()}catch(_:Throwable){return reply(400,"MALFORMED_BODY")}
        if(path.length>128||path!in ALLOWLIST)return reply(400,"SETTING_NOT_ALLOWLISTED")
        val value=fields.entries.getValue("value")
        if(!valid(path,value))return reply(400,"SETTING_VALUE_INVALID")
        val targets=try{targetFiles(root)}catch(_:Throwable){return reply(503,"SETTING_TARGET_INVALID")}
        val segments=path.split('.')
        val applied=mutableListOf<JsonValue>()
        try{
            for(target in targets){
                val tree=StrictJson.decode(Files.readAllBytes(target)) as? JObject
                    ?:return reply(503,"SETTING_TARGET_INVALID")
                val old=leaf(segments,tree)
                val next=withLeaf(tree,segments,value)?:return reply(503,"SETTING_TARGET_INVALID")
                atomicReplace(target,StrictJson.encode(next),
                    Files.getPosixFilePermissions(target,LinkOption.NOFOLLOW_LINKS))
                audit(lifecycle,path,old,value,target)
                applied+=obj("file" to str(target.toString()),"old" to (old?:JNull),"new" to value)
            }
        }catch(_:Throwable){return reply(503,"SETTING_WRITE_FAILED")}
        return PanelReply(200,StrictJson.encode(obj("setting" to str(path),"applied" to JArray(applied))))
    }
}

/**
 * Standing operator surface served by the service's own management HTTP origin
 * (H1-SERVICE-OBSERVABILITY-001): a secret-free static HTML shell at `/panel` plus authenticated
 * data endpoints next to `/control`. The shell carries no credential; data endpoints require the
 * installation capability token (mutations additionally the current `X-Writhelm-Generation`,
 * exactly like the /control endpoints), and no CORS headers are ever emitted, so a cross-origin
 * page can
 * neither observe status nor apply settings. A self-served panel is by owner decision unreachable
 * while the service is dead — the death witness then lives on disk (stale `heartbeat.json`,
 * `service-status.json`, trace, events). A panel failure must not affect the management lifetime
 * or `/control`: every handler is bounded and fail-closed.
 */
internal object ServicePanelSurface {
    private const val CSP="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "+
        "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

    fun attach(server:com.sun.net.httpserver.HttpServer,profile:LinuxAutomaticClientProfile,lifecycle:Path,
        generation:String,origin:String,capability:String,status:()->SupervisorStatus,trace:ServiceTrace){
        val heartbeatFile=lifecycle.resolve(ServiceHeartbeat.FILE_NAME)
        val auditFile=lifecycle.resolve(PanelSettings.AUDIT_NAME)
        val traceFile=profile.root.resolve("private/logs/${ServiceTrace.NAME_PREFIX}")
        fun bearer(e:com.sun.net.httpserver.HttpExchange)=java.security.MessageDigest.isEqual(
            (e.requestHeaders.getFirst("Authorization")?:"").toByteArray(),("Bearer "+capability).toByteArray())
        fun send(e:com.sun.net.httpserver.HttpExchange,code:Int,bytes:ByteArray,type:String="application/json"){
            e.responseHeaders.set("Content-Type",type);e.responseHeaders.set("Cache-Control","no-store")
            e.sendResponseHeaders(code,if(bytes.isEmpty())-1 else bytes.size.toLong())
            if(bytes.isNotEmpty())e.responseBody.use {it.write(bytes)}
        }
        fun statusJson():ByteArray{
            val current=status()
            val heartbeat:JsonValue=try{
                if(Files.isRegularFile(heartbeatFile,LinkOption.NOFOLLOW_LINKS) && Files.size(heartbeatFile)<=4096)
                    JObject((StrictJson.decode(Files.readAllBytes(heartbeatFile)) as JObject)
                        .fields("formatVersion","time","seq","generation","phase","attempt","stage","problem","resourcesPending"))
                else JNull
            }catch(_:Throwable){JNull}
            return StrictJson.encode(obj("formatVersion" to num(1),"time" to str(UtcStamp.now()),
                "generation" to str(generation),"origin" to str(origin),
                "phase" to str(current.phase.name),"attempt" to JNumber(current.attempt),"stage" to str(current.stage),
                "problem" to (current.problem?.let(::str)?:JNull),"resourcesPending" to JBoolean(current.resourcesPending),
                "heartbeat" to heartbeat,"events" to JArray(recentEvents(lifecycle.resolve("events"))),
                "traceTail" to JArray(traceTail(traceFile))))
        }
        server.createContext("/panel"){exchange->exchange.use {e->
            try{
                val path=e.requestURI.path
                trace.debug("panel",path)
                val shell=path=="/panel"||path=="/panel/"
                when{
                    shell&&e.requestMethod=="GET"->{
                        e.responseHeaders.set("Content-Security-Policy",CSP)
                        send(e,200,PANEL_HTML_BYTES,"text/html; charset=utf-8")
                    }
                    shell->e.sendResponseHeaders(405,-1)
                    path=="/panel/status.json"&&e.requestMethod=="GET"->
                        if(bearer(e))send(e,200,statusJson())else e.sendResponseHeaders(403,-1)
                    path=="/panel/status.json"->e.sendResponseHeaders(405,-1)
                    path=="/panel/settings"&&(e.requestMethod=="GET"||e.requestMethod=="POST")->{
                        val mutation=e.requestMethod=="POST"
                        if(!bearer(e)||(mutation&&e.requestHeaders.getFirst("X-Writhelm-Generation")!=generation)){
                            e.sendResponseHeaders(403,-1);return@use
                        }
                        val result=if(!mutation)PanelSettings.view(profile.root,auditFile)
                        else PanelSettings.apply(profile.root,lifecycle,e.requestBody.readNBytes(4097))
                        if(result.status!=200)trace.defect("panel","PANEL_SETTING_REFUSED")
                        else if(mutation)trace.info("panel","settings change applied")
                        send(e,result.status,result.body)
                    }
                    path=="/panel/settings"->e.sendResponseHeaders(405,-1)
                    else->e.sendResponseHeaders(404,-1)
                }
            }catch(_:Throwable){
                try{e.sendResponseHeaders(503,-1)}catch(_:Throwable){}
                trace.defect("panel","PANEL_REFUSED")
            }
        }}
    }

    /** Newest-first bounded view of the retained supervisor state-intent events. */
    private fun recentEvents(events:Path):List<JsonValue> =try{
        if(!Files.isDirectory(events,LinkOption.NOFOLLOW_LINKS))return emptyList()
        val files=Files.list(events).use {entries->
            entries.filter {Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS)}.collect(Collectors.toList())
        }
        files.map {it to Files.getLastModifiedTime(it,LinkOption.NOFOLLOW_LINKS).toInstant()}
            .sortedByDescending {it.second}.take(12)
            .mapNotNull {(file,modified)->
                try{
                    if(Files.size(file)>4096)return@mapNotNull null
                    val record=StrictJson.decode(Files.readAllBytes(file)) as? JObject ?:return@mapNotNull null
                    val state=record.fields("formatVersion","kind","state").getValue("state") as? JObject
                        ?:return@mapNotNull null
                    val fields=state.fields("formatVersion","generation","phase","attempt","stage","problem","resourcesPending")
                    obj("time" to str(UtcStamp.format(modified)),"phase" to fields.getValue("phase"),
                        "attempt" to fields.getValue("attempt"),"stage" to fields.getValue("stage"),
                        "problem" to fields.getValue("problem"),"resourcesPending" to fields.getValue("resourcesPending"))
                }catch(_:Throwable){null}
            }
    }catch(_:Throwable){emptyList()}

    /** Bounded best-effort tail of the installation trace; no credential is ever traced. */
    private fun traceTail(file:Path):List<JString> =try{
        if(!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))return emptyList()
        FileChannel.open(file,StandardOpenOption.READ).use {channel->
            val size=channel.size();val start=maxOf(0L,size-64*1024)
            channel.position(start)
            val bytes=ByteArray((size-start).toInt())
            val buffer=ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.read(buffer)
            val lines=String(bytes,Charsets.UTF_8).split('\n')
            val usable=(if(start>0L&&lines.isNotEmpty())lines.drop(1) else lines).filter {it.isNotBlank()}
            usable.takeLast(48).map {JString(it.take(400))}
        }
    }catch(_:Throwable){emptyList()}

    private val PANEL_HTML_BYTES=PANEL_HTML.toByteArray(Charsets.UTF_8)

    /** Secret-free static shell (Russian operator UI). The 5 s poll and the 3-missed-beats
     * «dead since» rule live here, observer-side; the service never declares itself dead. */
    private const val PANEL_HTML="""<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Writhelm — панель сервиса</title>
<style>
body{font-family:system-ui,sans-serif;margin:1.5rem auto;max-width:58rem;padding:0 1rem;background:#14161a;color:#d7dce3}
h1{font-size:1.25rem}h2{font-size:1rem;margin:.2rem 0 .6rem}
.card{background:#1d2026;border:1px solid #2c313a;border-radius:8px;padding:1rem 1.2rem;margin:.8rem 0}
.dead{background:#3a1518;border-color:#7a2f35}
table{border-collapse:collapse;width:100%;font-size:.88rem}
td,th{text-align:left;padding:.22rem .55rem;border-bottom:1px solid #2c313a;vertical-align:top}
th{color:#9aa4b2;font-weight:600}
pre{white-space:pre-wrap;word-break:break-all;font-size:.76rem;max-height:15rem;overflow:auto;margin:0}
label{display:inline-block;min-width:11rem}
input{background:#14161a;color:#d7dce3;border:1px solid #2c313a;border-radius:4px;padding:.3rem .5rem}
button{background:#2c5d8f;color:#fff;border:0;border-radius:4px;padding:.4rem 1rem;cursor:pointer}
.muted{color:#9aa4b2}.ok{color:#7ee08a}.err{color:#ff7b72}
.phase-READY{color:#7ee08a;font-weight:700}.phase-FAILED{color:#ff7b72;font-weight:700}
.phase-STARTING,.phase-STOPPING{color:#e3b341;font-weight:700}.phase-IDLE,.phase-CLOSED{color:#9aa4b2;font-weight:700}
code{background:#14161a;padding:.05rem .3rem;border-radius:3px}
</style>
</head>
<body>
<h1>Writhelm — панель сервиса управления</h1>
<div class="card">
 <div><label for="token">Capability-токен (из <code>lifecycle/service-owner.json</code>)</label>
 <input type="password" id="token" size="52" autocomplete="off"></div>
 <div style="margin-top:.5rem"><button id="saveToken">Сохранить токен</button> <span class="muted" id="authState"></span></div>
</div>
<div class="card" id="stateCard"><span class="muted">ожидание данных…</span></div>
<div class="card"><h2>Heartbeat</h2><div id="heartbeat">—</div></div>
<div class="card"><h2>Последние события жизненного цикла</h2><div id="events">—</div></div>
<div class="card"><h2>Хвост трассы (<code>private/logs/service-trace.log</code>)</h2><pre id="trace">—</pre></div>
<div class="card">
 <h2>Настройки (safe allowlist: политика компакции спутника)</h2>
 <div id="settings">загрузка…</div>
 <h2 style="margin-top:1rem">Журнал изменений настроек</h2><div id="audit">—</div>
</div>
<script>
"use strict";
var INTERVAL=5000,DEAD_AFTER=3;
var token=localStorage.getItem("writhelm.panelToken")||"",misses=0,deadSince=null,generation=null,settingsValues=null,targetCount=0;
function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?"—":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;"}[c]})}
function fmt(iso){if(!iso)return "—";var d=new Date(iso);return isNaN(d.getTime())?iso:d.toLocaleString("ru-RU")}
function ago(iso){if(!iso)return "—";var d=new Date(iso);if(isNaN(d.getTime()))return "—";return Math.max(0,Math.round((Date.now()-d.getTime())/1000))+" с назад"}
$("token").value=token;
$("saveToken").onclick=function(){token=$("token").value.trim();localStorage.setItem("writhelm.panelToken",token);
 $("authState").textContent="токен сохранён";refresh();loadSettings();};
function headers(extra){var h={"Authorization":"Bearer "+token};if(extra)for(var k in extra)h[k]=extra[k];return h}
async function getJSON(path){var r=await fetch(path,{headers:headers()});
 if(r.status==403)throw {code:403};if(!r.ok)throw {code:r.status};return r.json()}
function renderStatus(s){
 var card=$("stateCard");card.classList.remove("dead");
 card.innerHTML="<table>"+
  "<tr><th>Фаза</th><td><span class=\"phase-"+esc(s.phase)+"\">"+esc(s.phase)+"</span></td></tr>"+
  "<tr><th>Стадия</th><td>"+esc(s.stage)+"</td></tr>"+
  "<tr><th>Попытка</th><td>"+esc(s.attempt)+"</td></tr>"+
  "<tr><th>Проблема</th><td>"+esc(s.problem)+"</td></tr>"+
  "<tr><th>Ресурсы удержаны</th><td>"+esc(s.resourcesPending)+"</td></tr>"+
  "<tr><th>Поколение</th><td>"+esc(s.generation)+"</td></tr>"+
  "<tr><th>Origin</th><td>"+esc(s.origin)+"</td></tr></table>";
 $("heartbeat").innerHTML=s.heartbeat?"seq <b>"+esc(s.heartbeat.seq)+"</b> в "+fmt(s.heartbeat.time)+
  " ("+ago(s.heartbeat.time)+"); интервал 5 с; «мёртв» — после 3 пропусков подряд":"записей нет";
 var rows=(s.events||[]).map(function(e){return "<tr><td>"+fmt(e.time)+"</td><td>"+esc(e.phase)+"</td><td>"+
  esc(e.stage)+"</td><td>"+esc(e.attempt)+"</td><td>"+esc(e.problem)+"</td><td>"+esc(e.resourcesPending)+"</td></tr>"}).join("");
 $("events").innerHTML=rows?"<table><tr><th>Время</th><th>Фаза</th><th>Стадия</th><th>Попытка</th><th>Проблема</th><th>Ресурсы</th></tr>"+rows+"</table>":"событий нет";
 $("trace").textContent=(s.traceTail||[]).join("\n")||"пусто";
}
function renderDead(error){
 var card=$("stateCard");card.classList.add("dead");
 if(error&&error.code==403){card.innerHTML='<span class="err">Токен не принят (403): проверьте capability-токен из lifecycle/service-owner.json.</span>';return}
 if(!deadSince)deadSince=new Date();
 card.innerHTML='<span class="err">СЕРВИС НЕ ОТВЕЧАЕТ — мёртв с '+esc(deadSince.toLocaleString("ru-RU"))+
  ' (нет ответа '+misses+' запросов подряд; правило: 3 пропуска).</span>'+
  '<div class="muted" style="margin-top:.4rem">Панель раздаёт сам сервис, поэтому вместе с ним она недоступна; '+
  'свидетельство смерти остаётся на диске: <code>lifecycle/heartbeat.json</code> (mtime и последняя запись), '+
  '<code>lifecycle/service-status.json</code>, трасса и события.</div>';
}
async function refresh(){
 try{var s=await getJSON("status.json");misses=0;deadSince=null;generation=s.generation;renderStatus(s)}
 catch(e){if(e&&e.code==403){misses=0;deadSince=null;renderDead(e);return}
  misses++;if(misses>=DEAD_AFTER&&!deadSince)deadSince=new Date();renderDead(e)}
}
function settingsForm(){
 var fields=[["compaction.auto","checkbox"],["compaction.background","checkbox"],
  ["compaction.buffer","number"],["compaction.keep.tokens","number"]];
 var html="<table><tr><th>Настройка</th><th>Значение</th></tr>";
 fields.forEach(function(f){
  var v=settingsValues?settingsValues[f[0]]:null;
  html+="<tr><td><code>"+esc(f[0])+"</code></td><td>"+
   (f[1]=="checkbox"?'<input type="checkbox" id="set-'+f[0]+'" '+(v===true?"checked":"")+">"
    :'<input type="number" id="set-'+f[0]+'" value="'+(typeof v=="number"?v:"")+'" min="0" style="width:9rem">')+
   "</td></tr>"});
 html+="</table><div class=\"muted\" style=\"margin:.4rem 0\">Применялся ко всем копиям конфигурации: "+targetCount+
  " (изменение — атомарная запись каждого файла, без перезапусков; горячая перезагрузка спутника).</div>"+
  '<div style="margin-top:.6rem"><button id="applySettings">Применить</button> <span id="settingsMsg" class="muted"></span></div>';
 $("settings").innerHTML=html;
 $("applySettings").onclick=applySettings;
}
async function loadSettings(){
 try{
  var s=await getJSON("settings");
  settingsValues=null;targetCount=(s.targets||[]).length;
  (s.targets||[]).forEach(function(t){if(!settingsValues)settingsValues=t.values});
  settingsForm();
  var rows=(s.audit||[]).slice().reverse().map(function(a){return "<tr><td>"+fmt(a.time)+"</td><td><code>"+
   esc(a.setting)+"</code></td><td>"+JSON.stringify(a.old)+" → "+JSON.stringify(a.new)+"</td><td>"+
   esc(String(a.file||"").split("/").slice(-4).join("/"))+"</td></tr>"}).join("");
  $("audit").innerHTML=rows?"<table><tr><th>Время</th><th>Настройка</th><th>Изменение</th><th>Файл</th></tr>"+
   rows+"</table>":"изменений нет";
 }catch(e){$("settings").innerHTML='<span class="err">Настройки недоступны ('+esc(e&&e.code?e.code:"сеть")+").</span>"}
}
async function applySettings(){
 var msg=$("settingsMsg");msg.className="muted";msg.textContent="применяю…";
 var changes=[];
 [["compaction.auto","checkbox"],["compaction.background","checkbox"],["compaction.buffer","number"],
  ["compaction.keep.tokens","number"]].forEach(function(f){
  var el=$("set-"+f[0]);var v;
  if(f[1]=="checkbox")v=el.checked;else{v=parseInt(el.value,10);if(isNaN(v))return}
  var old=settingsValues?settingsValues[f[0]]:undefined;
  if(old!==undefined&&v===old)return;
  changes.push({path:f[0],value:v})});
 if(!changes.length){msg.textContent="нет изменений";return}
 var failures=[];
 for(var i=0;i<changes.length;i++){
  try{
   var r=await fetch("settings",{method:"POST",
    headers:headers({"X-Writhelm-Generation":generation,"Content-Type":"application/json"}),
    body:JSON.stringify(changes[i])});
   var body=await r.json().catch(function(){return{}});
   if(!r.ok){failures.push(changes[i].path+": "+(body.code||r.status))}
  }catch(e){failures.push(changes[i].path+": сеть")}}
 await loadSettings();
 if(failures.length){msg.className="err";msg.textContent="отказ: "+failures.join("; ")}
 else{msg.className="ok";msg.textContent="применено ("+changes.length+")"}
}
refresh();loadSettings();setInterval(refresh,INTERVAL);
</script>
</body>
</html>
"""
}
