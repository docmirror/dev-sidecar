import { hasDomainInList } from './keys.js'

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
    if (!nat64.enabled || !nat64.prefix || hasDomainInList(nat64.domains, ctx.domain)) {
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
