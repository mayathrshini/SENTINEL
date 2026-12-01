import assert from 'node:assert/strict'
import test from 'node:test'
import { validateFeatureCollection } from './geoJson.js'

test('GeoJSON upload accepts geographic polygon coordinates', () => {
  const collection = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [[[72.7, 20.1], [72.8, 20.1], [72.8, 20.2], [72.7, 20.1]]],
      },
    }],
  }
  assert.equal(validateFeatureCollection(collection), collection)
})

test('GeoJSON upload rejects unsupported and out-of-range geometries', () => {
  assert.throws(
    () => validateFeatureCollection({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [200, 20] } }],
    }),
    /invalid geographic position/,
  )
  assert.throws(
    () => validateFeatureCollection({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [] } }],
    }),
    /unsupported or missing geometry/,
  )
})
