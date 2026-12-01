const SEVERITY_SCORES = {
  extreme: 25,
  critical: 25,
  severe: 20,
  high: 20,
  moderate: 12,
  medium: 12,
  elevated: 10,
  low: 5,
  minor: 3,
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function getProp(feature, keys) {
  const props = feature?.properties && typeof feature.properties === 'object' ? feature.properties : {}
  for (const key of keys) {
    const value = props[key]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return null
}

function normalizeSeverity(value) {
  if (value == null) return null
  const key = String(value).trim().toLowerCase()
  return SEVERITY_SCORES[key] !== undefined ? key : null
}

function ringAreaM2(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return 0
  const EARTH_RADIUS_M = 6378137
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
  for (let i = 1; i < coordinates.length; i += 1) area -= ringAreaM2(coordinates[i])
  return Math.max(area, 0)
}

function geometryAreaM2(geometry) {
  if (!geometry) return 0
  if (geometry.type === 'Polygon') return polygonAreaM2(geometry.coordinates)
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.reduce((t, p) => t + polygonAreaM2(p), 0)
  return 0
}

function pointInRing(point, ring) {
  const [x, y] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1]
    const xj = ring[j][0], yj = ring[j][1]
    const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi)
    if (intersect) inside = !inside
  }
  return inside
}

function pointInPolygon(point, coordinates) {
  if (!Array.isArray(coordinates) || !coordinates[0]) return false
  if (!pointInRing(point, coordinates[0])) return false
  for (let i = 1; i < coordinates.length; i += 1) {
    if (pointInRing(point, coordinates[i])) return false
  }
  return true
}

function pointInGeometry(point, geometry) {
  if (!geometry) return false
  if (geometry.type === 'Polygon') return pointInPolygon(point, geometry.coordinates)
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some((poly) => pointInPolygon(point, poly))
  return false
}

function geometryBbox(geometry) {
  const coords = []
  const walk = (c) => {
    if (!Array.isArray(c)) return
    if (typeof c[0] === 'number') { coords.push(c); return }
    for (const item of c) walk(item)
  }
  walk(geometry?.coordinates)
  if (!coords.length) return null
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon
    if (lat < minLat) minLat = lat
    if (lon > maxLon) maxLon = lon
    if (lat > maxLat) maxLat = lat
  }
  return { minLon, minLat, maxLon, maxLat }
}

function bboxesOverlap(a, b) {
  if (!a || !b) return false
  return !(a.maxLon < b.minLon || a.minLon > b.maxLon || a.maxLat < b.minLat || a.minLat > b.maxLat)
}

function sampleGeometryPoints(geometry, limit = 24) {
  const points = []
  const walk = (c) => {
    if (points.length >= limit) return
    if (!Array.isArray(c)) return
    if (typeof c[0] === 'number') { points.push(c); return }
    for (const item of c) { walk(item); if (points.length >= limit) break }
  }
  walk(geometry?.coordinates)
  return points
}

function geometryIntersectsFlood(featureGeometry, floodGeometry, floodBbox) {
  if (!featureGeometry || !floodGeometry) return false
  const featureBbox = geometryBbox(featureGeometry)
  if (!bboxesOverlap(featureBbox, floodBbox)) return false
  if (featureGeometry.type === 'Point') return pointInGeometry(featureGeometry.coordinates, floodGeometry)
  const samples = sampleGeometryPoints(featureGeometry)
  for (const point of samples) {
    if (pointInGeometry(point, floodGeometry)) return true
  }
  return false
}

function countExposure(floodFeature, osmFeatures) {
  const floodGeometry = floodFeature?.geometry
  const floodBbox = geometryBbox(floodGeometry)
  const counts = { buildings: 0, settlements: 0, roads: 0, facilities: 0 }
  if (!Array.isArray(osmFeatures) || !floodGeometry || !floodBbox) return counts
  for (const feature of osmFeatures) {
    const kind = feature?.properties?.kind
    if (!counts.hasOwnProperty(kind)) continue
    if (geometryIntersectsFlood(feature.geometry, floodGeometry, floodBbox)) {
      counts[kind] += 1
    }
  }
  return counts
}

function exposureScore(counts, osmAvailable) {
  if (!osmAvailable) {
    return { score: 0, reasons: [], missing: ['OSM geographic exposure data unavailable'] }
  }
  let score = 0
  const reasons = []
  const add = (kind, count, points, label) => {
    if (count > 0) {
      score += points
      reasons.push(`${label}: ${count} intersecting feature(s) (+${points})`)
    }
  }
  add('facilities', counts.facilities, 15, 'Emergency/critical facilities')
  add('settlements', counts.settlements, 10, 'Settlements')
  add('buildings', counts.buildings, 10, 'Buildings')
  add('roads', counts.roads, 5, 'Roads')
  return { score: Math.min(score, 25), reasons, missing: [] }
}

function areaScore(areaM2) {
  if (areaM2 > 500000) return { score: 25, reason: `Very large flooded area (${(areaM2 / 1_000_000).toFixed(3)} km², +25)` }
  if (areaM2 > 100000) return { score: 20, reason: `Large flooded area (${(areaM2 / 10000).toFixed(2)} ha, +20)` }
  if (areaM2 > 10000) return { score: 12, reason: `Moderate flooded area (${(areaM2 / 10000).toFixed(2)} ha, +12)` }
  if (areaM2 > 1000) return { score: 6, reason: `Small flooded area (${(areaM2 / 10000).toFixed(2)} ha, +6)` }
  if (areaM2 > 0) return { score: 2, reason: `Minor flooded area (${Math.round(areaM2).toLocaleString()} m², +2)` }
  return { score: 0, reason: 'Flooded area could not be computed from geometry (+0)' }
}

function severityScore(feature) {
  const raw = getProp(feature, ['severity', 'floodSeverity', 'risk', 'risk_level', 'level'])
  const normalized = normalizeSeverity(raw)
  if (!normalized) return { score: 0, available: false, reason: 'Severity not available in GeoJSON properties (+0)', raw }
  const score = SEVERITY_SCORES[normalized]
  return { score, available: true, reason: `Reported severity "${String(raw)}" (+${score})`, raw }
}

function confidenceScore(feature) {
  const raw = getProp(feature, ['confidence', 'mean_probability', 'probability', 'score'])
  const num = toNumber(raw)
  if (num == null) return { score: 0, available: false, reason: 'Confidence/probability not available (+0)', raw }
  const normalized = num > 1 ? num / 100 : num
  if (normalized >= 0.8) return { score: 15, available: true, reason: `High confidence ${(normalized * 100).toFixed(1)}% (+15)`, raw: normalized }
  if (normalized >= 0.5) return { score: 10, available: true, reason: `Moderate confidence ${(normalized * 100).toFixed(1)}% (+10)`, raw: normalized }
  if (normalized >= 0.3) return { score: 5, available: true, reason: `Low confidence ${(normalized * 100).toFixed(1)}% (+5)`, raw: normalized }
  return { score: 0, available: true, reason: `Very low confidence ${(normalized * 100).toFixed(1)}% (+0)`, raw: normalized }
}

export function classifyRisk(score) {
  if (score >= 70) return 'Critical'
  if (score >= 50) return 'High'
  if (score >= 25) return 'Medium'
  return 'Low'
}

export function recommendAction(category, insufficient) {
  if (insufficient) return 'Collect missing severity/confidence/exposure evidence before prioritizing response.'
  if (category === 'Critical') return 'Immediate life-safety response; verify access routes and deploy nearest capable resources first.'
  if (category === 'High') return 'Prioritize rapid assessment and resource staging; confirm impacted settlements/facilities.'
  if (category === 'Medium') return 'Schedule targeted field verification and monitor for escalation.'
  return 'Monitor and validate with additional evidence before committing response resources.'
}

export function assessFloodRisk(geojson, osmFeatures = null) {
  const features = Array.isArray(geojson?.features) ? geojson.features : []
  const osmAvailable = Array.isArray(osmFeatures)
  const assessments = features.map((feature, index) => {
    const areaM2 = geometryAreaM2(feature?.geometry)
    const severity = severityScore(feature)
    const confidence = confidenceScore(feature)
    const exposureCounts = countExposure(feature, osmAvailable ? osmFeatures : [])
    const exposure = exposureScore(exposureCounts, osmAvailable)
    const area = areaScore(areaM2)

    const availableFactors = [severity.available, confidence.available, areaM2 > 0, osmAvailable && exposure.score > 0].filter(Boolean).length
    const hasAnyEvidence = severity.available || confidence.available || osmAvailable
    const insufficientEvidence = !hasAnyEvidence && areaM2 <= 0 ? true : availableFactors < 2

    const totalScore = insufficientEvidence ? null : Math.min(100, severity.score + confidence.score + area.score + exposure.score)
    const category = insufficientEvidence ? 'Insufficient Evidence' : classifyRisk(totalScore)

    const missing = []
    if (!severity.available) missing.push('Severity property missing')
    if (!confidence.available) missing.push('Confidence/probability missing')
    if (!osmAvailable) missing.push('OSM exposure context unavailable (buildings/settlements/roads/facilities)')
    if (osmAvailable && exposure.score === 0) missing.push('No intersecting OSM exposure features found by geometric heuristic')
    missing.push('Population/casualties/infrastructure damage not assessed (no verified data)')

    const reasons = [
      severity.reason,
      confidence.reason,
      area.reason,
      ...exposure.reasons,
    ]

    return {
      id: String(feature?.properties?.id || feature?.id || `flood-feature-${index + 1}`),
      index,
      feature,
      category,
      score: totalScore,
      insufficientEvidence,
      areaM2,
      hectares: areaM2 / 10000,
      km2: areaM2 / 1_000_000,
      severity: severity.raw ?? 'Not available',
      confidence: confidence.raw ?? 'Not available',
      exposureCounts,
      reasons,
      missing,
      recommendation: recommendAction(category, insufficientEvidence),
      evidence: {
        properties: feature?.properties && typeof feature.properties === 'object' ? feature.properties : {},
        geometryType: feature?.geometry?.type || 'Unknown',
      },
    }
  })

  const ranked = [...assessments]
    .sort((a, b) => {
      if (a.insufficientEvidence !== b.insufficientEvidence) return a.insufficientEvidence ? 1 : -1
      return (b.score ?? -1) - (a.score ?? -1) || b.areaM2 - a.areaM2
    })
    .map((item, i) => ({ ...item, priority: item.insufficientEvidence ? null : i + 1 }))

  const summary = { Critical: 0, High: 0, Medium: 0, Low: 0, 'Insufficient Evidence': 0 }
  for (const item of ranked) summary[item.category] = (summary[item.category] || 0) + 1

  return {
    summary,
    ranked,
    osmAvailable,
    total: ranked.length,
  }
}
