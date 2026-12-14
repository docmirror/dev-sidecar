# Evolve 后端

Evolve 用“方法注册表 + 声明式 ops”管理所有优化手段。新增一个优化项只需要加一个方法模块，不需要改引擎、页面或输出逻辑。

## 组合求解器

单方法筛选后，Evolve 会从最佳单项出发，按优先级贪心叠加兼容方法，再用 ablation 逐个移除复核，并对每个组合实际测速。完整规则见 [PROVIDER_CONTRACT.md](./PROVIDER_CONTRACT.md)。

## Provider 契约

内置方法是一个 provider；插件可以通过 `getEvolveMethods()` 贡献方法，不需要 import Evolve。完整契约见 [PROVIDER_CONTRACT.md](./PROVIDER_CONTRACT.md)。

## 结构

```
methods/
  keys.js       域名键/路径匹配
  ops.js        统一 applyOps / opsToDiff
  index.js      方法注册表
  baseline.js   当前配置
  bypass.js     直连 / 白名单
  sni.js        SNI 改写
  ech.js        ECH 开关
  dns.js        DNS 提供者
  tls.js        TLS 版本
  family.js     IPv4 / IPv6
  nat64.js      NAT64
  proxy.js      proxy / 镜像规则
  cloudflare.js Cloudflare 路由重定向
  presetIp.js   预设 IP（overlay）
backend.js      注册表展开、启动测试代理、测速、soak、排序、输出
```

## Cloudflare 路由

`cloudflare.js` 测试 `server.cloudflareRoute`：

- 关闭路由；
- 当前 `preferredEndpoint`（包括 `auto`）；
- 一组 CF anycast IP / CNAME；
- 强制 `mode: whitelist` 并把目标域名加入 `domains`。

路由只对解析到 Cloudflare IP 的域名生效，预设 IP 优先级更高，不会被重写。

`preferredEndpoint: "auto"` 由内核探测一组 CF anycast IP 的 `/cdn-cgi/trace` colo，按 `autoColos` 过滤后选择延迟最低的；`autoRefreshHours` 控制刷新间隔。没有匹配 colo 时回退到全部候选。首次探测需要几秒。

## 方法描述

每个模块导出一个描述对象：

```js
export default {
  id: 'sni',
  title: 'SNI 改写',
  phase: 'transport', // transport | overlay
  risk: 'destructive', // none | modifies | destructive | bypass
  variants (base, ctx, best) {
    return [{
      id: 'sni-baidu.com',
      name: 'sni-baidu.com',
      ops: [
        { type: 'setEchDomains', domains: [] },
        { type: 'setIntercept', host: ctx.hostKey, path: '.*', action: { sni: 'baidu.com' } },
      ],
      warning: '会关闭 ECH 并覆盖 SNI，其它路径需要复核。',
      echOn: false,
    }]
  },
}
```

- `transport` 方法和现有配置并列测试；`overlay` 方法叠加在最佳 transport 上（例如预设 IP）。
- `ops` 是唯一允许的配置变更方式。引擎用 `applyOps` 改测试配置，用 `opsToDiff` 生成输出 diff。
- `risk` 决定输出里的 `_evolve` 警告和页面“需复核”标记：
  - `none`：不改变现有能力；
  - `modifies`：覆盖现有规则；
  - `destructive`：删除现有能力；
  - `bypass`：绕过 MITM（直连/白名单）。

## 新增一个优化方法

1. 在 `methods/` 下新建一个模块，返回 `{ id, title, phase, risk, variants }`。
2. 在 `methods/index.js` 的 `methods` 数组里注册。
3. 如果现有 ops 类型不够，在 `ops.js` 的 `applyOps` 和 `opToDiff` 各加一个分支。

页面和 `backend.js` 不需要改。页面通过 `listMethods()` 自动展示覆盖的手段。

## 测试

- `methods/` 和 `ops.js` 是纯 ESM，不依赖 Electron，可以直接用 Node 跑注册表测试：
  - 枚举每个方法的 `variants`；
  - 对每个 variant 执行 `applyOps` 和 `opsToDiff`；
  - 检查没有未知 op 或空 diff。
- 端到端验证在 GUI 的“应用 → Evolve 优化”页面进行。
