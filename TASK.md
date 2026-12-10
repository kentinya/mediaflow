# Task PATCH-20261210-1 — 通知页详情卡、失败反馈与开卡过渡修复

Next Action: Developer 修正下列 B 复验阻塞，补齐逐帧与详情卡高度断言后交 B 复验。

用户已授权激活本 Task。按[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)执行。
Slice 65 的已接受合同和固定离线稿作为引用。

```text
Task ID: PATCH-20261210-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: FIX REQUIRED
Task Base: 979041a78d5c5f6bb6155a0d0e1d344122847026
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

规划前 `main` 指向 Task Base，暂存区干净，工作区已有 `AGENTS.md` 修改，仓库可写。
治理预检通过。界面对照采用 [Slice 65 固定离线稿](SLICE.md#用户目标与设计基准)的 `#preview`，
已核对 SHA-256。操作语义沿用[通知旅程](docs/product-experience.md#notification-definitions-and-deliveries)
及[通知架构](docs/architecture.md#notifications-and-operational-logging)，适用 `REQ-NOTIFY-001/002`
与 `V2-UX-004/012`。

### 目标与已确认缺口

管理员从侧栏「通知」进入两个页签。查看定义和投递时先看到与稿一致的基本信息，
关闭后回到原入口。读取较慢时，加载标记完整出现并平顺交接。读取失败时，
完整显示结果和必要原因，关闭后可重开。表单测试及投递恢复遇到明确拒绝时，
在原卡了解原因并完成现有核对，随后按实际状态继续。

- 「查看定义」多出编辑、复制及说明区。「查看投递」把诊断和下一步说明铺进正文，
  过期租约还同时显示「等待下一次投递」和针对尚未过期的说明。
- 恢复遇到竞争时，错误块把小确认卡撑高。表单签名测试失败在正文重复标题，
  启停和删除的提交前失败也使用会改变正文布局的错误块。
- 桌面紧凑卡正文实测高 59 px。失败图标、标题和原因共约 82 px，图标顶部及原因底部
  各被裁约 12 px。慢读成功交接的首帧也会裁掉「加载中」文字，底栏先于正文切换。
  定义查看、编辑、复制，新建 Webhook 和查看投递均复现失败态裁切。
- 产品与固定离线稿均直接切换「查看投递」大卡和「恢复过期租约」小卡。用户要求为
  这一入口补充过渡动画。

### 实施顺序

1. **紧凑开卡。** 在 `NotificationCard` 的现有共用开卡呈现上处理正文可用空间和交接。
   让图标、文字及需要换行的失败原因完整可读。慢读就绪时原卡展开，旧加载标记在原位置
   连续淡出，正文和底栏按稿接入。慢读失败或超时在原紧凑卡内交接。沿用共享时序、
   关闭与焦点机制。按需在共享组件增加局部接入能力，并以现有其他调用方的表现作对照。
2. **查看定义。** 按稿呈现标识和启停、HTTPS 地址、订阅事件、超时与重试、折叠诊断，
   底栏只保留主按钮「关闭」。编辑、复制回到既有清单行入口。诊断保留密钥环境变量、
   密钥引用就绪、Active 修订与现有只读核对入口，删去重复字段和发布说明。
3. **查看投递。** 事件与状态在上，正文按稿排列 Webhook、投递标识、更新时间、
   尝试次数和最近结果。用服务端租约与结果证据呈现过期状态，明确原请求可能到达接收端。
   目标受阻或接收效果不确定时就在相关事实旁给出简短说明。技术证据及「读取最新投递」
   保留在折叠诊断。底栏按稿呈现关闭或取消加现有合法恢复动作。
4. **失败反馈。** 新建及编辑的签名测试在表单顶部用一处简洁原因提示，底栏保留测试状态。
   区分未发送、接收端拒绝与未获接收确认，保留输入、现有只读核对及独立保存。启用、停用和
   删除无法保存原请求核对信息时，以及重新入队和恢复过期租约遇到竞争时，复用已有可关闭
   的卡内浮层。小卡尺寸和底栏保持稳定，键盘可回到合法操作。新建、编辑、复制的现有保存
   失败浮层作为回归对照。
5. **过期租约确认卡过渡。** 点「恢复过期租约」时，沿用共享卡片动效，从居中的「查看投递」
   大卡平滑收至小确认卡，同时交接标题、正文和底栏。遮罩持续显示，焦点移交到确认卡，
   用户点「确认恢复」才提交。开启减动效时直接呈现确认卡。

### 验收

- 两张详情卡从侧栏入口和现有深链打开，按稿检查正文层级、字号、间距、按钮、滚动和回焦。
  查看和展开诊断均为只读操作。核对已投递、等待自动重试、正常租约、过期租约和死信，
  人工恢复入口以服务端资格为准。关闭后保留原筛选、分页和入口焦点。
- 五个读取入口验证快读、慢读成功与读取失败。补测慢读转失败、8 秒超时、关闭重开及
  迟到结果。0.5 秒内有结果直接开完整卡，已经显示的加载反馈至少保留 2 秒。
  用连续帧检查图标和文案所在的实际可见区域、底栏接入、卡片是否原地交接。
  检查首帧、过渡中帧和终帧，区分文字裁切与正常淡出。两种主题覆盖桌面、390×520、
  矮窗，另核对键盘和减动效。
- 从真实过期租约行进入「查看投递」，逐帧核对大卡到小卡的尺寸、内容与遮罩连续性，
  检查两种主题的桌面及 390×520 视口。用键盘验证确认卡接焦，按住 Enter 开卡时恢复写请求
  仍为零。取消后回原筛选、原页和原入口，另验证减动效与「重新入队」的回归。
- 签名测试覆盖接收端 403、部署缺密钥和配置换版。显示对应真实原因，表单保留输入且
  合法保存仍可用。一次显式测试最多外发一次，Active 与 Outbox 无变化。行内确认的
  提交前失败保留原卡且写请求计数为零。两类恢复的竞争提示可关闭且保留「核对当前投递」，
  核对只读所选项。同一证据仍有效时可再次明确确认，已变化时回原清单重开。

### Developer — 受影响检查

从 `web/` 运行。浏览器回归复用现有通知用例，新用例的标题使用 `[PATCH-20261210-1]`。

```sh
npm run test -- run src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-opening.test.ts src/features/operations/notification-presentation.test.ts src/features/operations/notification-test-result.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/modal-card.test.tsx
npm run typecheck
npm run build
npm run test:e2e -- tests/e2e/notifications.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'PATCH-20261210-1|Task65\.1|both Webhook forms report|expired-lease recovery keeps|a settled Task publishes one outbox delivery'
```

运行改动文件的 ESLint、Prettier 检查和 `git diff --check`。交接受影响的连续帧和复现结果。

### B — 独立验收

以候选生产构建、真实 Python/API/SQLite 和隔离夹具复核。保留同数据、同视口的
离线稿与产品截图或连续帧、过期租约确认卡过渡的连续帧，以及签名测试与恢复的请求计数。
调整现有用例的入口后，继续覆盖原有权限、只读、重复确认、迟到结果与回焦断言。
T3 执行 Developer 的定向单测、Web 类型、Lint、格式和生产构建检查，以及以下受影响浏览器门禁。

```sh
npm run lint
npm run format:check
npm run test:e2e -- tests/e2e/notifications.spec.ts tests/e2e/storage-management.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts -g 'PATCH-20261210-1|Task65\.[1-6]|Task63\.[35]|a settled Task publishes one outbox delivery'
```

### 范围边界

本 Task 对应调查的第 1–4 项及第 6 项。第 5 项按用户复核从修复清单移除。第 6 项按
用户补充的过渡要求验收。修复范围为上述通知 Web 卡片及其呈现测试，操作与验收均以
现行通知业务契约为准。

### B 复验 — FIX REQUIRED

```text
Reviewed: 979041a78d5c5f6bb6155a0d0e1d344122847026..328db8c3cfa7bc1c22f9e56d0e327e0880881e70
Decision: FIX REQUIRED
Next: SAME TASK FIX LOOP
```

1. **P1 — 「查看投递」到「恢复过期租约」出现双卡框和近空白帧。** 两个卡框分别缩放。
   1280×720 浅色在约 50 ms 可看到内外两道轮廓。约 80 ms 时，原内容已淡至 7%，
   确认内容仍为 0%。390×520 深浅主题均复现，且首帧内外高度相差 54 px。
   复用共享动效，只绘制一个连续收缩的卡框，让标题、正文和底栏在框内接续。
   逐帧检验实际可见内容与卡框，保留单遮罩、接焦、减动效和显式确认。
2. **P1 — 「查看定义」慢读成功在矮窗首帧仍裁切。** 1280×380 深浅主题均复现。
   卡框仍为 194 px，「加载中」仍全不透明，文字底部被裁约 4.9 px。
   保持加载标记原来能完整显示的区域，直到正文和底栏接入。用矮窗逐帧断言覆盖首帧及退场，
   保留慢读转失败时完整显示图标、标题和原因的表现。
3. **P1 — 「查看定义」及「查看投递」的常态只读卡底栏仍远离正文。** 1280×720 下两张卡
   均继承通用 634 px 固定高度，折叠诊断后到页脚分别留白约 198 px、178 px。
   离线稿的页脚紧随正文。保持视口高度上限，按实际内容定高，内容较长时滚动正文。
   桌面和窄、矮视口核对折叠诊断前后以及底栏的位置。

慢读转失败已移除裁切和二次跳高。桌面及 390×520 深浅主题的恢复过渡均保持单遮罩，
按住 Enter 开卡发出零写请求，取消后回到原筛选及入口焦点。重新入队直接切卡。

生产构建、类型、ESLint、Prettier、定向 Vitest 124 项及通知与存储 Playwright 76 项通过。
原生 Playwright 合跑 76 项通过、8 项因缺少预期定义条目失败。用全新隔离夹具原样复跑
这 8 项均通过。合跑门禁待下版重新核对。
证据位于 Git common dir 下的 `validation-evidence/328db8c3cfa7bc1c22f9e56d0e327e0880881e70/patch-20261210-1-b/`。
见 `recovery-frames.log`、`recovery-*-50.png`、`recovery-*-80.png`、
`opening-short.log`、`layout-opening.log`、`compare-reference.log`、
`compare-failures.log`、`native.log` 和 `native-isolated.log`。
