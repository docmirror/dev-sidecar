function install (_app, api) {
  api.evolve = {
    run (options) {
      api.ipc.send('evolve', { key: 'run', options })
    },
    cancel () {
      api.ipc.send('evolve', { key: 'cancel' })
    },
  }
}

export default {
  install,
}
