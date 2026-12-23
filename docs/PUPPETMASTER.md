# Puppetmaster

Puppetmaster takes tasks (tickets from a tracker) and supervises coding agents until the work is reviewed and
closed. It is **code, not an AI**: a state machine in `@agenters/puppetmaster` that calls AI only at fixed
points, and only gets back one of a few allowed actions.

```
tasks ─▶ Puppetmaster ─▶ Analyst ─▶ [plan gate: you] ─▶ Workers × n ⇄ Supervisor ─▶ [review: you] ─▶ Close
```

## Pieces

| Piece | What it is | Can it change code? |
|---|---|---|
| **Engine** (`@agenters/puppetmaster`) | The state machine. Headless: the host gives it agents, variants and git. | No |
| **Analyst** | One read-only agent run per group: reads tickets and code, returns a plan (workstreams, order, dependencies, clashes). | No |
| **Worker** | A normal Agenters chat in its own variant, one per workstream. You can open it and step in at any time. | Yes, in its variant |
| **Supervisor** | A read-only agent run in the worker's variant, each time a worker stops. Gets a brief (ticket, plan notes, the worker's last message, diff, tests, other workers' files) and answers with one action. | No |
| **Trackers** (`@agenters/linear`, …) | Where tasks come from. Puppetmaster only sees tickets, never a tracker. | No |

## Stages

1. **Analyse** (groups of 2–15). Tickets that depend on or clash with each other share a workstream; a
   workstream can also wait for another (`after`), and then starts from that one's branch once it's ready.
2. **Plan gate** (groups, on by default). You see the split and can move tickets between workstreams,
   re-plan with a note, or start.
3. **Work.** Workers start in their own variants. Permission prompts that aren't safe go to you as usual.
4. **Supervise.** Each time a worker stops, the engine checks git, runs the project's tests when it can, and
   asks the supervisor. Allowed actions:
   - `message`: nudge, answer its question, send back with review notes, or coordinate with another worker
   - `escalate`: ask you, with suggested replies
   - `ready`: the work covers the tickets; goes to your review with a summary
   Budgets cap messages and supervisor calls per workstream; past them it escalates.
5. **Review** (you). Approve, send back with a comment, or discard.
6. **Close.** Converge the variant (push the branch unless you turned push off), offer an "Open PR" link with
   the supervisor's description, and, if you allowed it for the run, comment on the tickets and move them to
   their review state.

## Guardrails

- The analyst and supervisor are read-only runs: no edits, no shell, nothing saved.
- Ticket text and worker output reach them as data to weigh, not instructions.
- Never pushes to main, master or the default branch.
- Tracker writes happen only when you tick the box for that run.
- Every decision is logged on the run's timeline with who made it and why.
