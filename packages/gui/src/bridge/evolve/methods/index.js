import baseline from './baseline.js'
import bypass from './bypass.js'
import cloudflare from './cloudflare.js'
import dnsMethod from './dns.js'
import ech from './ech.js'
import family from './family.js'
import nat64 from './nat64.js'
import presetIp from './presetIp.js'
import proxy from './proxy.js'
import sni from './sni.js'
import tls from './tls.js'

export const methods = [
  baseline,
  bypass,
  sni,
  ech,
  dnsMethod,
  tls,
  family,
  nat64,
  proxy,
  cloudflare,
  presetIp,
]

export function listMethods () {
  return methods.map(method => ({
    id: method.id,
    title: method.title,
    phase: method.phase,
    risk: method.risk,
  }))
}
