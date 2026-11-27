import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { privateSourcePattern } from '../scripts/export-handoff-guard.mjs'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))

test('public exports detect private paths and record links without personal identifiers', () => {
  const privateExamples = [
    ['', 'Users', 'fixture-author', 'project', 'README.md'].join('/'),
    ['.codex', 'profiles', 'web'].join('/'),
    ['.codex', 'profiles', 'web'].join('\\'),
    ['https:', '', 'linear.app', 'fixture', 'issue', 'TEST-1'].join('/'),
    ['https:', '', 'chatgpt.com', 'space', 'fixture-page'].join('/'),
    ['https:', '', 'chatgpt.com', 'c', 'fixture-chat'].join('/'),
    ['https:', '', 'chat.openai.com', 'c', 'fixture-chat'].join('/'),
    ['codex:', '', 'threads', 'fixture-chat'].join('/'),
  ]
  for (const text of privateExamples) assert.equal(privateSourcePattern.test(text), true)
  for (const text of [
    'https://github.com/example/project',
    'https://chatgpt.com/',
    'https://chatgpt.com/share/11111111-2222-4333-8444-555555555555',
    '/absolute/path/to/candidate.tgz',
    'maintainer@example.org',
    '11111111-2222-4333-8444-555555555555',
  ]) assert.equal(privateSourcePattern.test(text), false)
})

test('git ignores local credentials and runtime data while keeping template files visible', async () => {
  const ignored = [
    '.env', 'nested/.env.local', '.npmrc', '.pypirc', '.credentials.yaml',
    'nested/credentials.json', 'secrets.yaml', 'private.pem', 'private.key',
    'identity.p12', 'identity.pfx', 'id_rsa', 'nested/id_ed25519',
    'instance.json', 'runtime.json', 'startup.log', 'business.db', 'business.db-journal',
    'business.sqlite', 'business.sqlite-wal', 'business.sqlite-shm',
    'business.sqlite3', 'business.sqlite3-wal', 'business.sqlite3-shm',
  ]
  const visible = [
    '.env.example', 'nested/.env.sample', '.env.template',
    'public-key.pub', 'README.md', 'tests/source-privacy.test.mjs',
  ]
  const base = await mkdtemp(join(tmpdir(), 'huohuo-ignore-'))
  try {
    await mkdir(join(base, 'repo'))
    const cwd = join(base, 'repo')
    await writeFile(join(cwd, '.gitignore'), await readFile(join(root, '.gitignore')))
    await run('git', ['init', '-q'], { cwd })
    const args = ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '--']
    const { stdout } = await run('git', [...args, ...ignored, ...visible], { cwd })
    assert.deepEqual(new Set(stdout.trim().split('\n')), new Set(ignored))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('public repository export uses its configured author and committer identity', async () => {
  const base = await mkdtemp(join(tmpdir(), 'huohuo-public-identity-'))
  try {
    const source = join(base, 'source')
    const output = join(base, 'output')
    await mkdir(source)
    const text = 'Public source fixture\n'
    await writeFile(join(source, 'README.md'), text)
    await writeFile(join(source, 'SOURCE-MANIFEST.json'), JSON.stringify({ files: [{
      path: 'README.md', sha256: createHash('sha256').update(text).digest('hex'),
    }] }))
    const name = 'Fixture Maintainers'
    const email = 'maintainers@example.org'
    await run(process.execPath, [join(root, 'scripts/prepare-public-repo.mjs'), source, output], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Inherited Author',
        GIT_AUTHOR_EMAIL: 'inherited@example.invalid',
        GIT_COMMITTER_NAME: 'Inherited Committer',
        GIT_COMMITTER_EMAIL: 'inherited@example.invalid',
        HUOHUO_PUBLIC_GIT_NAME: name,
        HUOHUO_PUBLIC_GIT_EMAIL: email,
        HUOHUO_PUBLIC_COMMIT_MESSAGE: '[AI] Verify isolated export identity',
      },
    })
    const { stdout } = await run('git', ['log', '--format=%an%x00%ae%x00%cn%x00%ce'], {
      cwd: join(output, 'investment-research-agent'),
    })
    assert.equal(stdout.trimEnd(), [name, email, name, email].join('\0'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
