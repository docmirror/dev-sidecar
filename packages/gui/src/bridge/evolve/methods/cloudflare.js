// Cloudflare 路由重定向：只对解析到 Cloudflare IP 的域名生效，
// 把上游连接改写到指定的 CF anycast IP / CNAME，或 auto 选出的优选 IP。
// 预设 IP 优先级更高，不会被重写；因此测试 CF 路由时必须先移除预设 IP。
const DEFAULT_ENDPOINTS = [
  '104.16.132.229',
  '104.17.1.1',
  '104.18.32.1',
  '172.64.80.1',
  '162.159.0.1',
  'cf.090227.xyz',
]

export default {
  id: 'cloudflare',
  title: 'Cloudflare 路由',
  phase: 'transport',
  risk: 'modifies',
  slot: 'route.cloudflare',
  priority: 80,
  conflicts: ['presetIp'],
  variants (base, ctx) {
    const cf = base.cloudflareRoute || {}
    const variants = []
    const hasPreset = Object.keys(ctx.presetMap || {}).length > 0
    const presetOps = hasPreset ? [{ type: 'removePreset', key: ctx.presetKey }] : []
    const presetNote = hasPreset ? '会移除该域名的预设 IP 以让 CF 路由生效；' : ''
    const risk = hasPreset ? 'destructive' : 'modifies'
    const autoColos = Array.isArray(cf.autoColos) ? cf.autoColos : []
    const autoRefreshHours = Number(cf.autoRefreshHours) > 0 ? Number(cf.autoRefreshHours) : 1

    if (cf.enabled) {
      variants.push({
        id: 'cf-route-off',
        name: 'cf route off',
        risk,
        ops: [...presetOps, { type: 'setCloudflareRoute', patch: { enabled: false } }],
        echOn: ctx.echHas,
        warning: `${presetNote}会关闭 Cloudflare 路由重定向；命中 CF IP 的域名不再改写到优选地址。`,
      })
    }

    const endpoints = []
    const current = String(cf.preferredEndpoint || '').trim()
    if (current) {
      endpoints.push(current)
    }
    for (const endpoint of DEFAULT_ENDPOINTS) {
      if (!endpoints.includes(endpoint)) {
        endpoints.push(endpoint)
      }
    }

    for (const endpoint of endpoints) {
      const auto = endpoint === 'auto'
      const patch = {
        enabled: true,
        mode: 'whitelist',
        domains: { [ctx.domain]: true },
        preferredEndpoint: endpoint,
      }
      if (auto) {
        patch.autoColos = autoColos
        patch.autoRefreshHours = autoRefreshHours
      }
      variants.push({
        id: `cf-route-${endpoint.replace(/[^\w.-]/g, '_')}`,
        name: `cf route ${endpoint}`,
        risk,
        ops: [...presetOps, { type: 'setCloudflareRoute', patch }],
        echOn: ctx.echHas,
        warning: `${presetNote}${auto ? `会启用 Cloudflare auto 优选（colo: ${autoColos.join(',') || '不限'}，首次探测需要几秒）；` : ''}会把 ${ctx.domain} 的 CF IP 重写到 ${endpoint}；其它路径需要复核。`,
      })
    }

    return variants
  },
}
