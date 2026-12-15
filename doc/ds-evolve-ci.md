# ds-evolve 构建产物与 CI 集成

Evolve 引擎是独立闭源程序，代码在私有仓库 `Blue-Frontier/ds-evolve`，**不提交进 dev-sidecar 仓库**。

## 发布 ds-evolve 版本

1. 在 `Blue-Frontier/ds-evolve` 推送版本 tag（如 `v0.1.1`）。`Build single executables` 工作流会构建五个平台产物，并由 `release` job 发布 GitHub Release，资产名为：
   - `ds-evolve-windows-x64.exe`
   - `ds-evolve-linux-x64`
   - `ds-evolve-linux-arm64`
   - `ds-evolve-darwin-arm64`
   - `ds-evolve-darwin-x64`
   - `SHA256SUMS.txt`
2. CI 下载产物时会读取该 Release 的 `SHA256SUMS.txt` 校验文件，并通过 `--inject` 把五个平台的哈希写入工作区的 `packages/gui/src/bridge/evolve/verify.js`（不提交回仓库），随后 Vite 构建把注入后的哈希打进 GUI。仓库里提交的 `EXPECTED_SHA256` 作为本地无 token 开发的基线，发版时不再需要手工逐个更新哈希。
3. 如需在 dev-sidecar CI 构建新版本，在仓库 Settings → Secrets and variables → Actions 配置：
   - Secret `DS_EVOLVE_TOKEN`：能读取 `Blue-Frontier/ds-evolve` Release 的 GitHub Token（fine-grained PAT，对该仓库授予 Contents: Read）。
   - Variable `DS_EVOLVE_RELEASE_TAG`（可选）：要打包的 ds-evolve Release tag，默认 `v0.1.0`。

## dev-sidecar CI 如何取文件

`test-and-upload.yml` 和 `build-and-release.yml` 在打包 GUI 前执行：

```bash
node packages/gui/scripts/download-evolve.mjs --tag "$DS_EVOLVE_RELEASE_TAG" --platforms win32 --out packages/gui/evolve
```

脚本从 ds-evolve Release 下载 `SHA256SUMS.txt` 对应平台的二进制，逐个与哈希比对，不匹配直接失败；通过后放到 `packages/gui/evolve/<platform>-<arch>/`（该目录已在 `.gitignore` 中），并用 Release 的 `SHA256SUMS.txt` 注入 `verify.js` 的 `EXPECTED_SHA256`（`--inject`，只改 CI 工作区）。打包时 `packages/gui/pkg/after-pack.cjs` 会把当前目标平台/架构的文件复制到安装包资源的 `resources/evolve/`，GUI 启动时即可找到并校验。

fork 或未配置 `DS_EVOLVE_TOKEN` 的 PR 会跳过下载并输出 warning，产物不包含 Evolve 功能。

## 本地打包带 Evolve 的 GUI

```powershell
$env:DS_EVOLVE_TOKEN = "能读取 ds-evolve Release 的 token"
cd packages/gui
pnpm run download:evolve -- --tag v0.1.0 --platforms win32
pnpm run electron:build
```

当前机器是哪个平台用哪个 `--platforms`（`win32` / `linux` / `darwin`）。下载的文件仅留在本地，不会进入 Git。
