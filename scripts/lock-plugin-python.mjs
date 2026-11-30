// Maintenance only: resolve hashes for already pinned requirements, never at plugin startup.
import { readFile, writeFile } from 'node:fs/promises'
const lockFiles = [
  'sidecar/requirements.lock',
  'sidecar/locks/requirements.linux-x64.lock',
  'sidecar/locks/requirements.win32-x64.lock',
]
const requirements = []
const pins = new Map()
for (const file of lockFiles) {
  for (const requirement of (await readFile(file, 'utf8')).trim().split('\n')) {
    if (!/^[\w.-]+==[\w.+-]+$/.test(requirement)) throw Error(`Unpinned requirement in ${file}: ${requirement}`)
    const name = requirement.slice(0, requirement.indexOf('=='))
    const previous = pins.get(name)
    if (previous && previous !== requirement) throw Error(`Platform lock conflict for ${name}: ${previous} / ${requirement}`)
    if (!previous) {
      pins.set(name, requirement)
      requirements.push(requirement)
    }
  }
}
const build = ['setuptools==80.9.0', 'wheel==0.45.1', 'packaging==25.0']
requirements.push(...build)
const lines = [], buildLines = []
for (const requirement of requirements) {
  if (!/^[\w.-]+==[\w.+-]+$/.test(requirement)) throw Error('Unpinned requirement')
  const [name, version] = requirement.split('==')
  const response = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`)
  if (!response.ok) throw Error(`PyPI ${name}: ${response.status}`)
  const data = await response.json()
  const hashes = [...new Set(data.urls.map(file => file.digests.sha256))].sort()
  if (!hashes.length || hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw Error('Missing hash')
  const target = build.includes(requirement) ? buildLines : lines
  target.push(requirement + hashes.map(hash => ` \\\n    --hash=sha256:${hash}`).join(''))
  console.log(`${name}: ${data.urls.filter(file => file.packagetype === 'bdist_wheel').length} wheels`)
}
await writeFile('product/dsh-plugin/requirements.lock', lines.join('\n') + '\n')
await writeFile('product/dsh-plugin/build-requirements.lock', buildLines.join('\n') + '\n')
