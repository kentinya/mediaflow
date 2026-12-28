# 文档导航

## 使用和部署

| 文档 | 内容 |
| --- | --- |
| [快速开始](../README.md#-快速开始) | Docker Compose 和本地源码运行。 |
| [探索](product-experience.md#explore) · [登录与恢复](product-experience.md#identity-and-authentication) | 首页浏览与身份验证。 |
| [配置说明](configuration.md) | 凭据、校验、直接发布和规则。 |
| [部署指南](deployment.md) | 媒体挂载、健康检查、重启和备份。 |
| [用户操作](product-experience.md) · [任务中心](task-center-page-spec.md) | 日常文件操作、整理、自动化及恢复。 |
| [自动化](product-experience.md#automation) · [通知](product-experience.md#notifications) | 定时整理、执行记录和 Webhook 投递。 |
| [文件页](file-page-visual-spec.md) · [媒体库](media-library-page-visual-spec.md) | 两类库的页面行为。 |
| [发布验证](release.md) · [存储适配器验收记录](storage-acceptance.md) | 制品门禁、支持范围及已验证的隔离环境。 |

## 维护和开发

| 文档 | 内容 |
| --- | --- |
| [开发约束](../AGENTS.md) · [开发流程](development-workflow.md) | 授权范围、实施、验证和收尾。 |
| [需求与稳定 ID](requirements.md) · [现行要求修订](v2-requirements.md) · [架构](architecture.md) | 产品范围、现行契约与组件边界。 |
| [工作区反馈要求](v2-requirements.md#shared-feedback-requirements) · [共享读取和提交机制](architecture.md#shared-workspace-feedback) | 清单、弹卡与提交反馈。 |
| [当前 Task](../TASK.md) · [Task 模板](../Task/TEMPLATE.md) | 当前授权范围和验收。 |
| [历史验收与修正](#历史验收与修正) | 从本地 Git 查阅固定提交中的历次验收与修正记录。 |

## 历史验收与修正

在仓库根目录运行以下命令。本地有该提交时，无需联网：

```sh
git show 9e39ac6501b6d3c862d54fbe9547b47c17330e9e:docs/README.md
```

如果本地没有该提交，可在联网后[查看 GitHub 上的同一版本](https://github.com/kentinya/mediaflow/blob/9e39ac6501b6d3c862d54fbe9547b47c17330e9e/docs/README.md)。
