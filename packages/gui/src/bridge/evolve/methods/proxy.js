import { findPathKey } from './keys.js'

export default {
  id: 'proxy',
  title: 'proxy / 镜像规则',
  phase: 'transport',
  risk: 'destructive',
  slot: 'intercept.proxy',
  priority: 50,
  conflicts: [],
  variants (base, ctx) {
    const rules = base.intercepts[ctx.hostKey] || {}
    const ruleKey = findPathKey(rules, ctx.url)
    const rule = ruleKey ? rules[ruleKey] : null
    if (!rule || !rule.proxy) {
      return []
    }
    const variants = [{
      id: 'proxy-off',
      name: 'remove matching proxy rule',
      ops: [{ type: 'removeInterceptKey', host: ctx.hostKey, path: ruleKey }],
      echOn: ctx.echHas,
      warning: '会删除该 URL 命中的现有 proxy 规则，镜像/缓存/脚本等能力可能丢失；其它路径需要复核。',
    }]
    const backups = Array.isArray(rule.backup) ? rule.backup : []
    backups.forEach((backup, index) => {
      variants.push({
        id: `proxy-backup-${index + 1}`,
        name: `proxy backup ${index + 1}`,
        ops: [{
          type: 'setProxyRule',
          host: ctx.hostKey,
          path: ruleKey,
          patch: { proxy: String(backup), backup: null },
        }],
        echOn: ctx.echHas,
        warning: '会替换该 URL 的 proxy 目标并删除原备份列表；其它路径需要复核。',
      })
    })
    return variants
  },
}
