import antfu from '@antfu/eslint-config'

export default antfu(
  {
    vue: {
      // GUI 使用 Vue 3（v-model:xxx、defineProps 等）；旧的 vueVersion: 2
      // 会把大量合法的 Vue 3 模板语法误报为错误。
      vueVersion: 3,
    },
    rules: {
      'style/brace-style': ['error', '1tbs'],
      'style/space-before-function-paren': ['error', 'always'],
      'import/newline-after-import': 'off',
      'import/first': 'off',
      'perfectionist/sort-imports': 'off',
      'node/prefer-global/buffer': 'off',
      'node/prefer-global/process': 'off',
      'no-console': 'off',
    },
    ignores: [
      '**/build/*',
      '**/dist_electron',
      // electron-vite 构建产物（main/preload/renderer 的 bundle），不参与 lint
      '**/out/**',
    ],
    formatters: {
      css: true,
      html: true,
      markdown: 'prettier',
    },
  },
)
