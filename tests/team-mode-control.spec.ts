import { describe, it } from 'vitest'
// @ts-expect-error Portable JavaScript cases also executed by the bounded node:test runner.
import { registerTeamControlCases } from './team-control-cases.mjs'

describe('session-bound Team mode control', () => {
  registerTeamControlCases(it)
})
