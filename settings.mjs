// dsh-memory-files — 设置持久化、校验与目录迁移（纯 Node，无外部依赖）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SETTINGS_FILE_NAME = 'dsh-memory-files.settings.json'

export const SETTINGS_DEFAULTS = Object.freeze({
  inject: true,
  root: '',
  globalDir: '',
  projectsDir: '',
  workspaceRulesDir: '',
  autoSync: false,
  sidebarPosition: 'top',
  workspaceRules: true,
  workspaceRulesMaxTriggers: 8,
  workspaceRulesMaxChars: 30000,
  maxIndexChars: 60000,
})

export const MANAGED_SETTINGS_KEYS = Object.freeze([
  'inject', 'root', 'globalDir', 'projectsDir', 'workspaceRulesDir', 'autoSync', 'sidebarPosition',
  'workspaceRules', 'workspaceRulesMaxTriggers', 'workspaceRulesMaxChars', 'maxIndexChars',
])

const BOOLEAN_KEYS = ['inject', 'autoSync', 'workspaceRules']
const PATH_KEYS = ['root', 'globalDir', 'projectsDir', 'workspaceRulesDir']
const SUBDIR_KEYS = [
  { key: 'globalDir', name: 'global', label: '全局记忆目录' },
  { key: 'projectsDir', name: 'projects', label: '项目记忆目录' },
  { key: 'workspaceRulesDir', name: 'workspace-rules', label: '工作区规则目录' },
]
const INTEGER_LIMITS = {
  workspaceRulesMaxTriggers: [1, 20],
  workspaceRulesMaxChars: [1000, 200000],
  maxIndexChars: [1000, 200000],
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function profileDir() {
  if (typeof process.env.DSH_PROFILE_DIR === 'string' && process.env.DSH_PROFILE_DIR.trim() !== '') {
    return path.resolve(process.env.DSH_PROFILE_DIR.trim())
  }
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '') {
    const profile = typeof process.env.DSH_PROFILE === 'string' && process.env.DSH_PROFILE.trim() !== ''
      ? process.env.DSH_PROFILE.trim()
      : 'desktop'
    return path.join(path.resolve(process.env.DSH_HOME.trim()), 'profiles', profile)
  }
  return path.join(os.homedir(), '.dsh')
}

export function settingsFilePath(config) {
  const cfg = isObject(config) ? config : {}
  if (typeof cfg.settingsFile === 'string' && cfg.settingsFile.trim() !== '') {
    return path.resolve(cfg.settingsFile.trim())
  }
  return path.join(profileDir(), SETTINGS_FILE_NAME)
}

export function defaultMemoryBaseDir() {
  return process.env.DSH_HOME
    ? path.join(process.env.DSH_HOME, 'memory')
    : path.join(os.homedir(), '.dsh', 'memory')
}

export function resolveRoots(config) {
  const cfg = isObject(config) ? config : {}
  const root = typeof cfg.root === 'string' && cfg.root.trim() !== ''
    ? path.resolve(cfg.root.trim())
    : defaultMemoryBaseDir()
  // 全局记忆 / 项目记忆 / 工作区规则默认保存在根目录下的 global、projects、workspace-rules 子目录；
  // 也允许在根目录内单独指定（显式指定优先，但必须位于根目录之内）。
  const pickDir = (value, fallback) => typeof value === 'string' && value.trim() !== ''
    ? path.resolve(value.trim())
    : fallback
  const globalDir = pickDir(cfg.globalDir, path.join(root, 'global'))
  const projectsDir = pickDir(cfg.projectsDir, path.join(root, 'projects'))
  const workspaceRulesDir = pickDir(cfg.workspaceRulesDir, path.join(root, 'workspace-rules'))
  return { root, globalDir, projectsDir, workspaceRulesDir }
}

function sanitizeStoredSettings(raw) {
  const result = {}
  if (!isObject(raw)) return result
  for (const key of BOOLEAN_KEYS) {
    if (key in raw && typeof raw[key] === 'boolean') result[key] = raw[key]
  }
  for (const key of Object.keys(INTEGER_LIMITS)) {
    const value = raw[key]
    const [min, max] = INTEGER_LIMITS[key]
    if (Number.isInteger(value) && value >= min && value <= max) result[key] = value
  }
  if (raw.sidebarPosition === 'top' || raw.sidebarPosition === 'bottom') result.sidebarPosition = raw.sidebarPosition
  for (const key of PATH_KEYS) {
    if (!(key in raw)) continue
    try {
      result[key] = normalizePathValue(key, raw[key])
    } catch {
      // 单个非法路径键直接丢弃，避免整份设置失效
    }
  }
  // 旧版本遗留的子目录若不在根目录内或互相冲突，丢弃子目录配置并回退为根目录自动派生
  try {
    validateDirectoryRelations(result, undefined)
  } catch {
    delete result.globalDir
    delete result.projectsDir
    delete result.workspaceRulesDir
  }
  return result
}

/** 读取设置文件（不存在或损坏时回退为空设置，不抛出）。 */
export function loadSavedSettings(file) {
  try {
    if (!fs.existsSync(file)) return { settings: {}, exists: false, error: null }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return { settings: sanitizeStoredSettings(parsed), exists: true, error: null }
  } catch (error) {
    return { settings: {}, exists: true, error: error instanceof Error ? error.message : String(error) }
  }
}

export function writeSavedSettings(file, settings) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const payload = {}
  for (const key of MANAGED_SETTINGS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) payload[key] = settings[key]
  }
  const temp = `${file}.${process.pid}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  try {
    fs.renameSync(temp, file)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* ignore */ }
    throw error
  }
}

function normalizePathValue(key, value) {
  if (typeof value !== 'string') throw new Error(`配置项 ${key} 必须是路径字符串`)
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (trimmed.includes('\0')) throw new Error(`配置项 ${key} 包含非法字符`)
  if (!path.isAbsolute(trimmed)) throw new Error(`配置项 ${key} 必须是绝对路径（例如 E:\\\\DeepSeekHarness\\\\home\\\\memory）`)
  const resolved = path.resolve(trimmed)
  try {
    if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
      throw new Error(`配置项 ${key} 指向的是文件而不是目录：${resolved}`)
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('配置项')) throw error
  }
  return resolved
}

function effectiveRootDir(patch, currentConfig) {
  const rawRoot = patch && 'root' in patch
    ? patch.root
    : (isObject(currentConfig) ? currentConfig.root : undefined)
  if (typeof rawRoot === 'string' && rawRoot.trim() !== '') return path.resolve(rawRoot.trim())
  return defaultMemoryBaseDir()
}

/**
 * 校验三类记忆目录与根目录的关系：
 * - 显式指定的全局记忆/项目记忆/工作区规则目录必须严格位于根目录之内（不能等于根目录）；
 * - 三者不能相同或互相嵌套。
 */
function validateDirectoryRelations(patch, currentConfig) {
  const root = effectiveRootDir(patch, currentConfig)
  const oldRoot = isObject(currentConfig) && typeof currentConfig.root === 'string' && currentConfig.root.trim() !== ''
    ? path.resolve(currentConfig.root.trim())
    : defaultMemoryBaseDir()
  const rootChanged = !samePath(root, oldRoot)
  const dirs = {}
  for (const { key, name, label } of SUBDIR_KEYS) {
    let raw
    if (patch && key in patch) raw = patch[key]
    else if (isObject(currentConfig)) raw = currentConfig[key]
    // 旧值/补丁值恰好是旧根目录下的默认子目录时视为“跟随根目录”，换根后自动改为新根目录下的默认子目录。
    if (rootChanged && typeof raw === 'string' && raw.trim() !== '' && samePath(raw, path.join(oldRoot, name))) {
      raw = ''
    }
    if (typeof raw === 'string' && raw.trim() !== '') {
      const dir = path.resolve(raw.trim())
      if (!isInside(dir, root)) {
        throw new Error(`配置项 ${key} 必须位于记忆根目录内（${label}）：${dir}（根目录：${root}）`)
      }
      dirs[key] = dir
    } else {
      dirs[key] = path.join(root, name)
    }
  }
  for (let i = 0; i < SUBDIR_KEYS.length; i++) {
    for (let j = i + 1; j < SUBDIR_KEYS.length; j++) {
      const a = dirs[SUBDIR_KEYS[i].key]
      const b = dirs[SUBDIR_KEYS[j].key]
      if (samePath(a, b) || isInside(a, b) || isInside(b, a)) {
        throw new Error(`全局记忆、项目记忆、工作区规则目录不能相同或互相嵌套：${a} / ${b}`)
      }
    }
  }
  return { root, ...dirs }
}

/**
 * 校验设置补丁并返回规范化后的设置（仅包含补丁中出现的键）。
 * currentConfig 用于合并后校验有效路径之间的关系。
 */
export function validateSettingsPatch(patch, currentConfig) {
  if (!isObject(patch)) throw new Error('参数无效：settings 必须是对象')
  const result = {}
  const unknown = Object.keys(patch).filter((key) => !MANAGED_SETTINGS_KEYS.includes(key))
  if (unknown.length > 0) throw new Error(`未知配置项：${unknown.join('、')}`)

  for (const key of BOOLEAN_KEYS) {
    if (!(key in patch)) continue
    if (typeof patch[key] !== 'boolean') throw new Error(`配置项 ${key} 必须是布尔值`)
    result[key] = patch[key]
  }
  for (const key of Object.keys(INTEGER_LIMITS)) {
    if (!(key in patch)) continue
    const value = patch[key]
    const [min, max] = INTEGER_LIMITS[key]
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`配置项 ${key} 必须是 ${min}–${max} 之间的整数`)
    }
    result[key] = value
  }
  if ('sidebarPosition' in patch) {
    if (patch.sidebarPosition !== 'top' && patch.sidebarPosition !== 'bottom') {
      throw new Error('配置项 sidebarPosition 只能是 top（上面）或 bottom（下面）')
    }
    result.sidebarPosition = patch.sidebarPosition
  }
  for (const key of PATH_KEYS) {
    if (!(key in patch)) continue
    result[key] = normalizePathValue(key, patch[key])
  }
  const resolved = validateDirectoryRelations(result, currentConfig)
  const oldRoot = isObject(currentConfig) && typeof currentConfig.root === 'string' && currentConfig.root.trim() !== ''
    ? path.resolve(currentConfig.root.trim())
    : defaultMemoryBaseDir()
  if (!samePath(resolved.root, oldRoot)) {
    // 根目录变化时，原本跟随旧根目录默认子目录的路径（无论是旧保存值还是本次提交值）改为跟随新根目录。
    for (const { key, name } of SUBDIR_KEYS) {
      const oldDefault = path.join(oldRoot, name)
      if (key in result) {
        if (result[key] === '' || samePath(result[key], oldDefault)) result[key] = resolved[key]
      } else if (isObject(currentConfig) && typeof currentConfig[key] === 'string' && currentConfig[key].trim() !== '' && samePath(currentConfig[key], oldDefault)) {
        result[key] = resolved[key]
      }
    }
  }

  return { settings: result }
}

export function buildEffectiveConfig(baseConfig, savedSettings) {
  const base = isObject(baseConfig) ? baseConfig : {}
  const saved = isObject(savedSettings) ? savedSettings : {}
  return { ...SETTINGS_DEFAULTS, ...base, ...saved }
}

/** 返回仅包含可持久化配置项的有效设置（供 UI/overview 展示）。 */
export function publicSettings(config) {
  const cfg = isObject(config) ? config : {}
  const result = {}
  for (const key of MANAGED_SETTINGS_KEYS) {
    result[key] = cfg[key] !== undefined ? cfg[key] : SETTINGS_DEFAULTS[key]
  }
  return result
}

function listFilesRecursive(dir) {
  const result = []
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full, relative)
      else if (entry.isFile()) result.push(relative)
    }
  }
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk(dir, '')
  return result
}

function sameFileBytes(a, b) {
  try {
    const left = fs.readFileSync(a)
    const right = fs.readFileSync(b)
    return left.equals(right)
  } catch {
    return false
  }
}

export function samePath(a, b) {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isInside(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * 计算目录迁移计划：旧根目录下的全局/项目/工作区规则目录 → 新根目录对应位置。
 * 只统计旧目录中实际存在的文件；目标目录不存在或为空时可直接迁移。
 */
export function planMigration(oldRoots, newRoots) {
  const pairs = [
    { key: 'global', label: '全局记忆目录', from: oldRoots.globalDir, to: newRoots.globalDir },
    { key: 'projects', label: '项目记忆目录', from: oldRoots.projectsDir, to: newRoots.projectsDir },
    { key: 'rules', label: '工作区规则目录', from: oldRoots.workspaceRulesDir, to: newRoots.workspaceRulesDir },
  ]
  const items = []
  for (const pair of pairs) {
    if (samePath(pair.from, pair.to)) continue
    const fromExists = fs.existsSync(pair.from)
    if (!fromExists || !fs.statSync(pair.from).isDirectory()) continue
    const files = listFilesRecursive(pair.from)
    if (files.length === 0) continue
    const conflicts = []
    let copyCount = 0
    let identicalCount = 0
    let totalBytes = 0
    const nested = isInside(pair.to, pair.from) || isInside(pair.from, pair.to)
    for (const relative of files) {
      const source = path.join(pair.from, ...relative.split('/'))
      const target = path.join(pair.to, ...relative.split('/'))
      try { totalBytes += fs.statSync(source).size } catch { /* ignore */ }
      if (fs.existsSync(target)) {
        if (fs.statSync(target).isFile() && sameFileBytes(source, target)) identicalCount += 1
        else conflicts.push(relative)
      } else {
        copyCount += 1
      }
    }
    if (nested) conflicts.push('（新旧目录存在嵌套关系，自动迁移后删除旧目录可能误删新目录）')
    items.push({
      key: pair.key,
      label: pair.label,
      from: pair.from,
      to: pair.to,
      fileCount: files.length,
      copyCount,
      identicalCount,
      totalBytes,
      canMigrate: conflicts.length === 0,
      conflicts: conflicts.slice(0, 50),
    })
  }
  return {
    required: items.length > 0,
    canMigrate: items.every((item) => item.canMigrate),
    items,
  }
}

/** 复制并逐字节校验（已存在且内容一致的文件跳过；存在差异时抛错）。 */
export function copyMigrationItems(items) {
  for (const item of items) {
    if (!item.canMigrate) throw new Error(`目录迁移存在冲突：${item.label}`)
    const files = listFilesRecursive(item.from)
    for (const relative of files) {
      const source = path.join(item.from, ...relative.split('/'))
      const target = path.join(item.to, ...relative.split('/'))
      if (fs.existsSync(target)) {
        if (fs.statSync(target).isFile() && sameFileBytes(source, target)) continue
        throw new Error(`目标文件已存在且内容不同：${target}`)
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
      if (!sameFileBytes(source, target)) throw new Error(`复制后校验失败：${target}`)
    }
  }
}

export function removeMigratedOldDirs(items) {
  for (const item of items) {
    if (fs.existsSync(item.from)) fs.rmSync(item.from, { recursive: true, force: true })
  }
}
