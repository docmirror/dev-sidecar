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
- 排名先看成功率，再严格按 TTFB；容差只在成对判断时使用，见下文「假阳性防线」。
- `priority` 不替代测量：性能差超过噪声范围时仍然以实测为准。

内置方法的当前关系：

| 方法 | slot | conflicts | priority |
| --- | --- | --- | --- |
| verify | intercept.verify |  | 95 |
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

## 搜索流程

Evolve 的搜索分四步，每个阶段都由实测数据支撑：

1. **单方法筛选（transport）**：每个 method 的所有 variants 都实际测试。排序时先给每个方法取一个代表、再补齐其余变体，因此覆盖全部手段只需前十几个候选；代表全失败说明目标不可达，立即停止。
2. **overlay 叠加**：把最佳 transport 与每个兼容的 overlay 方法组合实测。实测中这是唯一产生真实收益的组合来源（google：tls 647ms → tls+presetIp 458ms）。
3. **ablation 局部搜索**：逐个去掉已选方法实测，去掉后不变慢就保留；移除后重新尝试添加因释放而兼容的方法。最多两轮。
4. **soak 稳定性复核**：只复核冠军；第二名的 TTFB 落在噪声内时一起复核，保证比较双方样本数对等。

排名规则：

- 先比成功率（good/samples），再严格按 TTFB 排序。
- 比较器必须可传递：容差只在「要不要换配置」时成对使用，不能进排序。带容差的比较不满足传递性，`Array.sort` 会给出任意顺序（实测过一次 251ms 输给 275ms）。
- 重复测量漂移 30ms 级是常态（github 的同一配置被测出 129/94/107ms），差异在 `max(15ms, 5%)` 以内视为相同。
- 与当前配置（baseline）差距在噪声内 → 不做改动，直接保留现有配置。
- 采样数只影响可信度，不参与排序；否则被 soak 的候选会因样本更多而自动夺冠。

已经按实测裁掉的部分：

- 逐项贪心叠加：6 个域名 0 收益、216 秒纯耗时，已删除。
- 失败路径的重复采样：预热失败直接结束，首个采样失败即止损。
- 连接超时 8s → 4s、整体超时 15s → 10s，失败候选从 55 秒降到 5 秒级。

## ECH 候选的真实性校验

「把域名加进 `dns.ech.domains`」不等于「这个域名真的用了 ECH」。代理只有在完成 ECH 握手时才写日志
`[ECH] 上游TLS已使用ECH: <域名>:443`，Evolve 会捕获这个标记：

- 有标记：候选按 ECH 方案参与排名。
- 没有标记且日志可读：标记为「未协商 ECH」，从排名、overlay、ablation、soak 中全部排除，
  避免推荐一条实际只走普通 TLS 的 `dns.ech.domains` 条目。
- 读不到日志：保持 unknown，不排除，避免误杀真正支持 ECH 的域名。

实测案例：`github.com` 的 HTTPS RR 里没有 `ech=` 参数，代理也从未协商成功，但它的 120ms 结果被错误归因到 ECH。真实原因是去掉 fake SNI 后直连预设 IP `20.205.243.166`。

## 并发与超时

- transport 阶段默认 3 路并发（`concurrency`）。overlay / ablation / soak 必须串行，它们依赖前面阶段的结果。
- 并发会分摊带宽，TTFB 抖动变大，排名因此使用 `max(15ms, 5%)` 的噪声门槛，soak 复核仍串行。
- 单候选超时：连接 4 秒、整体 10 秒；预热失败或首个采样失败即止损。
- 每种手段先跑一个代表，代表全部失败就停止（目标基本不可达）。

组合规则：

- 组合前检查 `conflicts` 和 `slot`，不兼容就不测。
- 组合的 ops 按方法 `priority` 从低到高应用，高优先级最后覆盖。
- 组合的 `risk` 取各方法最大值，warning 合并。
- 输出 JSON 的 `_evolve.methods` 列出最终配置由哪些方法组成。
- 这是 overlay + ablation 局部最优，不是全量组合搜索。每个组合都有实测依据，避免指数级启动代理。
- 再往上是 beam search 或带预算的分支定界；直接对实测 TTFB 做 DP 不可行，因为收益不可加、测量有噪声。

## 假阳性防线

每个候选都要过五道检查，任何一道不通过都不参与排名和推荐：

| 检查 | 抓什么 | 做法 |
|---|---|---|
| 机制是否真的生效 | ECH 候选其实没协商 ECH | 抓代理日志的 `已使用ECH: <域名>:443`，没有就标记排除 |
| 响应内容是否可比 | 阻断页、错误页、别的站点、302 与 200 混比 | `curl -L` 跟随重定向，比较最终 URL 与响应体积（差 8% 以上视为不同内容）。不用字节级哈希：不同边缘节点返回的同类页面只差几百字节，会把正常候选全部误杀 |
| 配置是否真改了什么 | 已经是 IPv4 又「固定 IPv4」这类空转 | 应用 ops 后与当前配置逐字节比较，相同就跳过测量 |
| 收益是否来自前置动作 | dns/sni/cloudflare/nat64 顺手关闭了 ECH 或删了预设 IP | 单独测一遍「只做前置动作」的对照配置，方法没有明显优势就算作对照的收益 |
| 证书校验是否被放弃 | 现有规则里的 `unVerifySsl` 豁免 | SNI 变体不再使用 `unVerifySsl`，证书统一按 `verifyHost` 校验；`verify` 候选尝试去掉豁免，性能相同时也优先采纳 |

另外两条排序层面的保证：

- 排序不能用带容差的比较器（不满足传递性），容差只在「要不要换配置」时成对使用。
- 与当前配置差距在噪声内时不改配置。

## 方法的前置条件（不满足就不生成候选）

- `tls`：只有 baseline 在 TLS 版本协商上失败（errorKind = tls）时才追加测试 TLS 1.2；1.3 正常时放宽版本限制没有意义。回退按域名写入 `setting.tlsVersionMapping`，不改全局 `allowTls12`。
- `family IPv4`：域名必须有 AAAA 记录，否则本来就是 IPv4。
- `nat64`：本机必须存在全局 IPv6 地址，且配置里已启用 NAT64 前缀。
- `verify`：当前生效规则里存在 `unVerifySsl` / `ssl:false` 时生成，验证去掉豁免后是否仍能访问。

## 仍存在的局限（已知、不阻挡使用）

- 每个域名只测根 URL，路径级差异（镜像、API）不在覆盖范围内。
- `-r 1MB` 截断响应体，两个不同的大页面可能体积相近，内容判据分不出来。
- 不同 CDN 边缘可能返回体积相近但内容不同的页面，检测不到。
- 弱网加并发时，一批候选可能同时超时，结论会偏向 baseline。
- 前置条件只覆盖内置的 tls / family / nat64；插件方法需要自己声明同类门槛。
- `verify` 候选只针对当前 URL 命中的那条规则，同域名下其它路径的豁免不会被一并检查。
- 目标不可达时无法判断证书豁免是否必要，会保持原样。

## 传输策略竞速（race）

线路竞速属于运行时行为，不是静态配置：方法只写 `server.setting.transportRace`，由内核在 Agent 层并发尝试策略。

- 桌面内核（ds-core `af87907` 起）只竞速 `direct` + `sni`；ECH 域名仍走现有「ECH 优先，失败回退」路径，`ech` 策略名会被接受但不参与竞速。
- 移动端 Go 内核（`e7d740e` 起）竞速 `direct` / `sni` / `ech` 三者；两边配置形状一致。
- 默认关闭；旧内核会忽略该字段，候选测出来是空转。因此方法只在包含新内核的版本里提供。
- 评估时对比固定策略与竞速两组结果（Evolve 会同时测 baseline 和 race 候选）。

| 方法 | slot | conflicts | priority |
| --- | --- | --- | --- |
| race | setting.transportRace |  | 85 |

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
