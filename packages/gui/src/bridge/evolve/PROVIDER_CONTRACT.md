# Evolve provider 契约 v1

Evolve 通过 provider 发现优化手段。内置方法是一个 provider；插件也可以通过同一个契约贡献方法，不需要 import Evolve，也不需要修改 Evolve 引擎。

## Provider

```js
{
  id: 'plugin:xget',       // 全局唯一，插件用 plugin:<key>
  title: 'xget',           // 展示名
  version: 1,              // 契约版本
  methods: () => Method[], // 每次运行 Evolve 时调用
}
```

## Method

```js
{
  id: 'xget-release',      // 全局唯一
  title: 'Xget Release 镜像',
  phase: 'transport',      // transport：和现有配置并列测试；overlay：叠加在最优 transport 上
  risk: 'modifies',        // none | modifies | destructive | bypass
  slot: 'intercept.proxy', // 可选：同一个 slot 内的手段互斥
  conflicts: ['presetIp'], // 可选：显式互斥的方法 id，'*' 表示与所有方法互斥
  priority: 80,            // 可选：互斥手段在测量差 <= 5ms 时，数值大的胜出
  variants (base, ctx, best) {
    return Variant[]
  },
}
```

- `base` 是当前 running.json 的配置。
- `ctx` 包含：`domain`、`url`、`hostKey`、`presetKey`、`mappingKey`、`echHas`、`echWithout`、`echWith`、`echPreSetWith`、`presetMap`、`maxIp`。
- `best` 只在 `phase: 'overlay'` 时传入，是最佳 transport 的测试结果。
- `variants` 可以是 async。

## Variant

```js
{
  id: 'xget-release',
  name: 'xget release',
  ops: Action[],            // 必填，声明式变更
  diff: {},                // 可选；不填则由 ops 自动推导
  warning: '需要复核...',   // 可选
  risk: 'destructive',     // 可选，覆盖 method 的 risk
  echOn: false,            // 可选，供 overlay 判断
  direct: false,           // 可选，true 表示不走代理的直连测试
}
```

## 互斥与优先级

- `conflicts` 是双向的：A 写了 B，和 B 写了 A 等价。
- `conflicts: ['*']` 表示不能与任何其它方法组合，典型是直连/白名单。
- 同一个 `slot` 默认互斥，用于表达“同一类配置只能选一个”，例如 `dns.presetIp`、`route.cloudflare`。
- transport 方法之间是备选关系，Evolve 分别测试；overlay 方法只叠加到最佳 transport 上。
- overlay 叠加前会检查与最佳 transport 的互斥关系，冲突时跳过并记录日志。
- 多个 overlay 按 `priority` 从高到低处理；高优先级先应用，冲突的低优先级被跳过。
- 排名先看成功率和样本数，再看 TTFB；两个互斥候选的 TTFB 差在 5ms 以内时，用 `priority` 决定，保证结果确定。
- `priority` 不替代测量：性能差超过噪声范围时仍然以实测为准。

内置方法的当前关系：

| 方法 | slot | conflicts | priority |
| --- | --- | --- | --- |
| bypass | bypass | * | 0 |
| ech | dns.ech | sni, dns | 90 |
| cloudflare | route.cloudflare | presetIp | 80 |
| nat64 | dns.nat64 | sni, presetIp, dns | 70 |
| dns | dns.provider | ech, presetIp | 60 |
| proxy | intercept.proxy |  | 50 |
| presetIp | dns.presetIp | cloudflare, nat64 | 40 |
| sni | intercept.sni | ech, nat64 | 30 |
| family | dns.family |  | 10 |
| tls | setting.tls |  | 10 |
| baseline | baseline |  | 0 |

## 组合求解器

Evolve 的搜索分两步：

1. **单方法筛选**：每个 method 的所有 variants 都实际测试，按成功率、样本数和 TTFB 选出每个方法的最佳结果。
2. **贪心组合**：从最佳单项出发，按 `priority` 从高到低逐个尝试叠加兼容方法。每次叠加都实际启动代理测试，只有排名变好才保留；冲突的方法直接跳过。
3. **ablation 局部搜索**：逐个去掉已选方法实测，变好就保留；移除后重新尝试添加因释放而兼容的方法。最多两轮，避免组合在贪心阶段误选或误加。

组合规则：

- 组合前检查 `conflicts` 和 `slot`，不兼容就不测。
- 组合的 ops 按方法 `priority` 从低到高应用，高优先级最后覆盖。
- 组合的 `risk` 取各方法最大值，warning 合并。
- 输出 JSON 的 `_evolve.methods` 列出最终配置由哪些方法组成。
- 这是贪心 + ablation 局部最优，不是全量组合搜索。每个组合都有实测依据，避免指数级启动代理。
- 再往上是 beam search 或带预算的分支定界；直接对实测 TTFB 做 DP 不可行，因为收益不可加、测量有噪声。

## Action 词汇（v1）

方法只能使用当前 Evolve 的 action 类型；新 action 需要 Evolve 引擎支持。

| type | 作用 |
| --- | --- |
| `setIntercept` | 合并 `intercepts[host][path]` 的 action |
| `removeInterceptKey` | 删除 `intercepts[host][path]` |
| `setEchDomains` | 替换 `dns.ech.domains` |
| `setEchPreSetDomains` | 替换 `dns.ech.preSetIpDomains` |
| `removePreset` | 删除 `preSetIpList[key]` |
| `setPreset` | 合并/删除 `preSetIpList[key]` 的 IP 表（值为 null 删除） |
| `setDnsMapping` | 设置 `dns.mapping[key]` |
| `setFamily` | 设置 `dns.familyMapping[key]` |
| `setWhiteList` | 设置 `whiteList[host]` |
| `setSetting` | 设置 `setting[key]` |
| `setProxyRule` | 合并 `intercepts[host][path]` 的 proxy 规则，null 删除字段 |
| `addNat64` | 设置 `dns.nat64.domains` |
| `setCloudflareRoute` | 合并 `cloudflareRoute` 配置 |

## 插件如何贡献

core 插件返回的 API 对象增加可选方法：

```js
getEvolveMethods () {
  return {
    version: 1,
    methods: [ /* Method[] */ ],
  }
}
```

- 插件未启用或没有可测方法时返回 `{ version: 1, methods: [] }`。
- Evolve 每次运行会遍历 `DevSidecar.api.plugin`，发现带 `getEvolveMethods()` 的插件。
- 插件方法通过闭包读取自己的配置；Evolve 只传 `base/ctx/best`。
- 方法 id 全局唯一；重复的方法会被跳过并在运行日志里告警。
- 未知 action 会让该候选测试失败，不会影响其它候选。

## 例子

```js
// core 插件 API 内
getEvolveMethods () {
  const config = context.config.get()
  const xget = config.plugin && config.plugin.xget
  if (!xget || xget.enabled !== true || !xget.setting || !xget.setting.instanceUrl) {
    return { version: 1, methods: [] }
  }
  const instance = xget.setting.instanceUrl.replace(/\/+$/, '')
  return {
    version: 1,
    methods: [{
      id: 'xget-release',
      title: 'Xget Release 镜像',
      phase: 'transport',
      risk: 'modifies',
      variants (base, ctx) {
        if (!ctx.url.includes('/releases/download/')) return []
        return [{
          id: 'xget-release',
          name: 'Xget Release',
          ops: [{
            type: 'setProxyRule',
            host: ctx.hostKey,
            path: '.*',
            patch: { proxy: `${instance}/gh\${p[0]}` },
          }],
          warning: '会替换该 URL 的 proxy 目标；其它路径需要复核。',
        }]
      },
    }],
  }
}
```

## 与 ds-next

契约、方法描述、risk 模型、页面、soak/排序逻辑都与具体内核无关。真正绑内核的是：

- `Action` 到 ds-next 配置的 adapter；
- 测试代理的启动/测速方式。

迁移 ds-next 时替换这两层，provider 契约和方法实现可以继续使用。
