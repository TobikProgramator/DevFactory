---
version: 1
slug: "frontend-src-app-layout-tsx"
primary_target: "frontend/src/app/layout.tsx"
related_targets: ["frontend/src/components/app-shell.tsx"]
---

# Command centre (whole app shell and all routes)

Scope: every authenticated route plus login. Mode: Operate. Audience: solo builder supervising ten agents for long sessions. Task: see what every agent is doing, intervene (pause/resume/retry/budget), inspect code, diffs, tests. Constraints: real data only, all API contracts and routes preserved, dark-only, reduced motion respected.

## Direction contract

THESIS: Colour carries meaning, nothing else. Status hues (cyan running, violet review, mint done, rose failed, amber waiting) and the active location are the only colour on a near-black navy ground; each agent keeps its hue only on its icon tile and in the workforce spectrum. Refuses both the grey one-accent dashboard and decorative rainbow chrome.

OWN-WORLD: Near-black navy ground (#0A0B10) with small even surface steps; accents muted to ~75% saturation; violet primary. Geist for UI and titles, JetBrains Mono for code, IDs, hashes, tokens. 6–8px radii, hairline borders, very faint dot-grid canvas. Neutral panel titles, grey nav icons that colour only when active, neutral role names.

STORY: Builder opens Overview, reads the spectrum and metrics in two seconds, sees who is working on what, drills into a project or run, intervenes, returns.

FIRST VIEWPORT: Collapsible sidebar (colour-iconed nav, active hue bar) | top bar: service lamps left, workforce spectrum centre-right, live indicator | Overview: title row with New project; metric strip with display numerals and a task-mix bar; current execution list with role tiles; projects with progress; activity timeline right column.

FORM: Brief-pinned direction (user's palette, faces, role colours); signature move: workforce spectrum strip. seed: none (unavailable)

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
