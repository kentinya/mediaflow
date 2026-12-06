# MediaFlow Product Experience

This document owns operator journeys and completion semantics. Stable scope/IDs live in
[Requirements](requirements.md) and [V2 Requirements](v2-requirements.md); technical boundaries in
[Architecture](architecture.md). [Progress](progress.md) records accepted baselines and deferrals.
The committed [Slice](../SLICE.md) owns current scope. Accepted live-list/retirement and Automation
workspace/settings foundations remain; current journeys include the accepted46 entry, readability,
work-ownership and execution-intent amendments and subsequent accepted presentation/record-result
corrections. Original Slice acceptance identities remain in Progress and Git; [TASK.md](../TASK.md)
points to the current implementation state and immutable review packet.
Detailed superseded delivery notes are retained at
`865ebdce47b0b323064fd8e05fbfaa54546e6269:docs/product-experience.md`.

## CURRENT — Deployment and offline recovery (Slice 58 PASS / CLOSED)

- Start the four services with the deployment's original Compose files and mounts, or start the
  fixed roles from the installed package. Check process health and work readiness separately.
  For first setup or a forgotten password, the root Web page gives the deployment's host command
  to issue a one-time code. Enter it on that page. If a submission response is lost, check the
  account state there before submitting again.
- For offline maintenance, stop all four services. Use the host maintenance entry to back up and
  verify SQLite. Use a new target for restore, keeping the original database and backup. An
  intact backup from an earlier version stays available for recovery with its creating version.
  Use a new empty data directory to start this version.
- Start only the API against the restored database, with the original media mounts. Sign in and
  verify the restored account, actually consumed Active, live Files, tasks, results and audit.
  Enable background work after checking media effects since the backup and pending work.
  Keep the relevant services stopped while effects remain uncertain. Continue eligible items
  from their original Tasks through explicit confirmation.
- Everyday configuration, live browsing, organizing, recovery and notifications use the current
  Web and API. Scheduled organizing keeps its existing Automation controls and visible outcomes.

[Deployment guide](deployment.md) · [Offline restore procedure](release.md#offline-restore-procedure)

## CURRENT — Single Web administrator and scoped API tokens (Slice57 PASS / CLOSED)

- **首次访问。** 从空库启动并打开根地址，页面指引部署者从主机领取一次性设置码。创建实例
  唯一的管理员后进入系统设置初始化业务配置。设置码失效时，页面指引部署者在主机重新领取。
  设置回包丢失时先查当前状态。仍待设置时可再次核对，已建号时可登录并继续初始化。
- **日常访问。** 账号密码通过校验后，进入书签所指页面或默认的探索页。可信设备可保持
  登录。输错留在登录页，服务不可用提供原地重试。会话过期后登录回到原位置，原请求
  的结果可按权限核对。右上角显示真实账号，菜单提供改密码和退出。改密未获确认时先核对会话，
  会话结束后用刚设置的密码尝试登录。
- **脚本接入。** 管理员从「系统设置 → API 令牌」为每个脚本填写名称、权限和有效期。
  默认只读、90 天，整理分析脚本可另选分析权限。生成后复制一次明文，之后可查看状态和
  单独吊销。回包丢失后按名称和签发时间核对列表，先吊销无法取得明文的令牌，再签发替代令牌。
  常规轮换时先验证新令牌，再吊销旧令牌。
- **后台定时整理。** 管理员从自动化编辑卡启用或停用计划。停用后列表显示已停用，入队任务
  在执行检查处停止后续文件操作，并在执行记录中说明原因。脚本令牌轮换期间，已经启用的
  定时计划照常运行。
- **重启后继续工作。** 同版本重启后，管理员可打开已创建的任务、结果和审计，忘记密码时
  从主机领取一次性重置码。

[Slice 57 验收账本](progress.md#prior-accepted-closure--slice57)

## CURRENT — Canonical entry journey (Slice56 PASS / CLOSED)

管理员从 `/` 登录后默认进入探索，也可以用 `/resourcelib/files` 或 `/medialib/files` 的带参链接直达目录。
刷新、重连或从设置返回时，恢复当前权限允许的原位置。切换后从任务中心打开原任务，查看
进度和逐项结果。整理最终确认丢响应时，系统自动按原摘要、原选择和原效果选项查询受理结果。
同一浏览器以原账号重连后可接着查。需要继续时，依照当前任务和条目状态显式操作。失效或旧地址
使用通用未知路由，用户可从根入口重新导航。[正式入口验收](https://github.com/kentinya/mediaflow/blob/ce502d161dde1268fa26a8665db14cbb932f2e57/SLICE.md#a-final-review--pass--closed)

## CURRENT — Complete V1 and migration residue retirement (Slice55 PASS / CLOSED)

[Slice55](https://github.com/kentinya/mediaflow/blob/f1a0b10e29ec6fdbdad67fd97345065113f45626/SLICE.md#a-final-review--pass--closed) 于 2026-11-19 经独立 A 终审关闭。
下列旅程落实 `V2-RETIRE-001–010`，取代先前的 V1 共存、旧链接承接和废弃迁移格式义务。

- **目标／入口：** 新实例四服务从最小管理 bootstrap 启动，无业务 JSON runtime 或媒体
  挂载前置。用户用数据库账号登录，进入现有 V2 系统设置，显式初始化空
  配置或应用经检查的完整 Active；当前业务页保持直接 checked Save。
- **可见状态／动作：** 探索、两种库、存储、规则、系统设置、自动化、任务中心和通知只
  提供当前能力；旧 /ui、/review、Library/Task/Job 地址、自动化旧创建／settings 链接
  使用普通未知路由／认证结果，无迁移卡、跳转或 V1 回退。当前正式深链和来源返回保持。
  当前正式容量键 automation.maximumActiveJobs、权限 CANCEL_JOB/cancel_job 和现有
  接口／配置契约保持；用户直接修改原三项运行参数并查看实际采用。
- **行动／成功：** 管理当前规范对象，Files 受理整理→逐文件决策／分析→精确选中摘要
  →显式确认→同 Task 结果；Automation checked Enabled 到期和显式 Run once 使用同一
  Task 引擎。四类问题在原 Task 内保存决策／分析／确认，成功兄弟与不确定效果不重放。
  两种库普通维护／Copy/Move/Delete 保持页内耐久进度和合法恢复；通知仍完整管理定义、
  检查／发布、投递和死信恢复。共享分析／精确授权／审核服务完整，无旧全局兼容流程。
- **失败／恢复：** 当前输入失效、权限／并发／满额／坏 Active 或 pin 保留真实耐久状态、
  输入及合法下一步。纯 V1／废弃迁移字段、包、事件和 session 普通拒绝，不变成新命令。
  原本不支持或损坏的数据库说明实际原因、原数据保留和适用下一步，不自动清空／重建。
  未知当前写入仍核对原请求，读取不重发；正常 V2 数据不因来自本 Slice 以前而被拒绝。
- **继续使用／重开：** Base 已接受的稳定 V2 配置、Storage／两种库、规则、设置、自动化／
  通知定义、已发布修订／Active、合法任务／请求／结果和审计继续使用。保留 ID／关系、原
  digest／pin、目标路径／业务语义及已完成／未知效果，用户无需重新初始化、重建配置
  或重发任务。新旧合法 V2 工作均保持重开／刷新／认证／重启后的准确读取和安全恢复。
  必要最小结构调整保留有效数据且失败原子，明确非覆盖备份恢复保持；不建设 V1／废弃
  迁移形态的导入／接管或专门历史旅程。

当前规则 Edit、自动化 lifecycle、Task run＋hosted-card、两种库和通知深链仍为正式入口。
移除兼容不重设计这些页面，不删除当前 JSON 支持路径、零变更分析、文件 partial、取消、
human/stability waiting、Storage 可选 fingerprint 的合法行为或安全脱敏。
完成标准含正常权限／配置下旧入口不存在，以及真实当前空初始化／操作／故障／恢复／
Base 稳定 V2 数据继续使用、同版本重启、源码外安装和候选镜像证据；旧路径没有按钮
不构成退役完成。当前数据继续使用是本 Slice 的必需结果，不以“旧格式”笼统排除。

## Current journey boundary

Current journeys incorporate accepted Slice52 experience refinements `V2-EXPLORE-012–015`,
`V2-UX-014/015`, `V2-AUTO-016`, accepted Slice51 Explore/Dashboard retirement `V2-EXPLORE-001–011`,
Slice50 presentation/loading/stability amendments `V2-UX-005–013`,
Slice49 Automation amendments `V2-AUTO-013–015`, Slice48 flow/rate amendments `V2-TASK-012–014` /
`V2-AUTO-012`, Slice47 Task-only scheduling/settings/history `V2-TASK-001–011`, and retained Slice46 amendments: `V2-UX-004`, `V2-OPS-014–017`,
`V2-FILES-007` and `V2-AUTO-010/011`. Historical43/45/46 acceptance facts and original deferrals
remain in [Progress](progress.md) and their Git Contracts; they are not additional operator steps.
Files owns new manual selection and ordinary-file progress; Task Center owns admitted organizing
progress and four business recovery types; Automation owns saved-definition scheduled/one-run intent.

## CURRENT — Form discard confirmation

自动化、整理规则、存储管理、文件、媒体库、Webhook 和整理弹卡沿用独立退出确认。
无改动时直接关闭。有未保存修改时，原表单先退出，再居中弹出紧凑确认卡。
卡片只有「放弃未保存的修改？」、右上角关闭和两个操作按钮。「继续编辑」、点右上角关闭、点遮罩或按 Escape
都会返回原表单及草稿，并恢复编辑位置。「放弃并关闭」丢弃本次草稿并关闭表单。拦截导航时，该按钮显示为
「放弃并离开」，确认后前往原目的地。处理中的提交和已有的结果核对仍按各自流程处理。

## CURRENT — Slice52 experience refinement (Slice52 PASS / CLOSED)

[Slice52](https://github.com/kentinya/mediaflow/blob/19a458eb6c1a6afb8693d2757755487a58213a4f/SLICE.md#closure-packet-and-a-final-review) 于 2026-11-08 经独立 A 终审
**PASS / CLOSED**，原 Base `9aa6054e0a2f624b9fb5c0e0fa8d70b232a6cfa8` 至实现
`f5409da41191c6e4bbf238bb7def601229fc59dc`。以下为七项体验修整的 CURRENT 旅程，
稳定要求为 `V2-EXPLORE-012–015`、`V2-UX-014/015`、`V2-AUTO-016`。
它们细化下方探索、主页面切换和自动化入口，旧 Slice 接受身份与未变延期保持。

**探索：**

- 目标／入口：进入探索浏览电影／剧集或提交作品名搜索。主内容不显示单独的“探索”标题，
  探索区域以可访问名称标识；可用作品搜索、类型选择和筛选组成协调工具区，与紧凑页面
  共用内容边界。不显示只读文件搜索占位，账户操作保留。
  海报、片名／年份／真实评分和来源可读，桌面及390px布局对齐、合理换行。完整页面的
  层级、密度、比例、留白及字体／色彩协调，以相同视口改前／改后和实际浏览验收整体美观，
  只修错位或证明不溢出不足以通过。
- 可见状态／动作：浏览更多结果不会持续拉长文档或累加渲染条目，仍能继续浏览和返回
  先前位置。用现有单次至多 20 项的 API 在同一网格续载，向上可恢复移出窗口的较早结果。
  回收远处条目时保住眼前作品的位置。列表尾部显示真实末尾或服务可访问边界。
  改条件／类型或提交新搜索回新结果集起点，键盘可用续载和回看入口。
- 详情／成功返回：准确作品在居中卡片打开，标题／关闭清楚，横幅只作卡片装饰背景而
  不占正文行；名称、评分／类型和简介开头在未滚动时即可阅读，其余基本信息、长简介和
  外链经卡内滚轮、触摸、键盘抵达末尾。长文案、明暗／高反差图片、缺图／迟到及矮视口
  不遮字、不移动阅读起点、不裁切必需内容。
  背景滚动／宽度稳定；关闭、Escape、后退恢复条件、浏览位置、滚动及入口焦点。
  退出搜索同样恢复原浏览位置，不增加刷新／重认证后详情恢复义务。
- 失败／恢复：首次加载和真实空态分离。续载慢读和失败在对应边缘提示，已读作品留在原位，
  重读只针对失败批次。迟到响应归属发起它的查询。
  结果变化／越界可回合法页；详情失败在卡内恢复且能返回。既有401／403、Provider配置／
  超时／429、图片缺失及真实空态的原因／安全下一步保持，校验提示不破坏工具区对齐。
- 状态／效果：沿用现有Provider／图片来源、署名、缓存有界和权限隔离；探索不读取媒体、
  准入Task、发布配置或宣称已拥有作品，全部原执行安全保持。

**全部主页面切换与读取接入：**

- 目标／入口：在现有九个侧栏主页面间切换；文件／媒体库按原库／路径浏览、刷新和操作。
- 可见状态／动作：全部九个主页面从切页、实际读取反馈到内容接入都舒缓，没有突兀闪烁／
  非预期抖动；不是只检查两种库或Shell动画。时长、透明度及缓动由实际效果调校，不指定毫秒数；
  消除干扰阅读的明暗突变、布局突兀推挤／来回位移及重复淡入造成的突兀变化。共享页头／
  导航不因过渡反复改变几何；不同目标页的布局、内容高度正常差异允许。快切、前后退和认证续转保持正确页面，
  同页分页／标签／切目录／弹卡不重播整页过渡。交互与读取不等动画，不为动画人为延迟
  请求或串行本可并行的请求；正常数据依赖、鉴权顺序和有限限流退避保持，reduced-motion静态可用。
- 成功／等待：所有主页面按实际读取状态反馈；快响应／缓存避免加载提示或骨架突兀闪出
  又消失，确有等待时稳定反馈并平顺接入。正常目标页布局／高度变化、稳定占位及平顺
  替换允许，不因出现过占位或存在几何变化本身判失败。两种库切页进入不再短暂闪出
  “正在刷新当前目录”，后台重读、手动刷新及命令后更新也不因瞬时提示行插入／移除而
  突兀闪灭或挤动列表；仅把文案移到固定位置后仍突兀闪现不算修复。
  关闭／返回、选择和合法上下文保留；只调整必要呈现，不重设计其他
  页业务，不强制采用同一种骨架。
- 失败／恢复：未返回不冒充空态；真实空、无Active、权限、目录错误与读取失败保留原
  合法纠正／重读入口。新库／路径不显示错属旧数据，命令进度／独立结果不受动画影响，
  不为视觉效果跳过权限读取、丢失未知核对或自动重发命令。

**自动化：**

- 目标／入口：从列表明确点击“编辑／复制／运行一次”或新建，名称仅作普通文本，列表
  不再提供“打开”。新建／编辑及有效深链仍进入现有中文卡片，执行记录与Task查看保持。
- 动作／成功：沿用精确保存、启停、复制停用副本、单次运行的独立反馈及原列表返回。
  旧定义详情和后继草稿编辑旅程退出，历史页返回合法列表／记录，不留下悬空链接。
- 失败／恢复：旧 definition／editor 地址普通未找到，无别名／跳转／说明页兼容；有效
  卡片的权限、校验、冲突处理及未知请求核对继续适用。执行记录、配置与运行历史通过
  现行 Web 和 API 读取，退出页面不会提交、取消或重放工作。

## CURRENT — V2 Explore homepage (Slice51 PASS / CLOSED)

[Slice51](https://github.com/kentinya/mediaflow/blob/c0a02875e53f249f1ac7d22b9b667c6a453c87b9/SLICE.md) 于 2026-11-07 经独立 A 终审 **PASS / CLOSED**；
`V2-EXPLORE-001–011` 和下列完整旅程为 CURRENT。探索替换原 Dashboard 首页，Dashboard
Web／API／CLI 和专属实现全部退出，无兼容；旧 Slice 接受身份和全部延期保持。
MoviePilot 的筛选式探索是交互参考。探索沿用 MediaFlow 的共享导航和弹卡，适配两种主题。[现行外观](#web-entry-and-local-appearance)
现行筛选、来源呈现及详情原位返回已包含
[独立修正 PATCH-20261108-1 的 B 验收](https://github.com/kentinya/mediaflow/blob/6220e369b4f8b7830a8a67ae9c8a6a3fd6e81134/TASK.md)；
页面标题删除、内容边界对齐及详情首屏阅读包含
[独立修正 PATCH-20261108-2 的 B 验收](https://github.com/kentinya/mediaflow/blob/2ed492b10a87e2d4a7de7279bb35fa740ba85d43/TASK.md)。
原 Slice51/52 的接受身份保持。

- **目标／入口：** 用户进入“探索”浏览电影／剧集或找指定作品。侧栏和默认认证后目的地
  为 `/explore`，其他合法深链仍回原目标。旧 Dashboard Web 页面与入口移除，旧路径
  使用普通未找到；无跳转、旧页面／别名／说明页兼容。复用现有 Provider 配置和就绪条件，
  缺配置说明实际恢复步骤；不专门建设无 Active／无库独立启动流程，自然可用不刻意禁用。
- **可见状态／浏览：** 默认热门电影，明确切换剧集。主内容不显示单独的页面标题，探索
  区域有可访问名称；搜索、筛选和网格与文件、媒体库、规则、自动化、任务中心的内容边界一致。
  作品名称搜索下方是类型、排序、题材、原始语言单选行。题材和原始语言标签按可用宽度换行。
  原始语言按参考顺序显示当前目录可用项，点同一项取消。最低评分用紧凑滑条和读数呈现，0 显示
  “全部”。拖动时读数跟随，松手后应用，键盘调整直接应用。热度／评分／上映或首播日期排序
  作用于整个后端结果集，评分优先沿用后端默认最低人数 100。切换电影／剧集校正题材和语言。
  默认中文，原文／空项
  诚实回退，原始语言不当作国家，数据源日期不当作本地上映日期或最新一集播出时间。
- **搜索动作：** 输入作品名并显式提交，进入明确的搜索结果态。保留电影／剧集选择，
  只显示该搜索实际应用的条件；探索独有的排序、题材、语言和评分不能假装适用于搜索。
  清空／退出搜索回到原探索条件与上下文。空关键词或其他无效输入有可纠正反馈，禁止
  将搜索词解析为本地文件或自动作作品确认。
- **列表／续载**采用 2:3 海报，保留完整片名的查看方式、年份和实际 TMDB 评分。
  1440px 和 1600px 五列，390px 两列。向下滚动时新批次接在同一网格并补齐未满行，
  向上可以找回较早批次。工作身份按 Provider＋作品类型＋ID 去重。新海报在等比例骨架的
  原槽位淡入，回看已显示海报或启用减少动态效果时直接呈现。列表标明真实末尾和服务边界。
- **详情动作：** 点击卡片在列表背景上打开稳定居中详情卡，窄屏适配可用高度，名称和
  关闭入口清楚，横幅仅作装饰背景。名称、评分／人数、题材、简介开头及该类型可用基本
  信息优先可读，其余内容经卡内滚动抵达；末尾以一个紧凑的 TMDB 图标＋“在 TMDB 查看”
  外链打开准确作品原页，该处不再重复中文说明与英文署名。详情用确切作品身份，不按名称猜匹配。
  无图片／简介等字段显示真实缺项，图片失败或迟到不遮字、不移动正文起点、不阻止阅读或关闭。
- **成功／返回：** 关闭、Escape 和浏览器后退恢复原筛选／搜索、已读范围、滚动位置和
  卡片焦点。本次只要求页面内详情与返回，不增加独立详情链接／刷新重认证恢复该作品的
  义务；刷新／重认证按现有机制正常进入探索即可，自然恢复详情也可接受，不强制丢弃。
  其他既有页面的合法深链续转保持。
  从列表中部／底部打开详情、加载／失败／重读和关闭／Escape／前后退全过程，背景保持
  打开前的位置，不先跳顶再恢复。同页筛选、搜索、续载、详情开关不重播整页切换；
  背景滚动和宽度稳定，尊重 reduced-motion。
- **来源与鸣谢：** 探索底部不再显示整块署名横栏。用户从侧栏底部“关于与鸣谢”打开
  静态卡，可见 MediaFlow 名称、本地 TMDB Logo、完整指定英文声明与 TMDB 首页链接。
  桌面／窄屏都能阅读、关闭或用 Escape 返回原页位置与入口焦点；开关不发起 API／Provider
  请求，也不依赖探索列表或筛选读取成功。
- **失败／恢复：** 首次用等比例骨架，快速响应／有效缓存不强制动画。未返回和真实空态
  分开显示；各读取环节只覆盖实际可能的失败，不做全组合。元数据 API 的缺失详情、身份 401／403、
  Provider 未配置／凭据失效、网络超时、限流和畸形响应分别可辨；上游凭据错误不冒充
  MediaFlow 身份失效。公开海报覆盖缺图／网络／CSP 加载失败，采用认证图片接口才验证
  该接口的认证错误。首次失败重读当前条件，空结果清除条件；续载失败保留成功范围，
  只重试失败批次；详情失败在卡内重读
  并可退回原列表。429 提示有限等待／重读，不无限请求。缺凭据指向部署配置／重启后重读，
  不误导为可在探索页填密钥；403 不当空态，401／断开清理身份相关读取状态，若使用图片
  对象 URL 则同时释放。图片显示可复用可信公开海报，不要求新增同源代理／缓存平台。
- **状态与效果：** 明确探索请求读取外部元数据／图片；显示来源与必要 TMDB 署名。凭据
  始终留在服务端。页面不显示缺乏可靠依据的“已入库／已订阅”，不扫描或改动媒体，不
  创建执行任务／权限，不提供订阅、下载或播放。任务中心／文件／自动化／通知保留原职责。

Dashboard API／CLI 也按用户明确要求完全退出：正常配置／合法身份下旧接口返回通用未知
路由 404，旧命令在解析层按未知命令拒绝；不能把无权限或配置失败当作退出证据。
无别名、跳转、退役说明或空成功。公共解析／鉴权／审计／日志和初始化保留，旧请求不
额外触发 Provider、媒体操作、任务或配置变更。删除专属后端及所有旧消费者；
现存 V1 界面的 Dashboard 按钮／默认调用只作必要断接，不提供 V1 探索。测试／操作说明
不再要求使用旧接口或命令。任务中心／自动化／通知／系统状态仍提供各自已有信息，
耐久任务／结果／审计历史保留，不因删除面板清除记录或新增替代统计平台。
新数据源、推荐榜单、个人清单、演员／相似作品和完整季集浏览不在本 Slice。后端与图片边界见
[Architecture CURRENT](architecture.md#current--v2-explore-homepage-slice51-pass--closed)。

## CURRENT — V2 dialog, readability and navigation experience (Slice50 PASS / CLOSED)

[Slice50](https://github.com/kentinya/mediaflow/blob/214b69b1e64b24fc22068c2e1760cd1b0c6ac787/SLICE.md) 于 2026-11-07 经独立 A Final Review **PASS / CLOSED**，原 Base
`6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0`，已审实现 `6b0927328a7bf0873faffce9cb38007fd4607764`。
原八项 `V2-UX-005–012` 和自动化新建/编辑补充 `V2-UX-013` 全部接受，以下完整旅程为 CURRENT。
它们替换原任务侧详情、所选存储/库抽屉与两页目录树；旧图片/历史接受事实保留在 Git，更早 CURRENT
中的业务、权限、独立结果与非重放规则继续适用。

后续[独立可读性/导航修正](https://github.com/kentinya/mediaflow/blob/db54158dbb5ee9df3b67c26f38999ba87ea6281a/TASK.md)已于 2026-11-07 经 B 验收 PASS，下列旅程包含该修正的现行呈现。原 Slice 接受身份保留。

**任务中心详情（用户 1、2）：**

- 目标/入口：在任务中心点击任务名称，查看该任务并完成已有允许的操作；既有精确任务
  链接、刷新/认证续转仍到达同一上下文。
- 可见状态/动作：列表作为背景打开居中详情卡，不挤窄列表。效果与自动化新建卡片协调，
  内容按详情设计。先呈现任务名称、流程状态、阶段/等待、进度、独立文件/附件结果与需
  处理项，再按层级查看来源/目标、条目、记录和诊断；技术标识可折叠，证据不能丢失。
  概览按“流程状态→处理进度→文件结果”阅读，实际失败/未知/未记录结果就近说明。
  可用取消放在任务操作行，已结束且无操作时不显示空控制区。
  点击文件的“查看证据”，在对应条目正下方展开唯一证据区域，切换文件时位置与内容一起
  更新，关闭后回到触发控件。先看处理结果、来源/目标，再看从该文件固定历史计划捕获的
  识别/作品匹配、命名和分类依据；逐次执行历史把同一次持久记录的时间、结果、操作、
  完成步骤、清理、附件与异常合并为一条，多次尝试逐条保留。成功文件直接显示完成事实。
  原始状态、策略 ID、拒绝码和计划/日志/审计进入唯一的可展开诊断（恢复检查点按来源
  同列），无待处理动作时不渲染空审核区；任务级 JSON 导出及四类决定→分析→精确摘要→
  明确继续仍可达。
- 成功/退出：人能够区分“流程已完成；部分文件失败”和文件全部成功。长名称/路径和多
  条目在桌面/窄屏可读，键盘与必要操作可用；关闭/返回恢复原合法视图、时间筛选、页、
  滚动和入口焦点。开关卡片不执行或取消工作。
- 失败/恢复：加载、缺失、无权限、读失败各自可辨；失败阶段、真实文件结果/未知效果及
  原有合法下一步保留。技术终结失败保持事实查看，不新加通用重试。未决命令仍核对原请求，
  不因关闭/重开丢失，也不借新卡片自动重发。
  所选文件不在当前列表页或列表暂不可用时，在条目区域、表格之前独立查看该文件证据，
  返回当前页后再迁回行内；同文件正在编辑的决定输入在筛选／位置迁移时保留。
  完整位置与返回规则见[任务正文与文件证据](task-center-page-spec.md#current--任务正文与文件证据)及其中的固定 B 验收。

**存储卡片与更多菜单（用户 3、4）：**

- 目标/入口：从存储列表查看、添加、编辑，或打开某行“更多”。三个查看/表单入口均打开
  列表背景上的居中卡片，与自动化新建/编辑卡片视觉、进出效果一致。
- 可见状态/动作：查看以“基本信息”“引用情况”展示状态/位置、能力和引用；详情确认对象、
  启用状态、权限及所见 Active 后自动执行一次只读检查，配置和引用可先阅读。添加/编辑保留
  各 Provider 已有字段和值，按卡片安排分组/步骤。“更多”锚定当前行，图标/文字、行距、
  边界与普通/危险操作清楚；按原顺序仅提供复制、启停、移除，权限/确认不变。
- 成功/退出：保存仍通过现有 checked publication，读回真实状态后返回原列表；关闭/取消
  恢复焦点，未保存输入和在途提交按已有规则保护。菜单与卡片在窄屏/键盘下可用。
- 失败/恢复：字段校验/引用/权限/并发拒绝保留输入与旧 Active，并给出现有合法纠正；未知
  发布先核对原命令。查看检查区分连接、根目录、凭据和 Active 变化；未知回执在重新查看时
  仅读取详情核对原检查，不自动重发。查看/检查/开关菜单不变更媒体，不新增发布步骤或重复确认。

**两种库布局与配置卡片（用户 5、6、7）：**

- 目标/入口：从文件或媒体库页浏览目录，通过库菜单编辑/移除配置，或添加库。两页删除
  页内左侧目录树及其空白占位；应用全局侧栏保留。
- 可见状态/动作：文件区利用释放宽度，原有文件夹、面包屑、上一级/根目录、视图、选择、
  刷新/分页完成浏览；共享顶栏仅保留账户入口。编辑/移除菜单和确认呈现清楚美观，包含用户点名的媒体库操作，
  危险动作可辨；移除配置明确保留物理文件。添加/编辑两种库四个入口全部使用协调弹卡，
  保留既有字段、精确回填、编辑 ID 不变及隐藏配置。
- 成功/退出：一次界面 Save 仍发布真实 Active；名称编辑保留合法目录，Storage/根变更回到
  正确根，禁用仍可经现有配置入口恢复。原有配置移除确认/引用保护保留；关闭/返回不丢失
  合法浏览上下文、不取消或重放工作。
- 失败/恢复：无效/重复输入、并发冲突、保存失败/未知、引用阻塞保持真实状态/输入和现有
  安全下一步。路径错误指引使用仍存在的导航，不再要求目录树。普通操作状态与资源库整理
  保持原归属，资源库/媒体库身份与结果不混用，配置操作不迁移或删除内容。

**侧栏主页面切换与一致加载（用户 8）：**

- 目标/入口：点击现有 V2 左侧侧栏“首页”“文件”“媒体库”等入口，在其对应主页面之间
  切换；覆盖全部现有侧栏主页面，其他业务内容不重设计。按主页面身份判断切换，同一主
  页面内的标签、详情子路由（含其深链）、切库/目录及开关弹卡不重播这项整页动画；既有
  前后退/认证续转和合法局部动效保留，弹卡按各自要求进出。
  文件/媒体库首次库信息和选库后的目录读取分别适用以下加载体验。
- 可见状态/动作：主页面切换自然协调，导航/页头稳定，不出现突兀挤压、闪白、叠影或
  快速切换旧页残留。两种库都区分库信息加载与目录读取，以协调的占位/加载动画反馈，真实
  内容就绪后平顺接入；仅未就绪区域需要占位，快速响应/有效缓存直接显示，不强制播放各
  阶段或为动画串行请求。减少动态效果偏好下提供清楚静态反馈。
- 成功：用户无需等待假动画完成才能操作；正常同条件刷新保留内容，轮询/筛选不反复播放
  整页入场。新库/路径不显示错属旧响应，既有筛选/返回/焦点和认证边界保留。
- 失败/恢复：尚未返回不能显示“未添加库/空目录”。真实空态、无 Active、权限拒绝与读取
  失败独立可辨并保留既有纠正/安全只读刷新，不能无限动画掩盖。动画/导航不提交或重放命令。

**自动化新建/编辑弹卡稳定性（用户补充）：**

- 目标/入口：从自动化列表点击“新建自动化任务”或任一已保存定义的“编辑”；两个入口
  均在原背景上稳定打开卡片，覆盖页顶和已滚动列表。原有深链、刷新/认证续转仍进入正确
  新建/编辑上下文，保留合法默认列表返回。
- 可见状态/动作：背景不回顶、不因滚动条隐藏改变宽度；权限和编辑定义读取在与完整表单
  协调的稳定布局中反馈，避免矮空壳突然撑大重新居中。标题、关闭及主操作位置稳定，正文
  长内容内部滚动；表单仍须等真实权限/精确配置就绪，不能用旧缓存提前允许提交。
- 成功/退出：打开到就绪以及关闭/回退均自然，筛选、页、滚动与焦点保留；滚动锁定/占位
  正确释放，重复打开或换定义不残留旧上下文。未保存选择、在途保护及原有保存/启停语义保留。
- 失败/恢复：慢权限/慢定义、读取失败、拒绝或缺失均有稳定可辨状态和原有下一步，不无限
  加载或自动重试。关闭/重开保留既有未知发布核对，不重发命令。reduced-motion 下同样稳定，
  不靠延长动画或先跳动再滚回掩盖问题；验收检查实际中间过程。

共同视觉以现有自动化卡片为基准，按详情、表单、配置移除确认分别安排内容；不要求复制
自动化字段、旧抽屉几何、固定时长或像素坐标，也不新增主题/动效设置。上述调整保留完整
已有权限、配置、Task/文件结果和非重放规则；原八项与自动化新建/编辑补充均需真实可见交互验收。

## CURRENT — Automation forms and direct Run once (Slice49 PASS / CLOSED)

[Slice49](https://github.com/kentinya/mediaflow/blob/6cd881f0311c9e53bfc6b0ab754bfbe9acefbfd0/SLICE.md) passed independent A Final Review on 2026-11-05 through implementation
`9d6b78147d90b950ed2333f9747facc77bf0391a`, preserving original Base
`02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e`. `V2-AUTO-013–015` and these journeys are CURRENT;
they replace the earlier disabled-only create outcome while preserving copy's disabled state.
Original Slice43/46 acceptance and all unchanged deferrals remain historical facts. The accepted
[standalone UI correction](https://github.com/kentinya/mediaflow/blob/8a37d1a17526347116df528dcba0467f0fdfe766/TASK.md) updates the current entries and feedback below;
it does not replace Slice49's acceptance or introduce another lifecycle command.

The user-authorized 2026-12-02 V7 correction refines the affected Web journey without changing
the existing commands: Copy is an editable card, Run once has an explicit confirmation, removal
has its own list card, execution records expand in place, and ordinary success uses a short toast.

- **Goal/entry:** from `自动化 → 任务列表`, create or edit an automatic-organization definition
  in one familiar card, explicitly choose whether its schedule is enabled, open a saved
  definition's editable `复制` card, or open `运行一次` confirmation. Available row actions appear
  as `编辑 / 复制 / 运行一次 / 移除` under backend
  authority. Names are plain text; the old Open/definition/editor journey is retired under Slice52.
  The task list is ordered by name with server paging, without a search, filter or sort row. Old
  task-list links ignore retired query controls and incompatible cursors. Execution-record
  filters remain.
  Browsing and closing do no work. The list, create/legacy-create and edit routes
  share one background without an extra location label or its layout shift.
- **Create state/action:** `新建自动化任务` opens the current list's Chinese card. Name, library,
  whole-library/subdirectory browser, interval value/unit, daily/weekly times, advanced Cron/timezone,
  backend upcoming times and limit retain the accepted interaction. The compact `启用定时计划`
  switch defaults off. On desktop it shares the item-limit control row, with its label alongside
  and help below; narrow screens stack the fields without page overflow. An explicit selection changes the primary action to communicate `创建并启用`. The note explains
  that enabling schedules future runs; it is distinct from `运行一次`. Missing enable permission
  explains that limit while allowing disabled creation when the operator has configuration rights.
- **Create success/failure/recovery:** one form submission completes the selected create/enable result
  in the normal success path through one atomic checked publication.
  Feedback reads `已创建，未启用` or `已创建并启用` from durable truth, refreshes the list and returns
  to its exact context. Publishing itself does not admit a Task; the Scheduler later follows the saved
  plan and live authority. Each rejected command preserves its prior Active state and correctable input.
  There is no separate create-success/enable-failure intermediate state in this implementation.
  Unknown responses retain the original enable choice and command's principal/candidate/base across
  reopen/reload. Reconcile that exact publication first. A proved historical publication is distinguished
  from the current saved definition when a peer later modifies/removes it or current state is unreadable;
  reconciliation never creates again or reapplies enablement.
- **Edit state/action:** a row's `编辑` or a supported saved-definition edit deep link opens the same
  card with exact saved values and the current enable state. Preserve arbitrary legal Cron and
  fractional intervals without converting them to convenience defaults. The ID is immutable and
  internal publication details do not occupy ordinary fields or introductory tutorials. One `保存`
  publishes only that intended successor under existing configuration and execution permissions.
  After creation the operator can explicitly enable or disable the saved definition here, regardless
  of the initial choice. The edit card/page has no `运行一次` button; use the list for that action.
  Enable/disable uses the shared form switch and takes effect only on Save; the separate lifecycle
  heading and immediate toggle/copy/refresh group are absent. Reference-safe removal is not in this
  card; it retains its separate list impact evidence, explicit confirmation and authority.
- **Edit success/failure/recovery:** preserve the creation card's grouping, controls, animations,
  reduced-motion, keyboard and narrow-screen behavior. Success returns to the original list with
  current readback. Reopening that definition permits another edit/enable change against the confirmed publication.
  A late response never erases later input. Peer changes retain input and require explicit reread;
  an unknown edit retains its exact submitted candidate for `核对本次发布`, without reposting.
- **Exit and return:** unchanged input closes directly. Unsaved changes use the shared independent
  confirmation. While submitting, the card keeps its fields, button words, footer and scroll position.
  Create and Copy keep submitted values fixed while waiting or reconciling; Edit can keep later input.
  Rejections, conflicts and outcomes to reconcile use a dismissible message above the footer.
  A card with an outcome to reconcile can be reopened without repeating the command. Cancel/discard/success
  preserve valid page, scroll and entry focus. Normal success closes the card and updates the list once;
  the toast explains when that read-back page does not show the new task.
  Ordinary deep-link/reload/login continuations reach the same form with a safe default list return.
  [Form discard confirmation](#current--form-discard-confirmation)
- **Copy state/action:** click `复制` beside the saved row's `编辑`; the shared form opens prefilled
  from the backend copy candidate with saved source values, a fresh immutable identity, a Chinese
  `（副本）` name and disabled state. Fields remain editable before Save. Stay on the list and retain
  page, scroll and focus. Opening or cancelling writes nothing; one `保存` submits the actual edited,
  disabled candidate.
- **Copy success/failure/recovery:** show the actual new disabled copy and an `编辑副本` entry;
  explain when the read-back page does not show it. The copy has a new ID and no inherited execution
  authority; the source is unchanged and no Task/media work starts. Permission/read/validation refusal gives
  its cause and next action. A stale conflict refreshes both list and configuration authority;
  a row and authority from different saved versions cannot be submitted together. Reread and show
  current values, then await another explicit save. Lost/5xx/malformed responses retain the original
  principal/source/publication baseline, generated candidate ID and per-submit request identity, and
  offer `核对复制结果`,
  including after reload or when the source is on another page. Reconcile only that command; never repost
  automatically or show an earlier success as its result. Retained legacy Copy sessions remain
  readable here. A name in confirmed feedback comes from the committed candidate. An empty snapshot
  does not release the repeat block because the original request may still commit; a same-baseline
  copy from another tab is not this request's result.
- **Run once state/action:** click the saved row's `运行一次`; a centered card shows the saved task,
  ResourceLibrary, source scope and `min(configured limit, 100)`. `取消` initially owns focus and
  sends nothing; `确认运行` sends the one existing command. Backend analysis, planning and safety
  checks still run. The confirmation binds the exact observed published definition and current-principal
  execution intent. A changed definition is reread for review, never silently replaced in the
  submitted command. Disabled definitions
  can run once without enabling or changing due state; unsaved editor values are not executed.
- **Run once success/failure/recovery:** accepted feedback keeps the list in place through a transient
  top-right notification with an explicit `查看本次任务` entry, without claiming file success or
  forcing navigation. Rejections and unknowns remain in the row with their safe next action.
  Double clicks cannot duplicate work. Permission/queue/stale-definition refusals offer bounded
  correction and a deliberate new command after reread. Lost/5xx/malformed responses retain the
  principal/definition/request across reload/reconnect and offer exact reconciliation in the list;
  a missing lookup is not permission to replay. Other rows keep independent feedback. Pending requests
  previously submitted from the edit page remain reconcilable from the list after its button is removed.
- **Removal and records:** list `移除` reads exact reference impact and removal permission, provides
  no executable confirmation when impact is unreadable or blocked, and asks once before the existing
  checked DELETE. Each submission retains its exact request identity together with the source,
  operator and observed baseline for read-only reconciliation after an unknown response. Only that
  request can prove this removal; a same-object/same-baseline rejection in another tab never claims
  the committed one, and a legacy pending record without a request identity never claims a newer
  identified command. A proved removal is ordinary success only while the same ID is still absent;
  if another session re-creates it or current state is unreadable, a closable page notice states the
  historical removal, current state and next action. `执行记录` has five columns and expands evidence
  directly beneath the clicked row; the definition-cell button and row click stay synchronized, and
  no separate action column or recovered-success claim is shown.
- **Scope and result:** whole-library/subdirectory sources work for Storage root and nonempty/nested
  ResourceLibrary roots, including Chinese names/spaces. Internal path composition cannot reject a
  valid whole-library source or blame the operator. Healthy empty completion says no work. A missing
  root or directory read failure preventing complete enumeration, or an incomplete/overflowing scope,
  remains Task failure. An individual file read/processing technical failure retains its failed file
  outcome; an ended flow can complete when no work, human decision or real live call remains.
  Real stability, full pipeline, limits, source ownership and non-replay remain.
  Task Center owns the existing four-type recovery;
  flow status, file effects, original records and success-rate meanings remain unchanged.

## CURRENT — Task flow status and Automation success rate (Slice48 PASS / CLOSED)

The user selected `V2-TASK-012–014` / `V2-AUTO-012` on 2026-11-03.
[Slice48](https://github.com/kentinya/mediaflow/blob/02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e/SLICE.md) passed independent A Final Review on 2026-11-04 through implementation
`a80015e2f7d46e3ad1b8f7b14c453d1030e62104`. These journeys supersede the affected earlier
aggregate, recovery-display, metric and execution-record meanings; original acceptance facts remain in Git.

- **Goal/entry:** organize from the existing ResourceLibrary Files or its API, due Automation
  or saved-definition Run once, then distinguish whether the Task flow finished from what happened
  to each file. Existing manual initial confirmation, Automation intent and four-type continuation
  remain; ordinary-file operations stay on their originating library page.
- **Visible state:** five Task states are 待处理/pending, 进行中/running, 流程已完成/completed,
  流程失败/failed and 已取消/cancelled. Scanning/analysis/execution and stability/human waiting remain
  visible stages/reasons. Current Task badges/filters do not offer paused or partial_success;
  unavailable evidence is shown as unavailable, without guessing an outcome.
- **Action:** inspect independent file results, causes, completed steps and uncertain effects;
  use existing backend-permitted cancel or four-type decision → analysis → exact summary → explicit
  continuation. Saving/reading does not execute. Required waiting keeps the flow unfinished, and
  only explicit legal continuation can re-enter a terminal Task with its existing identity/pin.
- **Success:** a normally closed flow displays “流程已完成；成功 7、部分成功 2、失败 1”.
  File-processing attempts ended by technical failure also close as completed, including timeout,
  interrupted file work, unknown effects and no formal file Result. Do not wait to establish actual
  file results before this technical closure. Show “流程已完成；文件处理发生技术失败，实际结果未记录/效果未知”
  where applicable; retain known failures/steps without inventing file success or empty work.
  All skipped/ignored/individually cancelled, healthy empty and complete history exclusions can also
  close normally. Required human decisions, genuine remaining machine work and a locally executing
  call stay unfinished. An old processing marker left by the ended technical failure alone does not
  keep Task running. Task-level flow failure/cancellation remains distinct; Task closure itself must
  be saved. The [Slice48 scenario table](https://github.com/kentinya/mediaflow/blob/02fb77dd713bad4dd51c29b6cfc5556ddd6d5b4e/SLICE.md#场景与统计口径--slice48-current) defines each case.
- **Failure:** Task scope enumeration/root failure, unusable required execution context/relations or
  orchestration error preventing normal completion shows a Task flow failure with bounded stage,
  durable state, known effects and the existing allowed next action. A safely isolated file error
  does not fail the Task. Incomplete/overflowed traversal cannot be shown as healthy empty or
  first-N success. No/stale Worker and lease/claim loss alone do not assert terminal failure.
- **Recovery/cancellation:** existing four business flows and actual recovery-success evidence
  remain separate from flow completion. Unresolved human work is not completed; successful or
  uncertain effects cannot replay. Cancel is acknowledged only at a safe boundary; a request or
  file-level cancellation does not itself make the Task cancelled. Ended file technical attempts can
  close without a formal Result; preserve known evidence, absent-result warnings and non-replay.
  Task-status read/publication failures preserve last durable truth. No new generic retry, remote-stop
  verification gate, pause restoration or universal rollback.
- **Automation success rate:** in the existing local-month Automation cohort, each admitted due/Run
  once Task counts once. Run once means the Automation definition button; manual Files organizing
  and ordinary Copy/Move/Delete do not enter this statistic. The rate is
  completed/(completed+failed); cancelled and pending/running human waiting are excluded from both
  numerator and denominator. No completed/failed Tasks or unavailable data shows no rate, even if
  every run was cancelled. Cancelled runs remain in records and execution/ended counts, outside
  active counts; the displayed rate explanation uses its own completed-plus-failed denominator.
  A completed Task counts even if every file failed/was partial/skipped/ignored, effects are unknown,
  formal file results are absent, or the scope was healthy empty/history-excluded. File outcomes and
  Result presence never gate this metric. Legal continuation may change that Task's current
  lifecycle-based rate contribution without creating a second run. Unknown metrics offer existing
  refresh/read recovery, never fabricated 0% or 100%.
- **Execution records:** in `自动化 → 执行记录`, expand a row to see the same current Task flow result as
  Task Center. For a normally completed Task with ten failed files, both show “流程已完成” plus
  “文件失败 10 个”; the success rate counts that Task as successful. File failures do not relabel
  the Task's execution result as failed. Status filters/counts/paging follow Task flow state over the
  authorized population; required human waiting stays unfinished, and actual Task-level flow failure
  stays failed regardless of file mix. Original execution times, attempts and file/effect history
  remain factual when legal continuation changes the current Task status. Records stay compact and
  read-only with no new execution/recovery control. All-failed is not empty/no-work or successful
  media organization. This CURRENT amendment changes the result/filter meaning of `V2-AUTO-006`.
- **Other surfaces:** Files local ordinary-operation status, Task Center, API,
  export/logs and existing Task-status notifications distinguish flow state from per-file effects,
  without adding a page or control. Ordinary Copy/Move/Delete already have Tasks and use the same
  technical-failure completion rule on their originating library page. The operation still shows
  failure/partial/unknown/missing results; Task completed alone cannot say the file was copied,
  moved or deleted successfully. Known successful or uncertain operations are never replayed.

Fresh/new-work/same-version restart retains the same Task and independent results. The source-history
gate still uses actual latest formal file failure/partial even inside a completed Task; a new manual
request keeps its warning/normal confirmation. Old-task/status conversion and cross-version upgrade
remain excluded. This accepted amendment changes flow aggregate/rate and execution-record Task result/filter
meaning while preserving recorded file facts and safety.

## CURRENT — One organizing Task across triggers and recovery (Slice47 PASS / CLOSED)

**2026-10-31 user amendment:** Organizing AND ordinary-file operations (including Copy/Move)
retire Pause and resume-from-pause across Web/API/CLI and live dedicated dispatch. This supersedes
REQ-TASK-004 / V2-OPS-007 and affected CURRENT/TARGET pause requirements. Cancellation remains
cooperative and preserves completed/uncertain effects. Four-type organizing decision/analysis/
summary/explicit continuation, human/stability waiting and fences remain. The user confirms no
currently paused organizing Tasks: do not build a pause migration, restoration or compatibility
executor. Existing history stays readable without deletion, false relabelling or automatic replay.
This retirement passed Slice47 AC-19 / V2-TASK-007 acceptance.

The user-authorized `V2-TASK-001–011` refactor passed independent A Final Review on 2026-11-03.
[Slice47](https://github.com/kentinya/mediaflow/blob/ba84272721961c970f1eb85d616a0d129523ab92/SLICE.md) records the original Base and accepted Head. The journeys below preserve
entry-specific intent, bounded scope, failure/recovery and original execution-record semantics
through one Task identity; historical Job-based acceptance remains in Git.

- **Goal/entry:** organize live ResourceLibrary selections from Files, let an enabled saved
  Automation definition run when due, or explicitly Run once on its saved scope. These entrances
  admit the same kind of durable organizing Task before rule/metadata/target/conflict readiness.
  Disabled Run once stays schedule-independent; browsing/analysis creates no execution authority.
- **System runtime settings — 2026-11-03 user amendment (`V2-TASK-011`):** open `系统设置`
  → inspect the three published runtime values and their scope → edit and Save → distinguish this
  publication from actual consumer adoption/pending/override. Automation keeps definitions and
  records; its old settings links navigate here, without a second ordinary form. Invalid/stale/denied
  Save preserves Active/input; unknown publication is reconciled before another submission.
  Save 1025/10000 → Files selection → task admission → exact summary → normal confirmation → actual
  result works without lowering the legal value or routine restart. With capacity 1 occupied by
  either manual or automatic organizing, a distinct new organizing request explains the full system
  queue; after safe release, explicitly retry it or let due work reach its next normal check.
  Same-Task re-entry preserves choices/results/authority if full. No source-label bypass or extra
  routine confirmation is added. Ordinary asynchronous copy/move/delete keep their own admission
  rules and local state, while sharing the Worker's idle cadence. Scheduler cadence only affects
  when Automation due definitions are checked; it does not control manual/Run once submissions,
  individual task duration or definition schedules. Publication/heartbeats are not business polls.
  Users no longer see or set “失效判定时间”; no replacement no-progress prompt or total-runtime
  timeout is added. Current heartbeat, lease/renewal and individual call timeouts still apply, with
  the same safe controls and uncertain-effect non-replay. Existing snapshots containing the old key
  remain readable without changing their identity or requiring manual cleanup. This replaces the
  prior Automation-only scope and intermediate four-setting plan, not historical acceptance.
- **Visible state:** the exact Task shows queued/discovery/analysis/waiting/execution stage,
  independent files, bounded explanations, real completed/partial/uncertain effects and current
  allowed actions. Queued and pre-start failures are Task evidence rather than a separate Job to
  locate. Close/reload/reconnect/restart finds that same work; unknown responses reconcile the exact
  request instead of submitting another. No queue token/claim/revision becomes an operator chore.
- **Action and success:** manual work reviews its exact in-task summary and explicitly confirms
  selected items/effects. Due work uses configured rules and valid checked Enabled intent without
  a per-run click; Run once's command supplies this run's intent without a second initial
  confirmation. The shared engine validates each real plan/source/capability/permission before
  OrganizerExecutor runs. Per-file Results/attachment effects remain durable; empty no-work,
  policy skip, unstable/unreadable/incomplete scope and real success remain distinct.
- **Failure and recovery:** Recognition, Metadata, Classification and Conflict keep their native
  decision → analysis → exact summary → explicit continuation. Recovery stays in the same newly
  admitted Task, with each file's source/version, decisions, attempts and results traceable through
  durable relations. Internal item IDs may change without losing history/links or duplicating files.
  Other siblings and original attempt evidence remain preserved.
  Save/analysis never executes media. Technical failures remain factual All/Ended history under
  the existing V2 restriction; uncertain effects remain inspection-only. No fifth flow, generic
  retry promise, successful-sibling replay or implicit authority refresh is introduced.
- **Controls:** cancellation and four-type continuation remain cooperative and backend-authoritative.
  A request is distinct from its acknowledgement and cannot interrupt an in-flight call or undo
  completed effects. A Task wholly waiting for a human uses no queue slot when no
  machine work remains; it keeps identity/source ownership without being repeatedly claimed. A cancellation
  request still in progress keeps its slot until the active call/work reaches a safe boundary. When
  continuation/confirmation is refused because the queue is full, the Task stays waiting with
  choices/summary/results retained and no authority consumed. It explains the refusal; the operator
  can explicitly retry later with normal checks. Saving a decision needs no queue slot. Worker
  unavailability has truthful task-local readiness; no global monitoring block returns.
- **Interrupted work:** after restart, continue only the remaining work that existing supported
  rules and durable evidence prove safe. If a copy/move or other mutation was sent but its outcome
  was not recorded reliably, preserve that step as uncertain for factual inspection and prevent
  replay. A timeout, expired claim or missing result does not mean the operation never happened.
  No promise of seamless automatic continuation at every interruption or new recovery flow is added.
- **History and same-version restart:** Automation records use the current durable Task flow result
  under Slice48, with concise failure/next step and server flow-state filtering. Later legal recovery
  can change that Task result without rewriting original execution times/attempts/file effects or
  counting another original run. Existing Task/Result/attempt/decision/audit/log
  identities and new-work history survive same-version reopen/restart, including pre-start failures
  and four-type continuation. Retained links resolve read-only into proved same-version Task/history
  or explain unavailability/denial; they never start work or require an old-Job mapping layer.
  Restart grants no new authority and never automatically replays an uncertain file operation.
- **Existing surfaces:** Task Center retains eight organizing views and the four-type Attention
  union; Files retains initial confirmation and the admitted Task Center detail reopens the same
  task/preparation readback. Both library
  kinds keep ordinary-operation progress/recovery locally. Automation keeps definition lifecycle,
  records/metrics; System Settings owns the three runtime fields. Scoped logs/export, API and health retain
  their capabilities through Tasks. No Job management page/API/CLI command remains. Capacity is
  bounded queued/claimed executable work, not new parallelism; immutable old configurations and
  explicit runtime overrides retain their meaning.

The supported persistence journey is fresh initialization → submit new work → same-version
reopen/restart → inspect results or safely continue. Old-task migration/import/takeover and
cross-version upgrade/rollback are excluded, as is V1 support. Failed/partial history from supported
work and existing immutable configuration readability remain required. Full boundaries and evidence
requirements live in the Contract/Architecture; no history clearing, new recovery system or arbitrary
historical Reprocess is selected.

## CURRENT — New organizing after failed/partial history (Slice47)

The accepted `V2-TASK-008–010` extension uses the ordinary Files and Automation entrances.

- **Goal/entry:** use normal ResourceLibrary Files 整理 for a failed/partial file. Definition
  due/Run once excludes a version only while its latest formal organizing outcome is failed/partial;
  later manual success removes that failure-based exclusion, with ordinary filters/conflicts still
  applied. Check each concrete file in shared admission, including selected-directory expansion.
- **Visible state:** automatic work records excluded files/reasons and free siblings truthfully.
  Files preparation/summary visibly identifies each affected file's applicable outcome and available
  target/steps/unknown effects, with bounded readable evidence and a clear reminder to
  check source/target/Storage before re-organizing. Read/refresh creates no work or Provider call.
- **Action:** user checks actual effects and uses the existing selected plan confirmation. No new
  verification page, routine extra checkbox, terminal-failure center or CLI retry command is needed.
  Existing directories and target/remnant files follow normal conflict policy; explicit overwrite
  and source-cleanup authority remain separate. A new request uses current configuration and
  reviewed live source evidence; same-Task four-type continuation retains its legitimate old pin.
- **Success:** new work records its own effects; old outcomes/Results/pins/steps/unknown evidence
  and original Automation result/time remain factual. Necessary lock/claim/fence/current handling
  changes are permitted. Same request readback does not duplicate work.
- **Failure/recovery:** a file still queued/processing without its own terminal outcome retains
  normal ownership. A failed/partial file is not blocked solely because its parent Task is running
  or an old unknown marker remains. No remote-stop proof is required. Backend handoff fences any
  superseded application owner and preserves siblings; confirmation cannot prove or stop an already sent
  remote Storage call. Explain that limitation without claiming automated verification. New conflicts,
  source/plan changes, denied authority or queue-full retain normal explicit correction/readback.

The standalone retry command was retired in Slice47. Slice 58 retired the general CLI.
The history warning and explicit confirmation remain in Web Files. Unrelated history appends do not by themselves require an extra confirmation. Source identity
is canonical Storage/path plus comparable version, not a pathname blacklist or a new FileIndex.
Only latest failed/partial outcomes cause exclusion; an earlier failure is not permanent after success.

## Readable actions and Entry

Open Entry or a V2 page/dialog → distinguish text, availability and focus → submit the permitted
action → read success or bounded failure/recovery. Shared primary/secondary/danger/link/icon actions
and directly related Entry fields stay legible in normal, hover, focus, selected, busy and disabled
states. Enabled text meets AA contrast; keyboard names/focus and duplicate-submit guards remain.
The shared light theme covers the Entry controls. Current sign-in and continuation follow Slice57.
Reconnecting does not replay a command.

## Product Experience Priority

Choose the most direct complete Web journey that preserves correctness, security and data integrity.
Automate determinable scope/capability/permission/freshness checks; interrupt for meaningful intent,
authority escalation, ambiguity, conflict, uncertain effects or irreversible/destructive scope.
Internal tokens/grants/revisions/claims/fences remain backend mechanisms, not ordinary user chores.
Day-to-day work and diagnosis use the Web and its authorized API. Service startup and host maintenance have dedicated entries.

## Product completion contract

Every capability completes **goal → entry → visible state → action → success → failure → recovery**.
API and Web share application behavior. Active is the actual immutable runtime snapshot; admitted
work retains its legitimate pin. Analysis/Preview has zero media mutation and no execution authority.
Only OrganizerExecutor mutates Storage after explicit effect permission. No silent overwrite/delete,
link fallback, unsafe path, secret leakage, successful-sibling replay or automatic uncertain replay.

Show bounded decision explanations. On failure identify item/stage, durable state, known effects,
safe repeatability and the legal next action. Retry alone is not recovery. Unknown submission outcomes
are reconciled from durable identity before another explicit attempt; reads never replay work.

## Configuration lifecycle

- **Goal/entry:** change runtime behavior through Settings/Configuration or focused business forms.
  Open `运行设置`, `常规设置`, `API 令牌` or `配置工具` from the top of `系统设置`.
  Use `外观设置` for [browser-local appearance](#web-entry-and-local-appearance).
  First setup and recovery appear when needed. Rule counts, command readiness and snapshot
  details are available under `配置工具` → `诊断`.
- **State:** production startup publishes default Active once on a fresh installation. Current Active and
  historical published revisions show exact versions, digests, references and available diagnostics.
  Only Active governs runtime. Settings synchronizes automatically, keeping edits in progress when published
  values change. Configuration drafts are retired. A configuration schema 11 or other
  previous-version store is refused before any write: keep the intact file for the version that
  created it when its data is still needed, or start this version with a new empty data directory.
- **Action:** edit typed settings or business objects and explicitly apply. The backend binds the
  exact Active baseline, validates locally and publishes atomically. Full JSON import replaces the
  entire document; it does not merge. Portable-package import keeps its own applicability checks.
  Other groups' unsaved input stays available. The three runtime fields keep their focused
  one-Save publication. See the [page guide](configuration.md#system-settings-web).
- **Success:** the validated candidate becomes runtime Active atomically; old work keeps its pin.
  Publication checks no credentials or connections and starts no media Task, scheduled occurrence,
  notification or Storage mutation. Run diagnostics separately when needed.
- **Failure/recovery:** rejection preserves prior Active and correctable input. After a full JSON
  conflict the page keeps the original JSON, reads the actual Active and offers `确认整份覆盖并发布`
  against the version just read. If the read fails, retry the read rather than publishing. A further
  change refuses the write again. A lost answer is verified from the original request without
  replay; its result and current Active are shown separately. Corrupt Active requires authorized
  full replacement.

[Configuration](configuration.md) owns exact fields, lifecycle APIs, secret references and checked
publication. Reference-safe removal preserves media, Results and historical snapshots; it cannot
silently publish unrelated unsaved changes.

## First-time setup

- **Goal/entry:** use the host-issued setup code at `/` to create the sole administrator.
  Continue in `系统设置` (`/configuration`) to see the published defaults.
- **State/action:** on a fresh database, production API startup publishes one empty business
  Active and system audit. Settings reads it; no manual initialization, mandatory media forms or
  generated Storage/type/policy defaults. Inspect/export JSON or apply a complete replacement.
- **Success:** show the empty Active and distinguish it from unavailable configuration. Populate
  business objects as needed; Save validates declared references without probing readiness.
  Browsing/transfer need not require the media pipeline.
- **Failure/recovery:** if startup publication fails, fix the reported cause and restart. Broken prior
  Active uses explicit full replacement, not automatic first setup. Return to the allowlisted
  originating page and refetch.

JSON defaults to actual Active, never a historical substitute. Portable exports retain safe
environment references and supported managed fields, excluding database/principal/token deployment
authority and unsafe URL credentials. Advanced edits are backend schema/field-allowlisted; restart-
only settings are never presented as already consumed.

Fresh Compose needs no media mount. Local roots must be explicit paths visible to the running
container/UID/GID; host `/`, Docker socket and arbitrary unmapped paths are unsupported. Correct a
missing/denied root by fixing the mount/ownership or configured path, then retry the bounded
read/check.

## Storage management and root recovery

- **Goal/entry:** inspect or maintain configured locations through `存储管理` (`/storage`).
- **State/action:** `查看` opens a card with `基本信息` and `引用情况`: real provider, identity,
  root, enabled/read-only/readiness, declared capabilities and library references. A successful
  initial read opens the complete card without a loading card. Fresh detail for the selected
  Storage admits at most one bounded read-only check per View when it is enabled, the account has
  check permission and Active still matches the list. The check and any follow-up read do not
  display progress or shift the configuration and references. No secrets/private host paths or
  mutation-based probes.
- **More menu:** `复制` uses the Add Storage card's four steps, prefills the source settings, and
  suggests an editable unused ID. A copy saves as disabled; use its own `更多 → 启用` when ready.
  Enable, Disable and Remove show a compact centered confirmation card with the selected identity
  and impact. Long paths and library references wrap; if the body needs more room, it scrolls
  vertically without moving the action buttons. The full card opens after its facts have been read.
  While the command or a follow-up read is pending, the card and its buttons stay unchanged without
  progress text or spinners. Cancel does not write. Enabled library references
  block Disable; any library reference blocks Remove. A reference block opens only the reference
  card, with the relevant libraries and what to change, not a second confirmation. A blocked
  Disable lists enabled libraries only; a blocked Remove also lists disabled libraries.
  Enable does not apply the Disable reference check. Remove changes configuration only, never
  physical files. Save and Enable validate local configuration; use `查看` to check the
  connection and credential readiness separately.
- **Browse:** the table browses the complete Active set through the bounded `继续显示更多` /
  `返回第一页` paging. There is no provider count summary above it, no type filter, no pressed
  control or keyboard stop, and no `全部类型` entry. `继续显示更多` appears only when the page
  has a further page; `返回第一页` appears whenever the shown page is not the first one, so a
  Storage reached on the last page is never a one-way trip, including a last page emptied by its
  own removals. Add guidance appears only when the whole configuration has no Storage. When a page
  change keeps earlier rows visible during loading, the page labels them as not yet updated. The new
  response supplies that page's rows, paging controls or the genuine empty state. The Web surface
  never sends the API-only `family` or `q` parameters; the provider type field remains in the
  Add/Edit/Copy forms and the table's type column.
- **Success:** the root check records evidence without a success panel. Confirmed Add, Edit, Copy,
  Enable, Disable and Remove return to the same page with a green-check message in the upper right;
  an edited or added disabled Storage says it is currently disabled. The message disappears after
  about four seconds without moving the list or taking focus. The list itself is refreshed from the
  published successor only: no row is inserted optimistically, and a fast reread shows no waiting
  line. Confirmed Edit and Copy let the card and backdrop finish fading before highlighting the
  changed row; with reduced motion the card closes immediately. The highlight plays once and
  only if the published successor puts the row in the table, so a slow reread can still highlight
  it after the short message has gone. Successful Enable, Disable and Remove also let the
  confirmation card and backdrop finish fading before closing, without delaying the success message.
  Confirmed Disable and Remove reread the list in parallel but keep it still during the fade.
  Once the card is gone and the readback confirms the change, the disabled status appears or
  the rows following the removed row move into place once. Reduced motion updates without a fade
  or slide.
- **List readback:** a slow Add/Edit/Copy reread states at a stable position that the list is
  updating. Enable, Disable and Remove reread the same page without a progress message. If the
  reread is temporarily unavailable, the same account and page keep their last list explicitly
  marked as not current and only that page read can be retried; the confirmed write is never
  resent. The page's paging block stays in place, so waiting, failed and recovered rereads never
  move the table; `继续显示更多` waits for that page to be read again, while the cursor-decided
  `返回第一页` stays usable. A rejected result is never presented as a refreshed confirmation, and
  authentication, permission, a genuine empty Active and an unusable Active snapshot keep their own
  authoritative states.
- **Save feedback:** a rejected or unconfirmed Add/Edit/Copy Save is shown as one Chinese reason
  and next step floating over the same card, so the confirmation summary, the step rail and the
  footer keep their positions. The in-flight primary action keeps its own text, width and readable
  state and only refuses a second submission. During Edit and Copy the background controls keep
  their appearance and remain inactive. Only allowlisted backend categories map to authored
  reasons; unknown categories fall back to a bounded Chinese sentence. Closing an ordinary notice
  keeps the input and does not unlock Save; a pending readback entry stays reachable.
- **Detail failure/recovery:** explain actual failures in a Chinese floating notice without moving
  the facts when already loaded. The failed first read has a retry action; keep its explanation
  visible while retrying. For a known, retry-safe check
  failure, correct the service or mount, path, permissions or credentials as indicated, then reopen
  View. Reopening while a check is in flight shares that attempt. For a lost or unsafe result,
  reopen to read newer evidence for the same Storage and Active without another POST; old, absent
  or unreadable evidence cannot settle it. If Active changed or the item was removed, close the
  card and let the inventory update before selecting a current item. If Active is
  missing or unusable, resolve configuration readiness in System Settings. Configuration
  validation, permission or reference refusals preserve prior Active. Worker waiting leads to
  readiness diagnosis, not request resubmission.
- **More-menu recovery:** a Chinese problem notice floats over the confirmation card without
  replacing its facts or moving its buttons. After a stale rejection, reread the current object
  and Active; reconfirm only if the intended change is still needed. A lost Enable or Disable
  response keeps its existing notice and readback entry without repeating the write.
  After a lost Remove response, the system automatically checks the exact target against the same
  current Active. It keeps the card and background steady without showing a progress message,
  then starts closing the card no later than two seconds after the response becomes uncertain.
  If the current configuration no longer contains the target, the card closes and the upper-right
  message reports that observed state. If the check cannot settle the result, the card also closes,
  but the only indication is `移除待确认` beside that row's existing state in the same column.
  No row is added for a target no longer listed. Closing the card does not cancel the check; if it
  confirms removal later, the list updates and the upper-right message appears once. If the read times out,
  reconnecting or successfully rereading the list triggers another read-only check. Neither path
  resends Remove. The list updates after the card and backdrop close. If the list readback fails
  after confirmed success, the upper-right message keeps its normal lifetime while the page
  is marked as not updated; retry only the list read.

OpenList `rootPath` may be empty or `/`: display `提供商根目录` and preserve the exact provider-valid
value through Save, inventory, detail and Edit. Other providers retain their own rules. A failed
list read after Save is a read/presentation failure, not proof of rollback: verify durable state,
never automatically Add again, reset the database or move media. Existing saved values remain readable.

[Storage View acceptance](https://github.com/kentinya/mediaflow/blob/3874cf5193cf5c979e9887a97c5cbb209594b7de/TASK.md) ·
[Storage lifecycle and feedback acceptance](https://github.com/kentinya/mediaflow/blob/6219f892ec78ff40f749c093ef32e5a284ffa985/TASK.md) ·
[Storage feedback and list stability acceptance](https://github.com/kentinya/mediaflow/blob/9c6d283d04060f6f6f132cf1a7f8144d0328bc60/TASK.md)

## Recognition and rules

- **Goal/entry:** manage the RecognitionRule→RecognitionType→four-policy graph at `/rules`,
  or inspect recognition/metadata decisions from an explicit test, Preview or Task recovery.
- **State:** actual Active, object identity/enabled state/references/readiness and separate unsaved
  candidate. Overview, bindings, types, rules and Metadata/Naming/Classification/Organize inventories
  open full-width without a selected form. Add/Copy/Edit opens a centered card over its inventory;
  the existing Edit address retains exact object identity and refresh/authentication recovery.
- **Presentation:** the workspace content header contains one `整理规则` title and a short
  description, following the Task Center header hierarchy; there is no routine `刷新` control. The
  shared topbar keeps the account control. The seven category cards (Overview plus six families;
  type bindings are merged into Overview) and seven inventory layouts retain their design.
  Overview shows the real total/enabled counts under `数量概况` above the complete type-binding
  inventory with its name/ID/summary search, state filter and Add/Copy/Edit; it has no separate
  relationship, gap or complete-check block and no duplicate overview title. The seven lists use
  aligned reference columns and keep name/ID together in one complete, copyable identity cell with
  searchable short Chinese summaries. Each family keeps one local search; the enableable
  families keep their state filter, while OrganizePolicy has no enable state and filters by search
  only.
- **Action:** typed lifecycle/reference impact, the applicable exact object test or policy preview and
  one `保存`. Search/filter/navigation and the automatic reread are read-only and create no Provider
  call or work. Entry, a successful publication and an Active change observed while the page is
  visible reread the same exact Active and retain the current family, keyword, applicable state
  filter, scroll and unsaved input; changing family clears the keyword. A failed background reread labels the old
  snapshot as not current and offers a bounded recovery. Forms retain correctable tab-scoped input,
  not credentials or publication authority.
- **Disable from a list:** choose `停用` on an enabled row in the type-binding inventory or the
  Recognition Type, Recognition Rule, Metadata, Naming, or Classification list. The centered card
  identifies the object by name and ID. Cancelling returns focus to the row. `确认停用` submits the
  change, then the list rereads the published state with the same search and filter. If the filter
  hides the disabled row, focus moves to search. A reference refusal gives the published state and
  available edit links. For a recognition rule that uses the target type, edit the rule and select
  another enabled output type. If the publication result is unknown, choose
  `读取当前清单核对结果` to read the current state. That action remains available when the same
  Disable card is reopened from its row on the current list.
- **Success:** the locally validated successor becomes Active for every consumer. Real rule
  priority/score/ambiguity/stop-on-match remains authoritative; one enabled binding per type. C keeps
  C under A Naming/Classification/Organize reuse. Save starts no work or execution authority.
- **Failure/recovery:** show incompatible condition/operator, unsafe regex/template/path, duplicate
  binding, missing/disabled reference or denied/stale/invalid response on the affected object.
  Preserve input and Active; refresh stale authority and correct the fields or references. Provider
  failures belong to separate diagnostic results and do not block Save. An unknown Save needs
  state verification before another submission.
  Authentication/read failures use the shared boundary without presenting stale data as refreshed
  or resubmitting commands. No Active remains distinct from an empty Active graph and offers Settings
  recovery with the originating family preserved. The normal workspace omits the sequence/Settings
  utility row; Settings retains version/digest diagnostics and ordinary sidebar access.

The current written Rules requirements define hierarchy/style; obsolete images remain only in Git
and no longer define design or acceptance. Real names, counts and conditions come from actual configuration.
TMDB remains the configured Provider abstraction; no implicit fallback or V1 Provider switching.
The Metadata editor offers only query type: Movie, TV, Auto or None. Save omits the legacy policy
`mediaType`; old values are ignored, with a missing query type read as Auto. Auto permits movie and
TV candidates, whose own types still determine detail lookup, naming and classification.
Production identity selection explains parser/rule/policy/candidate score; unrecognized/ambiguous/
below-threshold/credential/timeout/malformed evidence cannot fabricate an identity.

### Object-scoped tests and complete-flow checks

`单项测试` carries the applicable current-object checks. RecognitionType's former single-test
position is the sole Web `完整策略检查` entry: it runs real recognition competition, policy binding and
planning against the published exact Active, states that unsaved form content is not included and
needs a separate explicit online Metadata action. Local success does not imply production competition,
whole-flow readiness, publication or execution permission. Save still validates its whole successor.

| Edited object | Test/settings and visible outcome |
|---|---|
| RecognitionType | The single-test position opens only the published exact-Active complete-strategy check with real competition/binding/planning; the unsaved type candidate is not substituted. Never force a type or resolve unrelated policies. |
| RecognitionRule | Parse the submitted synthetic path and show bounded condition/group expected/actual/truth for this rule alone. Missing downstream bindings cannot turn a real local match into failure. Exact context stays visible; library selection never silently prepends a root. |
| Binding | Settings only: type, uniqueness and four references are validated by Save; no separate object test. |
| Metadata | Two independent diagnostics: one fresh bounded connectivity probe separates missing configuration/authentication/timeout/rate limiting; a title plus optional year query applies the policy's query type/language/region/matching rules and separates found, no result, candidates needing confirmation and technical failure. Results are separate, stale-aware and never auto-run. |
| Naming | Typed identity/episode/tag sample renders the actual Movie/TV template family without other policies; the editable template highlights supported placeholders in place. |
| Classification | Test its rules and MediaLibrary/safe path without Naming or Storage probes. |
| Organize | Settings only: explain own effects, permissions and capabilities in the form; destination/conflict/execution readiness stays `未检查` until contextual complete-strategy analysis; no separate object test. |

Non-match/not-applicable/disabled are honest outcomes. Show only applicable fields and named input/
reference corrections, never raw PolicyResolutionError. Offline local tests call no Provider or media
Storage and create no executable work. Evidence binds non-Active candidate/purpose/sample/context and
goes stale after relevant edits. Full-flow analysis retains real competition/policy resolution and
planning, labels synthetic identity, exposes missing stages and uses bounded read-only destination
checks; explicit live Metadata is separate.

### Naming and classification destination

Inspect policy IDs, rendered names/directory, MediaLibrary/path, operation/capability/conflict and
destructive effects before authorizing media work. Unsafe/missing/stale policy or destination fails
the affected action; correct the named reference and rerun the exact preview. No silent fallback.

New Classification rules use MediaLibrary plus safe `path`: root + path + Naming directory/filename,
without a library name/ID prefix. Labelled legacy `library/path` preserves old semantics until explicit
checked conversion with destination-impact acknowledgement. Preserve path; do not silently add a
legacy label. Old snapshots/Previews/Tasks/grants retain their original meaning; failed conversion
keeps prior Active and correctable input.

## CURRENT — Organizing rules dialogs and readability (Slice54 PASS / CLOSED)

[Slice54](https://github.com/kentinya/mediaflow/blob/05b51268f60f8cc932f6c71d9cfa1efac1227b3e/SLICE.md#a-final-review--pass--closed) passed independent A Final Review on 2026-11-11; V2-RULES-010–012
and the following complete journey are CURRENT. The user-authorized standalone presentation
correction PATCH-20261130-1 updates the current overview/list placement, automatic reread,
Metadata diagnostics, naming highlighting, classification internal editing and the
complete-strategy-check entry; Slice54 acceptance history and all publication, local-analysis and
safety semantics remain.

- **Goal/entry:** from any of the seven Rules inventories, explicitly Add (including empty state),
  Copy or Edit. Entering a category never opens a form or submits work. A saved edit URL, refresh,
  browser Back/Forward and normal reauthentication still identify the exact family/object.
- **Visible state:** one centered card over the originating inventory, coordinated with Automation
  and file-page library cards. Direct edit entry uses the matching-family list as background and
  default close destination. Title uses action/category/readable name; exact edit ID stays available
  and immutable. Preserve list filters/scroll/width. Permission/object loading, refusal, missing
  object and read failure stay stable and distinct; stale cached authority cannot enable Save,
  and late reads cannot populate a different object's form. Overview shows the real Active counts
  and enabled summary under one `数量概况` heading, without a duplicate overview title or
  explanation, above the complete type-binding inventory with its name/ID/summary search, state
  filter and Add/Copy/Edit; the old type-binding address opens that same merged overview, the top
  navigation keeps seven entries (Overview plus six families), and all seven lists use aligned
  reference columns with name/ID together in one complete, copyable identity cell and searchable
  short Chinese summaries. There is no routine refresh control: entry, a successful
  publication and an Active change observed while visible reread the same exact Active, preserving
  the open form, filters and scroll; a failed background reread labels the old snapshot as not
  current and offers a bounded reread. Late old responses cannot replace a newer read.
- **Settings/action:** types stay compact. A new recognition rule opens with an empty AND group.
  Add the first condition or explicitly choose `始终匹配` before saving. Recognition rules connect
  conditions to the output type. The compact binding card shows one type and four downstream
  policies. The six families with an enable state share a compact switch. Metadata separates query/locale,
  matching and request limits. Naming separates movie/TV templates, centralizes variable help,
  supports long templates and highlights supported placeholders inside the editable template by
  field group while preserving native selection, IME, multiline and raw saved values. Classification
  separates the internal list from one inline rule editor that expands next to the chosen row with
  explicit cancel/apply; its Add-rule button opens a smaller sub-dialog whose editable candidate
  starts blank or from the eight templates and offers Add/Add and continue, updating only the outer
  draft until the outer Save. The sub-dialog stays visibly inside the outer card on narrow and short
  viewports, keeps its fixed footer and measured body scroll, and remains usable with reduced motion.
  Media type is one movie/TV
  multi-select compatible with `mediaType`, `mediaTypes` and the existing `mediaType` precedence;
  genre, country, language, custom keyword and numeric conditions remain editable and coloured, and
  ordering/priority/matching/stop/carry-over semantics are the existing domain ones. The target uses
  the existing read-only directory browse within the selected MediaLibrary, starting at its root
  but confirming only an existing in-library relative directory, or a validated manual relative
  directory; a missing or invalid current path can continue from the root without changing the
  unconfirmed draft, confirming preserves the exact API-returned path components (including
  boundary whitespace, visibly marked when siblings would otherwise look identical), switching
  libraries isolates pending directory reads and revalidates the path, cancel
  keeps the prior target, and no browse, cancel or rule save creates a directory or media file. Organize groups operation/conflict, attachments, duplicate detection and
  rollback/cleanup, explains units and destructive effects without promising universal rollback.
  Existing fields, hidden values and explicit legacy destination conversion remain available; no
  domain defaults or new semantics.
- **Local test:** settings and test have distinct card areas/views with one fixed tab size
  preserved across selection and content (设置/完整流程检查 for RecognitionType, 设置/单项测试
  elsewhere), preserving form/sample/result state on switching. Entering the RecognitionType
  complete check performs only a read-only Active/authority read; the complete-flow command and any
  online Metadata call remain separate explicit actions. Recognition Rules, Naming and
  Classification keep their exact-candidate local tests; Binding and Organize are settings-only.
  Metadata presents 测试连通性 and 查询指定媒体 as two independent side-by-side cards;
  connectivity makes one fresh bounded single-page Provider probe without automatic retry and
  separates missing configuration, authentication, timeout and rate limiting; 查询指定媒体 takes
  a title and optional year, applies the effective year to Provider lookup and candidate scoring
  through the policy's query type, language, region and matching rules, and separates found, no
  result, candidates needing confirmation and technical failure. Each result has its own area, remains bound to its
  submitted title/year/policy, relevant settings or sample changes mark it stale, and a late reply
  for one diagnostic never overwrites the other. Only explicit action
  submits; opening or switching a card calls no Provider. Offline local tests call no Provider or
  media Storage. Default output leads with conclusion, actual rendered name/destination or
  condition/reference/effect evidence, failure and corrective next action. Technical
  family/revision/version, raw categories/call counts and full JSON remain available in diagnostics.
  Relevant edits invalidate evidence; late results cannot overwrite a newer subject/sample as
  current. Repeating the main check or using 用当前输入重新运行此项 replaces the one current result in
  place; result groups do not accumulate below earlier runs.
- **Complete strategy check:** RecognitionType's former single-test position is the sole Web entry.
  It runs real recognition competition, type binding and planning against the published exact
  Active, explains that unsaved form content is not included and needs a separate explicit online
  Metadata action. Overview no longer carries relationship/gap/complete-check blocks. All
  Add/Copy/Edit surfaces remove legacy complete-chain regions/buttons. Local success never proves
  whole-flow readiness, publication or execution authority. Save still validates the whole successor.
- **Success/return:** one Save checks and atomically publishes the exact successor, updates/readbacks
  the inventory and returns there with a truthful result. A read failure after known publication
  does not undo the command or make it safe to repeat. Safe close restores family/filter/scroll/focus;
  closing never executes media work.
- **Failure/recovery:** field/reference/permission/stale-publication failures retain old Active and
  correctable input with named correction or explicit authority refresh. Unknown Save explains
  publication may have happened, keeps verification available and never automatically resends;
  close/reopen or switching objects cannot fabricate failure or lose the need to verify before
  repeating it. In-flight submission blocks duplicate Save and unsafe exits. Unsaved close, Escape
  and route/back navigation offer Continue editing/Discard; repeated close is not explicit discard.
  Existing tab-scoped input restoration after refresh/reauthentication remains, without persisting
  credentials or presenting unsaved input as published. A failed automatic reread keeps the last
  snapshot only as explicitly old evidence, never as the current Active.
- **Visual/accessible completion:** coordinated entry/exit, stable loading-to-ready geometry,
  pinned title/close/footer, internal long-content scrolling, background lock/gutter compensation,
  inert background, Tab trapping and focus return. Desktop, 390px and short windows must support
  nested conditions, multiple classification rows, long templates/paths and failures without page
  horizontal overflow or unreachable actions. Reduced-motion works; reads/interaction do not wait
  for artificial animation, and modal changes do not replay whole-page transitions.

All seven families and all three modes, direct links, success, invalid input, conflict, known
failure, unknown publication and recovery are required. Inventory/Overview wholesale redesign,
other-page business changes, backend/API retirement, new domains, batch authoring/version rollback
and deployment are deferred. C→A identity, exact publication, audit/redaction and non-replay remain.

## Real Storage Files

- **Goal/entry:** browse physical sources at `文件` (`/resourcelib/files`) or a
  ResourceLibrary link; MediaLibrary has the separate destination journey below.
- **State:** enabled ResourceLibrary cards, exact relative root/breadcrumb, bounded deterministic live
  entries/list/grid, paging, selection and meaningful capability/error state. No FileIndex membership,
  FileID/occurrence/fingerprint authority, recognition-result or organize-status feedback.
- **Action:** navigate/refresh/select a bounded file/folder scope, use ordinary maintenance or explicitly
  submit organization into its durable task. Viewing is a bounded read, never recursive discovery,
  Provider lookup or work.
- **Success:** exact names/paths survive normalization, hover/focus, breadcrumbs and long-name toolbar
  reflow. Boundary whitespace is visibly/assistively distinguished; shortening never changes identity.
  Refresh reconciles live entries/selection and removes vanished entries without losing a
  still-valid selected library/path.
- **Failure/recovery:** explain missing/denied root, timeout/provider, invalid/stale cursor/path,
  capability/conflict or escape. Correct binding/path or retry the bounded read; absent paths never
  trigger alternate trimmed-path guesses. Preserve read-failure state when the current directory vanished.

Library cards show icon/name/selection/menu, no Storage/root/count/capacity. Selected context shows
enabled state and exact configured path only, not a repeated name. Disabled libraries are hidden
truthfully with an existing Web re-enable path. The current written composition and responsive/
keyboard states are in [Files specification](file-page-visual-spec.md) and
[MediaLibrary specification](media-library-page-visual-spec.md).

OpenList browsing and native Move／Rename checks use directory attributes. The verified result
records the target's actual attributes and, for Move, the source's disappearance. NFO parsing,
Hash checks and streamed transfers read content according to the selected operation.

### Browse feedback, selection and table controls

Both library pages show light hover/pressed feedback, a clear keyboard focus and persistent selected
states for files/folders in list and grid. A checkbox selects the exact path without opening a folder;
Space toggles a focused checkbox. List/grid changes preserve the same selection and count, with
select-all/clear for the loaded page. Directory/page/library changes keep the existing selection
lifecycle. Folder clicks still open that folder; ordinary file clicks add no new operation.

Name/size headers sort only the loaded current page. A compact toolbar status reads
`当前页排序：…` (the initial state is `默认顺序`), and its `显示设置` menu offers `恢复默认顺序`;
list and grid share that order, and sorting neither fetches more pages nor changes command targets.
Four data-column handles support dragging and left/right keys; the same menu offers
`恢复默认列宽` in list view, and double-click also resets the widths. Order and width recovery are
disabled at their own default and reset independently; the inactive sort direction appears on
hover/focus while an active column keeps its direction visible. The visible boundary matches the
chosen width, with horizontal overflow inside the table scroller. Sort and widths survive directory
changes, paging, refresh and read-failure retry within that page session; full page reload restores
defaults. Reduced-motion keeps immediate feedback. The Files fixed blue browse explanation is
removed; meaningful errors/results remain.

For example: open a library → sort the current page by name → narrow the name column → select a file
→ switch to grid to see the same selected item → return to list and open a folder. The folder loads
with the same sort/width settings; if reading fails, use the existing bounded-read recovery above.
These controls do not start work, publish configuration or mutate media. The accepted correction and
actual desktop/narrow/short-window validation are linked from the [documentation guide](README.md).

### Common file maintenance

Use toolbar/selection bar or an accessible entry context menu to create folder/text, rename one
entry, Copy/Move/Delete or edit allowlisted bounded text. Folders open on left click; no inline Open
button. No browser Upload/Download, arbitrary binary/media editing, host paths, root delete or
unbounded recursion. These commands do not run media recognition/metadata/naming/planning/Preview or
require raw execution tokens; backend confinement, capabilities, authority and audit still apply.

Show exact source/destination/library kind, operation, current evidence, bounded impact, per-item
progress/conflict/partial effects and explicit Delete/Replace/Save intent. Transfer byte totals are
impact/progress, not an admission ceiling; selection/entry/depth/path/manifest/control projections
remain bounded. Cross-Storage Move explicitly Copy→digest-verify→Delete-source; failed verification
preserves source. Same-Storage requires advertised native capability and no silent fallback.

Rename/Delete use kind/library/Storage/root/pin/path/type/size/mtime evidence without reading media
bytes; provider fingerprints are optional but remain binding once observed. Text Edit binds its own
loaded-content digest. External replacement/check-to-write windows remain provider observation
limits. Delete asks once after current bounded scope/impact. Long/batch commands persist independent
Task/results and cooperative controls; unknown admission is read back by exact request. Correct a
name/destination, refresh/reopen changed input or explicitly continue only known-safe remaining work.
Uncertain effects are investigated; result persistence or display failure never replays a mutation.

“当前页面操作状态” sits immediately left of 添加资源库 / 添加媒体库 with the same button style.
It opens a centered modal for that library kind/source's multiple ordinary operations, progress,
independent item results and existing backend-permitted controls/recovery. Close/reload/reconnect/
service restart can reopen durable work; browser memory or one overwritable hint is not the only
index. Hints remain principal-isolated and non-authoritative. Missing/removed/pin-restricted history
explains its restriction instead of rebinding to current Active. Empty/loading/read-error states and
keyboard dismissal stay usable; closing neither cancels nor replays. Unknown effects stay inspection-
only, success refreshes live Storage without discarding unaffected selection/siblings, and no global
ordinary-operation center or new retry/undo authority is introduced.

### Library Add/Edit/removal

Add ResourceLibrary from `+ 添加资源库`; edit either library kind through its selected-card menu.
The three-step centered card is `基本信息 → 存储位置 → 确认`, opened only by explicit intent. Edit loads exact
Active, keeps ID read-only and allows name/enabled/Storage/kind-relative root while preserving hidden
configuration. One Save/`保存并激活` validates structure and references locally and publishes
atomically; no ordinary Draft/Validate/Activate ceremony.

Success makes an enabled library selectable. A MediaLibrary Storage/root change reads the new
root; if it is unreadable, fix access and use `刷新` to retry only the read. A name-only edit preserves
a valid directory. Disabled results remain labelled/recoverable. Configuration changes never create,
move, migrate or delete physical contents. Reference-protected removal differs from Delete of
interior entries. Invalid/duplicate/stale input or failed publication preserves prior Active and
correctable fields; refresh stale authority and verify unknown outcomes before another submission.

## CURRENT — MediaLibrary files and separate ResourceLibrary navigation

- **Goal/entry:** maintain destination files at `媒体库` (`/medialib/files`). Old `/library`
  and `/library/files` provide explicit recovery links without automatic work or redirect.
- **State/action:** the shared cards/exact breadcrumbs/list-grid/selection/paging, without a page-local directory tree, ordinary
  maintenance and Add/Edit/removal above. No library-card statistics/placeholders/thumbnails or
  thumbnail collection. Per-file size, selected count/known size and bounded impact remain visible.
- **Success:** live entries are independent of prior organization/index membership, and enabled Save
  publishes actual Active. Copy/Move uses MediaLibrary endpoints for both sides on same/across Storage;
  equal IDs never exchange ResourceLibrary/MediaLibrary scope or evidence.
- **Failure/recovery:** missing Active/library, unavailable root, denied/unsupported action, conflict,
  stale input, partial or unknown effect stays per-item. Use Web configuration/re-enable, choose another
  library/root, refresh/revalidate or inspect durable Task/results. No replay on refresh/reconnect.

No MediaLibrary Organize/Scan/Preview, general cross-kind direct transfer, browser Upload/Download or
arbitrary media edit. Source Files retains its separate organization and return context.

## CURRENT — Live lists without FileIndex

ResourceLibrary Files and MediaLibrary share the same bounded live Storage browse through
`GET /api/resource-libraries/{id}/files` and `GET /api/media-libraries/{id}/files`. Select exactly one library kind/ID and relative directory; preserve exact names,
kind-bound pagination and unknown totals. Missing Active/library, confinement, stale cursor,
permission and Storage failures explain the next safe read/configuration action, never an empty
index fallback. Listing creates no catalog/observation/work/result/authority or Provider/Hash/media
effects and does not initialize or upgrade a database.

FileIndex products, global catalogs, repositories, schema and sync/reprocess/repair dependencies
are removed. Old indexed inputs provide library-browse/Task Center guidance without a compatibility
engine. Explicit organizing/maintenance/recovery retains work-scoped source evidence, plans, pins,
results and audit; no existing runtime data or media is cleared.

## Manual organize

- **Goal/entry:** explicitly organize selected live ResourceLibrary files or bounded folders from
  Files only. Task Center continues existing admitted work. MediaLibrary is not a source, and
  indexed paths provide no admission.
- **State/action:** exact source identities, durable intent, allowed recognition/metadata/classification
  choices, zero-mutation plan/attachments/conflicts/capabilities/effects and selected items. The
  Files command admits its durable pinned task before business readiness; rule/metadata/target/
  conflict resolution then happens inside that work. Review
  the plan and separately confirm exact execution plus any permitted overwrite/source cleanup.
- **Success:** server-held short-lived single-use authority binds authenticated principal, immutable
  plan/configuration/item subset/effect scope; atomic execution admission consumes it inside the
  already admitted organizing work.
  Worker rechecks reviewed Storage/path/fingerprint directly and OrganizerExecutor executes only that
  scope. No CLI issuance, raw token transfer or FileIndex re-resolution for normal V2 work.
- **Failure/recovery:** source/plan change, stale permission/pin, conflict, capability or pre-mutation/
  partial/unknown effect explains durable state per item. Re-analyze the legal scope and obtain fresh
  intent when necessary; completed/ignored/uncertain siblings are not re-executed.

Task Center offers `继续整理` only while the linked Files work remains continuable. A healthy
unconfirmed summary stays reachable from Running/All after leaving, reload or re-authentication.
Ended work has no 文件整理准备 section, ending notice, `查看只读摘要` or `从文件页重新发起`
entry. The operator reads actual flow, independent file results and inline evidence in the same
Task detail above its preserved list; new organizing still starts from ResourceLibrary Files.
An old in-place continuation address for ended work opens the same Task detail and removes the
organizer marker. An old Files preparation address can point to the linked Task results. The
current Files card still reports its own preparation outcome, including cancellation and limits.

The top-level `继续整理` action requires an exact backend-continuable preparation and ordinary
batch confirmation. Four-type recovery confirms its new plan inside the same file evidence instead.
The action opens the shared organizer above the same Task Center list/detail, retaining the original
position and keeping focus and Escape with the topmost card. If a background detail read fails after
opening, the same card retains drafts and the original submission for `重新读取任务`. No association or
eligibility means no entry or guessed work. See the [Task Center specification](task-center-page-spec.md#手动受理与确认).

A failed file can be selected again in Files without cancelling a failed Task or clearing records.
For A failed and B/C still waiting in a legitimate flow, A is read-only and unselectable in the old
summary; B/C keep their original selected confirmation. A's new work uses current configuration,
complete analysis and a new explicitly confirmed summary. If the entire flow has ended, none of its
old items can execute from that summary. Old results and completed/uncertain effects remain under
the [source-history journey](#current--new-organizing-after-failedpartial-history-slice47).

Each new organizing request identifies its live source again under its pinned query type, without
automatically copying a historical Provider ID/type into the new choice. Analysis reads current
local NFO evidence and uses the configured Provider cache. A new ambiguity requires a choice for
that request.

If the matching `.nfo` for `无耻之徒.2011.S01E01.mkv` has `<title>试播集</title>`, MediaFlow
uses `<showtitle>` for the series search when it has a value. Otherwise it uses the series name
parsed from the filename or directory, `无耻之徒` in this example. After matching the series,
MediaFlow verifies S01E01 against the Provider’s episode list. See the
[NFO rules in the processing pipeline](architecture.md#processing-pipeline).

For a file such as `黑袍纠察队.2024.S04E01.mkv`, automatic title search checks which work contains
the requested season and episode, including works that premiered before 2024. When a season is
unavailable or a requested episode is missing, the affected file can return to **修正作品搜索** with
the mismatch reason. Open the file in the organize dialog or under **任务中心 → 需要处理 → 元数据**.
Both entries show the same file's current search inputs. Choose a work that contains the required
episodes, save and re-analyze, then review the new summary before confirming. Provider connectivity,
authentication and rate-limit failures keep their technical failure reasons.

In the per-file organizer, select an existing source-grounded candidate (title/year, movie or TV,
Provider/ID), then use 保存并重新分析 to save that file's legal choice and request its new exact
summary. This is the only save/analyse action for a per-file decision. With no candidate selected,
analysis follows normal identification. Refresh reads back the saved choice; saving invalidates an
earlier summary and performs no media mutation. If the decision is already saved but the analysis was
explicitly refused (for example a full shared queue), the same action remains beside the saved fact and
requests only that zero-mutation analysis; it does not save the decision again or ask for the candidate
again. An accepted analysis keeps the same place in a waiting state, including the native same-Task
path whose checkpoint may still expose the old retry permission; no second analysis button or
duplicate request appears. Refresh/reopen reads the exact Task's bounded scheduling projection (or
a Files Task's linked discovery); the overall flow reading running while human-waiting is not
admission. An unknown response stays protected until that same durable state is read; a read that
proves admission keeps waiting, and only a proved non-admission re-enables the same action. The
current Task's Metadata confirmation/correction continues using its saved candidate and type
on the same legitimate pin: re-analysis reads the correct detail interface, then the summary uses the
persisted identity without another Provider lookup or repeating the same confirmation. Invalid/stale
choices or Provider failure retain the saved state and show the reason and existing correction/read
action; execution still requires its own exact-summary confirmation.
[Configuration](configuration.md#metadata-query-type-and-saved-identity) distinguishes query policy,
result type and the saved choice.

For a Metadata correction in either the Files dialog or Task Center recovery, edit the title,
movie/TV type and year, then explicitly search with those current inputs. Clearing the year removes
the year restriction; changing a condition clears the earlier candidates and selection. An invalid
year shows the 1870–2100 integer range and the option to clear it, keeps the input, and allows a
corrected search in the same card. Search saves no decision. Select a candidate or keep the query,
then explicitly save and re-analyze; review the exact summary before confirming execution.

V1's explicit one-shot token remains an administration/API-automation/support mechanism, never a
replacement for the normal V2 journey. Source preparation cannot accept browser-provided raw Storage
paths, fingerprints, occurrences or IDs as execution authority. In-context summary/confirmation
belongs to the admitted task and its exact preparation; no independent Preview product remains.
Files starts the bounded task/preparation and keeps exact unknown-request reconciliation after close/
reload/reconnect; an eligible `继续整理` in the admitted Task Center task detail reopens that same
preparation/summary in place above the task center background, without the former center discovery
list or guessed request/library. The retired generic new URL is an ordinary not-found; Files remains
the only new-work entry. The canonical prepared-work address keeps its legitimate exact context.
Browsing/separate analysis creates no organizing task or execute intent; admission/decision Save
does not authorize media effects. Four business blockers stay native to the admitted task.

### CURRENT — Bounded folder organization with safe discovery restart

Explicit Files-originated discovery inside the admitted task shows pinned scope, progress/exclusions,
real stability waiting and read errors before freezing sources for exact planning/confirmation.
At most 100 selected scopes and 100 primaries; confinement, pinned depth/budgets and real stability
apply to direct and walked files. Direct file business checks are same-source unfinished work and
explicit extension exclusion; a merely unlisted suffix or automatic include/rule miss cannot veto it.
Selected folders retain configured primary-media extensions, defaulting to video, and existing
attachment settings: pictures/subtitles/NFO are not standalone primaries/problems, artwork-off does
not promote them, other-same-stem remains effective, and unassociated files stay at source.
The folder task exists before traversal; concrete discovered sources are atomically reserved at
item admission across manual/Automation/continuation work. Equal names are not source identity,
eligible siblings remain independent and a finished history row is not a perpetual entry lock.
Matching enabled trailers attach to the retained main even in explicit mixed selection. Exact legal
long names survive handoff; first stat/old mtime/lost observation is not a stable-size interval.
Ordinary colons in supported Storage filenames and directory names remain exact through browsing,
single-file/folder/mixed admission, planning and confirmed execution. They are not URI or drive
prefixes; existing root, relative-path and selection limits still apply.

Cancellation is cooperative; Pause/resume-from-pause is retired. If safe unfrozen continuation cannot be proved, retain
stage/findings/zero media effects, settle/fence the old attempt and offer visibly distinct explicit
new discovery. No automatic restart on read. Unknown admission recovers the proved original request
or stays unresolved with native inspection, never another root/pin or a guessed newer attempt.

Read errors preserve unaffected findings for an explicitly reviewed known subset. Material bounds
cannot expose an executable first-N prefix. Repeated/concurrent Freeze converges on one linked intent.
Seamless continuation across every old duplicate, activation/crash/control combination remains
explicitly deferred; exact pins, source checks, independent results and non-replay are mandatory.
Discovery controls/progress/readiness and return-to-Files remain in the exact admitted task/
preparation context, with no global discovery block.

<a name="current--manual-organize-dialog-slice53-pass--closed"></a>

## Prior baseline — Manual organize dialog (Slice53 PASS / CLOSED)

Accepted `V2-OPS-018/019` under [Slice53](https://github.com/kentinya/mediaflow/blob/8bc3ef905a76b96ef8ec327154b92e9b9972ea05/SLICE.md#closure-packet-and-a-final-review) established the Files review and
exact-task handoff. The sequence below is historical: use the [current Slice 59 journey](#current--files-organize-overview-and-task-center-slice59-pass--closed)
for screens, handoff and follow-up reads. Early Task admission, exact confirmation and independent
effects still apply.

1. **Entry/state:** clicking ResourceLibrary Files single/batch/folder Organize immediately opens
   a centered modal above the preserved directory/selection/scroll. Show actual admission,
   discovery/stability/analysis status and bounded exclusions, rather than waiting to open it.
   Preparation leads with Chinese stage guidance and meaningful actual counts; technical Worker
   messages remain in diagnostics. The admitted file and folder counts summarize the scope. Open
   `查看已受理范围` for exact paths and `未受理的所选条目` for the reasons and next steps for
   refused selections. The queue message describes waiting. Once checking starts, the progress
   counts reflect the work completed so far. Before files are available, omit the empty pager and
   batch-review action. Show exclusions, read failures and their recovery when present. An
   unavailable Worker retains the admitted preparation for reread.
2. **Review/action:** one primary file per page; show filename/path, 第 i / N 个, status,
   one primary status: the current legal decision, its saved waiting/refusal state, or the ready
   plan. When the plan exists, show the adopted work identity, separate labelled rows for source
   and destination, the operation and its effect on the source, and attachment warnings before
   optional evidence; do not repeat the source and operation in a second block. Ordinary identity
   correction stays collapsed until wanted, and an unsaved draft, refusal or error reopens it with
   its inputs. Do not lead with empty target,
   operation or attachment blocks before a plan exists; state once that the zero-mutation plan is
   not generated yet. Typical two-candidate decisions and their save action remain visible without
   scrolling past placeholder facts. Exact diagnostics stay expandable under distinct item/decision
   labels. Previous/Next only browse and preserve per-item drafts and inclusion; they never save,
   analyze or execute. The legal-decision form belongs directly to the primary status section;
   candidate options keep their own selectable surfaces without another surrounding card.
3. **Ten ambiguous files:** on 第 1 / 10 个 select the matching candidate and click
   保存并重新分析; after its saved choice is analyzed, inspect the new exact plan and go to the
   next file. Repeat for all 10: ten candidate selections, ten save/reanalysis actions, no per-file
   execution confirmations. Returning to a file retains its choice and latest result. If save or
   analysis fails, distinguish persisted state and give the legal next action without losing siblings.
   A saved decision whose analysis was refused keeps the same 保存并重新分析 action for analysis only;
   an accepted analysis shows a waiting state instead of a retry button.
4. **Final confirmation:** review the selected and unselected counts, operations and actual effects
   at the top of `整批复核`. The summary shows an additional `未受理` count when applicable. A
   blocked confirmation shows its reason and next step beside the button. Use the aligned file list
   to check exact destinations, and open `未纳入本次确认的文件` to return to an affected file. The
   dialog body uses a single scroll area. Plan identifiers are under `方案标识与诊断`.
   When all 10 are ready and selected, click 确认整理 10 项 once. A smaller eligible subset may be
   selected; unready items are explained,
   never silently ignored. Existing explicit overwrite/cleanup authority remains required.
5. **Submission/success:** the button reads 正在提交… and cannot duplicate submission. Once backend
   evidence proves execution admission, close the organizer and open the exact returned Task.
   Slice 59 retains the originating Files directory or Task Center context behind the detail. Queued/running admission does not mean
   files succeeded. Existing Task detail owns progress, independent results and later recovery.
6. **Failure and recovery.** If discovery finds a 101st primary file, preparation stops for the whole
   batch without producing a plan or changing any files. After the Task settles, the dialog tells
   the operator to close it, narrow the selection in the original directory and start again. The
   new batch can include the same files. Task Center shows「失败／准备阶段超限」and offers read-only
   details. Exactly 100 primaries can proceed to normal review.
   If the final confirmation response is lost, the system automatically checks admission using
   the original submitted summary, exact items, version and effect options. The check resumes when
   the same operator reconnects in the same browser or reopens that work. A newer summary from
   reanalyzing an unselected sibling leaves the original request intact. Proven admission uses
   the same handoff. If admission records are still absent and the original batch is still valid,
   the operator can explicitly confirm that same batch. If the Task or detail read is unavailable,
   the system retains the original context for a subsequent read.
   A save failure keeps the current inputs and requests no analysis; an analysis-only refusal keeps
   the saved decision and only the same save/analyse action. An unknown analysis response is
   reconciled against the same Task before any retry. Other failures explain stage, saved state,
   known effects and the legal next action.
7. **Exit/reopen:** closing cancels no admitted work. Task Center's eligible 继续整理 action and
   the canonical `run` + hosted-card address reopen the exact preparation in place with its existing
   continuation boundary. The task center background, list position and detail state stay mounted.
   Ended Task details show file results and evidence. The old continuation address drops the marker
   and keeps the exact Task, including after refresh or re-authentication. The retired standalone receiving route is
   an ordinary not-found.

Visual/interaction reference: existing Files new-library and Automation new-task cards. The
organizer uses one explicit local section hierarchy: the current problem/decision is primary, the
work identity and generated source/target are the plan, and attachments/diagnostics are secondary
evidence. Duplicate operation/source statements and same-named diagnostic entries collapse into
those sections; long paths wrap instead of truncating. Stable header/close/footer, internal body
scroll, accessible focus/background locking and narrow/short viewport behavior are required, with
local transitions for preparation, file changes, saved-decision analysis and batch review. Switching
files or review steps starts the body at the top; unchanged polling preserves scroll and does not
replay the transition. Replacing a focused decision action keeps keyboard focus inside the card.
The same organizer retains drafts, inclusion and submission identity. Reduced-motion shows usable
content immediately; interaction and commands do not wait for animation.
[Independent acceptance of prepare, batch and per-file readability](https://github.com/kentinya/mediaflow/blob/0ef415b0c5859685d31c3d08206f7198d2930e8e/TASK.md#patch-20261122-1--b-pass).
**Slice53 preserved Task Center task-detail layout, content, progress, results and recovery UI.**
The later independent preparation-entry correction follows the Manual organize journey above; it
does not redesign progress/results/recovery.

## CURRENT — Files organize overview and Task Center (Slice59 PASS / CLOSED)

[Slice 59](https://github.com/kentinya/mediaflow/blob/7917412b7d2549280b50e22c40fb0fb0d1ca5a5c/SLICE.md#a-final-review--pass--closed) and `V2-OPS-020–022` define the current Web
journey. Files retains its original entry and shell. The organizer shows actual scope checking
and plan generation, or just the actual current step if only reading or generating is needed.
The first available plan opens the overview: selected / confirmable, needs attention and recorded
outcomes stay distinct. Opening a file shows its current decision or plan. A durable new plan,
skip, ignore or new blocker returns to the overview if the operator is still at that file without
new edits. An unresolved decision or failed check stays actionable in place. Late reads do not
move the operator or replace another draft.

Batch review confirms only the current eligible selection, including any separately authorized
overwrite and cleanup. If the batch confirmation response is lost, the organizer reads the original
submission without resending it. An unavailable read or missing record leaves the review on
`核对本次提交`; only an explicit check that finds no record can restore confirmation of a still-valid
original batch. Reanalysis of another file cannot change the retained submission. Proven admission
opens the exact returned Task over the original Files directory and selection, or over the Task
Center list if continued there. The ordinary same-task continuation opens over the original Task
Center detail. After partial confirmation, previously unselected
eligible files are unselected by default and reviewed on the current zero-change plan. Already
admitted siblings are not replayed. Ended plans have no history/reopen view; the exact original
Task and its file evidence remain readable.

If an OpenList move times out, the affected file appears as `效果未确认` in the original Task.
Authorized files on independent paths can continue in that Task after their checks pass and
count as successful after verification. Open the affected file's result and check the actual
source and destination before deciding on any further action. A file can remain under its
original name in the destination directory if Move reached OpenList before the timeout.

Task detail shows flow and actual progress first, followed by independent file results and
expandable file rows. The ended list and detail count confirmed, partial and failed file outcomes
from the same formal-result basis; uncertain effects and missing records are not successes or
failures. Task flow cannot erase verified file effects or imply recovery success. In `需要处理`,
select a problem type or all files, then open the file directly under its original Task. Save
and reanalyze in place, inspect its new zero-change plan and explicitly confirm that file.
Closing returns to the previous type, date, page, position and available focus target.

## Tasks, results and per-item recovery

整理结果沿用现有任务详情及逐文件证据；独立“整理执行情况”页面与“查看关联执行结果”
入口已删除。同一任务的恢复确认后留在原详情刷新；计划历史、整理意图及运行一次中
原先前往该页的入口改为打开准确关联的任务详情。旧执行页地址使用普通未找到／认证
边界，不提供兼容跳转；后台执行记录、核对及历史读取保持。

Use All/Running/Attention/Ended, with four problem filters under Attention, over the same
backend-authorized organizing population, before counts/paging/options/detail. Ordinary-file,
notification and separate analysis-only work stay outside; no center new-task picker/global Worker/
discovery/manual-operation blocks or their exclusive landing reads remain. Normal manual initial
WaitingConfirm stays unfinished in Running/All with exact summary access, outside Attention.
Attention/pending tasks are the distinct four-type union; type/file counts stay distinct. Required
human decision→analysis→summary/confirmation steps retain their four-type lineage, while plain
queued/running follow-ups do not invent a human blocker. Real resolution clears the problem; a new
business blocker changes type, a solely technical follow-up failure becomes factual All/Ended history.
Only a durably completed Task plus verified exact linked success for every necessary item permits
recovered display, without rewriting attempts or double-counting recovery. A failed Task stays failed
even if every file succeeded. Mixed technical/ignored/uncertain siblings
never become all-success just because the business problems cleared. Provider transport failures are
not Metadata decisions, and other terminal failures have no separate failure statistics or generic
center recovery guidance/actions. Administrative API recovery remains outside this V2 UX.

- **Goal/entry:** find one admitted run from Task Center, Files, Automation or a Task
  deep link, then understand and safely resolve its actual files. Default list has no open detail.
- **State:** All eight views expose only creation-date range selection and clear; clearing restores
  the current view's complete authorized population. This applies to the page-level task list;
  detail and problem-handling inputs retain their own scope. Time, valid paging and counts use
  the complete server-authorized population, alongside historical name/scope/trigger;
  queue/Task stage/item outcome/problem/effect certainty are distinct. One admitted Task counts once across its durable discovery/analysis/execution links;
  admission/pre-start failures and original occurrences/attempts remain visible.
  Task and file counts differ; attention overlaps and ordinary queued state is not a human blocker.
- **Action:** inspect detail, source/target/policies, completed primary/attachment steps, relevant
  audit/logs and bounded secret-free JSON; use backend-advertised cancel or four-type continuation or enter the
  current task/type's recognition, Metadata, classification or conflict handling. Other technical/
  uncertain failures remain factual read-only All/Ended history, with no generic center recovery.
- **Success:** durable per-file Results and linked recovery attempts survive reload/reconnect/restart.
  File or recovery success cannot overwrite Task flow failure or unavailable state. Current Active cannot rename
  historical work or substitute its legitimate pinned context; unavailable totals never become zero.
- **Failure/recovery:** show missing/stale Worker, pin/dependency, denied/stale decision, source change,
  known partial or uncertain effects as factual history. Four-type decisions and supported live
  controls retain legal next actions; no generic terminal-failure recovery is added. Keep input and
  successful siblings. Controls
  distinguish request from acknowledged effect; they do not interrupt an in-flight call or roll back.

Continue rechecks exact remaining safe scope, current authority and fences; consumed one-shot
permission is not reissued and withdrawn scheduled intent is not bypassed. Recognition selection/
ignore, persisted Metadata candidate/correction/ignore,
classification and conflict use backend-offered legal inputs. Saving is non-executing. Bounded single/
batch failed-analysis recovery keeps independent admitted/refused items and linked original history.
Saving a legal decision starts its permitted zero-mutation analysis as part of that action. When
a current plan is ready, inspect its summary/remaining steps and confirm the eligible subset.
The page offers that summary or its preparation step without a second analysis button; queued or
running analysis likewise needs no additional submission. If capacity refuses analysis after the
decision was saved, the page keeps the decision and offers an explicit analysis-only retry. If a
decision or analysis response is lost, reread the original item before continuing. If the final
confirmation response is lost, the system checks the original submission automatically. A plan that
needs fresh analysis retains the backend-permitted update action. Successful recovery requires a
completed Task and verified file effects. Repeated failure shows its new cause. Original pin
unavailable means refusal/recovery guidance,
not silent repinning or arbitrary historical Reprocess. Unknown effects offer evidence/source-target
inspection/log-export only, never retry/force-replay/automatic rollback.

Primary verified success remains complete despite attachment failure/unexecuted/conflict warnings.
Retain each attachment's cause/source/target/completed steps and guidance from actual fixed
OrganizePolicy; human movement is only a policy-permitted example. Warnings remain visible, no
attachment-only automatic recovery or main-file replay. Preparation-only unready findings stay in
preparation and do not fabricate execution recovery work.

## Scheduled unattended organization

- **Goal/entry:** save bounded ResourceLibrary/scope/schedule intent in Automation, review its source,
  limits and policy effects, then explicitly enable or save an enabled successor.
- **State/action:** create defaults disabled with explicit optional enablement; copy stays disabled.
  Local publication validates current execution and configuration permissions, not deployment
  credentials or connectivity. Enabled supplies scheduled intent without an independent grant or
  mandatory pre-analysis. Enablement creates no immediate work; due occurrences need no per-run click.
- **Success:** Scheduler admits one immutable pinned Task; Worker/TaskItem/Result and OrganizerExecutor
  perform full planning/source/capability/conflict/authority checks and preserve independent results.
- **Failure/recovery:** disable/removal/current permission loss stops future admission and remaining
  scheduled effects at safe boundaries, with no rollback or historical replay. Four business problems
  use Task Center decision→analysis→summary→explicit continuation; other failures retain truthful history.
  Healthy empty is no-work; unstable/unreadable/incomplete is never fabricated empty success.

Run once is a separate explicit execution of the saved scope, even while disabled, without changing
its schedule or requiring another initial confirmation. Full bounded traversal and real stability
precede effects. Old grants/revocations and analysis records remain history; they cannot override
Enabled or execute an old preparation. Only automatic organization remains; Scan/Preview/FileIndex
products remain absent. Run once retains min(definition itemLimit,100) and complete traversal budgets.
Both automatic entries retain real age/size stability: age uses the larger configured minimum-age/
modified threshold; nonzero stable-size requires unchanged observations separated by real elapsed
duration, never old-mtime inference. If no files are ready and unstable candidates
remain, perform at most one wait/re-scan when the shortest remaining interval is in (0,60] seconds.
Ready siblings proceed without waiting; longer intervals do not synchronously wait. Remaining unstable
files retain independent failures outside Attention; a normally closed Task flow is completed. Later
normal runs use normal scope/checks; no failed-item selection or cross-run observation mechanism.

### CURRENT — Complete native Automation workspace (accepted43, amended46)

Slice47 replaces the former settings tab/four-field form with three System Settings fields.
Historical43/46 acceptance remains unchanged. Current settings follow accepted47, flow/results and
rate follow accepted48, and creation/editing/list Run once follow accepted49 above.

- **Entry/state:** shared-shell `自动化` opens the real definition inventory with plain-text names
  and explicit 编辑／复制／运行一次 actions. Current create/edit cards and their legal deep links
  remain; old definition/editor Web addresses use ordinary not-found under Slice52. Readback before/after
  enablement retains truthful disabled/unavailable states.
  Malformed/denied/not-found/read errors remain bounded; no grant-eligibility dependency returns.
  Inventory provides `任务列表 / 执行记录`, population metrics,
  source/scope/schedule/timezone/limit, next/latest outcome and distinct
  published/enabled/execution-readiness states. No editor opens automatically or sample data appears.
  One Chinese content title, flat tabs and readable controls align with Task Center/Files on desktop
  and narrow screens. Routine statistics/tutorial paragraphs are omitted; unavailable metrics retain
  their correction guidance, and wide tables scroll inside the workspace rather than the page.
  The standing header refresh button is removed. Failed list/record reads keep their local reload
  action; successful create/edit/copy and other existing commands read back the current list. Opening
  the create card still reads its required authority/definition without changing a header button.
- **Create:** `自动化 → 新建自动化任务` opens one Chinese card over the current list; the creation
  deep links reach the same experience. Enter a name, choose a ResourceLibrary and its whole scope
  or a bounded subdirectory, then set the interval/daily/weekly/advanced Cron schedule and item limit.
  Internal ID is generated automatically. Cron timezone and backend-calculated upcoming times are
  explicit; preview writes nothing and supplies no execution authority. The default `创建任务` publishes
  a disabled definition; explicitly selecting enablement changes the action to `创建并启用` and publishes
  the enabled definition atomically with checked scheduled intent. Neither starts immediate work.
  The limit bounds the complete source scope; overflow requires narrowing, never automatic batching
  or first-N execution.
- **Create feedback/return:** unchanged input closes directly. Edited input opens the independent
  `放弃未保存的修改？` card with `继续编辑` and `放弃并关闭`. Cancellation, discard and success
  preserve the list's page, scroll and entry focus. Success refreshes authoritative rows and
  statistics and explains when the new row is outside the current page. While submitting, the
  original action stays disabled without replacing its label or moving the form.
  Rejection preserves correctable input; a peer conflict requires an explicit recheck before a new
  create. An unknown response retains the original
  principal/ID/candidate/base identity across close/reopen/reload and offers only `核对本次创建`,
  never an automatic repost or a replacement ID. Failures and exit choices stay visible in the card,
  with field correction and keyboard focus; narrow screens and reduced motion retain the journey.
- **Configure/authorize:** New defaults disabled and can explicitly enable under `V2-AUTO-013`;
  copy starts disabled without inherited authority. Ordinary editing opens the same Chinese card over
  the list with exact saved values and returns there on Save. One focused checked Save
  publishes only the intended definition. Checked enable/enabled-successor Save supplies scoped
  scheduled intent with current execution permission and audit; there is no independent grant or
  mandatory grant analysis. Confirmed Save reconciles the same editor's values/publication identity
  so another Enabled edit/Save works, preserving later typing. Peer conflicts preserve input. Unknown
  edit or a retained earlier toggle uses “核对本次发布” to read exact
  principal/action/candidate/base/activation evidence without reposting; unknown Run once reconciles only its own principal/request identity.
- **Scheduled success:** each valid due occurrence creates one linked pinned run and executes through
  the existing Worker/OrganizerExecutor without another per-run click, with independent item results.
- **Run once:** use the saved row's `运行一次 → 确认运行`, not the edit card. Acceptance shows a
  short message with a link to the admitted Task; rejection or an unknown response stays with the row.
  The published definition supplies the bounded manifest without another file selection. One explicit
  command admits the Task before readiness. Ready items execute without a second confirmation.
  Four-type recovery still needs explicit continuation; no schedule advancement or old grant consumption.
  Overflow/incomplete scope refuses execution and explains narrowing/re-analysis, not first-N success.
- **Execution records:** in `自动化 → 执行记录`, click a row or its definition-name button to
  expand that execution beneath it. Compact rows show its current Task flow result, original actual
  local start/end times and independent file counts. Details contain at most 执行结果和时间 / 失败原因 (failed only) /
  下一步, in concise ordinary Chinese. Missing times are `—`, never creation/update times.
  The record uses the same durable five-state flow as Task Center: normal closure is 已完成 even
  with failed/partial/skipped/ignored files, unknown effects or missing Results. Actual Task flow
  failure is 失败 and acknowledged cancellation is 已取消; file success cannot override either.
  A proven healthy empty scope is independently labelled no work. Pending/running and required
  waiting remain unfinished; a cancellation request is not an acknowledgement. Unavailable Task
  truth remains unavailable, unreadable/truncated reasons are explicit, and uncertain
  effects say to check first and not repeat. Cancelling one admitted run through Task Center's
  existing controls is distinct from disabling an Automation definition.
- **Result/reason/next step:** success says this run needs no repair, not that the source was fully
  exhausted. Unfinished work says to wait; policy skip identifies the relevant files/settings;
  cancellation says this run was cancelled and completed operations remain. Errors identify what
  to check; correcting configuration is not recovery of the old Task and never promises auto-retry.
  No recovery tutorial, Task Center/definition links or
  local decisions/execution controls appear in records. Those workspaces retain their independent
  entries and responsibilities. Legal continuation changes current flow result and statistics without
  adding a run or rewriting original times/attempts/file effects.
- **Read/failure recovery:** the same Task-flow outcome filter is applied server-side to the
  whole authorized population before count/paging. Definition/trigger/time filters, clear, refresh,
  forward/backward paging and reconnect preserve exact conditions; stale/invalid filters/cursors
  are bounded read refusals. A failed read offers refresh and filtered reads can clear conditions.
  Expanding/collapsing and reads create no work or Provider/Storage effects. Pre-Task failures and
  unknown handoff remain truthful; missing Task linkage never authorizes replay. Raw API outcomes,
  independent recovery evidence, latest outcomes and metrics retain their own existing semantics.
- **Read/save safety:** stale/failed Save retains Active/input; reads/refresh/paging create no work or
  Provider/media effects. Preparation-only findings remain distinct from execution failures.
- **Settings:** open System Settings for the one compact three-field form and checked Save. Capacity
  counts queued/claimed organizing Tasks across all triggers; wholly human-waiting work uses zero.
  It is not thread/file parallelism. Worker/Scheduler polling is adopted by the actual resident
  consumers without routine restart, with published/adopted/pending/override/unavailable readback
  and concrete repair guidance. The retired stale-age key has no runtime meaning; immutable
  documents containing it remain readable. Current heartbeat/lease/call-timeout judgments remain.
  Each fresh live instance must prove its own adoption. Stopped/expired predecessors remain folded
  diagnostic history with a bounded display and real total; they neither veto nor prove current
  adoption. A healthy replacement restores completion, while missing services, unreadable evidence
  and any real live pending/overridden replica still refuse collective success.

## Operations administration

Configuration/Settings manages exact Active/successor and reference-safe object lifecycle; versioned
secret-free configuration/result exchange stays explicit. Notifications manages Webhook definition/
events/secret references, exact test, enable state, deliveries, leases/dead letters and recovery.
Actions share RBAC/audit/validation and preserve prior Active/correctable input on failed Save.

### Notification definitions and deliveries

Enter 通知 from the sidebar. Use 新建 Webhook to add a definition or switch to 投递记录 for
individual delivery outcomes. The Webhook list shows each published definition's enabled state,
HTTPS endpoint, readable events and secret-reference readiness. Add, view and edit open centered
cards over that list; delivery detail opens over the delivery list. Cards retain list context on
return, support direct links/reconnection, and keep their contents and primary/close actions reachable
on narrow or short windows. Technical identities and revisions remain available under diagnostics.

Create or edit the current object using grouped endpoint/secret-reference, event/enablement and
timeout/retry fields. Without an editable form or permission, explain the reason and offer the
permitted next action instead of a writable form. An explicit signature test checks exactly the
current form's address and secret reference; changing either invalidates the prior test result.
Choose `保存` to publish the current object after local validation, even if untested or the test failed.
Save does not check the signing secret or send a request. Only the explicit test sends one
request to the configured endpoint and creates no delivery. Save refuses sibling-definition or
unrelated configuration changes. Read the resulting immutable Active rather than treating local inputs as
effective configuration.

An outdated signature-test result does not disable Save. Closing, Escape, backdrop and browser
navigation share the continue-editing/discard choice. Continuing retains both inputs and
the exact route. Commands in flight prevent conflicting exits and duplicate submission. New-definition
creation locks fields until its result because success opens the created definition. An ordinary edit
applies the submitted values while keeping newer input visibly unsaved. If an existing definition
changes during editing, choose whether to adopt its published values or keep your local input before
applying against the version you read.

If a configuration change causes a new Webhook command to be refused, the card names the step and
keeps your input. A refusal at `发送签名测试` stops before contacting the receiver. A refusal at `保存`
leaves the definition uncreated. Choose `读取最新配置` in the card and then `保存` if the change is still
intended. If the read fails, retry it when the service is available.

Open 投递记录, choose a status such as 死信, and view one delivery's result, attempts, readable times,
failure reason, known receiver effects and permitted next action. Confirm recovery of that exact
delivery with its duplicate-delivery explanation; recovery changes no media result. Returning
preserves the original status/page context. Completed or automatically retrying deliveries do not
gain an invented manual-recovery action.

Known command success remains visible if its follow-up read fails; show the older read as stale and
offer an explicit read retry. If a command response is lost, show an unknown result and explain
what may already have happened, then read durable state rather than automatically resubmitting.
For example, after requeue succeeds but its response is lost, show 恢复结果未知; reading pending
removes dead-letter recovery. A definite stale-state refusal shows 恢复没有应用 and its reason.
For an unknown signature-test result, also ask the operator to check the receiver before another
explicit test. Permission loss removes unavailable editing actions and explains the legal next step.

Delivery failure never changes media results. Retry/requeue is scoped to the delivery, with bounded
safe backoff and durable target identity; missing/changed target waits/refuses rather than silent
retargeting. Correct endpoint/secret/configuration then explicitly use its permitted recovery.
Payloads/secrets/raw exception details are not read-projection fields. Settings target publication
must not be confused with a resident consumer's actual adopted value.

## Docker self-hosted operation

Start/inspect/restart/backup and same-version recovery from [Deployment](deployment.md); verified non-overwriting
offline restore is in [Release](release.md#offline-restore-procedure). Four independent services,
local `/data`, explicit Local media mounts and non-root permissions retain process isolation.
TLS/certificates/proxy/public exposure and environment-secret injection are deployment-owned.

Worker/Scheduler/Notification Worker start and wait without Active/media mounts, then adopt eligible
configuration without routine restart. Scheduler never uses stale configuration; Notification Worker
never burns targetless claims or retargets durable deliveries. Older intact work pins remain usable
independently of new-admission Active; broken pins fail before mutation. Process liveness, DB/schema/
registration/heartbeat and command/pin readiness are separate; no-Active waiting is not a dead process.
Recoverable DB/config faults retain processes/work with bounded reasons. No API process supervision.
Adding mounts may recreate containers; publication alone does not. Schema/mount/permission/secret/
schema-readiness failures preserve durable work/backup and never replay uncertain media.
Old-task/Job conversion and cross-version upgrade/rollback remain outside current support.

## V2 Operator Web

The shared responsive shell offers cinema dark and translucent light, persistent navigation, identity controls,
safe deep links and bounded return context. The top bar provides only the account control.
Use the page-level search in Explore, Rules inventories and Automation. Open `通知` from the sidebar
to manage Webhooks and view delivery records.
After sign-in, root opens Explore. The HttpOnly server session continues supported routes; reconnect
never replays work. A 401 clears rejected account authority and query state. A 403 retains identity and
offers legal navigation. Sign out revokes the server session and clears account cache/intended route.
Show loading/empty/success/transport/malformed/unauthorized/forbidden/unavailable/not-found distinctly.
Refresh/list/navigation create no work or media mutation. Explicit Explore reads may contact the
Provider for bounded metadata/artwork. Other status/list/navigation reads remain Provider-free.
Python serves the only current Web entry at `/` and binds durable database account identity.

### Web entry and local appearance

At the root, wait for the session check to resolve. Sign in to reach Explore, or continue to the
original allowed page after a session expires. On a fresh instance, use the host-issued one-time
code to create the administrator and continue to System Settings for business setup. For a forgotten
password, obtain a reset code from the host, set the new password and return to sign-in. When a
submission reply is lost, use the offered status check for that attempt.

Open `系统设置 → 外观设置` and choose a theme and a scene. The default is `影院深色` with `雪山星空`.
`通透浅色` and the `极光蓝湾`, `暮色海岸` and `无图纯色` scenes are also available. Choose a local
JPG, PNG or WebP up to 15 MiB to add one background. Changes apply immediately, including when
business configuration cannot be read. Switch to a preset and reselect the retained image later.
Use `恢复默认` to restore the default combination and remove that retained image. Saved appearance
stays in this browser at the same site and is visible when signed out. After a rejected file,
choose a supported or smaller one. If saving fails, the page explains that a refresh can restore
the previous choice.

Across the nine sidebar workspaces, use the title card for the page description and primary actions.
Scrollable areas covered by the shared design keep their width when the thin thumb appears. With
overflow, a vertical thumb shows during scrolling and fades at rest. A horizontal thumb stays visible
until the first effective horizontal scroll and fades after that and subsequent scrolling. Tracks
are transparent and fit content has no thumb. In Files and MediaLibrary, Copy and Move keep the
background list in place while the dialog body scrolls. Closing returns to the originating button.

### Task Center integration

[Tasks, results and per-item recovery](#tasks-results-and-per-item-recovery) owns the organizing
journey; [Task Center specification](task-center-page-spec.md) owns eight-view interactions, exact
summary/confirmation and native four-type forms. Supported same-version Task links resolve into that
exact organizing context or the proven ordinary-operation library page; missing/denied/unavailable
identity stays a bounded read-only explanation, with no generic failure recovery or guessed work.

The center has one page title, with content boundaries and spacing coordinated with MediaLibrary.
The shared topbar carries only the account control. The selected tab supplies current-view context;
no duplicate view heading or generic description appears between the tabs and filters. All eight
views share a compact 创建日期 group with independently named native 开始日期/结束日期 controls,
apply either or both sides without a search submission, and clear back to the current view’s
complete authorized population. The toolbar's low-emphasis 清除 appears when a date is set;
existing empty/read-error recovery entries remain available in their applicable states.
The summary's routine population/pagination/deduplication explanation is omitted, as are the 本地时区
label and 时区说明 control/content. Local-calendar filtering, full end-day inclusion, explicit
list/detail time offsets and authoritative statistics/deduplication retain their existing behavior.
Filters and table align, and controls wrap without clipped text or page overflow when narrow or
when the selected detail reduces available space. Bounded background polling updates healthy
reads quietly, with no routine refresh button. A failed detail read waits for `重新读取任务` rather
than polling through its error; permission failures remain visible.
Management-API consumers outside that control keep their existing filter semantics.
Long names/scopes retain readable status/progress columns and complete mouse/keyboard-accessible
identity. Using the shared Files sidebar entry opens ordinary ResourceLibrary browsing without a
task-center return button, including when leaving a Files visit that already carried one. Explicit
task/preparation/organizing links retain their own exact return context through reconnect; ordinary
page navigation does not start a new organizing journey or discard durable work.

### CURRENT — FileIndex 退出与两种库页实时列表（Slice45，Slice 58 更新入口）

[FileIndex retirement design](file-index-retirement-spec.md) and `V2-FILES-005/006` define the complete
same-library live list journey through the two library pages and their APIs and removal of all global-index
products/consumers/schema/sync/repair/stand-ins. Browse/refresh/page creates no catalog/observations/
work/authority, Provider/Hash or media effects; explicit work retains exact evidence/results/audit.
Old indexed inputs offer library browsing/Task Center guidance, no compatibility engine or data clear.
No-index real stability→summary→confirmation→execution→recovery/reopen is covered by acceptance.

### CURRENT — 独立 Preview 首次部署退出与分析统一（Slice45）

[Preview 退役设计](preview-retirement-spec.md)、`V2-OPS-013` 和 RO-8 将独立 Preview 产品按
Scan 相同的首次部署标准移除：独立 V1/V2 页面、CLI/API、Job/Task/定时/Worker/继续路径、
专用持久化和运行装配均不存在。旧输入普通 not-found/参数/不支持类型错误，无退役页/410/
提示/兼容执行器或自动转成整理；不建设旧 Preview 停止/接管、迁移、历史或 V1 parity 服务。

操作者在整理创建/Files 或原任务恢复界面显式分析，直接检查当前计划摘要和逐项原因，选择
合法就绪子集后明确确认。分析阶段保持零媒体变更。
独立分析的未就绪或冲突留在准备上下文，不产生正式执行待办或权限；明确 Files 整理或
Automation Run once 已受理的任务则在四类原生恢复中补充决定、重新分析并明确继续。
来源/计划变化需更新摘要和意图，成功/未知效果不得重放。

Rules、配置检查和整理执行前的内部校验复用共享分析/精确计划，并保持原候选配置/定义/
权限边界；无需用户管理独立 Preview Task。支持工作的计划/pin/结果/审计和正常重启恢复
保留，不清空媒体/运行库。Automation 的现行工作区、Enabled/运行一次行为按上文，
不由退役要求另行产生权限或功能范围。
这是整 Slice 验收后的 CURRENT；没有把 Task45.4 Scan PASS 代替 Preview 退役验收。

## Current product boundary

The V2 workspace uses the shared Python API. The historical V1 release is recorded in [Release](release.md).
Current workspace deferrals include cross-Task bulk mutation, arbitrary historical Reprocess, universal rollback,
automatic uncertain replay, Provider switching/new production Providers, Web multi-user management and OIDC,
general Secret Store or specialized email/chat/media-server channels. Selected45 cross-Task problem
lists supersede earlier deferral of those lists only. Active/frozen scope and earlier accepted
exceptions are authoritative in Slice/Progress; documentation consolidation does not extend them.
