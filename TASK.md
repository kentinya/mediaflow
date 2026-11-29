# NO ACTIVE IMPLEMENTATION TASK

```text
Last Task: PATCH-20261129-3 — 按 NFO 类型合并作品与单集标题
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Reviewed: 19c87829d27dc1d1d78e510bd9731a0ef377ec51..ae8a708048dd994389c2ee85c5ebceea855a0605
Decision: PASS
Authorized bug acceptance complete: YES
Next: NO ACTIVE IMPLEMENTATION TASK
```

- B 在隔离的 Task Base 上复现同名单集 NFO 用「试播集」搜索并进入元数据纠正。候选通过 Files API、
  Worker 和临时 SQLite 的 7 个场景。搜索「无耻之徒」后匹配美版 `34307`，按集号确认 S01E01「试播集」，
  摘要可提交确认。季列表缺失第 1 集时，原文件保留元数据纠正入口。源、目标目录及正式整理结果均保持分析前状态。
- 同一旅程覆盖 `showtitle` 优先级、缺失和空白回退、`tvshow.nfo` 的作品标题，以及结构超限回退。
  NFO、文件名解析、元数据、整理摘要和元数据恢复的五个 Python 套件共 106 项通过。治理检查、变更文件的
  Ruff 与编译检查、`git diff --check` 均通过。
- 复验使用本地 TMDB 响应桩。首次检查可确认摘要时，测试夹具的固定时钟使 Worker 心跳过期。校准夹具时钟后
  相同断言通过。脚本与日志见 `.git/validation-evidence/ae8a7080/b-review/`，实施范围见 `29d213fd:TASK.md`。
