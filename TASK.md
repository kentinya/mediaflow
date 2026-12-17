# PATCH-20261217-2 — 探索首屏慢读骨架

```text
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: 91789974bba787516b2fc3b5c81fc81fbc9c4870
Difficulty: Low
Test Level: T2
```

在干净的 `main` 直接修改用户指定的探索首屏慢读效果（V2-EXPLORE-005、V2-UX-015）。
用原尺寸海报骨架的横向扫光替代可见状态文字，保留读屏提示、减少动态效果时的静态骨架。
只拆探索首屏骨架 CSS。沿用快读、缓存、请求失败及续载的现有行为，不改接口和单张海报加载。

开发检查：探索首页 Vitest、真实 Python 探索首屏慢读浏览器测试、类型检查、ESLint、生产构建。
独立复核：在桌面和窄屏验证快读、慢读、原位换入、减少动态效果及失败重读，不改变请求时机。

### 实施记录

首屏骨架样式移到 `web/src/features/explore/explore-poster-loading.css`，由海报网格引入；
移除原全局骨架呼吸及专属减动规则。正常模式横向扫光，减动模式保持静态，不增加可见提示文字。

探索首页 Vitest 22 项、真实 Python API 的 390px 首屏慢读浏览器测试 1 项通过，
后者核对了扫光、减动和真实海报原位换入。类型检查、ESLint、Vite 构建和治理检查通过。
首屏骨架版本已提交为 `48ec19fb`，待独立复核。

### 筛选目录等待补充（用户已授权实施）

从干净的 `main @ 48ec19fb` 继续，Task Base 不变。题材／语言首次等待不显示可见状态文字：
快读不闪占位，慢读只显示原位静态胶囊；已缓存选项继续可用，结果到达即替换。
分离筛选等待样式，不改现有接口、选项判定、失败重试或作品列表的扫光。
开发验证覆盖首次慢读、类型切换回缓存、选项可用和失败重试；独立复核在桌面和窄屏检查换入位置和可读性。

已清理全局旧提示样式，静态占位单独放在 `explore-filter-loading.css`。保留读屏提示和失败重试入口。
Vitest 23 项、真实 Python API 探索浏览器测试 2 项通过（海报扫光、题材和语言慢读、筛选可用及失败重试）。
类型检查、ESLint、生产构建和治理检查通过。筛选目录候选变更待独立复核。

### 切筛选与刷新交接补充（用户已授权实施）

从干净的 `main @ 5859335b` 继续，保留 Task Base。探索切换浏览筛选时，无可用缓存先原位显示
静态海报骨架，复用 400 ms 等待机制后才扫光。快读就绪卡片短距离上滑并立即可操作；缓存直出。
减少动态效果时不播动画。不改筛选栏、图片加载、续载和接口。探索刷新恢复会话期间不出现
未登录提示；恢复后的登录跳转和错误处理不变。

Vitest 37 项、真实 Python API 浏览器测试 3 项通过：验证快回、缓存、慢读静态转扫光，以及
有效会话慢恢复不显示登录提示。类型检查、ESLint、生产构建和治理检查通过，候选变更待独立复核。

### 未登录入口直达（用户已授权实施）

从干净的 `main @ 6828f2a6` 继续。移除探索及共用读取边界的「Go to sign in」中间提示，
沿用共用认证边界直接进入正式登录入口，保留原目的地、会话恢复和现有 401／403 处理。

Vitest 77 项、Chromium 4 项通过，覆盖探索和任务中心的未登录跳转及登录后返回。
类型检查、ESLint、生产构建和治理检查通过，候选变更待独立复核。

### 筛选快读与缓存进场统一

在 `main @ 6828f2a6` 的未提交登录直达改动上继续，不改其范围和验证记录。
切浏览筛选时，缓存命中与快回统一为约 150 ms 短距上滑，结果立即可用。慢读、减少动态效果、
退出搜索、续载及登录行为不变。筛选换入期间保留当前位置所需的文档高度，新结果过短时由浏览器限制在
实际末尾，不主动跳顶或回拉用户滚动。

Vitest 77 项、真实 Python API 浏览器测试 5 项通过，含滚动到 620 px 后快回与缓存都保留位置。
类型检查、ESLint、生产构建和治理检查通过，候选变更待独立复核。

## 既有工作记录

独立修复 `PATCH-20261215-1` 已于 2026-12-17 通过 B 验收。整理规则、存储管理、通知和自动化已统一清单读取、
滚动续载和操作反馈。Web 投递状态筛选已退役，自动化执行记录保留筛选。

```text
Task Type: STANDALONE MINOR BUG
Decision: PASS
Task Base: 56d2b10547027051d8552d746b439ce11f9b2a4d
Reviewed Head: db639005a1d37995a9ccb03d06fbe1fba981aa45
Implementation Head: db639005a1d37995a9ccb03d06fbe1fba981aa45
Difficulty: High
Test Level: T4
```

- 按用户决定暂缓键盘焦点完善。移除规则遇到版本冲突或同 ID 重建时，回焦可能持续等待。
  复制规则后首次读回失败，恢复时若副本在已读范围外，续载可能把焦点所在行移出视区。复验未发现重复写入。
- Python 2,417 项通过、7 项跳过，Vitest 2,093 项、七组原生浏览器测试 331 项、任务中心视觉测试 1 项通过。
  默认浏览器测试首轮 350 项通过、1 项存储表单校验失败。原用例单跑通过，整组重跑 351 项通过。
- 治理、静态检查、生产构建、wheel 安装、Docker 发布安全与重启故障检查通过。复核记录和原始结果保存在本机
  Git common dir 的 `validation-evidence/db639005a1d37995a9ccb03d06fbe1fba981aa45/b-patch-20261215-1/`。

## PATCH-20261217-1 — 任务中心精简（前一轮已实施）

用户明确授权直接实施三项删除，不新建或重开 Slice，不执行三角色流程。基线：
`main @ a06d71cc5196fe1651ad8f6344ad59d2b54b3b7c`；开工前只有本文件的原规划草案未提交。

- 删除顶部四张统计卡及创建日期筛选；保留「全部任务／进行中／需要处理／已结束」四个主视图。
- 「需要处理」显示一个服务端按原任务、文件去重的并集清单。不再按类型筛选，也不显示分类计数。
  现有分页、行内问题原因、任务详情筛选和原任务内逐文件恢复保持。
- 旧日期和分类视图回落到「全部任务」，旧聚合问题类型条件回到「需要处理」并从第一页读取；
  丢弃退役条件和对应游标。精确任务/文件链接仍按原有关联及权限打开证据，不重放命令。
- 同步任务中心规格、旅程及现行要求（V2-OPS-009/012/022）。管理 API、自动化统计和权限规则未改。

### 本轮验证

- 治理检查、TypeScript、ESLint、生产构建通过。Vitest 受影响测试 271 项、Python 任务中心 API 测试 34 项通过。
- Chromium：任务中心与布局 39 项、真实 Python API 任务中心和恢复 15 项、自动化统计回归 3 项通过。
  核对了桌面和窄屏、旧链接、分页和重连，以及四类原任务逐文件恢复。未作 B 独立验收。

## 本轮补充 — 五页共用滚动触发（已实施）

用户授权直接实施，不新建或重开 Slice。基线仍为 `main @ a06d71cc5196fe1651ad8f6344ad59d2b54b3b7c`；
开工前任务中心精简改动尚未提交，本轮保留其范围和验证记录。

- 共用 `useNearListEnd` 只观察清单末端并触发。整理规则、存储管理、通知两个清单、自动化两个清单保留原提前量、
  请求条件和投递记录的滚动回退，各自继续负责游标、去重、重试和滚动位置。
- 任务中心的任务列表、合并问题列表用页面滚动，详情文件、操作记录用卡片内滚动。下一批由原接口游标追加，
  按各自身份去重；读到末批就停。追加不写游标到地址，不影响已有精确链接；不支持观察器时保留手动翻页。
- 追加失败时保留已读内容，可重试同一批；游标不再有效时可重新读取当前范围。原有权限、筛选及逐文件恢复不变。
  同步了任务中心规格、旅程和共用触发边界。未修改后端、开卡动画或首批读取提示。

### 续载验证

- 治理、TypeScript、ESLint、生产构建通过。受影响 Vitest 共 420 项通过（含共享观察和游标失效重建）。
- 任务中心与布局 40 项浏览器回归通过；真实 Python API 验证了页面续载、原游标重试、末批停止、续载后的精确文件回焦和权限错误。
  卡片内文件与操作记录续载通过，自动化、投递记录、Webhook 与存储续载回归通过。
- 整理规则两项滚动定位用例实测偏差 4 px、允许 3 px；用未改的规则页实现独立构建，复现两项相同失败。
  本轮未调整滚动定位或测试阈值，未作 B 独立验收。

## 未启用草案 — 加载反馈、任务详情开卡与跨访问读范围恢复

以下是原规划的剩余工作，未在本轮实施。四个任务中心清单现已续载，主列表和合并问题列表仍沿用
现有 `useReadReveal`，详情沿用 `ModalCardShell`。跨访问恢复改造不在本轮。

### 实施步骤（待另行授权）

1. **清单读取反馈。** 主任务列表、合并的问题文件列表、详情文件条目和操作记录接入
   `useReadHint`、`useReservedReadWait` 和 `ReadWaitStatus`。保留页头和四个主视图，详情已有筛选保留。
   同条件已有内容时，后台轮询保留当前清单和阅读位置。
   没有可用清单时满 200 ms 显示提示，最短可见 400 ms，含 180 ms 淡入。结果立即可用，提示独立退场。
   详情内计时从请求发起起算，切换任务或详情筛选后隔离旧提示。详情开卡另按步骤 2 执行。
   明确失败走现有只读恢复入口，真实空态由成功响应决定。
   单文件证据的独立读取与提示保留原行为。
2. **任务详情弹卡。** 从任务行、问题文件或精确任务链接打开详情时，使用
   `startCardOpening` 处理首次概览读取，沿用 `ModalCardShell`。
   500 ms 内完成则直接显示详情，慢读用同一弹卡过渡且加载态显示至少 500 ms，读取上限 8 秒。
   明确失败或超时可关闭或重新读取原任务。关闭、切换任务或身份变化后隔离旧读。
   保留深链、文件证据定位、详情页签和「继续整理」入口。已有详情继续按现有节奏轮询。
3. **读范围和返回。** 切换四个主视图或详情筛选后，从当前条件的首批读取。轮询按当前视图刷新已读范围，
   保留合法的展开项、选中对象和阅读位置，实际移出的行按服务端结果更新。关闭详情或同一会话历史返回时恢复已读范围
   和阅读位置。完整刷新或重新登录从首批读取，精确任务和文件地址仍可定位。旧游标不作为续载起点。
   旧日期及问题分类条件不恢复原过滤。隔离已切换范围、任务或账号的迟到响应。

### 验收标准

- [ ] 从侧栏和任务详情验证四张清单的快读、冷慢读、成功空态、读取失败和同条件轮询。快读不闪，
      慢读从本次清单请求起满 200 ms 显示，内容到达即可用。轮询期间已读范围和位置保留，实际任务进度及时更新。
      切换详情筛选时，快读不继承旧提示，独立文件证据仍可读取。
- [ ] 从任务行、问题文件和精确链接打开详情，覆盖快读、慢读、读取失败、8 秒超时，以及关闭或换任务后的迟到响应。
      正确显示原任务和原文件，关闭回到原清单。重新读取只请求当前任务。
- [ ] 核对跨访问返回恢复已读范围及位置、轮询跨批数据变化，以及切换筛选或身份后迟到响应隔离。
      复用四个清单的续载、去重、末批停止和失败恢复回归。
- [ ] 核对上述读取、重试和返回只发读请求。原任务详情仍提供现有允许的逐文件操作，已读范围的任务和文件身份准确。

### 验证计划

**Developer 受影响测试。** 在 `web/` 运行受影响组件、查询和导航测试。
在任务中心浏览器回归覆盖读幅隔离、详情开卡等待、四张清单的读取反馈及已有续载。

```bash
npm run typecheck
npm run lint
npm run test -- run src/shared/ui src/shared/navigation/operations-return.test.ts src/features/operations/OperationsInventory.test.tsx src/features/operations/OperationsRouter.test.tsx src/features/operations/run-query.test.ts src/features/operations/run-detail-query.test.ts src/features/operations/RunDetailTabs.test.tsx src/features/operations/AutomationWorkspaceReadModel.test.tsx src/features/operations/NotificationRouter.test.tsx src/features/rules/RulesWorkspacePage.test.tsx src/features/storage/StorageManagementPage.test.tsx
npm run build
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep '任务中心读取与续载'
```

复用本次精简的四主视图、旧条件退役、问题并集和精确链接回归；新增验证本草案的读取及返回行为。

**B 独立验收。** 在候选提交使用生产 Web 资产、真实 Python API 和隔离 SQLite。按上述验收案例核对桌面和窄屏，
重点复查切筛选后的旧响应、第二批任务详情返回、已有清单的轮询，以及原有四页共用续载后的继续读取和失败重试。
保留筛选、权限、详情、续载和恢复的覆盖。在 `web/` 执行以下受影响浏览器回归。

```bash
npm run test:e2e -- tests/e2e/operations.spec.ts tests/e2e/task-center-layout.spec.ts tests/e2e/notifications.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts tests/e2e/operations-task-center-visual.python.spec.ts tests/e2e/storage-dialog.python.spec.ts tests/e2e/rules-workspace.python.spec.ts
npm run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-workspace.python.spec.ts
```
