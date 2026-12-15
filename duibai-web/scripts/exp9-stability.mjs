/**
 * 实验9 · 稳定性检查：对指定用例重复运行 N 次，记录每次通过与否和耗时。
 * 用法：node scripts/exp9-stability.mjs baseline
 *       node scripts/exp9-stability.mjs r2
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const EV = path.join(REPO, 'docs', 'exp9')
const BASE = 'http://localhost:3210'
const version = process.argv[2] || 'baseline'
const IDS = ['S01', 'S06', 'S12']
const N = 3

const set = JSON.parse(fs.readFileSync(path.join(EV, 'cases.json'), 'utf8'))
const cases = set.用例.filter((c) => IDS.includes(c.id))

async function api(method, url, body) {
  const r = await fetch(BASE + url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  return { status: r.status, json }
}

const out = []
for (const c of cases) {
  for (let k = 1; k <= N; k++) {
    const up = await api('POST', '/api/articles', { title: c.输入.title, content: c.输入.content, tone: c.口吻 })
    const id = up.json?.data?.article?.id
    const t0 = Date.now()
    const gen = await api('POST', '/api/scripts', { article_id: id, tone_code: c.口吻 })
    const ms = gen.json?.data?.report?.ms ?? Date.now() - t0
    const lines = gen.json?.data?.lines?.length ?? 0
    const pass = c.类别 === '正常'
      ? gen.status < 300 && lines >= 4
      : gen.status >= 400 && gen.status < 500
    out.push({ id: c.id, 类别: c.类别, run: k, pass, http: gen.status, lines, ms, error: gen.json?.error || null })
    console.log(`${c.id} run${k} ${pass ? 'PASS' : 'FAIL'} http=${gen.status} lines=${lines} ${ms}ms`)
  }
}
let commit = ''
try { commit = execSync('git rev-parse --short HEAD', { cwd: REPO }).toString().trim() } catch { /* ignore */ }

fs.writeFileSync(path.join(EV, `稳定性-${version}.json`), JSON.stringify({ version, commit, cases: IDS, runs: N, rows: out }, null, 2), 'utf8')
const md = [
  `# 稳定性检查（${version}）`,
  '',
  `用例 ${IDS.join('、')} 各运行 ${N} 次，Commit ${commit}。`,
  '',
  '| 编号 | 轮次 | 结果 | HTTP | 句数 | 耗时 |',
  '| --- | --- | --- | --- | --- | --- |',
  ...out.map((r) => `| ${r.id} | ${r.run} | ${r.pass ? '通过' : '未通过'} | ${r.http} | ${r.lines} | ${r.ms} ms |`),
  '',
].join('\n')
fs.writeFileSync(path.join(EV, `稳定性-${version}.md`), md, 'utf8')
