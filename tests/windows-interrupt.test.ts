import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { run } from '../distribution/bootstrap/install.js'

test('Windows 长期实例先通过控制口合作停止，子进程正常退出后不走强杀', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-windows-stop-'))
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  let running: Promise<void> | undefined
  try {
    Object.defineProperty(process, 'platform', { ...original, value: 'win32' })
    const ready=join(root,'ready'),stop=join(root,'stop'),finished=join(root,'finished')
    const script = `const fs=require('node:fs');fs.writeFileSync(process.argv[1],'ready');setInterval(()=>{if(fs.existsSync(process.argv[2])){fs.writeFileSync(process.argv[3],'cooperative');process.exit(0)}},20)`
    let stops=0
    running=run(process.execPath,['-e',script,ready,stop,finished],root,process.env,async()=>{
      stops++;await writeFile(stop,'stop');return true
    })
    const stopped=running
    for(let i=0;i<100;i++){try{await readFile(ready);break}catch{await delay(20)}}
    await readFile(ready)
    process.emit('SIGINT');await stopped
    assert.equal(stops,1);assert.equal(await readFile(finished,'utf8'),'cooperative')
  } finally {
    Object.defineProperty(process,'platform',original)
    await running?.catch(()=>{})
    await rm(root,{recursive:true,force:true})
  }
})
