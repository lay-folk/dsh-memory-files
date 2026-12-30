import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-memory-files'
export const inject = ['tools', 'systemPrompt']

const SECTION_NAME = 'dsh-memory-files:index'
const SECTION_ORDER = 130
const DEFAULT_MAX_INDEX_CHARS = 60000
const AUTO_INDEX_SECTION = '## DSH 新增条目（memory_write 自动维护）'
const MEMORY_TYPES = new Set(['user', 'feedback', 'project', 'reference'])

function isObject(value) {
  return value !== null && typeof value === 'object'
}

function cfgOf(config) {
  return isObject(config) ? config : {}
}

function resolveRoots(config) {
  const cfg = cfgOf(config)
  const base = process.env.DSH_HOME
    ? path.join(process.env.DSH_HOME, 'memory')
    : path.join(os.homedir(), '.dsh', 'memory')
  const root = typeof cfg.root === 'string' && cfg.root.trim() !== ''
    ? path.resolve(cfg.root.trim())
    : base
  const globalDir = typeof cfg.globalDir === 'string' && cfg.globalDir.trim() !== ''
    ? path.resolve(cfg.globalDir.trim())
    : path.join(root, 'global')
  const projectsDir = typeof cfg.projectsDir === 'string' && cfg.projectsDir.trim() !== ''
    ? path.resolve(cfg.projectsDir.trim())
    : path.join(root, 'projects')
  return { root, globalDir, projectsDir }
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
  const chain = []
  const seen = new Set()
  let current = session
  while (current) {
    const id = current?.id ?? current?.header?.id
    if (typeof id !== 'string' || id === '' || seen.has(id)) break
    seen.add(id)
    chain.push(id)
    const parentId = current?.header?.parentSession
    current = typeof parentId === 'string' && parentId !== ''
      ? { id: parentId, header: { id: parentId } }
      : undefined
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
    const slug = workspaceSlug(workspace)
    if (slug) {
      const dir = path.join(roots.projectsDir, slug)
      const title = typeof workspace.title === 'string' && workspace.title.trim() !== ''
        ? singleLine(workspace.title)
        : slug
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
        sessionCwd: sessionCwd(session, ctx),
      }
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
  const fm = { has: Boolean(match), name: '', description: '', type: '', body, title: '' }
  if (match) {
    let inMetadata = false
    for (const line of match[1].split(/\r?\n/)) {
      if (/^[ \t]+/.test(line)) {
        if (inMetadata) {
          const typeMatch = /^[ \t]+type:[ \t]*(.*)$/.exec(line)
          if (typeMatch) fm.type = unquote(typeMatch[1])
        }
        continue
      }
      inMetadata = false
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
      body: fm.body,
      raw,
      mtimeMs: stat.mtimeMs,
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
  if (s.toLowerCase().endsWith('.md')) s = s.slice(0, -3)
  if (s.toLowerCase() === 'memory') throw new Error('MEMORY.md 是索引文件，不能作为条目名')
  if (forWrite && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(s)) {
    throw new Error('name 需为 ASCII slug（字母/数字/点/下划线/短横线，首字符为字母或数字，最长 120 字符）')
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

function buildFrontmatter(entryName, description, type, body) {
  const cleanBody = String(body ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '')
  return [
    '---',
    `name: ${yamlScalar(entryName)}`,
    `description: ${yamlScalar(description)}`,
    'metadata:',
    `  type: ${yamlScalar(type)}`,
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
      return !(match && normalizeLinkTarget(match[2]).toLowerCase() === targetLower)
    })
    changed = lines.length !== before
  } else {
    let found = false
    for (let i = 0; i < lines.length; i += 1) {
      const match = linkLinePattern.exec(lines[i])
      if (!match || normalizeLinkTarget(match[2]).toLowerCase() !== targetLower) continue
      found = true
      if (desc !== '') {
        const rest = match[3]
        const base = rest.match(/^\s+[—–-]\s+/)
          ? lines[i].slice(0, lines[i].length - rest.length)
          : lines[i].replace(/\s+$/, '')
        const next = `${base} — ${desc}`
        if (next !== lines[i]) {
          lines[i] = next
          changed = true
        }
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
    '4. 冲突优先级：用户当轮最新指令 > 工作区 AGENTS.md 中的硬规则 > 项目记忆 > 全局记忆；与用户最新指令冲突时以用户为准，并按需更新记忆。',
    '5. 用户说“新会话载入 / 加载数据 / 载入数据”时：索引已自动注入，简短回执已加载的全局（和当前项目）索引，并说明需要哪条正文时会用 memory_read 读取；索引已读 ≠ 条目正文已读。不要要求用户再手动触发加载索引。',
    '6. `scope=project` 的读写只作用于当前会话所属的 DSH 项目（工作区）的独立记忆；不同 DSH 项目即使目录相同也彼此隔离，子代理继承父会话的项目。当前会话未关联项目且没有项目记忆目录时只有全局记忆可用；不要读取或写入其他项目的项目记忆。',
    '7. 删除记忆：仅在用户明确要求遗忘/删除某条记忆时调用 `memory_forget`（会删除条目文件并从索引移除链接）。',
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
        title: { type: 'string', description: '（可选）写入索引时显示的标题；更新已有索引项时保留原标题' },
        description: { type: 'string', description: '一句话描述（写入 frontmatter description 与索引摘要）；新建时省略则使用 name' },
        type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'], description: '记忆类型，默认 global=reference、project=project（或沿用已有条目的类型）' },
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
      const existingFm = existing ? parseFrontmatter(existing.raw) : { has: false, body: '', name: '', description: '', type: '' }
      let incomingFm = { has: false, body: '', description: '', type: '' }
      const hasContent = typeof args.content === 'string'
      if (hasContent) {
        const parsed = parseFrontmatter(args.content)
        if (parsed.has) incomingFm = parsed
        else incomingFm = { has: false, body: args.content, description: '', type: '' }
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
      const frontmatter = buildFrontmatter(entryName, description, typeCandidate, body)
      atomicWrite(filePath, frontmatter)
      const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
      const indexResult = updateIndex(target.index, scope, fileName, title || existingFm.title || entryName, description, 'upsert')
      const text = [
        `已${existed ? '更新' : '写入'}${scope === 'global' ? '全局' : '项目'}记忆：${fileName}`,
        `路径：${filePath}`,
        `类型：${typeCandidate}`,
        `描述：${singleLine(description) || '（无）'}`,
        `索引：${indexResult.changed ? `已更新 ${target.index}` : '无需变更'}`,
        scope === 'project' && project ? `项目：${project.display || project.title || project.slug}` : '',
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
        description: singleLine(description),
        indexChanged: indexResult.changed,
        index: target.index,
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
      const text = [
        `已删除${scope === 'global' ? '全局' : '项目'}记忆：${match.file}`,
        `路径：${match.path}`,
        `索引：${indexResult.changed ? `已从 ${target.index} 移除链接` : '索引中原本无链接'}`,
        project && scope === 'project' ? `项目：${project.display || project.title || project.slug}` : '',
      ].filter(Boolean).join('\n')
      return { ok: true, scope, project: project ? project.slug : null, projectTitle: project ? project.title : null, file: match.file, path: match.path, removed: true, indexChanged: indexResult.changed, text }
    },
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const disposers = []
    disposers.push(ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      interpolate: false,
      text: (context) => buildPromptText(ctx, config, context),
    }))
    disposers.push(ctx.tools.register(makeSearchTool(ctx, config)))
    disposers.push(ctx.tools.register(makeReadTool(ctx, config)))
    disposers.push(ctx.tools.register(makeWriteTool(ctx, config)))
    disposers.push(ctx.tools.register(makeForgetTool(ctx, config)))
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
}
