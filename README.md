# dsh-memory-files

DSH 的 Markdown 文件型长期记忆插件：把 Qoder 风格的「全局记忆 + 当前 DSH 项目记忆」搬到 DSH 中，用普通 `.md` 文件存储、用每轮自动注入的 `MEMORY.md` 索引导航，正文按需用工具读取。

## 功能

- 每轮把全局 `MEMORY.md` 和当前 DSH 项目（侧栏工作区）的 `MEMORY.md` 注入 system prompt（动态读取，改完索引下一轮即生效）。
- 四个 agent 工具：`memory_search`、`memory_read`、`memory_write`、`memory_forget`。
- 全局记忆跨项目共享；项目记忆按 DSH 工作区项目 ID 隔离（`workspaceRegistry.resolveBySession`，同一目录下的不同项目也互不可见），子代理优先继承父会话所属项目；未关联项目的会话回退到按 cwd 路径 slug 隔离，兼容旧 `projects/E--Qoder-Ray` 目录。
- 条目是带 YAML frontmatter 的 Markdown 文件；写入自动维护索引，删除自动移除索引链接。
- 零外部依赖，同步文件操作 + 原子写，单 DSH host 进程内不会交错写同一路径。

## 记忆目录

默认根目录是 `$DSH_HOME/memory`（没有 `DSH_HOME` 时用 `~/.dsh/memory`）：

```
<root>/
├─ global/
│  ├─ MEMORY.md              # 全局索引（注入）
│  └─ <name>.md              # 全局记忆条目
└─ projects/
   ├─ <DSH 项目 ID>/         # 已关联 DSH 项目的会话
   │  ├─ project.json        # 项目元数据（id/title/mainDirectory/updatedAt）
   │  ├─ MEMORY.md           # 项目索引（注入）
   │  └─ <name>.md           # 项目记忆条目
   └─ E--Qoder-Ray/          # cwd slug（未关联项目的会话回退；旧 Qoder 迁移目录）
      ├─ MEMORY.md
      └─ <name>.md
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

| 键 | 默认值 | 说明 |
|---|---|---|
| `root` | `$DSH_HOME/memory` 或 `~/.dsh/memory` | 记忆根目录 |
| `globalDir` | `<root>/global` | 全局记忆目录 |
| `projectsDir` | `<root>/projects` | 项目记忆目录 |
| `maxIndexChars` | `60000` | 注入时每个 `MEMORY.md` 的最大字符数，超出截断 |
| `inject` | `true` | 设为 `false` 时关闭 system prompt 注入 |

## 工具速查

| 工具 | 参数 | 用途 |
|---|---|---|
| `memory_search` | `query`（必填）、`scope`（auto/global/project）、`limit`（1–30，默认 8） | 检索当前可用记忆的标题/描述/正文，返回片段 |
| `memory_read` | `name`（必填）、`scope`（auto/global/project）、`offset`、`limit` | 读取条目全文或分页，返回带行号内容 |
| `memory_write` | `scope`（global/project）、`name`、`title`、`description`、`type`（user/feedback/project/reference）、`content` | 新建或更新条目并同步索引；更新时省略 `content` 可保留正文 |
| `memory_forget` | `scope`、`name` | 删除条目文件并从索引移除链接 |

`name` 只能是 ASCII slug（小写字母、数字、`-`、`_`，可带 `.md` 后缀）；`MEMORY` 以及路径分隔符、`..` 会被拒绝。未经用户明确要求或既有工作流要求，不要写记忆。

## 行为约定（已写入注入提示）

- 索引已注入 ≠ 正文已读：引用或执行某条规则前必须 `memory_read` 完整正文。
- 用户当轮最新指令 > `AGENTS.md` / 工作区硬规则 > 项目记忆 > 全局记忆。
- 全局记忆必须去项目化（不写项目名/路径/IP/账号/Bug 号/专属字段）；项目专属信息写入项目记忆。
- 凭据、token、密码不写入记忆。
- 用户说「新会话载入 / 加载数据 / 载入数据」时，按索引读取全局与当前项目规则并给出简短回执。
- 记忆文件由你管理，不回显、不修改条目里的凭据。

## 测试

```powershell
cd E:\DSH\dsh-memory-files
node --test test/memory.test.mjs
```

测试使用临时目录作为记忆根，不触碰真实记忆数据，共 4 个用例：Qoder 兼容 slug、写入/更新/搜索/分页读取/注入文本/删除/非法输入拒绝、无工作区会话全局隔离、同一目录下不同 DSH 项目互相隔离与子会话继承。当前全部通过。

## 与 Qoder 的关系

存储格式与索引约定沿用 Qoder 风格，便于迁移已有资料；工具名、注入机制与硬规则载体（`AGENTS.md`）已替换为 DSH 的对应物。详见 [docs/DETAIL.md](docs/DETAIL.md)。
