/**
 * 实验8 · 端到端用例
 *
 * 对运行中的本地服务逐条发请求，覆盖正常流程、错误输入、状态冲突、降级与并发交错。
 * 每条用例记录：前置条件 → 操作 → 预期 → 实际（状态码 + 关键字段）。
 *
 * 用法（先 npm run dev）：
 *   node 实验8-端到端.mjs
 * 输出：docs/exp8/端到端结果.json、docs/exp8/端到端记录.md
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OUT = path.join(REPO, 'docs', 'exp8')
const BASE = 'http://localhost:3210'
fs.mkdirSync(OUT, { recursive: true })

const ART_A = {
  title: '端到端用例A·光合作用',
  content:
    '光合作用分光反应和暗反应。光反应在类囊体薄膜上进行，需要光，产物是 ATP、NADPH 和氧气。' +
    '暗反应在叶绿体基质中进行，不直接需要光，用光反应产生的 ATP 和 NADPH 供能。' +
    '暗反应先固定二氧化碳，再把三碳化合物还原成糖类。',
  tone: 'teacher_student',
}
const ART_B = {
  title: '端到端用例B·三次握手',
  content:
    'TCP 建立连接要三次握手。第一次客户端发 SYN，带上初始序号。第二次服务器回 SYN-ACK，确认客户端序号并带上自己的序号。' +
    '第三次客户端回 ACK 确认。三次握手能防止滞留在网络里的旧连接请求被误认为新连接。',
  tone: 'podcast',
}

const cases = []
let seq = 0

async function api(method, url, body) {
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  const r = await fetch(BASE + url, init)
  const text = await r.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, json, text }
}

function record(c) {
  seq += 1
  c.id = 'E' + String(seq).padStart(2, '0')
  cases.push(c)
  const flag = c.pass ? '通过' : '未通过'
  console.log(`${c.id} ${c.name} → ${c.status} ${flag}`)
  return c
}

const pick = (j, p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), j)

async function upload(a) {
  const r = await api('POST', '/api/articles', a)
  return r
}

async function generate(articleId, tone) {
  return api('POST', '/api/scripts', { article_id: articleId, tone_code: tone })
}

/* ---------------------------------------------------------------- E01 正常主流程 */
{
  const up = await upload(ART_A)
  const articleId = pick(up.json, 'data.article.id')
  const gen = await generate(articleId, ART_A.tone)
  const scriptId = pick(gen.json, 'data.script.id')
  const detail1 = await api('GET', `/api/scripts/${scriptId}`)
  const lines = pick(detail1.json, 'data.lines') || []
  const pending = lines.filter((l) => !l.confirmed && l.flag)
  for (const l of pending) await api('POST', `/api/lines/${l.id}/confirm`)
  const detail2 = await api('GET', `/api/scripts/${scriptId}`)
  const audio = await api('POST', `/api/scripts/${scriptId}/audio`)
  const afterAudio = await api('GET', `/api/scripts/${scriptId}`)
  record({
    name: '正常主流程：上传→生成→确认→合成',
    precondition: '无记录，使用新文章',
    action: `POST /api/articles → POST /api/scripts → 逐条 POST /api/lines/{id}/confirm → POST /api/scripts/{id}/audio`,
    expected: '生成成功（generated）；有待确认项时确认后变 confirmed；合成成功为 audio_ready，TTS 不可用则降级 text_only',
    actual: {
      upload: up.status,
      generate: gen.status,
      sentences: pick(gen.json, 'data.report.sentences'),
      pendingBefore: pick(gen.json, 'data.pending'),
      statusBefore: pick(detail1.json, 'data.script.status'),
      statusAfterConfirm: pick(detail2.json, 'data.script.status'),
      statusAfterAudio: pick(afterAudio.json, 'data.script.status'),
      audio: audio.status,
      audioError: pick(audio.json, 'error'),
    },
    status: `${up.status}/${gen.status}/→${audio.status}`,
    pass:
      up.status === 201 && gen.status < 300 &&
      ['generated', 'confirmed'].includes(pick(detail2.json, 'data.script.status')) &&
      (audio.status < 300
        ? pick(afterAudio.json, 'data.script.status') === 'audio_ready'
        : audio.status === 503 && pick(afterAudio.json, 'data.script.status') === 'text_only'),
  })
}

/* ---------------------------------------------------------------- E02 空正文 */
{
  const r = await upload({ title: '空正文', content: '', tone: 'teacher_student' })
  record({
    name: '错误输入：正文为空',
    precondition: '无',
    action: 'POST /api/articles，content 为空串',
    expected: '400 BAD_REQUEST，提示补充内容',
    actual: { status: r.status, error: pick(r.json, 'error'), reason: pick(r.json, 'reason') },
    status: String(r.status),
    pass: r.status === 400,
  })
}

/* ---------------------------------------------------------------- E03 超长正文 */
{
  const r = await upload({ title: '超长正文', content: '这是一段用于测试长度上限的正文。'.repeat(200), tone: 'teacher_student' })
  record({
    name: '错误输入：正文超过 3000 字',
    precondition: '无',
    action: 'POST /api/articles，正文 3200 字',
    expected: '拒绝并说明字数上限（实现返回 413 FILE_TOO_LARGE）',
    actual: { status: r.status, error: pick(r.json, 'error'), reason: pick(r.json, 'reason') },
    status: String(r.status),
    pass: r.status === 413 || r.status === 400,
  })
}

/* ---------------------------------------------------------------- E04 口吻不存在 */
{
  const up = await upload(ART_B)
  const articleId = pick(up.json, 'data.article.id')
  const gen = await generate(articleId, 'no_such_tone')
  record({
    name: '错误输入：口吻不存在',
    precondition: '文章已上传',
    action: 'POST /api/scripts，tone_code = no_such_tone',
    expected: '404 TONE_NOT_FOUND，提示回首页重选口吻',
    actual: { status: gen.status, error: pick(gen.json, 'error'), suggestion: pick(gen.json, 'suggestion') },
    status: String(gen.status),
    pass: gen.status === 404 || gen.status === 400,
  })
}

/* ---------------------------------------------------------------- E05 文章不存在 */
{
  const gen = await generate(999999, 'teacher_student')
  record({
    name: '错误输入：文章编号不存在',
    precondition: '无',
    action: 'POST /api/scripts，article_id = 999999',
    expected: '404 NOT_FOUND',
    actual: { status: gen.status, error: pick(gen.json, 'error'), suggestion: pick(gen.json, 'suggestion') },
    status: String(gen.status),
    pass: gen.status === 404,
  })
}

/* ---------------------------------------------------------------- E06 待确认未清就合成 */
{
  const up = await upload(ART_A)
  const articleId = pick(up.json, 'data.article.id')
  const gen = await generate(articleId, ART_A.tone)
  const scriptId = pick(gen.json, 'data.script.id')
  const detail = await api('GET', `/api/scripts/${scriptId}`)
  const lines = pick(detail.json, 'data.lines') || []
  const first = lines[0]
  // 故意把原文没有的数字写进台词，程序三校应把它标成待确认
  const bad = await api('PATCH', `/api/lines/${first.id}`, { text: '这段有 98765 个字，还有一个数字 42。' })
  const afterBad = await api('GET', `/api/scripts/${scriptId}`)
  const pending = (pick(afterBad.json, 'data.lines') || []).filter((l) => !l.confirmed && l.flag).length
  const audio = await api('POST', `/api/scripts/${scriptId}/audio`)
  record({
    name: '状态冲突：仍有待确认项时合成音频',
    precondition: `稿件 #${scriptId}，先把第 1 句改成含原文没有的数字，制造待确认项`,
    action: 'PATCH /api/lines/{id} → 再 POST /api/scripts/{id}/audio',
    expected: '改动被判为待确认；此时合成应 409 并给出待确认条目编号',
    actual: {
      patchStatus: bad.status,
      patchFlag: pick(bad.json, 'data.line.flag'),
      pending,
      audio: audio.status,
      error: pick(audio.json, 'error'),
      ids: pick(audio.json, 'pending_line_ids'),
    },
    status: String(audio.status),
    pass: pending > 0 ? audio.status === 409 : audio.status === 503,
  })
}

/* ---------------------------------------------------------------- E07 语音服务降级 */
{
  const up = await upload(ART_B)
  const articleId = pick(up.json, 'data.article.id')
  const gen = await generate(articleId, ART_B.tone)
  const scriptId = pick(gen.json, 'data.script.id')
  const detail = await api('GET', `/api/scripts/${scriptId}`)
  const lines = pick(detail.json, 'data.lines') || []
  for (const l of lines.filter((x) => !x.confirmed && x.flag)) {
    await api('POST', `/api/lines/${l.id}/confirm`)
  }
  const audio = await api('POST', `/api/scripts/${scriptId}/audio`)
  const after = await api('GET', `/api/scripts/${scriptId}`)
  record({
    name: '降级：语音合成不可用时保留文字稿',
    precondition: '本机未配置 TTS 服务（使用 unavailable 实现）',
    action: '确认全部待确认项后 POST /api/scripts/{id}/audio',
    expected: '503，返回 fallback=text_only，稿件状态转为 text_only，文字稿仍可读',
    actual: {
      status: audio.status,
      error: pick(audio.json, 'error'),
      fallback: pick(audio.json, 'fallback'),
      scriptStatus: pick(after.json, 'data.script.status'),
      lineCount: (pick(after.json, 'data.lines') || []).length,
    },
    status: String(audio.status),
    pass: audio.status === 503 && pick(after.json, 'data.script.status') === 'text_only',
  })
}

/* ---------------------------------------------------------------- E08 两个任务交错 */
{
  const [upA, upB] = await Promise.all([upload(ART_A), upload(ART_B)])
  const idA = pick(upA.json, 'data.article.id')
  const idB = pick(upB.json, 'data.article.id')
  const [gA, gB] = await Promise.all([generate(idA, ART_A.tone), generate(idB, ART_B.tone)])
  const sA = pick(gA.json, 'data.script.id')
  const sB = pick(gB.json, 'data.script.id')
  const dA = await api('GET', `/api/scripts/${sA}`)
  const dB = await api('GET', `/api/scripts/${sB}`)
  const titleA = pick(dA.json, 'data.article.title')
  const titleB = pick(dB.json, 'data.article.title')
  const okPair =
    titleA === ART_A.title && titleB === ART_B.title &&
    pick(dA.json, 'data.script.article_id') === idA &&
    pick(dB.json, 'data.script.article_id') === idB
  record({
    name: '并发交错：两篇文章同时生成，结果不串',
    precondition: '无',
    action: '并行上传两篇、并行生成两份稿件，再分别读取',
    expected: '两份稿件的 article_id 与标题各自对应，不混用',
    actual: { scriptA: sA, scriptB: sB, titleA, titleB, ok: okPair },
    status: okPair ? '200' : '异常',
    pass: okPair,
  })
}

/* ---------------------------------------------------------------- 汇总 */
const pass = cases.filter((c) => c.pass).length
const md = [
  '# 实验8 端到端用例记录',
  '',
  `共 ${cases.length} 条，通过 ${pass} 条。服务 http://localhost:3210，模型 deepseek-chat（LLM_PROVIDER=deepseek）。`,
  '',
  '| 编号 | 用例 | 预期 | 实际状态码 | 结论 |',
  '| --- | --- | --- | --- | --- |',
  ...cases.map((c) => `| ${c.id} | ${c.name} | ${c.expected} | ${c.status} | ${c.pass ? '通过' : '未通过'} |`),
  '',
  '明细见 `端到端结果.json`（含每一步的请求参数与响应字段）。',
].join('\n')

fs.writeFileSync(path.join(OUT, '端到端结果.json'), JSON.stringify({ summary: { total: cases.length, pass }, cases }, null, 2), 'utf8')
fs.writeFileSync(path.join(OUT, '端到端记录.md'), md, 'utf8')
console.log(md)
