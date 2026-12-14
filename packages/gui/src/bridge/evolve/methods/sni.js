export default {
  id: 'sni',
  title: 'SNI 改写',
  phase: 'transport',
  risk: 'destructive',
  slot: 'intercept.sni',
  priority: 30,
  conflicts: ['ech', 'nat64'],
  variants (base, ctx) {
    // 只生成坚持证书校验的变体：SNI 改写只影响路由和握手时的服务端选证，
    // 校验对象应当始终是真实域名（verifyHost），不需要放弃证书校验。
    return ['baidu.com', 'g.cn', 'www.baidu.com', ''].map((sni) => {
      const id = `sni-${sni || 'none'}`
      return {
        id,
        name: id,
        ops: [
          { type: 'setEchDomains', domains: [...ctx.echWithout] },
          { type: 'setIntercept', host: ctx.hostKey, path: '.*', action: { sni, verifyHost: ctx.domain } },
        ],
        warning: `会关闭该域名的 ECH，并把默认 SNI 覆盖为 ${sni || '关闭 SNI'}（证书仍按 ${ctx.domain} 校验）；其它路径需要复核。`,
      }
    })
  },
}
