import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterZones,
  getAssessmentStatistics,
  getZoneById,
  getZoneDetections,
  getZones,
  validateDemoDataset,
} from './assessment.js'
import { FLOOD_DETECTIONS } from './data/floodDemoData.js'

test('real-data mode has no fabricated assessment records', () => {
  assert.deepEqual(getZones(), [])
  assert.deepEqual(FLOOD_DETECTIONS, [])
  assert.deepEqual(validateDemoDataset(), [])
  assert.deepEqual(filterZones(), [])
  assert.equal(getZoneById('unknown'), null)
  assert.deepEqual(getZoneDetections('unknown'), [])
})

test('empty assessment statistics report no zones or detections', () => {
  assert.deepEqual(getAssessmentStatistics(), {
    affectedZones: 0,
    peopleDetected: 0,
    confirmedVictims: 0,
    unconfirmedVictims: 0,
    buildingsAffected: 0,
    blockedRoads: 0,
    riskCounts: {
      Critical: 0,
      High: 0,
      Elevated: 0,
      Low: 0,
    },
  })
})
