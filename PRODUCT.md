# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A solo technical builder running DevFactory on their own machine. They describe a product, then keep the command centre open for long sessions while ten specialist agents plan, build, review, test and deliver it. They watch live progress, step in when something pauses or fails, adjust budgets and models, and inspect the code, diffs, terminal output and test results the agents produce.

## Product Purpose

DevFactory is an autonomous AI software development company that runs locally. Ten LLM agents (Project Manager, Software Architect, UI/UX Designer, Tech Lead, Frontend, Backend, Database, QA, Security, DevOps) take a plain-language idea through requirements, architecture, planning, implementation on Git branches inside isolated Docker sandboxes, review, QA/repair and delivery, ending with a runnable app and live preview. Success: the builder can see at a glance what every agent is doing, trust what they see, and intervene quickly.

## Positioning

Everything the interface shows comes from recorded activity: real model calls, real tool executions, real exit codes. Nothing is simulated; without a model provider configured, workflows pause and say so.

## Operating Context

- Self-hosted via Docker Compose; frontend at localhost:3000 (Next.js 15, Tailwind, SWR, React Flow, Monaco, Recharts), backend FastAPI at :8000 with a WebSocket event stream.
- Long-running sessions; live updates over WebSocket and SWR polling.
- Pipeline phases: Requirements → Architecture & design → Plan review → Implementation → QA & repair → Delivery.
- Routes: Overview, Projects (list, new, detail with 11 tabs), Agent workforce (+ per-agent), Task board, Orchestration graph, Development workspace (files, terminal), Testing & QA, Git & changes, Execution environments, Usage & costs, Settings, Run detail, Sign in (Google).

## Capabilities and Constraints

- Preserve all API contracts, routing, live data, and behavior; never substitute mock data.
- Costs are estimates; a model with no price data says so rather than showing $0.
- Terminal commands run inside the project's sandbox container, never on the host.
- Sidebar collapse is a user toggle remembered per browser, and auto-collapses on narrow screens.

## Brand Commitments

- Name: DevFactory. Existing mark: three stations on a production rail.
- User-pinned (2026-11-11 redesign brief): dark midnight-navy foundation with coordinated accents (violet, coral, cyan, mint, amber, rose); type Geist for UI and headings (changed from Manrope + Space Grotesk on 2026-11-11 at the user's request for a simpler modern face), JetBrains Mono for code, IDs, hashes, tokens and metadata. Never Inter.
- Role identity colours: PM violet, Architect blue, Frontend coral, Backend cyan, Database amber, QA mint, Security rose, DevOps orange, Tech Lead violet.
- 2026-11-11 follow-up: user asked for muted colours, a darker app and less clutter. Colour is reserved for state and current location; decoration stays neutral.
- 2026-11-11 information architecture: GitHub is the structural reference. Projects behave like repositories (Overview, Code, Issues, Pull requests, Actions, Agents, Tests, Docs, Preview, Settings); issues are the agents' tasks (real fields only: type as label, agent as assignee, complexity as size; no invented priority or milestones); pull requests are task branches with Tech Lead reviews; Actions are recorded agent runs and sandbox executions. Orchestration, the live dashboard and cost analytics stay custom. Search and notifications are frontend-only over real API data.
- Voice: plain, precise, factual. Expressive and playful in detail, serious in substance.

## Evidence on Hand

Real data only, from the running backend. No testimonials, benchmarks or customers exist; none may be invented.

## Product Principles

1. Truth over theatre: every figure, status and animation reflects recorded state.
2. Glanceable at the scale of ten agents: status and identity readable without reading text.
3. Intervention is one step away: pause, resume, retry and budget controls stay in reach.
4. Personality in the details, density in the layout.

## Accessibility & Inclusion

Respect prefers-reduced-motion; status is never conveyed by colour alone (always paired with a label or icon); WCAG AA text contrast on dark surfaces.
