// SPDX-License-Identifier: AGPL-3.0-only

/** H1-TUI-PARITY-001 T2 / O1 (owner open point, resolved for T2): the TUI plugin SDK's
 * declaration surface references three optional peer packages (`@opentui/core`,
 * `@opentui/solid`, `@opencode/theme`) that this repository's node_modules deliberately
 * does not install — the shared node_modules is symlinked from the primary checkout and
 * serves other live worktrees, so installing pinned peers there would mutate shared
 * state outside this task's write scope, and a network fetch of unaudited tarballs is
 * not authorized either. These are TYPE-ONLY ambient declarations: they exist so `tsc`
 * can resolve the SDK's `dist/tui/context.d.ts` imports, they emit nothing, and no
 * runtime code of ours ever imports these modules (verified: `dist/tui/context.js` is an
 * empty types-only emit; `plugin.js` is a passthrough; `solid.js` uses solid-js, which
 * IS installed). The shapes below are minimal and pinned to what this entry consumes:
 *
 *   - `JSX.Element` mirrors the real union measured from the locally cached
 *     `@opentui/solid` tarball (0.1.99, `src/types/elements.d.ts` / `jsx-runtime.d.ts`):
 *     `DomNode | ArrayElement | string | number | boolean | null | undefined` — a plain
 *     string is a valid OpenTUI text node, which is how T2 renders banner text without
 *     JSX syntax (this repo's tsconfig has no `--jsx` flag and the GUI build must stay
 *     untouched). T3's JSX panels must revisit this decision: either install the pinned
 *     peers (`@opencode/plugin` 2.2.5's own devDependencies pin `@opentui/core` 0.8.0 /
 *     `@opentui/solid` 0.8.0 / `@opencode/theme` 2.2.5) in an owner-approved isolated
 *     install, or extend these stubs with the full `IntrinsicElements` surface. T2
 *     records the decision and keeps the stubs minimal.
 *   - `CliRenderer`, `KeyEvent`, `MarkdownCodeBlockRenderer`, `Renderable` and
 *     `ResolvedTheme` are opaque here: T2 never touches the renderer handle, markdown
 *     registration, layer targets or the theme, and `KeyEvent` is only passed through
 *     untouched by command handlers. */

declare module "@opentui/core" {
  /** Opaque host renderer handle (SDK `Context.renderer`). */
  export type CliRenderer = object
  /** A terminal key event as the keymap hands it to command runs; passed through untouched. */
  export interface KeyEvent {
    readonly key: string
    readonly [field: string]: unknown
  }
  /** Opaque renderable node (SDK keymap layer targets; unused by this entry). */
  export type Renderable = object
  /** Opaque markdown code-block renderer (SDK `Context.markdown`; unused by this entry). */
  export type MarkdownCodeBlockRenderer = (node: unknown) => unknown
}

declare module "@opentui/solid" {
  /** Mirrors the real `@opentui/solid` JSX namespace measured from the cached tarball:
   * `Element = DomNode | ArrayElement | string | number | boolean | null | undefined`
   * (`DomNode` stands in as the opaque object node here). T2's slot renders return plain
   * strings — valid OpenTUI text nodes — and `null` for "no content"; see the header. */
  export namespace JSX {
    type Element = object | Element[] | string | number | boolean | null | undefined
  }
}

declare module "@opencode/theme/tui" {
  /** Opaque resolved theme (SDK `Context.theme`; unused by this entry). */
  export type ResolvedTheme = Record<string, unknown>
}
