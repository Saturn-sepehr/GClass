import { gsap } from 'gsap'
import { SpawnV, verticalmove, expandmove, magnet, magnet3d, reset, typewriter, typewriterTextNodes, splitTextNodes, countTargetVars, stashText, scrambleVars, flicker, registerPlugins } from './Animations.js'
import { customAnims } from './CustomAnims.js'
import { defaults, normalize } from './Config.js'
import { TextPlugin, ScrollTrigger, SplitText } from 'gsap/all'

// Prefix for SplitText text-reveal classes. Distinct from the raw `text-*`
// so it can't collide with Tailwind utility classes like `text-red-500`.
const TEXT_PREFIX = "spawn-text-"
const TEXT_PREFIX_LEN = TEXT_PREFIX.length

// --- Cross-run element memory (never write this to the DOM) ------------------
// This state used to live in `data-gsap-wired` / `data-gsap-preserved`
// attributes on the element itself. That mutates consumer-owned DOM, which
// React (and any other hydrating framework) reports as an attribute mismatch
// whenever init runs before a streamed segment has hydrated - the exact bug
// this replaced. WeakSets are keyed by element identity, cost nothing, and are
// invisible to the DOM.
//
// MODULE scope on purpose: `.preserve` and "already wired" are deliberately
// remembered ACROSS engine runs (teardown never resets them), so a per-run set
// would lose that memory. Identity also means a clone (cloneNode/outerHTML) no
// longer inherits the state - a clone is new DOM the engine has not wired.
const wiredEls = new WeakSet()      // was data-gsap-wired
const preservedEls = new WeakSet()  // was data-gsap-preserved

// Subtree opt-out for framework-owned regions (SSR shells, portals, dev
// overlays). Matching elements and everything below them are invisible to the
// engine: no wiring, no observers, no leave/flip tracking.
const IGNORE_SEL = '[data-gsap-ignore], .no-gclass'
const isIgnored = (el) => !!(el && el.closest && el.closest(IGNORE_SEL))

// The engine is fully config-driven. All animation definitions live in
// Config.js; here we just normalise them into the two internal views the
// machinery consumes (spawn/entrance + loop) plus the raw `all` list.
// NOTE: normalized inside initListeners per-call (see beta.22) so runtime
// customAnims.push() before next init is picked up.

// --- Breakpoint support (non-conflicting with Tailwind/Bootstrap) -----------
// defaults.breakpoints = {xs:475, s:640, m:768, l:1024, xl:1280}  -> min-width
// Single-letter s/m/l avoids collision with Tailwind's sm/md/lg. Usage:
//   <div class="spawn-up"> always
//   <div class="m:spawn-up"> from 768px up
//   <div class="l:spawn-up"> from 1024px up
//   <div class="xs:spawn-up"> from 475px up
// Colon is valid in classList (class="m:spawn-up") and checked via
// classList.contains - never via unescaped querySelector (":pseudo" would break).
// Derived from defaults.breakpoints, but LAZILY and memoised on the identity
// of that object. These used to be module-scope consts, which meant the tables
// were frozen at import time: assigning defaults.breakpoints after the module
// loaded was silently ignored by every helper below. The cache key is the
// breakpoints object itself, so replacing or mutating it invalidates the tables
// and they are rebuilt on the next read. (Mutating in place still reuses the
// cache - assign a new object to pick up changes.)
let bpCacheSource = null
let bpCache = null
const bpData = () => {
    const src = defaults.breakpoints || {}
    if (bpCache && bpCacheSource === src) return bpCache
    const entries = Object.entries(src).sort((a, b) => a[1] - b[1])
    bpCacheSource = src
    bpCache = {
        entries,
        names: entries.map(([k]) => k),
        map: Object.fromEntries(entries),
        re: entries.length ? new RegExp(`^(${entries.map(([k]) => k).join('|')}):(.+)$`) : /^$^/,
    }
    return bpCache
}
// Live accessors - always go through bpData() so a late edit to
// defaults.breakpoints is honoured.
const bpNames = () => bpData().names
const bpMap = () => bpData().map
const bpPrefixRE = () => bpData().re
const isBreakpointActive = (bp) => {
    if (!bp) return true
    const px = bpMap()[bp]
    if (px == null) return true
    if (typeof window === 'undefined' || !window.matchMedia) return true
    return window.matchMedia(`(min-width: ${px}px)`).matches
}
const mqForBp = (bp) => `(min-width: ${bpMap()[bp]}px)`
// Does el carry `bp:base` and is that bp currently active? Also handles base without prefix.
const elementMatchesSel = (el, sel) => {
    const base = sel.slice(1) // ".spawn-up" -> "spawn-up"
    if (el.classList.contains(base)) return true
    for (const bp of bpNames()) {
        if (el.classList.contains(`${bp}:${base}`) && isBreakpointActive(bp)) return true
    }
    return false
}
const hasGClass = (el, name) => {
    if (el.classList.contains(name)) return true
    for (const bp of bpNames()) if (el.classList.contains(`${bp}:${name}`) && isBreakpointActive(bp)) return true
    return false
}
// If el has ANY bp:* class, it is breakpoint-gated. When gated, require at least one active variant.
const isElBreakpointActive = (el) => {
    let hasBp = false
    for (const c of el.classList) {
        const m = c.match(bpPrefixRE())
        if (!m) continue
        hasBp = true
        if (isBreakpointActive(m[1])) return true
    }
    return !hasBp // no bp prefix -> always active
}
// Collect all elements matching sel OR its bp variants that are currently active.
// Uses manual classList scan instead of querySelector(".m\\:spawn-up") to avoid escaping issues.
const qAllBp = (sel, qAll) => {
    const base = sel.slice(1)
    const all = qAll("body *")
    return all.filter(el => elementMatchesSel(el, sel) || (() => {
        // also handle spawn-text-* where TEXT_PREFIX is retained: sel=".spawn-text-spawn-up" -> base="spawn-text-spawn-up"
        // already covered by elementMatchesSel
        return false
    })())
}
// For generic qAll(sel) calls that should be breakpoint-aware, use this wrapper.
// Preserves DOM order (critical for .order stagger) and respects root scoping (boot screen).
const wrapQAll = (qAll) => (sel) => {
    if (sel === "body *") return qAll(sel)
    const parts = sel.split(',').map(s => s.trim()).filter(Boolean)
    // Filter all candidates in DOM order, matching base or active bp: variant via elementMatchesSel
    // This keeps .order sequence top-to-bottom instead of grouping by sel type.
    return qAll("body *").filter(el => parts.some(p => {
        // p is like ".spawn-up" or ".spawn-text-spawn-up"
        // elementMatchesSel handles both base and bp:base when active
        try { return elementMatchesSel(el, p) } catch { return false }
    }))
}

// --- Named onComplete handler registry -------------------------------------
// `on-<kind>-complete-<name>` classes resolve `<name>` to a function here
// (preferred) or to a global `window[<name>]` as a fallback. Register your
// handlers with `registerComplete(name, fn)` so the engine can find them
// without polluting the global scope.
const completeHandlers = new Map()
export function registerComplete(name, fn) {
    if (typeof fn === "function") completeHandlers.set(name, fn)
    return fn
}
export function resolveHandler(name) {
    if (completeHandlers.has(name)) return completeHandlers.get(name)
    if (typeof window !== "undefined" && typeof window[name] === "function") return window[name]
    return null
}

// --- .randomize-<prop>-[min]-[max] randomization -----------------------------
// Adds function-based values (e.g. rotation: () => gsap.utils.random(-90, 90))
// to the FROM state of spawn tweens, so each element enters from its own pose.
// GSAP evaluates function values on tween BUILD, and the engine always kills +
// rebuilds tweens on replay (.scroll re-enter, .appear re-insert), so every
// replay re-rolls automatically - no invalidate/repeatRefresh bookkeeping.
//
// The class is the guard: hasRandom() is a cheap className probe and nothing
// below allocates or patches anything unless it passes, so elements without
// .randomize-* run exactly the pre-feature code path.
//
// Notes:
//   • randomize OVERRIDES the base spawn's value for that prop (a
//     randomize-rotation on .spawn-cw replaces the spin).
//   • A matching END value is derived per prop (scale* -> 1, opacity -> 1,
//     transforms -> 0, ...) unless the config's own `to` already animates the
//     prop, so a randomized prop on a spawn that doesn't natively use it still
//     tweens back to rest instead of sticking at the rolled value.
//   • Timeline-mediated builders (count/scramble/draw-split) construct via
//     Timeline methods, not the exported gsap.fromTo, so they sit outside the
//     injection - irrelevant in practice, since their props aren't randomize
//     targets.
const RANDOMIZE_RE = /^randomize-(\w+)-\[(-?[\d.]+)\]-\[(-?[\d.]+)\]$/
const hasRandom = (el) => typeof el.className === "string" && /\brandomize-/.test(el.className)
const randomVars = (el) => {
    const rnd = {}
    for (const c of el.classList) {
        const m = c.match(RANDOMIZE_RE)
        if (m) rnd[m[1]] = () => gsap.utils.random(Number(m[2]), Number(m[3]))
    }
    return rnd
}
// Resting end-state for a randomized prop (mirrors computeTo's rules).
const randomEnds = (keys) => Object.fromEntries(keys.map((k) => [
    k,
    k === "opacity" ? 1
        : k === "filter" ? "blur(0px)"
        : k === "clipPath" ? "inset(0% 0% 0% 0%)"
        : k === "drawSVG" ? "100%"
        : k.startsWith("scale") ? 1
        : 0,
]))
// Runs a spawn config's play(), injecting the element's .randomize-* function
// values into every from-state the config builds. Config helpers hardcode
// their from literals inside Animations.js, so the injection hooks the only
// interception point available: play() builds its tweens SYNCHRONOUSLY, which
// makes a scoped gsap.fromTo swap safe - patch, let the config construct,
// restore in finally{}. Without .randomize-* this is a bare passthrough.
const invokePlay = (config, el, delay, dur, ease) => {
    let tween
    const rnd = hasRandom(el) ? randomVars(el) : null
    const keys = rnd ? Object.keys(rnd) : []
    if (!keys.length) {
        tween = config.play(el, delay, dur, ease)
    } else {
        const ends = randomEnds(keys)
        const origFromTo = gsap.fromTo
        gsap.fromTo = (t, from, to) => origFromTo(t, { ...from, ...rnd }, { ...ends, ...to })
        try {
            tween = config.play(el, delay, dur, ease)
        } finally {
            gsap.fromTo = origFromTo
        }
    }
    // `.flicker` is attached AFTER the spawn is built so its tween renders
    // last on every tick and wins the opacity property. The spawn tween is
    // deliberately left intact: `.leave` reverses it, and the exit fade still
    // needs its opacity channel.
    if (hasGClass(el, "flicker")) attachFlicker(el, delay, dur, ease)
    return tween
}

// --- Imperative one-shot player: gclassPlay(target, ...classes) ------------
// Reuses the same config and helpers as the scanner, but does not boot the
// engine, add observers, or mutate the element's class list permanently. It
// resolves the requested class names against Config.js and invokes the matching
// `play` / `build` directly.
const reducedMotionNow = () =>
    (typeof window !== "undefined" && window.matchMedia?.(`(prefers-reduced-motion: reduce)`)?.matches) ?? false

// --- `.flicker` -------------------------------------------------------------
// Flashes an element on/off at a rate that follows an ease curve. Two modes:
//
//   modifier   - alongside a spawn / `.appear`: the spawn keeps its transform
//                (and its timing), and the flicker overrides opacity for the
//                spawn's `time-N` window. Built by invokePlay(), and by the
//                text paths that bypass invokePlay.
//   standalone - `.flicker` with no spawn class: it IS the animation. Flashes
//                in place for `time-N` after `delay-N`, then settles visible.
//
// Returns the flicker tween, or null when it should not run.
const attachFlicker = (el, delay, dur, ease) => {
    if (!hasGClass(el, "flicker")) return null
    // Flashing is a photosensitivity hazard, not just a comfort preference, so
    // it is gated on the OS setting alone. `.reduced` stays an extra per-element
    // opt-out on top of that (isReduced() in the engine).
    if (reducedMotionNow()) return null
    el._flickerTween?.kill()
    // `.order` only counts spawn-class elements (orderSelector() is built from
    // spawnConfigs), so a STANDALONE flicker carrying `.order` would otherwise
    // compute indexOf() === -1 and get a negative delay.
    el._flickerTween = flicker(el, Math.max(0, delay), dur, ease)
    return el._flickerTween
}
const GCLASS_PLAY_MODIFIER_EXACT = new Set([
    "order", "reverse", "reduced", "words", "lines", "letter",
    "no-revert", "marquee-no-repeat", "flicker",
])
const gclassPlayIsModifier = (name) => {
    const bare = name.replace(/^[a-z]+:/, "")
    if (GCLASS_PLAY_MODIFIER_EXACT.has(bare)) return true
    return /^(?:time-|delay-|priority-|ease-|stagger-|edelay-|etime-|amount-|marquee-horizontal-offset-|marquee-vertical-offset-|radiate-z-|randomize-|complete-time-|complete-delay-|flicker-)/.test(bare)
}
const gclassPlayHasClass = (classes, name) => {
    if (classes.includes(name)) return true
    for (const bp of bpNames()) {
        if (classes.includes(`${bp}:${name}`) && isBreakpointActive(bp)) return true
    }
    return false
}
const gclassPlayActivePrefixed = (classes, prefix) => {
    let best = null
    let bestPx = -2
    for (const c of classes) {
        let bp = null
        let core = c
        const m = c.match(bpPrefixRE())
        if (m) { bp = m[1]; core = m[2] }
        if (!core.startsWith(prefix)) continue
        if (bp && !isBreakpointActive(bp)) continue
        const px = bp ? bpMap()[bp] : -1
        if (px > bestPx) { best = c; bestPx = px }
    }
    return best
}
const gclassPlayNumber = (classes, prefix, fallback) => {
    const match = gclassPlayActivePrefixed(classes, prefix)
    if (!match) return fallback
    const idx = match.indexOf(prefix)
    const n = Number(match.slice(idx + prefix.length))
    return Number.isNaN(n) ? fallback : n
}
const gclassPlayEase = (classes) => {
    const match = gclassPlayActivePrefixed(classes, "ease-")
    if (!match) return defaults.ease
    const idx = match.indexOf("ease-")
    return match.slice(idx + "ease-".length) || defaults.ease
}
const gclassPlayTiming = (classes) => ({
    delay: gclassPlayNumber(classes, "priority-", 0) * defaults.spawnDelayMultiplier
        + gclassPlayNumber(classes, "delay-", 0),
    duration: gclassPlayNumber(classes, "time-", 1),
    ease: gclassPlayEase(classes),
})
const gclassPlayLoopCtx = (classes) => ({
    edelay: gclassPlayNumber(classes, "edelay-", defaults.effectDelay),
    amount: gclassPlayNumber(classes, "amount-", defaults.effectOffset),
    etime: gclassPlayNumber(classes, "etime-", defaults.effectDuration),
    ease: gclassPlayEase(classes),
    time: gclassPlayNumber(classes, "time-", 20),
    mH: gclassPlayNumber(classes, "marquee-horizontal-offset-", 0),
    mV: gclassPlayNumber(classes, "marquee-vertical-offset-", 0),
    radiateZ: gclassPlayNumber(classes, "radiate-z-", null),
})
const gclassPlayComputeTo = (from) => {
    const to = {}
    for (const [key] of Object.entries(from || {})) {
        if (key === "opacity") to[key] = 1
        else if (key === "filter") to[key] = "blur(0px)"
        else if (key === "clipPath") to[key] = "inset(0% 0% 0% 0%)"
        else if (key === "drawSVG") to[key] = "100%"
        else to[key] = key.startsWith("scale") ? 1 : 0
    }
    return to
}
const gclassPlayGranularity = (classes) => {
    if (gclassPlayHasClass(classes, "lines")) return "lines"
    if (gclassPlayHasClass(classes, "words")) return "words"
    if (gclassPlayHasClass(classes, "letter")) return "chars"
    return "words"
}
const gclassPlaySplits = new WeakMap()
const gclassPlayGetSplit = (el, gran) => {
    let s = gclassPlaySplits.get(el)
    if (s && s._gcGranularity === gran) return s
    if (s) {
        try { s.revert() } catch {}
        gclassPlaySplits.delete(el)
    }
    s = new SplitText(el, {
        type: gran,
        linesClass: "gsap-line",
        wordsClass: "gsap-word",
        charsClass: "gsap-char",
    })
    s._gcGranularity = gran
    gclassPlaySplits.set(el, s)
    return s
}
const gclassPlayStyleParts = (parts, gran) => {
    for (const part of parts) {
        part.style.willChange = "transform, opacity"
        if (gran === "chars" || gran === "words") part.style.display = "inline-block"
    }
}
const gclassPlayRevertSplit = (el, s) => {
    try { s.revert() } catch {}
    if (gclassPlaySplits.get(el) === s) gclassPlaySplits.delete(el)
}
const gclassPlaySplitSpawn = (el, entry, classes, delay, dur, ease) => {
    const gran = gclassPlayGranularity(classes)
    // SplitText recurses into child elements and its revert() rewrites
    // innerHTML, which recreates framework-managed children. Mixed content
    // uses a text-node-only split instead so listeners survive.
    // A previous pass killed before its onComplete can leave its spans behind.
    if (el._gcSafeSplit) {
        el._gcSafeSplit.unwrap()
        el._gcSafeSplit = null
    }
    const safe = el.children.length ? splitTextNodes(el, gran) : null
    if (safe) el._gcSafeSplit = safe
    const s = safe ? null : gclassPlayGetSplit(el, gran)
    const releaseSafe = () => {
        safe.unwrap()
        if (el._gcSafeSplit === safe) el._gcSafeSplit = null
    }
    const parts = safe ? safe.parts : (s[gran] || [])
    if (!parts.length) {
        if (safe) releaseSafe()
        return null
    }
    if (!safe) gclassPlayStyleParts(parts, gran)

    const requestedStagger = gclassPlayNumber(classes, "stagger-", null)
    let stagger, duration
    if (requestedStagger != null) {
        stagger = requestedStagger
        duration = Math.max(dur - stagger * (parts.length - 1), defaults.minTextPartDuration)
    } else {
        duration = Math.min(dur, Math.max(dur / 3, defaults.minTextPartDuration))
        stagger = parts.length > 1 ? (dur - duration) / (parts.length - 1) : 0
    }

    let effFrom = entry.from || {}
    if (hasRandom(el)) {
        const rnd = randomVars(el)
        if (Object.keys(rnd).length) effFrom = { ...effFrom, ...rnd }
    }
    const noRevert = gclassPlayHasClass(classes, "no-revert")
    return gsap.fromTo(parts, effFrom, {
        ...gclassPlayComputeTo(effFrom), ease, duration, delay, stagger,
        onComplete: () => {
            if (safe) releaseSafe()
            else if (!noRevert) gclassPlayRevertSplit(el, s)
        },
        onInterrupt: () => {
            if (safe) releaseSafe()
        },
    })
}
const gclassPlayTypewriterSplit = (el, classes, delay, dur, ease) => {
    // Same typing visual, but text-node-only for mixed content so child
    // elements keep their identity and listeners.
    if (el.children.length) return typewriterTextNodes(el, dur, delay, ease)
    const gran = gclassPlayGranularity(classes)
    const s = gclassPlayGetSplit(el, gran)
    const parts = s[gran] || []
    if (!parts.length) return null
    gclassPlayStyleParts(parts, gran)
    const perChar = dur / Math.max(parts.length, 1)
    const noRevert = gclassPlayHasClass(classes, "no-revert")
    return gsap.fromTo(parts, { opacity: 0 }, {
        opacity: 1,
        ease,
        duration: Math.min(defaults.typewriterSplitCharDuration, perChar),
        delay,
        stagger: perChar,
        onComplete: () => {
            if (!noRevert) gclassPlayRevertSplit(el, s)
        },
    })
}
const gclassPlayFindEntry = (all, name) => {
    const entry = all.find((a) => a.sel === "." + name)
    if (entry) return { entry, text: false }
    if (name.startsWith(TEXT_PREFIX)) {
        const baseName = name.slice(TEXT_PREFIX.length)
        const base = all.find((a) => a.sel === "." + baseName)
        if (base?.play && !base.typewriter && base.text !== false) {
            return { entry: base, text: true }
        }
    }
    return null
}
const gclassPlayResolveTargets = (target) => {
    const out = []
    const add = (value) => {
        if (value == null) return
        if (typeof value === "string") {
            const raw = value.trim()
            if (!raw) return
            let found = []
            const simple = /^[A-Za-z_][\w-]*$/.test(raw)
            if (simple) {
                const byId = document.getElementById(raw)
                if (byId) found = [byId]
                if (!found.length) {
                    try { found = [...document.querySelectorAll("." + raw)] } catch {}
                }
            }
            if (!found.length) {
                try { found = [...document.querySelectorAll(raw)] } catch {}
            }
            for (const el of found) {
                if (el?.nodeType === 1 && !out.includes(el)) out.push(el)
            }
            return
        }
        if (value.current) {
            add(value.current)
            return
        }
        if (value.nodeType === 1) {
            if (!out.includes(value)) out.push(value)
            return
        }
        if (typeof value.length === "number") {
            for (const item of value) add(item)
        }
    }
    add(target)
    return out
}
const gclassPlayTokens = (args) => {
    const tokens = []
    const walk = (value) => {
        if (value == null) return
        if (Array.isArray(value)) {
            value.forEach(walk)
            return
        }
        if (typeof value === "string") {
            value.split(/[\s,]+/).forEach((part) => {
                const name = part.trim().replace(/^\.+/, "")
                if (name) tokens.push(name)
            })
            return
        }
        walk(String(value))
    }
    args.forEach(walk)
    return [...new Set(tokens)]
}
const gclassPlayWithModifiers = (el, modifiers, fn) => {
    const added = []
    for (const m of modifiers) {
        if (!el.classList.contains(m)) {
            el.classList.add(m)
            added.push(m)
        }
    }
    try {
        return fn()
    } finally {
        for (const m of added) el.classList.remove(m)
    }
}
const gclassPlayOne = (el, spec, classes) => {
    const { entry, text } = spec
    const timing = gclassPlayTiming(classes)

    if (entry.play) {
        if (text) {
            const tween = gclassPlaySplitSpawn(el, entry, classes, timing.delay, timing.duration, timing.ease)
            if (hasGClass(el, "flicker")) attachFlicker(el, timing.delay, timing.duration, timing.ease)
            return tween
        }
        if (entry.typewriter) {
            const elEase = gclassPlayActivePrefixed(classes, "ease-") ? gclassPlayEase(classes) : "none"
            if (entry.typewriterSplit) {
                const tween = gclassPlayTypewriterSplit(el, classes, timing.delay, timing.duration, elEase)
                el._spawnTween = tween
                return tween
            }
            const tween = typewriter(el, stashText(el), timing.duration, timing.delay, elEase)
            el.typewriter = tween
            return tween
        }
        const tween = invokePlay(entry, el, timing.delay, timing.duration, timing.ease)
        el._spawnTween = tween
        return tween
    }

    if (entry.build) {
        const key = entry.key || entry.sel.slice(1)
        el[key]?.kill()
        const tween = entry.build(el, gclassPlayLoopCtx(classes))
        if (!tween) return null
        if (entry.loop !== false) tween.repeat(-1)
        el[key] = tween
        return tween
    }
    return null
}

/**
 * Imperatively play one or more GClass animation classes on a target.
 * `target` accepts an element, a ref (`{ current }`), a CSS selector, a raw id,
 * or a raw class name. `classes` may be one string (`"spawn-up float"`), an
 * array, or multiple arguments. Returns the tween/timeline, or an array when
 * more than one tween is created. Does not require initAnimations().
 */
export function gclassPlay(target, ...classArgs) {
    if (typeof document === "undefined") return null
    registerPlugins()
    const els = gclassPlayResolveTargets(target)
    if (!els.length) {
        console.warn("[gclassPlay] target not found", target)
        return null
    }
    const tokens = gclassPlayTokens(classArgs)
    if (!tokens.length) {
        console.warn("[gclassPlay] no animation classes supplied")
        return null
    }

    const { all } = normalize(customAnims)
    const specs = []
    const modifiers = []
    for (const token of tokens) {
        const spec = gclassPlayFindEntry(all, token)
        if (spec) specs.push(spec)
        else if (gclassPlayIsModifier(token)) modifiers.push(token)
        else console.warn(`[gclassPlay] no animation found for class "${token}"`)
    }
    if (!specs.length) return null

    const hasSpawn = specs.some(({ entry }) => entry.play)
    const results = []
    for (const el of els) {
        if (isIgnored(el)) continue
        const classes = [...el.classList, ...modifiers]
        if (reducedMotionNow() && gclassPlayHasClass(classes, "reduced")) continue

        const played = gclassPlayWithModifiers(el, modifiers, () => {
            if (hasSpawn) {
                el._spawnTween?.kill?.()
                el.typewriter?.kill?.()
            }
            const created = []
            for (const spec of specs) {
                const tween = gclassPlayOne(el, spec, classes)
                if (tween) created.push(tween)
            }
            return created
        })
        results.push(...played)
    }
    if (!results.length) return null
    return results.length === 1 ? results[0] : results
}

export default function initListeners(root = document, throttlePerFrame) {
    // overload: initListeners(1) -> throttle only, root defaults to document
    if (typeof root === 'number') {
        throttlePerFrame = root
        root = document
    }
    throttlePerFrame = Number(throttlePerFrame) || 0 // 0 = no throttling (default)
    // Every plugin the engine can emit a tween for is registered HERE, once,
    // rather than at module scope in Animations.js. Two reasons:
    //   1. package.json declares "sideEffects": false, so a consumer bundler
    //      is told it may drop a module that only registers plugins on import.
    //      Module-scope registration + that flag = silently un-registered
    //      plugins and runtime crashes in someone else's app.
    //   2. Importing the package for helpers alone stays free of side effects.
    // TextPlugin/SplitText are also in this call for the sake of one obvious
    // list; registerPlugins() owns the remaining five.
    gsap.registerPlugin(TextPlugin, ScrollTrigger, SplitText)
    registerPlugins()
    // Re-normalize per init so runtime customAnims.push() is picked up (beta.22)
    const { all: animAll, spawnConfigs, loopConfigs } = normalize(customAnims)

    // helper to scope queries to root (for boot screen: only boot-up subtree animates during boot)
    // Also drops anything inside an opt-out subtree (data-gsap-ignore / .no-gclass).
    const qAll = (sel) => {
        if (root === document || root === document.documentElement || root === document.body) return gsap.utils.toArray(sel).filter(el => !isIgnored(el))
        if (sel === "body *") return gsap.utils.toArray(root.querySelectorAll("*")).filter(el => !isIgnored(el))
        try {
            const els = [...(root.querySelectorAll ? root.querySelectorAll(sel) : [])]
            if (root.matches?.(sel)) els.unshift(root)
            // handle comma selectors where root itself may match one part
            return els.filter(el => !isIgnored(el))
        } catch { return gsap.utils.toArray(sel).filter(el => !isIgnored(el)) }
    }
    // breakpoint-aware helpers (s/m/l/xl) - s/m/l avoids Tailwind sm/md/lg collision
    const mm = gsap.matchMedia()
    const breakpointContexts = [] // track mm contexts for teardown
    const getGateBpForSel = (el, sel) => {
        const base = sel.slice(1)
        for (const bp of bpNames()) if (el.classList.contains(`${bp}:${base}`)) return bp
        return null
    }
    const getElGateBp = (el) => {
        for (const c of el.classList) {
            const m = c.match(bpPrefixRE())
            if (m) return m[1]
        }
        return null
    }
    const runWithBreakpoint = (el, fn) => {
        const bp = getElGateBp(el)
        if (!bp) { fn(); return }
        const mq = mqForBp(bp)
        const ret = mm.add(mq, fn)
        breakpointContexts.push(ret)
    }
    const runWithBreakpointForSel = (el, sel, fn) => {
        const bp = getGateBpForSel(el, sel)
        if (!bp) { fn(); return }
        const mq = mqForBp(bp)
        const ret = mm.add(mq, fn)
        breakpointContexts.push(ret)
    }
    // All elements that have base OR any bp:base (regardless of active) - for mm registration
    const qAllAllVariants = (sel) => {
        const base = sel.slice(1)
        // include base + any variant
        const all = qAll("body *")
        return all.filter(el => el.classList.contains(base) || bpNames().some(bp => el.classList.contains(`${bp}:${base}`)))
    }
    // Active-only view (used for order calculations that must reflect current viewport)
    const qAllActive = wrapQAll(qAll)

    // --- Per-run bookkeeping (never write this to the DOM) --------------------
    // These replace the old data-gsap-* tags on consumer nodes. They are
    // discarded with the run, exactly like the attributes were on teardown.
    // WeakSet: teardown already tracks listeners, loops, css tweens and scroll
    // triggers in its own arrays, so these only need to answer "seen yet?".
    const setupEls = new WeakSet()        // was data-gsap-setup
    const scrolledEls = new WeakSet()     // was data-gsap-scroll
    const pinnedEls = new WeakSet()       // was data-gsap-pinned
    const scrollDrivenEls = new WeakSet() // was data-gsap-scroll-driven
    // Strong sets on purpose: teardown walks these to kill `_gcAnims` and drop
    // `_appeared`. (WeakSets are not iterable, so they cannot be swept.)
    const gcEls = new Set()               // was data-gsap-gc
    const appearedEls = new Set()

    const registeredListeners = []
        const onCompleteTweens = []
        const addListener = (el, type, fn) => {
            el.addEventListener(type, fn)
            registeredListeners.push({ el, type, fn })
        }
        // --- Breakpoint-aware modifiers (amount-N, time-N, priority-N, etc.) --------
        // Supports `m:amount-20`, `l:time-2`, `xl:ease-bounce` etc.
        // Mobile-first: larger active breakpoint wins over smaller/base.
        // e.g. class="amount-10 m:amount-20 l:amount-30" -> 10@xs/s, 20@m, 30@l/xl
        const getActivePrefixedClass = (el, prefix) => {
            let best = null
            let bestPx = -2
            for (const c of el.classList) {
                let bp = null
                let core = c
                const m = c.match(bpPrefixRE())
                if (m) { bp = m[1]; core = m[2] }
                if (!core.startsWith(prefix)) continue
                if (bp && !isBreakpointActive(bp)) continue
                const px = bp ? bpMap()[bp] : -1 // base = -1, xs=475 etc.
                if (px > bestPx) { best = c; bestPx = px; }
            }
            return best
        }
        const extractNumber = (cls, prefix) => {
            const idx = cls.indexOf(prefix)
            if (idx === -1) return NaN
            return Number(cls.slice(idx + prefix.length))
        }
        const readClassNumber = (el, prefix, fallback) => {
            const match = getActivePrefixedClass(el, prefix)
            if (!match) return fallback
            const n = extractNumber(match, prefix)
            return Number.isNaN(n) ? fallback : n
        }
        const getEase = (el) => {
            const match = getActivePrefixedClass(el, "ease-")
            if (!match) return defaults.ease
            const idx = match.indexOf("ease-")
            return match.slice(idx + "ease-".length) || defaults.ease
        }

        // Reduced-motion support. `.reduced` is a per-element opt-out: when the
        // OS has "reduce motion" enabled, any element carrying `.reduced` is left
        // completely un-animated (its spawn/loop/click/scroll/setup all skip).
        const reducedMotion = () =>
            (typeof window !== "undefined" && window.matchMedia?.(`(prefers-reduced-motion: reduce)`)?.matches) ?? false
        const isReduced = (el) => reducedMotion() && hasGClass(el, "reduced")

        // `.preserve` keeps an already-rendered element (e.g. one that persists
        // in a shared layout across route changes) from being re-animated when
        // the Listeners setup re-runs. It applies to the element AND its
        // children: any preserved ancestor also suppresses animation on this
        // node. Two subtleties make this behave correctly:
        //   • markPreserved() tags the FULL preserve-ancestor chain, so a bare
        //     `.preserve` container without its own spawn class (a site header,
        //     say) still gets tagged when one of its children animates.
        //   • Suppression requires the element ITSELF to have been wired by a
        //     previous run (tracked in the module-scope `wiredEls`). Freshly
        //     mounted content under a preserved root therefore still plays its
        //     entrance - only DOM that survived from an earlier run stays frozen.
        const isPreserved = (el) => {
            if (!wiredEls.has(el)) return false
            for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
                if (node.classList.contains("preserve") && preservedEls.has(node)) return true
            }
            return false
        }
        const markPreserved = (el) => {
            for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
                if (node.classList.contains("preserve")) preservedEls.add(node)
            }
        }
        // True when el sits inside a `.preserve` root that a run has already
        // tagged. Such regions are frozen by design: later runs skip them, so
        // teardown must leave their visual state untouched too.
        const underPreservedRoot = (el) => {
            for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
                if (node.classList.contains("preserve") && preservedEls.has(node)) return true
            }
            return false
        }

        // `spawnConfigs` is derived from the config in Config.js (see top of
        // file). Adding/removing an entry there automatically re-wires every
        // spawn feature below: order, scroll, leave, appear and text variants.

        // Leave animations derive from spawnConfigs so adding an entry here
        // automatically enables its leave/exit reverse too (single source of truth).
        const findSpawn = (el) => {
            const direct = spawnConfigs.find(({ sel }) => elementMatchesSel(el, sel))
            if (direct) return direct
            // handle TEXT_PREFIX with optional bp: prefix (e.g. "m:spawn-text-spawn-up")
            for (const c of el.classList) {
                let base = c
                let bp = null
                const m = c.match(bpPrefixRE())
                if (m) { bp = m[1]; base = m[2] }
                if (!base.startsWith(TEXT_PREFIX)) continue
                if (bp && !isBreakpointActive(bp)) continue
                const found = spawnConfigs.find(({ sel }) => sel === "." + base.slice(TEXT_PREFIX_LEN))
                if (found) return found
            }
            return null
        }

        const isGhost = (el) => el?.dataset?.gsapGhost === "1"
        // Ghosts (leave proxies) must be ignored by every observer, so strip all
        // magic classes and tag them. Otherwise they get re-captured and re-animated.
        // NOTE: this attribute is allowed - the node is a detached ENGINE-created
        // clone, not consumer DOM, so no framework will ever hydrate it. Same for
        // `data-gsap-radiate` (Animations.js radiate) and `data-gsap-split`
        // (Animations.js splitPaths). Do not move these into sets.
        const markGhost = (el) => {
            el.classList.remove("leave", "appear")
            spawnConfigs.forEach(({ sel }) => el.classList.remove(sel.slice(1)))
            el.setAttribute("data-gsap-ghost", "1")
        }

        const leaveStates = new WeakMap()

        const captureLeave = (node) => {
            if (!hasGClass(node, "leave")) return
            const config = findSpawn(node)
            if (!config || config.typewriter) return
            leaveStates.set(node, {
                html: node.outerHTML,
                rect: node.getBoundingClientRect(),
                tween: node._spawnTween || node._scrollTween,
                from: config.from,
                ease: getEase(node),
                parent: node.parentNode,
                next: node.nextElementSibling,
                margin: getComputedStyle(node).margin,
                zIndex: getComputedStyle(node).zIndex,
            })
        }

                const flipStates = new WeakMap()
        // Elements currently being flipped (re-entrancy guard).
        const flipping = new WeakSet()

        // Document-relative bounds. getBoundingClientRect() is viewport-relative,
        // so its values shift by window scroll; using document coords keeps the
        // FLIP delta free of any scroll that happened between capture and play.
        const flipPos = (node) => {
            const r = node.getBoundingClientRect()
            return { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.width, h: r.height }
        }

        // Capture the element's first (resting) bounds. A later layout change
        // morphs from this snapshot to the live position - a vanilla FLIP.
        const captureFlip = (node) => {
            if (!hasGClass(node, "flip")) return
            const config = findSpawn(node)
            if (!config || config.typewriter) return
            if (flipping.has(node)) return
            flipStates.set(node, flipPos(node))
        }

        // Last = current bounds; Invert = delta to rewind to the captured
        // bounds; Play = fromTo(transform) back to 0 so the element slides
        // from its first position into its new layout spot.
        const playFlip = (node) => {
            // A new flip supersedes an in-flight one: just kill the old tween
            // and clear its transform so the rect below reads the true layout,
            // otherwise the leftover mid-flight transform compounds each time.
            if (node._flipTween) {
                node._flipTween.kill()
                node._flipTween = null
                gsap.set(node, { clearProps: "transform" })
                flipping.delete(node)
            }

            const old = flipStates.get(node)
            const cur = flipPos(node)
            // Re-anchor the baseline to the current layout; if we have no
            // previous state this is just an initial capture.
            flipStates.set(node, cur)
            if (!old) return

            const dx = Math.round(old.x - cur.x)
            const dy = Math.round(old.y - cur.y)
            if (!dx && !dy) return

            flipping.add(node)
            node._flipTween = gsap.fromTo(node,
                { x: dx, y: dy },
                {
                    x: 0, y: 0,
                    duration: readClassNumber(node, "time-", defaults.effectDuration),
                    ease: getEase(node),
                    onComplete: () => {
                        flipping.delete(node)
                        node._flipTween = null
                    },
                }
            )
        }

        // Animate every captured `.flip` element under a scope whose layout just
        // changed (called after reflow, so Flip reads the new bounds).
        const animateFlip = (scope) => {
            if (!scope) return
            gsap.utils.toArray(scope.querySelectorAll?.(".flip") || [])
                .forEach((el) => { if (el.isConnected) playFlip(el) })
        }


        const playLeave = (node) => {
            const snap = leaveStates.get(node)
            leaveStates.delete(node)
            if (!snap || node._leaving) return
            node._leaving = true
            // A running flicker would keep re-writing opacity and fight the
            // exit fade, so hand opacity back to the spawn tween first.
            node._flickerTween?.kill()
            delete node._flickerTween

            // Hold the removed node's layout space during the leave animation so
            // the content below doesn't jump up the instant it's removed. The
            // node is re-attached as a fixed ghost (out of layout), so without
            // this placeholder everything beneath snaps into place before the
            // exit finishes. The spacer is dropped once the leave completes.
            const placeSpacer = (snap) => {
                if (!snap.parent || snap.parent.nodeType !== 1) return null
                const spacer = document.createElement("div")
                spacer.style.cssText = `box-sizing:border-box;width:${snap.rect.width}px;height:${snap.rect.height}px;`
                if (snap.margin) spacer.style.margin = snap.margin
                // The captured `next` sibling may itself have been removed by the
                // time this runs (e.g. several siblings leave together). Only use
                // it as an anchor if it's still a live child; otherwise append.
                const next = snap.next && snap.next.parentNode === snap.parent ? snap.next : null
                snap.parent.insertBefore(spacer, next)
                return spacer
            }

            // True reverse of the real tween. If the node was already removed
            // (external removal), re-attach that same element fixed at its last
            // position so the reversed tween is actually visible. Observer-facing
            // classes are stripped so the re-attach can't re-trigger enter/leave.
            if (snap.tween) {
                const reattached = !node.isConnected
                const spacer = reattached ? placeSpacer(snap) : null
                if (reattached) {
                    node.classList.remove("leave", "appear", "scroll", "scroll-progress")
                    node.style.cssText = `position:fixed;z-index:${snap.zIndex};left:${snap.rect.left}px;top:${snap.rect.top}px;
                        width:${snap.rect.width}px;height:${snap.rect.height}px;margin:0;`
                    document.body.appendChild(node)
                }
                snap.tween.reverse()
                snap.tween.eventCallback("onReverseComplete", () => {
                    if (reattached) node.remove()
                    else node.style.display = "none"
                    spacer?.remove()
                })
                return
            }

            // Fallback: no tween captured -> clone a ghost and animate to the
            // spawn's "from" state (best-effort reverse).
            const ghost = document.createElement("div")
            ghost.innerHTML = snap.html
            const g = ghost.firstElementChild
            g.classList.remove("leave", "appear", "scroll", "scroll-progress")
            g.style.cssText = `position:fixed;z-index:${snap.zIndex};left:${snap.rect.left}px;top:${snap.rect.top}px;
                width:${snap.rect.width}px;height:${snap.rect.height}px;margin:0;`
            document.body.appendChild(g)
            const spacer = placeSpacer(snap)

            gsap.to(g, {
                ...snap.from,
                duration: defaults.effectDuration,
                ease: snap.ease || defaults.ease,
                onComplete: () => { g.remove(); spacer?.remove() },
            })
        }

        const collectLeave = (node) => {
            if (!node || node.nodeType !== 1) return []
            if (node.classList && hasGClass(node, "leave")) return [node]
            // also consider bp:leave variants - fallback to manual filter
            const found = gsap.utils.toArray(node.querySelectorAll?.(".leave") || [])
            // add bp:leave matches
            qAll("body *").filter(el => hasGClass(el, "leave") && node.contains?.(el) && !found.includes(el)).forEach(el => found.push(el))
            // check for bp:leave on node itself via manual scan if not in found
            if (hasGClass(node, "leave") && !found.includes(node)) found.unshift(node)
            return found
        }

        // Refresh the cached rect to the element's RESTING position (after its
        // spawn transform settles), so re-attaching the leave ghost doesn't snap.
        const refreshLeaveRect = (el) => {
            const s = leaveStates.get(el)
            if (s) {
                s.rect = el.getBoundingClientRect()
                // The spawn tween is created AFTER captureLeave (which runs on
                // node-insert). Pick it up here so a later leave can reverse the
                // real tween (fading + counting back down) instead of a bare ghost.
                s.tween = el._spawnTween || el._scrollTween || s.tween
            }
        }

        // Selector covering every spawn/expand class plus its auto-generated
        // `.spawn-text-*` variant. Queried fresh inside getOrderDelay because the
        // captured set must always reflect the current DOM (dynamically added or
        // SplitText text elements can otherwise be missed, breaking their order).
        const orderSelector = () =>
            spawnConfigs.map(({ sel }) => sel).join(",") + "," +
            spawnConfigs.map(({ sel }) => "." + TEXT_PREFIX + sel.slice(1)).join(",")

        const getOrderDelay = (el, priority) => {
            const samepri = qAllActive(orderSelector())
                .filter((e) => {
                    if (!hasGClass(e, "order")) return false
                    const match = [...e.classList].find(p => p.startsWith("priority-"))
                    return (match ? Number(match.split("-")[1]) : 0) === priority
                })
            let order = samepri.indexOf(el)
            if (hasGClass(el, "reverse")) {
                order = samepri.length - 1 - order
            }
            return order / defaults.orderDivide
        }

        const readTiming = (el) => {
            const priority = readClassNumber(el, "priority-", 0)
            // `.delay-N` (beta.24) is a plain additive offset applied AFTER the
            // order/priority delay, so it composes with both rather than
            // replacing them: `order delay-2` shifts the stagger 2s later,
            // `priority-3 delay-1` likewise. Previously `delay` was promised in
            // the Config.js schema comment but no code read it.
            const extra = readClassNumber(el, "delay-", 0)
            return {
                delay: (hasGClass(el, "order")
                    ? getOrderDelay(el, priority)
                    : priority * defaults.spawnDelayMultiplier) + extra,
                duration: readClassNumber(el, "time-", 1),
                ease: getEase(el),
            }
        }

        // --- on-<kind>-complete-* handling ------------------------------------
        // Triggered when a spawn / loop / click tween finishes. The class names a
        // function to call, or (via `-anim-<name>`) an animation to play once.
        //   on-spawn-complete-<fn>          on-spawn-complete-anim-<anim>
        //   on-loop-complete-<fn>           on-loop-complete-anim-<anim>
        //   on-click-complete-<fn>          on-click-complete-anim-<anim>
        const playNamed = (el, name) => {
            const entry = animAll.find((a) => a.sel === "." + name)
            if (!entry) return
            // `.complete-time-N` / `.complete-delay-N` override the triggered
            // animation's duration / delay. They apply to spawn-style entries
            // (passed into `play`); loop entries define their own duration, so
            // only the delay is applied to them.
            const delay = readClassNumber(el, "complete-delay-", 0)
            const dur = readClassNumber(el, "complete-time-", 1)
            const tween = entry.play
                ? invokePlay(entry, el, delay, dur, getEase(el))
                : entry.build(el, readLoopCtx(el))
            if (!tween) return
            if (!entry.play) tween.delay(delay)
            el[name] = tween
            onCompleteTweens.push(tween)
        }
        const fireOnComplete = (el, kind) => {
            const prefix = `on-${kind}-complete-`
            const cls = [...el.classList].find((c) => c.startsWith(prefix))
            if (!cls) return
            const val = cls.slice(prefix.length)
            if (val.startsWith("anim-")) playNamed(el, val.slice(5))
            else {
                const fn = resolveHandler(val)
                if (fn) fn(el)
            }
        }

        const scrollTriggers = []
        // Derives the fully-visible twin of a spawn's `from` state. drawSVG is
        // inverted relative to the numeric default: its HIDDEN value is 0%, so
        // the drawn end state is the full stroke.
        const computeTo = (from) => {
            const to = {}
            for (const [key] of Object.entries(from || {})) {
                if (key === "opacity") to[key] = 1
                else if (key === "filter") to[key] = "blur(0px)"
                else if (key === "clipPath") to[key] = "inset(0% 0% 0% 0%)"
                else if (key === "drawSVG") to[key] = "100%"
                else to[key] = key.startsWith("scale") ? 1 : 0
            }
            return to
        }

        // SplitText: `.spawn-text-<spawn/expand>` splits the element's text into
        // chars (or words/lines) and animates each part with the same `from`
        // state as its base spawn config. Granularity is chosen via an extra
        // `.words` / `.lines` class (default `chars`). Per-part stagger is set
        // with `stagger-N`.
        const textSplits = []
        const splitCache = new WeakMap()
        const RTL_RE = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
        const isRTLText = (el) => RTL_RE.test(el.textContent || "")
        // Split granularity. Explicit `.lines` / `.words` override everything;
        // `.letter` opts back into the per-character mode (the old
        // default). Default (no class) is per-WORD: far fewer split nodes, so
        // the per-part spawn is much cheaper to animate and paint.
        const getGranularity = (el) => {
            if (hasGClass(el, "lines")) return "lines"
            if (hasGClass(el, "words")) return "words"
            if (hasGClass(el, "letter")) return "chars"
            return "words"
        }
        // Cursive RTL scripts (Arabic/Persian) render each letter as a distinct
        // glyph and join neighbours during text shaping. Naively splitting at
        // char level puts each letter in its own span, breaking those joins so
        // words look disconnected/isolated (and for single-word strings would
        // collapse into one part). Instead we use GSAP's splitArabicText trick:
        // split into words first, then re-wrap every letter in its own span,
        // injecting Zero-Width-Joiners so neighbours stay connected while each
        // letter remains individually animatable.
        const RTL_NON_JOINABLE = /[اأإآدذرزوؤءة]/
        const RTL_DIACRITICS = /[\u064B-\u065F\u0670]/g
        // Spacing-only characters (the Persian half-space ZWNJ, a literal ZWJ and
        // whitespace) must not become tween targets; they are kept as inert text
        // nodes so the natural gap is preserved and never animated.
        const RTL_JOIN_BREAK = /[\u200C\u200D\s]/
        // A real Arabic/Persian joining letter. Any other visible character -
        // Latin, digits, punctuation (، ؟ ؛ . ! …) - is NOT a joining letter: it
        // must not give the preceding letter a trailing Zero-Width-Joiner (which
        // would render it in its connecting form instead of its correct END form),
        // but it should still be split into its own span so it animates too.
        const RTL_LETTER = /[\u0621-\u064A\u066E-\u06D5\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
        const getRTLCharSplit = (el) => new SplitText(el, {
            type: "words",
            linesClass: "gsap-line",
            wordsClass: "gsap-word",
            charsClass: "gsap-char",
            onSplit(self) {
                const ZWJ = "\u200D"
                const connects = (s) => !RTL_NON_JOINABLE.test(s.replace(RTL_DIACRITICS, "").slice(-1))
                self.chars.length = 0
                self.words.forEach((wordEl) => {
                    const chars = Array.from(wordEl.textContent)
                    const segs = []   // { text, brk:true=spacing, letter:false=punctuation }
                    let i = 0
                    while (i < chars.length) {
                        const c = chars[i]
                        if (RTL_JOIN_BREAK.test(c)) {
                            segs.push({ text: c, brk: true })
                            i++
                            continue
                        }
                        if (!RTL_LETTER.test(c)) {
                            segs.push({ text: c, brk: false, letter: false })
                            i++
                            continue
                        }
                        let g = c
                        if (c === "\u0644" && i + 1 < chars.length) {
                            let j = i + 1
                            let d = ""
                            while (j < chars.length && RTL_DIACRITICS.test(chars[j])) d += chars[j++]
                            if (j < chars.length && /[\u0622\u0623\u0625\u0627]/.test(chars[j])) {
                                g += d + chars[j]
                                i = j
                            }
                        }
                        while (i + 1 < chars.length && RTL_DIACRITICS.test(chars[i + 1])) {
                            g += chars[i + 1]
                            i++
                        }
                        i++
                        segs.push({ text: g, brk: false, letter: true })
                    }
                    wordEl.textContent = ""
                    let prevConnectable = false
                    segs.forEach((seg, si) => {
                        if (seg.brk) {
                            // keep spacing as an inert text node: it preserves the
                            // natural gap and never becomes a tween target
                            wordEl.appendChild(document.createTextNode(seg.text))
                            prevConnectable = false
                            return
                        }
                        if (!seg.letter) {
                            // visible non-letter (punctuation/digit/…): animate it
                            // as its own span but it never joins, and it ends the
                            // current run so the next letter can't connect to it
                            const pEl = document.createElement("div")
                            pEl.style.display = "inline-block"
                            pEl.className = "gsap-char"
                            pEl.textContent = seg.text
                            wordEl.appendChild(pEl)
                            self.chars.push(pEl)
                            prevConnectable = false
                            return
                        }
                        const connectable = connects(seg.text)
                        let s = seg.text
                        if (prevConnectable) s = ZWJ + s
                        const nextIsLetter = si + 1 < segs.length && segs[si + 1].letter
                        if (nextIsLetter && connectable) s += ZWJ
                        const charEl = document.createElement("div")
                        charEl.style.display = "inline-block"
                        charEl.className = "gsap-char"
                        charEl.textContent = s
                        wordEl.appendChild(charEl)
                        self.chars.push(charEl)
                        prevConnectable = connectable
                    })
                })
                self.words.forEach((w) => w.replaceWith(...w.childNodes))
                self.words.length = 0
            },
        })

        // Flex targets can't be split directly: the split parts would become
        // flex ITEMS, so justify-content/gap would apply per letter, whitespace-
        // only text nodes stop rendering (spaces vanish) and line grouping reads
        // garbage. Loose text runs are therefore pre-wrapped in plain block
        // divs - real boxes with normal inline flow inside - and the wrappers
        // are undone whenever the split reverts. Non-text children (icons etc.)
        // stay put, keeping their own flex-item status and the gaps around them.
        const wrapFlexTarget = (el) => {
            if (!/^(inline-)?flex$/.test(getComputedStyle(el).display)) return null
            const wrappers = []
            let run = []
            const flush = () => {
                if (!run.length) return
                const w = document.createElement("div")
                el.insertBefore(w, run[0])
                run.forEach((n) => w.appendChild(n))
                wrappers.push(w)
                run = []
            }
            ;[...el.childNodes].forEach((n) => {
                if (n.nodeType === 3 && n.textContent.trim()) run.push(n)
                else flush()
            })
            flush()
            if (!wrappers.length) return null
            return () => wrappers.forEach((w) => {
                while (w.firstChild) el.insertBefore(w.firstChild, w)
                w.remove()
            })
        }

        // Revert a SplitText instance AND undo any flex pre-wrapping made for
        // it. Every revert path funnels through here so wrappers can't leak.
        const revertSplitInstance = (s) => {
            s.revert()
            s._gcFlexUnwrap?.()
        }

        const getSplit = (el, gran) => {
            let s = splitCache.get(el)
            const rtlChars = gran === "chars" && isRTLText(el)
            const key = rtlChars ? "rtl-chars" : gran
            if (!s || s.granularity !== key) {
                if (s) revertSplitInstance(s)
                const hasN = el.textContent.includes('\n')
                // only set pre-wrap if element actually contains a newline, so \n renders without breaking other SplitText (flex/lines)
                if (hasN && el.style) el.style.whiteSpace = 'pre-wrap'
                s = rtlChars
                    ? getRTLCharSplit(el)
                    : new SplitText(el, {
                        type: gran,
                        reduceWhiteSpace: hasN ? false : undefined,
                        linesClass: "gsap-line",
                        wordsClass: "gsap-word",
                        charsClass: "gsap-char",
                        onSplit(self) {
                            // make \n actually break line DURING split (not just after revert)
                            for (const c of self.chars || []) {
                                if (c.textContent === '\n') {
                                    c.textContent = ''
                                    c.style.display = 'block'
                                    c.style.width = '100%'
                                    c.style.height = '0'
                                }
                            }
                            // also handle words split where \n is between words
                            for (const w of self.words || []) {
                                if (w.textContent.includes('\n')) {
                                    w.style.whiteSpace = 'pre-wrap'
                                }
                            }
                        }
                    })
                s._gcFlexUnwrap = wrapFlexTarget(el)
                s.granularity = key
                splitCache.set(el, s)
                textSplits.push(s)
            }
            return s
        }
        const getParts = (el, gran) => {
            const s = getSplit(el, gran)
            const parts = (gran === "chars" && isRTLText(el)) ? (s.chars || []) : (s[gran] || [])
            // Explicitly promote each part to its own compositing layer. Chromium
            // does this automatically for animated elements; Firefox is
            // conservative and otherwise repaints these inline-block parts on the
            // main thread every frame, which is what makes split-text lag there.
            // A: keep inline flow so <strong> etc stays inline during split
            for (let i = 0; i < parts.length; i++) {
                parts[i].style.willChange = "transform, opacity"
                if (gran === "chars" || gran === "words") parts[i].style.display = "inline-block"
            }
            return parts
        }

        // Collapse a split back into a single text node once the part-spawn
        // finishes. Unless the author opts out with `.no-revert`, this frees the
        // hundreds of per-letter elements so the browser stops reflowing them.
        const revertSplit = (el) => {
            if (hasGClass(el, "no-revert")) return
            const s = splitCache.get(el)
            if (!s) return
            splitCache.delete(el)
            const idx = textSplits.indexOf(s)
            if (idx !== -1) textSplits.splice(idx, 1)
            revertSplitInstance(s)
        }
        // The whole point of `.time-X` on a `.spawn-text-X` element is that the
        // FULL reveal (first part starting to last part finishing) takes X
        // seconds, no matter how many chars/words/lines it got split into.
        // GSAP staggered tweens actually finish at `duration + stagger * (n-1)`,
        // so `dur` can't be handed straight to `duration` as before - instead we
        // solve for `duration`/`stagger` together so they always sum to `dur`.
        // An explicit `.stagger-N` class is honored as-is; only `duration` is
        // back-solved in that case so the last part still lands on `dur`.
        const playText = (el, from, delay, dur, ease) => {
            const gran = getGranularity(el)
            // Mixed content: split only text nodes so child elements (and their
            // listeners) are never replaced by SplitText's innerHTML revert.
            // A previous pass killed mid-flight may have left its spans behind.
            if (el._gcSafeSplit) {
                el._gcSafeSplit.unwrap()
                el._gcSafeSplit = null
            }
            const safe = el.children.length ? splitTextNodes(el, gran) : null
            if (safe) el._gcSafeSplit = safe
            const releaseSafe = () => {
                safe.unwrap()
                if (el._gcSafeSplit === safe) el._gcSafeSplit = null
            }
            const parts = safe ? safe.parts : getParts(el, gran)
            if (!parts.length) {
                if (safe) releaseSafe()
                return
            }
            const requestedStagger = readClassNumber(el, "stagger-", null)
            let stagger, duration
            if (requestedStagger != null) {
                // Explicit stagger: honor it as-is, back-solve duration so the
                // last part still lands on `dur` (floored so motion stays visible
                // even if that pushes the true total slightly past `dur`).
                stagger = requestedStagger
                duration = Math.max(dur - stagger * (parts.length - 1), defaults.minTextPartDuration)
            } else {
                // No explicit stagger: keep each part's own duration a real,
                // visible chunk of time (not shrinking toward 0 as part count
                // grows) and shrink the STAGGER instead, so parts overlap more
                // as there are more of them but the whole reveal still finishes
                // at `dur`.
                duration = Math.min(dur, Math.max(dur / 3, defaults.minTextPartDuration))
                stagger = parts.length > 1 ? (dur - duration) / (parts.length - 1) : 0
            }
            // .randomize-*: per-PART roll (function values evaluate once per
            // target, so every char/word/line lands on its own pose); end
            // states recompute from the merged keys so new props tween to rest.
            let rnd = null
            if (hasRandom(el)) {
                rnd = randomVars(el)
                if (!Object.keys(rnd).length) rnd = null
            }
            const effFrom = { ...from, ...rnd }
            return gsap.fromTo(parts, effFrom, {
                ...computeTo(effFrom), ease, duration, delay, stagger,
                onComplete: () => {
                    if (hasGClass(el, "leave")) refreshLeaveRect(el)
                    if (safe) releaseSafe()
                    else revertSplit(el)
                    fireOnComplete(el, "spawn")
                },
                onInterrupt: () => {
                    if (safe) releaseSafe()
                },
            })
        }

        // Per-letter typewriter: split into chars and reveal each one in place,
        // one after another (stagger) so it reads like being typed, unlike the
        // single-stream TextPlugin `typewriter`. Already-typed chars stay visible.
        const playTypewriterSplit = (el, delay, dur, ease) => {
            // Same typing visual, text-node-only for mixed content.
            if (el.children.length) return typewriterTextNodes(el, dur, delay, ease)
            const gran = getGranularity(el)
            const parts = getParts(el, gran)
            if (!parts.length) return
            const perChar = dur / Math.max(parts.length, 1)
            return gsap.fromTo(parts, { opacity: 0 }, {
                opacity: 1,
                ease,
                duration: Math.min(defaults.typewriterSplitCharDuration, perChar),
                delay,
                stagger: perChar,
                onComplete: () => revertSplit(el),
            })
        }

        const textClsFor = (el) => [...el.classList].find(c => c.startsWith(TEXT_PREFIX))
        const isTextElement = (el) => {
            const cls = textClsFor(el)
            if (!cls) return false
            return !!spawnConfigs.find(({ sel }) => sel === "." + cls.slice(TEXT_PREFIX_LEN))
        }
        // Sticky-pin: hold the element fixed to the viewport across a scroll
        // range. The range is `progress-start-N` -> `progress-end-N` when those
        // classes are present (N = how many % into view to engage, and how far
        // out of view to release), else the full `top top` -> `bottom bottom`.
        const setupPin = (el) => {
            if (!hasGClass(el, "pin") || pinnedEls.has(el)) return
            const clamp = (n) => Math.min(100, Math.max(0, n))
            const startClass = readClassNumber(el, "progress-start-", null)
            const endClass = readClassNumber(el, "progress-end-", null)
            const start = startClass != null ? `top ${clamp(100 - startClass)}%` : "top top"
            const end = endClass != null ? `top ${clamp(100 - endClass)}%` : "bottom top"
            const t = ScrollTrigger.create({
                trigger: el,
                start,
                end,
                pin: true,
                pinSpacing: true,
                anticipatePin: 1,
            })
            pinnedEls.add(el)
            scrollTriggers.push(t)
        }

        // Pins inject spacers that shift everything below them, so they MUST be
        // created before any scroll/scroll-progress trigger measures its position.
        // Setting them up here (before the trigger pass below) keeps offsets correct
        // and lets the single ScrollTrigger.refresh() at the end reconcile layout.
        qAllAllVariants(".pin").forEach(el => runWithBreakpointForSel(el, ".pin", () => setupPin(el)))

        // Scroll-driven extras - class-driven ScrollTrigger behaviours that don't
        // fit the spawn/loop machinery (no `play`/`build`), handled like `.pin`:
        //   .parallax-N            - element drifts relative to scroll. N is a
        //                            speed factor: 1 = static, <1 = slower,
        //                            >1 = faster (opposite travel direction).
        //   .progress-bar/.scroll-fill - fill 0->100% across a scroll range
        //                            (scaleX, anchored left). progress-start-N /
        //                            progress-end-N / progress-reverse honored.
        //   .scroll-fade-bg         - lerp background-position across scroll
        //                            (needs a background larger than the box).
        //   .scroll-horizontal      - pinned section that pans its `.scroll-track`
        //                            child left across the pinned range.
        // (.clip-reveal and .curtain-* are spawn classes defined in Config.js,
        // so they flow through the normal spawn/scroll/appear/leave machinery.)
        const setupScrollDriven = (el) => {
            if (scrollDrivenEls.has(el)) return
            scrollDrivenEls.add(el)
            if (isReduced(el)) return
            const cls = [...el.classList]
            const clamp = (n) => Math.min(100, Math.max(0, n))

            const parallaxCls = getActivePrefixedClass(el, "parallax-")
            if (parallaxCls) {
                const factor = parseFloat(parallaxCls.slice(parallaxCls.indexOf("parallax-") + "parallax-".length)) || 1
                if (factor === 1) return
                const amt = (factor - 1) * 50
                const t = gsap.fromTo(el,
                    { yPercent: -amt },
                    {
                        yPercent: amt, ease: "none",
                        scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: true },
                    }
                )
                scrollTriggers.push(t.scrollTrigger)
                return
            }

            if (hasGClass(el, "progress-bar") || hasGClass(el, "scroll-fill")) {
                const startClass = readClassNumber(el, "progress-start-", null)
                const endClass = readClassNumber(el, "progress-end-", null)
                // `.progress-reverse` runs the fill in reverse (full -> empty).
                // GSAP's ScrollTrigger has no `reversed` config; swap the from/to
                // so the scrub maps in the opposite direction instead.
                const reverse = hasGClass(el, "progress-reverse")
                const t = gsap.fromTo(el,
                    { scaleX: reverse ? 1 : 0 },
                    {
                        scaleX: reverse ? 0 : 1, ease: "none", transformOrigin: "left center",
                        scrollTrigger: {
                            trigger: el,
                            start: startClass != null ? `top ${clamp(100 - startClass)}%` : "top bottom",
                            end: endClass != null ? `top ${clamp(100 - endClass)}%` : "bottom top",
                            scrub: true,
                        },
                    }
                )
                scrollTriggers.push(t.scrollTrigger)
                return
            }

            if (hasGClass(el, "scroll-fade-bg")) {
                const t = gsap.fromTo(el,
                    { backgroundPosition: "0% 0%" },
                    {
                        backgroundPosition: "100% 100%", ease: "none",
                        scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: true },
                    }
                )
                scrollTriggers.push(t.scrollTrigger)
                return
            }

            if (hasGClass(el, "scroll-horizontal")) {
                const track = el.querySelector(".scroll-track")
                if (!track) return
                const getAmount = () => track.scrollWidth - el.clientWidth
                const t = gsap.to(track, {
                    x: () => -getAmount(), ease: "none",
                    scrollTrigger: {
                        trigger: el,
                        start: "top top",
                        end: () => `+=${getAmount()}`,
                        pin: true,
                        scrub: 1,
                        anticipatePin: 1,
                        invalidateOnRefresh: true,
                    },
                })
                scrollTriggers.push(t.scrollTrigger)
            }
        }
        qAll("body *").filter(el => hasGClass(el,"progress-bar") || hasGClass(el,"scroll-fill") || hasGClass(el,"scroll-fade-bg") || hasGClass(el,"scroll-horizontal") || [...el.classList].some(c=>c.startsWith("parallax-") || bpNames().some(bp=>c.startsWith(`${bp}:parallax-`)))).forEach(el => setupScrollDriven(el))

        // Scroller resolution: a `.scroll`/`.scroll-progress` element inside a
        // `.scroll-frame` container binds its trigger to THAT box instead of the
        // window. Innermost frame wins (`closest` walks up); no frame ancestor
        // keeps the default window scroller. The frame must be a real scroller
        // (fixed height + overflow auto/scroll) or its triggers never fire.
        const getScroller = (el) => {
            const frame = el.closest?.(".scroll-frame")
            return frame && frame !== el ? frame : undefined
        }

        // `.scroll`/`.scroll-progress` entrance animation, driven by ScrollTrigger.
        // Split out into a helper so DYNAMICALLY-added elements (e.g. pagination
        // rendered after a data fetch) get a trigger too, instead of only elements
        // already in the DOM at setup time. A `.scroll` element is owned by its
        // ScrollTrigger; `animateAppear` skips it so the entrance never double-fires.
        const setupScroll = (el) => {
            if (scrolledEls.has(el)) return
            if (isTextElement(el)) return
            if (isReduced(el)) return
            scrolledEls.add(el)
            const config = findSpawn(el)
            if (!config) return
            const { from, typewriter: isTypewriter, typewriterSplit, play } = config

            if (hasGClass(el, "scroll-progress")) {
                const ease = isTypewriter
                    ? ([...el.classList].find(c => c.startsWith("ease-"))?.split("-")[1] ?? "none")
                    : getEase(el)

                const to = {}
                for (const [key] of Object.entries(from || {})) {
                    if (key === "opacity") to[key] = 1
                    else if (key === "filter") to[key] = "blur(0px)"
                    else if (key === "text") to[key] = stashText(el)
                    else if (key === "clipPath") to[key] = "inset(0% 0% 0% 0%)"
                    else if (key === "drawSVG") to[key] = "100%"
                    else to[key] = key.startsWith("scale") ? 1 : 0
                }

                const startClass = readClassNumber(el, "progress-start-", null)
                const endClass = readClassNumber(el, "progress-end-", null)
                const clamp = (n) => Math.min(100, Math.max(0, n))
                // `.progress-reverse` runs the scrub in reverse (revealed -> hidden).
                // GSAP's ScrollTrigger ignores a `reversed` config; swap from/to so
                // the scrub maps in the opposite direction instead.
                const reverse = hasGClass(el, "progress-reverse")
                // .randomize-* applies to the HIDDEN start only (non-reverse):
                // a scrub's resting end must stay deterministic or the element
                // would sit permanently off-pose after being scrolled through.
                const rnd = !reverse && hasRandom(el) ? randomVars(el) : null
                const rndEnds = rnd ? randomEnds(Object.keys(rnd)) : null

                const tl = gsap.timeline({
                    scrollTrigger: {
                        trigger: el,
                        scroller: getScroller(el),
                        start: startClass != null ? `top ${clamp(100 - startClass)}%` : defaults.progressStart,
                        end: endClass != null ? `top ${clamp(100 - endClass)}%` : defaults.progressEnd,
                        scrub: true,
                    },
                })
                if (config.count) {
                    // Counter driven by scroll progress: count from `.spawn-num-N`
                    // to the target as the scrub advances (no opacity fade).
                    const { start, end, decimals } = countTargetVars(el)
                    const obj = { n: reverse ? end : start }
                    tl.fromTo(obj, { n: reverse ? end : start }, { n: reverse ? start : end, ease, onUpdate: () => { el.textContent = obj.n.toFixed(decimals) } }, 0)
                } else if (config.scramble) {
                    // Scramble driven by scroll progress: each top-level text
                    // run scrubs through garbage states (.progress-reverse
                    // swaps the endpoints). The generic from/to scrub can't
                    // express this (it only knows the numeric `from` keys),
                    // which is why the entry carries the scramble flag.
                    // .scramble-all has no empty state: its tween runs between
                    // identical endpoints so the scrub just drives the sweep.
                    // Same ease rule as play(): linear unless .ease-* present.
                    const { segs, chars, speed, revealDelay, rtl } = scrambleVars(el)
                    const all = el.classList.contains("scramble-all")
                    segs.forEach(({ t, text }) => {
                        if (all) {
                            tl.to(t,
                                { scrambleText: { text, chars, speed, revealDelay, rightToLeft: rtl }, ease }, 0)
                        } else {
                            tl.fromTo(t,
                                { scrambleText: { text: reverse ? text : "", chars } },
                                { scrambleText: { text: reverse ? "" : text, chars, speed, revealDelay, rightToLeft: rtl }, ease }, 0)
                        }
                    })
                } else if (typewriterSplit) {
                    // Mixed content can't be split for a scrub: SplitText's
                    // revert rewrites innerHTML and would recreate the child
                    // elements. Scrub the whole element instead.
                    const parts = el.children.length ? [el] : getParts(el, getGranularity(el))
                    if (parts.length) tl.fromTo(parts, { opacity: reverse ? 1 : 0 }, { opacity: reverse ? 0 : 1, ease })
                } else if (isTypewriter && el.children.length) {
                    // TextPlugin's `text` scrub writes innerHTML. Leave the text
                    // fully typed so child elements and their handlers survive.
                } else if (hasGClass(el, "fill-svg") && (hasGClass(el, "draw") || hasGClass(el, "draw-split"))) {
                    // fill-svg modifier for draw: stroke first, then fill, sequential scrub.
                    // For scrub the two phases are sequential tweens so scroll maps
                    // draw → fill. Reverse swaps order so unfill happens before undraw.
                    const fillEaseCls = [...el.classList].find(c => c.startsWith("fill-ease-"))
                    const fillEase = fillEaseCls ? fillEaseCls.slice("fill-ease-".length) : ease
                    const fillTimeCls = [...el.classList].find(c => c.startsWith("fill-time-"))
                    const fillDur = fillTimeCls ? Number(fillTimeCls.slice("fill-time-".length)) : 0.5
                    const drawDur = 1
                    // Ensure the hidden / revealed fill state is correct before scrub starts
                    gsap.set(el, { fillOpacity: reverse ? 1 : 0 })
                    if (!reverse) {
                        tl.fromTo(el, { drawSVG: "0%" , ...rnd }, { drawSVG: "100%" , ...rndEnds, ease, duration: drawDur })
                        tl.fromTo(el, { fillOpacity: 0 }, { fillOpacity: 1, ease: fillEase, duration: fillDur })
                    } else {
                        tl.fromTo(el, { fillOpacity: 1 }, { fillOpacity: 0, ease: fillEase, duration: fillDur })
                        tl.fromTo(el, { drawSVG: "100%" , ...rndEnds }, { drawSVG: "0%" , ...rnd, ease, duration: drawDur })
                    }
                } else {
                    tl.fromTo(el, { ...(reverse ? to : from), ...rnd }, { ...rndEnds, ...(reverse ? from : to), ease })
                }
                scrollTriggers.push(tl.scrollTrigger)
                return
            }

            if (!hasGClass(el, "scroll")) return
            const { delay, duration } = readTiming(el)
            const ease = isTypewriter
                ? ([...el.classList].find(c => c.startsWith("ease-"))?.split("-")[1] ?? "none")
                : getEase(el)

            const fullText = stashText(el)

            const enter = () => {
                if (el._scrollTween) el._scrollTween.kill()
                el._scrollTween = isTypewriter
                    ? (typewriterSplit
                        ? playTypewriterSplit(el, delay, duration, ease)
                        : typewriter(el, fullText, duration, delay, ease))
                    : invokePlay(config, el, delay, duration, ease)
                // typewriter paths bypass invokePlay, so flicker is attached here.
                if (isTypewriter) attachFlicker(el, delay, duration, ease)
                el._scrollTween?.eventCallback("onComplete", () => fireOnComplete(el, "spawn"))
            }
            const reverseToStart = () => {
                // The exit tween owns opacity; a live flicker would overwrite it.
                el._flickerTween?.kill()
                delete el._flickerTween
                if (config.count) {
                    // A count spawn is a pure number timeline. Reversing it counts
                    // back down to the `.spawn-num-N` start value, so re-entering
                    // view counts up cleanly from scratch.
                    const t = el._scrollTween
                    if (t && t.progress() > 0 && !t.reversed()) t.reverse()
                    return
                }
                if (isTypewriter && el.children.length) {
                    // Mixed content has no innerHTML snapshot to restore, so do
                    // not kill a half-typed line: let its pass finish even while
                    // off-screen. (Rapid scroll-out used to leave it blank.)
                    return
                }
                el._scrollTween?.kill()
                if (isTypewriter && !typewriterSplit) {
                    el.innerHTML = fullText
                    return
                }
                if (typewriterSplit) {
                    const parts = getParts(el, getGranularity(el))
                    if (parts.length) gsap.to(parts, { opacity: 0, ease, duration: 0.3 })
                    return
                }
                el._scrollTween = gsap.to(el, { ...from, ease, duration: 0.3 })
            }

            const st = ScrollTrigger.create({
                trigger: el,
                scroller: getScroller(el),
                start: "top bottom",
                end: "bottom top",
                onEnter: enter,
                onEnterBack: enter,
                onLeave: reverseToStart,
                onLeaveBack: reverseToStart,
            })
            scrollTriggers.push(st)
        }
        // scroll / scroll-progress are breakpoint-gated per-animation, not per-element generic
        // (m:order must not disable a plain `scroll` + `spawn-*` on <m)
        const scrollSel = ".scroll"
        const progressSel = ".scroll-progress"
        qAllAllVariants(scrollSel).forEach(el => runWithBreakpointForSel(el, scrollSel, () => {
            if (!hasGClass(el, "scroll")) return
            setupScroll(el)
        }))
        qAllAllVariants(progressSel).forEach(el => runWithBreakpointForSel(el, progressSel, () => {
            if (!hasGClass(el, "scroll-progress")) return
            setupScroll(el)
        }))

        // SplitText scroll variants: `.spawn-text-<spawn>.scroll` plays the per-part
        // tween when the element enters the viewport and reverses on exit.
        spawnConfigs.forEach(({ sel, from, typewriter: isTypewriter, text }) => {
            if (isTypewriter || text === false) return
            const tSel = "." + TEXT_PREFIX + sel.slice(1)

            qAllAllVariants(tSel).filter(el => hasGClass(el, "scroll") && !hasGClass(el, "scroll-progress")).forEach((el) => {
                const run = () => {
                if (!elementMatchesSel(el, tSel)) return
                if (isReduced(el)) return
                const { delay, duration } = readTiming(el)
                const ease = getEase(el)
                const enter = () => {
                    el._scrollTween?.kill()
                    el._scrollTween = playText(el, from, delay, duration, ease)
                }
                const reverseToStart = () => {
                    el._scrollTween?.kill()
                    // Mixed content must not be re-split here (SplitText revert
                    // rewrites innerHTML); the parts simply stay revealed.
                    if (el.children.length) return
                    const parts = getParts(el, getGranularity(el))
                    if (parts.length) gsap.to(parts, { ...from, ease, duration: 0.3 })
                }
                scrollTriggers.push(ScrollTrigger.create({
                    trigger: el,
                    scroller: getScroller(el),
                    start: "top bottom",
                    end: "top top",
                    onEnter: enter,
                    onEnterBack: enter,
                    onLeave: reverseToStart,
                    onLeaveBack: reverseToStart,
                }))
                }; runWithBreakpointForSel(el, tSel, run)
            })

            qAllAllVariants(tSel).filter(el => hasGClass(el, "scroll-progress")).forEach((el) => {
                const run = () => {
                if (isReduced(el)) return
                const ease = getEase(el)
                // Mixed content: scrub the element itself; splitting would
                // wrap child text and SplitText's revert rewrites innerHTML.
                const parts = el.children.length ? [el] : getParts(el, getGranularity(el))
                if (!parts.length) return
                const to = computeTo(from)
                const startClass = readClassNumber(el, "progress-start-", null)
                const endClass = readClassNumber(el, "progress-end-", null)
                const clamp = (n) => Math.min(100, Math.max(0, n))
                const tl = gsap.timeline({
                    scrollTrigger: {
                        trigger: el,
                        scroller: getScroller(el),
                        start: startClass != null ? `top ${clamp(100 - startClass)}%` : defaults.progressStart,
                        end: endClass != null ? `top ${clamp(100 - endClass)}%` : defaults.progressEnd,
                        scrub: true,
                    },
                })
                // `.progress-reverse` runs the split scrub in reverse; swap from/to.
                // Randomize applies to the hidden (non-reverse) start only, same
                // rule as the element-level scrub above.
                const reverse = hasGClass(el, "progress-reverse")
                const rnd = !reverse && hasRandom(el) ? randomVars(el) : null
                tl.fromTo(parts, { ...(reverse ? to : from), ...rnd },
                    { ...(rnd ? randomEnds(Object.keys(rnd)) : null), ...(reverse ? from : to), ease })
                scrollTriggers.push(tl.scrollTrigger)
                }; runWithBreakpointForSel(el, tSel, run)
            })
        })
        ScrollTrigger.refresh()
        window.addEventListener("load", ScrollTrigger.refresh)

        // Entrance tweens (expand-down / spawn-down on containers) shift layout
        // while they run. ScrollTriggers bound to their descendants (list rows,
        // pagination, cards) that get measured mid-animation report stale,
        // compressed positions, so they all fire onEnter/onLeave at the same
        // scroll spot regardless of their real resting place. Debounce a refresh
        // that fires shortly after the LAST entrance tween completes, re-measuring
        // every trigger at its true position.
        let refreshTimer = null
        const scheduleRefresh = () => {
            clearTimeout(refreshTimer)
            refreshTimer = setTimeout(() => {
                refreshTimer = null
                ScrollTrigger.refresh()
            }, 60)
        }
        // A couple of early passes too, in case no entrance tween completes on a
        // scroll-only page: catch mounts that settle before anything finishes.
        setTimeout(scheduleRefresh, 400)
        setTimeout(scheduleRefresh, 1200)

        // A standalone `.flicker` has no spawn tween to hang the usual
        // completion hooks on, so it runs the same tail itself: capture leave /
        // flip state once it settles, then fire on-spawn-complete-*.
        const flickerSettled = (el) => {
            if (hasGClass(el, "leave")) refreshLeaveRect(el)
            if (hasGClass(el, "flip")) captureFlip(el)
            scheduleRefresh()
            fireOnComplete(el, "spawn")
        }

        spawnConfigs.forEach((config) => {
            const { sel, typewriter: isTypewriter, typewriterSplit } = config
            qAllAllVariants(sel).forEach((el) => {
                const run = () => {
                if (hasGClass(el, "scroll") || hasGClass(el, "scroll-progress")) return
                if (isPreserved(el)) return
                if (isReduced(el)) return
                // if this sel is gated via bp:sel and not active, elementMatchesSel will have already filtered,
                // but qAllAllVariants includes inactive; check active before building
                if (!elementMatchesSel(el, sel)) return
                const { delay, duration } = readTiming(el)
                if (isTypewriter) {
                    const easeClass = getActivePrefixedClass(el, "ease-") || [...el.classList].find(c => c.startsWith("ease-"))
                    const elEase = easeClass ? easeClass.slice(easeClass.indexOf("ease-") + 5) : "none"
                    if (typewriterSplit) {
                        el._spawnTween = playTypewriterSplit(el, delay, duration, elEase)
                    } else {
                        el.typewriter?.kill()
                        el.typewriter = typewriter(el, stashText(el), duration, delay, elEase)
                    }
                } else {
                    el._spawnTween = invokePlay(config, el, delay, duration, getEase(el))
                    el._spawnTween.eventCallback("onComplete", () => {
                        if (hasGClass(el, "leave")) refreshLeaveRect(el)
                        if (hasGClass(el, "flip")) captureFlip(el)
                        if (isCompatibility(el)) resumeCompatLoops(el)
                        scheduleRefresh()
                        fireOnComplete(el, "spawn")
                    })
                }
                markPreserved(el)
                wiredEls.add(el)
                }; runWithBreakpointForSel(el, sel, run)
            })
        })

        // Standalone `.flicker`: with no spawn class to modify, it IS the
        // animation - flash in place on load for `time-N` after `delay-N`, then
        // settle visible. Elements that DO carry a spawn are handled by
        // invokePlay(), so a modified spawn never flashes twice.
        qAllActive(".flicker").forEach((el) => {
            if (isIgnored(el) || isPreserved(el) || isReduced(el)) return
            if (findSpawn(el)) return
            if (hasGClass(el, "scroll") || hasGClass(el, "scroll-progress")) return
            const { delay, duration, ease } = readTiming(el)
            const tween = attachFlicker(el, delay, duration, ease)
            if (!tween) return
            tween.eventCallback("onComplete", () => flickerSettled(el))
            markPreserved(el)
            wiredEls.add(el)
        })

        // SplitText static pass: `.spawn-text-<spawn>` plays the per-part tween on
        // load (no scroll/appear). Derived from spawnConfigs so any new spawn
        // class automatically gets a `.spawn-text-` variant.
        spawnConfigs.forEach(({ sel, from, typewriter: isTypewriter, text }) => {
            if (isTypewriter || text === false) return
            const tSel = "." + TEXT_PREFIX + sel.slice(1)
            qAllAllVariants(tSel).forEach((el) => {
                const run = () => {
                if (hasGClass(el, "scroll") || hasGClass(el, "scroll-progress")) return
                if (isPreserved(el)) return
                if (isReduced(el)) return
                if (!elementMatchesSel(el, tSel)) return
                const { delay, duration } = readTiming(el)
                el._spawnTween = playText(el, from, delay, duration, getEase(el))
                attachFlicker(el, delay, duration, getEase(el))
                markPreserved(el)
                wiredEls.add(el)
                }; runWithBreakpointForSel(el, tSel, run)
            })
        })

        const magnetQuery = typeof window !== "undefined" ? window.matchMedia("(hover: none)") : null
        const magnetState = []
        const magnetListeners = []
        const magnetOnMove = (el, pull, grow, duration, elEase) => (ev) => {
            const r = el.getBoundingClientRect()
            const dx = ev.clientX - (r.left + r.width / 2)
            const dy = ev.clientY - (r.top + r.height / 2)
            magnet(el, dx * pull, dy * pull, grow, duration, elEase)
        }
        const magnetOnLeave = (el, duration, elEase) => () => magnet(el, 0, 0, 1, duration, elEase)

        // `.magnet3d` moves exactly like `.magnet` but also tilts the element to
        // face the cursor. The tilt is proportional to the cursor's position
        // within the element (`relX`/`relY` in -0.5..0.5), scaled by the
        // `mtilt-` degrees class (default 12). Cursor right/left swings it around
        // the vertical axis (rotationY), cursor up/down around the horizontal
        // (rotationX), so the face tracks the pointer.
        const magnet3dOnMove = (el, pull, grow, tilt, duration, elEase) => (ev) => {
            const r = el.getBoundingClientRect()
            const dx = ev.clientX - (r.left + r.width / 2)
            const dy = ev.clientY - (r.top + r.height / 2)
            const relX = r.width ? (ev.clientX - r.left) / r.width - 0.5 : 0
            const relY = r.height ? (ev.clientY - r.top) / r.height - 0.5 : 0
            magnet3d(el, dx * pull, dy * pull, grow, -relY * tilt, relX * tilt, duration, elEase)
        }
        const magnet3dOnLeave = (el, duration, elEase) => () => magnet3d(el, 0, 0, 1, 0, 0, duration, elEase)

        const applyMagnet = () => {
            if (!magnetQuery) return
            const touch = magnetQuery.matches

            magnetListeners.forEach(({ el, type, fn }) => el.removeEventListener(type, fn))
            magnetListeners.length = 0

            if (touch) return

            magnetState.forEach(({ el, onMove, onLeave }) => {
                el.addEventListener("mousemove", onMove)
                el.addEventListener("mouseleave", onLeave)
                magnetListeners.push({ el, type: "mousemove", fn: onMove }, { el, type: "mouseleave", fn: onLeave })
            })
        }

        const setupMagnet = (el) => {
            if (!hasGClass(el, "magnet") && !hasGClass(el, "magnet3d")) return
            const threeD = hasGClass(el, "magnet3d")
            const duration = readClassNumber(el, "mtime-", 0.4)
            const pull = readClassNumber(el, "amount-", 0.3)
            const grow = readClassNumber(el, "mgrow-", 1.1)
            const tilt = readClassNumber(el, "mtilt-", 12)
            const elEase = getEase(el)

            const onMove = threeD
                ? magnet3dOnMove(el, pull, grow, tilt, duration, elEase)
                : magnetOnMove(el, pull, grow, duration, elEase)
            const onLeave = threeD
                ? magnet3dOnLeave(el, duration, elEase)
                : magnetOnLeave(el, duration, elEase)

            magnetState.push({ el, onMove, onLeave })
        }

        if (magnetQuery) magnetQuery.addEventListener("change", applyMagnet)

        // `.compatibility` lets an always-on loop (shake/bounce/pulse/...) coexist
        // with a hover/click interaction on the SAME element. Both write to the
        // same transform properties, so without this the two tweens fight. While
        // a hover/click is active we pause every tracked loop tween on the element
        // and resume it once the interaction ends. Loops are only tracked when the
        // `.compatibility` class is present, so nothing else changes behaviour.
        const isCompatibility = (el) => hasGClass(el, "compatibility")
        const compatLoopsOf = (el) => {
            if (!el._gsapCompatLoops) el._gsapCompatLoops = []
            return el._gsapCompatLoops
        }
        const trackCompatLoop = (el, tween) => {
            if (tween && isCompatibility(el)) compatLoopsOf(el).push(tween)
            return tween
        }
        const pauseCompatLoops = (el) => compatLoopsOf(el).forEach((t) => t.pause())
        const resumeCompatLoops = (el) => compatLoopsOf(el).forEach((t) => t.resume())

        const setupClicks = (el) => {
            if (isReduced(el)) return
            setupMagnet(el)
            if (hasGClass(el, "click-hover")) {
                const area = wrapTarget(el)
                let touch = false
                const duration = readClassNumber(el, "ctime-", defaults.clickDuration)
                const lift = readClassNumber(el, "amount-", defaults.clickOffset)
                const elEase = getEase(el)

                addListener(area, "mousedown", () => { if (!touch) { pauseCompatLoops(el); verticalmove(el, -lift / 2, duration, elEase) } })
                addListener(area, "mouseover", () => { if (!touch) { pauseCompatLoops(el); verticalmove(el, -lift, duration, elEase) } })
                addListener(area, "mouseleave", () => { if (!touch) { verticalmove(el, 0, duration, elEase); resumeCompatLoops(el) } })
                addListener(area, "mouseup", () => { if (!touch) verticalmove(el, -lift, duration, elEase) })

                addListener(area, "touchstart", () => { touch = true, pauseCompatLoops(el), verticalmove(el, lift / 2, duration, elEase) })
                addListener(area, "touchend", () => {
                    touch = true, verticalmove(el, 0, duration, elEase), setTimeout(() => { touch = false }, 0)
                })
            }
            if (hasGClass(el, "click-expand")) {
                let touch = false
                const duration = readClassNumber(el, "ctime-", defaults.clickDuration)
                const lift = readClassNumber(el, "amount-", defaults.clickExpandOffset)
                const elEase = getEase(el)

                addListener(el, "mousedown", () => { if (!touch) { pauseCompatLoops(el); expandmove(el, 10, duration, elEase).eventCallback("onComplete", () => fireOnComplete(el, "click")) } })
                addListener(el, "mouseover", () => { if (!touch) { pauseCompatLoops(el); expandmove(el, lift, duration, elEase) } })
                addListener(el, "mouseleave", () => { if (!touch) { expandmove(el, 10, duration, elEase); resumeCompatLoops(el) } })
                addListener(el, "mouseup", () => { if (!touch) expandmove(el, lift, duration, elEase) })

                addListener(el, "touchstart", () => { touch = true, pauseCompatLoops(el), expandmove(el, lift, duration, elEase) })
                addListener(el, "touchend", () => {
                    touch = true, expandmove(el, 10, duration, elEase).eventCallback("onComplete", () => fireOnComplete(el, "click")), setTimeout(() => { touch = false }, 0)
                })
            }
        }

        // `loopConfigs` is derived from the config in Config.js (see top of file).
        // A shared ctx object bundles the per-element timing/ease classes so each
        // entry's `build(el, ctx)` stays simple and declarative.
        const readLoopCtx = (el) => ({
            edelay: readClassNumber(el, "edelay-", defaults.effectDelay),
            amount: readClassNumber(el, "amount-", defaults.effectOffset),
            etime: readClassNumber(el, "etime-", defaults.effectDuration),
            ease: getEase(el),
            time: readClassNumber(el, "time-", 20),
            mH: readClassNumber(el, "marquee-horizontal-offset-", 0),
            mV: readClassNumber(el, "marquee-vertical-offset-", 0),
            radiateZ: readClassNumber(el, "radiate-z-", null),
        })

        const loopEls = []
        const buildLoops = (el) => {
            if (isReduced(el)) return
            const ctx = readLoopCtx(el)
            loopConfigs.forEach(({ sel, build, key, loop }) => {
                if (elementMatchesSel(el, sel)) {
                    el[key]?.kill()
                    el[key] = trackCompatLoop(el, build(el, ctx))
                    if (loop) el[key].repeat(-1)
                    // Track wired loops so teardown can kill them (radiate
                    // relies on kill/onInterrupt to remove its clones).
                    if (!loopEls.some((l) => l.el === el && l.key === key)) {
                        loopEls.push({ el, key })
                    }
                    el[key].eventCallback(el[key].repeat() === -1 ? "onRepeat" : "onComplete",
                        () => fireOnComplete(el, "loop"))
                }
            })
        }
        // Find an in-progress spawn tween on the element or any ancestor. For a
        // `.compatibility` element, loop building is deferred until that spawn
        // settles so clone-based loops (radiate) capture the rect at the element's
        // FINAL position instead of its mid-spawn transform offset.
        const findSpawnTween = (el) => {
            for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
                const t = node._spawnTween
                if (t && t.progress() < 1) return t
            }
            return null
        }
        const deferLoopBuild = (el, tween) => {
            if (!tween.__gsapPendingLoops) tween.__gsapPendingLoops = new Set()
            tween.__gsapPendingLoops.add(el)
            if (tween.__gsapPendingHooked) return
            tween.__gsapPendingHooked = true
            const existing = tween.eventCallback("onComplete")
            tween.eventCallback("onComplete", function () {
                existing && existing.call(this)
                const pending = tween.__gsapPendingLoops
                tween.__gsapPendingLoops = new Set()
                tween.__gsapPendingHooked = false
                pending.forEach((e) => buildLoops(e))
            })
        }
        const setupLoops = (el) => {
            const spawnTween = isCompatibility(el) ? findSpawnTween(el) : null
            if (spawnTween) {
                deferLoopBuild(el, spawnTween)
                return
            }
            buildLoops(el)
        }

        // `hover-<name>` and `click-<name>` trigger ANY animation entry from
        // Config.js on mouseenter/mousedown - loops (`build`) and spawns
        // (`play`) alike. The element is wrapped in a parent div that acts as
        // the stable hover/click hit area, while the element itself animates - so
        // the WHOLE box moves/scales instead of just its text, and the area never
        // shifts under the cursor. Marquee is skipped (its build restructures the
        // DOM).
        const wrapTarget = (el) => {
            if (!hasGClass(el, "wrapdiv")) return el
            if (el._gsapWrap) return el._gsapWrap
            const area = document.createElement("div")
            el.before(area)
            area.appendChild(el)
            el._gsapWrap = area
            return area
        }

        const setupHoverClick = (el) => {
            if (isReduced(el)) return
            const ctx = readLoopCtx(el)
            // Spawn entries are built through `play(el, delay, dur, ease)`;
            // use the same `time-` / `ease-` classes the spawn machinery reads,
            // but no order/priority delay - the trigger is the delay.
            const playDur = readClassNumber(el, "time-", 1)
            const playEase = getEase(el)
            animAll.forEach((entry) => {
                const { sel, build, play } = entry
                // `setup`-only entries have nothing to trigger.
                if (!build && !play) return
                if (sel.startsWith(".marquee")) return
                const name = sel.slice(1)
                const key = entry.key || name
                const isHover = hasGClass(el, "hover-" + name)
                const isClick = !isHover && hasGClass(el, "click-" + name)
                if (!isHover && !isClick) return
                const area = wrapTarget(el)

                if (build) {
                    // Loops: hover repeats forever, click plays one cycle.
                    const start = () => {
                        pauseCompatLoops(el)
                        el[key]?.kill()
                        el[key] = build(el, ctx)
                        if (isHover) el[key].repeat(-1)
                        el[key].eventCallback(isHover ? "onRepeat" : "onComplete",
                            () => fireOnComplete(el, isClick ? "click" : "loop"))
                    }
                    if (isHover) {
                        addListener(area, "mouseenter", start)
                        addListener(area, "mouseleave", () => {
                            el[key]?.kill()
                            el[key] = reset(el, readClassNumber(el, "etime-", defaults.effectDuration), getEase(el))
                            resumeCompatLoops(el)
                        })
                    } else {
                        addListener(area, "mousedown", start)
                        addListener(area, "mouseleave", () => { resumeCompatLoops(el) })
                    }
                    return
                }

                // Spawns: rebuild from their `from` state on every trigger.
                const start = () => {
                    pauseCompatLoops(el)
                    el[key]?.kill()
                    el[key] = invokePlay(entry, el, 0, playDur, playEase)
                    el[key]?.eventCallback("onComplete", () => fireOnComplete(el, isClick ? "click" : "spawn"))
                }
                if (isHover) {
                    addListener(area, "mouseenter", start)
                    addListener(area, "mouseleave", () => {
                        // Reverse back to the spawn's `from` state, then let any
                        // paused compatibility loop take over again.
                        el[key]?.reverse?.()
                        resumeCompatLoops(el)
                    })
                } else {
                    addListener(area, "mousedown", start)
                    addListener(area, "mouseleave", () => { resumeCompatLoops(el) })
                }
            })
        }

        // Dynamic arbitrary-property animation. Class shape:
        //   css-<prop>-<from>-<to>          -> ping-pong loop (yoyo)
        //   spawn-css-<prop>-<from>-<to>    -> play once on load/appear
        //   hover-css-<prop>-<from>-<to>    -> ping-pong while hovered
        //   click-css-<prop>-<from>-<to>    -> play once on mousedown
        //   hover-css-<prop>-<to>           -> simple hold while hovered (no from),
        //                                    reverts to the original value on leave
        //   click-css-<prop>-<to>           -> simple one-shot to the value on mousedown
        // Values are numbers (decimals/negatives ok). hover/click wrap in a div
        // so the hit area stays fixed; `from` should equal the resting value.
        const CSS_VAL = "(-?\\d+(?:\\.\\d+)?|#[0-9a-fA-F]{3,8})"
        const CSS_ANIM_RE = new RegExp(`^((spawn|hover|click)-)?css-([a-zA-Z]+)-${CSS_VAL}-${CSS_VAL}$`)
        const CSS_SINGLE_RE = new RegExp(`^((hover|click)-)css-([a-zA-Z]+)-${CSS_VAL}$`)
        const parseCssVal = (s) => /^#/.test(s) ? s : Number(s)
        // Collects EVERY css-* class on the element rather than returning on
        // the first match (beta.24). Previously one element could carry only a
        // single css-* animation and any further classes were silently ignored;
        // merging means `css-rotate-0-8 css-scale-1-1.1` now both apply.
        //
        // Merge rules, in precedence order:
        //   - two-value form contributes `from` + `to`
        //   - single-value form contributes `to` only
        //   - a later class for the same prop wins (classList order)
        //   - the FIRST mode encountered decides spawn/hover/click/loop for the
        //     whole element, so `css-x-0-1 spawn-css-y-0-1` stays coherent
        const parseCssAnim = (el) => {
            // mode = the first trigger prefix seen (loop/spawn/hover/click);
            // props = every prop found, later classes winning per prop.
            let mode = null
            let single = false
            const props = {}
            for (const c of el.classList) {
                const m2 = c.match(CSS_ANIM_RE)
                if (m2) {
                    if (mode === null) mode = m2[2] || "loop"
                    props[m2[3]] = { from: parseCssVal(m2[4]), to: parseCssVal(m2[5]) }
                    continue
                }
                const m1 = c.match(CSS_SINGLE_RE)
                if (m1) {
                    if (mode === null) mode = m1[2]
                    // A single-value class means "hold at this value", which is
                    // a hold-style animation rather than a from/to ping-pong.
                    single = true
                    props[m1[3]] = { to: parseCssVal(m1[4]) }
                }
            }
            if (mode === null) return null
            const keys = Object.keys(props)
            const primary = keys[0]
            const merged = { mode, prop: primary, single }
            const p = props[primary]
            if (p.from !== undefined) merged.from = p.from
            merged.to = p.to
            merged.extras = {}
            for (const k of keys.slice(1)) merged.extras[k] = props[k]
            return merged
        }
        const cssTweens = []
        const setupCssAnims = (el) => {
            if (isReduced(el)) return
            const anim = parseCssAnim(el)
            if (!anim) return
            const dur = readClassNumber(el, "time-", 1)
            const ease = getEase(el)
            const key = "_cssAnim"
            // Every merged prop goes into the same vars object, so a second
            // `css-scale-1-1.1` animates alongside the primary one.
            const primaryVars = { [anim.prop]: anim.to }
            const primaryFrom = { [anim.prop]: anim.from }
            for (const [k, v] of Object.entries(anim.extras || {})) {
                primaryVars[k] = v.to
                if (v.from !== undefined) primaryFrom[k] = v.from
            }
            const loopVars = { ...primaryVars, duration: dur, ease, yoyo: true, repeat: -1 }
            if (anim.mode === "loop") {
                el[key]?.kill()
                el[key] = gsap.fromTo(el, { ...primaryFrom }, loopVars)
                cssTweens.push(el[key])
            } else if (anim.mode === "spawn") {
                el[key]?.kill()
                el[key] = gsap.fromTo(el, { ...primaryFrom }, { ...primaryVars, duration: dur, ease })
                cssTweens.push(el[key])
            } else if (anim.mode === "hover") {
                const area = wrapTarget(el)
                if (anim.single) {
                    // Single-value hover: tween to the target and HOLD for as long
                    // as it's hovered; on leave, revert to the element's original
                    // value (captured at setup, before any animation touched it).
                    const original = {}
                    for (const k of [anim.prop, ...Object.keys(anim.extras || {})]) original[k] = gsap.getProperty(el, k)
                    addListener(area, "mouseenter", () => {
                        el[key]?.kill()
                        el[key] = gsap.to(el, { ...primaryVars, duration: dur, ease })
                        cssTweens.push(el[key])
                    })
                    addListener(area, "mouseleave", () => {
                        el[key]?.kill()
                        el[key] = gsap.to(el, { ...original, duration: dur, ease })
                        cssTweens.push(el[key])
                    })
                } else {
                    addListener(area, "mouseenter", () => {
                        el[key]?.kill()
                        el[key] = gsap.fromTo(el, { ...primaryFrom }, { ...loopVars })
                        cssTweens.push(el[key])
                    })
                    addListener(area, "mouseleave", () => {
                        el[key]?.kill()
                        el[key] = gsap.to(el, { ...primaryFrom, duration: dur, ease })
                        cssTweens.push(el[key])
                    })
                }
            } else if (anim.mode === "click") {
                const area = wrapTarget(el)
                if (anim.single) {
                    // Single-value click: tween to the target while pressed, then
                    // revert to the element's original value on mouseup.
                    const original = {}
                    for (const k of [anim.prop, ...Object.keys(anim.extras || {})]) original[k] = gsap.getProperty(el, k)
                    addListener(area, "mousedown", () => {
                        el[key]?.kill()
                        el[key] = gsap.to(el, { ...primaryVars, duration: dur, ease })
                        el[key].eventCallback("onComplete", () => fireOnComplete(el, "click"))
                        cssTweens.push(el[key])
                    })
                    addListener(area, "mouseup", () => {
                        el[key]?.kill()
                        el[key] = gsap.to(el, { ...original, duration: dur, ease })
                        cssTweens.push(el[key])
                    })
                } else {
                    addListener(area, "mousedown", () => {
                        el[key]?.kill()
                        el[key] = gsap.fromTo(el, { ...primaryFrom }, { ...primaryVars, duration: dur, ease, yoyo: true, repeat: 1 })
                        el[key].eventCallback("onComplete", () => fireOnComplete(el, "click"))
                        cssTweens.push(el[key])
                    })
                }
            }
        }

        // =====================================================================
        // .gc-tween-[...] / .gc-tl / .gc-<n>-[...]   (beta.24)
        // =====================================================================
        // The escape hatch for anything the 43-item menu doesn't cover: you
        // write the GSAP vars inline and the engine builds the tween.
        //
        //   gc-tween-[y:40,opacity:0]        one tween: FROM these vars TO the
        //                                   element's live resting values
        //   gc-tl                            marks the element as a timeline host
        //   gc-1-[y:40] gc-2-[opacity:1]    ordered timeline steps, ascending
        //
        // Why the bracket is the FROM state and not a from/to pair: hardcoding
        // the end value breaks theme-responsiveness (a dark-mode or breakpoint
        // change leaves the end state stale). resolveResting() reads the real
        // resting value at wire time instead, so the animation ends wherever
        // CSS says it should.
        //
        // COLLISION SAFETY - the one hard rule, verified against Tailwind 3.4
        // and 4.x: exactly ONE bracket group per class. Tailwind re-lexes
        // bracket contents as standalone candidates, so a SECOND group leaks
        // real CSS into the consumer's stylesheet:
        //     gc-tween-[y:40]        -> nothing emitted (safe)
        //     gc-tween-[y:40]-[y:0]  -> Tailwind emits `.[y:0] { y: 0 }` (LEAK)
        // Never write two bracket groups in one .gc class. For a two-value
        // tween use two numbered steps, or the existing css-<prop>-<a>-<b>.
        // NOTE on the regexes: the bracket body is matched as ONE balanced-ish group
        // using a negated class, so `[^]]*` stops at the FIRST `]`. That is
        // exactly the invariant we want - a second bracket group can never be
        // part of a legal .gc class, which is what stops `gc-tween-[a]-[b]`
        // from silently leaking `.[b]` into a consumer's Tailwind build.
        // `(?:...)` not `(hover|click)` on purpose: a capturing group would shift
        // every later index by one (m[3] would be the order digits rather than
        // the bracket body). Cost me a confusing round of failing tests.
        // `[^\]]` and not `[^]]` - an unescaped `]` immediately after `[^` is
        // parsed by JS as closing the (empty) negated class, so `[^]]` matches
        // nothing at all and every .gc class silently fails to parse.
        const GC_TWEEN_RE = /^(?:(hover|click)-)?gc-tween-\[([^\]]*)\]$/
        const GC_STEP_RE = /^(?:(hover|click)-)?gc-(\d+)-\[([^\]]*)\]$/
        const GC_TL = "gc-tl"

        // Splits "a:1,b:2" on commas that are NOT inside parens, so a value
        // like `filter:blur(8px)` or `background:rgba(0,0,0,.5)` survives
        // intact. `_` is accepted as a space, matching the Tailwind
        // convention, because a literal space would split the class attribute.
        const splitTopLevel = (s) => {
            const out = []
            let depth = 0, buf = ""
            for (let i = 0; i < s.length; i++) {
                const ch = s[i]
                if (ch === "(") depth++
                else if (ch === ")") depth--
                if (ch === "," && depth === 0) { out.push(buf); buf = ""; continue }
                buf += ch
            }
            if (buf.trim()) out.push(buf)
            return out.map(x => x.trim()).filter(Boolean)
        }

        // Reads one property's live resting value via getComputedStyle.
        // Returns undefined when the property can't be resolved numerically and
        // no hint was supplied, which makes the caller skip that prop rather
        // than tween it to a wrong number.
        const UNITLESS = new Set([
            "opacity", "scale", "scaleX", "scaleY", "zIndex", "fontWeight",
            "lineHeight", "flexGrow", "flexShrink", "order", "fillOpacity",
            "strokeOpacity", "blur", "roughness", "metalness",
        ])
        // Keys whose numeric values GSAP expects in px by default.
        const PX_KEYS = new Set([
            "x", "y", "z", "width", "height", "top", "left", "right", "bottom",
            "radius", "borderRadius", "fontSize", "strokeWidth", "blur",
        ])
        const DEG_KEYS = new Set(["rotate", "rotation", "skewX", "skewY", "skew", "rotateX", "rotateY", "rotateZ"])


        const resolveResting = (el, key) => {
            // GSAP transform props live on the element's transform, not as
            // plain CSS properties, so getComputedStyle is the wrong source
            // for them. GSAP's own getter already tracks the current value.
            const isTransformish = /^(x|y|z|scale|rotation|rotate|skew)/.test(key)
            const toKebab = (k) => k.replace(/[A-Z]/g, m => "-" + m.toLowerCase())
            let raw
            if (isTransformish) {
                raw = gsap.getProperty(el, key)
            } else {
                raw = getComputedStyle(el).getPropertyValue(toKebab(key))
            }
            if (raw == null || raw === "") return undefined
            const s = String(raw).trim()
            if (UNITLESS.has(key) || DEG_KEYS.has(key)) {
                const n = parseFloat(s)
                return Number.isNaN(n) ? undefined : n
            }
            if (/^-?[\d.]+$/.test(s)) {
                const n = parseFloat(s)
                return DEG_KEYS.has(key) ? n : n   // bare numbers pass through
            }
            return s
        }


        // Turns the bracket body into GSAP vars.
        //   "y:40"            -> { y: 40 }        (px inferred for x/y/width...)
        //   "rotate:45"       -> { rotation: 45 } (deg inferred, normalised to
        //                                    GSAP's `rotation` spelling)
        //   "opacity:0"       -> { opacity: 0 }
        //   "filter:blur(8px)"-> { filter: "blur(8px)" }
        //   "background:#fff" -> { backgroundColor: "#fff" }
        //   "at:\">\""        -> timeline position, NOT a tween prop
        //   "time:0.5"        -> duration override for this step
        const parseGcVars = (body) => {
            const vars = {}
            let duration = null, position = null, ease = null
            for (const pair of splitTopLevel(body.replace(/_/g, " "))) {
                const ci = pair.indexOf(":")
                if (ci === -1) continue
                let key = pair.slice(0, ci).trim()
                let raw = pair.slice(ci + 1).trim().replace(/^["']|["']$/g, "")
                if (!key) continue
                // GClass-specific control keys, consumed by the engine rather
                // than handed to GSAP as properties.
                if (key === "at") { position = raw; continue }
                if (key === "ease") { ease = raw; continue }
                if (key === "time" || key === "dur") {
                    const n = parseFloat(raw)
                    if (!Number.isNaN(n)) duration = n
                    continue
                }
                // Normalise shorthand -> GSAP's canonical prop names.
                const ALIAS = { rotate: "rotation", bg: "backgroundColor", bgColor: "backgroundColor" }
                if (ALIAS[key]) key = ALIAS[key]
                else if (/[A-Z]/.test(key) || key.includes("-")) {
                    // kebab-case -> camelCase so clip-path / border-radius work
                    key = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
                }
                if (key === "x" || key === "y" || key === "z") {
                    const n = parseFloat(raw)
                    // A bare number on a transform axis means px.
                    vars[key] = !Number.isNaN(n) && /^-?[\d.]+$/.test(raw) ? n : raw
                    continue
                }
                if (DEG_KEYS.has(key)) {
                    const n = parseFloat(raw)
                    vars[key] = Number.isNaN(n) ? raw : (/(deg|rad|turn)$/.test(raw) ? raw : n)
                    continue
                }
                if (key === "scale" || key === "scaleX" || key === "scaleY") {
                    const n = parseFloat(raw)
                    vars[key] = Number.isNaN(n) ? raw : n
                    continue
                }
                vars[key] = raw
            }
            return { vars, duration, position, ease }
        }

        // Reads every gc-* class on the element, honouring bp: prefixes.
        // Returns { tween, steps, mode } or null when the element has none.
        const parseGc = (el) => {
            // Multiple gc-tween-[...] classes on one element are MERGED (beta.24), so a
            // long tween can span several classes - `gc-tween-[y:40]
            // gc-tween-[opacity:0]` is one tween touching both properties.
            let tween = null
            let mode = null
            const steps = []
            for (const c of el.classList) {
                // Strip an active bp: prefix, keeping the core name.
                let core = c, bp = null
                const bm = c.match(bpPrefixRE())
                if (bm) {
                    if (!isBreakpointActive(bm[1])) continue
                    bp = bm[1]; core = bm[2]
                }
                let m = core.match(GC_TWEEN_RE)
                if (m) {
                    const parsed = parseGcVars(m[2])
                    if (!tween) {
                        tween = parsed
                        mode = m[1] || "spawn"
                    } else {
                        // Merge: later classes add/override properties. A
                        // per-class time:/at:/ease: from the FIRST class wins,
                        // since a merged tween has one duration and one ease.
                        tween.vars = { ...tween.vars, ...parsed.vars }
                        if (tween.duration == null) tween.duration = parsed.duration
                        if (tween.ease == null) tween.ease = parsed.ease
                        if (tween.position == null) tween.position = parsed.position
                    }
                    continue
                }
                m = core.match(GC_STEP_RE)
                if (m) {
                    steps.push({ order: Number(m[2]), trigger: m[1] || null, ...parseGcVars(m[3]) })
                    if (!mode) mode = m[1] || "spawn"
                    continue
                }
                if (core === GC_TL) { mode = mode || "spawn"; continue }
            }
            if (!tween && !steps.length) return null
            steps.sort((a, b) => a.order - b.order)
            return { tween, steps, mode }
        }

        // Builds the "to" half of a tween from the element's live resting
        // state, so end values follow CSS (theme / breakpoint / media queries)
        // instead of being frozen into the class.
        const restingVarsFor = (el, fromVars) => {
            const to = {}
            for (const k of Object.keys(fromVars)) {
                // Special-cased inverted props, same rules computeTo uses.
                if (k === "opacity") { to.opacity = 1; continue }
                if (k === "filter") { to.filter = "blur(0px)"; continue }
                if (k === "clipPath") { to.clipPath = "inset(0% 0% 0% 0%)"; continue }
                if (k === "drawSVG") { to.drawSVG = "100%"; continue }
                if (k === "scale" || k === "scaleX" || k === "scaleY") { to[k] = 1; continue }
                if (k === "x" || k === "y" || k === "z" || k === "rotation" || k === "rotateX" || k === "rotateY" || k === "skewX" || k === "skewY") { to[k] = 0; continue }
                const r = resolveResting(el, k)
                // Unresolvable -> leave it out instead of tweening to garbage.
                if (r !== undefined) to[k] = r
            }
            return to
        }

        const gcTweens = []
        const gcStore = (el, key, tween) => {
            const bag = el._gcAnims || (el._gcAnims = {})
            bag[key]?.kill?.()
            bag[key] = tween
            gcTweens.push(tween)
            return tween
        }
        const buildGcTween = (el, spec, timing) => {
            const t = gsap.fromTo(el, { ...spec.vars }, {
                ...restingVarsFor(el, spec.vars),
                duration: spec.duration ?? timing.duration,
                ease: spec.ease ?? timing.ease,
                delay: timing.delay,
            })
            t.eventCallback("onComplete", () => fireOnComplete(el, "spawn"))
            return t
        }
        const buildGcTimeline = (el, steps, timing) => {
            // A timeline makes the class-level delay/ease the defaults for
            // every step that doesn't override them.
            const tl = gsap.timeline({
                delay: timing.delay,
                defaults: { duration: timing.duration, ease: timing.ease },
            })
            for (const s of steps) {
                tl.fromTo(el, { ...s.vars }, {
                    ...restingVarsFor(el, s.vars),
                    duration: s.duration ?? timing.duration,
                    ease: s.ease ?? timing.ease,
                }, s.position ?? undefined)
            }
            tl.eventCallback("onComplete", () => fireOnComplete(el, "spawn"))
            return tl
        }
        const setupGcAnims = (el) => {
            if (isReduced(el)) return
            const spec = parseGc(el)
            if (!spec) return
            // Tracked in gcEls so teardown can find these again without
            // re-scanning every class on every element.
            gcEls.add(el)
            const timing = readTiming(el)
            if (spec.steps.length) {
                // Numbered steps imply a timeline, .gc-tl or not - the ordering
                // prefix is the signal. .gc-tl stays useful for declaring the
                // intent (and for elements that only want a tl with one step).
                gcStore(el, "tl", buildGcTimeline(el, spec.steps, timing))
                return
            }
            if (spec.mode === "hover" || spec.mode === "click") {
                const area = wrapTarget(el)
                const evt = spec.mode === "hover" ? ["mouseenter", "mouseleave"] : ["mousedown", "mouseup"]
                const original = restingVarsFor(el, spec.tween.vars)
                addListener(area, evt[0], () => {
                    gcStore(el, spec.mode, buildGcTween(el, spec.tween, { duration: timing.duration, ease: timing.ease, delay: 0 }))
                })
                addListener(area, evt[1], () => {
                    const back = gsap.to(el, { ...original, duration: timing.duration, ease: timing.ease })
                    gcStore(el, spec.mode, back)
                })
                return
            }
            gcStore(el, "tween", buildGcTween(el, spec.tween, timing))
        }

        // Per-entry `setup` hook: a "special abilities" extension point. Any
        // config entry with a `setup(el, ctx)` function runs it once for every
        // matching element at wiring time - for behaviour that doesn't fit the
        // scroll/order/loop machinery. If it RETURNS a function, that's treated
        // as a teardown and invoked when the whole engine is torn down, so
        // side-effects (listeners, observers, timers) can be cleaned up.
        const setupTeardowns = []
        const runSetup = (el) => {
            if (isReduced(el)) return
            const ctx = readLoopCtx(el)
            animAll.forEach((a) => {
                if (a.setup && elementMatchesSel(el, a.sel)) {
                    const teardown = a.setup(el, ctx)
                    if (typeof teardown === "function") setupTeardowns.push(teardown)
                }
            })
        }

        // Bind click + loop animations to every element present at load. The
        // set is per run, so a MutationObserver pass never double-binds a node
        // that this loop already handled.
        qAll("body *").forEach((el) => {
            if (setupEls.has(el)) return
            setupEls.add(el)
            setupClicks(el)
            setupLoops(el)
            setupHoverClick(el)
            setupCssAnims(el)
            setupGcAnims(el)
            runSetup(el)
        })
        applyMagnet()

        // Layout-change morphs. Deferred to a single rAF past the mutation so
        // layout has settled and the morph reads final positions. Multiple
        // mutations from one commit coalesce; the re-entrancy `flipping` set
        // stops the observer<->morph feedback loop.
        let flipRoots = new Set()
        let flipPendingRaf = null
        const flushFlipRoots = () => {
            if (!flipRoots.size) return
            // A single frame can register several scopes for the SAME
            // element: removing a `.leave` node re-attaches a fixed ghost
            // to <body>, which adds `body` as a second scope alongside the
            // node's former parent. Running animateFlip per scope re-enters
            // playFlip on the same element, killing the in-flight tween and
            // clearing its transform - snapping the element into place.
            // Dedupe across scopes so each element flips exactly once.
            const toFlip = new Set()
            flipRoots.forEach((scope) => {
                if (!scope) return
                gsap.utils.toArray(scope.querySelectorAll?.(".flip") || [])
                    .forEach((el) => { if (el.isConnected && !isIgnored(el)) toFlip.add(el) })
            })
            toFlip.forEach(playFlip)
            // Refresh baselines for any .flip that settled this frame.
            gsap.utils.toArray(document.body.querySelectorAll?.(".flip") || []).forEach((el) => { if (!isIgnored(el)) captureFlip(el) })
            flipRoots = new Set()
        }
        let flipObserver = null
        // flipObserver is created conditionally below (hub vs direct)



        const animateAppear = (el) => {
            if (!hasGClass(el, "appear") || el._appeared || isIgnored(el)) return
            // A `.scroll`/`.scroll-progress` element is owned by its ScrollTrigger
            // (see setupScroll); `.appear` must not also fire, or it plays on mount
            // AND again on scroll-enter. Text elements are the exception: their
            // `.scroll` triggers are wired once at init, so a re-added (reset) text
            // element has no trigger to conflict with and must animate via `.appear`.
            if (!isTextElement(el) && (hasGClass(el, "scroll") || hasGClass(el, "scroll-progress"))) return
            if (isReduced(el)) return
            el._appeared = true
            appearedEls.add(el)
            const { delay, duration, ease } = readTiming(el)

            const config = findSpawn(el)
            if (isTextElement(el)) {
                el._spawnTween = playText(el, config.from, delay, duration, ease)
                attachFlicker(el, delay, duration, ease)
                return
            }
            if (!config) {
                // Standalone `.flicker` under `.appear`: flash in place instead of
                // the default slide-in, which would otherwise blur the effect.
                if (hasGClass(el, "flicker")) {
                    const tween = attachFlicker(el, delay, duration, ease)
                    if (tween) tween.eventCallback("onComplete", () => flickerSettled(el))
                    return
                }
                return el._spawnTween = SpawnV(el, delay, -defaults.spawnOffset, duration, ease)
            }

            if (config.typewriter) {
                const easeClass = [...el.classList].find(c => c.startsWith("ease-"))
                const elEase = easeClass ? easeClass.split("-")[1] : "none"
                el._spawnTween = config.typewriterSplit
                    ? playTypewriterSplit(el, delay, duration, elEase)
                    : invokePlay(config, el, delay, duration, elEase)
                if (config.typewriterSplit) attachFlicker(el, delay, duration, elEase)
            } else {
                el._spawnTween = invokePlay(config, el, delay, duration, ease)
                el._spawnTween.eventCallback("onComplete", () => {
                    if (hasGClass(el, "leave")) refreshLeaveRect(el)
                    if (hasGClass(el, "flip")) captureFlip(el)
                    fireOnComplete(el, "spawn")
                })
            }
        }

        let appearObserver = null
        let leaveObserver = null
        let hubObserver = null
        let hubRaf = null
        let hubQueue = []
        let hubCurrentBatch = null
        let hubCursor = 0

        const handleFlipBatch = (mutations) => {
            for (const mutation of mutations) {
                if (mutation.type !== "childList") continue
                const target = mutation.target
                if (target.nodeType !== 1) continue
                if (isIgnored(target)) continue
                flipRoots.add(target)
            }
        }
        const handleAppearBatch = (mutations) => {
            mutations.forEach((mutation) => {
                mutation.addedNodes.forEach((node) => {
                    if (node.nodeType !== 1) return
                    const els = node.querySelectorAll?.("*") ? [node, ...node.querySelectorAll("*")] : [node]
                    let pinned = false
                    els.forEach((el) => {
                        if (isIgnored(el)) return
                        // `.appear` is the opt-in gate for dynamically-added
                        // elements: without it a newly inserted node is ignored.
                        if (!hasGClass(el, "appear")) return
                        animateAppear(el)
                        setupScroll(el)
                        setupScrollDriven(el)
                        if (setupEls.has(el)) return
                        setupEls.add(el)
                        setupClicks(el)
                        setupLoops(el)
                        setupHoverClick(el)
                        setupCssAnims(el)
                        setupGcAnims(el)
                        runSetup(el)
                        const wasPinned = pinnedEls.has(el)
                        setupPin(el)
                        if (!wasPinned && pinnedEls.has(el)) pinned = true
                    })
                    applyMagnet()
                    // A newly added pin changes layout; refresh so its spacer is
                    // accounted for before the next scroll calc.
                    if (pinned) ScrollTrigger.refresh()
                })
            })
        }
        const handleLeaveBatch = (mutations) => {
            mutations.forEach((mutation) => {
                if (mutation.type !== "childList") return
                mutation.addedNodes.forEach((n) => collectLeave(n).forEach((el) => { if (!isIgnored(el)) captureLeave(el) }))
                mutation.removedNodes.forEach((n) => collectLeave(n).forEach((el) => { if (!isIgnored(el)) playLeave(el) }))
            })
        }
        const hubHandlers = [handleFlipBatch, handleAppearBatch, handleLeaveBatch]
        const hubDrain = () => {
            hubRaf = null
            if (!hubCurrentBatch) {
                if (!hubQueue.length) return
                hubCurrentBatch = hubQueue.splice(0, hubQueue.length)
                hubCursor = 0
            }
            const end = Math.min(hubCursor + throttlePerFrame, hubHandlers.length)
            for (let i = hubCursor; i < end; i++) {
                hubHandlers[i](hubCurrentBatch)
                if (hubHandlers[i] === handleFlipBatch) flushFlipRoots()
            }
            hubCursor = end
            if (hubCursor < hubHandlers.length) {
                hubRaf = requestAnimationFrame(hubDrain)
            } else {
                hubCurrentBatch = null
                hubCursor = 0
                if (hubQueue.length) hubRaf = requestAnimationFrame(hubDrain)
            }
        }
        const scheduleHub = () => {
            if (hubRaf) return
            hubRaf = requestAnimationFrame(hubDrain)
        }

        if (throttlePerFrame > 0) {
            hubObserver = new MutationObserver((mutations) => {
                hubQueue.push(...mutations)
                scheduleHub()
            })
            hubObserver.observe(document.body, { childList: true, subtree: true })
        } else {
            flipObserver = new MutationObserver((mutations) => {
                handleFlipBatch(mutations)
                if (!flipPendingRaf) {
                    flipPendingRaf = requestAnimationFrame(() => {
                        flipPendingRaf = null
                        flushFlipRoots()
                    })
                }
            })
            flipObserver.observe(document.body, { childList: true, subtree: true })

            appearObserver = new MutationObserver((mutations) => {
                handleAppearBatch(mutations)
            })
            appearObserver.observe(document.body, { childList: true, subtree: true })

            // Capture any .leave elements already present so they can exit later
            qAll("body *").filter(el => hasGClass(el, "leave")).forEach(captureLeave)

            leaveObserver = new MutationObserver((mutations) => {
                handleLeaveBatch(mutations)
            })
            leaveObserver.observe(document.body, { childList: true, subtree: true })
            // leave capture for throttled path is done below after branch
        }
        if (throttlePerFrame > 0) {
            // capture for throttled path (was inside else branch above for non-throttled)
            qAll("body *").filter(el => hasGClass(el, "leave")).forEach(captureLeave)
        }

        // Keep the captured position fresh (throttled to one pass per frame) - include bp:leave
        const qAllLeaves = () => qAll("body *").filter(el => hasGClass(el, "leave"))
        let positionTick = false
        const refreshLeavePositions = () => {
            if (positionTick) return
            positionTick = true
            requestAnimationFrame(() => {
                qAllLeaves().forEach((el) => {
                    const s = leaveStates.get(el)
                    if (s) s.rect = el.getBoundingClientRect()
                })
                positionTick = false
            })
        }
        window.addEventListener("scroll", refreshLeavePositions, { passive: true })
        window.addEventListener("resize", refreshLeavePositions, { passive: true })
        // Breakpoint reactivity: when crossing a breakpoint, modifiers like m:amount-20 or m:time-2
        // need to be re-evaluated (GSAP tweens built with old values are stale). Each breakpoint
        // matchMedia entry is naturally handled by runWithBreakpoint/mm.add for gated animations,
        // but modifier-only changes (e.g. `amount-10 m:amount-30` on same element) require a rebuild.
        // Listen to all breakpoints and refresh ScrollTrigger + re-evaluate active prefixed classes.
        const bpMqls = bpData().entries.map(([bp, px]) => {
            const mql = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(`(min-width: ${px}px)`) : null
            if (!mql) return null
            const fn = () => ScrollTrigger.refresh()
            mql.addEventListener?.('change', fn)
            return { mql, fn }
        }).filter(Boolean)

    return () => {
        appearObserver?.disconnect()
        leaveObserver?.disconnect()
        flipObserver?.disconnect()
        if (hubObserver) hubObserver.disconnect()
        if (hubRaf) cancelAnimationFrame(hubRaf)
        if (flipPendingRaf) cancelAnimationFrame(flipPendingRaf)
        window.removeEventListener("scroll", refreshLeavePositions)
        window.removeEventListener("resize", refreshLeavePositions)
        bpMqls.forEach(({ mql, fn }) => mql.removeEventListener?.('change', fn))
        mm.revert()
        window.removeEventListener("load", ScrollTrigger.refresh)
        clearTimeout(refreshTimer)
        scrollTriggers.forEach((t) => {
            const tw = t.trigger._scrollTween
            // Finalize a mid-flight typewriter/scramble entrance at its end state
            // BEFORE killing: stranded partial/garbled text would otherwise be read as
            // settled content by the next run's stash.
            const cls = t.trigger.classList
            if (tw && !tw.reversed() && (cls?.contains("typewriter") || cls?.contains("scramble"))) tw.progress(1)
            // kill(true): revert pinning (remove pin-spacers, restore inline
            // styles) so a later init can re-pin cleanly instead of nesting a
            // second spacer inside the leaked first one.
            t.kill(true)
            t.trigger._scrollTween?.kill()
            delete t.trigger._scrollTween
            t.trigger._flickerTween?.kill()
            delete t.trigger._flickerTween
        })
        ScrollTrigger.refresh()
        // Drop per-run wire-up state. Without this, any engine restart
        // (initAnimations() called again, StrictMode remounts, route-level
        // re-mounts that keep DOM nodes alive) would silently skip rewiring:
        // .scroll/.pin/parallax triggers stay dead (their old ones were just
        // killed) and clicks/loops/hover never re-bind. `_appeared` goes too,
        // so dynamically-added .appear elements can animate under the new
        // engine run.
        //
        // `wiredEls` and `preservedEls` are MODULE scope and intentionally NOT
        // cleared: that cross-run memory is what makes `.preserve` work.
        appearedEls.forEach((el) => { delete el._appeared })
        appearedEls.clear()
        // Standalone flickers are not tied to a spawn tween, so sweep the DOM
        // for them explicitly - otherwise a re-init would stack a second flicker
        // on top of the first and double the flash rate.
        gsap.utils.toArray(document.body.querySelectorAll?.(".flicker") || []).forEach((el) => {
            el._flickerTween?.kill()
            delete el._flickerTween
        })
        // The WeakSet tags (setup/scroll/pinned/scroll-driven) belong to this
        // run's closure and need no teardown: WeakSets are not iterable and
        // hold no resources, so they are simply discarded with the run.
        registeredListeners.forEach(({ el, type, fn }) => el.removeEventListener(type, fn))
        magnetListeners.forEach(({ el, type, fn }) => el.removeEventListener(type, fn))
        magnetQuery?.removeEventListener("change", applyMagnet)
        loopEls.forEach(({ el, key }) => el[key]?.kill())
        // Sweep any radiate clones orphaned by pre-fix kills or edge cases.
        document.querySelectorAll('[data-gsap-radiate]').forEach((n) => n.remove())
        cssTweens.forEach((t) => t?.kill())
        cssTweens.length = 0
        // Same sweep for the .gc-* escape-hatch tweens/timelines (beta.24),
        // plus dropping the per-element bags so a re-init rebuilds cleanly.
        gcTweens.forEach((t) => t?.kill())
        gcTweens.length = 0
        gcEls.forEach(el => {
            el._gcAnims && Object.values(el._gcAnims).forEach(t => t?.kill?.())
            el._gcAnims = null
        })
        gcEls.clear()
        qAll(".typewriter, .scramble").forEach(el => {
            // Preserved-region typewriters/scrambles stay as-is (already at
            // their end state); finalize the rest so a mid-type/mid-scramble
            // kill can't strand partial or garbled text where the next run's
            // stash would read it.
            const keep = el.isConnected && underPreservedRoot(el)
            const tw = el.typewriter || el._spawnTween || el._scrollTween
            if (!keep && tw && !tw.reversed()) tw.progress(1)
            tw?.kill()
        })
        textSplits.forEach((s) => {
            // Splits inside a tagged preserve region keep their spans - the
            // next run will skip those elements, and reverting here would
            // visibly strip their finished animation. Everything else reverts
            // cleanly (and drops out of splitCache so a reused element can be
            // re-split fresh).
            const keep = (s.elements || []).some((e) => e.isConnected && underPreservedRoot(e))
            if (!keep) {
                ;(s.elements || []).forEach((e) => splitCache.delete(e))
                revertSplitInstance(s)
            }
        })
        textSplits.length = 0
        onCompleteTweens.forEach((t) => t?.kill())
        onCompleteTweens.length = 0
        setupTeardowns.forEach((fn) => { try { fn() } catch { /* ignore */ } })
        setupTeardowns.length = 0
    }
}