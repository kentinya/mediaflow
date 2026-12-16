# 文档导航

从 `/` 登录 Web 后进入「探索」。选择语言或调整最低评分，向下滚动继续浏览，向上滚动可回看较早结果。[探索](product-experience.md#current--v2-explore-homepage-slice51-pass--closed) · [登录与恢复](product-experience.md#current--single-web-administrator-and-scoped-api-tokens-slice57-pass--closed)

从侧栏「文件」选择资源库中的文件或文件夹，复核并确认整理。在原任务详情查看进度和逐文件结果，也可从侧栏「任务中心」重新打开任务。[手动整理与任务详情](product-experience.md#current--files-organize-overview-and-task-center-slice59-pass--closed)

从侧栏「自动化」管理定时任务。可对已保存任务确认「运行一次」，再到「执行记录」核对流程和文件结果；「已受理」不表示文件已整理成功。[自动化操作](product-experience.md#current--automation-forms-and-direct-run-once-slice49-pass--closed)

脚本使用从「系统设置」签发的分权限令牌访问 `/api/*`。[脚本令牌](deployment.md#script-api-tokens)

登录后可在「系统设置 → 外观设置」选择主题、本机背景或内置场景。[外观设置操作](product-experience.md#web-entry-and-local-appearance)

共享顶栏只提供账户入口。通过侧栏「通知」新建 Webhook 或打开「投递记录」。投递记录接近底部时自动追加，
尾批读取失败时可在清单底部重试。恢复单条投递后，页面读回统一清单已浏览范围，按原投递 ID 更新状态、位置和焦点；原行确实不在范围时才定位相邻记录。
[通知与投递恢复](product-experience.md#notification-definitions-and-deliveries)

在「存储管理」向下继续读取并浏览全部存储。「查看」展示配置和库引用，满足条件时自动只读检查连接和根目录。
从「更多」可复制、启用或停用、移除配置，副本以停用状态保存。主清单读取失败时，可在列表区点「重新读取」。
提交超时后可从当前清单重开操作，刷新只读取清单。
[存储管理与故障恢复](product-experience.md#storage-management-and-root-recovery)

全新数据库由 API 在启动时自动发布默认配置。创建管理员后，可直接进入「整理规则」，按需设置识别条件、策略和目标媒体库；「系统设置」负责配置诊断、直接应用和配置包导入导出。[整理规则](product-experience.md#recognition-and-rules) · [系统设置](configuration.md#system-settings-web)

部署支持全新安装及同版本重启和恢复。启动遇到不支持的数据库时，保留原文件：需要旧数据的操作者用创建它的原版本处理，本版本改用新的空数据目录。`verify` 对完好的上一版本文件仍报告 `Integrity: OK` 与 `Usable by this version: NO`，并给出原因；这不是可切换或可恢复的状态。[部署边界](deployment.md#boundary) · [数据库维护](deployment.md#backup-and-same-version-recovery)

## 使用和部署

| 文档 | 内容 |
| --- | --- |
| [快速开始](../README.md#-快速开始) | Docker Compose 和本地源码运行。 |
| [配置说明](configuration.md) | 凭据、校验、直接发布和规则。 |
| [部署指南](deployment.md) | 媒体挂载、健康检查、重启和备份。 |
| [用户操作](product-experience.md) · [任务中心](task-center-page-spec.md) | 日常文件操作、整理、自动化及恢复。 |
| [文件页](file-page-visual-spec.md) · [媒体库](media-library-page-visual-spec.md) | 两类库的页面行为。 |
| [发布验证](release.md) · [存储适配器验收记录](storage-acceptance.md) | 制品门禁、支持范围及已验证的隔离环境。 |

## 维护和开发

| 文档 | 内容 |
| --- | --- |
| [开发约束](../AGENTS.md) · [开发流程](development-workflow.md) | 职责、范围、测试、审查和关闭。 |
| [需求与稳定 ID](requirements.md) · [现行要求修订](v2-requirements.md) · [架构](architecture.md) | 产品范围、现行契约与组件边界。 |
| [路线图](roadmap.md) · [验收账本](progress.md) | 大版本优先级、已接受范围及固定验收记录。 |
| [当前 Slice](../SLICE.md) · [当前 Task](../TASK.md) · [Task 模板](../Task/TEMPLATE.md) | 开发范围和当前状态。 |

近期工作区修复的验收记录可通过固定提交查阅。[通知页反馈与投递续载（PATCH-20261214-1）](https://github.com/kentinya/mediaflow/blob/62555ef89c96303e6945941240934a1c3a6c2008/TASK.md) · [存储清单与操作反馈（PATCH-20261213-1）](https://github.com/kentinya/mediaflow/blob/5d1bd1d210aa3f63d4f42c05cffd313671d03e65/TASK.md)

探索页筛选与续载的独立验收记录见固定提交。[PATCH-20261129-1 验收](https://github.com/kentinya/mediaflow/blob/cebdc76dda73bebe068fe94a32a74b824c13b107/TASK.md)

近期整理修复的验收记录可通过固定提交查阅。[OpenList 同挂载移动与逐文件续行](https://github.com/kentinya/mediaflow/blob/299417b4c7edd583410d790b861c1183c307bc9a/TASK.md) · [整理确认自动核对](https://github.com/kentinya/mediaflow/blob/455ad4f70c645b1a2e65f4af61378101a25435d8/TASK.md#patch-20261120-3--b-验收-pass) · [主文件超限后的任务收尾](https://github.com/kentinya/mediaflow/blob/e5fd939f17bf43fcff55d0fed66ec13d644868a6/TASK.md#patch-20261120-2--b-验收-pass) · [后续季匹配及修正](https://github.com/kentinya/mediaflow/blob/66e1e799b5bc5ada7b8ea81bd15052969c40b38a/TASK.md#patch-20261120-1--b-验收-pass)

此前的顶栏修复也有固定验收记录。[删除顶栏搜索框](https://github.com/kentinya/mediaflow/blob/c8039f1f3d7bdfdb7fd927c75f99df0cb8a9e523/TASK.md#patch-20261119-2--b-验收-pass) · [删除顶栏占位铃铛](https://github.com/kentinya/mediaflow/blob/ace169f4ee14feb4a101b7b2da2e917fe1c7c145/TASK.md#patch-20261119-1--b-验收-pass)

旧设计图、既往独立修正和只读归档可在对应检查点查阅。[原设计图](https://github.com/kentinya/mediaflow/tree/31f31031ac9e65a16f5d7e5b50ae85f1c21ad761/docs/pics) · [历次修正](https://github.com/kentinya/mediaflow/blob/f1a0b10e29ec6fdbdad67fd97345065113f45626/docs/README.md#文档导航与职责) · [历史文档](history/)
