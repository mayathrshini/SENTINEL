import { validateFeatureCollection } from './geoJson.js'

const EARTH_RADIUS_M = 6378137

// Spherical polygon area (m²) using the trapezoidal rule on a sphere.
// Suitable for geospatial flood extent estimation; coordinates in [lon, lat] degrees.
function ringAreaM2(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return 0
  let sum = 0
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [lon1, lat1] = ring[i]
    const [lon2, lat2] = ring[i + 1]
    const dLon = ((lon2 - lon1) * Math.PI) / 180
    sum += dLon * (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180))
  }
  return Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2)
}

function polygonAreaM2(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) return 0
  let area = ringAreaM2(coordinates[0])
  for (let i = 1; i < coordinates.length; i += 1) {
    area -= ringAreaM2(coordinates[i])
  }
  return Math.max(area, 0)
}

function geometryAreaM2(geometry) {
  if (!geometry) return 0
  if (geometry.type === 'Polygon') return polygonAreaM2(geometry.coordinates)
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.reduce((total, polygon) => total + polygonAreaM2(polygon), 0)
  }
  return 0
}

export function calculateFloodArea(geojson) {
  const features = geojson?.features || []
  let m2 = 0
  let polygonCount = 0
  for (const feature of features) {
    const geom = feature?.geometry
    if (geom?.type === 'Polygon') polygonCount += 1
    if (geom?.type === 'MultiPolygon') polygonCount += geom.coordinates.length
    m2 += geometryAreaM2(geom)
  }
  return {
    m2,
    hectares: m2 / 10000,
    km2: m2 / 1_000_000,
    polygonCount,
  }
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value
  }
  return null
}

function readProperty(feature, keys) {
  const props = feature?.properties || {}
  for (const key of keys) {
    if (props[key] !== undefined && props[key] !== null && props[key] !== '') return props[key]
  }
  return null
}

export function summarizeFloodAssessment(geojson, { fileName = null, uploadedAt = null } = {}) {
  const features = geojson?.features || []
  const area = calculateFloodArea(geojson)
  const severity = firstDefined(...features.map((f) => readProperty(f, ['severity', 'floodSeverity', 'risk', 'risk_level'])))
  const confidenceRaw = firstDefined(...features.map((f) => readProperty(f, ['confidence', 'mean_probability', 'probability', 'score'])))
  const confidence = confidenceRaw == null ? null : Number(confidenceRaw)
  const source = firstDefined(
    geojson?.metadata?.source,
    geojson?.source,
    ...features.map((f) => readProperty(f, ['source', 'provider', 'dataset']))
  )
  const assessmentDate = firstDefined(
    geojson?.metadata?.date,
    geojson?.metadata?.assessmentDate,
    geojson?.date,
    ...features.map((f) => readProperty(f, ['assessment_date', 'assessmentDate', 'date', 'acquisition_timestamp', 'observedAt', 'timestamp']))
  )

  return {
    fileName,
    uploadedAt,
    featureCount: features.length,
    polygonCount: area.polygonCount,
    areaM2: area.m2,
    hectares: area.hectares,
    km2: area.km2,
    severity: severity ?? 'Not available',
    confidence: Number.isFinite(confidence) ? confidence : 'Not available',
    source: source ?? 'Not available',
    assessmentDate: assessmentDate ?? 'Not available',
  }
}

export function formatPropertyValue(value) {
  if (value === null || value === undefined || value === '') return 'Not available'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'Not available'
  if (typeof value === 'object') {
    try { return JSON.stringify(value) } catch { return 'Not available' }
  }
  return String(value)
}

export function validateFloodAssessmentGeoJson(value) {
  let parsed = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      throw new TypeError('Invalid JSON: the uploaded file is not valid JSON.')
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Invalid GeoJSON: expected a GeoJSON object.')
  }
  if (parsed.type !== 'FeatureCollection') {
    throw new TypeError('Invalid GeoJSON: expected a FeatureCollection with a "features" array.')
  }
  if (!Array.isArray(parsed.features)) {
    throw new TypeError('Invalid GeoJSON: FeatureCollection.features must be an array.')
  }
  if (parsed.features.length === 0) {
    throw new TypeError('Invalid GeoJSON: FeatureCollection contains no features.')
  }

  const validated = validateFeatureCollection(parsed)

  // Ensure geometries are valid for flood rendering - allow all geometry types validateFeatureCollection accepts,
  // but flag clearly if there are no renderable polygon geometries? We can be permissive and count polygons.
  for (const [index, feature] of validated.features.entries()) {
    const geometry = feature.geometry
    if (!geometry) {
      throw new TypeError(`Invalid geometry: feature ${index + 1} is missing geometry.`)
    }
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
      for (const rings of polygons) {
        if (!Array.isArray(rings) || rings.length === 0) {
          throw new TypeError(`Invalid geometry: feature ${index + 1} has an empty polygon.`)
        }
        for (const ring of rings) {
          if (!Array.isArray(ring) || ring.length < 4) {
            throw new TypeError(`Invalid geometry: feature ${index + 1} has a ring with fewer than 4 positions.`)
          }
          const first = ring[0]
          const last = ring[ring.length - 1]
          if (!Array.isArray(first) || !Array.isArray(last) || first[0] !== last[0] || first[1] !== last[1]) {
            throw new TypeError(`Invalid geometry: feature ${index + 1} has a polygon ring that is not closed.`)
          }
        }
      }
    }
  }

  return validated
}
