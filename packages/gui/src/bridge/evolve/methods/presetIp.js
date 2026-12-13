import dns from 'node:dns'

export default {
  id: 'presetIp',
  title: '预设 IP',
  phase: 'overlay',
  risk: 'modifies',
  async variants (base, ctx, best) {
    if (!best || best.direct || best.bypass) {
      return []
    }
    // CF 路由和预设 IP 互斥：预设 IP 优先会让 CF 路由失效，
    // 因此不要在被选中的 CF 路由 transport 上再叠加预设 IP。
    if (best.method === 'cloudflare') {
      return []
    }
    const candidates = new Set(Object.keys(ctx.presetMap))
    try {
      const ips = await dns.promises.resolve4(ctx.domain)
      ips.forEach(ip => candidates.add(ip))
    } catch {
      // 系统解析失败时只保留配置里已有的 IP
    }
    const selected = [...candidates].slice(0, ctx.maxIp)
    return selected.map((ip) => {
      const preset = {}
      for (const old of Object.keys(ctx.presetMap)) {
        preset[old] = null
      }
      preset[ip] = true
      const ops = [{ type: 'setPreset', key: ctx.presetKey, ips: preset }]
      if (best.echOn) {
        ops.push({ type: 'setEchPreSetDomains', domains: [...ctx.echPreSetWith] })
      }
      return {
        id: `ip-${ip}`,
        name: `ip ${ip}`,
        ops,
        echOn: best.echOn,
        warning: `会把该域名的预设 IP 列表替换为 ${ip}；其它路径需要复核。`,
      }
    })
  },
}
