# Task PATCH-20261202-2 — 自动化弹卡与任务列表稳定性

用户验收后要求打回原独立 Task。Developer 按本次指导返修，B 复核。

```text
Task ID: PATCH-20261202-2
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: READY FOR B REVIEW
Task Base: b42edd6ba11813e3c03c71e3949cbc728b0d25ee
Difficulty: Medium
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

## B 复核

```text
Reviewed: b42edd6ba11813e3c03c71e3949cbc728b0d25ee..29f30951fac31dac8dfa5aa3496bf7b5d1c156c8
Decision: FIX REQUIRED
Authorized bug acceptance complete: NO
Next: SAME TASK FIX LOOP
```

原始验收、范围调整和 Developer 交接见 `aea74497:TASK.md`，上次 PASS 保留在
`29f30951:TASK.md`。该 PASS 提交只改文档，产品候选与上次独立验收相同。此次在干净的
`main` 上重走既有自动化任务列表的五条操作，使用生产 Web 构建和独立 Python／SQLite 实例，
在 1440×900 和 390×520 观察提交、退场和读回；未向用户测试站写入。相关约束：
[V2-AUTO-001/002/013–015](docs/v2-requirements.md#automation-forms-and-direct-run-once--current-slice49-pass--closed)、
[当前自动化旅程](docs/product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)。

- **编辑、新建。** 从任务列表开卡，改名保存或创建停用任务：提示先在卡片退场期间入场，
  返回列表时表格节点被替换，同一条提示又入场。两个尺寸各观察到两次提示入场，每次只有一个
  清单 GET；不是重复保存，也未观察到列表清空。原因是表单先通知当前页面，退场后路由换了列表实例，
  新实例又从提示缓存播放同一结果。
- **运行一次。** 从停用任务的行点「运行一次 → 确认运行」：在途期间背景行先换按钮文案并插入
  「正在提交，请稍候」；收到回执后弹卡直接消失，没有退场动画。窄屏随后读回的真实最近结果把该行
  从 113px 更新为 123px；在途帧未测到行高或滚动变化。修掉临时列表变化和突兀退场，保留真实结果。
- **移除。** 从副本行点「移除 → 确认移除」：正常请求尚在途，卡片已切成「移除结果待核对」，
  收到成功回执后又直接关卡。请求记录用于后续核对，但不等于用户此时需要核对。
- **复制。** 从列表点「复制」，改名保存：这次两个尺寸都保留表格、滚动和一次提示、一次清单 GET。
  样本中的副本按名称插到来源行前，后续行因此下移一行；未复现额外闪动。把用户报告保留在验收里，
  用滚动后的列表区分插入造成的位置变化与临时重排，不把正常排序当作故障。

两组真实旅程均跑完整，记录的是上述不达标的界面状态。取证：
`.git/validation-evidence/29f30951/b-return/probe-fixed.log` 和 `probe-narrow.log`。
已有阻塞，完整门禁留到 Developer 交回候选后。

## Developer 实施与验收

1. **新建、编辑的成功只交接一次。** 在 `AutomationListPage` 与现有表单路由之间，让关卡以后的列表
   接续原页、原滚动位置和焦点；保持真正的直链、取消及返回入口。一次确认只产生一次清单读回和一次
   右上角提示入场及播报。不要在卡片退场时发提示、回列表后再靠缓存重播。读回若发现任务在别页，
   在同一提示补说明，不重播；翻页后不继承上一页的说明。
2. **运行一次、移除用同一套既有卡片退场。** 在两张确认卡复用取消时使用的 `useModalCardExit`，
   让确认成功也从当前内容平滑关卡；减少动态效果时沿同一交接直接关闭。提交到退场结束，保留确认内容
   和按钮文字，按钮不可再次触发；不要用在途内容撑背景行。移除保留原请求记录，只在确实没有可确认
   的结果时呈现「核对这次移除」。运行一次仍区分受理、明确拒绝和结果未知；保留原拒绝说明、只读核对
   和「查看本次任务」直达入口。确认卡保留原摘要、权限和引用结果；移除后焦点落在最近可操作的存留行，
   仅当原页确实失效才返回可读页。
3. **列表一次就地更新。** 新建、编辑、复制、移除和运行一次成功后，无论回执或随后的列表读回快慢，
   关卡到读回保持表头、可见列表和有效浏览位置。读回后按真实名称顺序增改删，不因提示或焦点引起
   临时位移；复制在来源行前方插入时也要让用户能继续处理眼前的行。保留「编辑副本」指向实际副本，
   保留最近结果的真实更新、分页失效按规则换页以及读取失败的恢复入口。
4. **沿用离线稿的反馈层次。** 参考
   `/Users/songzhidong/Downloads/MediaFlow-存储保存反馈-离线设计稿.html`：确认成功后在页面右上角
   显示一条不挤占列表的消息；未成功时在相应卡片或现有核对入口解释发生了什么、用户下一步做什么。
   保存或移除的文案来自实际结果；成功已确认但清单读取失败时，提示刷新清单，而不是要求再提交。
   保留原 Task 的在途表单、编辑后续输入和失响应时原命令核对行为。

本轮只改自动化 Web 的列表、五张卡及其提示交接。API、发布、权限、执行记录、页外样式不变。

## 验证

**Developer：** 在现有 Playwright 场景补上成功交接的帧、提示、焦点和请求次数断言，复用已有表单
退场采样和分页夹具。覆盖编辑及新建只一次提示、复制后连续操作、运行确认正常退场、正常移除不会先显示
待核对。至少验证一次未知回执后的只读核对及一次明确拒绝；同一操作只发一次写请求。运行改动和直接
受影响的用例、生产构建和静态检查：

```sh
npm --prefix web run test -- run src/features/operations/{AutomationCreateDialog,AutomationLifecyclePage,AutomationRouter,AutomationListCopy,AutomationListRemoval,AutomationListRunOnce,AutomationSuccessToast,AutomationWorkspaceReadModel}.test.tsx
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web run build
npm --prefix web run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-{create-dialog,lifecycle,run-once}.python.spec.ts -g 'creates one disabled|one checked Save|in-flight Copy|reduced-motion Copy|edit, enable, copy and removal|the removal return lands|a disabled published definition|distinguishes a proved refusal|lost create response|a submitting save blocks|a rejected tab never claims'
git diff --check
```

**B：** 审查原 Base 到准确候选的完整差异。生产构建走「新建 → 编辑 → 复制 → 运行一次 → 移除」，
从默认页及已滚动的有效分页开始，覆盖桌面、390×520、减少动态效果、快慢回执与读回。核对一次提示、
同一浏览位置、平滑退场和下一次操作；验证副本在本页或别页、末页移除、读回失败、未知不重发，以及
运行一次的受理提示可进入正确任务且不改变定时计划。跑正常 Web 质量门禁和受影响的组件回归，
以及以下原生验收；优先复现阻塞，不重复已有匹配候选的证据：

```sh
npm --prefix web run test:e2e -- tests/e2e/automation-presentation.spec.ts tests/e2e/automation.spec.ts
npm --prefix web run test:e2e -- --config=playwright.python.automation.config.ts tests/e2e/automation-{create-dialog,lifecycle,run-once,workspace}.python.spec.ts
python3 scripts/check_governance.py
```

## Developer 交接

实现检查点：`43adfed0add1acd6d31a01059b8b2794efe00242`。

- 新建与编辑沿用原地址和同一个列表实例；表单退场后只显示一次成功提示、发起一次清单读回。
  读回补充说明不重播成功提示。
- 复制读回按名称插入真实副本。窄屏已滚动列表中，副本排在来源行前时，来源行和焦点留在原视口，
  可继续操作；「编辑副本」仍指向本次副本。
- 运行一次和移除保留确认正文、按钮文字及原有命令保护，确认后沿用卡片退场。移除只有未得到
  可确认结果才显示核对；运行一次不再往背景行插入提交提示。权限、发布、真实结果和只读核对不变。

**实测：** 8 个专项 Vitest 文件 112 例通过。生产构建、类型、Lint、格式、治理和 diff 检查通过。
真实 Python／SQLite Playwright 共 17 个受影响场景通过（批次 13 例，修正测试未放行读回的门闩后
单独复验 1 例，连续操作及失响应补验 3 例）。命令和结果位于
`.git/validation-evidence/patch-20261202-2-feedback-dev/`。独立 B 门禁待复核。

新版测试站：`http://127.0.0.1:8789/operations/automation`，使用独立测试库；8788 原站未重启。

### 复制读回闪动返修

实现检查点：`979b768832a390a06722c4c9089a83967a5bf5c6`。用户从任务列表点「复制」，改为较长的名称并保存。
在 1440×900 的原候选上，清单读回后名称列从 192px 撑到 413px，操作列从 314px 缩到 243px；
原行的操作按钮也随列宽横移。现在任务列表列宽只跟视口变化，名称在自己的格内换行。
只改任务列表布局，不动排序、读回和复制命令。

真实浏览器 4 例通过：桌面长名称复制、390×520 慢读回保持横向位置和来源行、减少动态效果、
任务列表宽窄切换。生产构建、类型、Lint、格式、治理及 diff 检查通过。
证据：`.git/validation-evidence/221b5cf1/copy-flash/`。新版测试站：
`http://127.0.0.1:8790/operations/automation`，独立测试库；原站数据未动。
