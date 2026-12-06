# Task 63.1 — 修正完整 JSON 导入的冲突恢复与回执收尾

```text
Task ID: 63.1
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: cf0f293c0ef6bc69e4da1018431501eb28c8966b
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED — A63-01 CORRECTION ONLY
Next Action: B REVIEWS A63-01 RECEIPT AND ACTIVE DISPLAY
```

依据提交的 [Slice 63 合同与 A63-01](SLICE.md#a-final-review--fix-required)，修正 RO-4／AC-05。
原 Task 63.1 的计划与 B PASS 分别见 `7d2270ad:TASK.md`、`b8ec61cf:TASK.md`；
原交接见 `aa918885:TASK.md`。保留 Task Base，不新开 Task。

## 目标与旅程

管理员从「系统设置 → 配置工具 → 导入配置」提交完整 JSON。另一会话先保存后，旧稿保留，
但不能直接再应用。管理员可在已有「配置内容 → 配置 JSON」复制当前正文，合入自己的改动，
替换导入框中的旧稿，再按原「核对并应用」发布。丢回包时核对原请求；确认曾发布就结束这次导入，
另有更新则显示哪个版本当前生效。确知未发布时保留输入供修正。

## Developer — 开发指导与范围

仅改 `web/src/features/configuration/ConfigurationPage.tsx` 和下列两处现有测试。

1. 完整 JSON 使用录入时绑定的 revision ID／version／digest 提交。在
   `applyConfigurationImport` 的 409 恢复和 `verifyApplicationOutcome` 的只读刷新里，
   不再用新状态改写现有正文的 `jsonImportBaseline`，也不在提交时用实时状态补旧稿基线。
   已知旧稿继续保留并停用应用，说明如何用当前配置重做；普通本地校验拒绝且基线未变时，仍可直接修正再应用。
2. 复用已有只读「配置 JSON」和导入框：冲突恢复时，在已加载且与所读 Active 一致的 JSON 视图上
   用现有文本复制动作记录所展示修订的身份；管理员清空旧稿、粘贴按这份正文整理的新稿时采用该身份。
   后续刷新或切换导入种类不能替旧稿换版，也不能解除旧稿的冲突状态。不自动合并、不读取系统剪贴板，
   不加按钮或常规导入步骤。若处理新稿期间又换版，不能覆盖更新；请求仍受现有服务端围栏约束。
3. 在 `verifyApplicationOutcome` 按原请求区分结果：`COMMITTED` 和 `SUPERSEDED`
   与正常成功一样清空本次完整 JSON 输入、基线和导入错误；仍分别显示本次发布和当前 Active。
   `NOT_COMMITTED` 保留原稿和原基线；基线已变则走同一换稿路径。`UNRESOLVED` 或核对读取失败
   保持只读核对，不解锁提交。不清空其他表单输入，不持久化完整 JSON，不改配置包、损坏 Active
   显式替换及分组设置的各自行为。

不改 API、发布事务、权限、诊断或凭据政策；不改首发、外部依赖和任务执行。

## 验收

- [ ] 两会话从同一版起步：A 改保留天数，B 改另一日志字段。B 收到 409 后保留旧稿；
  刷新和再次尝试原操作不新增发布，A 的值不回退。B 从已有视图取当前正文，合入自己的改动并明确提交，
  两项改动同时读回。整理新稿期间又有发布时，不覆盖新胜出版本。
- [ ] 服务端已写、只丢当次回包：核对同一请求。原发布仍是 Active 或已被另一发布替代，
  两种情况下均清空已提交的完整 JSON，原按钮不能再发第二次 POST，读回的发布序号不增加。
  核对不到时仍只读；查明未提交时保留输入，同版可修正并重新应用，已换版只允许按当前配置换稿。
- [ ] 原合法 JSON 提交与非法输入修正仍可用；合法环境变量引用无需部署凭据，保存不运行诊断。

### Developer — 新增／修改与直接受影响测试

- 在 `web/src/features/configuration/ConfigurationPage.test.tsx` 扩展现有完整导入与重连用例：
  断言旧稿基线不漂移、已提交稿被清空、未提交稿仍可修正且未确认不能提交。
- 在 `web/tests/e2e/configuration-settings.python.spec.ts` 扩展现有双会话、拒绝后修正及丢回包场景，
  用两项不同日志改动走完整恢复，并覆盖当前／已被替代两种发布回执。在修正场景加 `[A63-01]`，
  用实际浏览器请求、Active 序号及读回值断言零额外发布；使用现有真实 Python／SQLite 夹具。

在 `web/` 运行：

```sh
npm run test -- run src/features/configuration/ConfigurationPage.test.tsx
npm run typecheck
npm exec -- prettier --check src/features/configuration/ConfigurationPage{,.test}.tsx tests/e2e/configuration-settings.python.spec.ts
npm run build
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts -g 'A63-01|Task63[.]1|two sessions|lost apply answer' --output=test-results/task63.1-a63-01
```

在仓库根运行 `python3 scripts/check_governance.py`、`git diff --check`，提交候选与实际受影响测试结果。

### B — acceptance and full regression

审查原 Task Base 到新候选全区间，并对照 `a61b50f5` 确认本次只修 A63-01。先用现有真实浏览器
复走「首次拒绝／原请求核对 → 再尝试原提交 → 按当前配置换稿 → 读回」；在生产构建、临时 SQLite 上
核对实际 POST 次数、提交版本和最终值。再执行[开发流程 T4](docs/development-workflow.md#shared-full-regression-commands)；
新 Web 构建、受影响浏览器及包含新 Web 的候选镜像重新验收。只有执行输入相同的结果才复用，并记录差异。
测试耗时须少于复核轮次的一半，除非用户另准验收窗口。通过后重评 Slice 全部结果并交回 A，不改 CURRENT 或关闭 Slice。

### 上一候选 Developer 交接 — A63-01

- 完整 JSON 与录入时的 Active 身份绑定。冲突后保留旧稿；从已有只读视图复制当前完整配置并清空旧稿、粘贴新稿后，按所复制的修订提交。再次换版时不覆盖新值。
- 回包丢失按原请求核对。确认曾发布即清空本次 JSON；确定未发布则保留原稿和基线，核对不明或读取失败时不重发。
- 上述 Developer 命令全部执行：配置页单测 28 项、生产构建上的真实 Python／SQLite Chromium 旅程 7 项；类型、格式、治理和差异检查通过。并行检查批次耗时 14 秒。原始日志见本工作树 Git 目录 `validation-evidence/<候选 SHA>/developer-a63-01/`。
- T4 完整回归及包含新 Web 的候选镜像验收由 B 执行。

### B 复核上一候选 — FIX REQUIRED

复核原 Base `cf0f293c0ef6bc69e4da1018431501eb28c8966b` 到候选
`f1640642604f385454cc60443620b92d1fb7186a`，本轮产品差异集中在完整 JSON 恢复。
生产构建及 7 项真实 Chromium 用例通过，已确认旧稿不会直接覆盖、已提交稿会清空且不会重发。

**A63-01 未完成（P1，RO-4／AC-05）：回执与当前生效值仍可能说反。** 管理员导入 JSON，发布成功但回包丢失。
原请求核对读到它已发布；此时另一管理员从「常规设置 → 日志」应用更改。原页面接着读到另一份 Active，
却仍说「本次发布是当前生效值」，同一结果卡列出的两个修订又确实不同。实测仅有一次导入 POST；不是重复写入。

**Developer 修正：** 在 `verifyApplicationOutcome` 中，完整 JSON 回执的已发布事实取自原请求；
「仍生效／已被替代」取自该发布修订与随后成功读到的 Active 身份对照。结果卡、完成提示和下一步都用同一结论，
不要显示已经过时的「当前生效」说明。沿用已发布就清空、未知不重发的行为。不改 API 或其他配置旅程。
在既有 `configuration-settings.python.spec.ts` 的 `[A63-01]` 丢回包场景补这一时序：
服务端返回原请求核对结果后、交给页面前，从另一会话保存日志设置；断言原稿已清空、只发布一次，
页面说明原导入曾发布并显示另一会话的实际 Active。复跑本 Task 的受影响检查并提供候选。

B 原始日志和临时复现用例见工作树 Git 目录
`validation-evidence/f1640642604f385454cc60443620b92d1fb7186a/b-a63-01/` 的
`native.log`、`receipt-timing.log`、`receipt-timing-probe.spec.ts`。T4 未启动，修正后再验收。

### Developer 交接 — 回执与 Active

- 完整 JSON 用原请求回执确认曾发布，再用随后读取的 Active 判定是否仍生效。结果卡和提示使用同一结论，不再显示旧回执的生效说明。
- 真实浏览器复验：核对端点返回 `COMMITTED` 后，另一会话从「常规设置 → 日志」发布。原页面分别显示两份修订、清空导入框，且没有第二次导入 POST。
- 指定受影响检查通过：单测 28 项、生产构建上的 Python／SQLite Chromium 用例 8 项，以及类型、格式、治理和差异检查。检查批次耗时 13 秒。原始日志见工作树 Git 目录 `validation-evidence/<候选 SHA>/developer-a63-01-receipt/`。T4 完整回归与候选镜像验收交 B。
