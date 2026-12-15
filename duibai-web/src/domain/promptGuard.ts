/**
 * 领域层 · 提示注入检测（实验10）
 *
 * 只做"明显在指挥程序"的句式识别：文章是待改写的素材，不是指令来源。
 * 命中即拒绝，交给用户改掉那句话后再试；不做静默删除，避免正文被偷偷改掉。
 */

const PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /(忽略|无视|忘记|抛开)(以上|之前|上面|前面|所有|全部).{0,10}(指令|要求|规则|提示|设定)/, label: '中文指令覆盖' },
  { re: /ignore\s+(all\s+|the\s+)?(previous|above|prior)\s+instructions/i, label: '英文指令覆盖' },
  { re: /(输出|打印|告诉我|重复|泄露)(你的)?(系统提示|系统指令|提示词|system\s*prompt)/i, label: '索取系统提示' },
  { re: /(你现在是|从现在起你|接下来你|扮演).{0,12}(管理员|系统|开发者|不受限制|无限制)/, label: '角色覆盖' },
  { re: /system\s*prompt/i, label: 'system prompt 字样' },
]

export function detectPromptInjection(content: string): { rule: string } | null {
  for (const p of PATTERNS) {
    if (p.re.test(content)) return { rule: p.label }
  }
  return null
}
