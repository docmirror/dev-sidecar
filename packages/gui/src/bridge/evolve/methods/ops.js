// 统一变更层：所有优化方法只输出声明式 ops，
// 引擎用 applyOps 改测试配置，用 opsToDiff 生成可合并的配置 diff。

export function deepMerge (a, b) {
  const out = Array.isArray(a) ? [...a] : { ...(a || {}) }
  for (const [key, value] of Object.entries(b || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = deepMerge(out[key], value)
    } else {
      out[key] = Array.isArray(value) ? [...value] : value
    }
  }
  return out
}

export function applyOps (cfg, ops) {
  for (const op of ops || []) {
    switch (op.type) {
      case 'setIntercept': {
        cfg.intercepts[op.host] = cfg.intercepts[op.host] || {}
        cfg.intercepts[op.host][op.path] = {
          ...(cfg.intercepts[op.host][op.path] || {}),
          ...op.action,
        }
        break
      }
      case 'removeInterceptKey': {
        if (cfg.intercepts[op.host]) {
          delete cfg.intercepts[op.host][op.path]
        }
        break
      }
      case 'setEchDomains': {
        cfg.dns.ech.domains = [...op.domains]
        break
      }
      case 'setEchPreSetDomains': {
        cfg.dns.ech.preSetIpDomains = [...op.domains]
        break
      }
      case 'removePreset': {
        delete cfg.preSetIpList[op.key]
        break
      }
      case 'setPreset': {
        const map = cfg.preSetIpList[op.key] || {}
        for (const [ip, value] of Object.entries(op.ips)) {
          if (value == null) {
            delete map[ip]
          } else {
            map[ip] = value
          }
        }
        cfg.preSetIpList[op.key] = map
        break
      }
      case 'setDnsMapping': {
        cfg.dns.mapping[op.key] = op.provider
        break
      }
      case 'setFamily': {
        cfg.dns.familyMapping = cfg.dns.familyMapping || {}
        cfg.dns.familyMapping[op.key] = op.family
        break
      }
      case 'setWhiteList': {
        cfg.whiteList[op.host] = op.value
        break
      }
      case 'setTlsVersion': {
        cfg.setting.tlsVersionMapping = cfg.setting.tlsVersionMapping || {}
        cfg.setting.tlsVersionMapping[op.key] = op.version
        break
      }
      case 'setTransportRace': {
        cfg.setting = cfg.setting || {}
        cfg.setting.transportRace = { ...op.patch }
        break
      }
      case 'setSetting': {
        cfg.setting[op.key] = op.value
        break
      }
      case 'setProxyRule': {
        cfg.intercepts[op.host] = cfg.intercepts[op.host] || {}
        const rule = { ...(cfg.intercepts[op.host][op.path] || {}) }
        for (const [key, value] of Object.entries(op.patch)) {
          if (value == null) {
            delete rule[key]
          } else {
            rule[key] = value
          }
        }
        cfg.intercepts[op.host][op.path] = rule
        break
      }
      case 'addNat64': {
        cfg.dns.nat64 = cfg.dns.nat64 || {}
        cfg.dns.nat64.domains = [...op.domains]
        break
      }
      case 'setCloudflareRoute': {
        cfg.cloudflareRoute = {
          ...(cfg.cloudflareRoute || {}),
          ...op.patch,
        }
        break
      }
      default:
        throw new Error(`unknown evolve op: ${op.type}`)
    }
  }
}

function opToDiff (op) {
  switch (op.type) {
    case 'setIntercept':
      return { intercepts: { [op.host]: { [op.path]: op.action } } }
    case 'removeInterceptKey':
      return { intercepts: { [op.host]: { [op.path]: null } } }
    case 'setEchDomains':
      return { dns: { ech: { domains: [...op.domains] } } }
    case 'setEchPreSetDomains':
      return { dns: { ech: { preSetIpDomains: [...op.domains] } } }
    case 'removePreset':
      return { preSetIpList: { [op.key]: null } }
    case 'setPreset':
      return { preSetIpList: { [op.key]: { ...op.ips } } }
    case 'setDnsMapping':
      return { dns: { mapping: { [op.key]: op.provider } } }
    case 'setFamily':
      return { dns: { familyMapping: { [op.key]: op.family } } }
    case 'setWhiteList':
      return { whiteList: { [op.host]: op.value } }
    case 'setSetting':
      return { setting: { [op.key]: op.value } }
    case 'setTransportRace':
      return { setting: { transportRace: { ...op.patch } } }
    case 'setTlsVersion':
      return { setting: { tlsVersionMapping: { [op.key]: op.version } } }
    case 'setProxyRule':
      return { intercepts: { [op.host]: { [op.path]: op.patch } } }
    case 'addNat64':
      return { dns: { nat64: { domains: [...op.domains] } } }
    case 'setCloudflareRoute':
      return { cloudflareRoute: { ...op.patch } }
    default:
      throw new Error(`unknown evolve op: ${op.type}`)
  }
}

export function opsToDiff (ops) {
  let diff = {}
  for (const op of ops || []) {
    diff = deepMerge(diff, opToDiff(op))
  }
  return diff
}

const RISK_ORDER = { none: 0, modifies: 1, destructive: 2, bypass: 3 }

export function maxRisk (...risks) {
  let result = 'none'
  for (const risk of risks) {
    if ((RISK_ORDER[risk] || 0) > (RISK_ORDER[result] || 0)) {
      result = risk
    }
  }
  return result
}
