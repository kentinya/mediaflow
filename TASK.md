# Task 63.2 — 规则、存储和两类库单项保存只做本地校验

63.2 是当前活动 Task。范围以已提交的 [Slice 63](SLICE.md) RO-1、RO-2、RO-4 和
AC-01、AC-03、AC-05 的相应部分为准。[开发流程](docs/development-workflow.md)规定交接和验收。

```text
Task ID: 63.2
Task Type: SLICE
Parent Slice: 63
Status: FIX REQUIRED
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
丢回包沿用原请求核对，不自动重发。

## Developer — 开发指导

1. 在 `configuration_snapshot.py` 把整份发布已有的 `_validate_publication_dependencies`
   接入本 Task 的单项候选。同一次命令捕获并验证的 Active 用于合成、凭据差异和提交围栏；
   不拿后来读到的新版本作差异基线。复用规范化加载器，在运行时准备和事务提交前检查适用凭据。
   使用已有 transient 候选和原子发布，保留候选清理、对象审计、请求关联及实际运行时绑定。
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
  Web 限上述五个既有界面文件对应的反馈。其余产品文件不改。
- 后端测试限 `tests/` 下的 `test_configuration_snapshot.py`、`test_configuration_objects.py`、
  `test_storage_page_local_save.py`、`test_resource_library_activation.py`、
  `test_media_library_activation.py`、`test_v2_rules_workspace_commands.py`；
  `test_configuration_destination_activation.py` 只改直接依赖旧保存门槛的夹具或断言。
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
  运行时准备或提交失败保留旧 Active，修正后可由操作员再次保存。丢失回包只读核对原请求，
  即使随后有另一笔发布也不把它当作原请求、也不重发。新受理工作使用新 Active，原工作保留 pin。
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
独立核对有无外部调用、精确并发基线、事务失败、原请求读回和新旧工作分别消费的快照。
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
工作准入或执行、SQLite schema、页面结构；不新增动作或入口。

## B 复核 — FIX REQUIRED

复核范围：`b8ec61cf4df4901a1080637aa7713e0169183f59..ef3c252bc2f26c567aaa36b16ae6cec593902ad9`。
回到同一 Task，Base 不变。

- 生产 Web 构建通过。真实 Python／SQLite 浏览器 `[Task63.2]` 场景 8/8 通过，包括缺挂载保存、
  缺 SMB 凭据保留输入、规则保存与启用、两类库添加与编辑、已受理及新工作使用各自的快照。
- 后端受影响测试 189 项，5 项失败，均在 `test_configuration_objects.py`。已有通用对象请求返回
  `configuration_credential_missing`，指向夹具 MetadataPolicy `A`。仅为这五项提供本地占位
  `TMDB_TOKEN` 后，五项原断言均通过。
- 独立浏览器核对：媒体库丢回包、后续请求已发布不同值时，页面只报告后一次配置，不能核对原请求；
  修改媒体库根路径后，新根读回为 404，同页仍显示旧目录，刷新才显示读取失败；窄屏存储确认卡仍提示
  保存前检查连接。日志和截图在工作树 Git 目录
  `validation-evidence/ef3c252bc2f26c567aaa36b16ae6cec593902ad9/b-task63.2/`。
  已有阻塞，本候选未跑 T4 全量门禁。

### Developer — 本轮返工指导

1. 在 `tests/test_configuration_objects.py` 的五个失败夹具中，用测试局部的占位环境变量为
   带有 TMDB 策略的合法候选补齐部署凭据。沿用原对象写入入口和原断言；不在全套测试预设变量，
   不改发布规则。仓库根执行
   `env -u TMDB_ACCESS_TOKEN -u TMDB_TOKEN .venv/bin/python -m unittest tests.test_configuration_objects`。
2. **原请求回执。** 沿现有单项保存入口，在发布审计中关联当前操作者和该次提交标识，复用
   `GET /api/system/settings/reconcile?submissionId=…` 已有的回执读取。媒体库的「核对当前配置」
   分开呈现原请求是否发布、是否已被后续版本替代，以及现在生效的配置；另一请求碰巧发布相同值
   也不能确认原请求。回执仍不可知时保留待核对，不重发。沿资源库、存储和规则已有核对入口
   核对同一规则；复用现有发布与读取，不新增页面、路由、表或测试工具。
3. **发布后在本页读取新根。** 在 `MediaLibraryFilesPage.tsx` 的成功发布分支，
   根路径或 Storage 改变时，读该媒体库的新根，不把同 ID 的旧目录继续显示为当前内容。
   新根不可读时显示现有读取错误和下一步；准备好目录后只重试读取，不重发保存。
   纯改名仍留在原目录。
4. **确认卡与实际行为一致。** 仅改 `StorageEditDrawer.tsx` 确认步骤的说明与缺凭据提示：
   保存不测试连接，连接可用性用现有「查看」检查；按适用的凭据规则说明如何补齐变量。
   不改确认步骤、布局、提交或诊断。

第 2–4 项待 A 提交合同文件边界修订后实施。需要放行现有单项写入的回执接线及 Web 调用
（`api-client.ts`、现有核对入口，规则表单入口为 `RulesObjectCard.tsx`），
`MediaLibraryFilesPage.tsx` 的保存后目录读取，以及 `StorageEditDrawer.tsx` 的确认文案。
继续使用合同内已有测试文件；若核对时发现必须修改其他文件，先确认对应入口和最小范围。

在已列出的真实浏览器场景补齐：媒体库原请求提交成功但丢包、另一客户端发布不同值后仍查到原请求；
仅另一请求提交相同值时不误认；媒体库改根后不刷新页面即看到新根的读取结果、目录恢复后只读重试；
存储确认卡与保存行为一致。复用 `[Task63.2]` 命令及上述受影响测试交接，不跑全量门禁。

### Slice 63 重评

- **RO-1、RO-2、RO-4：** 63.1 已接受整份 JSON、便携包和损坏 Active 的显式替换；63.2 已证明
  单项本地保存、适用凭据拒绝及快照连续性，但上述反馈、回执与 API 夹具阻止 Task 通过。
  系统设置和自动化保留原本地发布入口，集成回归待做。
- **RO-3：** Webhook 新建与编辑仍被签名测试结果拦住，未交付；显式测试与实际投递按原路径。
- **RO-5：** 63.1 已接受自动首发、重启复用及损坏配置恢复；本次未改变首发路径。

下一步：同一 Task 返工，修正候选后由 B 完成 T4 复核。不规划下一 Task，不进入 A 终审。
