# MediaFlow

**自托管的电影和剧集整理工具。** 从资源库选择文件，预览目标文件名、目录和冲突，确认后将影片和相关附件整理到媒体库。也可以为指定目录设置定时任务。

[快速开始](#-快速开始) · [第一次整理](#第一次整理) · [自动化与通知](#自动化与通知) · [源码运行](#使用-python-源码) · [文档索引](docs/README.md)

## ✨ 功能

- **接入存储**。支持本地目录、OpenList、SMB 和 S3 兼容存储（含 Cloudflare R2）。[查看挂载方式和依赖](#配置来源和目标存储)
- **识别影片**。从文件名、目录和 NFO 提取线索，用 TMDB 匹配电影或剧集。可以为不同来源设置独立的识别条件。
- **按规则归档**。选择目标媒体库，自定义分类目录和命名模板。按存储能力选择复制、移动、硬链接或软链接，可一并整理字幕、海报和 NFO。
- **逐项复核**。在「文件」里查看整理方案，选定本次要执行的项目。在「任务中心」查看逐文件结果，处理识别、元数据、分类和冲突问题。
- **定时运行**。在「自动化」设置计划或手动运行一次，在「通知」配置签名 Webhook 并查看投递结果。

例如，`流浪地球.2019.1080p.mkv` 匹配到《流浪地球》（2019）后，使用命名模板 `{title} ({year}).{ext}`，方案中的目标文件名为 `流浪地球 (2019).mkv`。

## 🚀 快速开始

### 使用 Docker Compose

以下步骤以 Linux 主机全新安装为例，需要 Git、Python 3、Docker 和支持 `--wait` 的 Compose。镜像内已包含 Web 界面。已有数据库请先查看[版本与恢复范围](docs/deployment.md#boundary)。

**1. 准备启动配置**

```bash
git clone https://github.com/kentinya/mediaflow.git
cd mediaflow
python3 scripts/make_deployment_config.py --output config/mediaflow.json
install -m 0600 deploy/mediaflow.env.example .env.mediaflow
```

只想先浏览界面，可以直接启动。使用 TMDB 探索或匹配影片时，先在 `.env.mediaflow` 填写 `TMDB_ACCESS_TOKEN`。日后修改服务凭据，请重启对应服务。

**2. 启动服务**

```bash
sudo chown 10001:10001 .env.mediaflow
sudo chmod 0440 .env.mediaflow
docker compose up -d --build --wait
docker compose ps
```

默认启动 API、Worker、Scheduler 和 Notification Worker。API 在空数据库中自动发布初始配置。数据保存在挂载到 `/data` 的本地卷中，默认没有挂载媒体目录。

**3. 创建管理员**

在部署主机领取一次性设置码。打开 <http://127.0.0.1:8080/>，在 15 分钟内输入设置码并创建管理员。

```bash
docker compose exec -T api python -m mediaflow.host_operations issue-setup-code
```

默认仅监听宿主机回环地址。远程访问和端口调整见[网络与反向代理](docs/deployment.md#build-and-start)。忘记密码时，在主机上将下方的 `<登录名>` 换成实际账号，领取重置码后回到登录页找回密码。

```bash
docker compose exec -T api python -m mediaflow.host_operations issue-reset-code --username '<登录名>'
```

## 第一次整理

### 配置来源和目标存储

使用 Docker Compose 时，在项目根目录的 `.env` 中加入以下设置。将示例路径换成主机上已有的两个目录，确保容器用户（默认 UID/GID 为 `10001:10001`）能读取来源、写入目标。

```dotenv
COMPOSE_FILE=compose.yaml:compose.media-mounts.yaml
MEDIAFLOW_SOURCE_MEDIA_ROOT=/srv/media/incoming
MEDIAFLOW_TARGET_MEDIA_ROOT=/srv/media/organized
```

运行 `docker compose up -d --wait` 应用[媒体挂载配置](compose.media-mounts.yaml)。在「存储管理」添加两条本地存储，根目录填写下表中的**容器路径**。

| 用途 | 主机目录示例 | 容器路径 | 存储权限 |
| --- | --- | --- | --- |
| 待整理文件 | `/srv/media/incoming` | `/media/incoming` | 只读 |
| 整理结果 | `/srv/media/organized` | `/media/organized` | 可写 |

仅使用远程存储时，可跳过本地目录挂载，直接在「存储管理」配置来源和目标。默认镜像包含 OpenList 依赖。SMB 和 S3 兼容存储分别需要安装 `smb` 和 `s3` 可选依赖，见[源码运行](#使用-python-源码)和[存储配置](docs/configuration.md#storage-configuration-model)。

### 从一个文件开始

1. 在「文件」点「添加资源库」，选择来源存储。在「媒体库」点「添加媒体库」，选择目标存储。
2. 在「[整理规则](docs/product-experience.md#recognition-and-rules)」配置元数据策略、命名规则、分类规则和整理策略。上面的来源目录为只读，整理方式选「复制」。
3. 在「识别配置」设置匹配条件，选择上一步的四项配置和目标媒体库，勾选「启用配置」并保存。
4. 回到「文件」，在一部影片旁点「整理」。要同时处理多个文件或文件夹，勾选后点「批量整理」。
5. 核对目标路径、附件和冲突，确认要整理的项目。打开任务详情查看每个文件的结果，再到「媒体库」检查目标目录。

遇到识别、元数据、分类或冲突问题时，从「任务中心 → 需要处理」打开对应文件，修正后重新分析并确认。若显示「效果未确认」，先核对来源和目标的实际文件。[手动整理与恢复](docs/product-experience.md#manual-organize)

### 按番号整理 JAV

推荐先在「整理规则 → 元数据策略」选择 **LibreDMM**，查询类型选「仅电影」。在「单项测试 → 查询指定媒体」
输入一个完整番号验证站点，然后把策略绑定到 JAV 识别配置，从「文件」批量整理。LibreDMM 不用填写 javinfo Key。
选择 **LibreDMM → javinfo 多片库** 时，要按下方配置 Key；只有 LibreDMM 明确查无此作品才会补查，
补查成功可能计费。组合策略的最多 Provider 请求数至少设为 2，才有补查额度。

不设置站点时使用 `https://www.libredmm.com`。要换站，在 API 和 Worker 共用的部署文件
`.env.mediaflow` 中设置 `LIBREDMM_BASE_URL=https://你的站点域名` 后重启两者；
只填 HTTPS 根地址，不填 API 路径。站点须支持新版 `GET /api/v1/movies/{番号}`，不兼容旧版路由，
也不会在出错时自动切换站点。

如需直接查 javinfo：

1. 在 [javinfo](https://docs.javinfo.dev/docs/quickstart) 创建 API Key，将它写入部署凭据文件
   `.env.mediaflow` 的 `JAVINFO_API_KEY`，然后重启 API 和 Worker。所有片库共享该 Key；
   [成功查询可能计费](https://docs.javinfo.dev/docs/rate-limits)，连通性测试免费。只发送番号，
   不上传视频、文件名或路径。
2. 在「整理规则」新建元数据策略，元数据服务选 `javinfo · 多片库`，查询类型选「仅电影」。
   普通番号一次查 FANZA、JavBus、JavDB；FC2 番号一次查 JavDB、Javarch，不用分开配置或分批整理。
   如需只查指定片库，仍可选择 FANZA、JavBus、JavDB 或 Javarch；已有策略不变。
   为 JAV 建独立识别配置，例如按专用来源目录匹配，再绑定该策略和目标媒体库。
   命名可用目录 `{provider_id}`、文件名 `{provider_id}.{ext}`，保留番号。
   想把同前缀的作品放在一起时，在分类规则的「归档方式」中选择「按番号归档」，在命名规则中关闭
   「为每部电影创建子目录」，保留文件名模板 `{provider_id}.{ext}`。例如 `ABC/ABC-123.mkv`、
   `ABC/ABC-456.mkv`；分类规则可另填「上级目录」增加一层，例如 `JAV/ABC/`。
3. 在 Files 选中文件并点「批量整理」，核对目标后再确认。文件名如 `ABC-123.1080p.mkv`
   或 `FC2-PPV-1234567.mkv` 只接受一个完整番号。含有多个番号或查无结果的文件保持原样；
   在元数据修正中输入一个番号再搜索。命中的片库会在整理预览中显示；查无结果不会逐库重试。

## 自动化与通知

| 入口 | 可以做什么 |
| --- | --- |
| [自动化 → 任务列表](docs/product-experience.md#automation) | 选择资源库或子目录，设置执行频率。新建任务默认停用。对已保存任务确认「运行一次」不会改变定时计划。 |
| [自动化 → 执行记录](docs/product-experience.md#automation) | 按任务、触发方式、流程结果或时间筛选，展开记录分别查看流程和文件结果。「已受理」只表示系统接受了运行请求。 |
| [通知 → Webhook](docs/product-experience.md#notifications) | 添加 HTTPS 地址、签名密钥的环境变量名和订阅事件。保存后在对应行点「发送测试」。 |
| [通知 → 投递记录](docs/product-experience.md#notifications) | 浏览全部状态的投递，打开详情核对结果，按提示恢复符合条件的单条投递。 |

整理规则、存储管理、通知和自动化的清单都支持向下滚动加载。保存成功后若提示「清单读取失败」，点「重新读取」只会更新清单，不会重复保存。[清单加载、保存和重试](docs/product-experience.md#shared-feedback-and-list-refresh)

## 使用 Python 源码

需要 Python 3.11–3.13 和 Node.js 22.13+（22.x）。在仓库根目录执行以下命令，示例使用 Python 3.13。需要 SMB 或 S3 时，将安装参数改为 `'.[tmdb,openlist,smb,s3]'`。

```bash
python3.13 -m venv .venv
.venv/bin/pip install -e '.[tmdb,openlist]'
npm --prefix web ci
npm --prefix web run build
mkdir -p .mediaflow
.venv/bin/python scripts/make_deployment_config.py \
  --output config/mediaflow.json \
  --database-path "$PWD/.mediaflow/mediaflow.sqlite3"
```

在每个终端进入仓库根目录，先设置相同的配置文件和数据目录。需要 TMDB 时，也将 `TMDB_ACCESS_TOKEN` 传给相关服务。

```bash
export MEDIAFLOW_CONFIG="$PWD/config/mediaflow.json"
export MEDIAFLOW_DATA_DIR="$PWD/.mediaflow"
```

在第一个终端启动 API，打开 <http://127.0.0.1:8787/>。

```bash
MEDIAFLOW_API_HOST=127.0.0.1 MEDIAFLOW_API_PORT=8787 \
  .venv/bin/python -m mediaflow.resident_entry api
```

开发前端时，可在 `web/` 运行 `npm run dev`；Vite 将 `/api` 代理到这个本地 API。

首次使用时，在另一个终端运行 `.venv/bin/python -m mediaflow.host_operations issue-setup-code`，回到网页创建管理员。找回密码时改用 `.venv/bin/python -m mediaflow.host_operations issue-reset-code --username '<登录名>'`。

要执行整理任务，还需在独立终端启动 Worker。定时任务和 Webhook 投递各有独立的常驻服务。源码运行时，本地存储根目录填写进程可访问的主机绝对路径。

| 服务 | 启动命令 |
| --- | --- |
| 整理、文件夹发现和文件传输 | `.venv/bin/python -m mediaflow.resident_entry worker` |
| 触发定时任务 | `.venv/bin/python -m mediaflow.resident_entry scheduler` |
| 投递 Webhook | `.venv/bin/python -m mediaflow.resident_entry notification-worker` |

## ⚙️ 常用配置

| 位置 | 用途 |
| --- | --- |
| `config/mediaflow.json` | 指定 SQLite 数据库路径。业务配置可在网页中管理，也可参考[配置示例](config/strategy.example.json)。 |
| `.env` | Compose 项目设置，包括宿主端口 `MEDIAFLOW_API_PORT`、挂载文件和主机目录。容器内 API 固定监听 8080。 |
| `.env.mediaflow` | Compose 挂载的服务凭据文件。可设置 `TMDB_ACCESS_TOKEN` 和 Webhook 引用的密钥。 |
| [系统设置 → 配置工具](docs/configuration.md#system-settings-web) | 查看生效配置和诊断，导入或下载完整配置包。 |
| [系统设置 → API 令牌](docs/deployment.md#script-api-tokens) | 给访问 `/api/*` 的脚本签发只读或管理员令牌。 |

通过 [`GET /health`](docs/deployment.md#health-and-readiness-signals) 查看 API 进程和首次设置状态。停机备份与恢复请使用[同版本恢复流程](docs/release.md#offline-restore-procedure)，保留原库和备份，恢复到新的数据库文件。

## 📚 文档与开发

[配置说明](docs/configuration.md) · [部署指南](docs/deployment.md) · [用户操作](docs/product-experience.md) · [任务中心](docs/task-center-page-spec.md) · [存储验收](docs/storage-acceptance.md)

[架构](docs/architecture.md) · [需求](docs/requirements.md) · [V2 需求](docs/v2-requirements.md) · [构建与发布](docs/release.md) · [开发约束](AGENTS.md) · [开发流程](docs/development-workflow.md)

`main` 是当前开发分支，版本定义在 [pyproject.toml](pyproject.toml)。

## 许可证

MediaFlow 采用 [MIT 许可证](LICENSE)（SPDX：`MIT`）。第三方依赖仍遵循各自的许可证。
