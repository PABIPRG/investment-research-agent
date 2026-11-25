import { readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

export type ResidentMode = { mode: 'local' } | { mode: 'server'; address: string; port: number }
export const modeFile = (home: string) => join(home, 'state/resident-mode.json')

export function isLanAddress(address: string) {
  if (!isIPv4(address)) return false
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function serverMode(address?: string, port = 18443): ResidentMode {
  const choices = [
    ...new Set(
      Object.values(networkInterfaces())
        .flat()
        .filter((item) => item && !item.internal && isLanAddress(item.address))
        .map((item) => item!.address),
    ),
  ]
  address ??= choices.length === 1 ? choices[0] : undefined
  if (!address || !choices.includes(address)) {
    throw new Error(
      '请用 server --address 指定这台服务器的局域网 IPv4 地址。可用地址：' +
        (choices.join('、') || '未找到'),
    )
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('服务器端口必须在 1024 到 65535 之间。')
  return { mode: 'server', address, port }
}

export async function readResidentMode(home: string): Promise<ResidentMode | undefined> {
  let data
  try {
    data = JSON.parse(await readFile(modeFile(home), 'utf8'))
  } catch (error: any) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (data?.mode === 'local') return { mode: 'local' }
  if (
    data?.mode === 'server' &&
    typeof data.address === 'string' &&
    isLanAddress(data.address) &&
    Number.isInteger(data.port) &&
    data.port >= 1024 &&
    data.port <= 65535
  ) {
    return { mode: 'server', address: data.address, port: data.port }
  }
  throw new Error('常驻配置无法核验，请检查原安装目录。')
}
