// Loaded into the trial app before its own code (`electron -r <this> .`). Any doubt ends the process.
'use strict'
try {
  const electron = require('electron')
  const guards = require('./guards.cjs')
  guards.installAppGuards(electron, { env: process.env })
  require('./control.cjs').installControl(electron, { root: guards.trialRoot(), env: process.env })
} catch (err) {
  console.error(`[trial] stopped: ${err && err.message}`)
  process.exit(9)
}
