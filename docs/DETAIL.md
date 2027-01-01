# dsh-memory-files 设计细节

## 1. 分层

- **全局记忆**：跨工作区共享的规则、偏好、通用参考资料。全局条目必须去项目化，不携带项目名、路径、IP、账号、Bug 号、项目专属字段。
- **项目记忆**：某个 DSH 工作区项目专属的事实、环境、决策、记录；按 DSH 项目 ID 隔离，不注入到其他项目（同一目录下的不同项目也互不可见）。
- **工作区规则**：由 DSH 原生 `AGENTS.md` / `CLAUDE.md` 加载机制与插件按工作区独立生成/注入的「工作区规则索引」共同承担；插件生成的是独立的 `<工作区规则目录>/<项目标题-工作区ID>/rules.md`（默认 `<root>/workspace-rules/<项目标题-工作区ID>/rules.md`，不在项目记忆目录内），按工作区 ID 隔离、只含全局与本工作区项目记忆的索引/主题/触发词（不存正文），并在 system prompt 中声明为强制遵守索引；不修改工作区 `AGENTS.md`，不把记忆当作执行层拦截。

优先级为：用户当轮最新指令 > 工作区规则（`AGENTS.md` 硬规则 + 插件工作区规则索引）> 项目记忆 > 全局记忆 > 模型默认行为。工作区规则索引命中触发词/主题时必须按索引读取正文并执行，索引摘要不等于已读正文。

## 2. 存储布局

```
<root>/
├─ global/
│  ├─ MEMORY.md
│  └─ <name>.md
├─ projects/
│  ├─ <项目标题>-<workspaceId>/   # 已关联 DSH 项目（标题+ID，一眼可辨项目）
│  │  ├─ project.json       # id/title/mainDirectory/updatedAt
│  │  ├─ MEMORY.md
│  │  └─ <name>.md
│  └─ <cwd-slug>/          # 未关联 DSH 项目时的回退及旧 Qoder 目录
│     ├─ MEMORY.md
│     └─ <name>.md
└─ workspace-rules/          # 工作区规则独立目录（不在项目记忆目录内）
   ├─ <项目标题>-<workspaceId>/   # 已关联 DSH 项目的工作区
   │  ├─ rules.md            # 工作区规则索引（每个工作区独立一个文件夹）
   │  └─ state.json          # 增量同步状态（文件签名/主题/触发词）
   └─ cwd-<cwd-slug>/        # 未关联 DSH 项目、按 cwd 回退的工作区（与 DSH 项目文件夹区分）
      ├─ rules.md
      └─ state.json
```

`<root>` 默认 `$DSH_HOME/memory`。

**DSH 项目模式（首选）**：通过可选服务 `workspaceRegistry.resolveBySession(sessionId)` 解析会话所属的 DSH 工作区项目（侧栏中的工作区）；同一目录下可以建多个项目，各自按项目 ID 拥有独立记忆。当前会话未命中时尝试 `header.parentSession` 让子会话继承父项目。项目元数据在首次写入时落到 `project.json`。目录名为 `<项目标题>-<工作区 ID>`：标题取自工作区注册表（优先于 `project.json` 中的 title）经清洗后与 ID 拼接，清洗规则为 `\/:*?"<>|` 替换为 `-`、去首尾空白与末尾点、超长截断并保留 `-<ID>`，标题为空则只用 `<工作区 ID>`；隔离仍按工作区 ID。旧版纯 `<工作区 ID>` 目录在解析/扫描/迁移时自动改名并同步修正 `project.json`、`state.json`、`rules.md` 中的路径；重命名项目后下次解析时目录随之改名。

**cwd slug 回退（兼容）**：未关联 DSH 项目的会话由 `header.cwd` 得出目录名：`:`、`\`、`/` 分别替换为 `-`，不折叠连续 `-`。因此 `E:\Qoder\Ray` → `E--Qoder-Ray`，与旧 Qoder 目录名兼容。查找时从 cwd 起向上逐级匹配已存在的 `projects/<slug>`，未命中则用 cwd 自身 slug。旧 `E--Qoder-Ray` 记忆不会自动挂到同名/新 DSH 项目，需显式迁移。

## 3. 条目格式

```markdown
---
name: feedback-example
description: 索引中显示的一句话描述
metadata:
  type: feedback
---

# 标题

正文……
```

- `type` 允许：`user`、`feedback`、`project`、`reference`。`scope=global` 未指定时默认 `reference`；`scope=project` 未指定时默认 `project`。
- frontmatter 解析为轻量实现：支持 BOM、`name`、`description`、`metadata.type` 与顶层 `type`、`triggers`（inline 列表或多行 `- item`）、带引号或不带引号的简单值；不做完整 YAML 解析。无 frontmatter 的历史条目仍会被读取，标题取正文首个 `#` 标题。
- `memory_write` 接受只带正文的内容；若 `content` 自带 frontmatter，会先解析并剥离，再把 `name`、`description`、`metadata.type`、`triggers` 规范回写。更新已有条目时，未提供的 `title` / `description` / `type` 保留旧值；省略 `content` 则保留原正文；未传 `triggers` 时保留原 triggers。正文中的 `## 触发词` / `## 命中词` / `## 触发关键词` 小节也会被解析为触发词（读到连续短列表行为止，不把普通正文当触发词）。
- 文件名只允许 ASCII slug（小写字母、数字、`-`、`_`），自动补 `.md`；禁止 `MEMORY`、路径分隔符与 `..`，避免目录穿越与覆盖索引。

## 4. 索引注入

- 插件通过 `ctx.systemPrompt.section({ name: 'dsh-memory-files:index', order: 130, interpolate: false, text: (context) => ... })` 注册动态 section。
- 每次组装 system prompt 时重新读取两个 `MEMORY.md`，因此 `memory_write`/`memory_forget` 之后下一轮即反映新索引，无需重启。
- 每个索引文件最多注入 `maxIndexChars`（默认 60000）字符；超出截断并提示用 `memory_read` 读全文。
- 没有所属 DSH 项目且没有 cwd：明确说明「当前会话没有所属 DSH 项目或工作区目录；本会话只注入全局记忆索引」。
- 有项目但尚无项目记忆目录：显示「当前项目尚未建立项目记忆索引；只有全局记忆可用」，便于 agent 知道可新建。
- 项目索引标题带 DSH 项目名称与项目 ID，路径指向 `projects/<项目标题>-<workspaceId>/MEMORY.md`。
- 注入文本开头是使用规则（索引≠已读、先读正文、显式才写、全局去项目化、凭据不入库、硬规则优先、触发词、删除方式），后接两份索引。
- 若当前会话关联项目/工作区且 `workspaceRules` 未关闭，注入文本末尾追加「当前工作区规则（强制执行）」：只读取当前工作区已有的 `<工作区规则目录>/<项目标题-工作区ID>/rules.md` 并注入（上限默认 30000 字符），**不会在注入时自动刷新规则文件**；只注入当前工作区自己的规则文件，其他工作区规则文件与本规则均不注入；无项目会话不生成也不注入工作区规则（仍只注入全局记忆索引）；`workspaceRules=false` 时整段不输出（不显示规则路径，也不提示调用 `memory_workspace_rules`）。
- 工作区规则文件内容：强制遵守声明（只存索引/主题/触发词、命中必须读正文执行）+ 本工作区名称/ID + 全局与项目 `MEMORY.md` 路径 + 生成时间 + 全局条目列表（索引文件名/主题/触发词）+ 本工作区项目条目列表；不写规则正文。
- 触发词来源：frontmatter `triggers`、正文 `## 触发词`/`## 命中词`/`## 触发关键词`、标题/描述中的专用 ASCII 技术词（如 `Redis`、`memory.mjs`、`workspaceId`）和标题中的 3–12 字中文组合词（去通用前后缀与泛化词）。自动提取会排除文件名/条目名派生词、只由停用词组成的英文短语、纯小写普通英文词（仅白名单技术词例外）、通用英文停用词、通用平台/状态/泛化中文词（如 `Bug/MES/WMS/DSH/resolved/pass/fail/测试/数据/规则/用户/硬规则/回归/禅道`）以及纯哈希/状态摘要 token；显式 `triggers` 与正文触发词优先保留。每条最多保留 8 个触发词（可配置，允许 1–20 个）。

## 5. 工具实现

### memory_search

- 范围 `auto`（默认）：`global` 与当前项目（DSH 项目模式即使尚无目录也纳入范围，搜索时只扫描已存在目录；cwd 回退模式仅目录存在时纳入）；`global`：仅全局；`project`：仅当前项目。
- 扫描各目录非 `MEMORY.md` 的 `.md` 条目，按标题、描述、`#` 标题行、正文计算匹配权重；支持多词（空格分隔）与中文 bigram；标题/描述/标题行权重高于正文。结果按分数排序并截取 `limit`。
- 每条结果给出 `scope`、`file`、`name`、`title`、`description`、`type`、`score`、`snippets`（命中行号与片段）和最终文本 `text`。

### memory_read

- `name` 可传带 `.md` 后缀或条目名；先按文件名精确匹配；否则在各目标目录中按 frontmatter `name` 匹配。
- 返回 `offset`（行号从 1）、`limit`（默认 250，最大 1000）、`totalLines`、`truncated`、`nextOffset` 和带行号（`%4s| `）的 `content`；读取空目录/无匹配会给出明确错误。offset 超过总行数时返回空内容、`truncated: false`、`nextOffset: null`（已修复旧实现夹到末行重读最后一行的问题）。
- 搜索范围在 `auto` 下项目优先、再全局；显式 `scope` 只读对应层。

### memory_write

- 必须指定 `scope` 与 `name`；新建时 `content` 必填；写项目记忆必须有当前 DSH 项目（或回退的 cwd），DSH 项目首次写入同时创建 `project.json`。
- 新建：写 frontmatter + 正文，并把 `- [title](file.md) — description` 追加到索引末尾的「DSH 新增条目（memory_write 自动维护）」段。
- 更新：重写条目时保留未指定的元数据；索引已有该文件链接时就地更新描述（传入 `title` 时同步更新索引链接标题，省略则保留原标题），不重复添加；索引缺失时补上链接。
- 写入先写同目录临时文件，再 `rename` 覆盖；rename 失败时回退直接写。临时文件名包含 pid、时间与随机串，避免撞名。
- 写操作 `isConcurrencySafe` 为 false，读/搜为 true。

### memory_forget

- 删除条目文件，并从该层 `MEMORY.md` 中移除所有指向该文件的链接行；找不到条目时报错。
- 未提供 `indexChanged` 时保持原索引不变。

### memory_workspace_rules

- `action=sync`（默认）：立即同步当前会话所属工作区的工作区规则文件与状态，返回条目数、新增/更新/删除/未变计数、规则文件与状态文件路径；`refresh:true` 时忽略缓存签名重新提取全部条目的主题与触发词。
- `action=status`：只读取状态不写入，返回规则文件是否存在、条目计数、最近生成时间。
- 工具与自动同步都只操作当前工作区自己的 `<工作区规则目录>/<项目标题-工作区ID>/`（默认 `<root>/workspace-rules/<项目标题-工作区ID>/`，未关联项目的回退会话用 `cwd-<cwd-slug>/`）；每个工作区一个独立文件夹，同目录多工作区也互不覆盖。不会写入或修改工作区 `AGENTS.md`、`MEMORY.md` 或其他工作区文件。

### 工作区规则的自动更新与增量

- 新会话创建时：插件**不监听创建事件、不自动刷新**规则文件；新会话组装系统提示时只读取当前工作区已有的规则文件（没有则提示尚未生成）。
- `systemPrompt` section 组装时：只读取当前工作区已有规则文件并注入，**不会在组装提示时同步或改写规则文件**。
- `agent/pre-step`：只有用户消息（`role=user`，助手/系统消息不触发）命中 `(?:更新|刷新|同步)(?:一下|下)?(?:当前|本|这个)?(?:工作区规则|工作区规则索引)` 时才立即同步，例如「更新工作区规则」「刷新工作区规则索引」「同步当前工作区规则」；普通步骤不自动同步。
- `memory_write` / `memory_forget`：默认（`autoSync=false`）只更新记忆条目文件与 `MEMORY.md` 记忆索引，**不会自动同步或改写工作区规则文件**；若在设置中打开「自动同步工作区规则」（`autoSync=true`），写删记忆后会立即同步当前工作区规则文件（仍需当前会话能解析到工作区，无项目会话不写入规则）。
- 设置保存（`memory.settings.save`）：当记忆根目录或任一子目录（`globalDir`/`projectsDir`/`workspaceRulesDir`）发生变化时，保存/迁移成功后自动遍历已有工作区规则刷新其路径引用（不依赖 `autoSync`，不改动已有条目的主题/触发词，只重算头部引用的全局/项目 `MEMORY.md` 路径并更新 `generatedAt`）；当 `workspaceRules` 从关闭变为启用或 `workspaceRulesMaxTriggers` 发生变化时，立即按当前记忆条目全量重算各工作区规则（等价一次 `memory.refresh` 的规则对账，不改 `autoSync` 设置）；关闭 `workspaceRules` 时仅停用规则注入，不重算也不删除已有规则文件（`rulesRefreshed` 为空）。结果通过 `rulesRefreshed`（每项 `folder`/`workspaceId`/`rulesFile`/`ok`/`changed`/`error`）与 `rulesRefreshWarning` 返回；需要用户先确认迁移计划（`needsDecision`）时不保存也不刷新。
- 后台定时器：已移除；插件不注册任何定时同步任务，工作区规则只能由用户主动要求更新或手动调用 `memory_workspace_rules` 刷新。
- 增量：状态文件 `state.json` 以条目 `mtimeMs:size` 为签名，未变条目复用上次的主题/触发词；新增/变更条目重新提取；删除条目从规则与状态中移除；无变化不改写 `rules.md`（返回 `fileChanged:false`）。

## 6. 事件与生命周期

- `export const inject = ['tools', 'systemPrompt', 'webServer', 'connection']`：使用 tools、systemPrompt 与 Web RPC 挂载所需服务（Web profile 中 `webServer`/`connection` 由宿主提供）。
- `apply(ctx, config)` 中先读取设置文件（`settingsFilePath`，默认 `$DSH_HOME/profiles/<profile>/dsh-memory-files.settings.json`）并与静态配置合并出运行时 `liveConfig`；再通过 `ctx.effect` 注册 section、五个工具、`agent/pre-step` 监听与 host RPC（`installMemoryRpc`，优先挂 `webServer.register({kind:'prefix', path:'/dsh-memory-files', ...})`，回退 `connection.rpc.handle`，信任栅栏复用 `connection.requestRejection` 或仅放行 loopback 同源），返回统一清理函数；插件卸载/禁用时自动撤销（监听器、工具、路由全部清理）。
- memory RPC 端点：`memory.overview`（设置默认值/实际值、目录根、全局/项目/工作区规则概览）、`memory.file`（读取 memory/索引/规则文件正文，路径白名单校验，返回 `truncated`/`editable`；仅未截断的 `.md` 文件可编辑）、`memory.file.save`（保存面板编辑的 Markdown 记忆文件：校验内容字符串/长度上限/无空字节、目标 `.md` 存在且非截断，原子写回；内容有变更时刷新对应工作区规则并返回 `changed`/`rulesSynced`）、`memory.file.delete`（删除全局或项目记忆条目文件，拒绝索引/规则文件/非 Markdown 与路径穿越；同步从对应 `MEMORY.md` 移除链接并刷新工作区规则）、`memory.watch`（目录监听长轮询：传入上次 `version` 与 `timeoutMs`，宿主监听整个记忆根目录，仅当记忆文件新增/删除/变更或重建监听时返回 `{version, changed:true}`，超时/中止返回 `{version, changed:false}`；不使用定时轮询）、`memory.refresh`（手动刷新对账：扫描磁盘上的全局/各项目条目文件与工作区规则目录——① 全局与各项目 `MEMORY.md` 索引：追加新增条目链接、移除已删除文件的悬空链接、对被编辑且文件 mtime 晚于索引的条目同步 frontmatter 描述（保留链接标题）；② 工作区规则：按磁盘条目全量重算每个工作区 `rules.md` 与 `state.json`（同步新增/描述变更/已删除条目），清理已不存在项目的孤儿规则目录，把命名不符的规则目录迁移到标准目录；无规则目录的项目按同一口径新建规则；③ 返回 `refreshedAt`、`globalIndex`、`projectIndexes[]`、`rules[]`、`rulesRemoved[]` 及最新 `overview`，并触发 `watchHub.reconfigure()`）、`memory.settings.save`（接受 `root` 记忆根目录及 `globalDir/projectsDir/workspaceRulesDir` 三个可选子目录：留空时按根目录派生 `global/`、`projects/`、`workspace-rules/`，显式指定时必须严格位于根目录内且三者不能相同或互相嵌套；保存时自动创建目录并把实际生效路径回写；改根目录且旧目录有文件时先返回迁移计划，需 `decision='migrate'|'keep'`；`migrate` 将全局记忆/项目记忆/工作区规则三项目录逐项复制并逐字节校验后删除旧目录，再写设置文件并热更新 `liveConfig` 与重新挂载监听；若根目录或任一子目录发生变化，保存/迁移后自动调用 `refreshExistingWorkspaceRules` 刷新所有已有工作区规则文件头部引用的路径，返回 `rulesRefreshed`（每项 `folder`/`rulesFile`/`ok`/`changed`/`error`）和 `rulesRefreshWarning`）、`memory.import.sources`（发现 Qoder 全局/项目记忆来源）、`memory.import.scan`（扫描来源中可导入文件，标记新增/已存在与是否需路径改写）、`memory.import.run`（执行适配导入或原样复制：写入目标目录、更新目标 `MEMORY.md` 索引，导入项目记忆时刷新对应工作区规则；可选覆盖，不修改源目录）。
- Web 客户端（`client/client.js`，`dsh.client.platform=web`，注入 connection/ui-slots/ui-layout/ui-settings）：
- `sidebar.panellist` 注册「记忆管理」入口（`order: 20`，`sidebarPosition=top` 时）点击 `layout.selectPanel('dsh-memory-files')` 打开 `main` 面板；
- `sidebarPosition=bottom` 时改为 `sidebar.footer.action` 插槽（`order: 10`，设置按钮上方），保存设置后立即销毁旧入口并在新位置注册；
  - `settings.section` 注册「长期记忆」设置页：**记忆根目录**与**全局记忆目录 / 项目记忆目录 / 工作区规则目录**四个路径输入（均带「选择文件夹」系统目录选择器，宿主不支持时提示手动输入）；子目录留空时自动派生，也可在根目录内自定义，修改根目录时仍跟随默认子目录的输入框自动联动；后端校验子目录必须位于根目录内且三者不能相同或互相嵌套；另含注入/自动同步开关、工作区规则与上限、侧边栏位置（上/下）；修改根目录且有旧文件时弹出迁移确认框；保存后通过 RPC 结果刷新配置并即时切换入口位置（成功提示中附带已刷新工作区规则份数，刷新失败时给出警告）；
  - 管理面板左侧按「全局记忆 / 项目记忆 / 工作区规则」分组列出条目/文件（含 MEMORY.md 与 rules.md），**三个分组默认折叠**，点击分组标题或箭头展开/收起；**分组展开后，每个项目标题、每个工作区规则标题各自是独立的折叠开关（`button.dmf-node-toggle`，默认收起），点击标题只展开/收起该项目自己的文件（`MEMORY.md`/entries 或 `rules.md`/`state.json`），同组其他项目/工作区保持原状态**；右侧默认只读显示正文，可编辑的 `.md` 文件点击「编辑」进入全高编辑区（`textarea.dmf-editor`，自适应面板高度），底部显示未修改/已修改/保存中/保存失败状态与「保存」「取消」按钮，保存调用 `memory.file.save` 写回并刷新文件内容与规则同步结果（规则刷新失败时在已保存提示与提示条中显示失败明细）；编辑中有未保存修改时，切换文件或点击「刷新」会先弹确认框（保存进行中则忽略切换/刷新），长轮询/外部刷新不会覆盖未保存的草稿；**全局/项目记忆条目（不含 `MEMORY.md` 索引）在「编辑」旁提供「删除」按钮（编辑中隐藏），点击弹出确认框显示完整路径与不可撤销提示，确认后调用 `memory.file.delete` 并回退选中该层 `MEMORY.md`、刷新概览，规则刷新失败时显示提示条**；`state.json`、被截断的大文件不提供编辑与删除；不提供新建操作。顶部「导入」页提供从其他记忆系统（当前为 Qoder 的全局 `~/.qoder-cn/memory`、项目 `~/.qoder-cn/projects/<slug>/memory` 与工作区 `~/.qoder-cn/workspace/<folder>/memory`）导入全局记忆、项目记忆的界面（不导入工作区规则文件，导入后按需刷新规则）。**顶部「刷新」按钮调用 `memory.refresh`（宿主按磁盘现状重建索引与工作区规则，直接返回最新概览；旧版宿主无该接口时退回 `memory.overview`），刷新后重新读取当前选中文件内容，被删除的全局/项目条目回退到所属 `MEMORY.md`、被移除的工作区规则回退到仍存在的规则或全局索引**。**面板挂载时立即刷新概览，并用 `memory.watch` 长轮询（20s 超时、异常 2.5s 重试）接收宿主目录监听的变更事件，只在记忆文件新增/删除/变更时静默刷新；不设定时刷新轮询；响应中版本号缺失或非数值时按异常走 2.5s 退避重试，不紧循环**。
- 不做自动反思/自动写入记忆、不依赖 meow-memory 的 SQLite 数据库；只按上述触发生成/更新工作区规则索引文件。
- 无外部服务、无网络请求；宿主仅在插件启用期间持有记忆根目录的 `fs.watch`（递归，不支持时退化为低频签名扫描）用于 `memory.watch` 事件，卸载/禁用时关闭监听；不修改记忆条目的正文文件，只在用户主动要求更新工作区规则、手动调用 `memory_workspace_rules`、点击「刷新」（`memory.refresh` 对账索引与工作区规则）、面板保存/删除记忆或保存设置变更目录后读写索引与规则文件。

## 7. 错误与边界

- 路径穿越：拒绝含 `/`、`\`、`..`、空字节的 `name`；拒绝 `MEMORY` 防止索引被条目覆盖。
- 非法 `type`、空 `content`（新建时）、空 `query` 均返回工具错误。
- 未关联 DSH 项目且缺 cwd 时：全局可用；项目读写/搜索明确报错，不静默写入错误目录。
- 会话所属项目优先由 `workspaceRegistry` 判定，不再拿 cwd 猜测工作区项目；多项目同目录也能隔离。
- 工作区规则文件按独立的 `<工作区规则目录>/<项目标题-工作区ID>/` 隔离（不在项目记忆目录内），同名/同目录工作区不会互相覆盖；不再有 AGENTS.md 受管块标记冲突问题；`memory_workspace_rules` 对无项目会话抛错提示，不静默写到其他工作区。
- 正文触发词解析只读取 `## 触发词`/`## 命中词`/`## 触发关键词` 标题后的连续短列表行：列表开始前的空行与超长普通正文行（>60 字符）会被跳过；列表开始后遇到空行、超长行或下一个标题即停止，避免把整段正文误当触发词。
- 索引文件被手工改写：读取时容错；`memory_write` 找不到文件链接时追加到维护段；`memory_forget` 只移除匹配链接，不重排其余索引。
- 文本编码：统一 UTF-8（读写），保留原有正文换行风格由写入内容决定。
- 并发：同一 Node 进程内同步读写，原子 rename 防止半文件；跨进程同时写同一路径未做跨进程锁（DSH 单 host 进程场景不涉及）。

## 8. 与旧 meow-memory 的关系

- 本插件独立实现，不依赖、不读取、不写入 meow-memory 的 SQLite 库（`.dsh-meow/memory.db`）。
- 迁移方案：旧库导出的 Markdown 资料放入 `$DSH_HOME/memory/global` 或 `projects/<slug>`；本插件直接使用这些文件与 `MEMORY.md` 索引。
- 两者同时启用可能注册同名/近义记忆工具并产生两套注入，应停用/卸载其一；本机以本插件替代旧插件。

## 9. 已知限制

- frontmatter 解析只覆盖常用子集，非完整 YAML（复杂嵌套、多行块标量、列表等不会解析），避免引入依赖。
- 索引是普通 Markdown，锚点/标题结构由使用者维护；插件只自动维护自身新增的条目段和已有链接行。
- 大索引截断后依赖 `memory_read` 查看全文；不按语义分段或向量检索，搜索为词法匹配。
- 不自动把对话写入记忆，写入需要显式调用 `memory_write`；不会自动生成摘要；工作区规则仅由用户主动要求更新、手动调用 `memory_workspace_rules`，或设置开启 `autoSync` 后的写删记忆触发更新（不新增/修改记忆条目本身）。
- 不会阻止模型把项目专属信息写进全局记忆（提示词约束 + 工具层不校验内容），需要人工复核。
- 不会阻止写入疑似凭据内容（仅提示词约束，工具层不扫描敏感字段）。
- 子会话通过会话头 `parentSession` 继承项目，当前实现沿 `parentSession` 链逐级向上查找，支持多级嵌套孙会话；只有整条链都未命中时才回退到 cwd slug。
- 跨进程并发写同一项目索引无文件锁（单 DSH host 进程内同步执行不会交错）。
