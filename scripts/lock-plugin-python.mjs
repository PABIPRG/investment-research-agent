// Maintenance only: resolve hashes for already pinned requirements, never at plugin startup.
import { readFile, writeFile } from 'node:fs/promises'
const baseFile = 'sidecar/requirements.lock'
const platformFiles = [
  ['sidecar/locks/requirements.linux-x64.lock', 'Linux'],
  ['sidecar/locks/requirements.win32-x64.lock', 'Windows'],
]
const readPins = async file => {
  const pins = new Map()
  for (const requirement of (await readFile(file, 'utf8')).trim().split('\n')) {
    if (!/^[\w.-]+==[\w.+-]+$/.test(requirement)) throw Error(`Unpinned requirement in ${file}: ${requirement}`)
    const name = requirement.slice(0, requirement.indexOf('=='))
    pins.set(name, requirement)
  }
  return pins
}
const base = await readPins(baseFile)
const pins = new Map(base)
const platformOnly = new Map()
for (const [file, system] of platformFiles) {
  for (const [name, requirement] of await readPins(file)) {
    const previous = pins.get(name)
    if (previous && previous !== requirement) throw Error(`Platform lock conflict for ${name}: ${previous} / ${requirement}`)
    pins.set(name, requirement)
    if (!base.has(name)) {
      const entry = platformOnly.get(name)
      if (entry && entry.requirement !== requirement) throw Error(`Platform lock conflict for ${name}: ${entry.requirement} / ${requirement}`)
      platformOnly.set(name, { requirement, systems: [...new Set([...(entry?.systems ?? []), system])] })
    }
  }
}
const marker = systems => systems.map(system => `platform_system == "${system}"`).join(' or ')
const requirements = new Map(
  [...base].map(([name, requirement]) => [
    requirement,
    name === 'mini-racer' ? ' ; platform_system != "Linux"' : '',
  ]),
)
for (const { requirement, systems } of platformOnly.values())
  requirements.set(requirement, ' ; ' + marker(systems))
const build = ['setuptools==84.1.0', 'wheel==0.46.2', 'packaging==25.0']
const lines = [], buildLines = []
for (const [requirement, marker] of [...requirements, ...build.map(requirement => [requirement, ''])]) {
  if (!/^[\w.-]+==[\w.+-]+$/.test(requirement)) throw Error('Unpinned requirement')
  const [name, version] = requirement.split('==')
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
