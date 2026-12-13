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
  phase: 'transport',      // transport：和现有配置并列测试；overlay：叠加在最優 transport 上
  risk: 'modifies',        // none | modifies | destructive | bypass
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
