// Assemble an explicitly unverified Windows candidate alongside pinned existing platforms.
// Inputs are local audited artifacts; this script does not download or publish.
import { readFile, writeFile, mkdir, copyFile, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { profileDigest, directoryDigest } from '../lib/distribution/managed.js'
import { validateCatalog } from '../lib/distribution/bootstrap/catalog.js'
const [baseFile, baseAssets, pythonFile, wheelFile, outputFile] = process.argv.slice(2)
if (!outputFile) throw new Error('需要现有索引、现有SHA资源目录、Windows Python归档、Windows wheel报告及输出目录')
const out=resolve(outputFile),sha=data=>createHash('sha256').update(data).digest('hex')
const readJSON=async path=>JSON.parse(await readFile(path,'utf8'))
const base=validateCatalog(await readJSON(baseFile)), info=await readJSON('sidecar/locks/windows-x64-artifacts.json')
const wheels=await readJSON(wheelFile),python=await readFile(pythonFile)
if(sha(python)!==info.python.sha256 || python.length!==info.python.downloadBytes)throw Error('Windows Python归档不符')
const windows=structuredClone(base.releases[0]);delete windows.assetPackage
const G=2**30
windows.platform={os:'win32',arch:'x64',minimumOsRelease:'10.0.19045'}
windows.qualification='controlled-acceptance-only'
windows.python={url:info.python.url,sha256:info.python.sha256,downloadBytes:python.length,
 expandedBytes:gunzipSync(python,{maxOutputLength:300_000_000}).length,redirectHosts:['release-assets.githubusercontent.com'],
 executable:info.python.executable,license:info.python.license,build:info.python.name}
windows.pythonDependencies={url:`https://bundled.invalid/${wheels.sha256}.tgz`,bundled:true,sha256:wheels.sha256,
 downloadBytes:wheels.downloadBytes,expandedBytes:wheels.expandedBytes,upstreamWheelCount:wheels.upstreamWheelCount}
windows.requirementsSha256=wheels.requirementsLockSha256
// Provisional admission policy for real-machine testing, not a measured minimum.
windows.budget={startupHeadroomBytes:G/2,heavyJobHeadroomBytes:G,
 processTreeBudgetBytes:3*G,diskReserveBytes:G,recoverySamples:3,sampleIntervalMs:2000,sampleMaxAgeMs:10000,
 installTemporaryBytes:G,dependenciesBytes:4*G,backupBytes:G}
const catalog={...base,releases:[...base.releases.filter(r=>r.platform.os!=='win32'),windows]}
await mkdir(join(out,'assets'),{recursive:true})
const migrations='sidecar/huohuo/research_partner/migrations'
for(const release of catalog.releases){
 delete release.assetPackage
 const report=await readJSON(join(out,`runtime-${release.platform.os}-${release.platform.arch}`,'package-report.json'))
 const runtime=await readFile(report.tarball)
 if(report.sha256!==sha(runtime)||report.forbidden_count!==0||report.requirementsLockSha256!==release.requirementsSha256)throw Error('平台运行包锁或摘要不符')
 release.runtime={name:report.name,version:report.version,url:`https://bundled.invalid/${report.sha256}.tgz`,bundled:true,
 sha256:report.sha256,integrity:'sha512-'+createHash('sha512').update(runtime).digest('base64'),downloadBytes:runtime.length,
 expandedBytes:report.files.reduce((n,file)=>n+file.size,0)}
 release.profilesSha256=await profileDigest('.')
 release.dsh.assemblySha256=sha(await readFile('npm-shrinkwrap.json'))
 release.schema.migrationsSha256=await directoryDigest('.',[migrations])
 release.schema.files=Object.fromEntries(await Promise.all((await readdir(migrations)).filter(n=>n.endsWith('.sql')).sort().map(async n=>[n,sha(await readFile(join(migrations,n)))])))
 await copyFile(report.tarball,join(out,'assets',report.sha256+'.tgz'))
 const dependency=release.platform.os==='win32'?wheels.file:join(baseAssets,release.pythonDependencies.sha256+'.tgz')
 const dependencyBytes=await readFile(dependency)
 if(sha(dependencyBytes)!==release.pythonDependencies.sha256||dependencyBytes.length!==release.pythonDependencies.downloadBytes)throw Error('wheel资源摘要不符')
 await copyFile(dependency,join(out,'assets',release.pythonDependencies.sha256+'.tgz'))
}
validateCatalog(catalog)
await writeFile(join(out,'input-catalog.json'),JSON.stringify(catalog,null,2)+'\n')
console.log(JSON.stringify({platforms:catalog.releases.map(r=>r.platform.os+'-'+r.platform.arch),windowsValidation:'not-tested'}))
