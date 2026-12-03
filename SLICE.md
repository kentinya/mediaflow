# Slice 61 — 自动化任务列表精简与弹卡稳定

```text
Slice ID: 61
Name: Automation List Simplification and Stable Dialogs
Owner: A — Slice Owner / Architect / Final Reviewer
Status: PLANNED
Base SHA: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Implementation Head: NOT SET
Working Branch: main
Development Authorization: NO ACTIVE IMPLEMENTATION TASK
Risk: Medium
Target Test Level: T3
Next Action: USER ACTIVATION, THEN B TASK PLANNING
```

## 用户目标、授权与基线

2026-12-03 用户确认移除「自动化 → 任务列表」整排筛选控件，以此代替上一轮的筛选提示返修，
其余弹卡和列表修复照旧。此决定只调整 [V2-AUTO-001](docs/v2-requirements.md#automation-workspace-requirements--current-slice-43-pass--closed)
在 Web **任务列表**的搜索、筛选和自选排序要求；保留固定排序和分页，不更改已验收的历史记录。
适用 [自动化旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)、
[现有契约](docs/architecture.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)、
V2-AUTO-002/013–015 及 V2-UX-004/013。

本 Slice 承接原独立修复 PATCH-20261202-2 已有实现，沿用其原始 Base，将整段改动纳入验收。
规划前 `main` HEAD 为 `eb67d30f56efd54ed788e66bb839d3875fcd9c06`，工作区和暂存区干净，治理检查通过。
原独立 Task 的范围、候选和 B 的 FIX REQUIRED 记录保留于该提交的 `TASK.md`；不记为 PASS。
原筛选竞态确实存在；在本 Slice 中退役筛选入口及其 URL 行为，不再实现原筛选提示。
已验收的 Slice 49、60 和既有闭环记录不重开。

## Required Outcomes and Surfaces

### RO-1 — 打开任务列表直接看表格

- 删除「搜索／启用状态／来源库／排序」整排与关联的「清除筛选」，不留控件或占位，不移除表格里的
  状态、来源库等数据列。任务按现有名称顺序展示；保留统计、「新建自动化任务」、行操作和前后分页。
- 任务列表旧链接不再执行已退役的筛选或排序；丢弃不能用于当前查询的旧游标，从可读首屏开始。
  可用于当前列表的分页、弹卡入口、刷新和登录回跳正常。执行记录的筛选、排序、分页及历史链接原样保留。
- 列表为空或读取失败时保留真实空态、权限说明或刷新入口；不提供已删除的搜索或清筛选恢复步骤。

### RO-2 — 弹卡与操作后列表继续稳定

- 新建／编辑／复制沿用同一表单布局。提交等待和普通成功退场不换按钮文字、不展示进度、不挤动卡片；
  不重复提交或接受新建／复制成功会丢掉的输入，编辑仍保留提交后的草稿。失败、冲突或结果不明在卡片
  页脚上方弹出可关闭消息，保留输入和滚动；待核对或冲突消息关闭后仍可重开。结果不明只核对原命令。
- 列表状态只有「启用／停用」。移除和运行一次使用紧凑且取消默认聚焦的确认卡，保留授权、影响、
  来源和上限说明。长列表下方完成移除时，仍有效页不跳顶；焦点回到附近行，下一次点击直接开正确的卡。
- 成功关卡后沿用右上角短提示。新建／复制在同一页只触发一次清单读回，旧表格连续可见，不伪造任务行
  或加临时行徽标。普通成功不再提「筛选」；如需解释本页未显示，只能根据该次真实读回和仍在显示的页判断，
  不从失败、另一页或另一标签推断。保留「编辑副本」，以及分页外未决操作的核对入口。

## 范围与验收

- 只改自动化 Web 任务列表、与它交接的既有弹卡及其测试。保留 API 查询能力、后端发布／权限／审计、
  定时和手动运行、原命令身份和非重放；副本保持新身份、固定停用、不继承授权。不重做执行记录、
  其他列表或全局弹卡。规划不改变 CURRENT；激活后按实际交付同步对应需求与旅程的现行描述。
- **AC-01 / RO-1：** 桌面、窄屏和键盘无筛选残留；旧带参链接、刷新、返回和重认证不会暗中缩小清单，
  不兼容游标能回到首屏；名称排序、跨页和执行记录原筛选可用。复验空态、读失败和权限限制。
- **AC-02 / RO-2：** 复跑原独立 Task 的在途几何、键盘离开保护、编辑继续输入、拒绝浮层、冲突重开、
  未知只读核对、精确命令计数、紧凑确认卡、移除后邻行操作，以及新建／复制快慢读回。原「筛选挡住新行」
  的用例改验旧参数不生效与真实分页；另验慢读回期间翻页或切到执行记录，不跳转、不改变其他视图的反馈。
- **门禁：** T3。B 按精确 Base..候选跑操作域测试、Web 呈现与路由、真实 Python／SQLite 自动化
  create/lifecycle/run-once、类型／Lint／格式／生产构建及治理检查。A 审查完整结果后才记录验收。
