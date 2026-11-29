# Files Page Visual Specification

Status: CURRENT — accepted50 cards, tree removal and loading, Files preparation and Task return,
and Slice 60 shared appearance and scrolling.
Current visual acceptance follows this written specification and actual desktop/narrow journeys.
The obsolete design image is retained only in Git; it is no longer a design or acceptance baseline.
Current route: `/resourcelib/files`; MediaLibrary has its
[separate specification](media-library-page-visual-spec.md). Old library URLs provide route recovery.

This file owns Files/shared-shell composition and controlled visual acceptance, not live work scope.
[SLICE.md](../SLICE.md) and [TASK.md](../TASK.md) identify authorized work under the
[workflow](development-workflow.md); [Progress](progress.md) records large-Slice acceptance.
The [accepted browse correction](https://github.com/kentinya/mediaflow/blob/53bcc0a3d6e6506bec23dfa92aa35e27cc1864f5/TASK.md#patch-20261113-2--b-pass)
records the notice removal, shared list/grid feedback, current-page sorting and session column widths
specified below; it does not reopen an accepted Slice.
The later [toolbar/header correction](https://github.com/kentinya/mediaflow/blob/7ffe380669e50c46da15982a86e14e54228a38d8/TASK.md#patch-20261114-2--b-pass)
records the compact sort status, shared display-settings menu and coordinated header/resize feedback.
Original revision/delivery notes are retained at
`865ebdce47b0b323064fd8e05fbfaa54546e6269:docs/file-page-visual-spec.md`.

## CURRENT — Slice50 弹卡、去目录树与加载体验（PASS / CLOSED）

[Slice50](https://github.com/kentinya/mediaflow/blob/214b69b1e64b24fc22068c2e1760cd1b0c6ac787/SLICE.md) / `V2-UX-009–012` 已于 2026-11-07 通过独立 A 终审。
本节现行呈现替换原 Directory Pane 和 Add/Edit drawer 约束；
其他浏览、命令、真实状态及安全规则保留。旧参考图片已退出当前文档树，历史保留在 Git；
不要求保留与现行约定冲突的树/抽屉布局。

- 文件与媒体库页都删除**页内**左侧目录树及占位，浏览区利用释放宽度；共享 Shell 的
  全局侧栏保留。文件夹、面包屑、上一级/根目录、视图、选择、刷新与分页继续可用，
  共享顶栏仅保留账户入口；错误指引使用仍存在的入口，不新增替代树或顶栏关键词入口。
- 添加/编辑资源库和媒体库均为居中弹卡，遮罩、卡片层级、留白、操作和进出效果以现有
  自动化新建/编辑为基准。按库业务安排字段/步骤，保留准确回填、全部现有字段/隐藏配置、
  checked Active Save、输入/错误/未知核对；原三步侧抽屉的几何不再约束目标布局。
- 两页库编辑/移除菜单及相应确认清楚、美观，含编辑/删除媒体库。普通/危险动作可辨，
  移除配置说明文件保留，现有确认、权限及引用保护不变；不重做条目文件 Delete 业务。
- 两种库都区分库信息加载与选库后的目录读取，使用协调的占位/动画和内容接入；加载未
  返回不显示“未添加/空目录”，真实空/错误/权限/无 Active 可辨。同条件刷新保留内容，
  快速切库/目录不串响应，尊重 reduced-motion。共享切页仅覆盖现有 V2 左侧侧栏入口对应的
  主页面之间，按主页面身份判断；同一主页面内的标签、详情子路由（含其深链）、切库/目录
  及开关弹卡不重播整页切换动画，既有合法局部动效保留。占位仅用于未就绪区域，快速响应/
  有效缓存可直接显示内容，不强制阶段播放或为动画串行请求。

已审视觉证据覆盖桌面 `1536×1024`、`390px` 窄屏、卡片开/关、长名称/路径、菜单普通/危险
状态、键盘/焦点、慢读取/真实空态/失败、快速切换及 reduced-motion；动态效果须实际查看，
不只检查 CSS/截图。以用户八项结果和自动化基准验收，不增加固定像素/动画时长门槛。
下方历史图形锚点仅解释原参考；与本节冲突的树/抽屉几何不再要求，业务与安全规则保留。

## Current Presentation Boundary

The current table presents selection, exact name, type, size and modification time, with applicable
commands in the controlled accessible context menu. No recognition-result/organize-status feedback,
persistent row action buttons or operation column. Backend evidence is not ordinary page authority.
Preserve boundary whitespace exactly and distinguish it visually/assistively; an absent trimmed
sibling stays not-found, without alternate-path guesses.

Refresh reconciles the live listing and selection against Storage so externally removed/moved
directories disappear; no page-local directory tree remains. Keep the selected library/path when valid, or the bounded read-failure and
recovery state when absent. Explicit Files organizing admits its durable task before business
readiness; exact analysis/summary and selected confirmation still precede media mutation.

The Files page has no organizing-history panel in loading, ready or error states. After the header,
library cards/context, the workarea presents directory waiting, live entries or the
directory read error directly. Ordinary browsing does not query/poll organizing history. An unknown
organizing submission still reconciles its exact request before returning to the admitted preparation.
After selecting files and generating a summary, the operator may leave and reopen the original
Task from Task Center's Running/All views. Its `继续整理` action opens the same preparation/summary
above the preserved Task Center list/detail, including after reload or re-authentication while
that work remains continuable. Ended Task details show results and inline file evidence, without
a preparation section or summary/restart buttons.
The canonical `/operations?run=<Task>&dialog=organize` address retains ended work's read-only
history in that same shared dialog. The former standalone receiving page and route are removed;
its old addresses return ordinary not-found. The shared organizer keeps readable space between
status text and its colored border. New organizing starts from ResourceLibrary Files.
A failed file can be selected again without cancelling the failed Task; healthy waiting siblings
retain their old confirmation.
The [manual journey](product-experience.md#manual-organize) owns history read recovery and explicit
new confirmation; original results remain factual. Ordinary-operation status keeps its local modal.

## Shared Library Selector Presentation — 2026-09-24 A Revision

Both library pages show icon/name/selection/menu only on cards: no Storage/root/count/capacity.
Selected context has two labeled fields, `路径` and `状态`. The path is exact and uses `/` for
the root. The state is `已启用` or `已停用` as applicable. Storage is
available in configuration/setup/recovery, not normal browse cards/context. Disabled libraries are
hidden with the existing Web re-enable path. These explicit overrides govern older image labels.

## Selected-card Library Editing — 2026-09-25 A Revision

Selected-card `编辑资源库`/`编辑媒体库` sits beside configuration removal and opens the prefilled
three-step centered card. ID is read-only; name/enabled/Storage/kind-relative root are editable. Save uses
checked atomic Active publication, preserves hidden fields/input/old Active on failure, and never
creates/moves/migrates/deletes media. Ordinary file commands remain separate.

## Scope

The accepted baseline covers the shared themes, Files body/Add/Edit cards, bounded
live browse/selection/common maintenance and ResourceLibrary organization. No browser Upload/Download.
Other pages' business behavior was frozen only for that historical Slice, not every later Contract.
Shared Python API authority, exact source/pin, RBAC, capability/confinement and OrganizerExecutor-only
mutation govern current work. Slice45 accepted complete FileIndex retirement and same-page organizing
analysis/confirmation; former index compatibility/sync obligations are superseded by V2-FILES-005/006.

## Historical Reference State

The retired image's sample state is recorded below only to explain historical labels. It does not
define current fixture values, layout or acceptance. Current Add/Edit uses the centered card and
no directory tree; actual screenshots and interactions are assessed against the written journey.

The reference content is:

- brand: `MediaFlow`;
- brand subtitle: `影视媒体资源管理系统`;
- search: none in the current shared shell; the historical image's field is not a current control;
- signed-in operator: `admin`;
- active navigation item: `文件`;
- selected ResourceLibrary: `source`;
- Storage label: `source-storage`;
- ResourceLibrary path: `/media/incoming`;
- current directory: `Movies / Avatar (2009)`;
- selected item: `Avatar.2009.1080p.mkv`;
- selected total: `1 个文件（12.4 GB）`;
- total entries: `7 个项目`;
- open drawer: `添加资源库`, step `1 基本信息`.

## Layout Anchors

The following written anchors describe the shared layout. They are approximate and
do not impose pixel-identical CSS geometry:

| Region | Reference placement |
|---|---|
| Left navigation | Fixed full-height rail, approximately `208 px` wide |
| Top bar | Begins after the left rail, approximately `58 px` high, with the account control on the right |
| Main page content | Starts below the top bar within the shared content area |
| Page title block | Upper-left of the main content: `文件` followed by the subtitle |
| Header actions | Upper-right: `当前页面操作状态` immediately left of `+ 添加资源库`, with the same style |
| Library selector/context | Shared card strip showing the library name, with separate labeled path and state below |
| Directory pane | Removed by accepted Slice50; no tree or blank placeholder |
| File pane | Full available workarea width, containing breadcrumb, toolbar and table |
| Selection footer | Full-width strip below the directory/file work area |
| Add/Edit library card | Centered bounded overlay with header, three-step form and reachable footer |

Verify the title card, controls, action states and selected-library fields in cinema dark and
translucent light. Scroll the Add/Edit and operation-status bodies with their header and footer in
view. In a long grid, scroll to the last item and use its selection control. In Copy and Move, scroll
the dialog body and verify the underlying list stays in place and focus returns on close.
[Shared appearance and scroll behavior](product-experience.md#web-entry-and-local-appearance)

## Visible Elements

### Shell

The Files screenshot must show the replacement shared V2 shell in the following visual order:

1. MediaFlow brand block at the top of the left rail.
2. Navigation items, in order:
   `探索`, `文件`, `媒体库`, `存储管理`, `整理规则`, `自动化`, `任务中心`, `通知`, `系统设置`.
3. `文件` is the only active navigation item.
4. No fabricated system-capacity or usage block is rendered at the bottom of the left rail.
5. The top bar contains only the `admin` account control.

The shell must not acquire a second Files-only navigation model. The same shell and ordered
navigation frame every V2 route; Files adds no keyword field to the shared top bar.
Icons, spacing, selected-state backgrounds and alignment follow the current shared shell.
Exact glyph artwork, rasterization and CSS measurements may differ. The current
product boundary intentionally removes the reference-only `系统存储` usage block because no
supported authoritative capacity source exists; adding one is outside Slice 37.

### Page Header and ResourceLibrary Summary

The main content shows:

- heading `文件`;
- subtitle `浏览资源库中的文件，选择需要整理的文件。`;
- primary button `+ 添加资源库`;
- selected context with `路径` showing the configured path and `状态` showing the current enablement.

### Directory Navigation

Slice50 removes the page-local directory tree and its placeholder. Open folders from the live
listing and use exact breadcrumbs, parent/root navigation, search, view switching, refresh and
bounded paging. The global navigation rail remains. Old tree geometry belongs only to the
historical Git record and is not current acceptance.

### File Pane

The file pane shows the breadcrumb and controls:

- breadcrumb: home icon, `/`, `Movies`, `Avatar (2009)`;
- button `刷新`;
- list view selected;
- grid view available but not selected.

The written composition applies to the closed, non-hover success state. Hover, focus, pressed and
selected states use a light background change without moving the row, and selection remains
distinct while hovered. Single-entry commands are exposed through a controlled context menu opened
by right-click, the Context Menu key or `Shift+F10`; keyboard and touch users receive an equivalent
focusable action entry, so right-click is not the only discoverability path. Folder names/icons and
non-checkbox row areas open folders on left click, while the context menu retains an explicit `打开`
item. No persistent row action buttons or operation column are rendered.

The table columns are exactly (current presentation boundary — see above):

```text
选择 | 名称 | 类型 | 大小 | 修改时间
```

The header uses one quiet pale surface with a soft bottom edge; the name column stays flexible and
the other columns keep readable spacing without an arbitrary maximum table width.

Name and size headers are buttons that order only the already loaded page. The toolbar keeps a
compact `当前页排序：…` status and a `显示设置` menu whose `恢复默认顺序` entry resets only the order;
the initial state reads `默认顺序` without naming an implementation. Clicking a field starts
ascending and the next click reverses it; the active direction stays beside the label, while an
inactive direction appears on hover or keyboard focus. Equal values keep an exact-path tie-break,
directories do not pretend to have a zero-byte size and appear after real files in size order.
Sorting never requests another page or changes the cursor, selection or a row's command path. The
same order is used by list and grid views.

The four data columns expose a focusable boundary handle for pointer dragging, `ArrowLeft`/
`ArrowRight` keyboard adjustment, and the same `显示设置` menu's `恢复默认列宽` entry (double-click a
handle also resets the widths). The order and width entries are disabled at their own default and
reset independently; the width entry is absent in grid view. Widths
are session-only and survive directory, paging, refresh and list/grid changes. Once widths are
user-set the table is exactly as wide as its five columns, so the visible boundary follows the
announced width and leftover pane space stays outside the table (the default layout still fills the
pane). Dragging never sorts, selects or opens an entry; narrow screens keep any horizontal overflow
inside the table scroller.
The selection checkbox and grid tile share the exact path selection, and the grid offers the same
select-all/clear entries with a visible selected tile state.

The historical sample rows (not fixed current acceptance data) are:

| Name | Type | Size | Modified |
|---|---|---:|---|---|
| `Avatar.2009.1080p.mkv` | `视频` | `12.4 GB` | `2024-01-15 10:30` |
| `Avatar.2009.nfo` | `其他` | `4 KB` | `2024-01-15 10:30` |
| `sample.jpg` | `图片` | `1.2 MB` | `2024-01-15 10:30` |
| `Subtitles` | `文件夹` | `-` | `2024-01-15 10:30` |
| `Behind.The.Scenes.mkv` | `视频` | `2.1 GB` | `2024-01-14 08:20` |
| `Poster.jpg` | `图片` | `856 KB` | `2024-01-14 08:20` |
| `fanart.jpg` | `图片` | `1.5 MB` | `2024-01-14 08:20` |

The capability reference recognitions and business statuses that produced the earlier `识别结果` and
`整理状态` columns remain backend evidence, but the current Files presentation does not render them.

The first row is checked. Its type icon and selection retain the reference grouping and recognizable
alignment. Exact icon artwork and cell measurements may differ. The closed table has no action
button; command styling appears only inside the controlled context menu.

For an authorized eligible entry, the controlled context menu exposes applicable `打开`,
`重命名`, `复制`, `移动`, `删除` and, for an allowlisted bounded text file, `编辑` actions.
Folder entries include `打开`, `重命名`, `复制`, `移动` and `删除`; ResourceLibrary media entries
may include `整理`, while MediaLibrary entries never include Organize. Unsupported operations are
omitted or disabled with a reason. Opening a folder by left click remains available without an
inline button.
Opening a direct-action dialog must not disturb the underlying listing context when the menu is
closed. Unsupported operations are omitted or disabled with a reason.

### Common File Actions

- `新建文件夹` creates one valid directory in the selected ResourceLibrary-relative location and
  never replaces an existing entry.
- `新建文本文件` creates one bounded allowlisted text file and enters the same stale-safe text
  editing flow; it cannot create arbitrary binary/media content.
- `重命名` edits one basename within the same ResourceLibrary/Storage. It rejects path separators,
  root rename and existing-target overwrite, then refreshes the live listing on known success.
- `复制` and `移动` accept one item or a bounded selection and open a ResourceLibrary-confined
  destination picker. Same-Storage actions use advertised native capability. Cross-Storage Move is
  explicitly shown as Copy, verify, then source Delete; failed verification preserves the source and
  partial outcomes remain visible per item.
- `删除` accepts one item or a bounded selection. Non-empty directories receive a lightweight
  bounded item/size impact summary and one explicit permanent-effect confirmation; ResourceLibrary
  roots and unbounded recursion are never deletable.
- `编辑` supports only size-bounded, allowlisted text files. Save is the explicit overwrite
  intent for the exact loaded version; binary, oversized, invalid-encoding or stale content fails
  without writing.
- These actions use a direct backend command rather than Recognition/Metadata/Naming/
  Classification/Organize Preview ceremony. They still enforce RBAC, selected Active
  ResourceLibrary confinement, Storage capability, limits, stale/conflict checks and audit. Every
  mutation goes through `OrganizerExecutor`. No uncertain mutation is
  automatically retried and no operation silently falls back.

### Selection Footer

The footer shows, from left to right:

- `已选择 1 个文件（12.4 GB）`;
- primary button `批量整理`;
- secondary button `取消选择`;
- right-aligned `共 7 个项目`;
- previous-page control, page `1`, next-page control.

The footer remains visible in the reference state and must not collapse, wrap or move the
pagination into a second row at the reference viewport.

### Add/Edit ResourceLibrary Card

Explicit Add/Edit opens a centered bounded card over the full-width listing. It contains:

- title `添加资源库`;
- close control at the upper-right;
- vertical steps:
  - active `1 基本信息`;
  - inactive `2 存储位置`;
  - inactive `3 确认`;
- active panel title `基本信息`;
- helper text `设置资源库的基本信息`;
- required field `名称 *`;
- placeholder `例如：115电影`;
- helper text `请输入易于识别的名称`;
- required field `资源库 ID *`;
- placeholder `例如：source`;
- helper text `仅支持小写字母、数字、连字符，创建后不可修改`;
- step 2 shows the bound `Storage` and a safe Storage-relative resource root path;
- step 3 shows the complete ResourceLibrary candidate and the activation impact;
- field label `状态`;
- enabled toggle and label `启用`;
- helper text `关闭后将在资源库列表中隐藏，但不会删除数据`;
- bottom buttons in the reference step-1 state are `取消` and `下一步`; the final step replaces
  `下一步` with `保存`.

The card owns ResourceLibrary creation/editing. MediaLibrary uses its separate page with the same
presentation. Preserve all existing fields, immutable Edit ID and hidden configuration, checked
Active publication and exact readback. A slow Edit read keeps the card stable; no candidate can be
submitted before its exact projection/fence arrives. Unknown Save retains its submitted input and
explicit current-configuration verification across allowed close/reopen; no automatic resubmission.
The stepper, labels, bounded internal scroll and footer remain usable on desktop/narrow layouts.

The final `保存` action submits the complete ResourceLibrary candidate. The backend uses the
current Active configuration as its base, runs the existing configuration validation and checked
activation flow, and makes the new immutable Active runtime available on success. The operator does
not perform a separate Validate or Activate action in this card. Any validation, dependency,
Storage check, activation or runtime-load error rejects the save and preserves the previous Active
configuration; the page must not present the ResourceLibrary as saved when activation failed.

## Journey Contract

The current page completes one vertical journey:

| Stage | Files page contract |
|---|---|
| Goal | Browse and fully manage common file operations in configured ResourceLibraries, create a ResourceLibrary, or choose media to organize |
| Entry | Select `文件` from the shell or open `/resourcelib/files` |
| Visible state | Shared shell, ResourceLibrary cards, exact breadcrumbs and full-width file table, common commands/progress, selection footer and explicit Add/Edit card; truthful library/directory loading |
| Action | Browse, select, refresh, switch view, Create Folder/Text File, Rename/Copy/Move/Delete/Edit eligible content, organize selected media or complete the local add-library flow |
| Success | Common actions refresh from live Storage with independent outcomes, selected organize action remains clear, a saved ResourceLibrary is Active/browseable, and the page follows the current written composition |
| Failure | Read, permission, capability, path, limit, stale/conflict, partial transfer, malformed-data or activation failure is shown on the affected item without fabricated success or uncertain replay |
| Recovery | Retry safe reads, return to root, correct input/destination, reload stale text, inspect partial items, reconfirm a current delete/replace, select another library or correct and resubmit a failed ResourceLibrary save |

Viewing, refreshing, browsing and selecting are read-only. Common mutation commands are
explicit and do not start merely by viewing or selecting. Any organize action continues
through its admitted task's analysis/plan summary, explicit selected execution and backend authority
boundaries. Ordinary operation history/results/controls reopen in the centered `当前页面操作状态`
modal after close/reload/reconnect/service restart, scoped to the originating library and kind;
closing neither cancels nor replays work. The Files page must
never use FileIndex to enumerate physical entries, resolve a selected path, construct source
authority, expose credentials or grant execution authority, and it does not present
recognition/business-status feedback. After a terminal Organize or direct file-operation result,
durable Task/results remain the outcome authority and live Storage refresh supplies directory state.
There is no FileIndex sync/reconciliation consumer; result/display failure never replays Storage mutation.

## Acceptance

The following current obligations consolidate accepted37/38/45/46/50; Slice50 replaces only the
selected old tree/drawer geometry and adds the accepted motion/loading/stability behavior. Historical index-sync and
Upload/Download delivery facts remain in the original Git closures; neither is a current feature:

1. Inspect actual desktop `1536 x 1024`, narrow and short-window screenshots and interactions
   against the current written composition and journey. Verify readable hierarchy, spacing,
   labels, complete controls and usable dialogs; no comparison with the retired design image is required.
2. The required visible Chinese labels, truthful values, selected states, card state and control
   order are present. Historical sample names/counts/paths are not fixed acceptance data.
   Dense table cells may use bounded ellipsis when the complete underlying
   value remains available to assistive technology and the item/action is unambiguous.
3. The old dark horizontal shell is replaced by the reference light shared shell across V2 without
   creating a Files-only navigation model or breaking existing route/auth/deep-link behavior.
4. The page has bounded loading, empty, unauthorized, forbidden, unavailable and malformed-data
      states with action-oriented recovery; error states do not rewrite the reference success state.
5. `+ 添加资源库` creates a ResourceLibrary, and final `保存` invokes backend validation and
      activation as one user action; any error rejects the save and preserves the previous Active.
6. Live Storage supplies the file list; FileIndex/automatic index sync are absent. Explicit Files
   organizing creates a task before business resolution, with exact summary/selected confirmation
   before mutation. Ordinary operation status/results reopen locally without a center handoff or replay.
7. Create Folder/Text File, Rename, Copy, Move, Delete and bounded text Edit
   complete through direct, low-friction backend-authoritative commands with explicit destructive/
   overwrite intent, bounded selection/recursion, partial-outcome recovery and
   `OrganizerExecutor`-only mutation. No browser Upload/Download is offered.
8. Non-Files V2 journeys work inside the shared shell. See [current Web routing](product-experience.md#v2-operator-web).
9. The implementation contains no unrelated provider, Storage-adapter or identity-system change;
      focused direct-file, ResourceLibrary activation and post-mutation reconciliation behavior
      stays within the revised Files journey.

Historical browser evidence, visual differences, Task history and final review remain in Git at
the accepted ranges listed in [Progress](progress.md). Root Slice is the current Contract, not the
old closure packet. This document does not select the next Slice or change its product boundaries.
