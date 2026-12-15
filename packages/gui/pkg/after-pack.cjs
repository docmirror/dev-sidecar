const fs = require('node:fs')
const path = require('node:path')
const archiver = require('archiver')
const pkg = require('../package.json')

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
 * 把构建时下载并校验过哈希的 ds-evolve 可执行文件放入 resources/evolve/。
 * 下载目录：packages/gui/evolve/<platform>-<arch>/ds-evolve(.exe)
 * 未准备对应平台/架构的二进制时跳过（本地未下载或该架构暂不支持 Evolve）。
 */
function copyEvolveBinary (context, resourcesDir) {
  const platform = context.packager.platform.nodeName // darwin / linux / win32
  const arch = context.arch != null ? ARCH_NAMES[context.arch] || 'x64' : 'x64'
  const key = `${platform}-${arch}`
  const exeName = platform === 'win32' ? 'ds-evolve.exe' : 'ds-evolve'
  const src = path.join(context.packager.projectDir, 'evolve', key, exeName)
  if (!fs.existsSync(src)) {
    console.log(`[afterPack] 未找到 ${key} 的 ds-evolve（${path.relative(context.packager.projectDir, src)}），跳过打包该文件`)
    return
  }
  const destDir = path.join(resourcesDir, 'evolve')
  fs.mkdirSync(destDir, { recursive: true })
  const dest = path.join(destDir, exeName)
  fs.copyFileSync(src, dest)
  if (platform !== 'win32') {
    try {
      fs.chmodSync(dest, 0o755)
    } catch {}
  }
  console.log(`[afterPack] 已打包 ds-evolve (${key}) -> ${dest}`)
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
    resourcesDir = path.join(context.appOutDir, `${context.packager.appInfo.productName}.app/Contents/Resources`)
    platform = 'mac'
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

  // 放入按平台/架构准备并校验过哈希的 ds-evolve
  copyEvolveBinary(context, resourcesDir)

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
