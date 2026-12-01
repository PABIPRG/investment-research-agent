// Maintenance only: resolve hashes for already pinned requirements, never at plugin startup.
import { readFile, writeFile } from 'node:fs/promises'
const requirements = (await readFile('sidecar/requirements.lock', 'utf8')).trim().split('\n')
const linuxRequirements = ['akracer==0.0.14', 'py-mini-racer==0.6.0']
const build = ['setuptools==84.1.0', 'wheel==0.46.2', 'packaging==25.0']
requirements.push(...linuxRequirements, ...build)
const lines = [], buildLines = []
for (const [requirement, marker] of [...requirements, ...build.map(requirement => [requirement, ''])]) {
  if (!/^[\w.-]+==[\w.+-]+$/.test(requirement)) throw Error('Unpinned requirement')
  const [name, version] = requirement.split('==')
  const marker = linuxRequirements.includes(requirement) ? ' ; platform_system == \"Linux\"'
    : name === 'mini-racer' ? ' ; platform_system != \"Linux\"' : ''
  const response = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`)
  if (!response.ok) throw Error(`PyPI ${name}: ${response.status}`)
  const data = await response.json()
  const hashes = [...new Set(data.urls.map(file => file.digests.sha256))].sort()
  if (!hashes.length || hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw Error('Missing hash')
  const target = build.includes(requirement) ? buildLines : lines
  target.push(requirement + marker + hashes.map(hash => ` \\\n    --hash=sha256:${hash}`).join(''))
  console.log(`${name}: ${data.urls.filter(file => file.packagetype === 'bdist_wheel').length} wheels`)
}
await writeFile('product/dsh-plugin/requirements.lock', lines.join('\n') + '\n')
await writeFile('product/dsh-plugin/build-requirements.lock', buildLines.join('\n') + '\n')
