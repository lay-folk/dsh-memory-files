import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MANAGED_SETTINGS_KEYS,
  SETTINGS_DEFAULTS,
  buildEffectiveConfig,
  copyMigrationItems,
  loadSavedSettings,
  planMigration,
  publicSettings,
  removeMigratedOldDirs,
  resolveRoots,
  samePath,
  settingsFilePath,
  validateSettingsPatch,
  writeSavedSettings,
} from './settings.mjs'
import { installMemoryRpc } from './rpc.mjs'

export const name = 'dsh-memory-files'
export const inject = ['tools', 'systemPrompt', 'webServer', 'connection']

const SECTION_NAME = 'dsh-memory-files:index'
const SECTION_ORDER = 130
const DEFAULT_MAX_INDEX_CHARS = 60000
const AUTO_INDEX_SECTION = '## DSH 新增条目（memory_write 自动维护）'
const MEMORY_TYPES = new Set(['user', 'feedback', 'project', 'reference'])
const WORKSPACE_RULES_DIR = 'workspace-rules'
const WORKSPACE_RULES_MD = 'rules.md'
const WORKSPACE_RULES_STATE_FILE = 'state.json'
const DEFAULT_WORKSPACE_RULES_MAX_TRIGGERS = 8
const WORKSPACE_RULES_STATE_VERSION = 2
const WORKSPACE_RULES_TRIGGER_RE = /(?:更新|刷新|同步)(?:一下|下)?(?:当前|本|这个)?(?:工作区规则|工作区规则索引)/i

// 自动触发词过滤：常规、容易混淆的词一律不进工作区规则；只用专用词/组合词。
const TRIGGER_GENERIC_TERMS = new Set([
  '测试', '数据', '规则', '更新', '刷新', '同步', '环境', '账号', '密码', '问题', '项目', '文件',
  '继续', '提交', '查看', '确认', '系统', '配置', '接口', '页面', '功能', '需求', '文档', '记录',
  '结果', '检查', '处理', '流程', '方法', '方案', '说明', '注意事项', '清单', '约定', '口径', '背景',
  '细节', '总结', '入口', '机制', '实现', '规范', '标准', '要求', '示例', '经验', '工具', '脚本',
  '命令', '操作', '步骤', '验证', '记忆', '工作区', '全局', '当前', '新增', '修改', '删除', '写入',
  '读取', '搜索', '加载', '会话', '内容', '信息', '使用', '通用', '平台', '指南', '总览', '汇总',
  '模板', '边界', '变更', '影响', '建议', '注意', '常用', '参考', '速查', '分类', '目录', '索引',
  '备注', '触发词', '主题', '报告', '日志', '组件', '方法', '过程', '原因', '时间', '版本', '功能',
  '能力', '范围', '服务', '运行', '执行', '开始', '结束', '失败', '成功', '正常', '异常', '错误',
  '状态', '参数', '字段', '用户', '硬规则', '全局硬规则', '禅道', '回归', '冒烟', '冒烟测试', '提单',
  '缺陷', '修复', '构建', '发布', '部署', '权限', '菜单', '基线', '分支', '仓库', '计划', '进度',
  '质量', '排查', '定位', '复核', '关闭', '激活', '通过', '阻塞', '待确认', '查询', '列表', '详情',
  '代码', '重构', '工作区规则', '工作区规则索引', '全局记忆', '项目记忆', '记忆系统', '业务流程',
  '操作路线', '功能清单', '开发计划', '测试执行', '测试规则', '测试过程', '过程异常', '异常预防',
  '问题排查', '触发验证', '直接触发', '验证与清理', '改动', '自动同步', '定期', '提取', '补充',
  '重新', '每次', '所有', '全部', '本次', '以上', '以下', '上面', '下面', '部分', '完整', '详细',
  '用户定义', '用户指出', '用户纠正', '后建立', '不是全局记忆吗', '每次都要提醒', '已装入本机',
  '单一详版', '后续所有项目适用', '复审既有', '是否真', '历史经验', '专属诊断不适用', '现行方式见文末',
  '桌面设计', '实现与复刻', '重梳理', '依据与', '完成功能测试轮次', '功能冒烟二批', '冒烟测试轮次',
  '基于在线', '已完成', '无此功能', '文档读写', '定时同步复刻仓库', '测试规则分类总', '新会话测试开工加载',
  '必须用本轮新', '正文必须清晰简洁', '测试工作默认', '过程异常与预防', '首轮实战沉淀', '清理交给脚本',
  '不要把提问当执行任务', '用户提问时先回答', '业务流程与操作路线', '需求与开发基线', '禅道剩余',
  '修改提交',
])
const TRIGGER_GENERIC_AFFIXES = [
  '注意事项', '规则集', '规则', '说明', '指南', '清单', '约定', '口径', '流程', '要求', '方法', '方案',
  '总览', '汇总', '记录', '规范', '标准', '模板', '入口', '机制', '实现', '总结', '示例', '问题',
  '情况', '场景', '索引', '目录', '文件', '文档', '笔记', '教程', '手册', '速查', '参考', '备注',
  '细节', '背景', '补充', '更新', '分类', '通用', '大全', '详解', '实操', '避坑', '入口',
  '冒烟测试', '冒烟', '回归', '测试', '验证', '复核', '排查', '定位', '部署', '发布', '构建',
  '缺陷', '提单', '修复', '过程', '状态', '边界', '硬规则', '用户', '用户要求', '用户纠正',
]
const TRIGGER_GENERIC_PREFIXES = [
  '当前', '全局', '项目', '通用', '新版', '旧版', '关于', '如何', '怎么', '为什么', '所有', '全部',
  '每轮', '本次', '新增', '新完成', '已完成', '常规', '常用', '相关', '各类', '各种', '一条', '几条',
]
const TRIGGER_TECH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'use', 'how', 'what', 'why', 'when', 'where',
  'test', 'tests', 'testing', 'data', 'file', 'files', 'rule', 'rules', 'update', 'updates', 'error',
  'errors', 'tool', 'tools', 'code', 'review', 'check', 'checks', 'your', 'you', 'not', 'are', 'was',
  'were', 'has', 'have', 'will', 'can', 'should', 'could', 'would', 'its', 'into', 'out', 'new', 'old',
  'all', 'any', 'one', 'two', 'per', 'via', 'pre', 'non', 'doc', 'docs', 'note', 'notes', 'todo',
  'api', 'markdown', 'memory', 'read', 'write', 'search', 'build', 'node', 'json', 'text', 'line',
  'lines', 'task', 'tasks', 'project', 'global', 'index', 'section', 'content', 'type', 'name', 'title',
  'description', 'true', 'false', 'null', 'none', 'http', 'https', 'www', 'com', 'org', 'net', 'html',
  'css', 'javascript', 'typescript', 'script', 'scripts', 'string', 'number', 'object', 'array', 'value',
  'values', 'item', 'items', 'list', 'lists', 'path', 'paths', 'dir', 'page', 'pages', 'view', 'views',
  'form', 'table', 'user', 'users', 'admin', 'system', 'default', 'config', 'settings', 'status', 'info',
  'bug', 'bugs', 'mes', 'wms', 'dsh', 'pda', 'sop', 'rest', 'app', 'apps', 'web', 'repo', 'wiki',
  'token', 'tokens', 'enter', 'esc', 'console', 'master', 'force', 'pull', 'push', 'fetch', 'rebase',
  'commit', 'commits', 'checkout', 'deploy', 'pass', 'fail', 'failed', 'active', 'resolved', 'blocked',
  'fixed', 'success', 'failure', 'close', 'closed', 'open', 'run', 'main', 'key', 'keys', 'desktop',
  'windows', 'mac', 'macos', 'linux', 'android', 'ios', 'upload', 'uploads', 'uploaded', 'download',
  'save', 'saved', 'latest', 'newer', 'more', 'less', 'must', 'may', 'might', 'also', 'just', 'then',
  'than', 'over', 'under', 'after', 'before', 'while', 'during', 'again', 'still', 'even', 'every',
  'some', 'such', 'same', 'other', 'another', 'both', 'either', 'neither', 'nor', 'but', 'because',
  'so', 'if', 'else', 'which', 'who', 'whom', 'whose', 'yes', 'no', 'done', 'doing', 'made', 'make',
  'makes', 'making', 'get', 'gets', 'got', 'take', 'takes', 'taken', 'give', 'gives', 'given', 'go',
  'goes', 'going', 'gone', 'come', 'comes', 'coming', 'came', 'put', 'puts', 'putting', 'let', 'lets',
  'keep', 'keeps', 'keeping', 'kept', 'need', 'needs', 'needed', 'want', 'wants', 'wanted', 'think',
  'know', 'knows', 'known', 'see', 'sees', 'seen', 'look', 'looks', 'looking', 'found', 'find', 'finds',
  'finding', 'tell', 'tells', 'say', 'says', 'said', 'used', 'using', 'based', 'first', 'last', 'next',
  'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'only', 'off', 'on', 'means',
  'turning', 'continue', 'continues', 'current', 'cases', 'case', 'don', 'switch', 'different',
  'zengs', 'older', 'longer', 'exists', 'present', 'evidence', 'plus', 'trigger', 'triggers',
  'conditions', 'condition', 'intermittent', 'issues', 'issue', 'strict', 'level', 'structure',
  'existing', 'artifact', 'uses', 'deliverables', 'exactly', 'each', 'overwrite', 'feedback', 'reference',
  'roles', 'role', 'secret', 'secrets', 'skill', 'toolkit', 'v1', 'v2', 'v3', 'sql', 'xml', 'yaml', 'yml',
  'md', 'txt', 'log', 'url', 'uri', 'id', 'ids', 'ui', 'ux', 'pc', 'os', 'js', 'ts', 'cjs', 'mjs', 'stdout',
  'stderr', 'get/post', 'add/commit/push', 'commit/push', 'y-n', 'readme', 'setup', 'install', 'installed',
  'start', 'stop', 'end', 'add', 'fix', 'fixes', 'try', 'set', 'sets', 'show', 'shows', 'help', 'helpful',
  'guide', 'manual', 'checklist', 'template', 'example', 'examples', 'sample', 'samples', 'common',
  'general', 'platform', 'service', 'services', 'server', 'client', 'module', 'modules', 'package',
  'packages', 'version', 'versions', 'release', 'releases', 'feature', 'features', 'requirement',
  'requirements', 'document', 'documents', 'project', 'projects', 'put', 'puts', 'enter', 'esc',
  'agent', 'agents', 'actions', 'git', 'tms', 'feed', 'uat', 'cover', 'self-maintained', 'self',
  'maintained', 'automation', 'workflow', 'workflows', 'handler', 'handlers', 'middleware', 'frontend',
  'backend', 'database', 'server', 'servers', 'client', 'clients', 'request', 'requests', 'response',
  'responses', 'param', 'params', 'parameter', 'parameters', 'option', 'options', 'flag', 'flags',
  'vpn', 'cleanup', 'sync', 'connect',
  'chinese', 'english', 'kb',
])
const TRIGGER_TECH_WHITELIST = new Set([
  'nginx', 'runbook', 'wxapkg', 'curl', 'xsrf', 'webhook', 'docker', 'gitignore',
])

function isObject(value) {
  return value !== null && typeof value === 'object'
}

function cfgOf(config) {
  return isObject(config) ? config : {}
}

function projectSlug(cwd) {
  const resolved = path.resolve(String(cwd))
  return resolved.replace(/[:\\/]/g, '-')
}

function workspaceSlug(workspace) {
  const raw = String(workspace?.id ?? '').trim()
  if (raw === '' || raw === '.' || raw === '..') return null
  const slug = raw.replace(/[^A-Za-z0-9._-]/g, '-')
  if (slug === '' || slug === '.' || slug === '..') return null
  return slug
}

const WINDOWS_RESERVED_FOLDER = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 清洗项目标题作为文件夹前缀：保留中文/字母/数字，去掉 Windows 非法字符与首尾点/横线。 */
function sanitizeFolderTitle(value) {
  let text = singleLine(value)
  if (text === '') return ''
  text = text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
  text = text.replace(/\s+/g, '-').replace(/-+/g, '-')
  text = text.replace(/^[.\-]+|[.\-]+$/g, '')
  if (text === '') return ''
  if (WINDOWS_RESERVED_FOLDER.test(text)) text = `_${text}`
  return text.slice(0, 80).replace(/[.\-\s]+$/g, '')
}

/** 工作区项目记忆/工作区规则文件夹名：`<项目标题>-<工作区ID>`，一眼可辨且不丢失隔离 ID。 */
function workspaceFolderName(title, slug) {
  const id = String(slug ?? '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
  const titlePart = sanitizeFolderTitle(title)
  if (id === '') return titlePart || 'project'
  if (titlePart === '' || titlePart.toLowerCase() === id.toLowerCase()) return id
  return `${titlePart}-${id}`
}

function findWorkspaceProjectFolder(roots, workspaceId) {
  try {
    if (!fs.existsSync(roots.projectsDir)) return null
    for (const entry of fs.readdirSync(roots.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const meta = readProjectMetadata(path.join(roots.projectsDir, entry.name))
      if (typeof meta?.id === 'string' && meta.id === workspaceId) return entry.name
    }
  } catch { /* optional */ }
  return null
}

/**
 * 兼容迁移：旧版工作区记忆/工作区规则目录名就是工作区 ID（无项目标题）。
 * 仅当目录名仍等于工作区 ID 时，重命名为 `<项目标题>-<工作区ID>`；
 * 同步更新规则 state.json（workspaceSlug/rulesFile）与 rules.md 中的项目索引路径。
 * 项目标题后续变化（`<旧标题>-<ID>` → `<新标题>-<ID>`）由 reconcileWorkspaceTitle 处理。
 */
function migrateWorkspaceFolders(roots) {
  const renamed = new Map()
  try {
    if (fs.existsSync(roots.projectsDir)) {
      for (const entry of fs.readdirSync(roots.projectsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const folder = entry.name
        const oldDir = path.join(roots.projectsDir, folder)
        const meta = readProjectMetadata(oldDir)
        const id = typeof meta?.id === 'string' && meta.id.trim() !== '' ? meta.id.trim() : ''
        const title = typeof meta?.title === 'string' && meta.title.trim() !== '' ? singleLine(meta.title) : ''
        if (!id || !title || folder !== id) continue
        const expected = workspaceFolderName(title, id)
        if (!expected || expected === folder) continue
        const newDir = path.join(roots.projectsDir, expected)
        if (fs.existsSync(newDir)) continue
        try {
          fs.renameSync(oldDir, newDir)
          renamed.set(folder, expected)
        } catch { /* ignore locked/unavailable dirs */ }
      }
    }
    if (fs.existsSync(roots.workspaceRulesDir)) {
      for (const entry of fs.readdirSync(roots.workspaceRulesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const folder = entry.name
        if (folder.startsWith('cwd-')) continue
        const dir = path.join(roots.workspaceRulesDir, folder)
        const state = readWorkspaceState(path.join(dir, WORKSPACE_RULES_STATE_FILE))
        const id = typeof state?.workspaceId === 'string' && state.workspaceId.trim() !== ''
          ? state.workspaceId.trim()
          : ''
        if (!id) continue
        // 只迁移旧版无标题目录（文件夹名即工作区 ID）；已有标题/自定义名不动
        if (folder !== id) continue
        const title = typeof state?.title === 'string' && state.title.trim() !== '' ? singleLine(state.title) : ''
        const projectFolder = findWorkspaceProjectFolder(roots, id)
        let expected = projectFolder || (title ? workspaceFolderName(title, id) : '')
        if (!expected && renamed.has(folder)) expected = renamed.get(folder)
        if (!expected || expected === folder) continue
        const newDir = path.join(roots.workspaceRulesDir, expected)
        if (fs.existsSync(newDir)) continue
        try {
          fs.renameSync(dir, newDir)
          const newStateFile = path.join(newDir, WORKSPACE_RULES_STATE_FILE)
          const newRulesFile = path.join(newDir, WORKSPACE_RULES_MD)
          const oldState = readWorkspaceState(newStateFile)
          if (oldState && typeof oldState === 'object') {
            atomicWrite(newStateFile, `${JSON.stringify({ ...oldState, workspaceSlug: expected, rulesFile: newRulesFile }, null, 2)}\n`)
          }
          if (fs.existsSync(newRulesFile)) {
            const oldProjectDir = path.join(roots.projectsDir, folder)
            const newProjectDir = path.join(roots.projectsDir, expected)
            const raw = fs.readFileSync(newRulesFile, 'utf8')
            const updated = raw.split(oldProjectDir).join(newProjectDir)
            if (updated !== raw) atomicWrite(newRulesFile, updated)
          }
        } catch { /* ignore locked/unavailable dirs */ }
      }
    }
  } catch { /* ignore migration failures; callers fall back to scan */ }
  return renamed
}

/**
 * 项目标题变更后，把该工作区规则目录同步到新标题：
 * 目录名改为 `<新标题>-<工作区ID>`，并同步 state.json（title/workspaceSlug/rulesFile/generatedAt）
 * 与 rules.md 头部标题/路径。目标目录已存在（冲突）或改名失败时跳过，保留原目录。
 */
function applyWorkspaceTitleToRules(roots, workspaceId, rawId, title, projectFolder) {
  try {
    if (!fs.existsSync(roots.workspaceRulesDir)) return null
    const dirs = fs.readdirSync(roots.workspaceRulesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('cwd-'))
      .map((entry) => entry.name)
    for (const folder of dirs) {
      const dir = path.join(roots.workspaceRulesDir, folder)
      const stateFile = path.join(dir, WORKSPACE_RULES_STATE_FILE)
      const state = readWorkspaceState(stateFile)
      if (!state) continue
      const stateId = typeof state.workspaceId === 'string' && state.workspaceId.trim() !== '' ? state.workspaceId.trim() : ''
      if (stateId !== rawId) continue
      const expected = projectFolder || workspaceFolderName(title, workspaceId)
      if (!expected) continue
      let targetDir = dir
      let targetFolder = folder
      let renamedFrom = null
      if (folder !== expected) {
        const newDir = path.join(roots.workspaceRulesDir, expected)
        if (fs.existsSync(newDir)) continue
        try {
          fs.renameSync(dir, newDir)
        } catch {
          continue
        }
        targetDir = newDir
        targetFolder = expected
        renamedFrom = folder
      }
      const rulesFile = path.join(targetDir, WORKSPACE_RULES_MD)
      const entries = Object.values(isObject(state.entries) ? state.entries : {})
        .filter((entry) => isObject(entry) && typeof entry.scope === 'string')
        .map((entry) => ({ ...entry, triggers: Array.isArray(entry.triggers) ? entry.triggers : [] }))
      const projectSlug = projectFolder || expected
      const projectDir = path.join(roots.projectsDir, projectSlug)
      const projectInfo = {
        kind: 'workspace',
        workspaceId: rawId,
        slug: projectSlug,
        title,
        display: title,
        dir: projectDir,
        index: path.join(projectDir, 'MEMORY.md'),
      }
      const titleChanged = state.title !== title || state.workspaceSlug !== targetFolder
      const generatedAt = renamedFrom || titleChanged
        ? new Date().toISOString()
        : (typeof state.generatedAt === 'string' ? state.generatedAt : new Date().toISOString())
      const markdown = renderWorkspaceRulesMarkdown(entries, projectInfo, roots, generatedAt)
      writeWorkspaceRulesMarkdown(rulesFile, markdown)
      const nextState = {
        ...state,
        workspaceId: rawId,
        workspaceSlug: targetFolder,
        title,
        rulesFile,
        generatedAt,
      }
      try {
        if (JSON.stringify(state) !== JSON.stringify(nextState)) {
          atomicWrite(path.join(targetDir, WORKSPACE_RULES_STATE_FILE), `${JSON.stringify(nextState, null, 2)}\n`)
        }
      } catch { /* state is best-effort */ }
      return { folder: targetFolder, renamedFrom, rulesFile }
    }
  } catch { /* best-effort: title sync must not break reads/writes */ }
  return null
}

/**
 * 项目标题变化后重命名工作区记忆目录与工作区规则目录（`<旧标题>-<ID>` → `<新标题>-<ID>`）：
 * - 记忆目录按 project.json 中的工作区 ID 匹配，改名后同步 project.json 的 title；
 * - 规则目录按 state.json 的 workspaceId 匹配，改名后同步 state.json 与 rules.md；
 * - 目标目录已存在时跳过改名，避免覆盖已有数据。
 */
function reconcileWorkspaceTitle(roots, workspaceId, rawTitle) {
  const rawId = typeof workspaceId === 'string' ? workspaceId.trim() : ''
  if (rawId === '') return null
  const title = singleLine(rawTitle || '')
  if (title === '') return null
  const idSlug = workspaceSlug({ id: rawId })
  if (!idSlug) return null
  const expected = workspaceFolderName(title, idSlug)
  if (!expected) return null
  let projectFolder = findWorkspaceProjectFolder(roots, rawId)
  let projectRenamedFrom = null
  if (projectFolder && projectFolder !== expected) {
    const oldDir = path.join(roots.projectsDir, projectFolder)
    const newDir = path.join(roots.projectsDir, expected)
    if (!fs.existsSync(newDir)) {
      try {
        fs.renameSync(oldDir, newDir)
        projectRenamedFrom = projectFolder
        projectFolder = expected
      } catch { /* keep old folder when rename fails */ }
    }
  }
  if (projectFolder) {
    const meta = readProjectMetadata(path.join(roots.projectsDir, projectFolder)) || {}
    if (meta.title !== title) {
      try {
        atomicWrite(
          path.join(roots.projectsDir, projectFolder, 'project.json'),
          `${JSON.stringify({ ...meta, id: rawId, title, updatedAt: new Date().toISOString() }, null, 2)}\n`,
        )
      } catch { /* metadata is best-effort */ }
    }
  }
  const rules = applyWorkspaceTitleToRules(roots, idSlug, rawId, title, projectFolder || expected)
  if (!projectRenamedFrom && !rules) return null
  return {
    folder: projectFolder || expected,
    title,
    projectRenamedFrom,
    rulesFolder: rules?.folder ?? null,
    rulesRenamedFrom: rules?.renamedFrom ?? null,
  }
}

function resolveProject(projectsDir, cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return null
  let dir = path.resolve(cwd)
  const firstSlug = projectSlug(dir)
  const firstDir = path.join(projectsDir, firstSlug)
  for (;;) {
    const slug = projectSlug(dir)
    const candidate = path.join(projectsDir, slug)
    if (fs.existsSync(candidate)) return { slug, dir: candidate, matchedCwd: dir, sessionCwd: path.resolve(cwd) }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return { slug: firstSlug, dir: firstDir, matchedCwd: null, sessionCwd: path.resolve(cwd) }
}

function workspaceForSession(ctx, session) {
  let registry
  try { registry = ctx?.get?.('workspaceRegistry') } catch { registry = undefined }
  if (!registry || typeof registry.resolveBySession !== 'function') return null
  let agents
  try {
    agents = ctx?.agents ?? ctx?.get?.('agents')
  } catch { agents = undefined }
  const chain = []
  const seen = new Set()
  let current = session
  while (current) {
    const id = current?.id ?? current?.header?.id
    if (typeof id !== 'string' || id === '' || seen.has(id)) break
    seen.add(id)
    chain.push(id)
    const parentId = current?.header?.parentSession
    if (typeof parentId !== 'string' || parentId === '') break
    // 会话 header 只记录直接父会话 id；通过 agents 服务取父会话对象，才能继续向上追溯多级祖先。
    let parentAgent
    try { parentAgent = typeof agents?.get === 'function' ? agents.get(parentId) : undefined } catch { parentAgent = undefined }
    const parentSession = parentAgent?.session
    current = parentSession && typeof parentSession === 'object'
      ? parentSession
      : { id: parentId, header: { id: parentId } }
  }
  for (const id of chain) {
    try {
      const workspace = registry.resolveBySession(id)
      if (workspace && typeof workspace.id === 'string' && workspace.id !== '') return workspace
    } catch { /* optional service */ }
  }
  return null
}

function workspaceMainDirectory(ctx, workspace) {
  try {
    const registry = ctx?.get?.('workspaceRegistry')
    const envId = workspace?.defaultEnvironmentId
    if (registry?.environments?.mainDirectory && typeof envId === 'string' && envId !== '') {
      const dir = registry.environments.mainDirectory(envId)
      if (typeof dir === 'string' && dir.trim() !== '') return dir
    }
  } catch { /* optional service */ }
  return undefined
}

function resolveCurrentProject(ctx, session, roots) {
  const workspace = workspaceForSession(ctx, session)
  if (workspace && typeof workspace.id === 'string') {
    const project = projectForWorkspace(ctx, workspace, roots)
    if (project) {
      project.sessionCwd = sessionCwd(session, ctx)
      return project
    }
  }
  const cwd = sessionCwd(session, ctx)
  if (typeof cwd !== 'string' || cwd.trim() === '') return null
  const legacy = resolveProject(roots.projectsDir, cwd)
  if (!legacy) return null
  return {
    ...legacy,
    kind: 'legacy',
    title: legacy.slug,
    display: legacy.slug,
    index: path.join(legacy.dir, 'MEMORY.md'),
  }
}

function sessionCwd(session, ctx) {
  const direct = session?.header?.cwd
  if (typeof direct === 'string' && direct.trim() !== '') return direct
  try {
    const wd = ctx?.get?.('workingDirectory')
    const value = wd?.get?.(session)
    if (typeof value === 'string' && value.trim() !== '') return value
  } catch { /* optional service */ }
  return undefined
}

function normalizeScope(value, allowAuto) {
  const scope = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (allowAuto && scope === '') return 'auto'
  if (scope === 'auto' && allowAuto) return 'auto'
  if (scope === 'global' || scope === 'project') return scope
  throw new Error(allowAuto
    ? 'scope 必须是 auto、global 或 project'
    : 'scope 必须是 global 或 project')
}

function scopeTargets(ctx, session, config, scope) {
  const roots = resolveRoots(config)
  const normalized = normalizeScope(scope, true)
  const targets = []
  if (normalized === 'auto' || normalized === 'global') {
    targets.push({
      scope: 'global',
      dir: roots.globalDir,
      index: path.join(roots.globalDir, 'MEMORY.md'),
    })
  }
  let project = null
  if (normalized === 'auto' || normalized === 'project') {
    project = resolveCurrentProject(ctx, session, roots)
    if (!project) {
      if (normalized === 'project') {
        throw new Error('无法确定当前会话所属的 DSH 项目（或工作区目录），不能使用 scope=project')
      }
    } else if (normalized === 'project' || project.kind === 'workspace' || fs.existsSync(project.dir)) {
      targets.push({
        scope: 'project',
        dir: project.dir,
        slug: project.slug,
        title: project.title,
        display: project.display,
        workspaceId: project.workspaceId ?? null,
        index: project.index,
        cwd: project.sessionCwd ?? null,
      })
    }
  }
  return { normalized, targets, project, roots }
}

function unquote(raw) {
  let s = String(raw ?? '').trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch { return s.slice(1, -1) }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

function parseFrontmatter(raw) {
  let text = String(raw ?? '')
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  const body = match ? text.slice(match[0].length) : text
  const fm = { has: Boolean(match), name: '', description: '', type: '', triggers: [], body, title: '' }
  if (match) {
    let inMetadata = false
    let inTriggers = false
    for (const line of match[1].split(/\r?\n/)) {
      if (/^[ \t]+/.test(line)) {
        if (inMetadata) {
          const typeMatch = /^[ \t]+type:[ \t]*(.*)$/.exec(line)
          if (typeMatch) fm.type = unquote(typeMatch[1])
        }
        if (inTriggers) {
          const itemMatch = /^[ \t]+-[ \t]*(.*)$/.exec(line)
          if (itemMatch) fm.triggers.push(unquote(itemMatch[1].trim()))
        }
        continue
      }
      inMetadata = false
      inTriggers = false
      const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line)
      if (!kv) continue
      const key = kv[1]
      const value = kv[2]
      if (key === 'metadata') {
        inMetadata = true
        if (value.trim() !== '') {
          const inlineType = /(?:^|[,\s{])type:[ \t]*([^,}\s]+)/.exec(value)
          if (inlineType) fm.type = unquote(inlineType[1])
        }
      } else if (key === 'name') {
        fm.name = unquote(value)
      } else if (key === 'description') {
        fm.description = unquote(value)
      } else if (key === 'type') {
        fm.type = unquote(value)
      } else if (key === 'triggers') {
        const trimmed = value.trim()
        if (trimmed === '') {
          inTriggers = true
        } else {
          const inline = trimmed.replace(/^\[/, '').replace(/\]$/, '')
          for (const part of inline.split(/[,，、;；]/)) {
            const item = unquote(part.trim())
            if (item !== '') fm.triggers.push(item)
          }
        }
      }
    }
  }
  const heading = /^#\s+(.+?)\s*$/m.exec(body)
  if (heading) fm.title = heading[1].trim()
  return fm
}

function singleLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function truncate(value, max) {
  const text = String(value ?? '')
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

function readEntryObject(filePath, scope, fileName) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const stat = fs.statSync(filePath)
    const fm = parseFrontmatter(raw)
    return {
      file: fileName,
      path: filePath,
      scope,
      name: fm.name || fileName.replace(/\.md$/i, ''),
      description: fm.description || '',
      type: fm.type || '',
      title: fm.title || fm.name || fileName.replace(/\.md$/i, ''),
      triggers: normalizeTriggerList([...(fm.triggers || []), ...parseBodyTriggers(fm.body)]) || [],
      body: fm.body,
      raw,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    }
  } catch {
    return null
  }
}

function listEntries(dir, scope) {
  if (!fs.existsSync(dir)) return []
  let names = []
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && entry.name.toLowerCase() !== 'memory.md')
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
  const entries = []
  for (const fileName of names) {
    const entry = readEntryObject(path.join(dir, fileName), scope, fileName)
    if (entry) entries.push(entry)
  }
  return entries
}

function normalizeEntryName(value, forWrite) {
  let s = String(value ?? '').trim()
  if (s === '') throw new Error('name 不能为空')
  if (/[\\/]/.test(s) || s.includes('..')) throw new Error('name 只能是条目文件名/名称，不能包含路径分隔符或 ..')
  if (/[<>:"|?*\u0000-\u001f]/.test(s)) throw new Error('name 不能包含 < > : " | ? * 或控制字符')
  if (s.toLowerCase().endsWith('.md')) s = s.slice(0, -3)
  if (s.toLowerCase() === 'memory') throw new Error('MEMORY.md 是索引文件，不能作为条目名')
  if (forWrite && !/^[a-z0-9][a-z0-9_-]{0,119}$/.test(s)) {
    throw new Error('name 需为 ASCII slug（小写字母/数字/下划线/短横线，首字符为小写字母或数字，最长 120 字符，不能含大写字母或点）')
  }
  if (s === '') throw new Error('name 不能为空')
  return `${s}.md`
}

function normalizeLinkTarget(link) {
  let target = String(link ?? '').trim()
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
  target = target.split('#')[0].split('?')[0].replace(/\\/g, '/')
  return target.slice(target.lastIndexOf('/') + 1)
}

/**
 * 索引条目链接的键：只认当前目录下的条目文件（`xxx.md` 或 `./xxx.md`）。
 * URL、子目录文档链接、非 Markdown 链接返回 null，避免增删/刷新对账时误删用户自己的链接。
 */
function indexEntryKey(link) {
  let target = String(link ?? '').trim()
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null
  target = target.split('#')[0].split('?')[0].replace(/\\/g, '/').trim()
  while (target.startsWith('./')) target = target.slice(2)
  if (target === '' || target.includes('/')) return null
  if (!/\.md$/i.test(target)) return null
  if (target.toLowerCase() === 'memory.md') return null
  return target.toLowerCase()
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let index = 0
  while (count < 50) {
    const found = haystack.indexOf(needle, index)
    if (found === -1) break
    count += 1
    index = found + needle.length
  }
  return count
}

function collectEntries(targets) {
  const entries = []
  for (const target of targets) {
    const list = target.scope === 'project'
      ? listEntries(target.dir, target.scope).map((entry) => ({ ...entry, projectSlug: target.slug }))
      : listEntries(target.dir, target.scope)
    entries.push(...list)
  }
  return entries
}

function searchEntries(entries, query, limit) {
  const phrase = query.toLowerCase()
  const rawTokens = phrase.split(/\s+/).filter(Boolean)
  const termSet = new Set(rawTokens)
  for (const token of rawTokens) {
    if (/[\u3040-\u9fff\uac00-\ud7af]/.test(token) && token.length > 2) {
      for (let i = 0; i < token.length - 1; i += 1) termSet.add(token.slice(i, i + 2))
    }
  }
  const terms = [...termSet]
  const hits = []
  for (const entry of entries) {
    const titleText = `${entry.name} ${entry.title}`.toLowerCase()
    const descriptionText = entry.description.toLowerCase()
    const fileText = entry.file.toLowerCase()
    const typeText = entry.type.toLowerCase()
    const bodyText = entry.body.toLowerCase()
    const combined = `${titleText}\n${descriptionText}\n${fileText}\n${typeText}\n${bodyText}`
    let score = 0
    const matchedTerms = new Set()
    let phraseMatched = false
    if (titleText.includes(phrase)) { score += 30; phraseMatched = true }
    if (descriptionText.includes(phrase)) { score += 18; phraseMatched = true }
    if (fileText.includes(phrase)) { score += 12; phraseMatched = true }
    if (typeText.includes(phrase)) { score += 6; phraseMatched = true }
    if (bodyText.includes(phrase)) {
      score += 8 + Math.min(countOccurrences(bodyText, phrase), 8) * 2
      phraseMatched = true
    }
    for (const term of terms) {
      let hit = false
      if (titleText.includes(term)) { score += 8; hit = true }
      if (descriptionText.includes(term)) { score += 4; hit = true }
      if (fileText.includes(term)) { score += 5; hit = true }
      if (typeText.includes(term)) { score += 3; hit = true }
      if (bodyText.includes(term)) {
        score += Math.min(countOccurrences(bodyText, term), 6) * 1.5
        hit = true
      }
      if (hit) matchedTerms.add(term)
    }
    const rawMatched = rawTokens.some((token) => combined.includes(token))
    const cjkBigramHits = terms.filter((term) => /[\u3040-\u9fff\uac00-\ud7af]/.test(term) && term.length === 2 && matchedTerms.has(term)).length
    if (!phraseMatched && !rawMatched && cjkBigramHits < 2) continue
    if (score <= 0) continue
    const snippets = []
    const bodyLines = entry.body.split(/\r?\n/)
    for (let i = 0; i < bodyLines.length; i += 1) {
      const line = bodyLines[i]
      const lower = line.toLowerCase()
      if (lower.includes(phrase) || terms.some((term) => term.length >= 2 && lower.includes(term))) {
        snippets.push({ line: i + 1, text: truncate(line.trim(), 220) })
        if (snippets.length >= 3) break
      }
    }
    if (snippets.length === 0 && entry.description) {
      snippets.push({ line: 0, text: truncate(singleLine(entry.description), 220) })
    }
    hits.push({
      scope: entry.scope,
      file: entry.file,
      name: entry.name,
      title: entry.title,
      description: truncate(singleLine(entry.description), 300),
      type: entry.type,
      score: Math.round(score * 10) / 10,
      snippets,
      mtimeMs: entry.mtimeMs,
    })
  }
  hits.sort((a, b) => (b.score - a.score) || (b.mtimeMs - a.mtimeMs))
  return hits.slice(0, limit).map(({ mtimeMs, ...rest }) => rest)
}

function formatSearchText(query, scopeLabel, results) {
  const lines = [`搜索 "${query}" — 命中 ${results.length} 条（范围：${scopeLabel}）`]
  if (results.length === 0) {
    lines.push('', '（未找到匹配条目。可换关键词，或改用 memory_read 读取已知条目，或查看系统提示中的 MEMORY.md 索引。）')
    return lines.join('\n')
  }
  results.forEach((result, index) => {
    lines.push('')
    lines.push(`${index + 1}. [${result.scope}] ${result.file}${result.type ? ` (${result.type})` : ''} — 相关度 ${result.score}`)
    if (result.description) lines.push(`   描述：${result.description}`)
    for (const snippet of result.snippets) {
      lines.push(snippet.line > 0 ? `   L${snippet.line}: ${snippet.text}` : `   ${snippet.text}`)
    }
  })
  return lines.join('\n')
}

function resolveReadCandidates(targets, inputName) {
  const fileName = normalizeEntryName(inputName, false)
  const stem = fileName.slice(0, -3).toLowerCase()
  const seen = new Set()
  const candidates = []
  for (const target of targets) {
    const direct = path.join(target.dir, fileName)
    let stat
    try { stat = fs.statSync(direct) } catch { stat = null }
    if (stat && stat.isFile()) {
      const key = direct.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        candidates.push({ target, file: fileName, path: direct, isIndex: false })
      }
    }
    for (const entry of listEntries(target.dir, target.scope)) {
      if (entry.file.toLowerCase() !== fileName.toLowerCase() && entry.name.toLowerCase() !== stem) continue
      const key = entry.path.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ target, file: entry.file, path: entry.path, isIndex: false, entry })
    }
  }
  return candidates
}

function formatReadText(candidate, fm, raw, offset, limit) {
  const lines = raw.split(/\r?\n/)
  const totalLines = lines.length
  const inRange = offset <= totalLines
  const start = inRange ? offset : totalLines + 1
  const slice = inRange ? lines.slice(start - 1, start - 1 + limit) : []
  const end = start + slice.length - 1
  const truncated = inRange && start - 1 + slice.length < totalLines
  const scopeLabel = candidate.target.scope === 'global' ? '全局记忆' : '项目记忆'
  const header = [
    `# ${scopeLabel}：${candidate.file}`,
    `路径：${candidate.path}`,
    `名称：${fm.name || candidate.file.replace(/\.md$/i, '')}｜类型：${fm.type || '未标注'}`,
    `描述：${singleLine(fm.description) || '（无）'}`,
    `行 ${slice.length > 0 ? start : 0}-${slice.length > 0 ? end : 0} / 共 ${totalLines} 行${truncated ? `（未读完，下一页 offset=${end + 1}）` : ''}`,
  ].join('\n')
  const numbered = slice.map((line, i) => `${String(start + i).padStart(4, ' ')}| ${line}`).join('\n')
  return {
    text: `${header}\n\n${numbered}${numbered ? '\n' : ''}`,
    totalLines,
    startLine: slice.length > 0 ? start : 0,
    endLine: slice.length > 0 ? end : 0,
    truncated,
    nextOffset: truncated ? end + 1 : null,
    content: slice.join('\n'),
  }
}

function yamlScalar(value) {
  const text = String(value ?? '')
  if (/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(text)) return text
  return JSON.stringify(text)
}

function buildFrontmatter(entryName, description, type, body, triggers) {
  const cleanBody = String(body ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '')
  const triggerLines = Array.isArray(triggers) && triggers.length > 0
    ? ['triggers:', ...triggers.map((item) => `  - ${yamlScalar(item)}`)]
    : []
  return [
    '---',
    `name: ${yamlScalar(entryName)}`,
    `description: ${yamlScalar(description)}`,
    'metadata:',
    `  type: ${yamlScalar(type)}`,
    ...triggerLines,
    '---',
    '',
    cleanBody,
    '',
  ].join('\n')
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath)
  ensureDir(dir)
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  fs.writeFileSync(tmp, content, 'utf8')
  try {
    fs.renameSync(tmp, filePath)
  } catch {
    try {
      fs.writeFileSync(filePath, content, 'utf8')
    } finally {
      try { fs.unlinkSync(tmp) } catch { /* ignore cleanup failure */ }
    }
  }
}

function sanitizeLinkTitle(value) {
  return singleLine(value).replace(/\[/g, '【').replace(/\]/g, '】').slice(0, 120) || 'memory'
}

function updateIndex(indexFile, scope, fileName, title, description, mode) {
  let text
  if (fs.existsSync(indexFile)) {
    text = fs.readFileSync(indexFile, 'utf8').replace(/^\uFEFF/, '')
  } else {
    text = `# ${scope === 'global' ? 'User Memory Index' : 'Project Memory Index'}\n`
  }
  let lines = text.split(/\r?\n/)
  const targetLower = fileName.toLowerCase()
  const desc = singleLine(description).slice(0, 800)
  let changed = false
  const linkLinePattern = /^-\s+\[([^\]]*)\]\(([^)]+)\)(.*)$/
  if (mode === 'remove') {
    const before = lines.length
    lines = lines.filter((line) => {
      const match = linkLinePattern.exec(line)
      return !(match && indexEntryKey(match[2]) === targetLower)
    })
    changed = lines.length !== before
  } else {
    let found = false
    for (let i = 0; i < lines.length; i += 1) {
      const match = linkLinePattern.exec(lines[i])
      if (!match || indexEntryKey(match[2]) !== targetLower) continue
      found = true
      const rest = match[3]
      const titleText = singleLine(title)
      const nextTitle = titleText !== '' ? sanitizeLinkTitle(titleText) : match[1]
      const linkBase = `- [${nextTitle}](${match[2]})`
      let next = lines[i]
      if (desc !== '') {
        next = `${linkBase} — ${desc}`
      } else if (nextTitle !== match[1]) {
        next = `${linkBase}${rest}`
      }
      if (next !== lines[i]) {
        lines[i] = next
        changed = true
      }
      break
    }
    if (!found) {
      const line = `- [${sanitizeLinkTitle(title || fileName.replace(/\.md$/i, ''))}](${fileName}) — ${desc}`
      const headingIndex = lines.findIndex((item) => item.trim() === AUTO_INDEX_SECTION)
      if (headingIndex === -1) {
        while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
        lines.push('', AUTO_INDEX_SECTION, line, '')
      } else {
        let end = lines.length
        for (let j = headingIndex + 1; j < lines.length; j += 1) {
          if (/^#{1,6}\s/.test(lines[j])) { end = j; break }
        }
        let insertAt = end
        while (insertAt > headingIndex + 1 && lines[insertAt - 1] === '') insertAt -= 1
        lines.splice(insertAt, 0, line)
        if (end === lines.length && lines[lines.length - 1] !== '') lines.push('')
      }
      changed = true
    }
  }
  if (changed) {
    let output = lines.join('\n')
    if (!output.endsWith('\n')) output += '\n'
    atomicWrite(indexFile, output)
  }
  return { changed }
}

function readIndexForPrompt(filePath, maxChars) {
  try {
    if (!fs.existsSync(filePath)) return { exists: false, text: '' }
    let text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    if (text.length > maxChars) {
      text = `${text.slice(0, maxChars)}\n\n…（索引超过 ${maxChars} 字符，已截断；请用 read 工具读取完整索引 ${filePath}）`
    }
    return { exists: true, text: text.replace(/\s+$/, '') }
  } catch (error) {
    return { exists: false, text: '', error: error instanceof Error ? error.message : String(error) }
  }
}

function writeProjectMetadata(project) {
  if (!project || project.kind !== 'workspace' || !project.workspaceId) return
  try {
    ensureDir(project.dir)
    const metadata = {
      id: project.workspaceId,
      title: project.title,
      mainDirectory: project.mainDirectory ?? null,
      updatedAt: new Date().toISOString(),
    }
    atomicWrite(path.join(project.dir, 'project.json'), `${JSON.stringify(metadata, null, 2)}\n`)
  } catch { /* metadata is best-effort */ }
}

function normalizeTriggerList(value) {
  if (!Array.isArray(value)) return null
  const result = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = singleLine(item)
      .replace(/^[`"'“”‘’]+|[`"'“”‘’]+$/g, '')
      .replace(/^[-*·]\s*/, '')
      .replace(/[。，,；;：:]+$/g, '')
      .trim()
    if (text.length < 2 || text.length > 40) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= 20) break
  }
  return result
}

function parseBodyTriggers(body) {
  const text = String(body ?? '')
  const collected = []
  const linePattern = /^(?:[ \t]*[-*][ \t]*)?(?:#{2,6}[ \t]*)?(?:\*\*)?(?:触发词|命中词|触发关键词)(?:\*\*)?[ \t]*[:：][ \t]*(.+)$/gm
  let match
  while ((match = linePattern.exec(text)) !== null) {
    for (const part of match[1].split(/[,，、;；|｜]/)) {
      const item = part.replace(/^[`"'“”‘’]+|[`"'“”‘’]+$/g, '').trim()
      if (item !== '') collected.push(item)
    }
  }
  const headingPattern = /^#{2,6}[ \t]*(触发词|命中词|触发关键词)[ \t]*$/gm
  while ((match = headingPattern.exec(text)) !== null) {
    const rest = text.slice(match.index + match[0].length)
    const endMatch = /\r?\n#{1,6}[ \t]/.exec(rest)
    const section = endMatch ? rest.slice(0, endMatch.index) : rest
    let started = false
    for (const rawLine of section.split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (trimmed === '') {
        if (started) break
        continue
      }
      if (trimmed.length > 60) {
        if (started) break
        continue
      }
      started = true
      const line = trimmed.replace(/^[-*·]\s*/, '').replace(/^\d+[.)、]\s*/, '')
      if (line === '') continue
      for (const part of line.split(/[,，、;；|｜]/)) {
        const item = part.replace(/^[`"'“”‘’]+|[`"'“”‘’]+$/g, '').trim()
        if (item !== '') collected.push(item)
      }
    }
  }
  return collected
}

function stripCjkAffixes(word) {
  let current = word
  let changed = true
  while (changed) {
    changed = false
    for (const prefix of TRIGGER_GENERIC_PREFIXES) {
      if (current.startsWith(prefix) && current.length - prefix.length >= 2) {
        current = current.slice(prefix.length)
        changed = true
      }
    }
    for (const suffix of TRIGGER_GENERIC_AFFIXES) {
      if (current.endsWith(suffix) && current.length - suffix.length >= 2) {
        current = current.slice(0, -suffix.length)
        changed = true
      }
    }
  }
  return current
}

function isNoiseTechToken(token, entry) {
  const lower = token.toLowerCase()
  const stem = String(entry?.file || entry?.name || '').replace(/\.md$/i, '').toLowerCase()
  if (stem && (lower === stem || lower.replace(/[-_]/g, '') === stem.replace(/[-_]/g, ''))) return true
  if (/^(?:feedback|project|reference|user|test-case|regress)-/.test(lower)) return true
  const parts = lower.split(/[._\/-]+/).filter(Boolean)
  if (parts.some((part) => part.length === 1)) return true
  if (parts.length > 1 && parts.every((part) => TRIGGER_TECH_STOPWORDS.has(part))) return true
  if (parts.length > 1 && parts.every((part) => /^(?:pass|fail|failed|blocked|resolved|fixed|active|success|failure|closed)\d*$/i.test(part))) return true
  if (/^[0-9a-f]{6,}$/i.test(lower) && /[a-f]/i.test(lower) && /\d/.test(lower)) return true
  if (parts.some((part) => /^[0-9a-f]{7,}$/i.test(part) && /[a-f]/i.test(part) && /\d/.test(part))) return true
  return false
}

function isMeaningfulTechToken(token, entry) {
  if (token.length < 3 || token.length > 48) return false
  if (/^\d+$/.test(token)) return false
  const lower = token.toLowerCase()
  if (TRIGGER_TECH_STOPWORDS.has(lower)) return false
  if (isNoiseTechToken(token, entry)) return false
  const hasDigit = /\d/.test(token)
  const hasSeparator = /[._\/-]/.test(token)
  const hasCamel = /[a-z][A-Z]/.test(token) || /^[A-Z]{2,}[a-z]/.test(token)
  const isAcronym = /^[A-Z]{2,}$/.test(token)
  const isTitleCase = /^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(token)
  if (!hasDigit && !hasSeparator && !hasCamel && !isAcronym && !isTitleCase && !TRIGGER_TECH_WHITELIST.has(lower)) return false
  if (isAcronym && lower.length <= 2) return false
  return true
}

function isGenericCjkCandidate(text) {
  if (text.length < 3 || text.length > 12) return true
  if (TRIGGER_GENERIC_TERMS.has(text)) return true
  for (const term of TRIGGER_GENERIC_TERMS) {
    if (term.length < 2) continue
    if (!text.includes(term)) continue
    const rest = text.split(term).join('')
    if (rest.length < 2) return true
  }
  return false
}

function extractAutoTriggers(entry) {
  const title = singleLine(entry.title)
  const description = singleLine(entry.description)
  const technical = []
  const techPattern = /[A-Za-z][A-Za-z0-9_]*(?:\[\])?(?:[._\/-][A-Za-z0-9_]+)*(?:\[\])?/g
  for (const source of [title, description]) {
    let matched
    while ((matched = techPattern.exec(source)) !== null) {
      const token = matched[0]
      if (isMeaningfulTechToken(token, entry)) technical.push(token)
    }
  }
  const compounds = []
  const cjkRuns = title.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cjkRuns) {
    const stripped = stripCjkAffixes(run)
    if (!/^[\u4e00-\u9fff]{3,12}$/.test(stripped)) continue
    if (isGenericCjkCandidate(stripped)) continue
    compounds.push(stripped)
  }
  return [...technical, ...compounds]
}

function deriveTriggers(entry, maxTriggers) {
  const limit = Number.isFinite(maxTriggers) && maxTriggers > 0
    ? Math.floor(maxTriggers)
    : DEFAULT_WORKSPACE_RULES_MAX_TRIGGERS
  const explicit = normalizeTriggerList([
    ...(Array.isArray(entry.triggers) ? entry.triggers : []),
    ...parseBodyTriggers(entry.body || ''),
  ]) || []
  const auto = extractAutoTriggers(entry)
  const result = []
  const seen = new Set()
  for (const candidate of [...explicit, ...auto]) {
    const text = singleLine(candidate)
    if (text.length < 2 || text.length > 40) continue
    const lower = text.toLowerCase()
    const isExplicit = explicit.some((item) => item.toLowerCase() === lower)
    if (!isExplicit) {
      if (TRIGGER_GENERIC_TERMS.has(text)) continue
      if (TRIGGER_TECH_STOPWORDS.has(lower)) continue
    }
    if (seen.has(lower)) continue
    seen.add(lower)
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

function sanitizeRuleText(value, maxChars) {
  return truncate(
    singleLine(value)
      .replace(/^#{1,6}\s*/, '')
      .replace(/[*_`>]+/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
    maxChars,
  )
}

function summarizeBodyTopic(body) {
  for (const rawLine of String(body ?? '').split(/\r?\n/)) {
    let line = rawLine.trim()
    if (line === '' || /^#{1,6}\s/.test(line) || /^```/.test(line) || /^\|/.test(line) || /^---/.test(line)) continue
    line = line.replace(/^[-*+]\s+/, '').replace(/^\d+[.)、]\s+/, '').replace(/^>\s*/, '')
    const summary = sanitizeRuleText(line, 160)
    if (summary !== '') return summary
  }
  return ''
}

function processEntryForRules(entry, maxTriggers) {
  const title = sanitizeRuleText(entry.title || entry.name || entry.file, 80) || entry.file
  const topic = sanitizeRuleText(entry.description, 160) || summarizeBodyTopic(entry.body) || '（无描述）'
  const triggers = deriveTriggers(entry, maxTriggers)
  return {
    scope: entry.scope,
    file: entry.file,
    title,
    topic,
    triggers,
    signature: `${Math.round(entry.mtimeMs)}:${entry.size ?? 0}`,
  }
}

function workspaceRulesMaxTriggers(cfg) {
  const raw = cfg.workspaceRulesMaxTriggers
  return Number.isFinite(raw) && raw > 0 ? Math.min(20, Math.floor(raw)) : DEFAULT_WORKSPACE_RULES_MAX_TRIGGERS
}

function projectForWorkspace(ctx, workspace, roots) {
  if (!isObject(workspace) || typeof workspace.id !== 'string' || workspace.id === '') return null
  const idSlug = workspaceSlug(workspace)
  if (!idSlug) return null
  const title = typeof workspace.title === 'string' && workspace.title.trim() !== ''
    ? singleLine(workspace.title)
    : idSlug
  migrateWorkspaceFolders(roots)
  reconcileWorkspaceTitle(roots, workspace.id, title)
  const existingFolder = findWorkspaceProjectFolder(roots, workspace.id)
  const slug = existingFolder || workspaceFolderName(title, idSlug)
  const dir = path.join(roots.projectsDir, slug)
  return {
    kind: 'workspace',
    workspaceId: workspace.id,
    slug,
    title,
    display: title,
    dir,
    index: path.join(dir, 'MEMORY.md'),
    mainDirectory: workspaceMainDirectory(ctx, workspace),
    matchedCwd: null,
    sessionCwd: undefined,
  }
}

function workspaceRulesFolderName(project) {
  if (project.kind === 'workspace' && typeof project.workspaceId === 'string' && project.workspaceId.trim() !== '') {
    return project.slug
  }
  return `cwd-${project.slug}`
}

function workspaceRulesFiles(project, roots) {
  let folder = workspaceRulesFolderName(project)
  // 无 project.json 的 cwd 回退项目若本就有同名规则目录（如 p1），沿用原目录而非另建 cwd-p1
  if (project.kind !== 'workspace' && typeof project.slug === 'string' && project.slug !== '' && project.slug !== folder) {
    const legacyDir = path.join(roots.workspaceRulesDir, project.slug)
    try {
      if (fs.existsSync(path.join(legacyDir, WORKSPACE_RULES_STATE_FILE)) || fs.existsSync(path.join(legacyDir, WORKSPACE_RULES_MD))) folder = project.slug
    } catch { /* keep default folder */ }
  }
  const dir = path.join(roots.workspaceRulesDir, folder)
  return {
    dir,
    rulesFile: path.join(dir, WORKSPACE_RULES_MD),
    stateFile: path.join(dir, WORKSPACE_RULES_STATE_FILE),
  }
}

function renderWorkspaceRulesMarkdown(entries, project, roots, generatedAt) {
  const globalEntries = entries.filter((entry) => entry.scope === 'global').sort((a, b) => a.file.localeCompare(b.file))
  const projectEntries = entries.filter((entry) => entry.scope === 'project').sort((a, b) => a.file.localeCompare(b.file))
  const globalIndexFile = path.join(roots.globalDir, 'MEMORY.md')
  const projectIndexFile = project.index || project.indexFile || path.join(project.dir, 'MEMORY.md')
  const projectLabel = project.display || project.title || project.slug
  const lineFor = (entry) => {
    const triggers = entry.triggers.length > 0
      ? entry.triggers.map((item) => `\`${String(item).replace(/`/g, '')}\``).join('、')
      : '（无，按主题关键词命中）'
    return `- **${entry.title}**（文件：\`${entry.file}\`）— 主题：${entry.topic}｜触发词：${triggers}`
  }
  const lines = [
    '# DSH 工作区规则索引（dsh-memory-files 自动维护）',
    '',
    '> **工作区规则强制执行**：本文件只存索引、主题与触发词，不存规则正文；但命中触发词或主题时**必须**按索引读取对应记忆条目正文并严格执行，不得跳过、不得只凭摘要行动。索引摘要不等于已读正文。',
    `> 本文件只属于工作区「${projectLabel}」${project.workspaceId ? `（DSH 项目 ID：${project.workspaceId}）` : ''}，仅包含全局记忆与本工作区项目记忆（按工作区 ID 隔离，不同工作区互不干扰）。触发词命中后：全局条目用 \`memory_read\`（scope=global）或读 \`${globalIndexFile}\` 指向的文件；项目条目用 \`memory_read\`（scope=project）或读 \`${projectIndexFile}\` 指向的文件。`,
    `> 全局记忆索引：${globalIndexFile}`,
    `> 项目记忆索引：${projectIndexFile}`,
    `> 生成时间：${generatedAt}`,
    '',
    `### 全局记忆（${globalEntries.length} 条）`,
  ]
  if (globalEntries.length === 0) lines.push('（暂无条目）')
  else for (const entry of globalEntries) lines.push(lineFor(entry))
  lines.push('', `### 项目记忆（${projectEntries.length} 条）`)
  if (projectEntries.length === 0) lines.push('（暂无条目）')
  else for (const entry of projectEntries) lines.push(lineFor(entry))
  return `${lines.join('\n')}\n`
}

function writeWorkspaceRulesMarkdown(rulesFile, markdown) {
  try {
    if (fs.existsSync(rulesFile) && fs.readFileSync(rulesFile, 'utf8') === markdown) {
      return { changed: false }
    }
    atomicWrite(rulesFile, markdown)
    return { changed: true }
  } catch (error) {
    return { changed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function readWorkspaceState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return null
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''))
    if (!isObject(parsed) || !isObject(parsed.entries)) return { entries: parsed?.entries }
    return parsed
  } catch {
    return null
  }
}

function syncWorkspaceRulesForProject(ctx, config, project, options = {}) {
  const cfg = cfgOf(config)
  if (cfg.workspaceRules === false) return { ok: false, skipped: true, reason: 'disabled', text: '工作区规则已禁用（workspaceRules=false）。' }
  if (!project) return { ok: false, skipped: true, reason: 'no_project', text: '当前会话未关联工作区/项目，未生成工作区规则。' }
  const roots = resolveRoots(cfg)
  ensureDir(project.dir)
  if (project.kind === 'workspace') writeProjectMetadata(project)
  const { dir: rulesDir, rulesFile, stateFile } = workspaceRulesFiles(project, roots)
  ensureDir(rulesDir)
  const prevState = readWorkspaceState(stateFile)
  const prevEntries = isObject(prevState?.entries) ? prevState.entries : {}
  const maxTriggers = workspaceRulesMaxTriggers(cfg)
  const allEntries = [
    ...listEntries(roots.globalDir, 'global'),
    ...listEntries(project.dir, 'project'),
  ]
  const entries = {}
  const added = []
  const updated = []
  let unchanged = 0
  for (const entry of allEntries) {
    const key = `${entry.scope}:${entry.file.toLowerCase()}`
    const signature = `${Math.round(entry.mtimeMs)}:${entry.size ?? 0}`
    const prev = prevEntries[key]
    const reusable = !options.refresh && !options.force
      && prevState?.version === WORKSPACE_RULES_STATE_VERSION
      && prevState?.maxTriggers === maxTriggers
      && prev
      && prev.signature === signature
      && typeof prev.title === 'string'
      && typeof prev.topic === 'string'
      && Array.isArray(prev.triggers)
    if (reusable) {
      entries[key] = prev
      unchanged += 1
      continue
    }
    const processed = processEntryForRules(entry, maxTriggers)
    if (prev) {
      const same = prev.signature === processed.signature
        && prev.title === processed.title
        && prev.topic === processed.topic
        && JSON.stringify(prev.triggers) === JSON.stringify(processed.triggers)
        && prev.scope === processed.scope
      if (same) {
        entries[key] = prev
        unchanged += 1
      } else {
        entries[key] = processed
        updated.push(entry.file)
      }
    } else {
      entries[key] = processed
      added.push(entry.file)
    }
  }
  const removed = []
  for (const key of Object.keys(prevEntries)) {
    if (!entries[key]) removed.push(prevEntries[key]?.file || key)
  }
  const entriesChanged = added.length > 0 || updated.length > 0 || removed.length > 0 || !prevState
  const generatedAt = entriesChanged || typeof prevState?.generatedAt !== 'string'
    ? new Date().toISOString()
    : prevState.generatedAt
  const entryList = Object.values(entries)
  const markdown = renderWorkspaceRulesMarkdown(entryList, project, roots, generatedAt)
  const writeResult = writeWorkspaceRulesMarkdown(rulesFile, markdown)
  const nextState = {
    version: WORKSPACE_RULES_STATE_VERSION,
    maxTriggers,
    workspaceId: project.workspaceId ?? null,
    workspaceSlug: project.slug,
    title: project.title,
    mainDirectory: project.mainDirectory ?? null,
    rulesFile,
    generatedAt,
    entries,
  }
  try {
    const prevSerialized = prevState ? JSON.stringify(prevState) : ''
    const nextSerialized = JSON.stringify(nextState)
    if (prevSerialized !== nextSerialized) atomicWrite(stateFile, `${JSON.stringify(nextState, null, 2)}\n`)
  } catch { /* state is best-effort */ }
  const globalCount = entryList.filter((entry) => entry.scope === 'global').length
  const projectCount = entryList.length - globalCount
  const ok = !writeResult.error
  const text = [
    ok
      ? `已${writeResult.changed ? '更新' : '检查'}工作区规则：${rulesFile}`
      : `工作区规则写入失败：${writeResult.error}`,
    `工作区：${project.display || project.title || project.slug}${project.workspaceId ? `（ID：${project.workspaceId}）` : ''}`,
    `条目：全局 ${globalCount} 条 + 项目 ${projectCount} 条 = ${entryList.length} 条`,
    `本次变更：新增 ${added.length}、更新 ${updated.length}、删除 ${removed.length}、未变 ${unchanged}`,
    `状态文件：${stateFile}`,
    '说明：工作区规则为强制规则索引，只保存索引、主题与触发词；命中后必须按索引读取对应记忆正文后执行。',
  ].join('\n')
  return {
    ok,
    skipped: false,
    error: writeResult.error,
    project: project.slug,
    projectTitle: project.title,
    workspaceId: project.workspaceId ?? null,
    mainDirectory: project.mainDirectory ?? null,
    rulesFile,
    stateFile,
    fileChanged: Boolean(writeResult.changed),
    entriesChanged,
    added,
    updated,
    removed,
    unchanged,
    totalGlobal: globalCount,
    totalProject: projectCount,
    total: entryList.length,
    generatedAt,
    entries: entryList,
    text,
  }
}

function describeWorkspaceRules(project, config) {
  const cfg = cfgOf(config)
  if (cfg.workspaceRules === false) return { ok: false, skipped: true, reason: 'disabled', text: '工作区规则已禁用（workspaceRules=false）。' }
  if (!project) return { ok: false, skipped: true, reason: 'no_project', text: '当前会话未关联工作区/项目。' }
  const roots = resolveRoots(cfg)
  const { rulesFile, stateFile } = workspaceRulesFiles(project, roots)
  const state = readWorkspaceState(stateFile)
  const entries = state && isObject(state.entries) ? Object.values(state.entries) : []
  const globalCount = entries.filter((entry) => entry.scope === 'global').length
  const projectCount = entries.length - globalCount
  let fileExists = false
  try {
    fileExists = fs.existsSync(rulesFile)
  } catch { fileExists = false }
  const text = [
    `工作区规则文件：${rulesFile}`,
    `工作区：${project.display || project.title || project.slug}${project.workspaceId ? `（ID：${project.workspaceId}）` : ''}`,
    `文件存在：${fileExists ? '是' : '否'}`,
    `条目：全局 ${globalCount} 条 + 项目 ${projectCount} 条 = ${entries.length} 条`,
    `最近生成：${typeof state?.generatedAt === 'string' ? state.generatedAt : '（尚未生成）'}`,
    '如需立即同步新增/变更的记忆条目，请执行 memory_workspace_rules(action="sync")。',
  ].join('\n')
  return {
    ok: true,
    skipped: false,
    project: project.slug,
    projectTitle: project.title,
    workspaceId: project.workspaceId ?? null,
    mainDirectory: project.mainDirectory ?? null,
    rulesFile,
    stateFile,
    fileExists,
    totalGlobal: globalCount,
    totalProject: projectCount,
    total: entries.length,
    generatedAt: typeof state?.generatedAt === 'string' ? state.generatedAt : null,
    entries,
    text,
  }
}

function maybeSyncCurrentWorkspace(ctx, config, session, options = {}) {
  const cfg = cfgOf(config)
  if (cfg.workspaceRules === false) return null
  const roots = resolveRoots(cfg)
  const project = resolveCurrentProject(ctx, session, roots)
  if (!project) return null
  try {
    return syncWorkspaceRulesForProject(ctx, cfg, project, options)
  } catch (error) {
    return { ok: false, skipped: true, reason: 'error', error: error instanceof Error ? error.message : String(error) }
  }
}

/** 设置 autoSync=true 时：记忆写入/删除后自动同步当前工作区规则；关闭时返回 null 不做任何同步。 */
function autoSyncAfterMutation(ctx, config, session) {
  const cfg = cfgOf(config)
  if (cfg.autoSync !== true || cfg.workspaceRules === false) return null
  try {
    return maybeSyncCurrentWorkspace(ctx, cfg, session, { force: true })
  } catch (error) {
    return { ok: false, skipped: false, reason: 'error', error: error instanceof Error ? error.message : String(error) }
  }
}

function autoSyncText(synced) {
  if (!synced) return ''
  if (synced.ok) return `自动同步：已更新工作区规则 ${synced.rulesFile}（新增 ${synced.added?.length ?? 0}、更新 ${synced.updated?.length ?? 0}、删除 ${synced.removed?.length ?? 0}）`
  if (synced.skipped) {
    const reason = synced.reason === 'disabled' ? '工作区规则已禁用' : synced.reason === 'no_project' ? '当前会话未关联项目' : (synced.error || synced.reason || '跳过')
    return `自动同步：未更新工作区规则（${reason}）`
  }
  return `自动同步：工作区规则更新失败（${synced.error || synced.reason || '未知错误'}）`
}

function messageText(message) {
  if (typeof message === 'string') return message
  if (!isObject(message)) return ''
  const content = message.content ?? message.text ?? message.parts ?? message.message?.content ?? message.body
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part
      if (isObject(part)) return typeof part.text === 'string' ? part.text : (typeof part.content === 'string' ? part.content : '')
      return ''
    }).join('\n')
  }
  return ''
}

function detectWorkspaceRulesTrigger(messages) {
  if (!Array.isArray(messages)) return false
  for (const message of messages) {
    if (typeof message?.role === 'string' && message.role !== 'user') continue
    if (WORKSPACE_RULES_TRIGGER_RE.test(messageText(message))) return true
  }
  return false
}

function makeWorkspaceRulesTool(ctx, config) {
  return {
    name: 'memory_workspace_rules',
    description: '更新或查看当前会话所属工作区的工作区规则（写入独立的规则目录：记忆根目录/workspace-rules/<项目标题-工作区ID>/rules.md，未关联项目时用 workspace-rules/cwd-<目录标识>/rules.md；不放在项目记忆目录；只保存全局记忆与本工作区项目记忆的索引、主题和触发词，规则强制执行；按工作区隔离，不会写入或读取其他工作区的规则，也不改动工作区 AGENTS.md）。用户说「更新工作区规则」「刷新工作区规则」「同步工作区规则」时调用 action=sync；action=status 只查看状态不写入。',
    parameters: {
      type: 'object',
      additionalProperties: true,
      properties: {
        action: { type: 'string', enum: ['sync', 'status'], description: '默认 sync：立即提取新增/变更/删除的记忆条目并更新工作区规则；status：只查看当前状态' },
        refresh: { type: 'boolean', description: '仅 action=sync 有效：true 时重新整理所有条目的主题与触发词（默认只处理新增/变更的条目）' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    isConcurrencySafe() { return false },
    async execute(args, exec) {
      const cfg = cfgOf(config)
      const action = isObject(args) && args.action === 'status' ? 'status' : 'sync'
      const session = exec?.agent?.session
      const roots = resolveRoots(cfg)
      const project = resolveCurrentProject(ctx, session, roots)
      if (!project) throw new Error('当前会话未关联 DSH 项目/工作区，无法维护工作区规则')
      if (action === 'status') {
        return describeWorkspaceRules(project, cfg)
      }
      const result = syncWorkspaceRulesForProject(ctx, cfg, project, { refresh: isObject(args) && args.refresh === true })
      return result
    },
  }
}

function buildPromptText(ctx, config, context) {
  const cfg = cfgOf(config)
  if (cfg.inject === false) return ''
  const roots = resolveRoots(cfg)
  const maxChars = Number.isFinite(cfg.maxIndexChars) && cfg.maxIndexChars > 0
    ? Math.min(Math.floor(cfg.maxIndexChars), 200000)
    : DEFAULT_MAX_INDEX_CHARS
  const session = context?.session
  const project = resolveCurrentProject(ctx, session, roots)
  const projectDisplay = project ? (project.display || project.title || project.slug) : ''
  const globalFile = path.join(roots.globalDir, 'MEMORY.md')
  const globalIndex = readIndexForPrompt(globalFile, maxChars)
  const projectFile = project ? path.join(project.dir, 'MEMORY.md') : ''
  const projectIndex = project ? readIndexForPrompt(projectFile, maxChars) : { exists: false, text: '' }

  const lines = [
    '# DSH 长期记忆（Markdown 记忆文件）',
    '',
    '本插件把长期记忆保存为 Markdown 文件（不是 SQLite）。下面“全局记忆索引”和“当前项目记忆索引”已由插件自动注入本会话上下文；索引只是索引起点，不代表各条目的正文已经读过。',
    '',
    '## 使用规则',
    '1. 需要查看某条记忆正文：调用 `memory_read`（`name` 传索引中的文件名或条目名，`scope` 可传 auto/global/project；可分段 offset/limit），或直接用 `read` 工具读索引给出的绝对路径。不要假装读过尚未读取的正文。',
    '2. 需要查找记忆：调用 `memory_search`（必填 query；scope 默认 auto = 全局 + 当前项目；可显式传 global 或 project）。',
    '3. 写入/更新记忆：仅在用户明确说“记住/写入记忆/记下来”或既定工作流要求归档时调用 `memory_write`，不要擅自写入。`scope=global` 的条目必须去项目化（不含具体项目名、路径、IP、账号、Bug 号、专属字段等）；项目专属事实写 `scope=project`。凭据、token、密码、密钥不得写入记忆或报告。',
    '4. 冲突优先级：用户当轮最新指令 > 工作区规则（AGENTS.md 硬规则 + 工作区规则索引）> 项目记忆 > 全局记忆；工作区规则为强制遵守项，命中触发词/主题必须读取对应记忆正文并执行；与用户最新指令冲突时以用户为准，并按需更新记忆。',
    '5. 用户说“新会话载入 / 加载数据 / 载入数据”时：索引已自动注入，简短回执已加载的全局（和当前项目）索引，并说明需要哪条正文时会用 memory_read 读取；索引已读 ≠ 条目正文已读。不要要求用户再手动触发加载索引。',
    '6. `scope=project` 的读写只作用于当前会话所属的 DSH 项目（工作区）的独立记忆；不同 DSH 项目即使目录相同也彼此隔离，子代理继承父会话的项目。当前会话未关联项目且没有项目记忆目录时只有全局记忆可用；不要读取或写入其他项目的项目记忆。',
    '7. 删除记忆：仅在用户明确要求遗忘/删除某条记忆时调用 `memory_forget`（会删除条目文件并从索引移除链接）。',
    '8. 工作区规则由本插件按工作区独立维护（工作区规则单独存放于工作区规则目录，每个工作区一个独立文件夹，按工作区 ID 隔离、不同工作区遵守内容不同，不放在项目记忆目录，不改动 AGENTS.md），只包含全局记忆与本工作区项目记忆的索引、主题和触发词；**工作区规则为强制执行**：命中触发词或主题时必须按索引实际读取对应记忆正文并执行，不得只凭摘要行动。新会话创建、每轮提示组装和后台定时不会自动刷新规则文件；在记忆管理界面编辑/删除记忆文件或点击「刷新」时，插件会同步更新索引与规则文件；开启 autoSync 时通过工具写入/删除记忆后也会自动同步。用户明确要求「更新/刷新/同步工作区规则」时，调用 `memory_workspace_rules`（action=sync）主动同步。保存记忆目录设置（改根目录/子目录或迁移）后，插件会自动刷新已有工作区规则文件中的目录路径。',
    '',
  ]
  lines.push('## 全局记忆索引')
  lines.push(`路径：${globalFile}`)
  if (globalIndex.exists) {
    lines.push(globalIndex.text)
  } else {
    lines.push(globalIndex.error ? `（无法读取全局记忆索引：${truncate(globalIndex.error, 200)}）` : '（尚未建立全局记忆索引。）')
  }
  lines.push('')
  if (project) {
    lines.push(`## 当前项目记忆索引（${projectDisplay}）`)
    lines.push(`路径：${projectFile}`)
    if (project.kind === 'workspace' && project.workspaceId) lines.push(`DSH 项目 ID：${project.workspaceId}`)
    if (projectIndex.exists) {
      lines.push(projectIndex.text)
    } else {
      lines.push('（当前项目尚未建立项目记忆索引；只有全局记忆可用。）')
    }
  } else {
    lines.push('## 当前项目记忆索引')
    lines.push('（当前会话既未关联 DSH 项目也没有工作区目录；本会话只注入全局记忆索引。）')
  }
  if (project && cfg.workspaceRules !== false) {
    const { rulesFile } = workspaceRulesFiles(project, roots)
    const rulesMaxChars = Number.isFinite(cfg.workspaceRulesMaxChars) && cfg.workspaceRulesMaxChars > 0
      ? Math.min(Math.floor(cfg.workspaceRulesMaxChars), 200000)
      : 30000
    const rulesText = readIndexForPrompt(rulesFile, rulesMaxChars)
    lines.push('')
    lines.push('## 当前工作区规则（强制执行）')
    lines.push(`路径：${rulesFile}`)
    lines.push('本工作区规则按当前工作区独立维护（不同工作区互不干扰），命中触发词或主题必须按索引读取全局/本项目记忆正文并严格执行。')
    if (rulesText.exists) {
      lines.push(rulesText.text)
    } else {
      lines.push('（当前工作区尚未生成工作区规则；可调用 memory_workspace_rules(action="sync") 生成。）')
    }
  }
  return `${lines.join('\n')}\n`
}

function makeSearchTool(ctx, config) {
  return {
    name: 'memory_search',
    description: '在 DSH 长期记忆（Markdown 条目：全局 + 当前项目）中按关键词搜索。返回命中条目文件名、描述与片段；需要正文时再用 memory_read。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '搜索关键词或句子（必填，不能为空）' },
        scope: { type: 'string', enum: ['auto', 'global', 'project'], description: '搜索范围；默认 auto = 全局 + 当前项目' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '最多返回条数，默认 8' },
      },
      required: ['query'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    isConcurrencySafe() { return true },
    async execute(args, exec) {
      const rawQuery = isObject(args) && typeof args.query === 'string' ? args.query.trim() : ''
      const query = rawQuery.slice(0, 500)
      if (query === '') throw new Error('query 不能为空')
      const scope = isObject(args) ? args.scope : undefined
      const limitRaw = isObject(args) ? args.limit : undefined
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, Math.floor(limitRaw))) : 8
      const { normalized, targets, project } = scopeTargets(ctx, exec?.agent?.session, config, scope)
      const searchable = targets.filter((target) => target.scope === 'global' || fs.existsSync(target.dir))
      const entries = collectEntries(searchable)
      const results = searchEntries(entries, query, limit)
      const scopeLabel = searchable.map((target) => target.scope === 'project' ? `project:${target.display || target.title || target.slug}` : 'global').join(' + ') || '（无可用记忆目录）'
      const text = formatSearchText(query, scopeLabel, results)
      return {
        query,
        scope: normalized,
        project: project ? project.slug : null,
        projectTitle: project ? project.title : null,
        workspaceId: project?.workspaceId ?? null,
        entriesScanned: entries.length,
        count: results.length,
        results,
        text,
      }
    },
  }
}

function makeReadTool(ctx, config) {
  return {
    name: 'memory_read',
    description: '读取一条 DSH 长期记忆条目的正文（Markdown）。name 可传索引中的文件名或条目名；默认只读当前项目+全局，可用 scope 指定；长条目可分段读取。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: '条目文件名（如 feedback-xxx.md）、条目名或索引中的链接目标' },
        scope: { type: 'string', enum: ['auto', 'global', 'project'], description: '读取范围；默认 auto' },
        offset: { type: 'integer', minimum: 1, description: '起始行号（从 1 开始），默认 1' },
        limit: { type: 'integer', minimum: 1, maximum: 1000, description: '最多读取行数，默认 250，最大 1000' },
      },
      required: ['name'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    isConcurrencySafe() { return true },
    async execute(args, exec) {
      const inputName = isObject(args) && typeof args.name === 'string' ? args.name.trim() : ''
      if (inputName === '') throw new Error('name 不能为空')
      const scope = isObject(args) ? args.scope : undefined
      const offsetRaw = isObject(args) ? args.offset : undefined
      const limitRaw = isObject(args) ? args.limit : undefined
      const offset = Number.isFinite(offsetRaw) ? Math.max(1, Math.floor(offsetRaw)) : 1
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(1000, Math.floor(limitRaw))) : 250
      const { normalized, targets, project } = scopeTargets(ctx, exec?.agent?.session, config, scope)
      const candidates = resolveReadCandidates(targets, inputName)
      if (candidates.length === 0) {
        throw new Error(`未找到记忆条目 "${inputName}"（scope=${normalized}${project ? `，项目 ${project.display || project.title || project.slug}` : ''}）。可查看索引中的文件名，或先用 memory_search 搜索。`)
      }
      if (candidates.length > 1) {
        const list = candidates.map((candidate) => `${candidate.target.scope}:${candidate.file}`).join('、')
        throw new Error(`条目 "${inputName}" 在多个范围命中：${list}。请用 scope=global 或 scope=project 指定。`)
      }
      const candidate = candidates[0]
      const raw = fs.readFileSync(candidate.path, 'utf8')
      const fm = parseFrontmatter(raw)
      const formatted = formatReadText(candidate, fm, raw, offset, limit)
      return {
        scope: candidate.target.scope,
        project: project ? project.slug : null,
        projectTitle: project ? project.title : null,
        file: candidate.file,
        path: candidate.path,
        name: fm.name || candidate.file.replace(/\.md$/i, ''),
        title: fm.title || fm.name || candidate.file.replace(/\.md$/i, ''),
        description: singleLine(fm.description),
        type: fm.type,
        offset: formatted.startLine > 0 ? formatted.startLine : offset,
        limit,
        totalLines: formatted.totalLines,
        truncated: formatted.truncated,
        nextOffset: formatted.nextOffset,
        content: formatted.content,
        text: formatted.text,
      }
    },
  }
}

function makeWriteTool(ctx, config) {
  return {
    name: 'memory_write',
    description: '新建或更新一条 DSH 长期记忆（Markdown 条目 + 自动维护 MEMORY.md 索引）。只在用户明确要求记住/写入或既定工作流归档时使用。global 条目必须去项目化；project 条目写入当前会话所属 DSH 项目（工作区）的独立记忆。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scope: { type: 'string', enum: ['global', 'project'], description: '记忆范围：global（跨项目全局）或 project（当前 DSH 项目/工作区专属）' },
        name: { type: 'string', description: '条目文件名/名称（ASCII slug，不含 .md 亦可；同名则更新）' },
        title: { type: 'string', description: '（可选）写入索引时显示的标题；更新已有条目时若提供则同步更新索引链接标题，省略则保留原标题' },
        description: { type: 'string', description: '一句话描述（写入 frontmatter description 与索引摘要）；新建时省略则使用 name' },
        type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '记忆类型，默认 global=reference、project=project（或沿用已有条目的类型）' },
        triggers: { type: 'array', items: { type: 'string' }, description: '（可选）该条目的触发词列表：只用专用词/组合词，避免“测试/数据/规则/更新”等常规易混词；写入 frontmatter triggers，优先用于工作区规则索引' },
        content: { type: 'string', description: '条目 Markdown 正文（不含 frontmatter；如带 frontmatter 会被解析并剥离）。新建必填；更新时省略则保留原正文' },
      },
      required: ['scope', 'name'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    isConcurrencySafe() { return false },
    async execute(args, exec) {
      if (!isObject(args)) throw new Error('参数无效')
      const scope = normalizeScope(args.scope, false)
      const fileName = normalizeEntryName(args.name, true)
      const entryName = fileName.slice(0, -3)
      const { targets, project } = scopeTargets(ctx, exec?.agent?.session, config, scope)
      const target = targets.find((item) => item.scope === scope)
      if (!target) throw new Error(scope === 'project' ? '无法确定当前会话所属的 DSH 项目（或工作区目录），不能写入项目记忆' : '无法定位全局记忆目录')
      if (!target.dir) throw new Error('无法确定记忆目录')
      ensureDir(target.dir)
      if (scope === 'project') writeProjectMetadata(project)
      const filePath = path.join(target.dir, fileName)
      const existed = fs.existsSync(filePath)
      const existing = existed ? readEntryObject(filePath, scope, fileName) : null
      const existingFm = existing ? parseFrontmatter(existing.raw) : { has: false, body: '', name: '', description: '', type: '', triggers: [] }
      let incomingFm = { has: false, body: '', description: '', type: '', triggers: [] }
      const hasContent = typeof args.content === 'string'
      if (hasContent) {
        const parsed = parseFrontmatter(args.content)
        if (parsed.has) incomingFm = parsed
        else incomingFm = { has: false, body: args.content, description: '', type: '', triggers: [] }
      }
      if (!existed && !hasContent) throw new Error('新建记忆时 content 不能为空')
      if (!existed && hasContent && incomingFm.body.trim() === '') throw new Error('content 正文不能为空')
      const description = typeof args.description === 'string'
        ? args.description
        : (incomingFm.description || existingFm.description || entryName)
      const typeCandidate = typeof args.type === 'string' && args.type.trim() !== ''
        ? args.type.trim()
        : (incomingFm.type || existingFm.type || (scope === 'global' ? 'reference' : 'project'))
      if (!MEMORY_TYPES.has(typeCandidate)) throw new Error(`type 必须是 ${[...MEMORY_TYPES].join('/')} 之一`)
      const body = hasContent ? incomingFm.body : existingFm.body
      const incomingTriggers = normalizeTriggerList(args.triggers)
      const triggers = incomingTriggers !== null
        ? incomingTriggers
        : ((incomingFm.triggers && incomingFm.triggers.length > 0) ? normalizeTriggerList(incomingFm.triggers) : normalizeTriggerList(existingFm.triggers || [])) || []
      const frontmatter = buildFrontmatter(entryName, description, typeCandidate, body, triggers)
      atomicWrite(filePath, frontmatter)
      const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
      const indexResult = updateIndex(target.index, scope, fileName, title || existingFm.title || entryName, description, 'upsert')
      const synced = autoSyncAfterMutation(ctx, config, exec?.agent?.session)
      const text = [
        `已${existed ? '更新' : '写入'}${scope === 'global' ? '全局' : '项目'}记忆：${fileName}`,
        `路径：${filePath}`,
        `类型：${typeCandidate}`,
        `描述：${singleLine(description) || '（无）'}`,
        triggers.length > 0 ? `触发词：${triggers.join('、')}` : '',
        `索引：${indexResult.changed ? `已更新 ${target.index}` : '无需变更'}`,
        scope === 'project' && project ? `项目：${project.display || project.title || project.slug}` : '',
        autoSyncText(synced),
      ].filter(Boolean).join('\n')
      return {
        ok: true,
        scope,
        project: project ? project.slug : null,
        projectTitle: project ? project.title : null,
        workspaceId: project?.workspaceId ?? null,
        file: fileName,
        path: filePath,
        created: !existed,
        updated: existed,
        type: typeCandidate,
        title: title || existingFm.title || entryName,
        description: singleLine(description),
        triggers,
        indexChanged: indexResult.changed,
        index: target.index,
        autoSynced: Boolean(synced && synced.ok && !synced.skipped),
        autoSyncText: autoSyncText(synced) || null,
        rulesFile: synced?.rulesFile ?? null,
        text,
      }
    },
  }
}

function makeForgetTool(ctx, config) {
  return {
    name: 'memory_forget',
    description: '删除一条 DSH 长期记忆（条目文件 + 索引中的链接）。只应在用户明确要求遗忘/删除该记忆时调用；不可恢复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scope: { type: 'string', enum: ['global', 'project'], description: 'global 或 project' },
        name: { type: 'string', description: '要删除的条目文件名或条目名' },
      },
      required: ['scope', 'name'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    isConcurrencySafe() { return false },
    async execute(args, exec) {
      if (!isObject(args)) throw new Error('参数无效')
      const scope = normalizeScope(args.scope, false)
      const inputName = typeof args.name === 'string' ? args.name.trim() : ''
      if (inputName === '') throw new Error('name 不能为空')
      const { targets, project } = scopeTargets(ctx, exec?.agent?.session, config, scope)
      const target = targets.find((item) => item.scope === scope)
      if (!target) throw new Error(scope === 'project' ? '无法确定当前会话所属的 DSH 项目（或工作区目录），不能删除项目记忆' : '无法定位全局记忆目录')
      const fileName = normalizeEntryName(inputName, false)
      const stem = fileName.slice(0, -3).toLowerCase()
      let match = null
      const direct = path.join(target.dir, fileName)
      if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
        match = { file: fileName, path: direct }
      } else {
        const found = listEntries(target.dir, scope).filter((entry) => entry.file.toLowerCase() === fileName.toLowerCase() || entry.name.toLowerCase() === stem)
        if (found.length > 1) throw new Error(`条目 "${inputName}" 在 ${scope} 中匹配到多个文件，请传文件名：${found.map((entry) => entry.file).join('、')}`)
        if (found.length === 1) match = { file: found[0].file, path: found[0].path }
      }
      if (!match) throw new Error(`未找到要删除的记忆条目 "${inputName}"（scope=${scope}）`)
      fs.unlinkSync(match.path)
      const indexResult = updateIndex(target.index, scope, match.file, '', '', 'remove')
      const synced = autoSyncAfterMutation(ctx, config, exec?.agent?.session)
      const text = [
        `已删除${scope === 'global' ? '全局' : '项目'}记忆：${match.file}`,
        `路径：${match.path}`,
        `索引：${indexResult.changed ? `已从 ${target.index} 移除链接` : '索引中原本无链接'}`,
        project && scope === 'project' ? `项目：${project.display || project.title || project.slug}` : '',
        autoSyncText(synced),
      ].filter(Boolean).join('\n')
      return {
        ok: true,
        scope,
        project: project ? project.slug : null,
        projectTitle: project ? project.title : null,
        file: match.file,
        path: match.path,
        removed: true,
        indexChanged: indexResult.changed,
        autoSynced: Boolean(synced && synced.ok && !synced.skipped),
        autoSyncText: autoSyncText(synced) || null,
        rulesFile: synced?.rulesFile ?? null,
        text,
      }
    },
  }
}

// ───────────────────────── 记忆管理界面：宿主服务（overview / file / settings.save）─────────────────────────

const FILE_READ_MAX_CHARS = 500000

function okResult(value) { return { ok: true, value } }
function failResult(code, message, details) {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } }
}

function isInsideDir(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function publicEntry(entry) {
  return {
    file: entry.file,
    name: entry.name,
    title: entry.title,
    description: entry.description,
    type: entry.type,
    triggers: entry.triggers,
    path: entry.path,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
  }
}

function readProjectMetadata(dir) {
  try {
    const file = path.join(dir, 'project.json')
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function scanProjectDirs(roots) {
  if (!fs.existsSync(roots.projectsDir)) return []
  let dirs = []
  try {
    dirs = fs.readdirSync(roots.projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
  const projects = dirs.map((slug) => {
    const dir = path.join(roots.projectsDir, slug)
    const meta = readProjectMetadata(dir)
    // 只有带 project.json（含工作区 ID）的目录才算已关联 DSH 工作区项目；无元数据的旧目录按 cwd 回退处理
    const workspaceId = typeof meta?.id === 'string' && meta.id !== '' ? meta.id : null
    const title = typeof meta?.title === 'string' && meta.title.trim() !== '' ? singleLine(meta.title) : slug
    const indexFile = path.join(dir, 'MEMORY.md')
    return {
      slug,
      kind: workspaceId ? 'workspace' : 'legacy',
      workspaceId,
      title,
      display: title,
      mainDirectory: typeof meta?.mainDirectory === 'string' ? meta.mainDirectory : null,
      dir,
      indexFile,
      indexExists: fs.existsSync(indexFile),
      entries: listEntries(dir, 'project').map(publicEntry),
    }
  })
  projects.sort((a, b) => a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug))
  return projects
}

function scanRuleDirs(roots) {
  if (!fs.existsSync(roots.workspaceRulesDir)) return []
  let dirs = []
  try {
    dirs = fs.readdirSync(roots.workspaceRulesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
  const rules = dirs.map((folder) => {
    const dir = path.join(roots.workspaceRulesDir, folder)
    const rulesFile = path.join(dir, WORKSPACE_RULES_MD)
    const stateFile = path.join(dir, WORKSPACE_RULES_STATE_FILE)
    const state = readWorkspaceState(stateFile)
    const entries = isObject(state?.entries) ? Object.values(state.entries) : []
    const globalCount = entries.filter((entry) => entry?.scope === 'global').length
    const projectCount = entries.length - globalCount
    const workspaceId = typeof state?.workspaceId === 'string' && state.workspaceId !== ''
      ? state.workspaceId
      : (folder.startsWith('cwd-') ? null : folder)
    return {
      folder,
      workspaceId,
      workspaceSlug: typeof state?.workspaceSlug === 'string' && state.workspaceSlug !== '' ? state.workspaceSlug : folder,
      title: typeof state?.title === 'string' && state.title.trim() !== '' ? singleLine(state.title) : folder,
      mainDirectory: typeof state?.mainDirectory === 'string' ? state.mainDirectory : null,
      dir,
      rulesFile,
      stateFile,
      rulesExists: fs.existsSync(rulesFile),
      stateExists: fs.existsSync(stateFile),
      stateValid: isObject(state),
      generatedAt: typeof state?.generatedAt === 'string' ? state.generatedAt : null,
      totalGlobal: globalCount,
      totalProject: projectCount,
      total: entries.length,
    }
  })
  rules.sort((a, b) => a.title.localeCompare(b.title) || a.folder.localeCompare(b.folder))
  return rules
}

/** 设置页/概览加载时，按工作区注册表的当前标题补做目录改名（注册表不可用时跳过）。 */
function reconcileWorkspaceTitlesFromRegistry(roots, ctx) {
  try {
    const registry = ctx?.get?.('workspaceRegistry')
    if (!registry || typeof registry.list !== 'function') return
    let list = registry.list()
    if (isObject(list)) list = Object.values(list)
    if (!Array.isArray(list)) return
    for (const workspace of list) {
      if (!isObject(workspace) || typeof workspace.id !== 'string' || workspace.id.trim() === '') continue
      if (typeof workspace.title !== 'string' || workspace.title.trim() === '') continue
      try {
        reconcileWorkspaceTitle(roots, workspace.id, workspace.title)
      } catch { /* best-effort */ }
    }
  } catch { /* optional service */ }
}

function buildOverview(config, meta = {}, ctx) {
  const roots = resolveRoots(config)
  migrateWorkspaceFolders(roots)
  reconcileWorkspaceTitlesFromRegistry(roots, ctx)
  const globalIndexFile = path.join(roots.globalDir, 'MEMORY.md')
  return {
    settings: publicSettings(config),
    defaults: { ...SETTINGS_DEFAULTS },
    settingsFile: meta.settingsFile ?? null,
    settingsLoadError: meta.loadError ?? null,
    roots,
    global: {
      dir: roots.globalDir,
      indexFile: globalIndexFile,
      indexExists: fs.existsSync(globalIndexFile),
      entries: listEntries(roots.globalDir, 'global').map(publicEntry),
    },
    projects: scanProjectDirs(roots),
    rules: scanRuleDirs(roots),
  }
}

function resolveMemoryFileTarget(roots, payload = {}) {
  const kind = typeof payload?.kind === 'string' ? payload.kind : ''
  let filePath = ''
  let file = ''
  let display = ''
  if (kind === 'global-index') {
    filePath = path.join(roots.globalDir, 'MEMORY.md')
    file = 'MEMORY.md'
    display = '全局记忆索引'
  } else if (kind === 'global-entry') {
    const name = typeof payload?.file === 'string' ? payload.file : ''
    if (!/^[^\\/]+\.md$/i.test(name) || name.toLowerCase() === 'memory.md') throw new Error('非法的记忆文件名')
    filePath = path.join(roots.globalDir, name)
    file = name
    display = name
  } else if (kind === 'project-index' || kind === 'project-entry') {
    const slug = typeof payload?.slug === 'string' ? payload.slug : ''
    const projectDirs = new Set(scanProjectDirs(roots).map((project) => project.slug))
    if (!projectDirs.has(slug)) throw new Error('未找到该项目记忆目录')
    const projectDir = path.join(roots.projectsDir, slug)
    if (!isInsideDir(projectDir, roots.projectsDir)) throw new Error('非法的项目目录')
    if (kind === 'project-index') {
      filePath = path.join(projectDir, 'MEMORY.md')
      file = 'MEMORY.md'
      display = '项目记忆索引'
    } else {
      const name = typeof payload?.file === 'string' ? payload.file : ''
      if (!/^[^\\/]+\.md$/i.test(name) || name.toLowerCase() === 'memory.md') throw new Error('非法的记忆文件名')
      filePath = path.join(projectDir, name)
      file = name
      display = name
    }
  } else if (kind === 'rules-file') {
    const folder = typeof payload?.folder === 'string' ? payload.folder : ''
    const ruleDirs = new Set(scanRuleDirs(roots).map((rule) => rule.folder))
    if (!ruleDirs.has(folder)) throw new Error('未找到该工作区规则目录')
    const name = typeof payload?.file === 'string' ? payload.file : ''
    if (name !== WORKSPACE_RULES_MD && name !== WORKSPACE_RULES_STATE_FILE) throw new Error('仅支持读取 rules.md 或 state.json')
    filePath = path.join(roots.workspaceRulesDir, folder, name)
    if (!isInsideDir(filePath, path.join(roots.workspaceRulesDir, folder))) throw new Error('非法的规则文件路径')
    file = name
    display = name
  } else {
    throw new Error('未知的文件类型')
  }
  return { kind, filePath, file, display }
}

function readMemoryFile(config, payload = {}) {
  const roots = resolveRoots(config)
  const { kind, filePath, file, display } = resolveMemoryFileTarget(roots, payload)
  if (!fs.existsSync(filePath)) throw new Error(`文件不存在：${display}`)
  const stat = fs.statSync(filePath)
  if (!stat.isFile()) throw new Error('目标不是文件')
  const raw = fs.readFileSync(filePath, 'utf8')
  const truncated = raw.length > FILE_READ_MAX_CHARS
  const editable = !truncated && /\.md$/i.test(file)
  return {
    kind,
    file,
    display,
    path: filePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    truncated,
    editable,
    content: truncated ? `${raw.slice(0, FILE_READ_MAX_CHARS)}\n…（文件内容过长，已截断）` : raw,
  }
}

function saveMemoryFile(config, payload = {}) {
  const roots = resolveRoots(config)
  const content = payload?.content
  if (typeof content !== 'string') throw new Error('缺少文件内容')
  if (content.length > FILE_READ_MAX_CHARS) throw new Error(`文件内容过长（最多 ${FILE_READ_MAX_CHARS} 字符）`)
  if (content.includes('\u0000')) throw new Error('文件内容包含非法空字符')
  const target = resolveMemoryFileTarget(roots, payload)
  if (!/\.md$/i.test(target.file)) throw new Error('仅支持编辑 Markdown 记忆文件')
  if (!fs.existsSync(target.filePath)) throw new Error(`文件不存在：${target.display}`)
  const stat = fs.statSync(target.filePath)
  if (!stat.isFile()) throw new Error('目标不是文件')
  const raw = fs.readFileSync(target.filePath, 'utf8')
  if (raw.length > FILE_READ_MAX_CHARS) throw new Error('文件内容过长，请直接在磁盘上编辑')
  let changed = false
  if (raw !== content) {
    atomicWrite(target.filePath, content)
    changed = true
  }
  let rulesSynced = []
  if (changed) {
    if (target.kind === 'global-index' || target.kind === 'global-entry') {
      rulesSynced = refreshRulesAfterImport(config, roots, { scope: 'global' })
    } else if (target.kind === 'project-index' || target.kind === 'project-entry') {
      const project = scanProjectDirs(roots).find((item) => item.slug === payload?.slug)
      if (project) rulesSynced = refreshRulesAfterImport(config, roots, { scope: 'project', project })
    }
  }
  return { ...readMemoryFile(config, payload), saved: true, changed, rulesSynced }
}

function deleteMemoryFile(config, payload = {}) {
  const roots = resolveRoots(config)
  const target = resolveMemoryFileTarget(roots, payload)
  if (target.kind !== 'global-entry' && target.kind !== 'project-entry') {
    throw new Error('仅支持删除全局记忆或项目记忆条目文件')
  }
  if (!fs.existsSync(target.filePath)) throw new Error(`文件不存在：${target.display}`)
  if (!fs.statSync(target.filePath).isFile()) throw new Error('目标不是文件')
  const targetDir = path.dirname(target.filePath)
  const indexFile = path.join(targetDir, 'MEMORY.md')
  fs.unlinkSync(target.filePath)
  let indexUpdated = false
  if (fs.existsSync(indexFile)) {
    const scope = target.kind === 'global-entry' ? 'global' : 'project'
    indexUpdated = updateIndex(indexFile, scope, target.file, '', '', 'remove').changed
  }
  let rulesSynced = []
  if (target.kind === 'global-entry') {
    rulesSynced = refreshRulesAfterImport(config, roots, { scope: 'global' })
  } else {
    const project = scanProjectDirs(roots).find((item) => item.slug === payload?.slug)
    if (project) rulesSynced = refreshRulesAfterImport(config, roots, { scope: 'project', project })
  }
  return { deleted: true, kind: target.kind, file: target.file, path: target.filePath, indexUpdated, rulesSynced }
}

function collectWatchSignature(root) {
  const files = []
  const walk = (dir) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && /\.(md|json)$/i.test(entry.name)) {
        try {
          const stat = fs.statSync(full)
          files.push(`${path.relative(root, full)}:${stat.size}:${stat.mtimeMs}`)
        } catch { /* ignore transient files */ }
      }
    }
  }
  walk(root)
  return files.sort().join('|')
}

function createMemoryWatchHub(liveConfig, log) {
  let version = 1
  let closed = false
  let watcher = null
  let pollTimer = null
  let debounceTimer = null
  const waiters = new Set()

  const wakeAll = () => {
    for (const wake of [...waiters]) wake()
  }
  const fire = () => {
    if (closed) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (closed) return
      version += 1
      wakeAll()
    }, 120)
  }
  const stopWatching = () => {
    if (watcher) {
      try { watcher.close() } catch { /* ignore */ }
      watcher = null
    }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
  }
  const attach = () => {
    stopWatching()
    if (closed) return
    const root = resolveRoots(liveConfig).root
    try {
      ensureDir(root)
      watcher = fs.watch(root, { recursive: true }, (_event, fileName) => {
        const name = typeof fileName === 'string' ? fileName : String(fileName ?? '')
        if (/\.tmp-|\d+\.tmp$/i.test(name)) return
        fire()
      })
      watcher.on('error', (error) => {
        try { log?.('memory watcher error: ' + (error?.message || String(error))) } catch { /* ignore */ }
        if (!closed) attach()
      })
    } catch {
      // 某些平台不支持递归 fs.watch 时退化为低频扫描，仍只在内容变化时推送。
      let lastSignature = collectWatchSignature(root)
      pollTimer = setInterval(() => {
        if (closed) return
        const nextSignature = collectWatchSignature(root)
        if (nextSignature !== lastSignature) {
          lastSignature = nextSignature
          fire()
        }
      }, 800)
    }
  }
  const wait = (since, timeoutMs, signal) => {
    if (typeof since !== 'number' || !Number.isFinite(since)) return Promise.resolve({ version, changed: false })
    if (since !== version) return Promise.resolve({ version, changed: true })
    return new Promise((resolve) => {
      let settled = false
      const finish = (changed) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        try { signal?.removeEventListener?.('abort', onAbort) } catch { /* ignore */ }
        waiters.delete(wake)
        resolve({ version, changed: Boolean(changed) && version !== since })
      }
      const wake = () => finish(true)
      const onAbort = () => finish(false)
      const timeout = Number.isFinite(timeoutMs) ? Math.min(30000, Math.max(1000, Math.floor(timeoutMs))) : 20000
      const timer = setTimeout(() => finish(false), timeout)
      waiters.add(wake)
      if (signal?.aborted) finish(false)
      else {
        try { signal?.addEventListener?.('abort', onAbort, { once: true }) } catch { /* ignore */ }
      }
    })
  }
  const reconfigure = () => {
    if (closed) return
    version += 1
    wakeAll()
    attach()
  }
  const dispose = () => {
    closed = true
    stopWatching()
    wakeAll()
    waiters.clear()
  }
  attach()
  return { wait, reconfigure, dispose, status: () => ({ version }) }
}

function saveMemorySettings(liveConfig, state, payload = {}) {
  if (!isObject(payload?.settings)) throw new Error('缺少 settings')
  const decision = payload?.decision
  if (decision !== undefined && decision !== 'migrate' && decision !== 'keep') {
    throw new Error('decision 只能是 migrate 或 keep')
  }
  const { settings: normalized } = validateSettingsPatch(payload.settings, liveConfig)
  const mergedSaved = { ...(state.savedSettings || {}), ...normalized }
  const candidateConfig = buildEffectiveConfig(state.baseConfig, mergedSaved)
  const rulesConfigChanged = ['workspaceRulesMaxTriggers', 'workspaceRules']
    .some((key) => publicSettings(candidateConfig)[key] !== publicSettings(liveConfig)[key])
  const oldRoots = resolveRoots(liveConfig)
  const newRoots = resolveRoots(candidateConfig)
  // 子目录留空表示随根目录自动派生；保存时把实际生效路径回写，便于用户查看与后续单独修改。
  mergedSaved.globalDir = newRoots.globalDir
  mergedSaved.projectsDir = newRoots.projectsDir
  mergedSaved.workspaceRulesDir = newRoots.workspaceRulesDir
  const plan = planMigration(oldRoots, newRoots)
  const meta = () => ({ settingsFile: state.settingsFile, loadError: null })

  if (plan.required && decision === undefined) {
    return {
      saved: false,
      needsDecision: true,
      canMigrate: plan.canMigrate,
      plan,
      settings: publicSettings(candidateConfig),
      roots: newRoots,
    }
  }
  if (plan.required && decision === 'migrate' && !plan.canMigrate) {
    const conflictText = plan.items
      .filter((item) => !item.canMigrate)
      .map((item) => `${item.label}（冲突 ${item.conflicts.length} 项：${item.conflicts.slice(0, 3).join('、')}）`)
      .join('；')
    throw new Error(`目标目录存在冲突，无法自动迁移：${conflictText}。请选择“仅切换，不迁移”或更换目标路径。`)
  }

  let migrated = null
  if (plan.required && decision === 'migrate') {
    copyMigrationItems(plan.items)
  }
  // 保存前自动创建根目录与三类记忆目录（已存在则忽略）
  for (const dir of [newRoots.root, newRoots.globalDir, newRoots.projectsDir, newRoots.workspaceRulesDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  writeSavedSettings(state.settingsFile, mergedSaved)
  for (const key of MANAGED_SETTINGS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(mergedSaved, key)) liveConfig[key] = mergedSaved[key]
    else if (Object.prototype.hasOwnProperty.call(state.baseConfig, key)) liveConfig[key] = state.baseConfig[key]
    else delete liveConfig[key]
  }
  state.savedSettings = mergedSaved
  let warning = null
  if (plan.required && decision === 'migrate') {
    try {
      removeMigratedOldDirs(plan.items)
    } catch (error) {
      warning = `新目录已迁移并校验通过，但旧目录清理失败：${error instanceof Error ? error.message : String(error)}`
    }
    migrated = {
      items: plan.items.map((item) => ({ key: item.key, label: item.label, from: item.from, to: item.to, fileCount: item.fileCount, copyCount: item.copyCount })),
      warning,
    }
  }
  // 根目录或任一子目录变更后，已有工作区规则文件头部的路径/生成时间要跟着刷新。
  const metadataChanged = ['globalDir', 'projectsDir', 'workspaceRulesDir'].some((key) => !samePath(oldRoots[key], newRoots[key]))
  let rulesRefreshed = []
  let rulesRefreshWarning = null
  if (metadataChanged || rulesConfigChanged) {
    try {
      if (rulesConfigChanged) {
        // 触发词数量上限或规则开关变化时，必须按条目原文重新抽取触发词；
        // state.json 里的旧 triggers 已被旧上限截断，仅重渲染 rules.md 无法恢复。
        const reconciled = reconcileMemory(liveConfig)
        rulesRefreshed = reconciled.rules.map((rule) => ({
          folder: rule.folder,
          workspaceId: rule.workspaceId,
          rulesFile: rule.rulesFile,
          ok: rule.ok,
          error: rule.error,
          changed: Boolean(rule.fileChanged || rule.entriesChanged),
        }))
      } else {
        rulesRefreshed = refreshExistingWorkspaceRules(liveConfig)
      }
      const failed = rulesRefreshed.filter((item) => !item.ok)
      if (failed.length > 0) {
        rulesRefreshWarning = `有 ${failed.length} 份工作区规则刷新失败：${failed.map((item) => item.folder).join('、')}`
      }
    } catch (error) {
      rulesRefreshWarning = `工作区规则路径刷新失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
  return {
    saved: true,
    needsDecision: false,
    settings: publicSettings(liveConfig),
    roots: newRoots,
    migrated,
    rulesRefreshed,
    rulesRefreshWarning,
    overview: buildOverview(liveConfig, meta()),
  }
}

// ───────────────────────── 记忆导入 / 复制 / 同步 ─────────────────────────

const IMPORT_MAX_FILES = 300
const IMPORT_MAX_FILE_BYTES = 4 * 1024 * 1024

function countImportableMdFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && entry.name.toLowerCase() !== 'memory.md')
      .length
  } catch {
    return 0
  }
}

function detectImportSources() {
  const sources = []
  const seen = new Set()
  const home = os.homedir()
  const qoderHome = path.join(home, '.qoder-cn')
  const add = (kind, label, dir, extra = {}) => {
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return
      const resolved = path.resolve(dir)
      const key = resolved.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      sources.push({
        id: `${kind}:${resolved}`,
        kind,
        label,
        dir: resolved,
        fileCount: countImportableMdFiles(resolved),
        indexExists: fs.existsSync(path.join(resolved, 'MEMORY.md')),
        ...extra,
      })
    } catch { /* ignore inaccessible source */ }
  }
  add('global', 'Qoder · 全局记忆', path.join(qoderHome, 'memory'), { provider: 'qoder' })
  const scanChildDirs = (parent) => {
    try {
      if (!fs.existsSync(parent)) return []
      return fs.readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b))
    } catch {
      return []
    }
  }
  for (const slug of scanChildDirs(path.join(qoderHome, 'projects'))) {
    add('project', `Qoder · 项目记忆 · ${slug}`, path.join(qoderHome, 'projects', slug, 'memory'), { provider: 'qoder', sourceSlug: slug })
  }
  for (const folder of scanChildDirs(path.join(qoderHome, 'workspace'))) {
    add('workspace', `Qoder · 工作区记忆 · ${folder}`, path.join(qoderHome, 'workspace', folder, 'memory'), { provider: 'qoder', sourceSlug: folder })
  }
  return { sources, qoderHome: fs.existsSync(qoderHome) ? qoderHome : null }
}

function parseSourceIndex(sourceDir) {
  const map = new Map()
  try {
    const indexFile = path.join(sourceDir, 'MEMORY.md')
    if (!fs.existsSync(indexFile)) return map
    const text = fs.readFileSync(indexFile, 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) {
      const match = /^-\s+\[([^\]]*)\]\(([^)]+)\)\s*(?:[—–-]\s*(.*))?$/.exec(line)
      if (!match) continue
      const target = normalizeLinkTarget(match[2])
      if (!target) continue
      map.set(target.toLowerCase(), { title: singleLine(match[1]), description: singleLine(match[3] || '') })
    }
  } catch { /* index is optional */ }
  return map
}

function deriveImportDescription(body) {
  const candidates = []
  for (const rawLine of String(body ?? '').split(/\r?\n/)) {
    let line = rawLine.trim()
    if (line === '' || /^#{1,6}\s/.test(line) || /^>/.test(line) || /^```/.test(line) || /^\|/.test(line) || /^---/.test(line)) continue
    const isList = /^[-*+]\s/.test(line) || /^\d+[.)、]\s/.test(line)
    line = line.replace(/^[-*+]\s+/, '').replace(/^\d+[.)、]\s+/, '').replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    line = singleLine(line)
    if (line === '') continue
    if (!isList) return truncate(line, 160)
    candidates.push(truncate(line, 160))
  }
  return candidates[0] || ''
}

function scanImportSource(sourceDirRaw) {
  const rawDir = String(sourceDirRaw ?? '').trim()
  if (rawDir === '') throw new Error('缺少来源目录')
  const dir = path.resolve(rawDir)
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('来源目录不存在或不是目录')
  const indexEntries = parseSourceIndex(dir)
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && entry.name.toLowerCase() !== 'memory.md')
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    throw new Error(`无法读取来源目录：${error instanceof Error ? error.message : String(error)}`)
  }
  if (entries.length > IMPORT_MAX_FILES) throw new Error(`来源目录文件过多（${entries.length} 个），最多支持 ${IMPORT_MAX_FILES} 个 .md 文件`)
  const files = []
  let totalBytes = 0
  for (const entry of entries) {
    const filePath = path.join(dir, entry.name)
    let stat
    try { stat = fs.statSync(filePath) } catch { continue }
    if (stat.size > IMPORT_MAX_FILE_BYTES) throw new Error(`文件过大（超过 4MB）：${entry.name}`)
    totalBytes += stat.size
    let parsed = { has: false, name: '', description: '', type: '', triggers: [], body: '', title: '' }
    try { parsed = parseFrontmatter(fs.readFileSync(filePath, 'utf8')) } catch { /* unreadable file still listed */ }
    const indexed = indexEntries.get(entry.name.toLowerCase()) || {}
    const stem = entry.name.replace(/\.md$/i, '')
    const title = singleLine(indexed.title || parsed.title || parsed.name || stem) || stem
    const description = singleLine(indexed.description || parsed.description || deriveImportDescription(parsed.body))
    const triggers = normalizeTriggerList([...(parsed.triggers || []), ...parseBodyTriggers(parsed.body)]) || []
    files.push({
      file: entry.name,
      title,
      description,
      type: MEMORY_TYPES.has(parsed.type) ? parsed.type : '',
      hasFrontmatter: parsed.has,
      triggers,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    })
  }
  return {
    dir,
    fileCount: files.length,
    totalBytes,
    indexExists: fs.existsSync(path.join(dir, 'MEMORY.md')),
    files,
  }
}

function pathVariantsOf(targetPath) {
  const abs = path.resolve(targetPath)
  const variants = new Set([abs])
  const forward = abs.replace(/\\/g, '/')
  variants.add(forward)
  variants.add(forward.replace(/\//g, '\\\\'))
  return [...variants].sort((a, b) => b.length - a.length)
}

function addImportReplacement(pairs, seen, from, to) {
  if (!from || !to) return
  const fromResolved = path.resolve(from)
  const toResolved = path.resolve(to)
  if (fromResolved.toLowerCase() === toResolved.toLowerCase()) return
  for (const variant of pathVariantsOf(fromResolved)) {
    const key = variant.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const usesForward = variant.includes('/') && !variant.includes('\\')
    pairs.push({ from: variant, to: usesForward ? toResolved.replace(/\\/g, '/') : toResolved })
  }
}

function buildImportReplacements(sourceDir, target, roots) {
  const pairs = []
  const seen = new Set()
  addImportReplacement(pairs, seen, sourceDir, target.dir)
  const qoderHome = path.join(os.homedir(), '.qoder-cn')
  if (fs.existsSync(qoderHome)) {
    addImportReplacement(pairs, seen, path.join(qoderHome, 'memory'), roots.globalDir)
    const projectsDir = path.join(qoderHome, 'projects')
    if (fs.existsSync(projectsDir)) {
      let slugs = []
      try { slugs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) } catch { slugs = [] }
      for (const slug of slugs) {
        const sourceMemoryDir = path.join(projectsDir, slug, 'memory')
        const dshDir = path.join(roots.projectsDir, slug)
        if (fs.existsSync(sourceMemoryDir) && fs.existsSync(dshDir)) addImportReplacement(pairs, seen, sourceMemoryDir, dshDir)
      }
    }
  }
  return pairs
}

function adaptImportContent(raw, file, scope, indexed, replacements) {
  const parsed = parseFrontmatter(raw)
  let body = parsed.body
  for (const pair of replacements) {
    if (pair.from) body = body.split(pair.from).join(pair.to)
  }
  body = body.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '').replace(/^\n+/, '').replace(/\s+$/, '')
  const stem = file.replace(/\.md$/i, '')
  let description = singleLine(indexed?.description || parsed.description || deriveImportDescription(body) || stem)
  for (const pair of replacements) {
    if (pair.from) description = description.split(pair.from).join(pair.to)
  }
  const type = MEMORY_TYPES.has(parsed.type) ? parsed.type : (scope === 'global' ? 'reference' : 'project')
  const triggers = normalizeTriggerList([...(parsed.triggers || []), ...parseBodyTriggers(body)]) || []
  const title = singleLine(indexed?.title || parsed.title || parsed.name || stem) || stem
  return {
    content: buildFrontmatter(stem, description, type, body, triggers),
    title,
    description,
    type,
    triggers,
  }
}

function resolveImportTarget(roots, payload) {
  const target = isObject(payload?.target) ? payload.target : {}
  const scope = target.scope === 'project' ? 'project' : (target.scope === 'global' ? 'global' : '')
  if (!scope) throw new Error('target.scope 必须是 global 或 project')
  if (scope === 'global') {
    return {
      scope: 'global',
      slug: null,
      dir: roots.globalDir,
      index: path.join(roots.globalDir, 'MEMORY.md'),
      label: '全局记忆',
      project: null,
    }
  }
  const slug = String(target.slug ?? '').trim()
  if (slug === '') throw new Error('缺少目标项目 slug')
  migrateWorkspaceFolders(roots)
  const existing = scanProjectDirs(roots).find((project) => project.slug === slug || project.workspaceId === slug) || null
  if (existing) {
    return {
      scope: 'project',
      slug: existing.slug,
      dir: existing.dir,
      index: path.join(existing.dir, 'MEMORY.md'),
      label: `项目记忆 · ${existing.title || slug}`,
      project: existing,
    }
  }
  if (target.create !== true) throw new Error('目标 DSH 项目不存在；如需新建，请填写项目名称与主目录')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(slug)) throw new Error('目标项目 slug 只能包含字母、数字、点、下划线、短横线，且以字母或数字开头')
  const title = singleLine(target.title || slug) || slug
  const mainDirectory = typeof target.mainDirectory === 'string' && target.mainDirectory.trim() !== ''
    ? path.resolve(target.mainDirectory.trim())
    : null
  const workspaceId = typeof target.workspaceId === 'string' && target.workspaceId.trim() !== ''
    ? target.workspaceId.trim()
    : (/^cwd-/.test(slug) ? null : slug)
  const folder = workspaceId ? workspaceFolderName(title, workspaceSlug({ id: workspaceId })) : slug
  const dir = path.join(roots.projectsDir, folder)
  if (!isInsideDir(dir, roots.projectsDir)) throw new Error('非法的目标项目目录')
  const project = {
    kind: workspaceId ? 'workspace' : 'legacy',
    workspaceId,
    slug: folder,
    title,
    display: title,
    mainDirectory,
    dir,
    index: path.join(dir, 'MEMORY.md'),
  }
  return {
    scope: 'project',
    slug: folder,
    dir,
    index: path.join(dir, 'MEMORY.md'),
    label: `项目记忆 · ${title}`,
    project,
  }
}

function refreshRulesAfterImport(liveConfig, roots, target) {
  try {
    if (target.scope === 'project' && target.project) {
      const synced = syncWorkspaceRulesForProject(null, liveConfig, target.project, { refresh: true })
      return [{ workspace: target.project.title || target.project.slug, rulesFile: synced?.rulesFile ?? null, ok: Boolean(synced?.ok), error: synced?.error || null }]
    }
    const projects = scanProjectDirs(roots)
    const refreshed = []
    for (const rule of scanRuleDirs(roots)) {
      const project = matchProjectForRule(rule, projects)
      if (!project) continue
      const synced = syncWorkspaceRulesForProject(null, liveConfig, project, { refresh: true })
      refreshed.push({ workspace: project.title || project.slug, rulesFile: synced?.rulesFile ?? null, ok: Boolean(synced?.ok), error: synced?.error || null })
    }
    return refreshed
  } catch (error) {
    return [{ workspace: null, rulesFile: null, ok: false, error: error instanceof Error ? error.message : String(error) }]
  }
}

/**
 * 记忆目录（根目录或子目录）保存/迁移后，重渲染已有工作区规则文件：
 * 头部路径改用新目录、generatedAt 更新，条目缓存与目录名保持不变。
 */
function refreshExistingWorkspaceRules(config) {
  const cfg = cfgOf(config)
  if (cfg.workspaceRules === false) return []
  const roots = resolveRoots(cfg)
  const projects = scanProjectDirs(roots)
  const generatedAt = new Date().toISOString()
  const refreshed = []
  for (const rule of scanRuleDirs(roots)) {
    if (!rule.stateExists) continue
    const state = readWorkspaceState(rule.stateFile)
    if (!state || !isObject(state.entries)) continue
    const entries = Object.values(state.entries).filter((entry) => isObject(entry) && typeof entry.scope === 'string')
    const project = projects.find((item) => item.slug === rule.folder)
      || projects.find((item) => rule.workspaceId && item.workspaceId === rule.workspaceId)
      || null
    const projectSlug = project ? project.slug : (rule.workspaceSlug || rule.folder)
    const projectDir = project ? project.dir : path.join(roots.projectsDir, projectSlug)
    const projectInfo = {
      kind: rule.workspaceId ? 'workspace' : 'legacy',
      workspaceId: rule.workspaceId || undefined,
      slug: projectSlug,
      title: rule.title,
      display: rule.title,
      dir: projectDir,
      index: path.join(projectDir, 'MEMORY.md'),
    }
    const markdown = renderWorkspaceRulesMarkdown(entries, projectInfo, roots, generatedAt)
    const writeResult = writeWorkspaceRulesMarkdown(rule.rulesFile, markdown)
    const nextState = {
      ...state,
      workspaceId: rule.workspaceId || null,
      workspaceSlug: rule.workspaceSlug || projectSlug,
      title: rule.title,
      rulesFile: rule.rulesFile,
      generatedAt,
    }
    let stateChanged = false
    try {
      if (JSON.stringify(state) !== JSON.stringify(nextState)) {
        atomicWrite(rule.stateFile, `${JSON.stringify(nextState, null, 2)}\n`)
        stateChanged = true
      }
    } catch { /* state is best-effort */ }
    refreshed.push({
      folder: rule.folder,
      workspaceId: rule.workspaceId || null,
      rulesFile: rule.rulesFile,
      ok: !writeResult.error,
      error: writeResult.error || null,
      changed: Boolean(writeResult.changed) || stateChanged,
    })
  }
  return refreshed
}

function runMemoryImport(liveConfig, payload = {}) {
  const roots = resolveRoots(liveConfig)
  const mode = payload.mode === 'copy' || payload.mode === 'sync' ? payload.mode : 'import'
  const rawSource = String(payload.sourceDir ?? '').trim()
  if (rawSource === '') throw new Error('缺少来源目录')
  const sourceDir = path.resolve(rawSource)
  const target = resolveImportTarget(roots, payload)
  if (sourceDir.toLowerCase() === path.resolve(target.dir).toLowerCase()) throw new Error('来源目录与目标目录相同，无需导入')
  if (isInsideDir(target.dir, sourceDir) || isInsideDir(sourceDir, target.dir)) throw new Error('来源目录与目标目录不能互相包含')
  const scan = scanImportSource(sourceDir)
  if (scan.files.length === 0) throw new Error('来源目录中没有可导入的 .md 记忆条目')
  const requested = Array.isArray(payload.files) ? payload.files.map(String) : []
  const selected = requested.length > 0 ? scan.files.filter((item) => requested.includes(item.file)) : scan.files
  if (selected.length === 0) throw new Error('没有选中的可导入记忆文件')
  const options = isObject(payload.options) ? payload.options : {}
  const adapt = options.adapt !== false
  const overwrite = options.overwrite === true || mode === 'sync'
  const shouldAdapt = mode !== 'copy' && adapt
  const indexEntries = parseSourceIndex(sourceDir)
  const replacements = buildImportReplacements(sourceDir, target, roots)
  ensureDir(target.dir)
  if (target.scope === 'project' && target.project) writeProjectMetadata(target.project)
  const results = []
  const counts = { selected: selected.length, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 }
  for (const item of selected) {
    const srcPath = path.join(sourceDir, item.file)
    const dstPath = path.join(target.dir, item.file)
    let raw
    try {
      raw = fs.readFileSync(srcPath, 'utf8')
    } catch (error) {
      counts.failed += 1
      results.push({ file: item.file, status: 'failed', reason: `读取失败：${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    let desired = raw
    let title = item.title
    let description = item.description
    let type = item.type
    if (shouldAdapt) {
      const indexed = indexEntries.get(item.file.toLowerCase()) || { title: item.title, description: item.description }
      const adapted = adaptImportContent(raw, item.file, target.scope, indexed, replacements)
      desired = adapted.content
      title = adapted.title
      description = adapted.description
      type = adapted.type
    } else {
      const parsed = parseFrontmatter(raw)
      const stem = item.file.replace(/\.md$/i, '')
      title = singleLine(item.title || parsed.title || parsed.name || stem) || stem
      description = singleLine(item.description || parsed.description || deriveImportDescription(parsed.body) || title)
      type = MEMORY_TYPES.has(parsed.type) ? parsed.type : ''
    }
    const existed = fs.existsSync(dstPath)
    let status = 'created'
    if (existed) {
      let current = ''
      try { current = fs.readFileSync(dstPath, 'utf8') } catch { current = '' }
      if (current === desired) status = 'unchanged'
      else if (overwrite) status = 'updated'
      else {
        counts.skipped += 1
        results.push({ file: item.file, status: 'skipped', title: singleLine(title), reason: '目标已存在同名且内容不同的文件（未勾选覆盖）' })
        continue
      }
    }
    try {
      if (status !== 'unchanged') atomicWrite(dstPath, desired)
      updateIndex(target.index, target.scope, item.file, title, description, 'upsert')
    } catch (error) {
      counts.failed += 1
      results.push({ file: item.file, status: 'failed', title: singleLine(title), reason: error instanceof Error ? error.message : String(error) })
      continue
    }
    counts[status] += 1
    results.push({ file: item.file, status, title: singleLine(title), description: singleLine(description), type: type || null })
  }
  const rulesSynced = refreshRulesAfterImport(liveConfig, roots, target)
  return {
    mode,
    sourceDir,
    target: { scope: target.scope, slug: target.slug, label: target.label, dir: target.dir, index: target.index },
    adapt: shouldAdapt,
    overwrite,
    counts,
    results,
    rulesSynced,
  }
}

const INDEX_LINK_PATTERN = /^-\s+\[([^\]]*)\]\(([^)]+)\)(.*)$/

function indexLinkDescription(rest) {
  const match = /^\s+[—–-]\s+/.exec(rest)
  return match ? singleLine(rest.slice(match[0].length)).slice(0, 800) : ''
}

function insertIndexLine(lines, line) {
  const headingIndex = lines.findIndex((item) => item.trim() === AUTO_INDEX_SECTION)
  if (headingIndex === -1) {
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    lines.push('', AUTO_INDEX_SECTION, line, '')
    return
  }
  let end = lines.length
  for (let j = headingIndex + 1; j < lines.length; j += 1) {
    if (/^#{1,6}\s/.test(lines[j])) { end = j; break }
  }
  let insertAt = end
  while (insertAt > headingIndex + 1 && lines[insertAt - 1] === '') insertAt -= 1
  lines.splice(insertAt, 0, line)
  if (end === lines.length && lines[lines.length - 1] !== '') lines.push('')
}

/**
 * 刷新时按磁盘真实条目对账 MEMORY.md：
 * - 新增条目补插索引（优先放入自动维护分区）
 * - 已删除条目移除索引链接
 * - 文件晚于索引被编辑时，用 frontmatter description 更新链接描述（保留人工维护的链接标题与未改动描述）
 */
function reconcileMemoryIndex(indexFile, scope, entries) {
  const indexExists = fs.existsSync(indexFile)
  let text
  if (indexExists) {
    text = fs.readFileSync(indexFile, 'utf8').replace(/^\uFEFF/, '')
  } else {
    text = `# ${scope === 'global' ? 'User Memory Index' : 'Project Memory Index'}\n`
  }
  const indexMtime = indexExists ? fs.statSync(indexFile).mtimeMs : 0
  const lines = text.split(/\r?\n/)
  const entryByKey = new Map()
  for (const entry of entries) entryByKey.set(entry.file.toLowerCase(), entry)
  const added = []
  const updated = []
  const removed = []
  // 1. 已删除条目：移除指向本目录条目文件的链接行（URL、子目录文档等非条目链接保持不动）
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = INDEX_LINK_PATTERN.exec(lines[i])
    if (!match) continue
    const key = indexEntryKey(match[2])
    if (!key || entryByKey.has(key)) continue
    lines.splice(i, 1)
    if (!removed.includes(key)) removed.push(key)
  }
  // 2. 已有条目：文件晚于索引被编辑时同步描述
  const seen = new Set()
  for (let i = 0; i < lines.length; i += 1) {
    const match = INDEX_LINK_PATTERN.exec(lines[i])
    if (!match) continue
    const key = indexEntryKey(match[2])
    if (!key) continue
    const entry = entryByKey.get(key)
    if (!entry || seen.has(key)) continue
    seen.add(key)
    const desired = singleLine(entry.description).slice(0, 800)
    const current = indexLinkDescription(match[3])
    if (desired === current) continue
    // 索引比文件新：索引中人工维护/插件写入的描述优先，避免刷新覆盖
    if (indexExists && entry.mtimeMs <= indexMtime) continue
    const linkPart = lines[i].slice(0, lines[i].length - match[3].length)
    const next = desired === '' ? linkPart.replace(/\s+$/, '') : `${linkPart} — ${desired}`
    if (next !== lines[i]) {
      lines[i] = next
      updated.push(entry.file)
    }
  }
  // 3. 新增条目：补插索引
  for (const entry of entries) {
    const key = entry.file.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const desired = singleLine(entry.description).slice(0, 800)
    const title = sanitizeLinkTitle(entry.title || entry.file.replace(/\.md$/i, ''))
    const line = desired === '' ? `- [${title}](${entry.file})` : `- [${title}](${entry.file}) — ${desired}`
    insertIndexLine(lines, line)
    added.push(entry.file)
  }
  const changed = added.length > 0 || updated.length > 0 || removed.length > 0
  if (changed) {
    let output = lines.join('\n')
    if (!output.endsWith('\n')) output += '\n'
    atomicWrite(indexFile, output)
  }
  return {
    indexFile,
    existed: indexExists,
    created: !indexExists && changed,
    changed,
    added,
    updated,
    removed,
  }
}

function matchProjectForRule(rule, projects) {
  const byFolder = projects.find((project) => project.slug === rule.folder)
  if (byFolder) return byFolder
  if (rule.workspaceId) {
    const byId = projects.find((project) => project.workspaceId === rule.workspaceId)
    if (byId) return byId
  }
  if (rule.workspaceSlug) {
    const bySlug = projects.find((project) => project.slug === rule.workspaceSlug)
    if (bySlug) return bySlug
  }
  if (typeof rule.folder === 'string' && rule.folder.startsWith('cwd-')) {
    const slug = rule.folder.slice(4)
    return projects.find((project) => project.slug === slug) || null
  }
  return null
}

function ruleSyncSummary(synced, project, folder) {
  return {
    folder,
    workspaceId: project.workspaceId ?? null,
    title: project.title || project.slug,
    project: project.slug,
    ok: Boolean(synced?.ok),
    error: synced?.error || null,
    rulesFile: synced?.rulesFile ?? null,
    stateFile: synced?.stateFile ?? null,
    fileChanged: Boolean(synced?.fileChanged),
    entriesChanged: Boolean(synced?.entriesChanged),
    added: synced?.added || [],
    updated: synced?.updated || [],
    removed: synced?.removed || [],
    unchanged: synced?.unchanged ?? 0,
    totalGlobal: synced?.totalGlobal ?? 0,
    totalProject: synced?.totalProject ?? 0,
    total: synced?.total ?? 0,
    generatedAt: synced?.generatedAt ?? null,
  }
}

/**
 * 同步规则时的项目口径：只有带 project.json 工作区 ID 的目录才是工作区项目，
 * 其余目录是 cwd 回退项目（kind=legacy，规则目录命名 `cwd-<slug>`），
 * 与运行期 resolveCurrentProject 的判定保持一致。
 */
function projectSyncTarget(project) {
  const meta = readProjectMetadata(project.dir)
  const hasWorkspaceId = typeof meta?.id === 'string' && meta.id !== ''
  if (hasWorkspaceId) return project
  return { ...project, kind: 'legacy', workspaceId: null }
}

/**
 * 手动刷新：让插件落盘内容与记忆目录磁盘现状对齐。
 * - 全局/各项目 MEMORY.md 索引：补齐新增条目、移除已删条目、同步被编辑条目的描述
 * - 各工作区规则（rules.md + state.json）：按磁盘条目全量重算；已删除项目的孤儿规则目录直接移除
 */
function reconcileMemory(config, ctx) {
  const cfg = cfgOf(config)
  const roots = resolveRoots(cfg)
  migrateWorkspaceFolders(roots)
  reconcileWorkspaceTitlesFromRegistry(roots, ctx)
  const refreshedAt = new Date().toISOString()

  const globalIndex = reconcileMemoryIndex(
    path.join(roots.globalDir, 'MEMORY.md'),
    'global',
    listEntries(roots.globalDir, 'global'),
  )

  const projects = scanProjectDirs(roots)
  const projectIndexes = []
  for (const project of projects) {
    const entries = listEntries(project.dir, 'project')
    const result = reconcileMemoryIndex(path.join(project.dir, 'MEMORY.md'), 'project', entries)
    projectIndexes.push({ slug: project.slug, title: project.title, ...result })
  }

  const rules = []
  const rulesRemoved = []
  if (cfg.workspaceRules !== false) {
    const covered = new Set()
    for (const rule of scanRuleDirs(roots)) {
      const project = matchProjectForRule(rule, projects)
      if (!project) {
        // 只清理插件自己生成的规则目录（同时具备合法的 state.json 与 rules.md）；
        // 手工目录、草稿目录或无状态文件的目录一律保留，避免误删用户数据。
        if (!(rule.stateExists && rule.stateValid && rule.rulesExists)) continue
        try {
          fs.rmSync(rule.dir, { recursive: true, force: true })
          rulesRemoved.push({ folder: rule.folder, workspaceId: rule.workspaceId ?? null, title: rule.title, deleted: true, error: null })
        } catch (error) {
          rulesRemoved.push({
            folder: rule.folder,
            workspaceId: rule.workspaceId ?? null,
            title: rule.title,
            deleted: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
        continue
      }
      const syncProject = projectSyncTarget(project)
      // 与 syncWorkspaceRulesForProject 内部 workspaceRulesFiles 的目录选择保持一致（legacy 项目沿用已有同名规则目录）
      const expectedFolder = path.basename(workspaceRulesFiles(syncProject, roots).dir)
      if (rule.folder !== expectedFolder) {
        const expectedDir = path.join(roots.workspaceRulesDir, expectedFolder)
        if (!fs.existsSync(expectedDir)) {
          try { fs.renameSync(rule.dir, expectedDir) } catch { /* 同步会写入新目录，旧目录随后清理 */ }
        }
      }
      covered.add(project.slug)
      const synced = syncWorkspaceRulesForProject(null, config, syncProject, { refresh: true })
      if (rule.folder !== expectedFolder && synced?.ok) {
        const oldDir = rule.dir
        const expectedDir = path.join(roots.workspaceRulesDir, expectedFolder)
        const newRulesReady = fs.existsSync(path.join(expectedDir, WORKSPACE_RULES_MD))
        if (newRulesReady && fs.existsSync(oldDir) && path.resolve(oldDir).toLowerCase() !== path.resolve(expectedDir).toLowerCase()) {
          try { fs.rmSync(oldDir, { recursive: true, force: true }) } catch { /* best-effort */ }
        }
      }
      rules.push(ruleSyncSummary(synced, syncProject, expectedFolder))
    }
    for (const project of projects) {
      if (covered.has(project.slug)) continue
      const indexFile = path.join(project.dir, 'MEMORY.md')
      if (!fs.existsSync(indexFile) && listEntries(project.dir, 'project').length === 0) continue
      const syncProject = projectSyncTarget(project)
      const synced = syncWorkspaceRulesForProject(null, config, syncProject, { refresh: true })
      rules.push(ruleSyncSummary(synced, syncProject, workspaceRulesFolderName(syncProject)))
    }
  }

  return {
    refreshedAt,
    roots,
    globalIndex,
    projectIndexes,
    rules,
    rulesRemoved,
  }
}

async function handleMemoryRpc(liveConfig, state, endpoint, payload, signal, ctx) {
  try {
    if (endpoint === 'memory.overview') {
      return okResult(buildOverview(liveConfig, { settingsFile: state.settingsFile, loadError: state.loadError }, ctx))
    }
    if (endpoint === 'memory.file') return okResult(readMemoryFile(liveConfig, payload))
    if (endpoint === 'memory.file.save') return okResult(saveMemoryFile(liveConfig, payload))
    if (endpoint === 'memory.file.delete') return okResult(deleteMemoryFile(liveConfig, payload))
    if (endpoint === 'memory.watch') {
      const hub = state?.watchHub
      if (!hub) return okResult({ version: 0, changed: false })
      return okResult(await hub.wait(payload?.since, payload?.timeoutMs, signal))
    }
    if (endpoint === 'memory.settings.save') return okResult(saveMemorySettings(liveConfig, state, payload))
    if (endpoint === 'memory.import.sources') return okResult(detectImportSources())
    if (endpoint === 'memory.import.scan') return okResult(scanImportSource(payload?.dir))
    if (endpoint === 'memory.import.run') {
      const result = runMemoryImport(liveConfig, payload)
      return okResult({ ...result, overview: buildOverview(liveConfig, { settingsFile: state.settingsFile, loadError: state.loadError }, ctx) })
    }
    if (endpoint === 'memory.refresh') {
      const result = reconcileMemory(liveConfig, ctx)
      return okResult({ ...result, overview: buildOverview(liveConfig, { settingsFile: state.settingsFile, loadError: state.loadError }, ctx) })
    }
    return failResult('not-found', `未知接口：${endpoint}`)
  } catch (error) {
    return failResult('bad-request', error instanceof Error ? error.message : String(error))
  }
}

export function apply(ctx, config) {
  const baseConfig = isObject(config) ? { ...config } : {}
  const file = settingsFilePath(baseConfig)
  const loaded = loadSavedSettings(file)
  const state = {
    baseConfig,
    savedSettings: loaded.settings,
    settingsFile: file,
    loadError: loaded.error,
  }
  const liveConfig = buildEffectiveConfig(baseConfig, loaded.settings)

  ctx.effect(() => {
    const disposers = []
    const watchHub = createMemoryWatchHub(liveConfig, (message) => {
      try { ctx.logger?.warn?.(message) } catch { /* optional logger */ }
    })
    state.watchHub = watchHub
    disposers.push(() => watchHub.dispose())
    disposers.push(ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      interpolate: false,
      text: (context) => buildPromptText(ctx, liveConfig, context),
    }))
    disposers.push(ctx.tools.register(makeSearchTool(ctx, liveConfig)))
    disposers.push(ctx.tools.register(makeReadTool(ctx, liveConfig)))
    disposers.push(ctx.tools.register(makeWriteTool(ctx, liveConfig)))
    disposers.push(ctx.tools.register(makeForgetTool(ctx, liveConfig)))
    disposers.push(ctx.tools.register(makeWorkspaceRulesTool(ctx, liveConfig)))
    if (typeof ctx.on === 'function') {
      try {
        const offPreStep = ctx.on('agent/pre-step', async (payload, next) => {
          try {
            const triggered = detectWorkspaceRulesTrigger(payload?.messages)
            if (triggered) maybeSyncCurrentWorkspace(ctx, liveConfig, payload?.agent?.session, { force: true })
          } catch { /* best-effort */ }
          return typeof next === 'function' ? next() : undefined
        })
        if (typeof offPreStep === 'function') disposers.push(offPreStep)
      } catch { /* optional hook */ }
    }
    if (ctx.webServer || typeof ctx.connection?.rpc?.handle === 'function') {
      try {
        disposers.push(installMemoryRpc(ctx, {
          handler: async (endpoint, payload, signal) => {
            const result = await handleMemoryRpc(liveConfig, state, endpoint, payload, signal, ctx)
            if (endpoint === 'memory.settings.save' && result?.ok && result.value?.saved) watchHub.reconfigure()
            if (endpoint === 'memory.refresh' && result?.ok) watchHub.reconfigure()
            return result
          },
        }))
      } catch { /* RPC optional in non-web hosts */ }
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch { /* ignore cleanup failure */ }
      }
    }
  })
}

export const __test__ = {
  parseFrontmatter,
  projectSlug,
  resolveProject,
  workspaceSlug,
  workspaceForSession,
  resolveCurrentProject,
  normalizeTriggerList,
  deriveTriggers,
  processEntryForRules,
  workspaceRulesFiles,
  renderWorkspaceRulesMarkdown,
  writeWorkspaceRulesMarkdown,
  syncWorkspaceRulesForProject,
  refreshExistingWorkspaceRules,
  applyWorkspaceTitleToRules,
  reconcileWorkspaceTitle,
  describeWorkspaceRules,
  detectWorkspaceRulesTrigger,
  buildOverview,
  readMemoryFile,
  saveMemoryFile,
  deleteMemoryFile,
  createMemoryWatchHub,
  saveMemorySettings,
  handleMemoryRpc,
  autoSyncAfterMutation,
  detectImportSources,
  parseSourceIndex,
  scanImportSource,
  adaptImportContent,
  runMemoryImport,
  reconcileMemoryIndex,
  matchProjectForRule,
  reconcileMemory,
}
