const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const archiver = require('archiver')
const pkg = require('../package.json')
const builderConfig = require('../electron-builder.config.cjs')

// electron-builder 的 context.arch 是数字枚举；这里自带映射，避免 require('builder-util')
// ——它不是本仓库的依赖，在 pnpm 12 的严格布局下解析不到，钩子会在打包时直接 MODULE_NOT_FOUND。
// 顺序必须与 builder-util 的 Arch 枚举一致：ia32=0, x64=1, armv7l=2, arm64=3, universal=4
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal']

/**
 * 删除 Electron 自带的语言包，只保留中文和英文
 * 可减少约 15-20MB
 */
function pruneLocales (resourcesDir, platform) {
  let localesDir
  if (platform === 'mac') {
    // macOS: Contents/Resources/locales/
    localesDir = path.join(resourcesDir, 'locales')
  } else {
    // Windows/Linux: resources/app.asar.unpacked 的 locales 可能在 framework 中
    // Electron 的 locales 通常在 app 同级目录
    localesDir = path.join(path.dirname(resourcesDir), 'locales')
  }

  if (!fs.existsSync(localesDir)) {
    // try alternative: inside resources
    localesDir = path.join(resourcesDir, 'locales')
    if (!fs.existsSync(localesDir)) {
      console.log('locales dir not found at:', localesDir)
      return
    }
  }

  const keep = new Set(['zh-CN.pak'])
  const files = fs.readdirSync(localesDir)
  let removed = 0
  let savedBytes = 0
  for (const file of files) {
    if (keep.has(file))
      continue
    const filePath = path.join(localesDir, file)
    const stat = fs.statSync(filePath)
    savedBytes += stat.size
    fs.unlinkSync(filePath)
    removed++
  }
  console.log(`Removed ${removed} unused locale files, saved ${(savedBytes / 1024 / 1024).toFixed(1)} MB`)
}

/**
 * 给 macOS 主包与 Frameworks 下每个 Helper 包写入 NSLocalNetworkUsageDescription。
 *
 * macOS 15+（Sequoia 起）的「本地网络」隐私权限按发起连接的进程归因：mitmproxy 子进程跑在
 * dev-sidecar Helper 里，只在主包 Info.plist 声明（mac.extendInfo）时，系统可能仍按 Helper 包
 * 判定而不弹授权框，导致连接同子网主机直接 EHOSTUNREACH。这里在签名前把主包的声明同步到
 * 每个 Helper 包，保证两种归因路径都能触发授权。
 *
 * 用 PlistBuddy 而非 plist 库：plist 不是本仓库依赖（同 builder-util 的解析问题），
 * 且 PlistBuddy 能同时处理 XML 与二进制 plist。该函数仅在 darwin 分支调用。
 */
function addMacLocalNetworkUsageDescription (appBundleDir) {
  const desc = builderConfig.mac.extendInfo.NSLocalNetworkUsageDescription
  const plists = [path.join(appBundleDir, 'Contents', 'Info.plist')]
  const frameworksDir = path.join(appBundleDir, 'Contents', 'Frameworks')
  if (fs.existsSync(frameworksDir)) {
    for (const name of fs.readdirSync(frameworksDir)) {
      if (name.endsWith('.app')) {
        plists.push(path.join(frameworksDir, name, 'Contents', 'Info.plist'))
      }
    }
  }
  for (const plist of plists) {
    if (!fs.existsSync(plist)) {
      continue
    }
    try {
      // Add 在键已存在时会报错，此时改用 Set 覆盖，保证重复构建幂等；
      // 预期内的失败不外溢 stderr，报错信息仍会附带在 error 对象里
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :NSLocalNetworkUsageDescription string ${desc}`, plist], { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      try {
        execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :NSLocalNetworkUsageDescription ${desc}`, plist], { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) {
        console.warn('写入 NSLocalNetworkUsageDescription 失败:', plist, e.message)
      }
    }
  }
}

function writeAppUpdateYmlForLinux (appOutDir) {
  const publishUrl = process.env.VUE_APP_PUBLISH_URL
  const publishProvider = process.env.VUE_APP_PUBLISH_PROVIDER
  if (!publishUrl || !publishProvider)
    return
  const fileContent = `provider: ${publishProvider}
url: '${publishUrl}'
updaterCacheDirName: 'dev-sidecar-gui-updater'
`
  console.log('write linux app-update.yml, updateUrl:', publishUrl)
  const filePath = path.join(appOutDir, 'resources', 'app-update.yml')
  fs.writeFileSync(filePath, fileContent)
}

exports.default = async function (context) {
  let resourcesDir
  let platform

  if (context.packager.platform.nodeName === 'darwin') {
    const appBundleDir = path.join(context.appOutDir, `${context.packager.appInfo.productName}.app`)
    resourcesDir = path.join(appBundleDir, 'Contents/Resources')
    platform = 'mac'
    // 补齐 Helper 包的本地网络用途声明（主包已由 mac.extendInfo 写入）
    addMacLocalNetworkUsageDescription(appBundleDir)
  } else if (context.packager.platform.nodeName === 'linux') {
    resourcesDir = path.join(context.appOutDir, './resources')
    platform = 'linux'
    writeAppUpdateYmlForLinux(context.appOutDir)
  } else {
    resourcesDir = path.join(context.appOutDir, './resources')
    platform = 'win'
  }

  // 清理无用语言包
  pruneLocales(resourcesDir, platform)

  // 删除 core 包里冗余的 exe（已在 extra/ 中通过 extraResources 提供）
  const duplicateExes = [
    'EnableLoopback.exe',
    'sysproxy.exe',
  ]
  for (const exe of duplicateExes) {
    const dupPath = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', '@docmirror', 'dev-sidecar', 'src', 'shell', 'scripts', 'extra-path', exe)
    if (fs.existsSync(dupPath)) {
      fs.unlinkSync(dupPath)
      console.log(`Removed duplicate exe: ${dupPath}`)
    }
  }

  // 打包 update 用的 ZIP（按架构分离，原生模块架构相关）
  // context.arch is the numeric Arch enum: ia32=0, x64=1, armv7l=2, arm64=3, universal=4
  // 用 != null 判断，避免 ia32(0) 被当成假值
  const arch = context.arch != null ? ARCH_NAMES[context.arch] || 'x64' : 'x64'
  const partUpdateFile = `update-${platform}-${arch}-${pkg.version}.zip`
  const outputPath = path.join(context.outDir, partUpdateFile)

  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath)
    const archive = archiver('zip', { zlib: { level: 9 } })

    output.on('close', () => {
      console.log(`Created ${partUpdateFile}, size: ${(archive.pointer() / 1024 / 1024).toFixed(2)} MB`)
      resolve()
    })

    archive.on('error', (err) => {
      reject(err)
    })

    archive.pipe(output)
    archive.directory(resourcesDir, false)
    archive.finalize()
  })
}
