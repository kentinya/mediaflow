# Task PATCH-20261201-1 — 整理规则卡片与新建条件

```text
Task ID: PATCH-20261201-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: 9323a51677427ddbd5a41d88e6716b03c471c77f
Difficulty: Medium
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

本地 `main` 的 Base 为 `9323a516`，计划前工作区与暂存区均干净，治理检查通过。问题在该版本的真实 Python/SQLite 测试站复现。适用 `V2-RULES-003/004/007/010/011`，沿用整理规则现有入口、字段和发布合同。
[整理规则完整旅程](docs/product-experience.md#recognition-and-rules)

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
