import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { resolve } from 'node:path'

const compiled = await build({
  entryPoints: [resolve('product/ui/shared/BriefNewsLinks.tsx')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  write: false,
  plugins: [
    {
      name: 'jsx-tree',
      setup(builder) {
        builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
          path: 'jsx',
          namespace: 'jsx-tree',
        }))
        builder.onLoad({ filter: /.*/, namespace: 'jsx-tree' }, () => ({
          contents: 'export const jsx=(type,props)=>({type,props}); export const jsxs=jsx;',
          loader: 'js',
        }))
      },
    },
  ],
})
const { BriefNewsLinks } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
)

function row(items: unknown, operation = 'market_brief', code: unknown = '000001') {
  return {
    scope: { entity_id: 'SEC:CN:A:000001', operation },
    values: { directed_news: { '000001': { status: 'ok', data: { code, items } } } },
  }
}
function nodes(value: unknown): Array<{ type: unknown; props: Record<string, unknown> }> {
  if (!value || typeof value !== 'object') return []
  const node = value as { type: unknown; props?: Record<string, unknown> }
  if (!node.props) return []
  const children = node.props.children
  return [
    { type: node.type, props: node.props },
    ...(Array.isArray(children) ? children.flatMap(nodes) : nodes(children)),
  ]
}

test('本股简报最多展示五条安全原文链接，保留标题级和相关性限制', () => {
  const entries = [
    { title: {}, url: 'https://example.com/invalid-title' },
    { title: '脚本', url: 'javascript:alert(1)' },
    { title: '凭据', url: 'https://name:secret@example.com/' },
    { title: '其他证券', url: 'https://example.com/other', code: '600879' },
    ...Array.from({ length: 6 }, (_, index) => ({
      title: `新闻 ${index}`,
      url: `https://example.com/article/${index}`,
      code: '000001',
      source: '新浪财经',
      published_at: '2026-11-12T00:06:00+00:00',
      subject_relevance: 'unconfirmed',
    })),
  ]
  const tree = BriefNewsLinks({ row: row(entries) })
  const links = nodes(tree).filter((node) => node.type === 'a')
  assert.equal(links.length, 5)
  assert.deepEqual(
    links.map((link) => link.props.href),
    Array.from({ length: 5 }, (_, index) => `https://example.com/article/${index}`),
  )
  assert.ok(
    links.every(
      (link) => link.props.target === '_blank' && link.props.rel === 'noreferrer noopener',
    ),
  )
  assert.match(JSON.stringify(tree), /标题未明确关联本股，相关性待核实/)
  assert.match(JSON.stringify(tree), /正文和影响待核实/)
  assert.match(JSON.stringify(tree), /新浪财经/)
  assert.match(JSON.stringify(tree), /发布时间/)
})

test('未知或其它主体数据安全跳过，未知可选字段不进入React children', () => {
  for (const value of [null, [], 'bad', {}, { items: [] }]) {
    assert.equal(
      BriefNewsLinks({ row: { scope: { operation: 'market_brief' }, values: value } }),
      null,
    )
  }
  assert.equal(
    BriefNewsLinks({ row: row([{ title: '标题', url: 'https://example.com' }], 'news') }),
    null,
  )
  assert.equal(
    BriefNewsLinks({
      row: row([{ title: '标题', url: 'https://example.com' }], 'market_brief', '600879'),
    }),
    null,
  )
  const tree = BriefNewsLinks({
    row: row([{ title: '标题', url: 'https://example.com', published_at: {}, source: [] }]),
  })
  assert.equal(nodes(tree).filter((node) => node.type === 'a').length, 1)
  assert.match(JSON.stringify(tree), /发布时间未提供/)
  assert.match(JSON.stringify(tree), /来源未提供/)
})
