import {mkdtempSync,rmSync} from "node:fs"
import {join} from "node:path"

/** Shared native test-root resolution (H1-FOLLOWUPS-EXECUTION-001, items 3+4).
 *
 * An explicitly provided WRITHELM_NATIVE_TEST_ROOT always wins and is used exactly as
 * given — the canonical runner form stays a fresh protected root the runner controls
 * (H1-TUI-PARITY-IPC-SPLIT-001-v1: fresh /dev/shm root, mode 700, removed by the runner).
 *
 * When the env is unset, each test process self-creates its own fresh root under
 * /dev/shm (mkdtemp, mode 0700) — never /tmp on the zfs disk — and publishes it back
 * into process.env so spawned child test processes share the same root exactly as they
 * would under the runner-provided form. A self-created root is best-effort removed at
 * process exit; a runner-provided root is never touched (the runner owns its cleanup).
 *
 * Linux-only on the self-creation path: an unset env on another platform is an explicit
 * error, never a silent /tmp fallback. */
let cached: string | undefined
let selfCreated = false
export function nativeTestRoot(): string {
  if(cached!==undefined) return cached
  const explicit=process.env.WRITHELM_NATIVE_TEST_ROOT
  if(explicit!==undefined && explicit!=="") {
    cached=explicit
    return cached
  }
  if(process.platform!=="linux")
    throw new Error("WRITHELM_NATIVE_TEST_ROOT is unset and self-created test roots are Linux /dev/shm only; set the env explicitly")
  cached=mkdtempSync(join("/dev/shm","writhelm-native-test-"))
  selfCreated=true
  process.env.WRITHELM_NATIVE_TEST_ROOT=cached
  process.on("exit",() => {
    try{rmSync(cached!,{recursive:true,force:true})}catch{}
  })
  return cached
}
