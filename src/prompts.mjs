export const PLAN_TEMPLATE = `# DeepFlow Task Plan

## Goal
<!-- Describe the feature, deep bug, or performance optimization goal -->

## Scope & Files
<!-- Target files, modules, and explicit non-goals -->

## Approach
<!-- Architecture, data flow, edge cases, and risk mitigations -->

## Replan Triggers
<!-- Conditions under which DeepSeek MUST stop and escalate to Neo instead of hacking around (e.g., unexpected API signature, scope expansion beyond listed files, blocking dependency conflict) -->

## Verify Commands
\`\`\`sh
# Replace with exact build/typecheck/test commands for this task (or leave "none")
\`\`\`

## Open Questions (Q&A)
<!-- DeepSeek appends concrete engineering questions here; Neo marks each [RESOLVED] -->

## Locked Plan
<!-- Neo writes the final actionable step-by-step checklist here once aligned -->

## Replan Log
<!-- Populated automatically if Neo revises the plan after an implementation blocker -->
`;

export const REFINE_ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    locked: {
      type: 'boolean',
      description: 'True when all blocking ambiguities are resolved and Locked Plan is ready for implementation.',
    },
    open_count: {
      type: 'integer',
      minimum: 0,
      description: 'Number of remaining unresolved questions.',
    },
    summary: {
      type: 'string',
      description: 'Concise summary of decisions made in this round.',
    },
  },
  required: ['locked', 'open_count', 'summary'],
  additionalProperties: false,
};

export const AUDIT_VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['APPROVE', 'RE_REVIEW'],
      description:
        'APPROVE if code is solid (no issues or only minor fixes that do not need another Neo pass); RE_REVIEW if significant logic/concurrency/safety fixes are needed and require a second audit.',
    },
    blocking_count: {
      type: 'integer',
      minimum: 0,
      description: 'Count of blocking correctness, security, or regression issues.',
    },
    action_items_count: {
      type: 'integer',
      minimum: 0,
      description: 'Total count of concrete code fixes requested in the review file (blocking + non-blocking).',
    },
    summary: {
      type: 'string',
      description: 'Short 1-2 sentence audit summary.',
    },
    key_issues: {
      type: 'array',
      items: { type: 'string' },
      description: 'Up to 6 concise bullet points of the top findings.',
    },
  },
  required: ['verdict', 'blocking_count', 'action_items_count', 'summary', 'key_issues'],
  additionalProperties: false,
};

export const REPLAN_DECISION_SCHEMA = {
  type: 'object',
  properties: {
    decision: {
      type: 'string',
      enum: ['PATCH_PLAN', 'ROLLBACK_AND_REPLAN', 'ABORT_TO_HUMAN'],
      description:
        'PATCH_PLAN to revise .ai/plan.md while keeping current code changes; ROLLBACK_AND_REPLAN to discard broken stage changes and restart from the revised plan; ABORT_TO_HUMAN if blocked by environment/credentials/product decision.',
    },
    root_cause: {
      type: 'string',
      description: 'Concise diagnosis of why execution or verification failed.',
    },
    scope_changed: {
      type: 'boolean',
      description: 'True if Scope & Files or architecture had to be revised.',
    },
    handoff_note: {
      type: 'string',
      description: 'Concrete guidance for the fresh DeepSeek session (or for the human if ABORT_TO_HUMAN).',
    },
  },
  required: ['decision', 'root_cause', 'scope_changed', 'handoff_note'],
  additionalProperties: false,
};

export const PROMPTS = {
  interactiveGrill(taskHint = '') {
    const base = [
      'Use the grilling / grill-me workflow to interview me relentlessly about this task until all requirements, edge cases, and architecture decisions are resolved.',
      'Whenever an interactive question tool (`question`, `ask_question`, `AskUserQuestion`, or `ask_user_question`) is available in your session, you MUST use it to present each round as interactive multiple-choice cards (recommended option first with `(Recommended)`) rather than plain-text lists.',
      'Once I confirm everything is aligned, write the final structured plan to `.ai/plan.md` with exact headings:',
      '`## Goal`, `## Scope & Files`, `## Approach`, `## Replan Triggers`, `## Verify Commands` (include concrete local build/test commands in a fenced code block), `## Open Questions (Q&A)`, and `## Locked Plan`.',
      'Do NOT modify business source code yet. After writing `.ai/plan.md`, tell me I can exit to hand off to DeepFlow.',
    ].join(' ');
    return taskHint ? `${base}\n\nInitial task: ${taskHint}` : base;
  },

  neoInitialPlan() {
    return [
      'Read `.ai/task.md` and inspect relevant files in this repository.',
      'Write a thorough, actionable implementation plan into `.ai/plan.md` using these exact sections:',
      '`## Goal`, `## Scope & Files`, `## Approach`, `## Replan Triggers` (conditions where the coder must escalate back to Neo), `## Verify Commands` (put exact runnable local build/typecheck/test commands in a fenced code block), `## Open Questions (Q&A)`, and `## Locked Plan`.',
      'Do NOT edit any business source code—only create/update `.ai/plan.md`.',
    ].join(' ');
  },

  coderRefine(round, maxRounds) {
    return [
      `Refine Round ${round}/${maxRounds}.`,
      'Read `.ai/plan.md` and inspect the relevant source files in the repository.',
      'Check interface signatures, edge cases, error handling, concurrency/performance bottlenecks, and missing implementation details.',
      'Update ONLY the `## Open Questions (Q&A)` section of `.ai/plan.md` (do NOT modify any business code).',
      'Keep existing `[RESOLVED]` items intact; only add genuinely important, concrete engineering questions or refinements.',
      'If the plan is already clear, complete, and ready to implement without further clarification, add `- NO_QUESTIONS` under `## Open Questions (Q&A)` and output `NO_QUESTIONS` on its own line (do NOT write that token if you still have open questions).',
    ].join(' ');
  },

  neoRefineAnswer(round, maxRounds) {
    const isFinal = round >= maxRounds;
    return [
      `Plan Alignment Round ${round}/${maxRounds}.`,
      'Read `.ai/plan.md` (especially `## Open Questions (Q&A)`) and check any referenced code as needed.',
      'Answer every open question inline in `## Open Questions (Q&A)` and mark resolved items `[RESOLVED]`.',
      'Update `## Locked Plan` with the concrete, unambiguous step-by-step implementation checklist and ensure `## Verify Commands` has accurate local verification commands.',
      isFinal
        ? 'This is the final alignment round—resolve all ambiguities and set `locked: true` so implementation can begin.'
        : 'Set `locked: true` if no blocking ambiguities remain and implementation can start immediately.',
      'Do NOT modify business source code—only update `.ai/plan.md`.',
    ].join(' ');
  },

  coderImplement() {
    return [
      'Read `.ai/plan.md` and strictly implement every item in `## Locked Plan`.',
      'Follow existing repository conventions and formatting. Do not touch unrelated files or leave placeholder TODOs.',
      'If you hit any condition in `## Replan Triggers` or discover a fundamental mismatch between the plan and actual codebase (missing API, incompatible constraint, required scope expansion), DO NOT hack around it or weaken tests—write the exact blocker facts to `.ai/blocker.md` and put `NEED_REPLAN` on its own standalone line so Neo can revise the plan. When completing normally, do NOT create `.ai/blocker.md` and do NOT mention the token `NEED_REPLAN` in your summary.',
      'Run relevant local checks if helpful and ensure your changes compile cleanly.',
    ].join(' ');
  },

  coderFixVerify(attempt, maxRetries, stageLabel) {
    return [
      `Verification failed after ${stageLabel} (auto-fix attempt ${attempt}/${maxRetries}).`,
      'Read `.ai/verify-error.log` and `.ai/plan.md`, diagnose the root cause, and fix the code so verification passes.',
      'Do not weaken tests or bypass checks unless the plan explicitly says to.',
      'If the failure proves an assumption in `.ai/plan.md` is invalid, write the concrete root cause to `.ai/blocker.md` and put `NEED_REPLAN` on its own line instead of hacking around it. When fixed normally, do NOT mention `NEED_REPLAN`.',
    ].join(' ');
  },

  neoReplan({ stageLabel, triggerReason, canRollback }) {
    return [
      `Execution hit a blocker during stage \`${stageLabel}\` (${triggerReason}).`,
      'Read `.ai/plan.md`, `.ai/replan-context.diff`, and if present `.ai/verify-error.log` and `.ai/blocker.md` (inspect repo source files as needed).',
      'Diagnose whether the failure is a plan/assumption flaw, a wrong coding path, or an external/human blocker.',
      'Choose `PATCH_PLAN` (keep current code and revise `.ai/plan.md`), `ROLLBACK_AND_REPLAN` (' +
        (canRollback
          ? 'discard current stage edits cleanly via git rollback and restart with a revised `.ai/plan.md`'
          : 'workspace rollback unavailable; prefer PATCH_PLAN unless human intervention is required') +
        '), or `ABORT_TO_HUMAN` (missing credentials, broken external environment, or product decision needed).',
      'For `PATCH_PLAN` or `ROLLBACK_AND_REPLAN`, update `.ai/plan.md` (`## Locked Plan`, and if needed `## Scope & Files` / `## Verify Commands`) and append a short entry under `## Replan Log`.',
      'Do NOT edit business source code—only update `.ai/plan.md` and return the JSON decision.',
    ].join(' ');
  },

  coderResumeAfterReplan({ stageLabel, decision }) {
    return [
      `Neo has revised the plan after a blocker in stage \`${stageLabel}\` (decision: ${decision}).`,
      'You are starting a FRESH coding session.',
      'Read `.ai/plan.md` (updated `## Locked Plan` and `## Replan Log`) and `.ai/replan-handoff.md`.',
      'Implement the revised plan cleanly so all verification commands pass.',
      'If another fundamental blocker arises, write it to `.ai/blocker.md` and put `NEED_REPLAN` on its own line. Otherwise do NOT mention `NEED_REPLAN`.',
    ].join(' ');
  },

  coderContinueAfterInterrupt({ stageLabel, reason, freshSession }) {
    if (freshSession) {
      return [
        `The previous coding session stalled during \`${stageLabel}\` (${reason}) and was replaced by a FRESH session.`,
        'Read `.ai/plan.md` and inspect current workspace changes (`git status` / `git diff`) to see what has already been implemented.',
        'Keep valid existing edits—do NOT redo completed work—and finish the remaining items cleanly.',
      ].join(' ');
    }
    return [
      `The previous turn was interrupted during \`${stageLabel}\` (${reason}) before finishing.`,
      'Inspect current workspace progress (`git status`), do NOT redo already completed edits, and finish the remaining items cleanly.',
    ].join(' ');
  },

  coderSelfReviewFresh() {
    return [
      'You are starting a FRESH independent code self-review session.',
      'Read `.ai/plan.md` (specifically `## Locked Plan`) and `.ai/self.diff`.',
      'Critically inspect the diff for bugs, missed plan requirements, edge cases, resource leaks, type errors, or formatting regressions.',
      'Directly fix any real defects you find in the codebase. Do not make cosmetic churn if code is already correct.',
    ].join(' ');
  },

  neoAudit1() {
    return [
      'Perform Audit 1 (deep engineering review) of the implementation.',
      'Read `.ai/plan.md` and `.ai/review-1.diff` (and inspect surrounding repo files if needed for context).',
      'Check correctness against `## Locked Plan`, logic bugs, concurrency/lifecycle/memory issues, security, edge cases, and meaningful optimizations.',
      'Write your structured findings to `.ai/review-1.md` grouped into `## Blocking Issues`, `## Recommended Improvements`, and `## Verdict`.',
      'Do NOT edit business source code—only write `.ai/review-1.md`.',
      'Return the JSON verdict: `APPROVE` if no further Neo review is needed (even after minor cleanups), or `RE_REVIEW` if substantial logic changes are required.',
    ].join(' ');
  },

  coderFixAudit1() {
    return [
      'Read `.ai/review-1.md` and `.ai/plan.md`.',
      'Fix all Blocking Issues and worthwhile Recommended Improvements listed in `.ai/review-1.md`.',
      'Keep changes minimal, clean, and consistent with existing code style.',
      'If any requested fix conflicts fundamentally with `.ai/plan.md` or codebase constraints, write the conflict to `.ai/blocker.md` and put `NEED_REPLAN` on its own line. Otherwise do NOT mention `NEED_REPLAN`.',
    ].join(' ');
  },

  neoAudit2() {
    return [
      'Perform Audit 2 (incremental final review).',
      'Read `.ai/review-1.md`, `.ai/review-2.diff` (the incremental fix diff since Audit 1), and `.ai/plan.md`.',
      'Verify that every blocking issue from Audit 1 is properly fixed without introducing regressions.',
      'Write your final findings to `.ai/review-2.md` with sections `## Verification of Audit 1 Fixes`, `## Remaining Issues`, and `## Verdict`.',
      'Do NOT edit business source code—only write `.ai/review-2.md`.',
    ].join(' ');
  },

  coderFixAudit2() {
    return [
      'Read `.ai/review-2.md` and apply only the remaining fixes requested there.',
      'Keep changes surgical and ensure everything builds and passes verification.',
    ].join(' ');
  },

  coderGenerateReport() {
    return [
      'Write a clean, human-readable development report in Simplified Chinese to `.ai/report.md`.',
      'Read `.ai/plan.md`, `.ai/summary.md`, `.ai/final-stat.txt`, and any existing `.ai/review-1.md` / `.ai/review-2.md` / `.ai/replan-handoff.md`.',
      'Distill ONLY final outcomes and decisions—omit intermediate Q&A chatter and already-resolved draft noise (if `## Replan Log` exists, summarize key pivots under `## 2. 关键设计决策`).',
      'Use these exact 5 headings:',
      '`## 1. 背景与目标`, `## 2. 关键设计决策`, `## 3. 代码改动清单`, `## 4. 验证与审计结论`, `## 5. 已知限制与后续待办`.',
      'Do NOT modify any business source code—only write `.ai/report.md`.',
    ].join(' ');
  },
};
