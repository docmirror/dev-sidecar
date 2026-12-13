export default {
  id: 'sni',
  title: 'SNI 改写',
  phase: 'transport',
  risk: 'destructive',
  slot: 'intercept.sni',
  priority: 30,
  conflicts: ['ech', 'nat64'],
  variants (base, ctx) {
    const variants = []
    for (const sni of ['baidu.com', 'g.cn', 'www.baidu.com', '']) {
      for (const insecure of [false, true]) {
        const id = `sni-${sni || 'none'}${insecure ? '-insecure' : ''}`
        const action = { sni }
        if (insecure) {
          action.unVerifySsl = true
        }
        variants.push({
          id,
          name: id,
          ops: [
            { type: 'setEchDomains', domains: [...ctx.echWithout] },
            { type: 'setIntercept', host: ctx.hostKey, path: '.*', action },
          ],
          warning: `会关闭该域名的 ECH，并把默认 SNI 覆盖为 ${sni || '关闭 SNI'}；其它路径需要复核。`,
        })
      }
    }
    return variants
  },
}
