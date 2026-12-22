import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
export const licenseMetadata = 'SEE LICENSE IN LICENSE'
export const licenseFiles = [
  'LICENSE', 'LICENSING.md',
  'LICENSES/PolyForm-Noncommercial-1.0.0.md', 'LICENSES/Huohuo-Personal-Investment-1.0.0.md',
  'third-party/来源说明.md', 'third-party/DSH-LICENSE', 'third-party/dsh-trading-core-LICENSE',
  'third-party/LUCIDE-LICENSE', 'third-party/lucide-icons.json', 'third-party/semver-LICENSE',
]

export async function copyLicenseFiles(destination) {
  for (const path of licenseFiles) {
    const target = join(destination, path)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(root, path), target)
  }
}
