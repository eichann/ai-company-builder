#!/usr/bin/env node
// acb-kit: runs the kit's TypeScript through tsx (the kit ships as source, like the core's own scripts).
import { register } from 'tsx/esm/api'

register()
await import('../src/cli.ts')
