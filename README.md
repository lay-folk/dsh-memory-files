# dsh-memory-files

DSH 的 Markdown 文件型长期记忆插件：把 Qoder 风格的「全局记忆 + 当前 DSH 项目记忆」搬到 DSH 中，用普通 `.md` 文件存储、用每轮自动注入的 `MEMORY.md` 索引导航，正文按需用工具读取；并按工作区独立维护「工作区规则索引」（只含索引/主题/触发词，强制执行）。

## 功能

- 每轮把全局 `MEMORY.md` 和当前 DSH 项目（侧栏工作区）的 `MEMORY.md` 注入 system prompt（动态读取，改完索引下一轮即生效）；**每会话（新会话/下一轮重新组装提示时）同时注入当前工作区专属的工作区规则索引**（位于独立的「工作区规则」目录下：`<root>/workspace-rules/<工作区标识>/rules.md`，不放进项目记忆目录；只读取已有规则文件注入，**不会在创建新会话或组装提示时自动刷新**），不同工作区各自一个文件夹维护、互不干扰（按工作区 ID 隔离，同目录多项目也不会串；未关联 DSH 项目而按目录回退的会话使用 `cwd-<目录标识>` 文件夹区分）。
- 五个 agent 工具：`memory_search`、`memory_read`、`memory_write`、`memory_forget`、`memory_workspace_rules`（查看/立即同步当前工作区规则）。
- **Web 管理界面**：在 Web GUI 设置页的「长期记忆」设置区与左侧栏「记忆管理」入口（默认在左侧栏面板列表；可在设置里把入口改为放在左侧栏底部、设置按钮上方，保存后立即生效）。管理面板可浏览全局记忆、各项目记忆、各工作区规则文件与索引并读取正文，左侧三个分组支持点击箭头折叠/展开；设置页可修改记忆根目录/全局目录/项目目录、注入与自动同步开关、工作区规则开关与上限、每条规则触发词上限与索引注入上限、侧边栏位置。修改目录时若旧目录仍有记忆文件，会先弹窗询问「迁移并保存（复制+逐字节校验+删除旧目录）」或「仅切换，不迁移」。设置保存在 profile 目录下的 `dsh-memory-files.settings.json`（`$DSH_HOME/profiles/<profile>/`，可用插件配置 `settingsFile` 指定），界面与主进程通过 loopback-only 的 `/dsh-memory-files` RPC 通道通信。
- **从 Qoder 导入记忆**：管理面板的「导入」页可自动发现 Qoder 全局记忆（`~/.qoder-cn/memory`）与各项目记忆（`~/.qoder-cn/projects/<slug>/memory`），勾选要导入的文件、选择目标（DSH 全局记忆或某个 DSH 项目，可新建项目记忆），支持「适配导入」（改写为 DSH 目录路径与文件名约定、保留 frontmatter、更新目标 `MEMORY.md` 索引并刷新对应工作区规则）或「原样复制」，已存在文件可选择是否覆盖；只读取 Qoder 源目录，不修改源文件。
- 全局记忆跨项目共享；项目记忆按 DSH 工作区项目 ID 隔离（`workspaceRegistry.resolveBySession`，同一目录下的不同项目也互不可见），子代理优先继承父会话所属项目；未关联项目的会话回退到按 cwd 路径 slug 隔离，兼容旧 `projects/E--Qoder-Ray` 目录。
- 条目是带 YAML frontmatter 的 Markdown 文件；写入自动维护索引，删除自动移除索引链接。
- 工作区规则强制遵守：只存全局记忆 + 当前工作区项目记忆的条目索引、主题与触发词（可来自 frontmatter `triggers` 或正文 `## 触发词`/`## 命中词`；自动提取时只保留标题/描述中的专用技术词、带大小写/数字/分隔符的标识符和 3–12 字中文组合词，自动排除记忆文件名、通用英文停用词、`Bug/MES/WMS/DSH/回归/禅道/用户/硬规则` 等通用平台/状态/泛化词），不含规则正文；命中触发词或主题必须用 `memory_read`/`read` 读取对应正文并执行。
- 工作区规则默认只在你主动要求更新时刷新（**新会话创建、每轮组装系统提示、在 `autoSync=false`（默认）时写入/删除记忆均不会自动刷新规则文件**；新会话和提示组装只读取已有规则文件，写入/删除记忆只更新记忆文件与记忆索引）：① 用户消息命中「更新工作区规则/刷新工作区规则/同步工作区规则」等说法时立即同步；② 手动调用 `memory_workspace_rules` 同步（需要重算全部条目的主题与触发词时传刷新开关）；③ 可在 Web 设置页打开「自动同步工作区规则」（`autoSync=true`），开启后写入/删除记忆会同步刷新当前工作区规则文件（仍无后台定时任务，也不在创建会话/组装提示时刷新）。
- 零外部依赖，同步文件操作 + 原子写，单 DSH host 进程内不会交错写同一路径。

## 记忆目录

默认根目录是 `$DSH_HOME/memory`（没有 `DSH_HOME` 时用 `~/.dsh/memory`）：

```
<root>/
├─ global/
│  ├─ MEMORY.md              # 全局索引（注入）
│  └─ <name>.md              # 全局记忆条目
├─ projects/
│  ├─ <DSH 项目 ID>/         # 已关联 DSH 项目的会话
│  │  ├─ project.json        # 项目元数据（id/title/mainDirectory/updatedAt）
│  │  ├─ MEMORY.md           # 项目索引（注入）
│  │  └─ <name>.md           # 项目记忆条目
│  └─ E--Qoder-Ray/          # cwd slug（未关联项目的会话回退；旧 Qoder 迁移目录）
│     ├─ MEMORY.md
│     └─ <name>.md
└─ workspace-rules/           # 工作区规则独立目录（不放项目记忆目录）
   ├─ <DSH 项目 ID>/         # 已关联 DSH 项目的工作区
   │  ├─ rules.md            # 当前工作区规则索引（注入；只含索引/主题/触发词）
   │  └─ state.json          # 增量同步状态（文件签名/主题/触发词）
   └─ cwd-<目录标识>/        # 未关联 DSH 项目、按 cwd 回退的工作区
      ├─ rules.md
      └─ state.json
```

当前本机默认根目录：`E:\DeepSeekHarness\home\memory`。

## 安装

插件包所在目录：`E:\DSH\dsh-memory-files`。

1. 用 `plugin_manager` 的 `install_bundle`，`target` 传 `E:\DSH\dsh-memory-files`（本地目录）。
2. 当前 profile 启用 HMR 时，安装结果返回 `application: applied` 即已生效；若没有立即生效，再重启 DSH。
3. 安装后在新会话中确认 system prompt 出现「DSH 长期记忆（Markdown 记忆文件）」以及 `memory_search` 等工具。

不要在 DSH 运行中直接修改 profile 的 `package.json` / `cordis.patch.yml`；使用插件管理器安装/卸载。

## 配置

`cordis.patch.yml` 默认 `config: {}`。可选配置项：

以下按作用说明可配置项（实际修改配置文件时再查对应的英文配置名即可，默认无需改动）：

| 配置项用途 | 默认值 | 作用说明 |
|---|---|---|
| 记忆根目录 | 默认为 DSH 主目录下的 `memory`；没有配置 DSH 主目录时用用户主目录下的 `.dsh/memory` | 所有记忆数据的总目录；全局记忆、项目记忆、工作区规则都放在这个目录下面 |
| 全局记忆目录 | 记忆根目录下的 `global` | 存放跨工作区共享的全局记忆条目与索引 |
| 项目记忆目录 | 记忆根目录下的 `projects` | 按 DSH 项目存放项目记忆条目与索引；工作区规则不放这里 |
| 每份记忆索引注入上限 | 60000 个字符 | 每轮注入全局索引、项目索引时的最大字符数，超出部分截断，并提示用工具读取全文 |
| 是否注入记忆索引 | 开启 | 关闭后不再每轮向系统提示注入全局/项目记忆索引（工具仍可手动调用） |
| 是否启用工作区规则 | 开启 | 关闭后不生成、不注入工作区规则索引 |
| 每条规则最多保留触发词数 | 8 个（允许 1–20） | 控制每条记忆提取到工作区规则里的触发词数量上限；显式写明的触发词优先保留 |
| 工作区规则注入上限 | 30000 个字符 | 注入当前工作区规则索引时的最大字符数，超出部分截断 |
| 自动同步工作区规则 | 关闭（`autoSync=false`） | 开启后，`memory_write` / `memory_forget` 写完记忆会同步当前工作区规则文件；默认关闭，仍无创建会话/提示组装/后台定时同步 |
| 侧边栏入口位置 | 上（`sidebarPosition=top`） | `top`=左侧栏面板列表中的「记忆管理」入口；`bottom`=左侧栏底部操作区（设置按钮上方）的入口；可在 Web 设置页切换并立即生效 |
| 设置文件 | `$DSH_HOME/profiles/<profile>/dsh-memory-files.settings.json`（可用插件配置 `settingsFile` 覆盖） | 保存以上界面可调设置；文件不存在或损坏时回退默认值，保存前严格校验范围并原子写入 |

## 工具速查

| 工具 | 参数 | 用途 |
|---|---|---|
| `memory_search` | `query`（必填）、`scope`（auto/global/project）、`limit`（1–30，默认 8） | 检索当前可用记忆的标题/描述/正文，返回片段 |
| `memory_read` | `name`（必填）、`scope`（auto/global/project）、`offset`、`limit` | 读取条目全文或分页，返回带行号内容 |
| `memory_write` | `scope`（global/project）、`name`、`title`、`description`、`type`（user/feedback/project/reference）、`content`、`triggers`（可选，字符串数组） | 新建或更新条目并同步索引；更新时省略 `content` 可保留正文；`triggers` 写入 frontmatter 供工作区规则使用（不传时保留已有 triggers） |
| `memory_forget` | `scope`、`name` | 删除条目文件并从索引移除链接 |
| `memory_workspace_rules` | `action`（sync/status，默认 sync）、`refresh`（仅 sync，重新提取全部条目主题/触发词） | 查看或立即更新当前工作区的专属工作区规则（不写入、不读取其他工作区） |

`name` 只能是 ASCII slug（小写字母、数字、`-`、`_`，可带 `.md` 后缀）；`MEMORY` 以及路径分隔符、`..` 会被拒绝。未经用户明确要求或既有工作流要求，不要写记忆。

## 行为约定（已写入注入提示）

- 索引已注入 ≠ 正文已读：引用或执行某条规则前必须 `memory_read` 完整正文。
- 用户当轮最新指令 > 工作区规则（`AGENTS.md` 硬规则 + 插件按当前工作区注入的工作区规则索引）> 项目记忆 > 全局记忆；工作区规则为强制遵守项，命中触发词或主题时必须按索引读取对应记忆正文并执行，不得只看摘要。
- 全局记忆必须去项目化（不写项目名/路径/IP/账号/Bug 号/专属字段）；项目专属信息写入项目记忆。
- 凭据、token、密码不写入记忆。
- 用户说「新会话载入 / 加载数据 / 载入数据」时，按索引读取全局与当前项目规则并给出简短回执。
- 记忆文件由你管理，不回显、不修改条目里的凭据。

## 测试

```powershell
cd E:\DSH\dsh-memory-files
npm test
```

测试使用临时目录作为记忆根与临时设置文件，不触碰真实记忆数据，共 17 个用例：host 侧 9 个（Qoder 兼容 slug、写入/更新/搜索/分页读取/注入文本/删除/非法输入拒绝、无工作区会话全局隔离、同一目录下不同 DSH 项目互相隔离与子会话继承、工作区规则独立目录与按工作区隔离、显式与正文/自动触发词、新会话/提示组装/写删记忆不自动刷新而主动要求更新仍同步、按目录回退会话的工作区规则独立目录、host RPC 概览/文件读取/设置校验/侧边栏位置/目录迁移计划与迁移执行）+ client 侧 5 个（主面板与设置区注册、记忆文件浏览与分组折叠/展开、设置保存与迁移决策弹窗、底部侧栏定位与窄宽 footer 渲染、延迟 slot 注入切换位置不残留）+ import 侧 3 个（Qoder 记忆源扫描、适配导入/索引更新/路径改写/未变跳过、新建项目记忆与工作区规则刷新）。当前全部通过。

## 与 Qoder 的关系

存储格式与索引约定沿用 Qoder 风格，便于迁移已有资料；工具名、注入机制已替换为 DSH 的对应物；工作区规则由插件按工作区独立维护在独立的 `workspace-rules/<工作区标识>/rules.md`（不在项目记忆目录内），不改写也不依赖工作区 `AGENTS.md`。详见 [docs/DETAIL.md](docs/DETAIL.md)。
