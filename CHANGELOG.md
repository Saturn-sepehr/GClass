# Changelog

All notable changes to `gclass-anims` will be documented in this file.

## [1.0.0-beta-27.4] - 2026-12-10

- Fixed `.typewriter`, `.typewriter-split` and `.spawn-text-<...>` breaking framework event listeners. TextPlugin and SplitText wrote `innerHTML` on revert, recreating nested buttons/links/inputs and dropping their React handlers. Mixed content is now typed/split through text nodes only (the original text node is kept alive, so state updates still reach it); text-only elements keep the existing fast paths and look unchanged.
- Fixed rapid scroll in/out on a mixed-content `.typewriter` leaving the line blank/truncated: the full text is snapshotted per element and reused, and an in-flight typing pass is no longer killed on scroll-out.
- Added `typewriterTextNodes()` and `splitTextNodes()` exports (typed in `index.d.ts`) for the text-node-only paths.


## [1.0.0-beta-27.3] - 2026-12-5

- Made `.click` compatible with **any animation**. (this was added in 27.2, I am just patching because i forgot the changelogs)

## [1.0.0-beta.27.1]

### Added
- **`.flicker` modifier / standalone animation** - flashes an element between
  its resting opacity and an "off" value at a rate that follows the ease
  curve. A tween cannot interpolate a frequency, so the tween drives a phase
  counter and the opacity is derived from `floor(phase)`: every integer
  crossing flips the element. `ease-none` therefore gives an evenly spaced
  (constant) flash and `ease-power2.in` gives a long hold followed by rapid
  flapping, exactly like `.ease-*` already redistributes any other tween.
  - Modifier mode: on an element that also has a spawn class (or `.appear`),
    the spawn keeps its transform and timing while the flicker takes over
    opacity for its `time-N` window. Attached in `invokePlay()` after the
    spawn tween so it renders last each tick and wins the property - the
    spawn tween is deliberately left intact because `.leave` reverses it.
  - Standalone mode: `.flicker` with no spawn class is the animation itself -
    it flashes in place for `time-N` after `delay-N`, then settles visible.
  - `flicker-N` = flips per second (default `defaults.flickerRate`, 10). A
    rate rather than a total count, so `.time-4` lasts longer instead of
    flashing slower.
  - `flicker-min-N` = the "off" opacity x100 (default `defaults.flickerFloor`,
    0 = fully hidden).
  - The flip count is kept even so the element always ends visible, and the
    step is forced monotonic so overshooting eases (`back`, `elastic`) cannot
    re-flash it during the tail.
  - Suppressed entirely under `prefers-reduced-motion: reduce` without needing
    the per-element `.reduced` opt-in - flashing is a photosensitivity hazard,
    not just a comfort preference.
  - Registered as a `gclassPlay()` modifier, so `gclassPlay(el, "spawn-up",
    "flicker")` works; skipped on `.scroll-progress` (time-based, would race
    the scrub) and documented as element-level only for `.spawn-text-*`.
  - Killed on `.leave`, on scroll exit, and at teardown so the exit fade owns
    opacity again and a re-init cannot stack a second flicker.

## [1.0.0-beta.26.1] - 2026-10-27
 Forgot to include typescript declerations for gclassPlay(), oops

## [1.0.0-beta.26] - 2026-10-27
### Fixed
- **Hydration errors when `initAnimations()` is called before a framework's
  hydration pass.** beta.25 removed `data-gsap-*` bookkeeping attributes from
  consumer nodes, but the engine still writes to consumer-owned DOM during
  init: GSAP inline styles from `gsap.fromTo` (applied synchronously when the
  tween is created), the `typewriter()` `whiteSpace` inline style,
  `scrambleSegments()` span wrapping, `splitPaths()` path replacement,
  `marquee()` child restructuring, and `wrapTarget()` / `wrapFlexTarget()`
  wrapper injection. When `initAnimations()` ran before a streamed segment
  hydrated, those writes landed on elements the server rendered without them
  and produced attribute / style / child-list mismatches.
  `initAnimations()` now defaults to `defer: 'auto'`, which waits for the DOM
  to stop mutating (framework-agnostic `domQuiet()` heuristic: two consecutive
  mutation-free animation frames, 1s ceiling) before wiring. A visible
  `.boot-up` screen still wins and runs eagerly.

### Changed
- `initAnimations()` `defer` option now accepts `'auto'` and defaults to it
  when omitted. `defer: true` keeps the old "wait for `load` + one frame"
  behaviour; `defer: false` opts into eager init. Existing `defer: true`
  callers are unaffected (still valid), but callers relying on eager
  no-options init will now see a deferred init. Pass `{ defer: false }` to
  restore the old timing.
- `typewriter()` no longer sets `el.style.whiteSpace` synchronously; it is
  applied in the tween's `onStart`, after the DOM-quiet wait has resolved.

### Notes for consumers
- `initAnimations()` is now safe to call from a layout-level `useEffect` /
  `onMounted` / `onMount` before a streamed segment hydrates. If you have
  already gated the call on a hydration boundary yourself, pass
  `{ defer: false }` to avoid the extra two-frame wait.
- `.boot-up` behaviour is unchanged: a visible boot screen runs eagerly.
- `gclassPlay(target, ...classes)` - imperative one-shot player that resolves
  class names against the engine's config and invokes matching `play()` /
  `build()` tweens without booting the full engine. Does not require
  `initAnimations()`. Accepts an element, CSS selector, ref, id, or array of
  elements. Classes may be space/comma separated strings or multiple args.
  Returns the tween/timeline, or an array when multiple tweens are created.

## [1.0.0-beta.25] - 2026-10-20

### Fixed
- **SSR hydration mismatch caused by engine bookkeeping on consumer nodes** - `initListeners()` stored its internal state in `data-gsap-*` attributes on elements the engine did not own (`data-gsap-setup`, `data-gsap-wired`, `data-gsap-scroll`, `data-gsap-pinned`, `data-gsap-scroll-driven`, `data-gsap-gc`, `data-gsap-preserved`). Any framework that hydrated those nodes after init saw client-only attributes and reported a mismatch. Measured in a Next.js 16 app with Cache Components enabled: 35 of 57 elements under `<body>` were tagged on every load (`<script>` tags, `nextjs-portal` and Next's streamed page-slot placeholder included), and the layout-level `useEffect` that tagged the not-yet-hydrated page `<div>` produced the warning on every hard load. All of that state now lives in `WeakSet` / `Set` stores: `wiredEls` and `preservedEls` at module scope because `.preserve` must survive re-init, and per-run sets (`setupEls`, `scrolledEls`, `pinnedEls`, `scrollDrivenEls`, `gcEls`, `appearedEls`) that are discarded with the run. The engine now writes zero attributes to consumer-owned nodes. Engine-created clones keep `data-gsap-ghost`, `data-gsap-radiate` and `data-gsap-split`, which is safe because no framework ever hydrates them.
- **Teardown no longer depends on a DOM query** - cleanup used to find its per-element state by selecting `[data-gsap-*]` across the document. It now walks the per-run sets it owns and resets `_appeared` through `appearedEls`, so a teardown can only affect nodes that run actually wired. `gcEls` and `appearedEls` are strong `Set`s on purpose because `WeakSet` cannot be iterated.

### Added
- **`initAnimations({ defer: true })`** - waits for the document to settle (`complete`, otherwise `load`, then one animation frame) before wiring. Opt-in and best-effort: a framework can still stream a segment after `load`, so this is a mitigation, not a guarantee. It is skipped when a visible `.boot-up` element exists, because the boot screen already hides the page and deferring would only flash it.
- **`initAnimations({ after: promise })`** - waits for a caller-provided hydration signal. When both options are present the engine waits for both. A rejected `after` logs a warning and initializes anyway, so a failed hydration signal cannot leave the page permanently un-animated. A newer `initAnimations()` call supersedes a still-pending deferred run, which also collapses React StrictMode's double effect into a single init. Defaults are unchanged: no options means the original eager timing.
- **`data-gsap-ignore` / `.no-gclass` subtree opt-out** - matching elements and everything below them are invisible to the engine: no wiring, no appear/leave/flip tracking. This is an escape hatch for framework-owned regions (portals, dev overlays, third-party widgets) and is placed once on a region root. It is not required for normal usage, since the fix above already keeps consumer nodes untouched.
- **`GClassInitOptions`** - new type in `index.d.ts` with `defer` and `after`, and `initAnimations()` / `gclassOpts()` now accept partial config objects (`Partial<GClassConfig>`), which they already did at runtime.
- **Hydration regression suite** - `dev-react-strict` gains `hydration.test.jsx` (zero `data-gsap-*` attributes before, during and after init; tokenless nodes left untouched; ignore boundaries for static and dynamic nodes; `.preserve` across re-init; a real `renderToString` + `hydrateRoot` case where init runs before the segment hydrates) and `init-options.test.jsx` (`defer`, `after`, rejection, superseded pending runs, deferred init of an animated late segment). `breakpoints.test.jsx` and `gc-tween.test.jsx` no longer assert internal `dataset` state. A root `npm test` script runs the suite.

### Changed
- **Per-element state is now keyed to element identity** - attribute state was copyable; a `cloneNode(true)` or `outerHTML` clone of a previously animated node no longer inherits wired/preserved state. A clone is new DOM the engine has not wired, so this is the intended semantic, but it is a visible change from beta.24.
- `wiredEls` is only populated by the two spawn passes, not by the `.appear` or `.scroll` paths. That quirk was already the case with `data-gsap-wired` and is preserved so `.preserve` behaves identically.

### Notes for consumers
- **SSR apps should still call `initAnimations()` in the boundary that owns the animated DOM**, not in a layout effect that runs before a streamed page segment hydrates. `defer` and `after` exist for the cases where that is not possible. The `after` option accepts any thenable, so it can be wired to a framework's hydration signal.
- **No per-element opt-in or opt-out is needed.** Put an animation class on an element and it works. `data-gsap-ignore` is only for regions the engine should never enter.
- **Inline GSAP styles, SplitText spans, leave ghosts and pin spacers are still DOM mutations.** They are unavoidable for animation and are the reason `defer` / `after` exist; they are not addressed by the bookkeeping change.

## [1.0.0-beta.24] - 2026-10-05
### Added
- **`.gc-tween-[...]` escape hatch** - write GSAP vars inline when the menu has no class for it. `class="gc-tween-[y:40,opacity:0]"` plays **from** those values **to** the element's live resting state (read via `getComputedStyle`), so end values follow CSS / dark mode / breakpoints instead of being frozen into the class. Multiple `gc-tween-[...]` classes on one element **merge** (both properties end up on one tween). Modifiers work as usual: `.time-N`, `.ease-*`, `.order`, `.priority-N`, `.delay-N`, `.reduced`, `.preserve`, and `bp:` gating (`m:gc-tween-[...]`). Trigger prefixes mirror the `css-*` grammar: `hover-gc-tween-[...]`, `click-gc-tween-[...]`.
- **`.gc-tl` timeline host + `.gc-<n>-[...]` ordered steps** - `class="gc-tl gc-1-[y:40] gc-2-[opacity:1] gc-3-[scale:0.8]"` builds a `gsap.timeline()` with one tween per step, sorted ascending by the numeric prefix regardless of attribute order. Numbered steps imply a timeline, so `.gc-tl` is optional but expresses intent.
- **Per-step control keys inside the bracket** - `time:` / `dur:` overrides that step's duration (class-level `.time-N` still sets the default for steps that don't), `ease:` overrides the step's ease, and `at:` sets the GSAP **position** parameter (`at:0`, `at:">"`, `at:"+=0.2"`, `at:"<"`) for overlapping steps. These are consumed by the engine and never reach GSAP as properties.
- `.delay-N` is now a real modifier-a plain additive offset applied **after** the `.order` / `.priority-N` delay, so `order delay-2` shifts the stagger and `priority-3 delay-1` composes. `Config.js:23` previously promised `delay` support that no code implemented.
- `registerPlugins()` is exported, so a consumer can register the plugin set explicitly without booting the engine.

### Fixed
- **Consumer-package corruption via `sideEffects: false`.** All GSAP plugin registration moved out of module scope into `initListeners()` (`registerPlugins()` in `Animations.js`, plus the existing `TextPlugin`/`ScrollTrigger`/`SplitText` call). `package.json` declares `sideEffects: false`, which tells a consumer's bundler it may drop a module that only registers plugins on import-silently un-registering `SplitText` / `DrawSVG` / `ScrambleText` and making the matching classes throw at runtime inside someone else's app. Importing the package for helpers is now genuinely side-effect free. This also removes the duplicate `SplitText` / `TextPlugin` registration that existed at both module scope and init time.
- **`gclassDev()` no longer depends on import order.** `GSDevTools` registration moved from `AnimToggle.js` module scope into the body of `gclassDev()`, so it works whether or not `initAnimations()` has run. The docs site and `dev-react-strict` both call `gclassDev()` standalone and were relying on the module-scope registration.
- **Breakpoint tables are no longer frozen at import.** `Listeners.js` computed `bpNames` / `bpMap` / `bpPrefixRE` as module-scope `const`s, so assigning `defaults.breakpoints` after import was silently ignored. They are now derived lazily and memoised on the identity of the `defaults.breakpoints` object (port of the lazy `getBpDataMod()` approach `Animations.js` already used).
- **`css-<prop>-<from>-<to>` now merges instead of first-match-wins.** `parseCssAnim` returned on the first matching class, so an element could carry exactly one `css-*` animation and any further classes were ignored. All matching classes now merge into a single tween; a later class for the same property wins, and the first trigger prefix seen decides spawn/hover/click/loop for the whole element.
- **`.appear` on dynamically inserted `.gc` elements.** `setupGcAnims` is registered in the MutationObserver appear batch as well as the initial load pass, matching `setupCssAnims`.

### Changed
- `dist/` is now minified with source maps (`minify: true`, `sourcemap: true` in `vite.lib.config.js`). ESM 95.7 kB → 74.7 kB (gzip 19.6 kB), CJS 97.7 kB → 57.7 kB (gzip 17.5 kB). Source maps keep stack traces resolvable to the original `Listeners.js` / `Animations.js` lines. Note: `minify: 'esbuild'` fails on a clean install here because this repo has no direct `esbuild` dependency (Vite 8 delegates to rolldown)-`minify: true` is the portable form.
- **Removed `defaults.textStagger`.** Declared in `Config.js`, typed in `index.d.ts`, and documented on the defaults page, but read by nothing-stagger is derived arithmetically in `playText`. Deleted from all three rather than wired up, because making it the default would silently change the timing of every existing text animation.
- `index.d.ts` drift fixed: `initListeners` was declared as a **default** export while `index.js` re-exports it **named**, so `import initListeners from 'gclass-anims'` type-checked and then returned `undefined` at runtime; `Example` was typed but never exported (`index.js` omits it) and is now removed; `Defaults` now declares `breakpoints`, without which `defaults.breakpoints = {...}` was a type error and the whole `m:` system was unconfigurable in TypeScript; `finalOpacity`, `stashText`, `spawnClipReveal`, `curtainHorizontal`, `curtainVertical` and `scrambleSegments` now have declarations (all six ship in the bundle).

### Notes for consumers
- **One bracket group per `.gc` class.** Tailwind re-lexes bracket contents as standalone candidates, so a second bracket group leaks real CSS into your stylesheet: `gc-tween-[y:40]` emits nothing, but `gc-tween-[y:40]-[y:0]` makes Tailwind emit `.[y:0] { y: 0 }`. The parser only ever accepts one group, and `dev-react-strict/src/__tests__/gc-tween.test.jsx` asserts this against real Tailwind (with a control case proving the harness can detect a leak at all). For a two-value tween use two numbered steps, or the existing `css-<prop>-<from>-<to>`.
- `.randomize-*` does not reach `.gc` tweens-it is injected by monkey-patching `gsap.fromTo` inside `play()`-built tweens only.
- `demo/` is legacy: those static pages predate the docs site and are not wired into anything. Their `gclass-bundle.js` is a stale prebuilt bundle (dated 2026-08-27) and nothing in the repo regenerates it, so treat that directory as historical rather than a live example. `dist/` is the current build.

## [1.0.0-beta.23] - 2026-09-09
- Added `gclassDev()` helper-`AnimToggle.js:185` `gclassDev(cssOrOpts)` wraps `GSDevTools.create()` with doc-styled defaults (`slate-900` `rgba(15,23,42,0.96)`, `slate-700` border, `rounded-xl`, `backdrop-blur`). Accepts `gclassDev()` (defaults), `gclassDev("width:50%; bottom:30px")` (CSS string), `gclassDev({width:"50%"})` (style object shorthand), or `gclassDev({css, animation, minimal, ...})` (full `GSDevTools` opts). Registers `GSDevTools` via `gsap.registerPlugin(GSDevTools)` (`AnimToggle.js:4`), re-exported from `index.js:1` and typed in `index.d.ts:35`.

## [1.0.0-beta.22.2] - 2026-09-06
- Fixed `m:order` (and any `bp:order` / `bp:priority-*` / `bp:ease-*` / `bp:time-*`) disabling the entire `scroll` animation on smaller screens-`Listeners.js:1200,1232,1262` previously wrapped `setupScroll` / `playText` scroll variants in generic `runWithBreakpoint(el, ...)` which gated on *any* `bp:*` class on the element (so `m:order` gated `scroll`). Now uses per-animation `qAllAllVariants` + `runWithBreakpointForSel` (`".scroll"`, `".scroll-progress"`, `tSel`) so only a true `m:scroll` / `m:spawn-*` gates its own animation; unrelated modifiers like `m:order` only affect `hasGClass("order")` / `readTiming` (stagger) and `spawn-*` + `scroll` still play on all sizes (without stagger on <m). Keeps live `gsap.matchMedia` handling for true breakpoint-gated scroll. Reverts `HowWorkSection.jsx` workaround from `m:order` back to plain `order` for the default staggered landing.

## [1.0.0-beta.22.1] - 2026-09-06
- Fixed `.order` stagger grouping bug-`Listeners.js:76` `wrapQAll` now preserves DOM order via `body *` filter + `elementMatchesSel` (was `Set([...spawn-up], [...spawn-down])` grouping by type, now top-to-bottom as `qAll` does). Fixes `doc` `spawn` and landing `order` appearing all over.
- No API change from `beta.22`.

## [1.0.0-beta.22] - 2026-09-06
- Added responsive breakpoints-`Config.js:75` `defaults.breakpoints {xs:475,s:640,m:768,l:1024,xl:1280}` (single-letter `s/m/l` avoids Tailwind `sm/md/lg` collision). Usage `m:spawn-up`, `l:float`, `xs:spawn-up`. Gating is live via `gsap.matchMedia` (`Listeners.js:26,202`).
- Added breakpoint-aware modifiers-`m:amount-20`, `m:time-2`, `m:ease-bounce`, `m:priority-3`, `m:chars-[...]`, `m:spawn-num-10` etc. Mobile-first largest active wins (`Listeners.js:237` `getActivePrefixedClass`, `Animations.js:13` lazy helpers). Covers `amount-`, `time-`, `priority-`, `edelay-`, `etime-`, `stagger-`, `fill-time-`, `reveal-delay-`, `spawn-num-`, `progress-start-`, etc.
- Fixed runtime `customAnims` re-normalization-`Listeners.js:190` now calls `normalize(customAnims)` inside `initListeners()` so `customAnims.push()` before next `init` is picked up.
- Added ESM + CJS dual build-`vite.lib.config.js` (Vite lib) builds `dist/gclass.esm.js` + `dist/gclass.cjs` (`gsap` external); `package.json:4` bumped to `beta.22`, `main/module` point to `dist/`, `exports: {import, require}`, `sideEffects:false`, `prepublishOnly: build`.
- Fixed CJS `gsap` interop-`Animations.js:2`/`Listeners.js:1`/`AnimToggle.js:3`/`CustomAnims.js:1` now `import {gsap} from 'gsap'` (named import) for correct `require('gsap').gsap` interop.
- Added `dev-react-strict` test harness-`vitest` + `jsdom` + `src/__tests__/breakpoints.test.jsx` (14 tests: gating, modifiers, Tailwind coexistence, StrictMode) + `BreakpointHarness.jsx` visual; `vite.config.js` test config.
- Documented breakpoints-`doc/src/app/documentation/responsive-design/page.js` (was duplicate `optimization`).

## [1.0.0-beta.21] - 2026-9-3
- Added a `gclassOpts()` function that controls the animation fps and observer throttling

## [1.0.0-beta.20] - 2026-9-2
- Fix ESM strict import: `AnimToggle.js` and `Listeners.js` now use `.js` extensions (`Remix`/`Qwik` Node ESM `Cannot find module` fix)
- Fix `Lit` shadow DOM `works.txt` `no` → light DOM default (`createRenderRoot(){return this}`) + `initListeners(shadowRoot)` docs
- Fix `SvelteKit` `ERESOLVE` (`@sveltejs/vite-plugin-svelte 4` → `5.1` for `vite@6`) + missing `src/app.html`
- Fix `Qwik` `entry.ssr not found` → add `src/root.tsx`+`entry.ssr.tsx`+`tsconfig.json`
- Fix `SolidStart` Vinxi `503` → simplified to `vite-plugin-solid` SPA (same fine-grained model)
- Reverted license `LGPL-3.0-only` → `MIT` (anywhere GSAP is usable)

## [1.0.0-beta.19] - 2026-9-1
- Fixed the SplitText animations formatting and removed Boot.js

## [1.0.0-beta.18] - 2026-9-1
- Hopefully finally fixed `.boot-up` properly skipping on path changes

## [1.0.0-beta.17] - 2026-9-1
- Fixed the `.boot-up` class firing on every path change

## [1.0.0-beta.16] - 2026-09-1
- Added a new `.boot-up` class for boot up animations
- Fixed text animations not taking formatting into account


## [1.0.0-beta.13] - 2026-08-27
- Added a new `.fill-svg` modifier for the `.draw` and `.draw-split` classes that fills the SVG after it has been drawn.

## [1.0.0-beta.12] - 2026-08-26

- Fixed `scramble` with `scroll-progress` throwing `can't convert undefined to object`-`computeTo` (`Listeners.js:424`) and scrub `to` builder (`Listeners.js:867`) now guard `from` (`scramble` has no `from`).

## [1.0.0-beta.11] - 2026-08-26

- Fixed `.draw-split` infinite loop when paired with `.appear`-`splitPaths` (`Animations.js:244`) now strips `appear`/`scroll`/`scroll-progress`/`draw`/`draw-split`/`data-gsap-*` from cloned segments, marks children with `data-gsap-split` + `contain:paint`/`will-change:transform` isolation, and prevents `appearObserver` (`Listeners.js:1559`) re-triggering. Also isolated `draw-split` demos in docs.

## [1.0.0-beta.10] - 2026-08-26

- Added `.randomize-<prop>-[min]-[max]`-randomize spawn start values per element (e.g. `randomize-rotation-[-90]-[90]`, `randomize-x-[-40]-[40]`). Re-rolls on every replay (`.scroll` re-enter, `.appear`).
- Added `.draw`-stroke-draw reveal for SVG paths using DrawSVGPlugin (`drawSVG: 0% → 100%`).
- Added `.draw-split`-draws multi-segment SVG paths sequentially at constant pen speed (splits paths with multiple `M` commands into individual strokes).
- Added `.scramble`-text resolves from empty through scrambled characters into real content (ScrambleTextPlugin). Supports `.reveal-delay-N`, `.chars-[...]`, `.amount-N`, `.scramble-rtl`.
- Added `.scramble-all`-variant of scramble with no empty start; the finished string flips to garbage as a whole then sweeps back.
- Added `.scroll-frame`-use a scrollable container as the ScrollTrigger scroller for nested `.scroll` / `.scroll-progress` elements (innermost `.scroll-frame` ancestor wins).
- Fixed `spawn-text-*` (SplitText) not working correctly on flex containers-text runs are now wrapped in block containers before splitting to preserve flex layout, spacing, and line grouping.

## [1.0.0-beta.9]-Previous release

- See git history for earlier changes.
