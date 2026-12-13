// Evolve provider 契约 v1。
//
// 一个 provider 提供一组优化方法；每个方法提供候选 variants。
// Evolve 只认识 variants 返回的声明式 ops，不关心方法来自内置还是插件。
export const CONTRACT_VERSION = 1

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
        provider: id,
        providerTitle: provider.title || id,
      })
      count++
    }
    providerInfo.push({ id, title: provider.title || id, version, count })
  }

  return { methods, providers: providerInfo, warnings }
}
