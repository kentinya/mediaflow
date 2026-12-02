# Task PATCH-20261202-2 — 自动化弹卡提交时保持正文稳定

用户已授权激活本独立修复。Developer 按本 Task 实施并交 B 独立复核。

```text
Task ID: PATCH-20261202-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

T3：只改 Web 提交呈现，同时验证真实发布和未知结果衔接。
规划前 `main` 工作区和暂存区干净；激活前仅有本 Task 草案，治理检查通过。
上一个独立修复的验收保留在 `b42edd6b:TASK.md`；不重开已验收 Task 或 Slice。
适用 [V2-AUTO-013/014](docs/v2-requirements.md#automation-forms-and-direct-run-once--current-slice49-pass--closed)、
V2-UX-004/013 和[当前旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)。

### 目标与现状

从「自动化 → 新建自动化任务／编辑／复制」填写并提交。等待时按钮文字、表单和阅读位置不变，
不显示进度文案或动画；成功时平滑关卡并沿用右上角提示。只有遇到问题才在卡内提示：
确定失败保留输入并指明下一步，结果不明才显示核对入口。

用 Chromium 390×520、生产 Web 构建及独立真实 Python / SQLite 测试实例，分别暂停三条写请求：
新建插入「正在创建…」使名称框下移约 122px；编辑同时出现「发布结果待核对」及「保存暂不可用」，
名称框下移 291px、正文滚动区域缩到 16px；复制表单被「复制结果待核对」整块替换。
三条写请求各一次，放行后原成功提示和关闭均完成。截图和日志见本机
`.git/validation-evidence/patch-20261202-2-base/`。

### 实施与验收

1. 在三张卡区分**请求在途**和**结果待核对**的呈现。保留发送前的原命令持久化、提交拦截、
   权限及核对逻辑；不要将已保留的意图直接当成结果不明。编辑在途不能因待核对保护而提前显示
   「保存暂不可用」；真正的权限或读取失败仍须准确显示。
2. 在途保持同一表单、正文尺寸、滚动位置和页脚排版；主按钮保留原文字并暂不可重复触发，
   不加「创建中…／保存中…」、进度块或转圈。保留原离开保护；只有明确尝试离开且被拦截时，
   才提示原因。不禁止编辑卡提交后的继续输入，也不改变已提交的候选。
3. 正常成功的退场过程中不重新启用按钮、不插入卡内成功块、不切到空壳；原右上角提示、
   列表读回、上下文和返回焦点不变。编辑在途有新输入时仍留卡保留它。确定拒绝继续留卡并指明
   修正或重读方式；结果不明或重开保留的未决命令仍可只读核对，不能重新发送。
4. 在真实入口按帧对比点击前、响应未返回及成功退场，验证按钮不换文字、不出现进度或待核对提示，
   正文节点、相对卡片的位置和滚动保持。覆盖快／慢响应、桌面／390×520、减少动态效果、键盘提交、
   三条写请求各一次；补验真正的未知、编辑继续输入和无效／拒绝／并发冲突分支。

### 验证计划

Developer：补充在途布局与待核对区分的回归，复用真实发布用例检验失败、回读、命令计数和焦点；
运行受影响用例和静态检查（从仓库根目录执行）：

```sh
npm --prefix web run test -- run src/features/operations/{AutomationCreateDialog,AutomationLifecyclePage,AutomationListCopy,AutomationSuccessToast}.test.tsx
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- tests/e2e/automation-presentation.spec.ts
git diff --check
```

B：对准确候选检查全部差异并独立复验上述门禁与在途/退场证据，再用构建后的真实站点验证
新建、编辑、复制及失响应后的重开核对：

```sh
npm --prefix web run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-{create-dialog,lifecycle}.python.spec.ts
```

不改后端、发布协议、权限、持久化、运行一次、移除或其他卡片。若需要改变提交互斥、
未决释放或命令语义，先由 B 重新定级；不以延迟响应或关闭全局动画掩盖问题。
