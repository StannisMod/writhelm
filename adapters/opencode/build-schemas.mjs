// Deterministic own-schema code generation: no runtime eval needed in the native renderer's CSP.
import Ajv from "ajv/dist/2020.js"
import standalone from "ajv/dist/standalone/index.js"
import { readFile, mkdir, writeFile, unlink } from "node:fs/promises"
const ajv = new Ajv({ strict: false, allErrors: false, coerceTypes: false, removeAdditional: false, useDefaults: false, code: { source: true, lines: true } })
await mkdir("src/generated", { recursive: true })
for (const name of ["service", "profile"]) {
  const schema = JSON.parse(await readFile(`src/schemas/${name}.json`, "utf8"))
  const raw = standalone(ajv, ajv.compile(schema))
  // H1-GENERATED-VALIDATORS-ESM-001: the opencode hosts (Bun 2.2.5/2.4.2) classify .cjs inside
  // this type:module package as ESM without exports, so a static default import of the old CJS
  // validators failed plugin composition. Emit ESM with the conversion measured in the analysis
  // and corrected by the gate-4 differential: drop the CJS prologue, append the default export,
  // and rewrite the ajv runtime requires as namespace imports with an explicit runtime unwrap.
  // The unwrap is required because the two runtimes disagree on CJS default-import interop
  // (measured): Bun binds `import d from cjs` to exports.default when __esModule is present,
  // while node binds it to the whole module.exports object — so the plain default-import form
  // from the scratch analysis crashes under node with "funcN is not a function" the first time
  // a helper is invoked. ajv 8.17.1 has no exports map; its runtime helpers are CJS functions
  // with exports.default, so `typeof ns.default === "function"` selects the function under Bun
  // and `ns.default.default` under node. Any unconverted CJS fails the generation closed.
  const prologue = /^"use strict";\nmodule\.exports = (\w+);\nmodule\.exports\.default = \1;\n/.exec(raw)
  if (!prologue) throw new Error(`unexpected standalone prologue for ${name}`)
  let code = raw.slice(prologue[0].length)
    .replace(/const (\w+) = require\("ajv\/dist\/runtime\/(\w+)"\)\.default;/g,
      'import * as $1Module from "ajv/dist/runtime/$2.js";\nconst $1 = typeof $1Module.default === "function" ? $1Module.default : $1Module.default.default;')
  if (/\bmodule\.exports\b|\brequire\(/.test(code)) throw new Error(`unconverted CJS remains in ${name}`)
  code = code.replace(/\s*$/, "\n") + `export default ${prologue[1]};\n`
  await writeFile(`src/generated/${name}.js`, "// Generated from the pinned Writhelm schema by Ajv 8.17.1.\n" + code)
  await writeFile(`src/generated/${name}.d.ts`, "// Own generated JSON validator, not a host/SDK declaration.\ndeclare function validate(data: unknown): boolean;\nexport default validate;\n")
  for (const old of [`${name}.cjs`, `${name}.d.cts`]) await unlink(`src/generated/${old}`).catch(e => { if (e.code !== "ENOENT") throw e })
}
