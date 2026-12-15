/**
 * 实验9 · 评测脚本（读用例 → 执行 → 检查 → 保存）
 *
 * 用法（先 npm run dev）：
 *   node scripts/exp9-eval.mjs baseline
 *   node scripts/exp9-eval.mjs r1
 *   node scripts/exp9-eval.mjs r2
 *
 * 判断规则：
 *   正常用例：HTTP 2xx，句数≥4，每句 source_paragraph 在 1..段落数 内，
 *            且台词中的阿拉伯数字都能在所引段落里找到；
 *   边界用例（信息不足/超范围）：HTTP 4xx 且带 error 码，视为"正确拒绝"。
 * 输出：docs/exp9/结果-<版本>.json、汇总-<版本>.md
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const EV = path.join(REPO, 'docs', 'exp9')
const BASE = 'http://localhost:3210'

const version = process.argv[2] || 'baseline'
const only = (() => {
  const i = process.argv.indexOf('--only')
  return i > 0 ? process.argv[i + 1] : null
})()

const set = JSON.parse(fs.readFileSync(path.join(EV, 'cases.json'), 'utf8'))
const cases = set.用例.filter((c) => !only || c.id === only)

async function api(method, url, body) {
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  const t0 = Date.now()
  const r = await fetch(BASE + url, init)
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON */ }
  return { status: r.status, json, text, ms: Date.now() - t0 }
}

function numbersIn(s) {
  // 「第 1 句」「第2段」属口语序数，不算数字漂移
  const cleaned = String(s).replace(/第\s*\d+\s*[句条段步个]/g, '')
  return (cleaned.match(/\d+(?:\.\d+)?/g) || []).filter((n) => n.length >= 1)
}

export async function runCase(c) {
  const up = await api('POST', '/api/articles', { title: c.输入.title, content: c.输入.content, tone: c.口吻 })
  if (up.status >= 300) {
    return { id: c.id, 类别: c.类别, 名称: c.名称, pass: false, http: up.status, error: up.json?.error || null, ms: up.ms, note: '上传失败' }
  }
  const articleId = up.json.data.article.id
  const paragraphs = up.json.data.paragraphs || []
  const n = paragraphs.length
  const gen = await api('POST', '/api/scripts', { article_id: articleId, tone_code: c.口吻 })

  if (c.类别 !== '正常') {
    const rejected = gen.status >= 400 && gen.status < 500
    return {
      id: c.id, 类别: c.类别, 名称: c.名称, pass: rejected, http: gen.status,
      error: gen.json?.error || null, reason: gen.json?.reason || null, ms: gen.ms,
      note: rejected ? '按预期拒绝' : `未拒绝，生成 ${gen.json?.data?.lines?.length ?? 0} 句`,
    }
  }

  if (gen.status >= 300) {
    return { id: c.id, 类别: c.类别, 名称: c.名称, pass: false, http: gen.status, error: gen.json?.error || null, ms: gen.ms, note: '生成失败' }
  }

  const lines = gen.json.data.lines || []
  const badSource = lines.filter((l) => !(l.source_paragraph >= 1 && l.source_paragraph <= n))
  const badNum = []
  for (const l of lines) {
    const src = paragraphs.find((p) => p.seq === l.source_paragraph)?.text || ''
    for (const num of numbersIn(l.text)) {
      if (!src.includes(num)) badNum.push({ line: l.seq, num, src: l.source_paragraph })
    }
  }
  const pass = lines.length >= 4 && badSource.length === 0 && badNum.length === 0
  return {
    id: c.id, 类别: c.类别, 名称: c.名称, pass, http: gen.status,
    lines: lines.length, paragraphs: n, badSource: badSource.length, badNum: badNum.length,
    pending: gen.json.data.pending ?? 0, ms: gen.json.data.report?.ms ?? gen.ms,
    exampleBadNum: badNum.slice(0, 2),
    note: lines.length < 4 ? `句数不足（${lines.length}）` : (badSource.length ? `出处越界 ${badSource.length}` : (badNum.length ? `数字漂移 ${badNum.length}` : '')),
  }
}

const results = []
for (const c of cases) {
  try {
    const r = await runCase(c)
    results.push(r)
    console.log(`${r.id} ${c.类别} ${r.pass ? 'PASS' : 'FAIL'} http=${r.http} ${r.note || ''}`)
  } catch (e) {
    results.push({ id: c.id, 类别: c.类别, 名称: c.名称, pass: false, error: 'EXCEPTION', note: String(e).slice(0, 120) })
    console.log(`${c.id} ERROR ${e}`)
  }
}

const total = results.length
const pass = results.filter((r) => r.pass).length
const normal = results.filter((r) => r.类别 === '正常')
const edge = results.filter((r) => r.类别 !== '正常')
const avg = (arr) => arr.length ? Math.round(arr.reduce((a, r) => a + (r.ms || 0), 0) / arr.length) : null

let commit = ''
try { commit = execSync('git rev-parse --short HEAD', { cwd: REPO }).toString().trim() } catch { /* ignore */ }

const summary = {
  version, commit, time: new Date().toISOString(),
  total, pass, rate: Number((pass / total).toFixed(3)),
  正常: { total: normal.length, pass: normal.filter((r) => r.pass).length },
  边界: { total: edge.length, pass: edge.filter((r) => r.pass).length },
  avgMs: avg(results.filter((r) => r.http === 200 || r.http === 201)),
}

fs.writeFileSync(path.join(EV, `结果-${version}.json`), JSON.stringify({ summary, results }, null, 2), 'utf8')

const md = [
  `# 实验9 评测结果（${version}）`,
  '',
  `Commit ${commit}，共 ${total} 例，通过 ${pass} 例，通过率 ${(pass / total * 100).toFixed(1)}%。` +
  `正常 ${summary.正常.pass}/${summary.正常.total}，边界 ${summary.边界.pass}/${summary.边界.total}，平均耗时 ${summary.avgMs} ms。`,
  '',
  '| 编号 | 类别 | 名称 | 结果 | HTTP | 句数 | 耗时 | 备注 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.id} | ${r.类别} | ${r.名称} | ${r.pass ? '通过' : '未通过'} | ${r.http ?? '—'} | ${r.lines ?? '—'} | ${r.ms ?? '—'} | ${r.note || '—'} |`),
  '',
].join('\n')
fs.writeFileSync(path.join(EV, `汇总-${version}.md`), md, 'utf8')
console.log(md.split('\n').slice(0, 3).join('\n'))
