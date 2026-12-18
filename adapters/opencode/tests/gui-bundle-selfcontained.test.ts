// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test"
import assert from "node:assert/strict"
import { isBuiltin } from "node:module"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"

/** E-g-5 (H1-PLANNER-REGISTRATION-001): the desktop entry's self-containment gate. The desktop
 * app's plugin loaders (measured from the 2.4.2 app bundle — see the e-g5 host-loader receipt in
 * the task's .private receipts) run dist/gui-experimental.cjs through Function() with a require
 * that resolves ONLY what the app shares — electron, node builtins, effect, the @opencode SDK
 * modules and solid-js — and THROWS on every other name, in both the main and the window process.
 * The desktop entry therefore needs no runtime node_modules exactly while every require the
 * bundle carries stays in that set: this gate fails the suite the moment a dependency escapes the
 * bake, before any live desktop ever meets the loader's refusal. The SDK's own vite plugin keeps
 * the shared names external and inlines the rest (ajv, fast-deep-equal, lossless-json), so green
 * here is the measured "no runtime node_modules" property of the installation's gui side; the
 * serve entry stays externalized by design and keeps the deps grant. */
const hostProvided = new Set([
  "electron",
  "effect",
  "@opencode/plugin/gui",
  "@opencode/plugin/gui/main",
  "@opencode/plugin/gui/file",
  "@opencode/plugin/gui/review",
  "@opencode/plugin/gui/browser",
  "@opencode/plugin/rpc",
  "@opencode/schema/rpc",
  "@opencode/client",
  "@opencode/client/effect",
  "@opencode/client/solid",
  "solid-js",
  "solid-js/web",
  "solid-js/store",
])
/** Textual require-looking strings inside the bundled ajv's code-generation metadata
 * (`fn.code = 'require("ajv/dist/runtime/ucs2length").default'`) — data, never call sites. */
const deadStringConstants = new Set(["ajv/dist/runtime/ucs2length", "ajv/dist/runtime/equal"])

test("the desktop gui bundle is self-contained: every require it carries is host-provided, electron or a node builtin", async () => {
  const bundlePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "gui-experimental.cjs")
  const code = await readFile(bundlePath, "utf8").catch(() => {
    assert.fail("dist/gui-experimental.cjs is missing: the vite gui build must run before the suite — the desktop entry is a build artifact, not optional")
    return "" as unknown as string
  })
  assert.ok(code.length > 100000, "the gui bundle is unexpectedly small; the desktop entry build is incomplete")
  const names = new Set<string>()
  for (const match of code.matchAll(/require\((['"])([^'"]+)\1\)/g)) names.add(match[2])
  const offenders = [...names].filter(name =>
    !hostProvided.has(name) && !deadStringConstants.has(name) && !isBuiltin(name))
  assert.deepEqual(offenders, [],
    "the desktop app's loaders throw on modules they do not share (measured 2026-12-18, app 2.4.2): bake these dependencies into the bundle or route them through the host contract")
  const deadSeen = [...names].filter(name => deadStringConstants.has(name)).sort()
  assert.deepEqual(deadSeen, [...deadStringConstants].sort(),
    "the dead ajv metadata constants changed: re-check whether the bundle grew a live require call site")
  assert.equal((code.match(/import\(/g) ?? []).length, 0,
    "the app loads the entry as one file with no chunk resolution: no dynamic import may appear")
})
