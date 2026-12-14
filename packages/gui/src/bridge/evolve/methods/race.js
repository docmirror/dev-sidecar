// 传输策略竞速：让内核在 Agent 层并发尝试直连与伪装 SNI，先握手成功者胜出，
// 并按域名记住赢家。桌面内核当前只竞速 direct + sni，ECH 仍走「ECH 优先、失败回退」。
export default {
  id: 'race',
  title: '传输策略竞速',
  phase: 'transport',
  risk: 'modifies',
  slot: 'setting.transportRace',
  priority: 85,
  conflicts: [],
  variants (base, ctx) {
    const setting = base.setting || {}
    const current = setting.transportRace
    const enabled = current === true || !!(current && typeof current === 'object' && current.enabled === true)
    if (enabled) {
      // 已经开启时不重复测试：配置层没有可加的东西。
      return []
    }
    return [{
      id: 'transport-race',
      name: 'transport race (direct + SNI)',
      ops: [{
        type: 'setTransportRace',
        patch: { enabled: true, strategies: ['direct', 'sni'], memorySeconds: 300 },
      }],
      echOn: ctx.echHas,
      warning: '会并发尝试直连与伪装 SNI，先握手成功者胜出并记忆 300 秒；桌面内核暂不把 ECH 并入竞速，ECH 域名仍按现有 ECH 优先路径处理。',
    }]
  },
}
