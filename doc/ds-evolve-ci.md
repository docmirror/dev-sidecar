# ds-evolve 引擎包与 CI 集成

Evolve 引擎是独立闭源代码，在私有仓库 `Blue-Frontier/ds-evolve` 中；dev-sidecar 只负责桥接和页面。引擎**不内嵌 Node**，运行时由 dev-sidecar 的 Electron 以 `ELECTRON_RUN_AS_NODE=1` 启动，共用 GUI 自带的 Node 运行时。

## 发布 ds-evolve 版本

1. 在 `Blue-Frontier/ds-evolve` 推送版本 tag（如 `v0.2.0`）。`Build engine bundles` 工作流会构建五个平台的引擎 zip，并由 `release` job 发布 GitHub Release，资产名为：
   - `ds-evolve-engine-windows-x64.zip`
   - `ds-evolve-engine-linux-x64.zip`
   - `ds-evolve-engine-linux-arm64.zip`
   - `ds-evolve-engine-darwin-arm64.zip`
   - `ds-evolve-engine-darwin-x64.zip`
   - `SHA256SUMS.txt`（zip 文件哈希）
   - `ENGINE-TREE-SHA256.txt`（五个平台解压后的引擎目录树哈希）
2. CI 下载引擎时会同时取这两份校验文件，校验 zip 和解压后的目录树；`--inject` 会把 `ENGINE-TREE-SHA256.txt` 的五个目录树哈希写进工作区的 `packages/gui/src/bridge/evolve/verify.js`（不提交回仓库），随后构建把注入后的哈希打进 GUI。仓库里提交的 `EXPECTED_SHA256` 只作为本地无 token 开发的基线。
3. 在 `docmirror/dev-sidecar` 仓库 Settings → Secrets and variables → Actions 配置：
   - Secret `DS_EVOLVE_TOKEN`：能读取 `Blue-Frontier/ds-evolve` Release 的 GitHub Token（fine-grained PAT，对该仓库授予 Contents: Read）。
   - Variable `DS_EVOLVE_RELEASE_TAG`（可选）：要打包的 ds-evolve Release tag，默认当前约定的版本。

## dev-sidecar CI 如何取引擎

`test-and-upload.yml` 和 `build-and-release.yml` 在打包 GUI 前执行：

```bash
node packages/gui/scripts/download-evolve.mjs --tag "$DS_EVOLVE_RELEASE_TAG" --platforms win32 --out packages/gui/evolve --inject
```

脚本从 ds-evolve Release 下载对应平台的引擎 zip，校验 zip 哈希与解压后目录树哈希，不匹配立即失败；解压到 `packages/gui/evolve/<platform>-<arch>/`（该目录已在 `.gitignore` 中）。打包时 `packages/gui/pkg/after-pack.cjs` 会把整个引擎目录复制到安装包资源的 `resources/evolve/`。

fork 或未配置 `DS_EVOLVE_TOKEN` 的 PR 会跳过下载并输出 warning，产物不包含 Evolve 功能。

## GUI 运行时

`packages/gui/src/bridge/evolve/backend.js`：

- 查找引擎目录：环境变量 `DS_EVOLVE_DIR` → 打包后的 `resources/evolve/` → 开发目录 `packages/gui/evolve/<platform>-<arch>/`；
- 调用 `verify.js` 的 `verifyEngine()` 计算目录树 SHA-256，与写死的 `EXPECTED_SHA256` 比对；
- 用 `spawn(process.execPath, [engineDir/bin/evolve.mjs, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })` 启动引擎，Node 版本由 Electron 决定。

## 本地打包带 Evolve 的 GUI

```powershell
$env:DS_EVOLVE_TOKEN = "能读取 ds-evolve Release 的 token"
cd packages/gui
pnpm run download:evolve -- --tag v0.2.0 --platforms win32 --inject
pnpm run electron:build
```

当前机器是哪个平台用哪个 `--platforms`（`win32` / `linux` / `darwin`）。下载和注入的改动只在本地，不会提交进仓库。
