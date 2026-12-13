export default {
  id: 'dns',
  title: 'DNS 提供者',
  phase: 'transport',
  risk: 'destructive',
  slot: 'dns.provider',
  priority: 60,
  conflicts: ['ech', 'presetIp'],
  variants (base, ctx) {
    return Object.keys(base.dns.providers || {}).map(provider => ({
      id: `dns-${provider}`,
      name: `dns ${provider}`,
      ops: [
        { type: 'setEchDomains', domains: [...ctx.echWithout] },
        ...(ctx.presetKey ? [{ type: 'removePreset', key: ctx.presetKey }] : []),
        { type: 'setDnsMapping', key: ctx.mappingKey, provider },
      ],
      echOn: false,
      warning: `会删除该域名的预设 IP 并关闭 ECH，改用 DNS ${provider}；解析结果和其它路径需要复核。`,
    }))
  },
}
