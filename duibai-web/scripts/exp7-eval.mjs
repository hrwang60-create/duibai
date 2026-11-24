/**
 * 实验7 · 核心AI能力评测
 *
 * 三组跑同一批 12 个样例：
 *   A  基线：直接调用模型，自由文本（无结构约束）
 *   B1 初版原型：要求输出 JSON，但无出处约束、无程序校验
 *   B2 修订版：走应用的真实链路（出处约束 + 程序三校 + 一次重试）
 *
 * 用法（先启动 npm run dev）：
 *   node 实验7-评测.mjs            # 跑全部
 *   node 实验7-评测.mjs --only A   # 只跑某一组
 *
 * 输出：docs/exp7/评测结果.json、docs/exp7/汇总.md
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ROOT = path.dirname(REPO)
const EV = path.join(REPO, 'docs', 'exp7')
const BASE = 'http://localhost:3210'
const MODEL = 'deepseek-chat'

const env = Object.fromEntries(
  fs.readFileSync(path.join(REPO, '.env.local'), 'utf8')
    .split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
)
const KEY = env.DEEPSEEK_API_KEY

const only = (() => {
  const i = process.argv.indexOf('--only')
  return i > 0 ? process.argv[i + 1] : null
})()

const set = JSON.parse(fs.readFileSync(path.join(EV, '评测集.json'), 'utf8'))
const outFile = path.join(EV, '评测结果.json')
const results = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {}

async function chat(messages, maxTokens = 1200) {
  const t0 = Date.now()
  const r = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, max_tokens: maxTokens, temperature: 0.7 }),
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`)
  return {
    text: json.choices?.[0]?.message?.content || '',
    usage: json.usage || {},
    ms: Date.now() - t0,
  }
}

/** A 组：一句话需求，自由文本，没有任何格式要求 */
function promptA(sample) {
  return [
    { role: 'system', content: '你是一个把文章改写成双人对话的助手。' },
    { role: 'user', content: `把下面这篇文章改写成甲乙两个人的对话，语气自然口语化。\n\n${sample.原文}` },
  ]
}

/** B1 组：要 JSON，但没说要标出处，也没有校验 */
function promptB1(sample) {
  return [
    { role: 'system', content: '你是一个把文章改写成双人对话的助手，输出 JSON 数组。' },
    {
      role: 'user',
      content: `把下面这篇文章改写成甲乙两个人的对话。输出 JSON 数组，每项形如 {"speaker":"甲","text":"……"}，不要输出别的文字。\n\n${sample.原文}`,
    },
  ]
}

function tryParseLines(text) {
  const m = text.match(/\[[\s\S]*\]/)
  if (!m) return null
  try {
    const arr = JSON.parse(m[0])
    return Array.isArray(arr) ? arr : null
  } catch {
    return null
  }
}

async function runA(s) {
  const r = await chat(promptA(s))
  const lines = r.text.split(/\n+/).filter((x) => x.trim())
  return {
    arm: 'A',
    ok: false, // 自由文本，结构上不可直接入库
    raw: r.text,
    chars: r.text.length,
    lines: lines.length,
    hasSpeaker: /甲|乙/.test(r.text),
    hasSource: /第\s*\d+\s*段|段落/.test(r.text),
    ms: r.ms,
    tokens: r.usage.total_tokens || null,
    note: '自由文本，无字段、无出处',
  }
}

async function runB1(s) {
  const r = await chat(promptB1(s))
  const arr = tryParseLines(r.text)
  return {
    arm: 'B1',
    ok: Boolean(arr && arr.length),
    raw: r.text,
    chars: r.text.length,
    lines: arr ? arr.length : 0,
    hasSpeaker: Boolean(arr && arr.every((x) => ['甲', '乙'].includes(x.speaker))),
    hasSource: Boolean(arr && arr.every((x) => Number.isInteger(x.source_paragraph))),
    ms: r.ms,
    tokens: r.usage.total_tokens || null,
    note: arr ? '可解析，但没有出处字段' : '解析失败',
  }
}

async function api(method, url, body) {
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  const r = await fetch(BASE + url, init)
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  return { status: r.status, json, text }
}

async function runB2(s) {
  const up = await api('POST', '/api/articles', {
    title: s.名称, content: s.原文, tone: s.口吻,
  })
  if (up.status >= 300) {
    return { arm: 'B2', ok: false, error: `上传失败 ${up.status}: ${up.text.slice(0, 120)}` }
  }
  const articleId = up.json.data.article.id
  const gen = await api('POST', '/api/scripts', { article_id: articleId, tone_code: s.口吻 })
  if (gen.status >= 300) {
    return { arm: 'B2', ok: false, articleId, error: `生成失败 ${gen.status}: ${gen.text.slice(0, 160)}` }
  }
  const d = gen.json.data
  const lines = d.lines || []
  return {
    arm: 'B2',
    ok: true,
    articleId,
    scriptId: d.script?.id,
    lines: lines.length,
    hasSpeaker: lines.every((x) => x.speaker === '甲' || x.speaker === '乙'),
    hasSource: lines.every((x) => Number.isInteger(x.source_paragraph)),
    pending: d.pending,
    isMock: d.isMock,
    report: d.report,
    ms: d.report?.ms ?? null,
    tokens: null,
    note: d.isMock ? '本地实现（未开启真实模型）' : '真实模型 + 三校',
  }
}

const arms = {
  A: { name: '基线·自由文本', fn: runA },
  B1: { name: '初版·JSON无出处', fn: runB1 },
  B2: { name: '修订版·出处+三校', fn: runB2 },
}

for (const s of set.样例) {
  results[s.id] ||= { 名称: s.名称, 类型: s.类型 }
  for (const [key, arm] of Object.entries(arms)) {
    if (only && only !== key) continue
    if (results[s.id][key]) continue
    process.stdout.write(`${s.id} ${key} … `)
    try {
      results[s.id][key] = await arm.fn(s)
      console.log('ok', results[s.id][key].lines, '句', results[s.id][key].ms, 'ms')
    } catch (e) {
      results[s.id][key] = { arm: key, ok: false, error: String(e).slice(0, 200) }
      console.log('ERR', String(e).slice(0, 80))
    }
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8')
  }
}

/* ------------------------------------------------------------- 汇总 */
const ids = Object.keys(results).filter((k) => k.startsWith("S"))
const stat = (arm) => {
  const rows = ids.map((id) => results[id][arm]).filter(Boolean)
  const ok = rows.filter((r) => r.ok)
  const tokens = rows.map((r) => r.tokens).filter(Boolean)
  const ms = rows.map((r) => r.ms).filter(Boolean)
  return {
    n: rows.length,
    ok: ok.length,
    fail: rows.length - ok.length,
    lines: rows.reduce((a, r) => a + (r.lines || 0), 0),
    source: rows.filter((r) => r.hasSource).length,
    speaker: rows.filter((r) => r.hasSpeaker).length,
    msAvg: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    tokens: tokens.length ? tokens.reduce((a, b) => a + b, 0) : null,
  }
}

const summary = { A: stat('A'), B1: stat('B1'), B2: stat('B2') }
results.__summary = summary
fs.writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8')

const md = [
  '# 实验7 评测汇总',
  '',
  `样例数：${ids.length}（正常 9、信息不足 2、超范围 1）　模型：${MODEL}`,
  '',
  '| 组 | 说明 | 可入库(结构化) | 带出处 | 句数合计 | 平均耗时 | token 合计 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  `| A | 基线·直接调用、自由文本 | ${summary.A.ok}/${summary.A.n} | ${summary.A.source}/${summary.A.n} | ${summary.A.lines} | ${summary.A.msAvg} ms | ${summary.A.tokens ?? '—'} |`,
  `| B1 | 初版·JSON、无出处无校验 | ${summary.B1.ok}/${summary.B1.n} | ${summary.B1.source}/${summary.B1.n} | ${summary.B1.lines} | ${summary.B1.msAvg} ms | ${summary.B1.tokens ?? '—'} |`,
  `| B2 | 修订版·出处约束+三校 | ${summary.B2.ok}/${summary.B2.n} | ${summary.B2.source}/${summary.B2.n} | ${summary.B2.lines} | ${summary.B2.msAvg} ms | ${summary.B2.tokens ?? '—'} |`,
  '',
].join('\n')
fs.writeFileSync(path.join(EV, '汇总.md'), md, 'utf8')
console.log(md)
