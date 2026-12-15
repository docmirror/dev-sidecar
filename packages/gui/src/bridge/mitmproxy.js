import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import server from '@blue-frontier/mitmproxy'
import jsonApi from '@blue-frontier/mitmproxy/src/json.js'
import log from '@blue-frontier/mitmproxy/src/utils/util.log.server.js' // 当前脚本是在 server 的进程中执行的，所以使用 mitmproxy 中的logger

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const configPath = process.argv[2]
const configJson = fs.readFileSync(configPath)
log.info('读取 running.json by gui bridge 成功:', configPath)
let config
try {
  config = jsonApi.parse(configJson.toString())
} catch (e) {
  log.error(`running.json 文件内容格式不正确，文件路径：${configPath}，文件内容: ${configJson.toString()}, error:`, e)
  config = {}
}
// const scriptDir = '../extra/scripts/'
// config.setting.script.defaultDir = path.join(__dirname, scriptDir)
// const pacFilePath = '../extra/pac/pac.txt'
// config.plugin.overwall.pac.customPacFilePath = path.join(__dirname, pacFilePath)
// extra/ 在打包后位于 resources/extra（extraResources，asar 外），根目录即 extra/ 的上一级。
// server 子进程（fork）继承 GUI 主进程在 bridge/api/backend.js 里解析好的 DS_EXTRA_PATH
// （app.isPackaged ? resourcesPath/extra : appPath/extra）。开发模式该 env 未设时回退到
// gui 包根：本文件构建时会被复制到 out/main/bridge/，所以 __dirname 三级向上才是包根；
// 直接从 src/bridge/ 运行时两级向上。用 extra/ 是否存在选择，兼容两种位置。
const extraPath = process.env.DS_EXTRA_PATH
const devRootCandidates = [path.join(__dirname, '../../..'), path.join(__dirname, '../..')]
const devRoot = devRootCandidates.find(candidate => fs.existsSync(path.join(candidate, 'extra')))
config.setting.rootDir = extraPath
  ? path.dirname(extraPath)
  : (devRoot || devRootCandidates[0])
log.info(`start mitmproxy by gui bridge, configPath: ${configPath}`)
server.start(config)
