// Evolve provider 契约 v1。
//
// 一个 provider 提供一组优化方法；每个方法提供候选 variants。
// Evolve 只认识 variants 返回的声明式 ops，不关心方法来自内置还是插件。
export const CONTRACT_VERSION = 1

// 两个方法是否互斥：显式 conflicts、通配 *，或落在同一个 slot。
export function isConflicting (a, b) {
  if (!a || !b) {
    return false
  }
  const aConflicts = a.conflicts || []
  const bConflicts = b.conflicts || []
  if (aConflicts.includes('*') || bConflicts.includes('*')) {
    return true
  }
  if (a.id && bConflicts.includes(a.id)) {
    return true
  }
  if (b.id && aConflicts.includes(b.id)) {
    return true
  }
  return !!(a.slot && b.slot && a.slot === b.slot)
}

export function sortByPriority (methods) {
  return [...methods].sort((a, b) => (b.priority || 0) - (a.priority || 0))
}

export function collectMethods (providers) {
  const methods = []
  const providerInfo = []
  const warnings = []
  const seen = new Set()

  for (const provider of providers || []) {
    if (!provider || typeof provider !== 'object') {
      continue
    }
    const id = provider.id || 'unknown'
    const version = Number(provider.version) || CONTRACT_VERSION
    if (version !== CONTRACT_VERSION) {
      warnings.push(`跳过 provider ${id}: 契约版本 ${version} 不支持`)
      continue
    }
    let list
    try {
      list = typeof provider.methods === 'function' ? provider.methods() : provider.methods
    } catch (e) {
      warnings.push(`provider ${id} 的 methods() 执行失败: ${e.message}`)
      continue
    }
    if (!Array.isArray(list)) {
      warnings.push(`provider ${id} 的 methods 不是数组`)
      continue
    }
    let count = 0
    for (const method of list) {
      if (!method || !method.id || !method.title || (method.phase !== 'transport' && method.phase !== 'overlay') || typeof method.variants !== 'function') {
        warnings.push(`provider ${id}: 跳过无效方法 ${method && method.id}`)
        continue
      }
      if (seen.has(method.id)) {
        warnings.push(`跳过重复方法 id: ${method.id}`)
        continue
      }
      seen.add(method.id)
      methods.push({
        ...method,
        conflicts: Array.isArray(method.conflicts) ? method.conflicts : [],
        priority: Number(method.priority) || 0,
        slot: method.slot || null,
        provider: id,
        providerTitle: provider.title || id,
      })
      count++
    }
    providerInfo.push({ id, title: provider.title || id, version, count })
  }

  return { methods, providers: providerInfo, warnings }
}
