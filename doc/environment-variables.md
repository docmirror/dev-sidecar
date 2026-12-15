# dev-sidecar 环境变量清单

整理时间：2026-12-15。来源：`packages/gui/src`、`packages/gui/scripts`、`_script/`、`vendor/ds-core/core/src`、`vendor/ds-core/mitmproxy/src`（忽略测试代码与 node_modules）。

重新扫描命令：

```bash
rg -o --no-filename "process\.env\.[A-Za-z0-9_]+" packages/gui/src packages/gui/scripts _script vendor/ds-core/core/src vendor/ds-core/mitmproxy/src --glob "!**/node_modules/**" | sort -u
```

## 1. 运行时读取（GUI 主进程 / core / mitmproxy）

| 变量 | 读取方 | 默认 / 取值 | 说明 |
|---|---|---|---|
| `HOME` / `USERPROFILE` | core、mitmproxy、gui | 系统值 | 解析用户主目录（`~/.dev-sidecar`、CA、日志等） |
| `APPDATA` / `LOCALAPPDATA` / `TEMP` / `TMP` | gui、`_script/dev.js` | 系统值 | Windows 缓存与临时目录（如 `electron-dev.mjs` 的 Electron 缓存副本） |
| `NODE_ENV` | gui、core、mitmproxy | 非 `production` 即开发模式 | 开发模式：日志级别为 debug、开发入口分支等 |
| `DS_EXTRA_PATH` | gui 主进程写入 | 打包：`resources/extra`；开发：`packages/gui/extra` | GUI 启动时设置，mitmproxy 子进程沿用；决定 `setting.rootDir`（脚本、证书、extra 资源） |
| `DEV_SIDECAR_LOG_DISABLED` | core logger、gui `util.log-env.js` | `'true'` 禁用 | 完全静默：不输出控制台、不写文件日志。用户配置 `app.logDisabled=true` 时由 `util.log-env` 自动置位 |
| `DEV_SIDECAR_LOG_TO_CONSOLE` | core logger、`util.log-or-console.js` | `'false'` 关闭控制台 | 只写文件日志。CLI 守护进程自动设置；调试/采集脚本可设 `false` 获得纯文本输出 |
| `DEV_SIDECAR_LOG_DETAIL` | core `util.redact.js`、gui `util.log-env.js` | `'true'` 记录细节 | 详情日志（不做脱敏）。用户配置 `app.logDetail=true` 时自动置位 |
| `DEV_SIDECAR_DISPLAY_VERSION` | gui `bridge/api/backend.js` | 无 | 覆盖关于页/ API 返回的版本号（本地构建注入） |
| `DS_SECRET_PASSWORD` | core `util.secret-store.js` | 无（回退 `~/.dev-sidecar/.secret-pass`） | SecretStore 文件回退加密的主口令，优先级高于 `.secret-pass` |
| `DS_CA_KEY_PEM` | core / mitmproxy（`util.ca-store.js`、`createFakeServerCenter.js`） | 无 | CA 私钥 PEM，由 core 通过环境变量传给 mitmproxy 子进程，不落盘 |
| `NODE_TLS_REJECT_UNAUTHORIZED` | mitmproxy `src/index.js` | 由 `setting.NODE_TLS_REJECT_UNAUTHORIZED` 决定（默认 `true` → `'1'`） | 为 `'0'` 时关闭 Node 的 TLS 证书校验（代理上游/外部请求会受影响） |
| `WEBPACK_DEV_SERVER_URL` | gui `background.js` | 无 | 开发模式加载的 Vue dev server 地址 |
| `BASE_URL` | gui `setup-ca.vue` | `'./'` | 前端静态资源基础路径 |
| `SHELL` / `XDG_RUNTIME_DIR` | core `set-system-proxy`、`set-system-env` | 系统值 | Linux 下识别 shell 类型与 systemd 用户会话 |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`（含小写） | core/mitmproxy | 系统/用户设置 | 子进程/外部请求可能继承；mitmproxy 启动时删除 `HTTPS_PROXY`、`https_proxy` 防代理回环；系统代理插件会写入 shell 配置 |
| `ELECTRON_RUN_AS_NODE` | `_script/dev.js` | — | 开发脚本中显式删除，避免 Electron 以 Node 模式运行 |
| `ELECTRON_NODE_INTEGRATION` | gui `background.js` | — | 仅出现在注释中（`nodeIntegration: true` 说明），未实际读取 |
| `VUE_APP_PUBLISH_URL` | gui `bridge/update/backend.js` | — | 仅注释保留（本地发布地址），未生效 |
| `NODE_USE_ENV_PROXY` | Node 24 内建（DS 代码在注释中规避） | 未设置 | 为 1 时 Node 请求会用 `HTTP(S)_PROXY`；core `config-api` 显式指定 agent 避免被带进本地代理 |

## 2. 开发脚本（`_script/`）

| 变量 | 用途 | 说明 |
|---|---|---|
| `DEV_SIDECAR_ELECTRON_BIN` | `electron-dev.mjs` | 指定 Electron 可执行文件路径，跳过默认解析 |
| `DEV_SIDECAR_ELECTRON_ARGS` | `electron-dev.mjs`、`dev.js` | 追加 Electron 启动参数（空格分隔），如 `--no-sandbox` |
| `DEV_SIDECAR_ELECTRON_ARGS_EXTRA` | `dev.js` | 再追加一段 Electron 参数（合并进 `DEV_SIDECAR_ELECTRON_ARGS`） |
| `DEV_SIDECAR_SANDBOX_HOME` | `dev.js` | 在 DSH 沙箱里指定替代的 HOME；设置后重写 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP` |
| `DSH_SHELL` | `dev.js` | 值为 `1` 时启用 DSH 沙箱兼容适配（仅当检测到 `DSH_SHELL=1` 或 `DEV_SIDECAR_SANDBOX_HOME`） |
| `DEV_SIDECAR_NO_SANDBOX_COMPAT` | `dev.js` | `1` 时关闭沙箱兼容适配 |
| `CI` | `packages/gui/package.json` postinstall | CI 环境下跳过 `electron-builder install-app-deps` |

## 3. 由 dev-sidecar 写入/清理的系统环境（系统代理插件）

这些不是 DS 读取的配置，而是「开启系统代理」时写到用户环境/注册表、关闭时恢复的变量：

| 变量 | 取值 | 说明 |
|---|---|---|
| `HTTP_PROXY` / `HTTPS_PROXY` | `http://127.0.0.1:<proxyPort>` | 供 shell 与命令行工具使用；同时写入对应的大小写形式到 shell 配置 |
| `REQUESTS_CA_BUNDLE` | `<caBundlePath>` | Python requests/httpx 信任「系统根 + DS CA」合并包 |
| `SSL_CERT_FILE` | `<caBundlePath>` | OpenSSL 系程序信任合并包 |
| `CURL_CA_BUNDLE` | `<caBundlePath>` | curl 信任合并包 |
| `REQUEST_CA_BUNDLE` | 无 | 旧版本拼写错误，升级后主动清理，不再写入 |
| `NODE_EXTRA_CA_CERTS` | DS 根证书路径 | 由 node 插件在开启时写入（npm/node 信任 DS CA） |
| `NODE_TLS_REJECT_UNAUTHORIZED` | `'0'` | 由 node 插件在配置开启时写入（npm 关闭 TLS 校验） |

开启系统代理前会备份用户在注册表/环境中已有的同名值（`proxy-env-backup.json`），关闭时按备份恢复。

## 4. 相关仓库

| 仓库 / 程序 | 读取的环境变量 |
|---|---|
| Go 内核 `ds-core-go`（含移动端） | 无（`os.Getenv` / `os.LookupEnv` 未使用；配置来自 JSON5 与命令行参数） |
| Android 客户端 `ds-next-android` | 无（未使用 `System.getenv`） |
