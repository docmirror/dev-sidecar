export default {
  id: 'ech',
  title: 'ECH',
  phase: 'transport',
  risk: 'destructive',
  slot: 'dns.ech',
  priority: 90,
  conflicts: ['sni', 'dns'],
  variants (base, ctx) {
    if (ctx.echHas) {
      return [{
        id: 'ech-off',
        name: 'ECH off',
        risk: 'destructive',
        ops: [{ type: 'setEchDomains', domains: [...ctx.echWithout] }],
        echOn: false,
        warning: '会从 ECH 域名列表移除该域名，可能降低对 SNI 阻断的抵抗能力。',
      }]
    }
    return [{
      id: 'ech-on',
      name: 'ECH on',
      risk: 'modifies',
      ops: [{ type: 'setEchDomains', domains: [...ctx.echWith] }],
      echOn: true,
      warning: '会把该域名加入 ECH 列表，强制走 ECH DNS/直连路径；域名不支持 ECH 时会退化为普通 TLS，需复核。',
    }]
  },
}
