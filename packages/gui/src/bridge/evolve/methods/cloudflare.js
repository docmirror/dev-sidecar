// Cloudflare 路由重定向：只对解析到 Cloudflare IP 的域名生效，
// 把上游连接改写到指定的 CF anycast IP / CNAME。
// 预设 IP 优先级更高，不会被重写。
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
  variants (base, ctx) {
    const cf = base.cloudflareRoute || {}
    const variants = []

    if (cf.enabled) {
      variants.push({
        id: 'cf-route-off',
        name: 'cf route off',
        risk: 'destructive',
        ops: [{ type: 'setCloudflareRoute', patch: { enabled: false } }],
        echOn: ctx.echHas,
        warning: '会关闭 Cloudflare 路由重定向；命中 CF IP 的域名不再改写到优选地址。',
      })
    }

    const endpoints = []
    const current = String(cf.preferredEndpoint || '').trim()
    // 当前内核把 "auto" 当普通域名解析，会解析失败；不要作为候选。
    if (current && current !== 'auto') {
      endpoints.push(current)
    }
    for (const endpoint of DEFAULT_ENDPOINTS) {
      if (!endpoints.includes(endpoint)) {
        endpoints.push(endpoint)
      }
    }

    for (const endpoint of endpoints) {
      variants.push({
        id: `cf-route-${endpoint.replace(/[^\w.-]/g, '_')}`,
        name: `cf route ${endpoint}`,
        ops: [{
          type: 'setCloudflareRoute',
          patch: {
            enabled: true,
            mode: 'whitelist',
            domains: { [ctx.domain]: true },
            preferredEndpoint: endpoint,
          },
        }],
        echOn: ctx.echHas,
        warning: `会启用 Cloudflare 路由并把 ${ctx.domain} 的 CF IP 重写到 ${endpoint}；其它路径需要复核。`,
      })
    }

    return variants
  },
}
