// SPDX-License-Identifier: AGPL-3.0-only
// H1-TUI-PARITY-IPC-SPLIT-001: shared contracts + presentation-core + bridge + TUI composition
// must load in a host that does not provide @opencode/plugin/gui (CLI 2.2.5 module policy).
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { fileURLToPath } from "node:url"

const srcUrl = (name: string) => new URL(`../src/${name}`, import.meta.url).href

// Real, exported SDK GUI module locations resolved (never executed) in the parent test file.
// Note: package.json exports `./gui/*` as null, so only explicit subpaths like `./gui/main` are
// exported; `./gui/main` and `./core.js` both load fine without the policy hook (non-vacuous targets).
const guiIndexUrl = import.meta.resolve("@opencode/plugin/gui")
const guiMainFileUrl = import.meta.resolve("@opencode/plugin/gui/main")
const guiCoreFileUrl = new URL("./core.js", guiIndexUrl).href
const effectUrl = import.meta.resolve("effect")

const commonParams = {
  contractsUrl: srcUrl("contracts.js"),
  bridgeUrl: srcUrl("bridge.js"),
  presentationCoreUrl: srcUrl("presentation-core.js"),
  tuiPresentationUrl: srcUrl("tui-presentation.js"),
  effectUrl,
}

const guiFilePathPattern = String.raw`p.includes("/@opencode/plugin/gui/") || p.endsWith("/@opencode/plugin/gui") || p.includes("/@opencode/plugin/dist/gui/") || p.endsWith("/@opencode/plugin/dist/gui")`

// Registered via --import data:text/javascript,... in a child Node process. Runs in Node's loader
// hooks thread (pure register(), no parentPort needed). Blocks bare @opencode/plugin/gui and
// @opencode/plugin/gui/* specifiers, direct file:// URLs into the GUI SDK, and resolved file:// URLs.
const hookModuleSource = `
export async function resolve(specifier, context, nextResolve) {
  const marker = " is not provided by OpenCode; test host policy";
  if (specifier === "@opencode/plugin/gui" || specifier.startsWith("@opencode/plugin/gui/")) {
    throw new Error(specifier + marker);
  }
  if (specifier.startsWith("file://")) {
    const p = decodeURIComponent(new URL(specifier).pathname);
    if (${guiFilePathPattern}) {
      throw new Error(specifier + marker);
    }
  }
  const next = await nextResolve(specifier, context);
  if (next && typeof next.url === "string" && next.url.startsWith("file://")) {
    const p = decodeURIComponent(new URL(next.url).pathname);
    if (${guiFilePathPattern}) {
      throw new Error(specifier + marker);
    }
  }
  return next;
}
`

const loaderPreloadSource = `import { register } from "node:module"; register("data:text/javascript," + encodeURIComponent(${JSON.stringify(hookModuleSource)}));`
const loaderPreloadArg = "data:text/javascript," + encodeURIComponent(loaderPreloadSource)

const runChild = (script: string, withPolicyHook: boolean) => {
  const args = ["--conditions=browser", "--no-warnings"]
  if (withPolicyHook) args.push("--import", loaderPreloadArg)
  args.push("--input-type=module", "-e", script)
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
    maxBuffer: 32 * 1024 * 1024,
  })
  assert.equal(result.error, undefined, "child spawn error/timeout: " + String(result.error))
  assert.equal(result.signal, null, "child killed by signal " + String(result.signal) + ": " + result.stderr)
  assert.equal(result.status, 0, "child exited with " + String(result.status) + "\nstdout:\n" + result.stdout + "\nstderr:\n" + result.stderr)
  return result.stdout
}

test("shared contracts, bridge and TUI presentation load when @opencode/plugin/gui is blocked by host policy", () => {
  // Non-vacuity of the blocked targets themselves: the files behind subpath and file:// controls exist.
  assert.ok(statSync(fileURLToPath(guiMainFileUrl)).isFile(), "gui/main target exists on disk")
  assert.ok(statSync(fileURLToPath(guiCoreFileUrl)).isFile(), "gui/core.js target exists on disk")

  const params = {
    ...commonParams,
    guiCoreFileUrl,
  }
  const script = `
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
const P = ${JSON.stringify(params)};
const marker = "is not provided by OpenCode; test host policy";

const expectBlocked = async (label, specOrUrl) => {
  let error;
  try {
    await import(specOrUrl);
  } catch (e) {
    error = e;
  }
  if (error === undefined) throw new Error("vacuous host-policy control: " + label + " loaded");
  assert.ok(String(error && error.message).includes(marker),
    "expected test host-policy marker for " + label + ", got: " + String(error && error.message));
  return String(error.message);
};

// Negative controls BEFORE loading anything from the shared graph.
const bareMarker = await expectBlocked("@opencode/plugin/gui", "@opencode/plugin/gui");
const subpathMarker = await expectBlocked("@opencode/plugin/gui/main", "@opencode/plugin/gui/main");
const subpathJsMarker = await expectBlocked("@opencode/plugin/gui/core.js", "@opencode/plugin/gui/core.js");
assert.ok(statSync(fileURLToPath(P.guiCoreFileUrl)).size > 0, "file:// target is a non-empty real module");
const fileUrlMarker = await expectBlocked("direct file:// into @opencode/plugin/gui core.js", P.guiCoreFileUrl);

// All four consumer/core modules must import cleanly under the blocking host policy.
const c = await import(P.contractsUrl);
const b = await import(P.bridgeUrl);
const core = await import(P.presentationCoreUrl);
const tui = await import(P.tuiPresentationUrl);
assert.equal(typeof c.Bridge, "object");
assert.equal(typeof b.bridgeMain, "function");
assert.equal(typeof core.createPresentationCore, "function");
assert.equal(typeof tui.registerTuiPresentation, "function");

const expectedIds = {
  Review: "writhelm-opencode.review",
  ImportPresentation: "writhelm-opencode.import",
  ApprovalPresentation: "writhelm-opencode.approval-presentation",
  PlannerIncident: "writhelm-opencode.planner-incident",
  ReviewDrafts: "writhelm-opencode.review-drafts",
  OwnerOrderPresentation: "writhelm-opencode.owner-order",
  PlannerRegistrationIpc: "writhelm-opencode.planner-registration",
  PlannerServiceIpc: "writhelm-opencode.planner-service",
  Bridge: "writhelm-opencode.bridge",
};
const names = Object.keys(expectedIds);
assert.equal(names.length, 9);
for (const name of names) {
  const token = c[name];
  assert.ok(token !== null && typeof token === "object", name + " is an object");
  assert.equal(token.kind, "ipc", name + ".kind");
  assert.equal(typeof token.id, "string", name + ".id is string");
  assert.ok(token.id.startsWith("writhelm-opencode."), name + ".id prefix");
  assert.equal(token.id, expectedIds[name], name + " exact id");
  assert.equal(typeof token.spec, "object", name + ".spec is object");
  assert.ok(token.spec !== null, name + ".spec non-null");
  assert.equal(token.spec.id, token.id, name + " spec.id === token.id");
  assert.equal(typeof token.spec.methods, "object", name + ".spec.methods is object");
  assert.ok(token.spec.methods !== null && Object.keys(token.spec.methods).length > 0, name + " non-empty methods");
}

// Bridge bus surface: Bridge.spec.methods carries the single envelope method "call" (contracts.ts:166-167),
// while domain method names live in the BridgeMethods table (contracts.ts:173-194) read by bridge.ts.
assert.ok(c.Bridge.spec.methods.call !== null && typeof c.Bridge.spec.methods.call === "object");
assert.ok(c.Bridge.spec.methods.call.input && c.Bridge.spec.methods.call.output, "Bridge.call input/output schemas present");
for (const method of ["review.status", "review.open", "review.answer", "import.view", "planner-registration.register"]) {
  assert.notEqual(c.BridgeMethods[method], undefined, "BridgeMethods has real method " + method);
}
const bridgeMethodCount = Object.keys(c.BridgeMethods).length;
assert.ok(bridgeMethodCount >= 30, "BridgeMethods table populated");

// Live effect codecs: valid decode, invalid field refusal, closed excess-field refusal, envelope check.
const { Schema } = await import(P.effectUrl);
const session = { key: "sidecar\\nses_ipc", id: "ses_ipc", server: "sidecar", directory: "/synthetic/dir", projectRoot: "/synthetic/dir" };
const statusInput = { session };
const decodedStatus = Schema.decodeUnknownSync(c.Inputs.status)(statusInput);
assert.deepEqual(decodedStatus, statusInput);
assert.throws(() => Schema.decodeUnknownSync(c.Inputs.status)({ session: { ...session, key: 123 } }));
assert.throws(() => Schema.decodeUnknownSync(c.Inputs.status)({ session, unexpected: true }));
assert.deepEqual(Schema.decodeUnknownSync(c.BridgeEnvelope)({ v: 1, method: "review.status", payload: statusInput }).v, 1);
assert.throws(() => Schema.decodeUnknownSync(c.BridgeEnvelope)({ v: 2, method: "review.status", payload: statusInput }));
assert.deepEqual(Schema.decodeUnknownSync(c.Reply)(c.reply("OK")), c.reply("OK"));

// bridge.ts facade round-trip over an in-memory channel: uses Bridge token identity + BridgeMethods rows.
const seen = [];
const facade = b.bridgeMain({ main: (token) => {
  assert.equal(token, c.Bridge, "bridgeMain passes the Bridge token object to ctx.main");
  return { call: async (envelope) => { seen.push(envelope); return c.reply("OK"); } };
} });
const reply = await facade(c.Review).status({ session });
assert.equal(reply.ok, true);
assert.equal(seen.length, 1);
assert.equal(seen[0].v, 1);
assert.equal(seen[0].method, "review.status");
assert.deepEqual(seen[0].payload, statusInput);

// Non-gui @opencode/plugin entry still loads under the policy (only gui is refused).
const rpcMod = await import("@opencode/plugin/rpc");
assert.ok(rpcMod !== null && typeof rpcMod === "object");

process.stdout.write(JSON.stringify({
  ok: true,
  checkedTokens: names.length,
  tokenIds: names.map((name) => c[name].id),
  modules: ["contracts.js", "bridge.js", "presentation-core.js", "tui-presentation.js"],
  controlsBlocked: [bareMarker, subpathMarker, subpathJsMarker, fileUrlMarker].filter((m) => m.includes(marker)).length,
  bridgeMethodCount,
  bridgeRoundTripMethod: seen[0].method,
}) + "\\n");
`

  const stdout = runChild(script, true)
  const lines = stdout.split("\n").map(line => line.trim()).filter(line => line.length > 0)
  assert.ok(lines.length > 0, "child produced non-empty stdout summary (not vacuous exit 0)")
  const summary = JSON.parse(lines[lines.length - 1])
  assert.equal(summary.ok, true)
  assert.equal(summary.checkedTokens, 9)
  assert.equal(summary.tokenIds.length, 9)
  assert.equal(summary.modules.length, 4)
  assert.equal(summary.controlsBlocked, 4)
  assert.equal(summary.bridgeRoundTripMethod, "review.status")
  assert.ok(summary.bridgeMethodCount >= 30)
})

test("local Ipc tokens match Ipc.define value shape and spec identity for all nine contracts", () => {
  const params = {
    contractsUrl: commonParams.contractsUrl,
  }
  const script = `
import assert from "node:assert/strict";
const sdkGui = await import("@opencode/plugin/gui");
const c = await import(${JSON.stringify(params.contractsUrl)});
const names = ["Review", "ImportPresentation", "ApprovalPresentation", "PlannerIncident", "ReviewDrafts",
  "OwnerOrderPresentation", "PlannerRegistrationIpc", "PlannerServiceIpc", "Bridge"];
for (const name of names) {
  const token = c[name];
  const expected = sdkGui.Ipc.define(token.spec);
  assert.deepEqual(token, expected, name + " deep-equal Ipc.define(spec)");
  assert.equal(Object.getPrototypeOf(token), Object.getPrototypeOf(expected), name + " prototype");
  assert.deepEqual(Object.keys(token), Object.keys(expected), name + " key order");
  assert.equal(token.spec, expected.spec, name + " spec reference preserved");
}
process.stdout.write(JSON.stringify({ ok: true, comparedTokens: names.length }) + "\\n");
`
  const stdout = runChild(script, false)
  const lines = stdout.split("\n").map(line => line.trim()).filter(line => line.length > 0)
  assert.ok(lines.length > 0, "child produced non-empty stdout summary")
  const summary = JSON.parse(lines[lines.length - 1])
  assert.deepEqual(summary, { ok: true, comparedTokens: 9 })
})
