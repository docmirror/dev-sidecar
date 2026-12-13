export default {
  id: 'baseline',
  title: '当前配置',
  phase: 'transport',
  risk: 'none',
  variants (base, ctx) {
    return [{
      id: 'baseline',
      name: 'baseline (current config)',
      ops: [],
      echOn: ctx.echHas,
    }]
  },
}
