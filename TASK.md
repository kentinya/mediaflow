# Task 66.2 — 自动化表单与来源目录

承接 [Slice 66](SLICE.md) Outcome 2 的表单内使用体验和 AC-01／AC-02 的对应读取验收。
Task 66.1 已通过，原验收记录见 `2c45b4af:TASK.md`。
用户已授权激活 Task 66.2，由 Developer 实施后交独立 B 评审。
适用 `V2-AUTO-013/014`、`V2-UX-004/012`、`REQ-SCHED-004`。

```text
Task ID: 66.2
Task Type: SLICE
Parent Slice: 66
Status: IN PROGRESS
Task Base: 2c45b4afe92e801d6e11e0dce2fabceb77cfaeeb
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
```

## 目标

管理员从「自动化」新建、编辑或复制任务，在同一套表单中设置来源和运行频率。
可以浏览并选中资源库内的目录，也可以手填合法相对路径。浏览失败或超时后，关闭目录卡即可回到原表单，继续输入或从原入口重开。
切换执行频率后，在原位核对服务端计算的首个下次运行时间。

三个入口已经复用 `AutomationDefinitionFormFields`。`AutomationSourceDirectoryCard` 仍使用旧的按钮旁等待提示和独立读取失败卡，
需与固定稿的目录开卡和表单布局对齐。计划预览已经由服务端计算，本 Task 沿用该读取。
[产品旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed) · [架构](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)

## 开发指导

1. 在共享 `AutomationDefinitionFormFields` 内对照固定稿 `#preview` 校准新建、编辑、复制的字段分组、标题、说明、控件尺寸及页脚布局。
   复用既有表单模型和校验。保留间隔及单位、每日／每周、高级 Cron／时区、处理上限、启用选择及已保存值的精度。
   复制继续从停用候选开始，启停仍通过现有保存入口生效。
2. 从「指定子目录 → 浏览目录」复用 `AutomationSourceDirectoryCard` 与已有 `GET /api/resource-libraries/{id}/files` 的限域分页。
   参照稿中实际画面接入共享 0.5／2／8 秒开卡机制。快读直接打开，慢读在同一张目录卡内从加载过渡到目录内容。
   明确失败和超时各自显示，关闭回父表单。目录卡关闭后恢复原入口焦点；选根目录后回到仍可操作的「来源范围」。
   选子目录回填相对路径，切换资源库清除旧路径。验证深目录、返回上层、分页和不可遍历条目，列表由当前库和路径的真实结果驱动。
3. 切换频率时让选择器、预留预览行和其余字段保持位置。继续使用现有 `schedule-preview` 读取首个下次运行时间，切换启用沿用已显示的预览。
   正常动效按稿，减动效直接交接。父表单沿用独立退出确认，维持草稿、滚动和原开卡入口。
   三类保存、移除、运行一次的提交反馈及原请求核对按后续 Task 处理。

## 验收

- 从正式登录和侧栏进入，分别走新建、已保存任务编辑、可编辑的停用副本。两种主题、桌面、390×520 和 1482×460 对照固定稿。
  逐字核对可见字段、占位、说明、单位和时间格式，验证键盘到达末项及关闭回焦。
- 从一份已输入的表单选子目录、回到根目录、取消浏览、切换资源库并手填路径。快读、慢读、明确失败、迟到和超时各走到关闭重开或继续编辑。
  核对父表单原输入与阅读位置，目录操作及计划预览的配置发布、Task 准入和媒体变更计数为零。
- 在同一表单切换四类频率，核对字段与首个预览的真实结果。切换启用时预览行位置和请求数保持稳定。
  覆盖合法的分数间隔与高级 Cron、无效输入、目录读取失败、未保存提示中的继续编辑和放弃。

## 测试

**Developer — 直接受影响**

- 根目录运行 `python3 scripts/check_governance.py`、`git diff --check`。在 `web/` 运行 `npm run typecheck`、`npm run build`，并检查改动文件的 ESLint 与 Prettier。
- 在 `web/` 运行 `npm run test -- run src/features/operations/automation-create-form.test.ts src/features/operations/AutomationCreateDialog.test.tsx src/features/operations/AutomationLifecyclePage.test.tsx src/features/operations/AutomationListCopy.test.tsx src/shared/ui/card-opening.test.ts`。
- 扩充现有目录浏览旅程并标为 `[Task66.2]`，按新画面更新旧的按钮旁提示断言，保留目录、权限、回焦和零写入断言。在 `web/` 运行
  `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-create-dialog.python.spec.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'Task66\.2|confined directory|whole-library scope|changes execution frequency|fits narrow screens'`。

**B — 独立验收**

- 在候选上复跑上述定向 Vitest、构建和真实浏览器旅程。从真实资源库目录和服务端预览对账，控制既有读取边界的失败、迟到和超时。
- 另跑 `npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-lifecycle.python.spec.ts -g 'separate durable commands|protects unsaved input|a later authority read'`，核对已接受的写入入口、保存值与退出行为。按候选 SHA 和固定稿摘要保留三类视口、两种主题和关键连续帧。
