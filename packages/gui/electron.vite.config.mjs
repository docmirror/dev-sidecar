import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'),
)
const external = [
  'electron',
  ...Object.keys(pkg.dependencies || {}),
  ...Object.keys(pkg.dependencies || {}).map(name => new RegExp(`^${name}/`)),
]

function copyRuntimeAssets () {
  return {
    name: 'copy-runtime-assets',
    closeBundle () {
      const src = path.join(__dirname, 'src/bridge/mitmproxy.js')
      const destDir = path.join(__dirname, 'out/main/bridge')
      if (fs.existsSync(src)) {
        fs.mkdirSync(destDir, { recursive: true })
        fs.copyFileSync(src, path.join(destDir, 'mitmproxy.js'))
      }
    },
  }
}

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      lib: {
        entry: path.join(__dirname, 'src/background.js'),
        formats: ['cjs'],
        fileName: () => 'background.cjs',
      },
      rollupOptions: { external },
    },
    plugins: [copyRuntimeAssets()],
    resolve: {
      alias: { '@': path.join(__dirname, 'src') },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      lib: {
        entry: path.join(__dirname, 'src/preload/index.js'),
        formats: ['cjs'],
      },
      rollupOptions: { external },
    },
  },
  renderer: {
    root: __dirname,
    base: './',
    build: {
      outDir: path.join(__dirname, 'out/renderer'),
      emptyOutDir: true,
      rollupOptions: {
        input: path.join(__dirname, 'index.html'),
      },
    },
    plugins: [
      vue({
        template: {
          compilerOptions: {
            isCustomElement: tag => tag === 'webview',
          },
        },
      }),
      vueJsx(),
    ],
    resolve: {
      alias: {
        '@': path.join(__dirname, 'src'),
        '~': path.join(__dirname, 'src'),
      },
      extensions: [
        '.mjs',
        '.js',
        '.mts',
        '.ts',
        '.jsx',
        '.tsx',
        '.json',
        '.vue',
      ],
    },
    server: { port: Number(process.env.DS_DEV_PORT) || 8080, open: false },
  },
})
