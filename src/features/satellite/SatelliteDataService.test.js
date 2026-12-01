import assert from 'node:assert/strict'
import test from 'node:test'
import { validateSearchRange } from './SatelliteDataService.js'

test('satellite search requires valid, ordered ISO date ranges', () => {
  assert.doesNotThrow(() => validateSearchRange('2024-08-01', '2024-08-31'))
  assert.throws(() => validateSearchRange('2024-08-32', '2024-08-31'), /valid start and end dates/)
  assert.throws(() => validateSearchRange('2024-09-01', '2024-08-31'), /on or before/)
})
