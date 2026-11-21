# Frontend Engineering Reference (for jp-page-taste)

The engineering discipline that sits *under* the Japan aesthetic. SKILL.md §3.6
states the essentials inline; this file is the deep version — stack, code
skeletons, performance/a11y guardrails, and the redesign protocol — condensed
from `design-taste-frontend` and kept to what actually applies to Japan-market
pages.

> **JP calibration first.** This skill's baseline is `MOTION_INTENSITY 4`, so
> most JP pages need only the lightweight scroll-reveal (§4.3) — the heavy GSAP
> pin/scrub skeletons (§4.1–4.2) are for the rare high-motion JP brand, not the
> default EC/LP. Dark mode (§6) is common for B2B SaaS but uncommon for JP EC;
> follow the brief. Everything here is subordinate to the JP density/anshin/trust
> direction in SKILL.md — it never overrides it.

---

## 1. Stack & architecture

- **Framework:** React / Next.js, default to Server Components (RSC).
  - **RSC safety:** global state works ONLY in Client Components; wrap providers
    in a `"use client"` component.
  - **Interactivity isolation:** any component using Motion, scroll listeners, or
    pointer physics MUST be an isolated leaf with `'use client'` at the top.
    Server Components render static layout only.
- **Styling:** Tailwind v4 (default). For v4, use `@tailwindcss/postcss` or the
  Vite plugin — do NOT put the `tailwindcss` plugin in `postcss.config.js`.
- **Animation:** Motion (formerly Framer Motion) — `import { motion } from "motion/react"`.
- **Fonts:** always `next/font` (Next) or self-host `@font-face` + `font-display: swap`.
  Never `<link>` Google Fonts in production. (For JP, self-host or subset the JP
  font — full Noto Sans JP is 7,000–16,000 glyphs; subset to what the page uses.)
- **State:** local `useState`/`useReducer` for isolated UI; global (Zustand /
  Jotai / context) only to avoid deep prop-drilling. **NEVER** use `useState` for
  continuous input-driven values (scroll progress, mouse position, pointer
  physics) — use Motion's `useMotionValue` / `useTransform` / `useScroll`.
  `useState` re-renders the tree every frame and collapses on mobile.
- **Icons:** one library per project (`@phosphor-icons/react`, `hugeicons-react`,
  `@radix-ui/react-icons`, `@tabler/icons-react`); standardize `strokeWidth`
  (1.5 or 2.0). Never hand-roll icon SVG paths. `lucide-react` on explicit
  request only.
- **Dependency verification (mandatory):** before importing any 3rd-party lib,
  check `package.json`; if missing, output the install command first. Never
  assume a library exists.
- **Breakpoints:** `sm 640 / md 768 / lg 1024 / xl 1280 / 2xl 1536`.
- **Layout mechanics:** contain pages with `max-w-[1400px] mx-auto` (or a JP-EC
  wider container if density demands it). `min-h-[100dvh]`, never `h-screen`
  (iOS Safari address-bar jump). CSS Grid over flexbox percentage math
  (`grid grid-cols-2 gap-4`, never `w-[calc(50%-1rem)]`).

---

## 2. Motion — allowed vs forbidden

**Hardware acceleration:** animate ONLY `transform` and `opacity`. Never `top`,
`left`, `width`, `height`. `will-change: transform` sparingly, only on elements
that actually animate.

**Forbidden patterns (hard bans):**
- `window.addEventListener("scroll", ...)` — runs every scroll frame, jank-prone.
  Use `useScroll()`, GSAP `ScrollTrigger`, IntersectionObserver, or CSS
  `animation-timeline: view()`.
- Custom scroll-progress via `window.scrollY` in React state — re-renders every
  frame.
- `requestAnimationFrame` loops that touch React state — use motion values.
- Bare `linear` / `ease-in-out` / instant state changes — use spring
  (`stiffness:100, damping:20`) or a custom cubic-bezier
  (`cubic-bezier(0.16, 1, 0.3, 1)`).

**Motivated & honored:** every animation justifies itself in one sentence
(hierarchy / storytelling / feedback / state transition). Marquee max one per
page. If `MOTION_INTENSITY > 3`, the page must honor `prefers-reduced-motion`
(below) AND actually move; otherwise drop the dial to 3 and ship clean static.

---

## 3. Canonical code skeletons

### 3.1 Scroll-Reveal Stagger (the default for JP pages — light, no pinning)

Use for feature lists, testimonial grids, logo walls — "enter on scroll". Prefer
this over GSAP whenever you don't need pin/scrub.

```tsx
"use client";
import { motion, useReducedMotion } from "motion/react";

export function RevealStagger({ items }: { items: string[] }) {
  const reduce = useReducedMotion();
  return (
    <ul className="grid gap-6">
      {items.map((item, i) => (
        <motion.li
          key={item}
          initial={reduce ? false : { opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.6, delay: i * 0.06, ease: [0.16, 1, 0.3, 1] }}
        >
          {item}
        </motion.li>
      ))}
    </ul>
  );
}
```

### 3.2 Sticky-Stack (GSAP — high-motion only)

A real card-stack on scroll (not a sequential reveal list). Critical points:
`start: "top top"`, `pin: true`, every card except the last is pinned, the
scale/opacity transform is driven by the NEXT card's trigger.

```tsx
"use client";
import { useRef, useEffect } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useReducedMotion } from "motion/react";

gsap.registerPlugin(ScrollTrigger);

export function StickyStack({ cards }: { cards: React.ReactNode[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    if (reduce || !ref.current) return;
    const ctx = gsap.context(() => {
      const cardEls = gsap.utils.toArray<HTMLElement>(".stack-card");
      cardEls.forEach((card, i) => {
        if (i === cardEls.length - 1) return;
        ScrollTrigger.create({
          trigger: card, start: "top top",
          endTrigger: cardEls[cardEls.length - 1], end: "top top",
          pin: true, pinSpacing: false,
        });
        gsap.to(card, {
          scale: 0.92, opacity: 0.55, ease: "none",
          scrollTrigger: { trigger: cardEls[i + 1], start: "top bottom", end: "top top", scrub: true },
        });
      });
    }, ref);
    return () => ctx.revert();
  }, [reduce]);

  return (
    <div ref={ref} className="relative">
      {cards.map((card, i) => (
        <div key={i} className="stack-card sticky top-0 min-h-[100dvh] flex items-center justify-center">
          {card}
        </div>
      ))}
    </div>
  );
}
```

### 3.3 Horizontal-Pan (GSAP — high-motion only)

Wrapper is pinned; inner track slides horizontally as the user scrolls vertically.
Common failure: animation starts before the section is pinned — fix with
`start: "top top"`.

```tsx
"use client";
import { useRef, useEffect } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useReducedMotion } from "motion/react";

gsap.registerPlugin(ScrollTrigger);

export function HorizontalPan({ children }: { children: React.ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    if (reduce || !wrap.current || !track.current) return;
    const ctx = gsap.context(() => {
      const distance = track.current!.scrollWidth - window.innerWidth;
      gsap.to(track.current, {
        x: -distance, ease: "none",
        scrollTrigger: {
          trigger: wrap.current, start: "top top",
          end: () => `+=${distance}`, pin: true, scrub: 1, invalidateOnRefresh: true,
        },
      });
    }, wrap);
    return () => ctx.revert();
  }, [reduce]);

  return (
    <section ref={wrap} className="relative overflow-hidden">
      <div ref={track} className="flex h-[100dvh] items-center">{children}</div>
    </section>
  );
}
```

**Library boundaries:** Motion (`motion/react`) for UI motion; GSAP + ScrollTrigger
for scroll-telling; Three.js for 3D. Never mix GSAP/Three.js with Motion in the
same component tree.

---

## 4. Performance & accessibility guardrails

- **Reduced motion (mandatory):** any motion above `MOTION_INTENSITY 3` must
  honor `prefers-reduced-motion`. In Motion, `useReducedMotion()` → degrade to
  static; in CSS, gate behind `@media (prefers-reduced-motion: no-preference)` or
  disable under `reduce`. Infinite loops, parallax, scroll-hijack, magnetic
  physics all collapse to static.
- **Core Web Vitals:** LCP < 2.5s (hero via `next/image priority` or preload),
  INP < 200ms, CLS < 0.1 (reserve space for images/fonts/embeds). Run Lighthouse
  before declaring done. (JP EC pages are image-heavy — lazy-load everything
  below the fold and subset JP fonts, or LCP/CLS will fail.)
- **DOM cost:** grain/noise filters ONLY on fixed `pointer-events-none`
  pseudo-elements (`fixed inset-0 z-[60] pointer-events-none`), never on
  scrolling containers. `backdrop-blur` only on fixed/sticky elements (nav,
  overlays), never on scrolling containers (GPU repaints kill mobile FPS).
- **Z-index restraint:** never spam arbitrary `z-50`/`z-10`; reserve z-index for
  systemic layers (sticky nav, modal, overlay, grain) and document the scale.
- **Interactive states (full cycles):** skeleton loaders matching final layout
  shape (never circular spinners); composed empty states; inline form errors /
  contextual toasts. Button contrast WCAG AA (4.5:1 body, 3:1 large); ghost
  buttons over photos need a scrim/stroke. Visible focus ring is required, not
  optional. Forms: label above input, error below, `gap-2`, no placeholder-as-label.

---

## 5. Redesign protocol (audit-first)

Misclassifying greenfield vs redesign is the biggest source of bad redesign
output. **Detect the mode first**, then audit before touching anything.

- **Modes:** Greenfield / Redesign-Preserve (modernize without breaking the
  brand) / Redesign-Overhaul (new visuals, preserve content + IA). If ambiguous,
  ask once: "Preserve the existing brand, or start visually from scratch?"
- **Audit before touching:** document brand tokens (colors, type, logo, radii),
  information architecture (page tree, nav, conversion paths), content blocks
  (what's working vs filler), patterns to preserve (signature interactions, hero,
  copy voice), patterns to retire (AI-slop tells, broken layouts, dead links,
  perf traps), the existing dial reading, and the **SEO baseline (the #1 redesign
  risk)**.
- **Preservation rules:** do not change IA / slugs / anchor IDs / nav labels
  unless asked (SEO + muscle memory). Extract existing brand colors before
  applying the palette rules (an already-purple brand stays purple). Preserve
  copy voice (visual modernization ≠ rewrite). Don't regress a11y wins. Respect
  analytics events — don't rename buttons/fields/section IDs tracking depends on.
- **Modernization levers (priority order, stop when the brief is satisfied):**
  1. Typography refresh (biggest lift per unit of risk)
  2. Spacing & rhythm
  3. Color recalibration (desaturate, unify neutrals, keep brand accent)
  4. Motion layer (dial-appropriate micro-interactions)
  5. Hero & key-section recomposition
  6. Full block replacement (only when unsalvageable)
- **Never change silently (needs explicit approval):** URL structure / slugs,
  primary nav labels, form field names/order, brand logo/wordmark, legal /
  consent / cookie copy.
- **Decision:** IA + content + SEO sound → targeted evolution (levers 1–4, ~70%
  of value at ~40% of risk). Structural visual debt (broken IA, no design system,
  broken mobile) → full redesign with strict content preservation. Brand itself
  changing → greenfield.

---

## 6. Dark mode protocol

Dual-mode by default for consumer-facing pages (but follow the brief — JP EC is
often light-only; B2B SaaS frequently wants dark).

- **Token strategy (pick one):** Tailwind `dark:` variant (every color utility
  paired: `bg-white dark:bg-zinc-950`), OR CSS variables with semantic tokens
  (`--surface`, `--text-primary`, `--accent`) swapped under `[data-theme="dark"]`
  / `@media (prefers-color-scheme: dark)`.
- **Enforced regardless of brand colors:** WCAG AA contrast (AAA for hero copy);
  hierarchy parity (a CTA that pops in light pops in dark); brand fidelity (don't
  desaturate the brand into dark mode); **no pure `#000` and no pure `#fff`** —
  off-black / off-white preserve depth.
- **One theme per page, locked at the root** — sections do not invert mid-scroll.
  Respect `prefers-color-scheme`; add a manual toggle if either mode loses brand
  expression. Test in BOTH modes before finishing.
