# Task PATCH-20261201-1 — 整理规则卡片与新建条件

```text
Task ID: PATCH-20261201-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 9323a51677427ddbd5a41d88e6716b03c471c77f
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
Reviewed: 9323a51677427ddbd5a41d88e6716b03c471c77f..b54320844da2390896c62e713b298b9982022d52
Handoff: 7498758af1b725740e0492efc3bf91befa32e07c
Decision: FIX REQUIRED
Next: DEVELOPER FIX SAME TASK
```

本地 `main` 的 Base 为 `9323a516`，计划前工作区与暂存区均干净，治理检查通过。问题在该版本的真实 Python/SQLite 测试站复现。适用 `V2-RULES-003/004/007/010/011`，沿用整理规则现有入口、字段和发布合同。
[整理规则完整旅程](docs/product-experience.md#recognition-and-rules)

## B 复核 · Web 回归仍检查旧的启停文案

从「整理规则 → 识别类型 → 添加识别类型」打开卡片，开关旁显示「启用」，按空格后显示「停用」。这符合本 Task 的验收。现有 Web 回归在同一条旅程仍等待「已启用」，首次断言超时，后续停用和再次启用的断言也仍使用旧文案。
[失败的断言](web/tests/e2e/rules-readiness.spec.ts#L685)

Developer 将该用例的三个状态文案断言同步为「启用」「停用」「启用」，保留原有键盘切换和复选框状态断言。先运行 `npm run test:e2e -- tests/e2e/rules-readiness.spec.ts` 并提交实际结果。B 在新候选执行 T4 全量门禁。

B 已审查完整范围。交接相对源码候选只修改 `TASK.md`。生产构建通过，真实 Python 浏览器定向 3 项和 Python 命令定向 3 项通过。独立在浏览器用新建 AND 组试识别，确认样例分别匹配并输出 C、正常不匹配。空组保存未发请求，补条件后只发一次保存且重开读回。桌面深色和 390×300 浅色的元数据开关可用空格切换，取消后重开仍显示原状态。Web 受影响用例 1 项失败，已保留日志与 trace，全量 T4 等修正候选。

证据位于 `.git/validation-evidence/b54320844da2390896c62e713b298b9982022d52/B-review/`。

## 复现与验收

1. 从「整理规则 → 概览」点击「添加类型策略」，再从已有行分别打开「编辑」和「复制」。三张卡仍显示「基本信息」「识别类型与策略引用」「状态」。三个入口都移除这三处小标题，继续显示 ID、名称、识别类型、四个策略选择器、优先级和启用状态。保留说明「复用下游策略不会改变识别类型」。
2. 从「整理规则 → 识别规则 → 添加识别规则」第一次打开卡片。条件类型显示「条件组」，组合方式默认「始终匹配」，界面上没有「添加条件」。手动选择「全部条件 (AND)」才出现按钮。将新建草稿默认设为「全部条件 (AND)」，让用户打开即能添加首个条件。填好 ID、名称和输出类型后，空组提交应提示至少添加一个条件并保留输入。用户添加条件后能保存，重新编辑可读回所选组合、字段、运算符和值。单个条件和显式「始终匹配」继续可选，编辑和复制展示来源条件。
3. 从元数据策略打开添加卡，滚到启用区。当前行挤成「启用 [开关] 已启用」。同一浏览器打开「文件 → 添加资源库」，可见资源库开关、状态文字和间距的实际样式。六个支持启停的规则族在添加、编辑、复制中使用同样紧凑、对齐的开关行，开关旁只显示一次当前状态「启用」或「停用」，说明在下一行。点击和空格都能切换，切换后保存、重开可读回，取消编辑或复制回到原清单。整理策略的卡片和清单以操作配置字段为准。

## 开发指导

- 在 `RulesObjectForm.tsx` 的 `typeBindings` 分支对三个 `Section` 复用已有的 `showTitle={false}`。保留字段、分组和已有说明，重点走概览的真实入口。
- 新建识别规则读取 `rules_workspace_commands.py` 的表单默认值。在这份新建表单默认值和对应 Web 测试夹具中设置空 AND 组，复用 `ConditionBuilder` 已有的加条件操作，在现有条件组校验反馈处告诉用户如何修正。由既有命令处理精确 Active、引用校验和发布，运行时条件仍使用已有 AND、OR、NOT 和 ALWAYS 语义。
- 通过共享表单的 `enableSwitch` 统一六族。以 `StorageFilesPage.tsx` 的资源库开关 `mf-files-toggle` 为参照。当前规则表单的通用 `.mf-rules-field > label` 盖过开关行的内联布局。调整开关行选择器及间距，让控件和状态同行居中，并保留可访问名称和键盘焦点。轻量复用已有开关样式，在两套主题和短屏实际核对文字、轨道和说明。
- 范围为以上三处及对应测试，沿用现有列表动作、规则命令、启停合同与定稿的其余卡片结构。

## 测试与交接

- Developer 扩展现有 `RulesWorkspacePage.test.tsx`、`rules-workspace.python.spec.ts` 及表单默认值测试。覆盖概览三种入口、识别规则首次添加条件、空组提示、保存读回、来源为「始终匹配」的编辑或复制，以及六族开关布局和整理策略原有表单。实站在桌面与 390px 窄屏核对深浅主题和键盘，至少走一次停用保存后读回和一次取消草稿。
- Developer 在仓库根目录运行 `.venv/bin/python -m unittest tests.test_v2_rules_workspace_commands`、`python3 scripts/check_governance.py` 和 `git diff --check`。在 `web/` 运行 `npm run test -- run src/features/rules/ src/entities/rules/ src/shared/ui/rules-form-styles.test.ts`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build`，再用 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/rules-workspace.python.spec.ts` 复验真实入口。
- B 审查完整 Base..候选。独立核对三条旅程、匹配与不匹配样例、启停草稿与已发布状态，并执行 T4 门禁。新增表单默认值会进入识别规则的发布候选，因此回归须核对精确 Active、已有规则语义及 C 复用 A 的策略后仍为 C。
[T4 门禁](docs/development-workflow.md#shared-full-regression-commands)

B 的复现日志与并排比较所用截图位于 `.git/validation-evidence/9323a51677427ddbd5a41d88e6716b03c471c77f/B-review-rules-followup/`。

### Developer 交接 · 类型策略卡片、首个条件与启停开关

源码候选 `b54320844da2390896c62e713b298b9982022d52`；B 以 Task Base
`9323a51677427ddbd5a41d88e6716b03c471c77f` 至该候选复核。未推送、未发布、未自签 PASS。

- **类型策略卡片。** 概览的添加、已有行编辑和复制共用三处 `showTitle={false}`，不再显示「基本信息」「识别类型与策略引用」「状态」。ID、名称、识别类型、四个策略选择器、优先级、启停及「复用下游策略不会改变识别类型」均保留，真实三入口已逐一核对。
- **识别规则首个条件。** 后端表单权限与 Web 夹具的新建默认值改为空 AND 组，打开即可添加条件。AND／OR／NOT 空组在本地提示「请至少添加一个条件，或将组合方式改为『始终匹配』」，不发保存请求并保留 ID、名称和输出类型。添加条件后实际保存、重开可读回组合、字段、运算符和值；单个条件与显式 ALWAYS 继续可用，编辑和复制保留来源条件。真实浏览器还发现非空 AND 切到 ALWAYS 时隐藏子条件仍被提交的问题，现已在切换时清空，后端保存与复制读回通过；运行时条件语义未改。
- **六族启停开关。** 共享 `enableSwitch` 只显示一次当前状态「启用／停用」，保留复选框可访问名称、说明下一行及草稿保存合同。开关行使用与文件资源库一致的 42×24 轨道、18px thumb、9px 间距和同行居中布局。桌面深色覆盖六族添加／编辑／复制，其余深浅主题与 390px 组合覆盖六族添加；整理策略仍无启停字段，原表单及清单回归通过。实际完成点击与空格切换、停用保存后读回，以及修改后取消并确认放弃、重开仍读回已保存停用值。
- **最终验证。** 根目录 `tests.test_v2_rules_workspace_commands` 45 项通过；规则相关 Vitest 8 文件 171 项通过；`typecheck`、`lint`、`format:check`、`build` 通过。真实 Python/SQLite `rules-workspace.python` 最终 23 项通过（2.1 分钟）。治理检查 PASS，聚焦 Ruff 与 `git diff --check` 通过。首轮真实浏览器 21 项通过、2 项新增用例失败；修正测试定位与 canonical 文件入口后暴露并修复上述 ALWAYS 隐藏子条件问题，最终完整文件重跑通过。
- **定向证据。** `.git/validation-evidence/b54320844da2390896c62e713b298b9982022d52/developer/` 保存验证摘要及桌面／390px、深浅主题四张实站截图；构建为 `index-CdeuguGI.js` / `index-ac2T461h.css`。截图已逐张核对轨道、状态、说明与底部操作，所有六族及三模式另有浏览器计算样式和交互断言。
- **剩余风险与分工。** Developer 未执行全仓 T4 门禁；B 需运行完整回归，并独立核对匹配／不匹配样例、精确 Active、引用校验及 C 复用 A 策略后仍为 C。生产构建保留既有 chunk-size 提示；无未解决的 Task 测试失败，未执行推送或发布。

### Developer 交接 · 启停状态文案断言同步

源码候选 `c3e1e2507139c5e2baf1cc22f35cb760f4df02c7`（父 `68fc0fef`）；B 以 Task Base
`9323a51677427ddbd5a41d88e6716b03c471c77f` 至该候选复核。未推送、未发布、未自签 PASS。

- **改动。** 仅 `web/tests/e2e/rules-readiness.spec.ts` 的 `every family keeps its purpose-built Add form…` 用例：`.mf-rules-switch-text` 的三个状态断言由「已启用／已停用／已启用」改为「启用／停用／启用」，沿用同一「整理规则 → 识别类型 → 添加识别类型」入口，键盘空格切换、`toBeChecked`／`not.toBeChecked` 与六族循环、页脚与关闭断言均未改。`toHaveText` 传字符串本就比对规范化后的完整文本，旧文案再次出现会失败。
- **实际验证。** `web/` 运行 `npm run test:e2e -- tests/e2e/rules-readiness.spec.ts`：14 项通过（10.2 秒），含该用例；`typecheck`、`lint`、`format:check` 通过。根目录 `git diff --check` 干净，`python3 scripts/check_governance.py` 为 PASS。e2e 使用既有构建产物 `index-CdeuguGI.js`／`index-ac2T461h.css`，本轮未改 `src/`，产物与候选源码一致。
- **过程说明。** 首轮给 `toHaveText` 附加 `{ exact: true }` 被 `typecheck` 以 TS2353 拒绝（该断言只接受 `ignoreCase`／`signal`／`timeout`／`useInnerText`），已移除后再跑上述 e2e；提交内容只有三处文案。
- **证据与剩余风险。** `.git/validation-evidence/developer-patch-20261201-1-round2/` 保存验证摘要、e2e 日志与静态检查日志。本轮未跑真实 Python/SQLite `rules-workspace.python.spec.ts`、Vitest 全量、Python 全量、构建与打包，均由 B 在 T4 门禁执行；请 B 在修正候选上复跑该 e2e 文件并核对六族开关只出现一次当前状态。
