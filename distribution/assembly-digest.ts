import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'

export async function directoryDigest(root: string, directories: string[]): Promise<string> {
  const hash = createHash('sha256')
  async function visit(relative: string) {
    for (const entry of (await readdir(join(root, relative), { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      if (entry.name === 'node_modules') continue
      const path = relative ? relative + '/' + entry.name : entry.name
      if (entry.isSymbolicLink()) throw new Error('装配不能包含未知链接')
      if (entry.isDirectory()) await visit(path)
      else { hash.update(path + '\0'); for await (const chunk of createReadStream(join(root, path))) hash.update(chunk); hash.update('\0') }
    }
  }
  for (const directory of directories) await visit(directory)
  return hash.digest('hex')
}
