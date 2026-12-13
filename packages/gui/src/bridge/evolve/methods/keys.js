// 域名键匹配工具，供各优化方法共享。
// 与 mitmproxy 的 domainRegexply / matchHostname 保持兼容：
// - 精确域名、*.domain、*domain
// - 以 ^ 开头的正则
// - 含 * 的 glob（转成正则时先转义反斜杠）

export function keyMatches (key, host) {
  if (key === host) {
    return true
  }
  if (key === `*.${host}` || key === `*${host}`) {
    return true
  }
  let re = null
  if (key.startsWith('^')) {
    re = key
  } else if (key.includes('*')) {
    const escaped = key
      .replace(/\\/g, '\\\\')
      .replace(/\./g, '\\.')
      .replace(/\*/g, '.*')
    re = `^${escaped}$`
  } else {
    return false
  }
  try {
    return new RegExp(re).test(host)
  } catch {
    return false
  }
}

export function findMapKey (map, host) {
  for (const key of Object.keys(map || {})) {
    if (keyMatches(key, host)) {
      return key
    }
  }
  return null
}

export function findPathKey (rules, url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const p = parsed.pathname + parsed.search
  for (const key of Object.keys(rules || {})) {
    try {
      if (new RegExp(key).test(p)) {
        return key
      }
    } catch {
      // ignore
    }
  }
  return null
}

export function hasDomainInList (list, host) {
  return (list || []).some(item => keyMatches(item, host))
}

export function withoutDomain (list, host) {
  return (list || []).filter(item => !keyMatches(item, host))
}
