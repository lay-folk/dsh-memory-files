import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { __test__ } from '../index.js'

function makeFixture(t) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dmf-import-test-'))
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }))
  const dshRoot = path.join(tempRoot, 'dsh')
  const qoderGlobal = path.join(tempRoot, 'qoder-global')
  const qoderProject = path.join(tempRoot, 'qoder-project')
  fs.mkdirSync(qoderGlobal, { recursive: true })
  fs.mkdirSync(qoderProject, { recursive: true })
  fs.writeFileSync(path.join(qoderGlobal, 'MEMORY.md'), '# User Memory Index\n\n- [演示规则](feedback-demo.md) — 演示描述\n- [参考](reference-doc.md) — 参考说明\n', 'utf8')
  fs.writeFileSync(path.join(qoderGlobal, 'feedback-demo.md'), [
    '---',
    'name: feedback-demo',
    'description: 旧的描述',
    'metadata:',
    '  type: feedback',
    '---',
    '',
    '# 演示规则',
    '',
    '正文引用 `' + path.join(os.homedir(), '.qoder-cn', 'memory', 'reference-doc.md') + '` 的绝对路径。',
    '命中词：导入测试专用词',
    '',
  ].join('\n'), 'utf8')
  fs.writeFileSync(path.join(qoderGlobal, 'reference-doc.md'), '# 参考文档\n\n这是参考文档正文，没有 frontmatter。\n', 'utf8')
  return { tempRoot, dshRoot, config: { root: dshRoot }, qoderGlobal, qoderProject }
}

test('scans a source memory directory with index metadata and body triggers', (t) => {
  const { qoderGlobal } = makeFixture(t)
  const scan = __test__.scanImportSource(qoderGlobal)
  assert.equal(scan.fileCount, 2)
  assert.equal(scan.indexExists, true)
  const demo = scan.files.find((file) => file.file === 'feedback-demo.md')
  assert.equal(demo.title, '演示规则')
  assert.equal(demo.description, '演示描述')
  assert.equal(demo.type, 'feedback')
  assert.ok(demo.triggers.includes('导入测试专用词'))
  const ref = scan.files.find((file) => file.file === 'reference-doc.md')
  assert.equal(ref.title, '参考')
  assert.equal(ref.description, '参考说明')
  assert.throws(() => __test__.scanImportSource(path.join(qoderGlobal, 'missing')), /来源目录不存在/)
})

test('imports global memories, rewrites paths/index, and handles overwrite states', (t) => {
  const { dshRoot, config, qoderGlobal } = makeFixture(t)
  assert.throws(() => __test__.runMemoryImport(config, { sourceDir: qoderGlobal, target: { scope: 'project', slug: 'missing' } }), /目标 DSH 项目不存在/)

  let result = __test__.runMemoryImport(config, { sourceDir: qoderGlobal, target: { scope: 'global' } })
  assert.equal(result.counts.created, 2)
  assert.equal(result.counts.failed, 0)
  const globalDir = path.join(dshRoot, 'global')
  const demoDst = fs.readFileSync(path.join(globalDir, 'feedback-demo.md'), 'utf8')
  assert.match(demoDst, /^---\nname: feedback-demo\n/)
  assert.match(demoDst, /\nmetadata:\n  type: feedback\n/)
  assert.ok(!demoDst.includes(path.join(os.homedir(), '.qoder-cn', 'memory')), 'Qoder 路径应被改写')
  assert.ok(demoDst.includes(path.join(globalDir, 'reference-doc.md')), '应改写为 DSH 全局目录')
  const globalIndex = fs.readFileSync(path.join(globalDir, 'MEMORY.md'), 'utf8')
  assert.match(globalIndex, /\[演示规则\]\(feedback-demo\.md\) — 演示描述/)
  assert.match(globalIndex, /\[参考\]\(reference-doc\.md\) — 参考说明/)
  const refDst = fs.readFileSync(path.join(globalDir, 'reference-doc.md'), 'utf8')
  assert.match(refDst, /^---\nname: reference-doc\n/)
  assert.match(refDst, /\nmetadata:\n  type: reference\n/)
  assert.match(refDst, /这是参考文档正文/)

  result = __test__.runMemoryImport(config, { sourceDir: qoderGlobal, target: { scope: 'global' } })
  assert.equal(result.counts.unchanged, 2)

  fs.appendFileSync(path.join(qoderGlobal, 'reference-doc.md'), '\n新增一行内容。\n', 'utf8')
  result = __test__.runMemoryImport(config, { sourceDir: qoderGlobal, target: { scope: 'global' } })
  assert.equal(result.counts.skipped, 1)
  assert.ok(!fs.readFileSync(path.join(globalDir, 'reference-doc.md'), 'utf8').includes('新增一行内容'))
  result = __test__.runMemoryImport(config, { sourceDir: qoderGlobal, target: { scope: 'global' }, options: { overwrite: true } })
  assert.equal(result.counts.updated, 1)
  assert.ok(fs.readFileSync(path.join(globalDir, 'reference-doc.md'), 'utf8').includes('新增一行内容'))
})

test('creates a project memory, refreshes workspace rules, and supports copy mode', (t) => {
  const { dshRoot, config, qoderProject } = makeFixture(t)
  fs.writeFileSync(path.join(qoderProject, 'project-note.md'), [
    '---',
    'name: project-note',
    'description: 项目专属规则',
    'metadata:',
    '  type: project',
    '---',
    '',
    '# 项目专属规则',
    '',
    '命中词：项目专属触发词',
    '来源路径 ' + qoderProject + ' 应被改写。',
    '',
  ].join('\n'), 'utf8')
  const result = __test__.runMemoryImport(config, {
    sourceDir: qoderProject,
    target: { scope: 'project', slug: 'E--Qoder-Ray', create: true, title: 'Ray 工作区', mainDirectory: 'E:\\Qoder\\Ray' },
  })
  assert.equal(result.counts.created, 1)
  // 新项目目录名带项目标题：<标题>-<工作区ID>
  const projDir = path.join(dshRoot, 'projects', 'Ray-工作区-E--Qoder-Ray')
  const meta = JSON.parse(fs.readFileSync(path.join(projDir, 'project.json'), 'utf8'))
  assert.equal(meta.id, 'E--Qoder-Ray')
  assert.equal(meta.title, 'Ray 工作区')
  assert.equal(meta.mainDirectory, 'E:\\Qoder\\Ray')
  const noteDst = fs.readFileSync(path.join(projDir, 'project-note.md'), 'utf8')
  assert.ok(noteDst.includes(projDir), '应改写为 DSH 项目目录')
  const rulesFile = path.join(dshRoot, 'workspace-rules', 'Ray-工作区-E--Qoder-Ray', 'rules.md')
  assert.ok(fs.existsSync(rulesFile), '应生成工作区规则文件')
  assert.match(fs.readFileSync(rulesFile, 'utf8'), /project-note/)
  assert.equal(result.rulesSynced[0].ok, true)

  const qoderCopy = path.join(path.dirname(qoderProject), 'qoder-copy')
  fs.mkdirSync(qoderCopy, { recursive: true })
  const raw = '---\nname: raw-copy\ndescription: 原样复制\n---\n\n原始正文 ' + qoderCopy + '\n'
  fs.writeFileSync(path.join(qoderCopy, 'raw-copy.md'), raw, 'utf8')
  const copyResult = __test__.runMemoryImport(config, { sourceDir: qoderCopy, target: { scope: 'global' }, mode: 'copy' })
  assert.equal(copyResult.counts.created, 1)
  assert.equal(fs.readFileSync(path.join(dshRoot, 'global', 'raw-copy.md'), 'utf8'), raw)
  assert.match(fs.readFileSync(path.join(dshRoot, 'global', 'MEMORY.md'), 'utf8'), /\[raw-copy\]\(raw-copy\.md\) — 原样复制/)
})
