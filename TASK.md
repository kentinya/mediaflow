# Task 63.1 — 完整 JSON 导入冲突后可确认整份覆盖

```text
Task ID: 63.1
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: cf0f293c0ef6bc69e4da1018431501eb28c8966b
B Reviewed Head: 96b83a3faa3eacd6ad06aca7020a8ac01fe6e64e
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED — A63-01 CORRECTION ONLY
Next Action: B REVIEWS A63-01 AND RUNS T4
```

依据已提交的 [A63-01 退回验收](SLICE.md#a-final-review--fix-required)，在原 Task 修正 RO-4／AC-05。
已修正的旧稿不自动换版、丢回包不重发、回执随当前 Active 更新，均保留。上一轮交付和 T4 证据见
`01417c32:TASK.md`；A 退回记录见 `de544e99:SLICE.md`。

## 目标与旅程

管理员从「系统设置 → 配置工具 → 导入配置 → 完整配置 JSON」恢复一份备份。若另一会话先把
日志保留期从 30 改为 31，首次提交被拒并保留备份。原页读回变更并说明后，管理员可在原操作位
明确确认整份覆盖，原样恢复到 30；也可核对当前 JSON、编辑导入稿后再确认。两种选择都不要求复制、
清空、粘贴或重新进页面。如果核对后又换版，本次确认没有覆盖胜出版本；读回后由管理员重新决定。

## Developer — 开发指导与范围

仅改 `web/src/features/configuration/ConfigurationPage.tsx` 和下面两处现有测试。不改 API、发布事务、
权限、诊断或凭据规则；不改配置包、不可读 Active 的显式替换、分组设置或成功导入的原入口。

1. 移除只读「配置 JSON」的复制记录和导入框的粘贴判定。常规导入仍使用录入时的 Active 身份；
   首次 409 保留原文、显示未发布。若提交前的正常读回已发现旧稿，或原请求核对确认未提交且已换版，
   进入同一核对流程，不把旧稿换成普通提交。
2. 复用现有状态读取和导入区的同一个主按钮。先只读：取得可用 Active 的修订 ID、序号和摘要，
   单独固定为待确认版本，不改旧稿基线。提示「生效配置已更新，本次是整份覆盖，不会合并」，
   说明确认针对刚读回的哪一版，并允许用户从已有「配置内容」自行查看。主按钮此时才显示
   「确认整份覆盖并发布」。未读到可用 Active 时，原操作位只允许重新读取，不能写入。
   不新增按钮、弹窗或页面。
3. 只有点击这个明确的覆盖动作，才用**该次核对版本**与按钮点击时的完整正文发出一次现有发布请求。
   刷新、切换导入类型或编辑正文不等于确认；后台的更新不替换已展示的核对版本。
   服务端拒绝第二次换版时，保留正文，读回新版本并重新展示确认，不自动提交。
   本地校验拒绝仍保留输入供修正，成功清空本次导入。
4. 保留 `verifyApplicationOutcome` 的原请求核对机制：未知时只读，确定未提交时保留输入；
   确定已发布时清空原稿、不重发，结果卡与完成提示继续区分原发布和最新读回的 Active。

## 验收

- [ ] 原样恢复：两会话从 30 天开始，另一会话先保存 31；原稿第一次收到 409 后留在原页。
  核对、刷新、切换导入类型、清空或粘贴本身均不新增发布。无需复制或合并当前 JSON，明确确认后，
  发送的正文等于原备份，读回 30 天，且只新增一份成功发布。
- [ ] 确认只绑定所核对的版本：确认前另一会话再保存，例如 31 → 32，原确认请求仍带 31 对应
  的版本并被服务端拒绝。32 保持，原稿保留；核对 32 后再明确确认才能整份恢复。读取失败不能写。
- [ ] 现有合法导入及错误后修正仍可用；回包丢失走原请求核对，已发布不重发，最新 Active 更新后
  两处回执提示一致；未提交且已换版时用同一确认路径。

### Developer — 新增／修改与直接受影响测试

- 更新 `web/src/features/configuration/ConfigurationPage.test.tsx` 的复制／粘贴用例：
  断言只读失败不能发 POST、读回及编辑不提交，明确点击才用固定的版本和完整正文。
- 在 `web/tests/e2e/configuration-settings.python.spec.ts` 改写现有 `[A63-01]` 双会话用例，
  从「配置内容」读回胜出值，在原入口确认备份，不模拟剪贴板或重载页面。覆盖确认期间再换版，
  断言每次真实请求的正文、版本、HTTP 结果及 Active；保留现有回执、原稿保留与不重发用例。

在 `web/`：

```sh
npm run test -- run src/features/configuration/ConfigurationPage.test.tsx
npm run typecheck
npm exec -- prettier --check src/features/configuration/ConfigurationPage{,.test}.tsx tests/e2e/configuration-settings.python.spec.ts
npm run build
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'A63-01|two sessions|lost apply answer' --output=test-results/task63.1-overwrite
```

在仓库根运行 `python3 scripts/check_governance.py`、`git diff --check`；提交候选与实际受影响测试结果。

### Developer — 审查交接

完整 JSON 冲突后保留正文，原按钮只读核对后提供明确的整份覆盖；确认提交锁定核对版，后台读回不换版。
真实双会话验证两次 409 均不改 Active，确认第二个胜出版本后原样恢复，只新增一份发布。
配置页单测 29 项、真实浏览器回归 8 项，类型检查、格式检查和生产构建均通过。
原始日志和构建摘要位于工作树 Git 目录 `validation-evidence/<本次候选 SHA>/developer-a63-01-overwrite/`。
T4 和独立验收由 B 执行。

### B — acceptance and full regression

独立审查原 Task Base..新候选，以真实 Web、Python API 和临时 SQLite 复走原样恢复、再次换版
及原请求核对；先核对正文、基线、请求次数和实际生效值，再跑[开发流程 T4](docs/development-workflow.md#shared-full-regression-commands)。
Web 全量、原生验收和候选镜像按新 Web 输入执行；复用结果需证明执行输入一致。测试占本轮耗时
少于一半，另获授权的 T4 窗口除外。通过后重评全部 Slice 结果并交 A，不改 CURRENT 或关闭 Slice。

### 本次规划核对

B 在 `96b83a3f` 的生产构建独立复跑 A 的真实浏览器旅程：原页读到胜出的 31 天后，
原样粘贴备份仍不能应用；重进再显式应用同一份 JSON，真实 API 接受并读回 30 天。
复现日志见工作树 Git 目录 `validation-evidence/96b83a3faa3eacd6ad06aca7020a8ac01fe6e64e/b-a63-01-overwrite-plan/restore-current.log`。
