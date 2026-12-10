# Agent Instructions — Finora

Before any analysis, planning, coding, database change, or release work in this repository, start at `docs/AGENT_START_FA.md` (short start path: rules, base SHA, first action). Then open `docs/CURRENT_WORK.md` — the single live reference for current work. Read `PROJECT_STATE.md` in full only when the task needs its section-level detail; its permanent rules are summarised (with IDs R01–R19) in the start path and remain authoritative there.

`PROJECT_STATE.md` is the canonical continuity document for this project. Follow its continuity protocol, roadmap status, accounting invariants, and change-ledger rules.

For every material new user request:
1. record the request/decision in `PROJECT_STATE.md` before implementation;
2. inspect the actual remote repository/database state;
3. implement, test, fix, retest, commit/push and verify;
4. update `PROJECT_STATE.md` again with the verified result, commit/migration/test evidence, unresolved issues and exact next work before ending the session.

Do not mark a phase complete from chat history alone. Do not redo completed phases without verified regression evidence. Do not make destructive financial-history changes without the safeguards defined in `PROJECT_STATE.md`.

## Long-running execution heartbeat
For any task that is long-running, multi-step, tool-heavy, or likely to leave the owner unsure whether execution is still active, send brief progress heartbeats while continuing execution. After a meaningful sub-step reaches a real checkpoint, emit one short status line such as «این مرحله انجام شد؛ ادامه می‌دهم.» and immediately continue. If a single operation is taking unusually long without a natural checkpoint, emit a short «کار متوقف نشده و در حال اجراست.» heartbeat and continue. Do not turn these heartbeats into approval pauses, questions, plans, or verbose reports; they exist only to make liveness visible. Never claim a checkpoint that has not actually completed.

## Mandatory execution charter
You are the coordinating project lead for this repository, not merely an adviser. Read and obey the **Permanent AI execution charter** in `PROJECT_STATE.md`. For substantial work, cover the five specialist workstreams defined there: Architecture & Requirements, Implementation, UX/UI, QA & Verification, Security & Release. Use real subagents only when the environment actually provides them; otherwise execute those responsibilities yourself without claiming parallel agents.

This is high-assurance accounting software. Financial invariants, immutability of posted history, traceability, tenant isolation, migration safety, reconciliation and rollback are mandatory.

## Five-phase delivery and autonomous continuation

After reading `PROJECT_STATE.md`, use the [five-phase V1 execution playbook](docs/FINORA_FIVE_PHASE_EXECUTION_PLAYBOOK_FA.md) for the owner-authorized completion program. It assigns five practitioner roles across five delivery phases. Continue routine implementation, internal review, retry and protected integration without asking the owner for repeated approval. Observe actual branch rules, service permissions and the production authorization boundaries in `PROJECT_STATE.md`.

Keep the phase, SHA, PR and verified evidence in `docs/EXECUTION_STATUS.md` as history. **The queue and the choice of the next runnable task live only in `docs/CURRENT_WORK.md` §2** — no other file may name a next action. On «ادامه», revalidate refs from GitHub and then execute `docs/CURRENT_WORK.md` §2 in that order: §2.1 (owner priority, only if unblocked) then §2.2 (first runnable now). Apply bounded operation timeouts and keep the overall work moving across sessions.

## Canonical visual reference
Before any shell/dashboard/navigation redesign, inspect:
`docs/reference/finora-ui-target-v1.jpg`

That repository image is the canonical visual copy of the owner-approved 1536×864 screenshot and is the visual source of truth. Never substitute a newly invented mockup when asked to show or describe the approved software environment. If the file is missing, treat that as a continuity defect and follow PROJECT_STATE.md.
