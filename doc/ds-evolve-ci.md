# ds-evolve 字节码引擎与 CI 集成

Evolve 引擎是独立闭源程序，源码在私有仓库 `Blue-Frontier/ds-evolve` 中。安装包**不再携带引擎**：用户激活订阅后，GUI 通过激活服务下载 V8 字节码引擎包并校验目录树哈希，随后复用 dev-sidecar 的 Electron Node（`ELECTRON_RUN_AS_NODE=1`）运行，不单独内嵌 Node。

## 发布 ds-evolve 版本

1. 在 `Blue-Frontier/ds-evolve` 推送版本 tag（如 `v0.3.0`）。`Build engine bundles` 工作流用 esbuild 打包闭源引擎、用匹配版本的 Electron 编译 V8 字节码（`bytenode`），发布 GitHub Release：
   - `ds-evolve-engine-windows-x64.zip` 等五个平台引擎包
   - `SHA256SUMS.txt`（zip 哈希）
   - `ENGINE-TREE-SHA256.txt`（五个平台解压后的目录树哈希）
2. 在激活服务（`Blue-Frontier/ds-evolve-license`）配置：
   - Pages Secret `GITHUB_TOKEN`：能读取 `Blue-Frontier/ds-evolve` Release 的 GitHub Token；
   - 可选环境变量 `ENGINE_RELEASE_TAG`（默认 `v0.3.0`），决定 `/api/engine` 下载哪个 Release。
3. 在 `docmirror/dev-sidecar` 仓库配置 Secret `DS_EVOLVE_TOKEN`（同上读取 ds-evolve Release 的权限）和可选 Variable `DS_EVOLVE_RELEASE_TAG`（默认 `v0.3.0`）。CI 构建前只下载 `ENGINE-TREE-SHA256.txt`，通过 `scripts/sync-evolve-hashes.mjs` 把五个平台哈希注入工作区的 `verify.js`，再打进 GUI。

## 运行时流程

- 激活和状态查询由 GUI 主进程的 `bridge/evolve/license-client.js` 完成：激活接口 `POST https://evolve-activate.bestar.de5.net/api/license`，许可证保存在 `~/.dev-sidecar/evolve-license.json`。
- 激活成功或运行任务时，`bridge/evolve/runtime.js` 检查缓存目录 `~/.dev-sidecar/evolve-engine/<platform>-<arch>/`：
  - 目录存在且目录树哈希匹配 `verify.js` 的 `EXPECTED_SHA256` → 直接使用；
  - 否则用许可证 token 请求 `GET https://evolve-activate.bestar.de5.net/api/engine?platform=<platform>-<arch>`，下载引擎 zip，解压后校验目录树哈希，原子替换缓存目录；
  - 校验失败或未激活则拒绝运行。
- `bridge/evolve/backend.js` 用 `spawn(process.execPath, [engineDir/bin/evolve.cjs, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })` 启动字节码引擎；闭源引擎字节码内仍会再次校验许可证。

本地开发可以用 `DS_EVOLVE_DIR` 指向一个手动解压并通过 `verifyEngine()` 校验的引擎目录；`DS_EVOLVE_LICENSE_ENDPOINT` / `DS_EVOLVE_ENGINE_ENDPOINT` 可覆盖服务地址（许可证签名和引擎目录树哈希仍按内置基准校验）。
