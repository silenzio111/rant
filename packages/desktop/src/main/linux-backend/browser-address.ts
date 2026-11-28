import { isIP } from 'node:net'

const suffix = '.rant-ssh.localhost'

export function browserSocksDestination(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (!name.endsWith(suffix)) return host
  const encoded = name.slice(0, -suffix.length)
  if (encoded === 'localhost' || encoded.endsWith('.localhost')) return encoded
  if (isIP(encoded) === 4 && (encoded.startsWith('127.') || encoded === '0.0.0.0')) return encoded
  if (encoded.startsWith('v6-') && encoded.endsWith('-addr')) {
    const address = encoded.slice(3, -5).replaceAll('-', ':')
    if (isIP(address) === 6 && /^(?:::|::1|::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0))$/.test(address)) return address
  }
  return host
}
