# DeepFlow Harness (for Orca)

面向 **Orca + Antigravity (Neo) + OpenCode (DeepSeek 4.1 Flash)** 的确定性单任务全自动开发闭环工具。
单任务跑成稳定黑盒后，配合 Orca 多 Worktree 即可零干扰并行推进多个复杂需求、深层 Bug 或性能优化任务。

## 闭环架构

1. **阶段 A（人机交互对齐）**：在 Orca GUI Chat 里用 `/grill-me` 与 Neo 把需求、边界与验证标准聊透，生成结构化状态机文档 `.ai/plan.md`；或在终端直接跑 `deepflow` 交互式启动 `agy -i`。
2. **阶段 B（全自动确定性闭环）**：在当前 Orca Worktree 的托管终端 Tab 中运行，不阻塞 GUI、不超时，并实时同步进度到 Orca 左侧边栏 Worktree 卡片：
   - **Step 1 `plan`**：从已有 `.ai/plan.md` 开始（或根据 `--task` 由 Neo 生成）。
   - **Step 2 `refine`（最多 2 轮，支持早停）**：DeepSeek 读代码 + `.ai/plan.md` 提工程疑问；若返回 `NO_QUESTIONS` 且 `Locked Plan` 已就绪则提前锁定，否则 Neo 回答并结构化拍板。
   - **Step 3 `implement` + 校验熔断 + 受控动态重规划（Bounded Replan）**：DeepSeek 按 `Locked Plan` 编码 → 自动运行项目构建/检查/测试命令 → 失败时把 `.ai/verify-error.log` 喂回同一会话自动修复（默认最多 2 次）；若连修未果或 DeepSeek 触及 `## Replan Triggers` 主动举手（`NEED_REPLAN` / `.ai/blocker.md`），自动将现场打包回弹给 Neo 做三路结构化裁决（`PATCH_PLAN` 原地修订 / `ROLLBACK_AND_REPLAN` 干净回滚换路 / `ABORT_TO_HUMAN` 停机喊人，默认上限 `maxReplans=1`），并强制开全新 DeepSeek 会话按新计划重试；超限才彻底熔断并点亮 Orca 未读红点。
   - **Step 4 `self_review`（强制新开干净会话）**：生成 `.ai/self.diff` → 不带 session ID 启新 DeepSeek 会话做独立自审修复 → 复验通过后打临时 `checkpoint-1`。
   - **Step 5 `audit_1` + `fix_1`**：Neo 使用 `--json-schema` 审查 `base..checkpoint-1` 写入 `.ai/review-1.md` 并给出确定性 `APPROVE | RE_REVIEW` → DeepSeek 修复并复验，打 `checkpoint-2`。
   - **Step 6 条件 `audit_2` + `fix_2`**：仅当 Audit 1 为 `RE_REVIEW` 时，Neo 只审增量 `checkpoint-1..checkpoint-2`；必要时 DeepSeek 终修。
   - **Finalize（归档与报告）**：
     - 默认 `git reset --soft <base>` 合并临时 WIP commits 留下干净工作区 diff；
     - 用 DeepSeek 4.1 Flash 提炼去噪，生成人类可读的精炼开发报告 `.ai/report.md`，并**默认同步落盘到正式文档目录 `docs/dev-reports/<YYYY-MM-DD>-<slug>.md`**（随代码改动一起待审查提交；可通过 `--report-dir` 改目录或 `--no-report-dir` 关闭）；
     - 自动将本轮全套过程文件快照归档至 `.ai/archive/<YYYYMMDD-HHMM>-<slug>/`（防下次任务覆盖、不污染 Git）；
     - 生成 `.ai/summary.md`（含耗时与 Token 账单），并将 Orca 卡片置为 `in-review` + 未读红点提醒。

## 安装

```powershell
# 1. 注册全局 deepflow 命令
npm link

# 2. 安装全局 /deepflow Skill（Antigravity & OpenCode）
npm run install-skill
```

## 日常使用方式

### 方式 1：Orca GUI（推荐，体验最好）
1. 在 Orca 中打开目标 Worktree 的 Antigravity (Neo) Chat；
2. 用 `/grill-me` 聊透需求；
3. 确认后直接输入 `/deepflow` —— Neo 会自动写入 `.ai/plan.md` 并执行 `deepflow --from-plan --spawn`，在当前 Worktree 新开托管终端 Tab 异步跑完全程，你可以立刻切去下一个 Worktree。

### 方式 2：Orca 终端一条龙
```powershell
# 交互启动 agy grill-me，写入 .ai/plan.md 后退出 agy 即自动接管
deepflow

# 已有 .ai/plan.md，直接跑全自动闭环
deepflow --from-plan

# 一句话需求全自动（不经过人工交互）
deepflow --task "优化列表滚动时的内存抖动问题并补充单测"

# 中途熔断或网络中断后从断点续跑
deepflow --resume

# 查看当前进度
deepflow --status
```

## 配置优先级

1. CLI 参数：`--neo-model`、`--coder-model`、`--rounds`、`--verify "<cmd>"`、`--no-verify`、`--verify-retries`、`--max-replans <n>`、`--no-replan`、`--report-dir <dir>`、`--no-report-dir`、`--slug <name>`、`--no-report`、`--no-archive`、`--keep-wip`、`--force-audit-2`
2. 项目级配置文件 `.ai/flow.json`（可选）：
   ```json
   {
     "neoModel": "gemini-4-neon-high",
     "coderModel": "opencode-go/deepseek-v4.1-flash",
     "maxRefineRounds": 2,
     "maxVerifyRetries": 2,
     "maxReplans": 1,
     "verify": ["npm run typecheck", "npm test"],
     "reportDir": "docs/dev-reports"
   }
   ```
3. `.ai/plan.md` 中的 `## Verify Commands` 代码块
4. 自动探测（`package.json` / `gradlew` / `Cargo.toml` / `go.mod` / `pyproject.toml`）

> `.ai/` 会自动写入当前仓库的 `.git/info/exclude`，不污染 `git status` 或项目自身的 `.gitignore`。
