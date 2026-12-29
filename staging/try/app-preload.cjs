// Loaded into the trial app before its own code (`electron -r <this> .`). Any doubt ends the process.
'use strict'
try {
  require('./guards.cjs').installAppGuards(require('electron'), { net: require('node:net'), env: process.env })
} catch (err) {
  console.error(`[trial] stopped: ${err && err.message}`)
  process.exit(9)
}
