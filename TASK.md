# NO ACTIVE IMPLEMENTATION TASK

Next Action: `PATCH-20261215-1` 已规划，等待实施授权。

独立修复 `PATCH-20261214-2` 存储管理与通知的弹卡反馈和恢复已通过 B 验收。

```text
Task Type: STANDALONE MINOR BUG
Decision: PASS
Task Base: 9cd7db45339d8c9b3301cd21c18140c98d44e23d
Reviewed Head: 23e4b077e79514744effca2dad9d65feeee83931
Implementation Head: 23e4b077e79514744effca2dad9d65feeee83931
Test Level: T4
```

- 通知新建和复制的快慢保存、清单快速读回、失败和挂起共 12 种实测组合通过。慢保存确证后 0–1 ms 开始清单 GET，
  502–505 ms 开始退场，605–609 ms 完成关卡。卡片在退场前维持保存状态，收卡后清单交接读回结果，成功只提示一次。
- 两页的配置核对、真正的重复标识符、放弃未保存、同管理员正式登录接续、清单尾批重试及换版重建已复验。
  清单只读重试保留原写结果。通知详情卡和投递详情卡移除诊断区，保留主要事实、清单行签名测试与投递恢复。
- Python 全量运行 2418 条，7 条跳过。2079 条 Web 单测、354 条默认浏览器用例和 53 条原生存储用例通过。
  原生通知整组 84 条通过、2 条失败。首条遇到非空投递清单有筛选项，未执行恢复，留下的死信影响了后一条的空清单断言。
  同一候选两条隔离重跑通过；用两条死信复验，恢复只影响选中投递，保持原接收方和投递 ID，切换筛选后无旧恢复提示。
- 治理、静态检查、样例加载、生产构建、wheel 安装冒烟、Docker 发布安全与重启故障冒烟通过。

[现行存储管理旅程](docs/product-experience.md#storage-management-and-root-recovery) ·
[现行通知旅程](docs/product-experience.md#notification-definitions-and-deliveries) ·
[双页反馈要求](docs/v2-requirements.md#current--storage-and-notification-command-feedback-patch-20261214-2)

本地证据位于 `.git/validation-evidence/23e4b077e79514744effca2dad9d65feeee83931/b-patch-20261214-2/`，
体验索引为 `experience-index.md`。

## 规划草案 — PATCH-20261215-1 — 整理规则操作对齐存储管理

依据用户要求和[独立修复流程](docs/development-workflow.md#31-independent-minor-bugs)。

```text
Task ID: PATCH-20261215-1
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: 56d2b10547027051d8552d746b439ce11f9b2a4d
Difficulty: High
Test Level: T4
Planner / Reviewer: B
Implementation Authorization: PLANNING ONLY
```

### 目标与范围

管理员从侧栏打开「整理规则」，在识别配置、元数据策略、命名规则、分类规则及整理策略中，使用现有的查看、添加、编辑、复制、
启用、停用和移除入口。共同操作的开关卡、提交结果、错误恢复和清单交接采用 `Task Base` 上存储管理的实际体验。
规则的五个页签、表单布局和字段、单项测试、完整流程检查、分类子卡、查看和启停入口、行按钮的数量与位置，以及引用阻断条件
沿用当前业务规则。复制保留现有默认名称、默认状态和状态能否编辑。在现有规则清单接口上补充兼容的有界续载，供五个页签使用。
整理规则、存储管理和通知的启用、停用、移除／删除确认统一处理两个时点。开卡发现对象已移除按存储管理，最终确认按通知。
三页的查看小卡和已有按钮进度采用 0.5 秒最短显示时间，从各自出现时起算。三页另统一表单核对及登录接续、编辑开卡时的换版处理、
配置排查的返回方式和查看卡网址。存储管理与通知在本段和后文列出的共同场景内调整。

规划前分支为 `main`，HEAD 为 Task Base，工作区与暂存区干净，治理检查通过。当前代码和隔离浏览器复现显示，两类规则卡共用
开卡计时处理提交，因此进度至少显示 2 秒，清单重读到退场完成才启动。规则清单每约 5 秒自动读，策略草稿写入
浏览器会话存储，普通错误显示在卡片内容区。适用现行要求 `V2-RULES-013`、`V2-CONFIG-005` 和反馈基准 `V2-UX-007/008`。
[规则旅程](docs/product-experience.md#recognition-and-rules) ·
[规则发布合同](docs/architecture.md#current--unified-recognition-configuration-slice-61-pass--closed) ·
[现行反馈基准](docs/v2-requirements.md#current--storage-and-notification-command-feedback-patch-20261214-2)

### 实施顺序

1. **提交与收卡。** 将开卡读和提交反馈分开，使用共享开卡、提交等待和 `ModalCardShell` 退场机制。最终点击立即锁定本次提交和
   站内后退，按现有校验和原请求契约执行，最多一次写入。**三个页面的按钮进度统一从开始显示时算，至少显示 0.5 秒。**
   保存、启用、停用、移除／删除沿用前 0.5 秒静默。三页其余已有按钮进度的操作沿用各自的显示入口与业务结果，包括通知行签名测试、
   投递恢复以及已有按钮进度的规则测试。结果在进度出现前到达就直接交接。已显示进度时，成功、明确拒绝或其他已知结果只补足从进度
   出现起的 0.5 秒。已显示满 0.5 秒的操作在结果就绪时立即开始退场，或直接显示相应的原卡结果。未知结果沿用原有截止和交接。
   成功确证时同时发起清单读回，动画结束后提示一次成功。成功短提示复用存储管理的位置和样式，桌面显示在右上方工具栏下方，
   窄屏随存储管理的间距。超时和行内明确拒绝沿用存储管理的角落提示。
   **三页的最终确认按通知页。** 启用、停用、移除／删除都在开卡时读取当前配置、对象和操作资格。一般读取失败或超时时，显示对应
   的读取反馈，确认入口不可用，实际写入为零。就绪后点击「确认」，直接用卡内已核对的对象和精确版本发一次写请求，去掉写入前
   额外的配置 GET。后端核验版本、目标、权限和引用。确认卡已就绪后，若另一处移除了对象或发布了新版，仍按这条路径提交一次。
   收到这类明确拒绝时，按同一按钮进度规则退场。退场结束后，右上角按真实原因提示本次未删除／未移除等结果，并自动读回清单。
   已发出的明确拒绝与开卡发现缺失时的零写入各按实际阶段反馈。
   **从旧清单开确认卡按整理规则页。** 清单版本在开卡前已落后时，三页以刚读到的对象、资格和配置版本为准。对象仍在且操作可用，
   用新版信息显示确认卡，用户可明确确认。开卡得到的精确版本用于之后的写入。
   整理规则开启停确认卡时使用刚读到的对象状态。对象已经是所选的启用或停用状态时，显示当前状态及「当前状态已达到本次操作意图」
   提示，禁用确认按钮，实际写入为零。若当前引用阻断停用或移除，显示引用和处理指引，卡片只保留关闭入口。用户处理完引用后，
   回清单从原操作重新打开确认卡，按新读到的引用判断操作资格。
   写请求已发出后，添加、编辑、复制、启用、停用和移除均可在同一次 8 秒确认窗内，只读核对本次
   请求身份对应的回执。沿用识别配置和策略各自已有的回执接口与权限。可信回执确认成功就走普通成功路径，明确拒绝走对应失败路径。
   到期仍未知时收卡并提示一次「操作超时，请以实际页面为准」，保留清单，结束回执核对。刷新只读当前清单，新写入由用户明确发起。
   保留正式登录接续、权限分流和迟到结果隔离。
   [规则提交](web/src/features/rules/recognition-command-feedback.ts#L73) ·
   [规则确认卡读取](web/src/features/rules/RulesObjectCard.tsx#L88) ·
   [存储现有最终确认](web/src/features/storage/StorageManagementPage.tsx#L3250) ·
   [通知最终确认基准](web/src/features/operations/NotificationActionConfirmation.tsx#L518) ·
   [存储目标状态与引用阻断](web/src/features/storage/StorageManagementPage.tsx#L1010) ·
   [存储回执核对](web/src/features/storage/storage-form-feedback.ts#L70) ·
   [共享按钮进度](web/src/shared/ui/command-submission.ts#L58) ·
   [存储成功提示样式](web/src/shared/ui/styles.css#L11154)
2. **清单读取与呈现。** 撤下规则页及识别配置清单的 5 秒轮询与窗口回焦重读。按当前页签和观察到的生效版本完成必要的清单读回，
   核对当前配置和卡片退场期间保持背景列表。卡片关完后，读回已完成就交接，仍在等时先保留旧清单 400 毫秒再显示等待。
   三页普通清单首读失败按存储管理保留页头和已有页签区域，添加入口显示为不可用，在清单区显示读取失败与「重新读取」。手动重试只读
   当前清单。已确认成功后的失败额外安排一次静默清单读取，成功提示只发一次。首次慢读沿用存储的延迟文字等待，快读直接出清单。
   健康的空配置清单按整理规则保留页头添加入口，并在空态区提供添加首条对象的按钮。两个按钮打开同一新建表单，均按现有新建资格
   显示。投递记录等无新建操作的清单沿用各自空态。
   生效配置本身不可用时保留页面框架，在配置状态区提供「刷新」和「打开配置页面排查」。「刷新」在原页只读当前配置与清单，
   等待期间防止重复请求，读取恢复后显示当前页签的清单或空态。三页的配置排查均按整理规则页使用普通系统设置入口。存储管理从此
   入口进设置时省去专用返回地址，三个来源均可用浏览器后退回到原清单与页签或筛选条件。通知在显示生效配置不可用时也提供排查入口，
   普通清单读取失败继续在原页重新读取。其他已有的系统设置来源沿用各自返回方式。
   已打开的识别详情对已观测到的新版继续遵守当前版本校验。切换页签、退出或换账号后隔离前一次读回。
   [规则清单](web/src/features/rules/RulesWorkspacePage.tsx#L445) ·
   [规则空态添加入口](web/src/features/rules/RulesInventoryEmpty.tsx#L10) ·
   [存储首读失败](web/src/features/storage/StorageManagementPage.tsx#L3674) ·
   [存储配置不可用提示](web/src/features/storage/StorageManagementPage.tsx#L1691) ·
   [存储读回](web/src/features/storage/StorageManagementPage.tsx#L2353) ·
   [系统设置返回路径](web/src/shared/navigation/settings-return.ts#L1)
3. **关卡与草稿。** 点击卡片的关闭入口时，未保存修改仍提示「放弃未保存的修改？」。继续编辑保留原输入，确认放弃清理整份草稿。
   空闲时站内后退直接丢弃并返回，刷新直接回清单。清单打开的卡片使用当前页面会话。保留现有编辑链接作为显式入口，从编辑链接进入
   可打开对应对象。刷新已打开的表单后回到所属页签，重开新建用默认值、编辑读已保存值、复制读当前源和副本默认值。
   取消策略草稿跨刷新恢复。同一管理员收到明确 401 后在当前页面会话内经正式登录恢复待核对输入，用户再次明确保存。
   行内命令回清单重新选择。换账号清掉前账号的草稿和待处理结果。
   [策略草稿现状](web/src/features/rules/rules-policy-session.ts#L45) ·
   [存储退出与提交锁](web/src/features/storage/StorageEditDrawer.tsx#L296)
4. **查看开卡、焦点与保存失败浮层。** 整理规则的「查看识别配置」、存储管理的「查看存储」、通知的「查看定义」和「查看投递」
   沿用现有 0.5 秒揭示和 8 秒截止。加载小卡出现后，**从出现起至少显示 0.5 秒**，读到就绪或明确读失败后按这一最短时间切换内容。
   小卡未出现便读完，直接显示结果。小卡已经显示满 0.5 秒时，读完立即切换。存储查看就绪后独立发起的只读诊断沿用现有节奏。
   四类查看入口都按存储管理在清单地址内开关卡，打开、关闭与查看对象切换均使用当前页面会话。退役并删除旧的 Web 查看详情路由、
   查看参数开卡逻辑及其内部链接。旧详情路径走既有未找到页面，清单上的旧查看参数不再打开详情。清单页签、投递筛选、现有编辑入口
   和卡片所用的只读 API 继续适用。刷新回到清单，继续使用清单行的查看入口。关闭后回焦原查看按钮或清单可用控件。
   其他开卡沿用现有 0.5 秒揭示、慢读至少 2 秒、8 秒截止的节奏，确认卡的对象缺失分支按第 6 项交接。
   就绪卡及加载中、失败、超时小卡初始聚焦右上角「×」。小卡保留底部「关闭」，普通视口高 194 px，矮窗随可用空间收缩。
   普通保存失败和重复 ID 使用原卡上方的浮层。浮层先聚焦自己的「×」，关闭后回到明确出错的字段或可用的「保存」，重复 ID 回到
   ID 输入框并保留其他输入。
   三页编辑开卡按存储管理。用同一生效版本的只读结果提供编辑对象、字段和所需选项。规则策略编辑优先复用既有投影，通过兼容的
   只读响应提供同版本所需信息。读取途中若另一会话发布新版，仍用已读取的完整版本打开可用的表单。保存携带该版本，后端按现有
   规则拒绝已过期的版本，再引导核对。对象和表单所需数据须来自同一版本。
   编辑及启用、停用、移除／删除的开卡读取明确返回 401 时，三页按整理规则结束开卡，显示共享的会话失效提示和重新登录入口。
   登录后从清单明确重开。开卡只读，403 按权限拒绝处理。已有输入后从表单中核对得到 401 时，按第 5 项保留表单及输入。
   字段失焦按现有规则校验，提交时仍校验完整配置，服务端拒绝显示具体原因和下一步。提交中保留发起控件的键盘焦点。
   [规则表单当前提示](web/src/features/rules/RulesObjectCard.tsx#L751) ·
   [共享开卡时序](web/src/shared/ui/card-opening.ts#L18) ·
   [存储浮层回焦](web/src/features/storage/StorageEditDrawer.tsx#L457) ·
   [存储编辑开卡](web/src/features/storage/StorageManagementPage.tsx#L2940) ·
   [现有投递详情入口](web/src/features/operations/DeliveryListPage.tsx#L813)
5. **核对当前配置。** 换版、配置不可用或新配置明确无法切换生效时，保留输入，在原卡浮层提供「重新读取」。切换生效失败后，
   原配置继续生效，成功核对之前锁定「保存」，关闭提示仍保留该约束。三页按存储管理统一核对按钮和成功反馈。读取期间保持
   「重新读取」文案，可再次发起只读核对。读取期间，错误浮层右上角的「×」仍可关闭当前错误提示。关闭后保留原卡、输入和
   「重新读取」入口，已经发出的读取继续，成功核对前保存保持锁定。只有当前卡、当前账号最新一轮的结果可改变表单状态。
   核对成功后，在右上角提示「已核对当前配置」，焦点回到可用的「保存」，目标 ID 被占用时走已有的 ID 纠正流程。若对象和复制源未变，保留输入并绑定
   核对后的基线。被编辑的对象已变则提示关卡重开。复制源已变则在原卡回填最新源设置，保留副本名称和 ID。用户再次明确点保存，
   后端继续核验所见版本、引用和权限。
   **核对时明确 401。** 登录接续按整理规则页。在原卡保留输入，表单上方用共用浮层提示「登录已过期」，「重新登录」放在浮层内。
   点击后进入正式登录，仅同一管理员在当前页面会话内恢复待核对输入，再核对并明确保存。处于该状态时锁定保存，403 继续单独显示。
   提交写入时的 401 继续按既定接续处理。
   [识别核对](web/src/features/rules/RecognitionConfigurationCard.tsx#L354) ·
   [策略核对](web/src/features/rules/RulesObjectCard.tsx#L398) ·
   [存储切换生效失败处理](web/src/features/storage/StorageManagementPage.tsx#L1662) ·
   [存储核对](web/src/features/storage/StorageManagementPage.tsx#L3385) ·
   [通知核对](web/src/features/operations/NotificationEditorPage.tsx#L490)
6. **对象已移除。** 从清单开查看、编辑或复制卡，读到对象或复制源已移除时，用失败小卡说明缺失原因。小卡显示时开始重读清单，
   小卡显示和退场期间保留旧清单，关卡完成再交接。编辑或复制提交明确因对象缺失被拒绝时，按相同的失败节奏收卡，提示本次未保存，
   收卡后读回。**三页开确认卡时发现对象已移除，统一按存储管理。** 点击旧行上的启用、停用或移除／删除，开卡读取明确对象已缺失时，
   结束开卡。快读直接提示并重读。加载小卡已显示时，从小卡出现起至少显示 0.5 秒。显示满 0.5 秒且已确证对象缺失，即开始退场。
   退场完成后，在右上角提示对象已不在当前配置中并自动重读所属清单，实际写入为零。三页复用共享开卡反馈实现该分支。
   清单更新后回焦到本页可用的添加入口或清单标题。
   继续区分对象缺失、一般读失败和权限拒绝。
   [规则缺失路径](web/src/features/rules/RecognitionConfigurationRead.tsx#L957) ·
   [存储确认卡对象缺失](web/src/features/storage/StorageManagementPage.tsx#L2701) ·
   [通知现有开卡核对](web/src/features/operations/NotificationActionConfirmation.tsx#L302) ·
   [通知提交拒绝后读回](web/src/features/operations/NotificationListPage.tsx#L977) ·
   [存储缺失读回](web/src/features/storage/StorageManagementPage.tsx#L2533)
7. **列表位置与回焦。** 读回真实的生效配置后，新建置顶、复制紧跟可见源项、编辑留在原位。按对象 ID 定位和回焦，只高亮一次，
   560 毫秒淡出。移除后按存储管理的方式补位，回焦下一项、上一项或空清单添加入口。减动效直接交接。配置回执确认本次结果，
   清单反映之后实际读到的版本。确认后已被另一操作移除的行使用现有页签上的可用回焦点。开下一张查看或表单卡时收起上条成功短提示。
   [存储行位置](web/src/features/storage/StorageManagementPage.tsx#L2222) ·
   [存储移除回焦](web/src/features/storage/StorageManagementPage.tsx#L3085)
8. **长清单续载。** 五个页签首批最多 100 项，接近清单尾部时按稳定 ID 追加后一批，保留已读行和滚动位置，读到末批即停止。
   复用存储的 `limit`、`after`、`nextAfter`、`hasMore` 与版本核验方式，为现有规则清单补充按家族的分页读取，保持既有无分页参数调用的
   返回合同。页面只读取当前页签所需的批次和页头数据。尾批失败在尾部提供「重新加载」，只重试同一个游标。一次换版后保留旧清单，
   从首批重建已浏览范围，各批确认同一个生效版本后整体交接。提交读回走相同的版本校验，按稳定 ID 去重、保留本次操作的行定位和回焦。
   若新建或复制结果尚未落在已读范围，按该 ID 读取同一版本所需的行数据。五个页签切换后使用各自的清单位置与读取状态。
   [规则清单接口](mediaflow/interfaces/service_api.py#L17025) ·
   [存储续载合同](web/src/features/storage/storage-management-query.ts#L14)

复用共享机制和既有配置写入 API、原子发布、引用检查、权限、审计、版本栅栏及已受理任务的快照合同。通知签名测试、投递恢复及
规则测试保留各自的入口、业务和结果规则，应用该按钮时序。共享机制的其他页面消费者沿用各自时序。
随实施同步三页受影响的现行旅程与要求。已验收的 Slice、Roadmap 和 Progress 沿用原记录。

### 验收

- [ ] 三页实际提供的按钮进度入口覆盖快、慢和更晚的成功及明确失败。以点击后约 0.3、0.7、3.2 秒返回的保存为例，验证依次为
  直接交接、补足按钮从出现起的 0.5 秒、结果到达立即交接。覆盖通知行签名测试、投递恢复及规则测试的现有按钮进度，核对 8 秒
  未知、只读回执核对和迟到结果。配置写入仍只发一次，成功确证立即发起清单读回，关卡后交接和提示一次。桌面和窄屏的提示位置
  按存储管理对照验收。
- [ ] 三页共四类查看入口覆盖快读、慢读成功、明确读失败、超时和迟到结果。在加载小卡显示未满或已满 0.5 秒时返回，验证恰当交接
  时点、同卡切换、背景稳定、键盘回焦及独立诊断。验证从列表开关卡、刷新时的地址、页签及投递筛选。旧详情路径走未找到页面，清单
  的旧查看参数不会开卡，各自的编辑直达地址仍能打开正确对象。对照非查看入口既有的开卡时序和确认卡缺失分支。
- [ ] 三页均从正式启用、停用、移除／删除入口验证一般开卡读取失败时零写。开卡后由另一会话发布新版或移除对象，再点确认，记录
  无额外配置 GET、仅一次带旧基线的写请求、后端明确拒绝和未生效。分别验证拒绝在按钮进度出现前、进度显示未满 0.5 秒、进度已
  显示满 0.5 秒时返回。未满时补足从进度出现起的 0.5 秒，另外两种立即退场。核对退场完成后的右上角提示和清单读回。正常确认同样
  只有一次写请求。另覆盖引用变化、重复点击、权限和登录过期，按读写实际阶段反馈。
- [ ] 另一会话在开卡前更新无关对象。三页均从仍显示旧版本的清单点启用、停用、移除／删除，开卡采用新读到的对象和资格，操作可用
  时允许明确确认，并用新读到的版本发一次写请求。编辑及各确认入口开卡读取明确 401 时零写并显示重新登录入口，403 显示权限拒绝。
- [ ] 三页均在另一会话先移除对象后，从旧清单点启用、停用或移除／删除。小卡出现前读到缺失，直接提示并读回。小卡出现后，分别
  在可见未满和已满 0.5 秒时读到缺失，验证前者显示满 0.5 秒再退场，后者立即退场。核对零写请求、退场后的右上角提示、自动读回、
  旧行消失及回焦。整理规则另测另一会话先完成启停，开卡显示已经达到的状态，确认不可用，写请求和新发布均为零。
- [ ] 确认卡读到引用阻断时仅提供关闭，展示具体引用与处理方式。解除引用后从清单明确重新打开，按最新读取结果继续。
  打开阻断卡及重开确认卡均为只读。
- [ ] 实测真实启用、停用、移除已执行但直接回执丢失，只读核对本次身份，成功只提示一次。原请求无确证时走超时，刷新、重开或
  迟到回执均不会重放原写入。
- [ ] 两个会话在表单打开、核对、失败小卡和退场期间交错发布，验证背景稳定。覆盖首次慢读、读回在关卡前完成或仍在途、
  读回失败后手动恢复及静默恢复、页签切换、同页重开，并核对每个请求的读写方向、目标和版本。
- [ ] 在同一表单验证主动关闭的继续编辑和放弃、空闲后退、刷新、直达编辑、提交期间后退、明确 401 同管理员接续、换账号及 403。
  重开核对字段值与实际配置，认证后的再次保存来自明确点击。覆盖重复 ID、失焦校验、保存失败浮层、回焦及完整设置与测试标签页。
- [ ] 真实并发验证无关更新、编辑对象更新、复制源更新、保存目标 ID 被占用、核对失败、开卡时对象已移除和提交时对象已移除。
  每次核对只读取。保留规则对引用和完整配置的校验。
- [ ] 三页核对期间重复点击「重新读取」，控制两轮返回顺序，验证按钮文案与可点击状态、旧结果隔离、右上角成功反馈及保存回焦。
  核对在途时关闭错误提示，核对原卡与输入保留、只读请求继续、重新读取入口可用，以及核对通过前保存保持锁定。
  明确 401 时验证原卡保留输入，表单上方的浮层同时给出过期提示和重新登录入口，同账号回原表单先核对再明确保存，以及 403 和
  换账号各自的处理。
- [ ] 三页编辑开卡读取中由另一会话发布新版，核对表单仍按同一个已读取版本打开，随后明确保存从原基线提交，由后端拒绝已过期版本。
  三页从配置排查入口打开系统设置后，浏览器后退回原清单及页签或筛选，系统设置页沿用整理规则入口的返回方式。
- [ ] 三页清单首读失败时保留页头和已有页签，显示不可用的添加入口及清单区「重新读取」，只读重试可恢复真实列表或空态。健康空
  配置下，具有新建权限的用户可从页头或空态进入同一表单。权限及当前配置不可用时按各自入口资格处理。
- [ ] 模拟明确的新配置切换生效失败，核对原配置仍生效。验证输入保留、关掉提示后仍锁定保存、核对失败可重读、核对成功后可明确保存。
  模拟生效配置不可用并恢复，验证原页「刷新」只读当前清单，恢复当前页签，并核对配置排查入口。
- [ ] 核对新增、复制、编辑、启停和移除后的清单位置、高亮、补位和回焦。用两种主题、桌面、390×520、矮窗和减动效检查
  开卡、失败浮层和退场连续帧。验证存储、通知代表入口，以及整理规则现有单项测试、完整流程检查和引用阻断的回归。
- [ ] 真实规则清单超过两批时验证触底追加、同一游标请求合并、尾批重试、末批停读及换版时整体重建。覆盖页签切换、已续载位置的
  编辑和移除、新建及复制对象在已读范围外、非法游标和原有无分页参数 API。核对行按钮和复制默认值沿用各家族的现行行为。

### 测试分工

Developer 运行受影响的单测、规则配置 API 用例和三页相关的原生浏览器场景。更新依赖最终确认时额外配置 GET 的原生用例，
按请求顺序区分开卡读取、最终确认和结果读回。涉及共享反馈或退出时，补跑对应消费者的直接回归。

**仓库根目录**

```sh
python3 scripts/check_governance.py
git diff --check
.venv/bin/python -m unittest tests.test_v2_rules_workspace tests.test_v2_rules_workspace_commands
```

**`web/` 目录**

```sh
npm run test -- run src/features/rules src/features/storage/StorageManagementPage.test.tsx src/features/operations/NotificationRouter.test.tsx src/features/operations/notification-opening.test.ts src/features/operations/notification-submission.test.ts src/shared/ui/card-opening.test.ts src/shared/ui/form-exit.test.tsx src/shared/ui/modal-card.test.tsx src/shared/ui/read-reveal.test.tsx
npm run typecheck
npm run build
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/rules-workspace.python.spec.ts tests/e2e/storage-dialog.python.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Webhook configuration confirmation|Notifications enables, disables and deletes|three Webhook forms|the row sends one version-bound signed test|a filtered delivery page opens|the dead-letter delivery the browser requeues|查看定义|查看投递'
```

B 对精确候选独立验收上述场景，运行 [T4 全量门禁](docs/development-workflow.md#shared-full-regression-commands)。
在 `web/` 使用生产构建和隔离 Python／SQLite，顺序运行原生对照，再运行导航与通知回归，两组测试使用各自的端口配置。

```sh
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/rules-workspace.python.spec.ts tests/e2e/storage-dialog.python.spec.ts
npm run test:e2e -- --config=playwright.python.config.ts tests/e2e/operations-inventory.python.spec.ts --grep 'Webhook configuration confirmation|Notifications enables, disables and deletes|three Webhook forms|the row sends one version-bound signed test|a filtered delivery page opens|the dead-letter delivery the browser requeues|查看定义|查看投递'
npm run test:e2e -- tests/e2e/deep-link.spec.ts tests/e2e/rules-readiness.spec.ts tests/e2e/storage-management.spec.ts tests/e2e/notifications.spec.ts
```

B 复核 Base..候选范围，记录原始时序、请求数、真实版本、视觉及门禁证据，并按独立 Task 流程给出验收结论。
