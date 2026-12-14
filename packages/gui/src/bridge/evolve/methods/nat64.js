import os from 'node:os'
import { hasDomainInList } from './keys.js'

// 本机是否具备可用于 NAT64 的全局 IPv6。链路本地（fe80::）和回环不算。
function hasLocalIpv6 () {
  const interfaces = os.networkInterfaces()
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses || []) {
      if (address.family !== 'IPv6' || address.internal) {
        continue
      }
      const normalized = String(address.address || '').toLowerCase()
      if (normalized.startsWith('fe80') || normalized === '::1') {
        continue
      }
      return true
    }
  }
  return false
}

export default {
  id: 'nat64',
  title: 'NAT64',
  phase: 'transport',
  risk: 'destructive',
  slot: 'dns.nat64',
  priority: 70,
  conflicts: ['sni', 'presetIp', 'dns'],
  variants (base, ctx) {
    const nat64 = base.dns.nat64 || {}
    // 没有 IPv6 出口时 NAT64 无法生效，生成候选只会测出一个空转变体。
    if (!nat64.enabled || !nat64.prefix || !hasLocalIpv6() || hasDomainInList(nat64.domains, ctx.domain)) {
      return []
    }
    const hasPreset = Object.keys(ctx.presetMap || {}).length > 0
    const presetOps = hasPreset ? [{ type: 'removePreset', key: ctx.presetKey }] : []
    const presetNote = hasPreset ? '会移除该域名的预设 IP 以让 NAT64 生效；' : ''
    return [{
      id: 'nat64',
      name: 'NAT64 + ECH',
      ops: [...presetOps, { type: 'addNat64', domains: [...(nat64.domains || []), ctx.domain] }],
      echOn: true,
      warning: `${presetNote}会为该域名启用 NAT64，需要确认 NAT64 网关可用且其它路径不受影响。`,
    }]
  },
}
