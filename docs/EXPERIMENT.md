# The experiment

**Question:** can a team of AI agents on a cheaper model, working in parallel the way a software company does,
beat a single strong agent at building software?

**Short answer, from this experiment: no.** One engineer agent beat the team on every project, small or large,
on speed and on cost. The team's parallelism mostly did not happen, and where it was forced to happen it got more
expensive, not faster.

This page is the long version: what was built, what was measured, what went wrong, what was changed in response,
and what the numbers do and do not show.

## Setup

DevFactory is a local platform that runs a software team of ten LLM agents: Project Manager, Software
Architect, UI/UX Designer, Frontend, Backend and Database Engineers, QA, Security and DevOps engineers, and a
Tech Lead who plans, reviews every branch and decides on delivery. Each engineer works on its own Git branch in
its own Docker sandbox. The platform merges reviewed work, runs the project's own tests on `main`, files repair
tasks when they fail, and delivers.

- **The team's model:** every agent ran on OpenAI's `gpt-6-luna`.
- **The single strong agent:** Claude (Fable 5.2, then Opus 5.5) in Claude Code. It wrote almost all of
  DevFactory itself (a few early edits came from other tools):
  about 24,000 lines across a FastAPI backend, an execution service, a Next.js interface and 2,900 lines of
  tests.
- **What was measured:** every model call, tool call and agent run is recorded in DevFactory's database. The
  figures below come from there, not from memory.

Totals for all real projects: **75 million tokens over 2,624 model calls**. Three quarters were cache reads,
which providers bill at a fraction of the normal price.

## Results

| Project | How it was built | Wall time | Agent runs | Tokens | Outcome |
|---|---|---|---|---|---|
| Snake game | full team, 8 tasks | 49 min | 28 | 7.8M | delivered |
| Mario-style platformer | one engineer, 1 task | 3 min | 3 | 0.5M | delivered and published to GitHub Pages |
| "Make the background red" (a snake game imported from GitHub) | full team | 13 min | 14 | 1.5M | done |
| "Make the background green", same game, 20 minutes later once sizing existed | one engineer | 0.8 min | 3 | 0.2M | done |
| Other small changes ("make the snake a cat", "make the jumps higher", …; ×6) | one engineer | 0.4–1.3 min each | 3 each | 0.05–0.3M each | done |
| Personal finance dashboard, round 1 | full team, 9 tasks | 75 min | 28 | 9.9M | 5 of 9 tasks done; not usable |
| Personal finance dashboard, round 2 | full team, forced parallel | 77 min | 61 | **51.4M** | 4 of 7 tasks done; cancelled |

Round 2 of the finance dashboard is the purest test of the idea. By then the platform planned wide, let tasks
start before the work they built on was merged, and ran up to six engineers at once. It peaked at **6 agents
working simultaneously and averaged 2.9**. It also spent 51 million tokens in 77 minutes and still did not
deliver.

For comparison, the single-agent estimate for the same finance dashboard is **1.5 to 3 hours and a few million
tokens**. That figure is an estimate, not a measured run; see [What this does not show](#what-this-does-not-show).

## Why the team lost

**1. Parallelism mostly did not happen.** Until plans were forced to be wide, real runs averaged at most 1.14
agents working at a time. Plans came out as chains: set up the project, then the backend, then the frontend, then
tests, each waiting for the one before. Ten agents with one task ready at a time is one agent with overhead.

**2. Every task pays for coordination.** Each task starts cold: a fresh agent rediscovers the repository (one
project saw 830 file reads), does its part, waits for review, gets merged, and conflicts with its siblings. A
single agent pays for none of that and keeps the whole design in mind.

**3. Failures cascade.** A setup task that called itself "blocked" stopped every task chained behind it, and the
finance dashboard's first round delivered nothing because of it. Agents misread their environment: a package
install run inside a script had no network, and the engineer concluded the sandbox's network was broken. Others
were given criteria the sandbox made impossible, such as running Docker. A single agent notices and fixes these
in passing; a team escalates, waits and retries.

**4. Context cost grows with the square of a run's length.** Every model call re-sends the whole conversation.
One dashboard run took 124 steps; its context grew to 71,000 tokens, and that single run used 4.6 million
tokens, over 90% of it re-sending history. Long runs on a large codebase are where token budgets go.

**5. The harness is part of the result.** Several of the worst losses were the platform's fault, not the model's:

- a test database that existed but never reached sandboxes created before it;
- a "retry" that revived a superseded round, so the same app was being built twice at once;
- restarts during runs that threw away tens of minutes of work.

A multi-agent system has many more places for this kind of bug to hide.

## What the experiment changed

The platform was reshaped by what the runs showed. Each change is in the commit history.

- **One engineer by default.** The Tech Lead sizes every project. Anything one engineer can build end to end,
  including a full-stack web app with a database, is one task with no planning documents and one review. The
  full team is reserved for work that splits into large independent parts, or that needs written requirements
  or a security review first.
- **Work in stretches with hand-offs.** An engineer works for 40 steps, writes a hand-off note (what is done,
  what is left, which files matter) and a fresh run continues from the note. Each stretch starts again near 5k
  tokens instead of one run climbing to 70k+, so cost grows roughly linearly with the work instead of with its
  square.
- **Compaction.** Once a run's history passes about 20k tokens, older turns keep an outline and drop file
  contents, long tool output and the provider's replayed reasoning.
- **Stuck work goes to the Tech Lead,** who investigates and retries the task with new guidance, drops it, or
  asks the person. "Resume" fixes failures instead of skipping them.
- **The person stays in control:**
  - retry with a note, hold, skip, edit or accept any task;
  - answer the agents' questions;
  - approval gates before building, merging or delivery;
  - a "fix this" button on any failure;
  - per-round cost and time check-ins.

## What this does not show

- **The single-agent side is not a measured run.** The strong agent built DevFactory itself, a larger codebase
  than any project it ran, but nobody timed it building the finance dashboard from the same brief. A fair rematch
  would run both on the same brief with the clock running.
- **The one-engineer rerun of the finance dashboard was never finished.** The rerun was submitted as a change
  request, and change requests are still sized by the older rule. It was sized as a team (Architect plus
  Designer), then paused during planning.
- **Small sample, one model.** A handful of projects, one model for every team member, one person directing
  the experiment. A stronger model in the engineer seats, or a different mix per role, could change the picture.
- **The harness evolved during the experiment.** Later runs benefited from fixes the earlier ones exposed, and
  some losses were caused by restarting the platform mid-run.

## If you want to repeat it

DevFactory runs locally with Docker; see the [guide](GUIDE.md). Every run records its model calls, tool calls,
tokens and wall time, and each round in a project's overview shows its time, agent runs and average and peak
parallelism. To reproduce the comparison:

1. Build the same brief twice in DevFactory: once sized as a team (project settings), once as one engineer.
2. Give a single strong agent the same brief, outside DevFactory, with the clock running.
3. Compare wall time, tokens and whether the result passes its own tests.
