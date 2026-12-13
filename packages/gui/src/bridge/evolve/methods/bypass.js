export default {
  id: 'bypass',
  title: '直连 / 白名单',
  phase: 'transport',
  risk: 'bypass',
  slot: 'bypass',
  priority: 0,
  conflicts: ['*'],
  variants (base, ctx) {
    return [
      {
        id: 'direct',
        name: 'direct (no proxy)',
        direct: true,
        diff: { whiteList: { [ctx.domain]: true } },
        warning: '直连会绕过 sidecar 的 MITM，现有 intercepts（镜像、脚本、缓存）对该域名不再生效；直连在受限网络中通常不稳定，需要长时间复核。',
      },
      {
        id: 'whitelist',
        name: 'sidecar whitelist (tunnel)',
        ops: [{ type: 'setWhiteList', host: ctx.domain, value: true }],
        warning: '白名单会绕过 MITM，现有 intercepts（镜像、脚本、缓存）对该域名不再生效；需要复核直连稳定性。',
      },
    ]
  },
}
