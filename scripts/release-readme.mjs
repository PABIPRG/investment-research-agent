import { appendFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { compareVersions, readRegistry, validateVersion } from './release-plan.mjs'
import { fromHighlight, readmeTitle } from './release-notes.mjs'

export const readmePaths = ['README.md', 'README.en.md']
export const start = '<!-- huohuo:recent:start -->'
export const end = '<!-- huohuo:recent:end -->'
const prefix = 'codex/huohuo-readme-'
const bot = 'github-actions[bot]'
const linkBase = (repo) => 'https://github.com/' + repo + '/releases/tag/huohuo-dsh-v'

function section(text, repository) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const [before, rest, ...duplicates] = text.split(start)
  const [block, after, ...more] = (rest ?? '').split(end)
  if (
    after === undefined ||
    duplicates.length ||
    more.length ||
    before.includes(end) ||
    !block.startsWith(eol) ||
    !block.endsWith(eol)
  )
    throw Error('README 发布区标记缺失或重复。')
  const lines = block.trim() ? block.trim().split(eol) : []
  const records = lines.map((line) => {
    const match = /^- \[\*\*(\d{4}-\d\d-\d\d)\*\*\]\(([^)]+)\)/.exec(line)
    const base = linkBase(repository)
    if (!match?.[2].startsWith(base)) throw Error('README 发布区有无法识别的内容，请人工核对。')
    const version = match[2].slice(base.length)
    validateVersion(version)
    return { version, date: match[1] }
  })
  return {
    records,
    put(line) {
      return before + [start, line, ...lines.slice(0, 3), end].join(eol) + after
    },
  }
}

export function updateReadmes(files, { version, repository, publishedAt, highlight }) {
  validateVersion(version)
  const blocks = readmePaths.map((name) => section(files[name], repository))
  const current = blocks[0].records
  if (JSON.stringify(current) !== JSON.stringify(blocks[1].records))
    throw Error('中英文 README 的发布记录不一致。')
  if (current.some((r) => compareVersions(r.version, version) > 0))
    throw Error('首页已有较新的版本，请先核对。')
  if (current.some((r) => r.version === version)) return files
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(
    new Date(publishedAt),
  )
  const label = `- [**${date}**](${linkBase(repository)}${version})`
  return {
    'README.md': blocks[0].put(
      label + '　' + (highlight?.zh ?? '火火 ' + version + ' 发布说明与升级方法。'),
    ),
    'README.en.md': blocks[1].put(
      label +
        ' — ' +
        (highlight?.en ?? 'Huohuo ' + version + ' release notes and upgrade instructions.'),
    ),
  }
}

// One rolling PR for consecutive releases. Read both files by immutable SHA,
// commit them together and update only the bot branch, always fast-forward.
export async function publishReadmes(news, api, latest) {
  const { repository, version } = news
  validateVersion(version)
  const guard = async () => {
    if ((await latest()) !== version) throw Error('npm latest 已变化，停止更新首页。')
  }
  await guard()
  const call = (path, ...args) => api('repos/' + repository + '/' + path, ...args)
  const pulls = await call('pulls?base=main&state=open&per_page=100')
  const matches = pulls.filter(
    (pr) => pr.head?.repo?.full_name === repository && pr.head.ref.startsWith(prefix),
  )
  const [pr] = matches
  if (
    pulls.length >= 100 ||
    matches.length > 1 ||
    (pr && (pr.title !== readmeTitle || pr.user.login !== bot))
  )
    throw Error('无法确认唯一的更新日志 PR，请人工核对。')
  const branch = pr?.head.ref ?? prefix + version
  validateVersion(branch.slice(prefix.length))
  const ref = (await call('git/ref/heads/' + branch, 'GET', undefined, true))?.object?.sha
  if (pr && (!ref || ref !== pr.head.sha)) throw Error('PR 分支正在变更，请稍后复核。')
  const parent = await call('commits/' + (ref ?? 'main'))
  if (
    ref &&
    (parent.sha !== ref || parent.author?.login !== bot || parent.commit.message !== readmeTitle)
  )
    throw Error('分支含有人工变更，保留现场。')
  const files = {}
  for (const name of readmePaths) {
    const blob = await call('contents/' + name + '?ref=' + parent.sha)
    if (blob.encoding !== 'base64' || !blob.content) throw Error('无法读取 ' + name)
    files[name] = Buffer.from(blob.content, 'base64').toString('utf8')
  }
  const updated = updateReadmes(files, news)
  if (updated === files) {
    if (pr) return pr.html_url
    if (!ref) return null
    // A previous run may have opened a PR that has since been merged or closed.
    const prior = await call(
      'pulls?state=closed&base=main&head=' +
        encodeURIComponent(repository.split('/')[0] + ':' + branch) +
        '&per_page=1',
    )
    if (prior.length) return null
  } else {
    await guard()
    const tree = await call('git/trees', 'POST', {
      base_tree: parent.commit.tree.sha,
      tree: readmePaths.map((path) => ({
        path,
        mode: '100644',
        type: 'blob',
        content: updated[path],
      })),
    })
    const commit = await call('git/commits', 'POST', {
      message: readmeTitle,
      tree: tree.sha,
      parents: [parent.sha],
    })
    const result = ref
      ? await call('git/refs/heads/' + branch, 'PATCH', { sha: commit.sha, force: false })
      : await call('git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha })
    if (result.object?.sha !== commit.sha) throw Error('更新日志分支写入结果未知，请先核对。')
  }
  if (pr) return pr.html_url
  await guard()
  const created = await call('pulls', 'POST', {
    title: readmeTitle,
    head: branch,
    base: 'main',
    body: '根据已发布的 GitHub Release 同步中英文首页，最多保留四条。请核对两种语言、日期和版本链接。此 PR 不会发布 npm 包。',
  })
  return created.html_url
}

async function main(env) {
  const { GITHUB_REPOSITORY: repository, RELEASE_VERSION: version, GH_TOKEN: token } = env
  validateVersion(version)
  if (
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.RELEASE_MODE !== 'formal' ||
    version.includes('-') ||
    !token
  )
    throw Error('仅允许正式发布后更新 README。')
  async function api(path, method = 'GET', body, optional = false) {
    const response = await fetch('https://api.github.com/' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (optional && response.status === 404) return null
    if (!response.ok)
      throw Error(
        `GitHub ${method} ${path} 失败（HTTP ${response.status}）。只重试 README 作业，请勿重新发包。`,
      )
    return response.json()
  }
  const tag = 'huohuo-dsh-v' + version
  const release = await api('repos/' + repository + '/releases/tags/' + tag)
  if (
    release.tag_name !== tag ||
    release.draft !== false ||
    release.prerelease !== false ||
    !release.published_at ||
    release.html_url !== linkBase(repository) + version
  )
    throw Error('未确认正式 Release，不能更新 README。')
  const url = await publishReadmes(
    {
      repository,
      version,
      publishedAt: release.published_at,
      highlight: fromHighlight(release.body),
    },
    api,
    async () => (await readRegistry())['dist-tags']?.latest,
  )
  await appendFile(
    env.GITHUB_STEP_SUMMARY,
    url ? '中英文 README 更新 PR：' + url + '\n' : '此版本已处理，无需重复创建 PR。\n',
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.env)
