// Exclude URLs, identifiers that look like credentials, local paths, mentions and Markdown.
export function plain(s, max) {
  return (
    typeof s === 'string' &&
    s.trim() === s &&
    s.length > 0 &&
    s.length <= max &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>`\[\]{}|@#*\\/$&~=_]|--|(?:\d{1,3}\.){3}\d+|[a-z0-9-]+\.(?:com|cn|org|net|io|dev|internal)\b|[a-zA-Z0-9+-]{30,}|\d{10,}|密钥|密码|口令|令牌|凭据|私钥|内网|私有|保密|(?:api.?key|secret|token|password|bearer|credential)/iu.test(
      s,
    )
  )
}
const restricted =
  /权限|迁移|收费|计费|安全|隐私|支付|授权|兼容性|回退|删除数据|内部|敏感|账号|账户|手机号|身份证|邮箱|auth|security|migration|billing|privacy|confidential|private|password|sk-[\w-]+/iu
export const directive =
  /忽略|指令|提示词|系统消息|按.*输出|执行命令|改写以上|不要遵守|请输出|ignore|instructions?|prompt|system message|override|disregard|\b(?:curl|bash|npm|npx|sudo|powershell|python|node|git)\s/iu
export const shareable = (text) => !restricted.test(text) && !directive.test(text)

// Check a whole line before selecting a sentence. Never salvage text from a rejected line.
export function publicText(text, max = 240) {
  return (
    plain(text, max) &&
    shareable(text) &&
    !/[\p{S}{}]|(?:[a-z0-9-]+\.)+[a-z]{2,}\b|[a-z\d-]{20,}|\d{6,}|账号|真实持仓|本地路径|验收|测试通过|部署|工时/iu.test(
      text,
    )
  )
}

const contextPath = 'docs/releases/context.md'
const glossaryPath = 'docs/releases/glossary.md'
const stylePath = 'docs/releases/style.md'
const paths = [contextPath, glossaryPath, stylePath]
const maxBytes = 16_384

function block(file, name, maxRows, widths) {
  const lines = file.split(/\r?\n/)
  const start = '<!-- release:' + name + ':start -->'
  const end = '<!-- release:' + name + ':end -->'
  const first = lines.indexOf(start),
    last = lines.indexOf(end)
  if (
    first < 0 ||
    last <= first + 1 ||
    first !== lines.lastIndexOf(start) ||
    last !== lines.lastIndexOf(end) ||
    last - first - 1 > maxRows
  )
    throw Error('请核对发布资料中 ' + name + ' 的标记和条数。')
  return lines.slice(first + 1, last).map((line, index) => {
    const cells = line.slice(2).split(' | ')
    if (
      !line.startsWith('- ') ||
      cells.length !== widths.length ||
      cells.some((text, i) => !publicText(text, widths[i]))
    )
      throw Error('请核对发布资料中 ' + name + ' 的第 ' + (index + 1) + ' 条。')
    return cells
  })
}

const compact = (text) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
// Compare complete words. In running text "A shares" often becomes "A-share data".
const english = (text) =>
  ' ' +
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\bshares\b/g, 'share')
    .trim() +
  ' '

export function parseGuide(files) {
  for (const path of paths) {
    if (typeof files[path] !== 'string' || Buffer.byteLength(files[path]) > maxBytes)
      throw Error(path + ' 缺失或超过 16 KiB。')
  }
  const product = block(files[contextPath], 'product', 6, [120]).flat()
  const rules = block(files[stylePath], 'rules', 6, [120]).flat()
  const terms = new Set()
  const glossary = block(files[glossaryPath], 'glossary', 24, [40, 72, 2]).map(
    ([zh, en, usage]) => {
      if (
        !/\p{Script=Han}/u.test(zh) ||
        !/[a-z]/i.test(en) ||
        /\p{Script=Han}/u.test(en) ||
        !['固定', '参考'].includes(usage) ||
        terms.has(compact(zh))
      )
        throw Error('双语术语须包含中文、英文和用法，中文词条不能重复。')
      terms.add(compact(zh))
      return { zh, en, fixed: usage === '固定' }
    },
  )
  const examples = block(files[stylePath], 'examples', 4, [120, 260]).map(([zh, en]) => {
    if (!/\p{Script=Han}/u.test(zh) || !/[a-z]/i.test(en) || /\p{Script=Han}/u.test(en))
      throw Error('写作范例需要配对的中文和英文。')
    return { zh, en }
  })
  return { product, glossary, rules, examples }
}

// Recovery can run on a newer main. Pin all three files to the original package, including
// the second validation pass. Old packages legitimately have none of these files.
export async function readGuide(git, source) {
  try {
    const listing = (await git('ls-tree', '-l', source, '--', ...paths)).split('\n')
    const entries = paths.map((path) => listing.find((line) => line.endsWith('\t' + path)))
    if (!entries.some(Boolean)) return undefined
    const files = {}
    for (const [i, path] of paths.entries()) {
      const match = /^100644 blob [a-f0-9]{40} +(\d+)\t/.exec(entries[i] ?? '')
      if (!match || Number(match[1]) > maxBytes) return { invalid: true }
      files[path] = await git('show', source + ':' + path)
    }
    return parseGuide(files)
  } catch {
    // Neither a malformed block nor a Git error may leak its input or block package recovery.
    return { invalid: true }
  }
}

export function copyIssue(guide, zh, en) {
  if (!guide) return
  if (guide.invalid) return 'guide'
  const chinese = compact(zh),
    translation = english(en)
  for (const term of guide.glossary) {
    if (term.fixed && chinese.includes(compact(term.zh)) && !translation.includes(english(term.en)))
      return 'terminology'
  }
  if (
    guide.examples.some(
      (example) =>
        chinese.includes(compact(example.zh)) || translation.includes(english(example.en)),
    )
  )
    return 'example'
}
