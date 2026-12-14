import { findPathKey } from './keys.js'

// 现有规则里如果有 unVerifySsl / ssl:false，测量出来的「快」是在放弃证书校验的前提下。
// 这个候选专门把校验恢复回来：能通过就说明这条豁免本来就不必要，应该收紧掉。
export default {
  id: 'verify',
  title: '证书校验',
  phase: 'transport',
  risk: 'modifies',
  slot: 'intercept.verify',
  priority: 95,
  conflicts: [],
  variants (base, ctx) {
    const rules = base.intercepts[ctx.hostKey] || {}
    const pathKey = findPathKey(rules, ctx.url)
    const rule = pathKey ? rules[pathKey] : null
    if (!rule || (rule.unVerifySsl !== true && rule.ssl !== false)) {
      return []
    }
    return [{
      id: 'verify-on',
      name: 'enforce certificate verification',
      ops: [{
        type: 'setIntercept',
        host: ctx.hostKey,
        path: pathKey,
        action: { unVerifySsl: null, ssl: null },
      }],
      echOn: ctx.echHas,
      tightensSecurity: true,
      warning: '会关闭该域名现有的证书校验豁免；如果目标证书确实不匹配，这条规则会直接失败，那就说明该豁免不能去掉。',
    }]
  },
}
