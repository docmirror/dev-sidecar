function install (_app, api) {
  api.evolve = {
    run (options) {
      api.ipc.send('evolve', { key: 'run', options })
    },
    cancel () {
      api.ipc.send('evolve', { key: 'cancel' })
    },
    licenseStatus () {
      api.ipc.send('evolve', { key: 'license-status' })
    },
    activate (code) {
      api.ipc.send('evolve', { key: 'activate', code })
    },
  }
}

export default {
  install,
}
