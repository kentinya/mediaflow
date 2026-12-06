# Task 63.2 — 规则、存储和两类库单项保存只做本地校验

63.2 是当前活动 Task。范围以已提交的 [Slice 63](SLICE.md) RO-1、RO-2、RO-4、RO-3 的存储提示和
AC-01、AC-03、AC-05 的相应部分为准。[开发流程](docs/development-workflow.md)规定交接和验收。

```text
Task ID: 63.2
Task Type: SLICE
Parent Slice: 63
Status: READY FOR B REVIEW
Task Base: b8ec61cf4df4901a1080637aa7713e0169183f59
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## 目标与旅程

管理员在「存储管理」打开存储编辑卡，把 Local 根路径改成尚未挂载的绝对路径。
当前保存会尝试读取新路径并因挂载缺失拒绝。改后，一次保存即发布并读回实际生效的新路径；
点「查看」或进入文件页时正常读取，仍明确报告挂载不可用，操作员挂载后重新查看即可。
若改为需要部署凭据的远端存储且变量未设置，保存保留旧配置和卡内输入，指出对象与变量名，
补齐服务环境后用原表单保存。保存成功不代表连接已经验证。

整理规则和「文件／媒体库」的添加、编辑也走同一发布规则；复制、启停、移除只覆盖各入口已有的动作。
引用阻断显示涉及的对象；另一会话先保存时保留输入、读回新 Active 后再由操作员决定。
丢回包沿用现有核对，不自动重发。

## Developer — 开发指导

1. 在 `configuration_snapshot.py` 把整份发布已有的 `_validate_publication_dependencies`
   接入本 Task 的单项候选。同一次命令捕获并验证的 Active 用于合成、凭据差异和提交围栏；
   不拿后来读到的新版本作差异基线。复用规范化加载器，在运行时准备和事务提交前检查适用凭据。
   使用已有 transient 候选和原子发布，保留候选清理、对象审计、已有的请求关联及实际运行时绑定。
   通用对象 API 保留原版本／来源合同；不接受陈旧表单对胜出版本的覆盖。
2. 在 `configuration_objects.py` 切换 `save_storage`、`remove_storage_checked`、
   `save_resource_library`、`remove_resource_library`、`save_media_library`、
   `remove_media_library`；Storage 复制和启停随 `save_storage` 生效。
   `_publish_object_unlocked` 中现有 `/api/configuration/revisions/{id}/objects/…`
   对存储、两类库和规则的写入也走本地门槛。替换保存中的 `_checked_successor_evidence` 和
   `activate_checked` 门槛，不修改显式诊断本身。保留字段、路径、类型、引用与权限校验，
   尤其是启用库阻止停用 Storage，任何库引用阻止移除 Storage。
3. 在 `rules_workspace_commands.py` 的 `_publish` 切换相同门槛。保留隐藏字段、可选 Provider、
   分类目标及其他规则引用校验；MetadataPolicy 的部署凭据由共用判断负责，两个 TMDB 变量任一有值
   即可。新增、修改后投入使用、启用及新增／改绑的相关依赖纳入检查；无关的旧缺项、停用副本、
   停用和移除不补查退出使用的凭据。不要将规则发布的旧凭据判断继续作为第二道门槛。
4. 沿 `service_api.py` 已有的 `ConfigurationPublicationCredentialMissing` 返回结构报告缺项，
   不把它包装成持久化失败。只在实测不能正确展示缺项或仍提示必须先探测的入口修正提示：
   `rules-form.ts`、`RulesWorkspacePage.tsx`、`StorageManagementPage.tsx`、
   `StorageFilesPage.tsx`、`MediaLibraryFilesPage.tsx` 中相应文件。保留原卡片、输入恢复、
   成功读回和提交结果核对，不改布局、动作或请求协议。
5. 原测试中把 Storage 读失败、策略测试或目标预检当作保存失败的断言，改验同一提交成功且零探测；
   另用原诊断入口验证该故障仍可发现。并发与失败注入移到已有的运行时准备／提交边界，
   保留运行时绑定失败、回包丢失、权限、引用和无副作用断言。不新增测试工具。

## 文件范围

- 后端产品限上述四个 `mediaflow/application/`、`mediaflow/interfaces/` 下指明的文件；
  Web 限上述五个既有界面文件对应的反馈，以及本轮返工指导列出的确认文案和目录读回。
  其余产品文件不改。
- 后端测试限 `tests/` 下的 `test_configuration_snapshot.py`、`test_configuration_objects.py`、
  `test_storage_page_local_save.py`、`test_resource_library_activation.py`、
  `test_media_library_activation.py`、`test_v2_rules_workspace_commands.py`；
  `test_configuration_destination_activation.py` 只改直接依赖旧保存门槛的夹具或断言。
  本轮另允许 `test_configuration_status.py`、`test_configuration_classification.py`、
  `test_configuration_naming.py` 中返工指导列出的三个用例。
- Web 单测和浏览器复用下列命令列出的 Developer 测试文件。浏览器使用现有真实 Python／
  SQLite 夹具与临时路径；仅在旧门槛直接影响发布夹具时调整 `scripts/operations_inventory_harness.py`
  的发布部分。

## 验收

- [ ] 通过真实 Web 和 API 使用规则、存储、资源库和媒体库现有单项动作，含 Files 添加与通用对象写入。
  挂载缺失、远端不可用、未测或测试失败都不拦合法保存。一次提交原子写入快照和脱敏审计，读回
  实际的新 Active。计数验证发布本身零 Storage／Provider 探测、零通知、零任务受理、零媒体写入。
- [ ] 新增、改绑、修改或启用时缺本次所需的 Storage／TMDB 凭据，检查缺失和空值，拒绝时旧 Active
  与表单输入保留，说明对象、可公开的变量名和补齐后如何重提。两种 TMDB 变量分别可用。
  无关旧对象缺项不拦提交，未启用副本可保存，停用和移除按原引用规则处理。响应与审计不含凭据值。
- [ ] 非法字段／路径、引用阻断或权限不足均不发布。两会话从同一 Active 保存只有一方成功；
  运行时准备或提交失败保留旧 Active，修正后可由操作员再次保存。丢回包沿用现有只读核对，
  不把当前值当成原请求回执，不自动重发。新受理工作使用新 Active，原工作保留 pin。
- [ ] 存储「查看」、显式 TMDB 测试、识别策略／目标预检及完整流程检查仍能报告原诊断结果。
  文件页进入已保存但尚不可用的根路径时报告读取失败，不把该失败显示成配置未保存。

## 测试

按 [测试分工](docs/development-workflow.md#6-test-levels)执行。

### Developer — 新增／修改与直接受影响测试

在仓库根验证单项发布、凭据、引用、更新冲突、事务失败、显式诊断和共用校验的整份发布回归：

```sh
.venv/bin/python -m unittest \
  tests.test_configuration_snapshot tests.test_configuration_objects \
  tests.test_storage_page_local_save tests.test_resource_library_activation \
  tests.test_media_library_activation tests.test_v2_rules_workspace_commands \
  tests.test_configuration_destination_activation tests.test_configuration_package_exchange
```

在 `web/` 复用 Storage、Rules 和 Files 现有入口，对新增或修改的真实浏览器场景加 `[Task63.2]`。
覆盖缺挂载仍可保存、缺凭据拒绝保留输入、读回已发布状态及两类库的添加／编辑。后端用会计数的
本地替身证明 Save 没有执行探测，浏览器验证可见结果。

```sh
npm run typecheck
npm run test -- run src/features/rules/RulesWorkspacePage.test.tsx src/features/storage/StorageManagementPage.test.tsx src/features/library/MediaLibraryConfigDialogs.test.tsx
npm run build
for spec in storage-dialog rules-workspace operations-inventory; do
  npm run test:e2e -- --config=playwright.python.config.ts "${spec}.python.spec.ts" \
    -g 'Task63[.]2' --output="test-results/slice63-task2-dev-${spec}" || exit 1
done
```

对改动的 Python 文件运行 `.venv/bin/ruff check` 和 `.venv/bin/ruff format --check`，
对改动的 Web 文件在 `web/` 运行 `npx prettier --check`；提交前运行
`python3 scripts/check_governance.py`、`git diff --check`。记录实际结果并提交候选供 B 审查。

### B — acceptance and full regression

审查完整 Task Base..Head，先复现真实保存和拒绝场景，再执行
[适用 T4 门禁](docs/development-workflow.md#shared-full-regression-commands)。
独立核对有无外部调用、精确并发基线、事务失败、现有回执恢复和新旧工作分别消费的快照。
用桌面和窄屏查看保存反馈、原卡输入及后续读取失败。构建生产 Web 后，在 `web/` 逐条运行，
每组启用独立临时数据库，避免前一组发布改变下一组夹具的 Active：

```sh
npm run test:e2e -- --config=playwright.python.config.ts storage-dialog.python.spec.ts --output=test-results/slice63-task2-b-storage
npm run test:e2e -- --config=playwright.python.config.ts rules-workspace.python.spec.ts --output=test-results/slice63-task2-b-rules
npm run test:e2e -- --config=playwright.python.config.ts operations-inventory.python.spec.ts -g 'Task63[.]2' --output=test-results/slice63-task2-b-files-publish
npm run test:e2e -- --config=playwright.direct-files.python.config.ts direct-files.python.spec.ts -g 'library save recovery' --output=test-results/slice63-task2-b-files
npm run test:e2e -- --config=playwright.python.automation.config.ts configuration-settings.python.spec.ts --output=test-results/slice63-task2-b-settings
npm run test:e2e -- --config=playwright.python.automation.config.ts automation-settings.python.spec.ts --output=test-results/slice63-task2-b-automation-settings
npm run test:e2e -- --config=playwright.python.automation.config.ts automation-lifecycle.python.spec.ts --output=test-results/slice63-task2-b-automation-lifecycle
```

后三组验证整份配置、系统设置和自动化沿用原本地发布，包括回执恢复及运行时采用；
仅使用临时数据、替身或本地服务。

## 非目标

Webhook 签名测试不再阻断表单提交是另一交付，本 Task 不改通知。系统设置、自动化只做回归，
不改业务。保留 63.1 已通过的自动首发、整份发布及恢复行为。不改诊断行为、适配器、
工作准入或执行、SQLite schema、页面结构；不新增动作或入口。不为原本只核对当前值的单项命令
补做请求级回执；已有的精确回执照常保留。

## B 复核 — FIX REQUIRED

复核范围：`b8ec61cf4df4901a1080637aa7713e0169183f59..4109078c2a032ed55fa24d0386c37676add397a0`。
回到同一 Task，Base 和 T4 不变。

- 上轮三项均已修正。真实 Python／SQLite 的 `[Task63.2]` 8 项、存储卡 17 项、
  两类库丢包与并发恢复 4 项通过。独立核对桌面媒体库保存新根后立即读到失败，未展示旧目录；
  窄屏存储确认卡明确区分保存与「查看」。无外部 TMDB 凭据的通用对象模块 72 项通过。
- Python 全量发现三项本 Task 造成的测试回归，已逐条复现，三项在 Task Base 均通过。
  命名和分类的通用 API 成功场景在无 Active 夹具上发布整份候选，返回 422、指出 MetadataPolicy
  `A` 缺凭据；提供本地占位变量后，两项原断言均通过。完整 JSON 缺凭据场景返回了正确的拒绝和下一步，
  原测试仍匹配已替换的英文提示。
- Python/Web 静态检查、生产构建和源码外安装 wheel 均通过。已定位上述阻塞后停止未完成的全量跑。
  系统设置视觉、自动化额度浏览器的失败记录留给 B 继续核对；Docker 环境无法从容器访问测试接收方，
  发布安全脚本也未能挂载本机临时路径，均不交给 Developer 改产品。
  日志和截图：工作树 Git 目录 `validation-evidence/4109078c2a032ed55fa24d0386c37676add397a0/b-task63.2/`。

### Developer — 本轮返工指导

1. 在 `tests/test_configuration_status.py` 的
   `test_full_document_credentials_follow_changed_enabled_objects_and_bindings` 中，按现有反馈
   核对缺失变量及「补齐、重新加载服务环境、再保存」的下一步，保留拒绝状态、旧 Active、
   变量二选一、无探测和不泄露断言。该测试文件在 Slice 清单内，纳入本轮 Task。
2. 在 `tests/test_configuration_classification.py` 的
   `test_authenticated_api_rejections_and_success_share_service` 和
   `tests/test_configuration_naming.py` 的
   `test_authenticated_api_and_web_surface_share_the_application_service` 的合法发布夹具中，
   分别提供测试局部的占位 TMDB 凭据。保留原请求、非法输入断言和成功后的 Active 核对。
   这两个用例的夹具已由合同修订 `5df88360` 放行。B 继续同一 Task，Base、状态和 T4 不变。

不改产品代码、不为全套测试预设凭据。仓库根执行：

```sh
env -u TMDB_ACCESS_TOKEN -u TMDB_TOKEN .venv/bin/python -m unittest \
  tests.test_configuration_status tests.test_configuration_classification \
  tests.test_configuration_naming tests.test_configuration_objects
```

### Slice 63 重评

- **RO-1、RO-2、RO-4：** 63.1 已接受整份 JSON、便携包和损坏 Active 的显式替换；63.2 已验证
  单项本地保存、缺凭据拒绝、快照连续性和媒体库同页读回。仍需修正三项直接受影响的测试并完成 T4；
  系统设置和自动化沿用原本地发布，剩余集成回归由 B 核对。
- **RO-3：** 存储确认卡已区分发布与检查。Webhook 新建与编辑仍被签名测试结果拦住，未交付；
  显式测试与实际投递按原路径。
- **RO-5：** 63.1 已接受自动首发、重启复用及损坏配置恢复；本次未改变首发路径。

### Developer 返工交接

- 命名、分类只在原成功请求内补齐占位凭据；完整 JSON 拒绝用例按当前响应验证变量与补齐步骤。
  原拒绝、旧 Active、无探测及保密断言保留。本轮未改产品代码。
- 清除外部 TMDB 环境变量后，四个指定模块 101 项通过；Ruff、治理和差异检查通过。
  日志在工作树 Git 目录 `validation-evidence/task63.2-fixture-fix/`。T4 交 B 复核。
