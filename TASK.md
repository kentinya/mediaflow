# Task PATCH-20261203-1 — 存储保存反馈与清单位置稳定

2026-12-03，用户已授权激活本独立修复。Developer 按本 Task 实施并交 B 独立复核。
用户随后明确要求移除存储管理页的按类型筛选，替代原筛选滚动修正；仅调整 Web 浏览入口。

```text
Task ID: PATCH-20261203-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: c9944f2ec186bfc3e7d285802c4baf18422c7eec
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

规划前 `main` 工作区及暂存区干净；激活前仅有本 Task 草案，工作区与 Git 可写，治理检查通过。
上一个独立修复的验收保留在 `c9944f2e:TASK.md`；不重开已验收 Task 或 Slice。参考
[存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery)、
[配置权威](docs/architecture.md#configuration-authority-and-runtime-binding)、
`UX-001/002/004/007/009`、`REQ-STO-004/005`、`V2-UX-004/007/008/015`。
交互参考《MediaFlow-存储保存反馈-离线设计稿.html》的最后一版，SHA-256
`230ec74091d8f3453a7e84741faeb192c741fba3d61e68a0be9a10a4de6774f6`；
固定副本和 Base 复现位于本机 `.git/validation-evidence/c9944f2e/storage-feedback-base/`。
离线稿用于验收保存反馈与清单回读，不作为生产实现；其中的类型筛选不再作为交付或验收依据。

### 目标与 Base 缺口

从「存储管理」的添加、编辑、「更多 → 复制」完成四步表单；提交时表单稳定，失败可在原卡修正或核对，
确认成功时返回原清单。清单直接按原有分页浏览全部存储，不再按类型筛选。

- `StorageEditDrawer.tsx` 在途将三个主按钮都换成「保存中...」，导致宽度变化；失败和待核对块插入
  滚动正文。在 Base Chromium 和本地模拟 API 中，失败后确认摘要下移 65–83 px。
- `StorageManagementPage.tsx` 把后端检查的分类码和英文建议拼进提示；新增启用项无成功提醒，
  新增停用项的「已保存」横幅把清单下推 152 px。复制已保留的提交意图在写请求尚未结束时
  就会显示为「待核对」。同一清单回读失败会换掉整个列表。
- 类型卡片会切换查询并回到该类型的第一页；等待横幅和「全部类型」入口挤动正文，
  结果变短后浏览器会压缩可滚范围。按用户决定移除此 Web 筛选入口，不再修补切筛选滚动。

### 实施范围与步骤

1. **卡片在途。** 主按钮保持原文、尺寸和可读状态，沿用禁止重复提交与离开保护，不加进度文案或转圈；
   确认成功退场期间不重新放开提交。保存前保留现有校验、提交意图及核对信息，只把**当前**复制的
   未决入口推迟到确实待核对，其他未决事项照常可达。
2. **中文浮层。** 在同一张卡上方居中覆盖，不占正文布局，沿用成功短提示的视觉风格。
   按稳定错误码与允许的分类映射中文原因和下一步，保留受影响对象的安全名称；未知分类给中文兜底，
   不显示后端自由文本或内部码。确定拒绝说明未保存、必要时引导修正或重读；配置冲突和回执未知
   区分呈现，继续用现有只读核对入口，已有复制源复核选项保留。字段本地校验仍就地显示，
   不把可修正字段错误转成通用通知。关闭普通提示不丢输入；待核对入口不自行消失或因关闭提示解锁。
3. **成功与清单回读。** 添加、编辑、复制各显示一次右上角绿色短提示，约 4 秒；添加停用项同提示
   说明状态，不插入常驻横幅。既有成功退场、焦点回归、分页上下文、表格横向位置保留。
   只从正确页、账号和已读回配置更新条目，不乐观插入数据，不整表重播动画；可见的新增／变化行
   只轻微高亮一次。快读不闪提示；慢读在稳定位置说明更新中或当前仍在看上次结果。
   写入已确认但回读临时不可用时，保留同账号同页上次清单、明确标记未更新，仅重读该页。
   旧清单不作为可执行动作或核对成功的依据；401/403、真实空、无 Active 分支仍走原权威状态，
   不以旧清单覆盖。
4. **移除 Web 类型筛选。** 类型汇总仅显示数量，不再是按钮或键盘停靠点；移除「全部类型」、
   页面类型筛选状态及相关查询参数、等待／空态文案，不加替代筛选。保留表格类型列和添加／编辑／复制
   表单的存储类型字段。以原来的有界分页浏览全部存储，保留「继续显示更多／返回第一页」；
   读回保留页与浏览位置，不新增强制回顶，尊重用户主动滚动，迟到响应不串页。清单 API 的
   `family`／`q`、游标和返回契约不变。验收通过时同步修正 Requirements 与 Product Experience 中
   对 Web 类型筛选的现行描述，不修改历史 Slice、Roadmap 或 Progress。

### 验收

- **三个真实入口：** 桌面与 390×520、深浅主题、减少动态效果、键盘，在点前／在途／回包或退场时
  取帧：确认正文、相对卡片位置、正文滚动和页脚不因状态重排。每次显式有效提交只发一个原请求。
- **失败和恢复：** 覆盖输入无效、重复 ID、只读检查（含非当前存储的依赖失败）、权限拒绝、并发冲突、
  未知回执、核对读取失败。确认拒绝时原配置和输入保持；未知回执不称作失败或已发布，核对只读，
  复制关卡重开及原来源行消失后仍有入口。核对不使用旧清单，不放开原保护。
- **成功和清单：** 覆盖启用和停用新增、编辑、停用副本；四秒提示独立于清单读回。快速、慢读、读回失败
  后重读均不重发写入；不因长名称挤动已有列，不因结果不在当前页就强制跳转或假造可见行。
  无活跃配置、会话失效或权限变化时不得把旧数据显示为当前状态。
- **无筛选与分页：** 桌面和 390×520 中类型汇总不可点击且不进入 Tab 顺序，无「全部类型」或筛选空态；
  首次进页、翻页、保存后回读均不发送 `family`。用超首屏上限的混合类型清单走完所有页，确认末页对象
  仍可查看和管理；覆盖返回第一页、迟到响应、真空清单，以及已滚动的当前页回读时的纵横位置。
  Web 浏览只读，API 原有类型筛选与分页测试保留。

### 验证计划

**Developer：** 增补 `StorageManagementPage.test.tsx` 和两条浏览器入口的受影响用例；
以中文、不移位、权限、回读和命令次数断言替换旧提示断言；原 Web 类型筛选用例改验无筛选入口、
请求不带 `family` 及全量可分页浏览；保留原 API 筛选和其他行为覆盖。
从仓库根目录执行：

```sh
npm --prefix web run test -- run src/features/storage/StorageManagementPage.test.tsx src/shared/api/storage-management-api.test.ts
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts -g 'storage feedback|unfiltered storage inventory|keeps the inventory position'
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts -g 'storage feedback'
git diff --check
```

新用例标题使用命令所列标记。模拟链路控制快慢响应、读失败与迟到响应；原生用例核对实际发布、旧输入、
读回及原命令次数。Developer 交付受影响结果，不运行全库回归。

**B：** 在准确候选上独立审查 Base..Head，复验上述静态门禁及实景，运行完整存储模块回归；
用原生构建和独立 Python／SQLite 核对真实 Save、受控失响应、无筛选分页和只读恢复。
不碰生产媒体或远程存储。测试、命令计数、前／中／后帧与减少动态效果结果保留在候选证据目录。

```sh
python3 scripts/check_governance.py
npm --prefix web run test -- run src/features/storage src/entities/storage src/shared/api/storage-management-api.test.ts
npm --prefix web run test:e2e -- tests/e2e/storage-management.spec.ts
npm --prefix web run test:e2e -- --config=playwright.python.config.ts tests/e2e/storage-dialog.python.spec.ts
.venv/bin/python -m unittest discover -s tests -p test_storage_page_local_save.py
.venv/bin/python -m unittest discover -s tests -p test_v2_storage_operations.py
```

### 不在范围内

不改 API、校验、发布、Storage 文件效果、权限、并发围栏、持久化、原核对判定或自动重发规则。
「查看」的只读检查与「更多」启用、停用、移除的命令和卡片不重设计；仅验证不被清单改动破坏。
不改其他页面或全局滚动规则，不打包演示数据／计时器，不重开已验收 Slice，不推送或部署。
如需改变写入互斥、未知结果解锁、权限或 Active 语义，停止扩展并交 B 重新定级。
