// Type definitions for gclass (GClass)
// A Tailwind-style utility layer on top of GSAP.
// This file describes the public API exported from index.js.

// --- AnimToggle ------------------------------------------------------------

export interface GClassConfig {
  throttlePerFrame: number
  fps: number
}

/**
 * Options accepted by `initAnimations()` (object overload).
 * `defer` defaults to `'auto'` (wait for the DOM to stop mutating);
 * `defer: true` keeps the older document-settled wait, `defer: false` opts
 * into eager init. `after` accepts any caller-provided hydration signal.
 */
export interface GClassInitOptions extends Partial<GClassConfig> {
  /**
   * Wait before wiring.
   *  - `'auto'` (default when omitted): wait for the DOM to stop mutating
   *    (framework-agnostic, works with React/Vue/Svelte streamed hydration),
   *    with a 1s ceiling. Skipped automatically when a visible `.boot-up`
   *    element exists.
   *  - `true`: wait only for `load` + one frame (older behaviour).
   *  - `false`: eager init, same timing as pre-beta.25. Use when you have
   *    already gated the call on a hydration boundary yourself.
   */
  defer?: boolean | 'auto'
  /** Wait for a caller-provided hydration signal before wiring. */
  after?: PromiseLike<unknown>
}

/**
 * Boots the GSAP animation system (idempotent).
 * @param throttlePerFrame-number of observer handlers allowed per rAF frame (0 = no throttling, default).
 *   Also accepts initAnimations({throttlePerFrame, fps, defer, after}) object overload.
 * @param fps-GSAP ticker fps cap (0 = default rAF, e.g. 30 for low-end). 0/undefined = no cap.
 */
export function initAnimations(throttlePerFrame?: number | GClassInitOptions, fps?: number): void
/**
 * Change GClass runtime options on the fly without reload.
 * gclassOpts(throttlePerFrame, fps)-both optional numbers, missing -> defaults (0).
 * gclassOpts() resets to defaults (no throttle, default ticker).
 * Also accepts gclassOpts({throttlePerFrame, fps}).
 * `defer` / `after` are init-time only and are ignored here.
 * Example low-end button: onClick={() => gclassOpts(1, 30)}
 */
export function gclassOpts(throttlePerFrame?: number | Partial<GClassConfig>, fps?: number): GClassConfig
export function getGClassConfig(): GClassConfig
export function subscribeGClassConfig(cb: (cfg: GClassConfig) => void): () => void
/** Toggle animations on/off and reload the page. */
export function toggleAnimations(): void
/** Force animations off (wins over any stored preference) and reload. */
export function enableReducedMotion(): void
/** Clear the forced reduced-motion override and reload. */
export function disableReducedMotion(): void
/**
 * Create GSDevTools UI styled like doc/ (slate-900 / slate-800 ring).
 * Accepts: gclassDev() | gclassDev("width:50%; bottom:30px") | gclassDev({width:"50%"}) | gclassDev({css, animation, minimal, ...GSDevTools opts})
 */
export function gclassDev(cssOrOpts?: string | Record<string, string> | Record<string, any>): any

/**
 * Imperatively play one or more GClass animation classes on a target.
 * `target` accepts an element, a ref (`{ current }`), a CSS selector, a raw id,
 * or a raw class name. `classes` may be one string (`"spawn-up float"`), an
 * array, or multiple args. Returns the tween/timeline, or an array when
 * more than one tween is created. Does not require initAnimations().
 */
export function gclassPlay(target: Element | { current?: Element | null } | string | NodeListOf<Element> | Element[], classes: string | string[], ...moreClasses: string[]): any

// --- Listeners -------------------------------------------------------------

/** Type of a function an onComplete hook resolves to. */
export type CompleteHandler = (el: HTMLElement) => void

/**
 * Register a named onComplete handler, referenced from markup via
 * `on-<kind>-complete-<name>` (spawn / loop / click).
 */
export function registerComplete(name: string, fn: CompleteHandler): CompleteHandler

/**
 * Boot the engine directly, bypassing AnimToggle. Returns a teardown function
 * that removes all listeners/observers/tweens created by this run.
 * Pass a root to scope to that subtree (used for .boot-up).
 * @param root-scope root (Document or HTMLElement)
 * @param throttlePerFrame-number of observer handlers allowed per rAF frame.
 *   0/undefined = no throttling (default). 1 = 1 observer per frame round-robin.
 *   Overload: initListeners(throttlePerFrame) is also supported (root defaults to document).
 */
export function initListeners(root?: Document | HTMLElement | number, throttlePerFrame?: number): () => void

// --- onComplete config -----------------------------------------------------

/** Per-element timing/ease classes bundled for `build`/`setup` handlers. */
export interface LoopCtx {
  edelay: number
  amount: number
  etime: number
  ease: string
  time: number
  mH: number
  mV: number
  radiateZ: number | null
}

/**
 * A declarative animation definition. Add entries to `animations` or push to
 * `customAnims`. The engine inspects which fields are present and wires up the
 * matching behaviour (scroll / order / leave / appear / loop) automatically.
 */
export interface AnimationConfig {
  /** The className you put on elements, e.g. ".spawn-up". */
  sel: string
  /** Optional hidden starting state (enables leave/scroll reversal). */
  from?: Record<string, any>
  /** Entrance (load / appear / scroll-enter) tween. Return a tween or timeline. */
  play?: (el: HTMLElement, delay: number, dur: number, ease: string) => any
  /** Looping animation. Return a tween/timeline; engine applies repeat(-1). */
  build?: (el: HTMLElement, ctx: LoopCtx) => any
  /** Storage key for the loop tween on the element (defaults to `sel`). */
  key?: string
  /** Marks a TextPlugin typewriter entry. */
  typewriter?: boolean
  /** Marks a per-part (SplitText) typewriter entry. */
  typewriterSplit?: boolean
  /** Marks a numeric counter entry (counts from `.spawn-num-N` to the element's number). */
  count?: boolean
  /** Marks a ScrambleText entry (text resolves out of garbage characters). */
  scramble?: boolean
  /** Set false to skip generating a `.spawn-text-<name>` variant. Default true. */
  text?: boolean
  /** Set false to keep `build` but skip the always-on repeat. Default true. */
  loop?: boolean
  /** "Special abilities" hook. If it returns a function, that runs on teardown. */
  setup?: (el: HTMLElement, ctx: LoopCtx) => void | (() => void)
}

/** A spawnConfigs entry (has a `play`). */
export interface SpawnConfig {
  sel: string
  from?: Record<string, any>
  play: (el: HTMLElement, delay: number, dur: number, ease: string) => any
  typewriter?: boolean
  typewriterSplit?: boolean
  count?: boolean
  scramble?: boolean
  text: boolean
}

/** A loopConfigs entry (has a `build`). */
export interface LoopConfig {
  sel: string
  build: (el: HTMLElement, ctx: LoopCtx) => any
  key: string
  loop: boolean
}

/** Result of `normalize()`. */
export interface NormalizedConfig {
  all: AnimationConfig[]
  spawnConfigs: SpawnConfig[]
  loopConfigs: LoopConfig[]
}

// --- Config ----------------------------------------------------------------

export interface Defaults {
  orderDivide: number
  spawnDelayMultiplier: number
  spawnOffset: number
  clickOffset: number
  clickExpandOffset: number
  clickDuration: number
  ease: string
  effectDelay: number
  effectDuration: number
  effectOffset: number
  progressStart: string
  progressEnd: string
  typewriterSplitCharDuration: number
  minTextPartDuration: number
  revealDelay: number
  characterlist: string
  /** `.flicker` flashes per second when no `.flicker-N` class is present. */
  flickerRate: number
  /** `.flicker` "off" opacity percentage (0 = fully hidden) when no `.flicker-min-N` is present. */
  flickerFloor: number
  bootTime: number
  /**
   * Responsive breakpoint widths keyed by prefix, applied as `min-width`.
   * Prefixes are single letters to avoid colliding with Tailwind's
   * `sm` / `md` / `lg`. Editable at runtime.
   */
  breakpoints: Record<string, number>
}

/** Global timing / ease defaults (edit to tweak global behaviour). */
export const defaults: Defaults

/** Built-in animation definitions (add / remove entries here). */
export const animations: AnimationConfig[]

/** Derived spawn/loop views of the config, plus the merged `all` list. */
export function normalize(extra?: AnimationConfig[]): NormalizedConfig

// --- CustomAnims -----------------------------------------------------------

/**
 * User-supplied animations, merged into the engine at init time.
 * Push entries here and re-run `initAnimations()` (or `initListeners()`) to
 * pick them up-the config is re-normalised on every init.
 */
export const customAnims: AnimationConfig[]

// --- Animations ------------------------------------------------------------

/** A GSAP tweenable target (element / selector / array). */
export type TweenTarget = any

/**
 * Register the GSAP plugin set GClass depends on (Flip, SplitText, TextPlugin,
 * DrawSVGPlugin, MotionPathPlugin, ScrambleTextPlugin). Idempotent - the second
 * and later calls are no-ops.
 *
 * `initAnimations()` / `initListeners()` already call this, so you only need it
 * when you want the classes available without booting the engine (e.g. driving
 * a tween by hand via a `registerComplete` handler, or in a shadow root you
 * initialise later). Safe to call early: registration is deferred out of module
 * scope so that importing this package stays free of side effects, which is why
 * `package.json` can declare `sideEffects: false`.
 */
export function registerPlugins(): void

/** Spawn an element vertically by `dir` px. */
export function SpawnV(target: TweenTarget, delay: number, dir: number, dur: number, ease: string): any
/** Spawn an element horizontally by `dir` px. */
export function SpawnH(target: TweenTarget, delay: number, dir: number, dur: number, ease: string): any
/**
 * Reads an element's live resting value for one property, via
 * `getComputedStyle`, so end states stay theme/breakpoint responsive.
 * Falls back to `fallback` when the property resolves to something
 * non-numeric and no fallback was supplied.
 */
export function finalOpacity(target: TweenTarget): number
/**
 * Captures (and caches on `el._gcText`) an element's full innerHTML so a
 * mid-flight TextPlugin teardown cannot strand the text as `""`. Safe to
 * call repeatedly-it refuses to overwrite a settled stash while a
 * typewriter / spawn / scroll tween is still active.
 */
export function stashText(target: TweenTarget): string
/** Clip-path wipe reveal from one edge. `dir` is up | down | left | right. */
export function spawnClipReveal(target: TweenTarget, delay: number, dur: number, ease: string, dir?: "up" | "down" | "left" | "right"): any
/** Opens a clip-path curtain from the centre outwards, horizontally. */
export function curtainHorizontal(target: TweenTarget, delay: number, dur: number, ease: string): any
/** Opens a clip-path curtain from the centre outwards, vertically. */
export function curtainVertical(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandV(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandH(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandA(target: TweenTarget, delay: number, dur: number, ease: string): any
export function typewriter(target: TweenTarget, text: string, dur: number, delay: number, ease: string): any
/**
 * Types an element's real text, including text inside child elements, by
 * mutating text-node values only. Element nodes are never replaced, so
 * framework-managed children (and their event handlers) survive. Used
 * automatically by `typewriter()` for mixed content.
 */
export function typewriterTextNodes(target: TweenTarget, dur: number, delay: number, ease: string): any
/**
 * Splits only text nodes (words or chars) into spans, recursively, leaving
 * element nodes untouched. Returns the animated parts plus `unwrap()`, which
 * restores the ORIGINAL text nodes without touching innerHTML. Used by
 * `.spawn-text-<...>` on mixed content.
 */
export function splitTextNodes(el: Element, gran?: "words" | "chars" | "lines"): { parts: HTMLElement[]; unwrap: () => void }
export function spawnSpinCCW(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnSpinCW(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnFade(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnBlur(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnXUp(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnXDown(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnYRight(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spawnYLeft(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandRight(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandLeft(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandUp(target: TweenTarget, delay: number, dur: number, ease: string): any
export function expandDown(target: TweenTarget, delay: number, dur: number, ease: string): any
export function countUp(target: TweenTarget, delay: number, dur: number, ease: string): any
/** Reads a count element's start (`.spawn-num-N`, else 0), target number, and decimals. */
export function countTargetVars(target: TweenTarget): { start: number; end: number; decimals: number }
/**
 * Reads a scramble element's modifiers against the package defaults:
 * `.amount-N` -> speed (default 1), `.reveal-delay-N` -> revealDelay
 * (default `defaults.revealDelay`), `.chars-[...]` -> character pool verbatim
 * (default `defaults.characterlist`). Also segments the element: only
 * top-level text runs are scrambled (each wrapped in its own span); nested
 * elements are preserved untouched.
 */
export function scrambleVars(target: TweenTarget): {
  segs: { t: any; text: string }[]
  chars: string
  speed: number
  revealDelay: number
  rtl: boolean
}
/**
 * Scramble spawn: the text starts empty and resolves into its real content
 * through garbage characters (ScrambleTextPlugin). No opacity change; nested
 * elements are preserved. Defaults to a linear ease so `.time-N` is the true
 * total reveal time-an explicit `.ease-*` class overrides. Modifiers read
 * from the element: .reveal-delay-N, .chars-[...], .amount-N, .scramble-all
 * (whole-string scramble-and-sweep, no empty-start typing), .scramble-rtl.
 */
export function scramble(target: TweenTarget, delay: number, dur: number, ease: string): any
/**
 * Splits an element's top-level text runs into `<span>` wrappers, trimming
 * edge whitespace, and caches the result on `el._gcScrambleSegs`. Only
 * top-level runs are wrapped so nested elements stay untouched.
 */
export function scrambleSegments(target: TweenTarget): { t: TweenTarget; text: string }[]
/**
 * Flashes the target on/off at a rate that follows the ease curve. A phase
 * counter is tweened with `ease` and the opacity is derived from
 * `floor(phase)` - every integer crossing flips the element, so `none` gives a
 * constant rate, `power2.in` accelerates, `power2.out` decelerates. The flip
 * count is kept even, so the element always ends visible, and the step is
 * forced monotonic so overshooting eases (`back`, `elastic`) cannot re-flash
 * the element on the way out.
 *
 * Modifiers read from the element:
 *   .flicker-N      flips per second (default `defaults.flickerRate`) - a rate,
 *                   not a total count, so `.time-4` lasts longer, not slower.
 *   .flicker-min-N  the "off" opacity x100, 0-100 (default 0 = fully hidden).
 *
 * Suppressed entirely while the OS requests reduced motion.
 */
export function flicker(target: TweenTarget, delay: number, dur: number, ease: string): any
/** Progressively draws the target's SVG stroke from 0% to 100% (strokes only). */
export function drawsvg(target: TweenTarget, delay: number, dur: number, ease: string): any
/**
 * Splits multi-segment `<path>` elements (multiple "M" commands) into one
 * single-segment `<path>` per segment. Destructive: source paths are replaced.
 * Results are cached on the original element for engine re-inits.
 */
export function splitPaths(paths: any): any[]
/** DrawSVG variant that splits multi-segment paths first, then draws each segment sequentially at constant speed. Returns a timeline. */
export function drawsvgSplit(target: TweenTarget, delay: number, dur: number, ease: string): any
export function verticalmove(target: TweenTarget, amount: number, dur: number, ease: string): any
export function expandmove(target: TweenTarget, amount: number, dur: number, ease: string): any
export function magnet(target: TweenTarget, x: number, y: number, scale: number, dur: number, ease: string): any
export function magnet3d(target: TweenTarget, x: number, y: number, scale: number, rotX: number, rotY: number, dur: number, ease: string): any
export function reset(target: TweenTarget, dur: number, ease: string): any
export function spinCW(target: TweenTarget, delay: number, dur: number, ease: string): any
export function spinCCW(target: TweenTarget, delay: number, dur: number, ease: string): any
export function bounce(delay: number, target: TweenTarget, amount: number, dur: number, ease: string): any
export function shake(delay: number, target: TweenTarget, amount: number, dur: number, ease: string): any
export function bell(delay: number, target: TweenTarget, amount: number, dur: number, ease: string): any
export function pulse(delay: number, target: TweenTarget, amount: number, dur: number, ease: string): any
export function radiate(delay: number, target: TweenTarget, amount: number, dur: number, ease: string, zIndex: any): any
export function hover(delay: number, target: TweenTarget, amount: number, dur: number, ease: string): any
export function marquee(target: TweenTarget, dir: string, duration: number, xOffset?: number, yOffset?: number, noRepeat?: boolean): any
export function flip(state: any, ease: string, dur: number): any
export function animatecss(target: TweenTarget, dur: number, delay: number, ease: string, propertyS: any, propertySValue: any, propertyE: any, propertyEValue: any): any

