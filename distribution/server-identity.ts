import { execFile } from 'node:child_process'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { atomicJSON } from './bootstrap/state.js'

const execute = promisify(execFile)
interface Identity {
  cert: string
  key: string
}

// Generate an ephemeral key with Windows CNG so server mode needs no OpenSSL installation.
async function createIdentity(state: string, address: string): Promise<Identity> {
  if (!isIPv4(address)) throw new Error('TLS 证书需要有效的 IPv4 地址。')
  if (process.platform === 'win32') {
    const script = `
      $ErrorActionPreference='Stop'
      $rsa=[Security.Cryptography.RSACng]::new(2048)
      $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Huohuo', $rsa,
        [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
      $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
      $san.AddIpAddress([Net.IPAddress]::Parse('${address}'))
      $req.CertificateExtensions.Add($san.Build())
      $cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddYears(5))
      $key=$rsa.ExportParameters($true)
      function b64url($bytes){[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')}
      $jwk=@{kty='RSA';n=b64url $key.Modulus;e=b64url $key.Exponent;d=b64url $key.D;p=b64url $key.P;
        q=b64url $key.Q;dp=b64url $key.DP;dq=b64url $key.DQ;qi=b64url $key.InverseQ}
      @{jwk=$jwk;der=[Convert]::ToBase64String($cert.RawData)}|ConvertTo-Json -Compress -Depth 3`
    const exe = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    )
    const { stdout } = await execute(
      exe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { windowsHide: true },
    )
    const value = JSON.parse(stdout)
    const key = createPrivateKey({ key: value.jwk, format: 'jwk' })
      .export({ type: 'pkcs8', format: 'pem' })
      .toString()
    return { cert: new X509Certificate(Buffer.from(value.der, 'base64')).toString(), key }
  }
  const temp = await mkdtemp(join(state, '.tls-'))
  try {
    await writeFile(
      join(temp, 'request.cnf'),
      '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=server\n[dn]\nCN=Huohuo\n[server]\nsubjectAltName=IP:' +
        address +
        '\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n',
    )
    await execute(
      '/usr/bin/openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-days',
        '1825',
        '-config',
        'request.cnf',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
      ],
      { cwd: temp, timeout: 30000 },
    )
    return {
      cert: await readFile(join(temp, 'cert.pem'), 'utf8'),
      key: await readFile(join(temp, 'key.pem'), 'utf8'),
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function serverIdentity(home: string, address: string) {
  const state = join(home, 'state')
  const path = join(state, 'server-identity-' + address + '.json')
  let identity: Identity
  try {
    identity = JSON.parse(await readFile(path, 'utf8'))
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    identity = await createIdentity(state, address)
    await atomicJSON(path, identity)
  }
  const cert = new X509Certificate(identity.cert)
  if (!cert.checkIP(address) || Date.parse(cert.validTo) <= Date.now())
    throw new Error('服务器 TLS 证书无效或已过期，需要更新证书并重新配对。')
  return { tls: { cert: identity.cert, key: identity.key }, der: cert.raw.toString('base64url') }
}
