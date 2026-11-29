# Task PATCH-20261129-3 — 按 NFO 类型合并作品与单集标题

用户已授权启用本独立修复。Developer 实施并完成受影响检查后，交 B 独立复核。
[独立小修流程](docs/development-workflow.md#31-independent-minor-bugs)

```text
Task ID: PATCH-20261129-3
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: PLANNED
Task Base: 19c87829d27dc1d1d78e510bd9731a0ef377ec51
Difficulty: Low
Test Level: T3
Planner / Reviewer: B
Implementation Authorization: USER AUTHORIZED
```

启用前 `main` 的 HEAD 即上述 Task Base，工作区仅有 `TASK.md` 草案，暂存区干净，工作区和 Git 可写，治理检查通过。
上一独立任务 `PATCH-20261129-2` 的验收及浏览器复跑记录见 `19c87829:TASK.md`。

### 目标与现有行为

从资源库 Files 发起《无耻之徒》（2011）单集整理时，共享分析用剧名查找剧集。Provider 验证季集后，
原文件进入可核对的整理摘要，再由用户显式确认。若作品或季集仍无法匹配，在整理弹窗或任务中心原文件的
「元数据 → 修正作品搜索」更正查询或选择正确作品，保存并重新分析，再核对摘要。

调查在 `main` 的上述 Base 上用本地 TMDB 响应桩复现，工作区和暂存区干净，工作区与 Git 可写，治理检查通过。
`merge_nfo()` 将单集 `<title>`「试播集」写进 `title_candidate`，将 `<originaltitle>` `Pilot` 加入作品候选，
解析器当前也未读取 `<showtitle>`。结构超限的样例触发 `INVALID_NFO` 后保留「无耻之徒」，同一流程可以匹配
`34307` 并在第一季中确认第 1 集。适用 `REQ-PARSE-002/004`、`REQ-META-002/005/007/008` 和
`V2-OPS-017/020–022`。参见 [解析要求](docs/requirements.md#parser-requirements)、
[元数据要求](docs/requirements.md#metadata-requirements)、
[手动整理旅程](docs/product-experience.md#manual-organize) 和 [共享处理链](docs/architecture.md#processing-pipeline)。

### 实施范围与步骤

1. 在 `NfoParseResult` 增加可选的 `show_title`，在 `NfoParser` 读取 `episodedetails` 的显式 `<showtitle>`。
   沿用现有文本规范化和 XML 限制，空白 `<showtitle>` 与缺失按同一规则处理。
   [领域模型](mediaflow/domain/parser.py) · [NFO 解析](mediaflow/application/nfo_parser.py)
2. 在 `merge_nfo()` 按根元素选取作品标题。`movie`、`tvshow` 继续合并 `<title>` 和 `<originaltitle>`。
   `episodedetails` 优先合并非空 `<showtitle>`，缺失时沿用文件名或目录已有的剧名。将单集标题和原标题
   记录为独立的 `ParseEvidence`，使作品主标题、原标题、备选标题和作品标题冲突只反映作品证据。
3. 复用现有 TV 搜索、剧集详情和季集验证，从 Provider 的季列表按集号选取实际单集。扩充共享分析回归，
   用真实 `TMDBProvider` 和本地假传输检查请求与最终身份。[NFO 测试](tests/test_nfo_parser.py)

范围限于标题解析、合并与回归，沿用 NFO 发现顺序、XML 边界、年份、季集号、ID 合并、匹配评分与恢复规则。
历史结果和媒体文件处理遵循现有任务及显式确认流程。

### 验收

- [ ] `无耻之徒.2011.S01E01.mkv` 与同名有效单集 NFO 含 `<title>试播集</title>`、
  `<originaltitle>Pilot</originaltitle>`、`<showtitle>无耻之徒</showtitle>` 和季集号 1/1。
  断言实际 `search/tv` 的 `query` 是「无耻之徒」且年份为 `2011`，随后请求 `tv/34307` 和
  `tv/34307/season/1`。季列表先返回第 2 集，再返回第 1 集，最终身份是美版 `34307`、S01E01「试播集」。
- [ ] 缺失或空白的 `<showtitle>` 沿用已有作品标题，覆盖文件名提供剧名和目录提供剧名两种输入。
  另用不同的文件名验证显式 `<showtitle>` 的优先级。
  断言两个单集标题保留为单集证据，作品原标题、备选标题及作品标题冲突仅反映真正的作品证据。
- [ ] `tvshow.nfo` 的 `<title>` 仍可替换不同的文件名标题并成为实际 TV 搜索词，电影 NFO 保持原有标题和原标题行为。
- [ ] Provider 的季列表只有第 2 集时，即使 NFO 写了第 1 集标题，也返回 `metadata_mismatch`。
  未通过 XML 限制的 NFO 保留拒绝警告并回退到本地解析，分析期间 Storage mutation 为零。

### 验证分工

**Developer** 先在 Base 复现错误查询，再执行新增和受影响测试。下列命令在仓库根目录执行。

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_nfo_parser.py'
.venv/bin/python -m unittest discover -s tests -p 'test_media_parser.py'
.venv/bin/python -m unittest discover -s tests -p 'test_metadata.py'
.venv/bin/ruff check mediaflow/domain/parser.py mediaflow/application/nfo_parser.py tests/test_nfo_parser.py
.venv/bin/ruff format --check mediaflow/domain/parser.py mediaflow/application/nfo_parser.py tests/test_nfo_parser.py
git diff --check
```

**B** 对 `Task Base..候选 SHA` 独立复现同名 NFO 的查询与季集身份，核对上述验收和测试结果。
用临时源/目标根、SQLite 与假 Provider 经 Files 的真实 API/Worker 分析入口抽验该样例，
核对可确认计划中的剧集和单集身份、缺集时同一文件的元数据恢复入口，以及分析零写入。
`T3` 覆盖 Storage 读取、解析合并、Provider 查询和现有任务投影之间的集成。

```sh
python3 scripts/check_governance.py
.venv/bin/python -m unittest discover -s tests -p 'test_manual_organize_preview.py'
.venv/bin/python -m unittest discover -s tests -p 'test_task_item_metadata_search.py'
git diff --check
```
