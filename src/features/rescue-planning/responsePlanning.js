const EARTH_RADIUS_M = 6378137

function toRad(v) { return (v * Math.PI) / 180 }

export function haversineMeters(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null
  const [lon1, lat1] = a
  const [lon2, lat2] = b
  if (![lon1, lat1, lon2, lat2].every(Number.isFinite)) return null
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const lat1R = toRad(lat1)
  const lat2R = toRad(lat2)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1R) * Math.cos(lat2R) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

function collectCoords(coords, out = []) {
  if (!Array.isArray(coords)) return out
  if (typeof coords[0] === 'number') { out.push(coords); return out }
  for (const c of coords) collectCoords(c, out)
  return out
}

export function geometryCentroid(geometry) {
  const coords = collectCoords(geometry?.coordinates)
  if (!coords.length) return null
  let lon = 0
  let lat = 0
  for (const [x, y] of coords) { lon += x; lat += y }
  return [lon / coords.length, lat / coords.length]
}

function bbox(geometry) {
  const coords = collectCoords(geometry?.coordinates)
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
  return a && b && !(a.maxLon < b.minLon || a.minLon > b.maxLon || a.maxLat < b.minLat || a.minLat > b.maxLat)
}

function pointInRing(point, ring) {
  const [x, y] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]
    const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi)
    if (intersect) inside = !inside
  }
  return inside
}

function pointInPolygon(point, coordinates) {
  if (!coordinates?.[0] || !pointInRing(point, coordinates[0])) return false
  for (let i = 1; i < coordinates.length; i += 1) if (pointInRing(point, coordinates[i])) return false
  return true
}

function pointInGeometry(point, geometry) {
  if (!geometry) return false
  if (geometry.type === 'Polygon') return pointInPolygon(point, geometry.coordinates)
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some((poly) => pointInPolygon(point, poly))
  return false
}

function samplePoints(geometry, limit = 20) {
  const points = []
  const walk = (c) => {
    if (points.length >= limit || !Array.isArray(c)) return
    if (typeof c[0] === 'number') { points.push(c); return }
    for (const item of c) { walk(item); if (points.length >= limit) break }
  }
  walk(geometry?.coordinates)
  return points
}

function intersectsFlood(featureGeometry, floodGeometry, floodBbox) {
  if (!featureGeometry || !floodGeometry) return false
  const fb = bbox(featureGeometry)
  if (!bboxesOverlap(fb, floodBbox)) return false
  if (featureGeometry.type === 'Point') return pointInGeometry(featureGeometry.coordinates, floodGeometry)
  return samplePoints(featureGeometry).some((p) => pointInGeometry(p, floodGeometry))
}

function featurePoint(feature) {
  const geom = feature?.geometry
  if (!geom) return null
  if (geom.type === 'Point' && Array.isArray(geom.coordinates)) return geom.coordinates
  return geometryCentroid(geom)
}

function normalizeAmenity(value) {
  return String(value || '').trim().toLowerCase()
}

function facilityType(feature) {
  const amenity = normalizeAmenity(feature?.properties?.amenity)
  if (['hospital', 'clinic', 'doctors'].includes(amenity)) return 'Medical'
  if (['fire_station', 'police'].includes(amenity)) return 'Emergency service'
  if (['shelter', 'community_centre', 'school', 'place_of_worship'].includes(amenity)) return 'Shelter/support'
  return 'Facility'
}

function buildFacility(feature, center) {
  const point = featurePoint(feature)
  const distanceM = point && center ? haversineMeters(center, point) : null
  return {
    id: String(feature?.properties?.osmId || feature?.properties?.id || `${feature?.properties?.amenity || 'facility'}-${Math.random()}`),
    name: feature?.properties?.name || feature?.properties?.amenity || 'Unnamed mapped facility',
    type: facilityType(feature),
    amenity: feature?.properties?.amenity || 'unknown',
    distanceM,
    coordinates: point,
    properties: feature?.properties || {},
  }
}

function recommendedActions(category, insufficient, exposure, hasNearbyFacilities, roadIssueCount) {
  const actions = []
  if (insufficient) {
    actions.push({ action: 'Collect missing evidence before dispatch', reason: 'Risk score is marked insufficient; acting without evidence may misallocate resources.', priority: 'High' })
  }
  if (category === 'Critical') {
    actions.push({ action: 'Initiate immediate emergency response coordination', reason: 'Critical rule-based risk classification based on available flood/severity/confidence/exposure evidence.', priority: 'Immediate' })
  } else if (category === 'High') {
    actions.push({ action: 'Prioritize rapid field verification and standby response', reason: 'High rule-based risk classification indicates elevated urgency from available evidence.', priority: 'Urgent' })
  } else if (category === 'Medium') {
    actions.push({ action: 'Schedule targeted verification and monitor conditions', reason: 'Medium risk indicates potential impact but limited or moderate evidence.', priority: 'Planned' })
  } else {
    actions.push({ action: 'Monitor and gather additional evidence', reason: 'Low/insufficient priority should not trigger high-resource response without verification.', priority: 'Monitor' })
  }

  if (exposure.facilities > 0) actions.push({ action: 'Verify operational status of exposed mapped facilities', reason: `${exposure.facilities} mapped facility/facilities intersect the risk geometry heuristic.`, priority: 'High' })
  if (exposure.settlements > 0) actions.push({ action: 'Prioritize population safety checks in exposed settlements', reason: `${exposure.settlements} mapped settlement(s) intersect the risk geometry heuristic; population counts are not assumed.`, priority: category === 'Critical' ? 'Immediate' : 'High' })
  if (roadIssueCount > 0) actions.push({ action: 'Verify access routes before movement', reason: `${roadIssueCount} mapped road segment(s) intersect the flood polygon by geometry heuristic; map data cannot confirm safe passage.`, priority: 'High' })
  if (!hasNearbyFacilities) actions.push({ action: 'Identify external support facilities', reason: 'No nearby mapped facilities were found in available OSM data within the selected search radius.', priority: 'Planned' })
  return actions
}

export function buildEmergencyResponsePlans({ riskAnalysis, osmFeatures, maxDistanceKm = 5 }) {
  if (!riskAnalysis?.ranked?.length) return []
  const features = Array.isArray(osmFeatures) ? osmFeatures : []
  const osmAvailable = Array.isArray(osmFeatures)
  const facilities = features.filter((f) => f?.properties?.kind === 'facility')
  const roads = features.filter((f) => f?.properties?.kind === 'road')

  return riskAnalysis.ranked
    .filter((item) => !item.insufficientEvidence)
    .map((item) => {
      const floodGeometry = item.feature?.geometry
      const floodBbox = bbox(floodGeometry)
      const center = geometryCentroid(floodGeometry)

      const nearbyFacilities = osmAvailable
        ? facilities
          .map((f) => buildFacility(f, center))
          .filter((f) => f.distanceM != null && f.distanceM <= maxDistanceKm * 1000)
          .sort((a, b) => a.distanceM - b.distanceM)
          .slice(0, 6)
        : []

      const intersectingRoads = osmAvailable && floodGeometry
        ? roads.filter((r) => intersectsFlood(r.geometry, floodGeometry, floodBbox)).slice(0, 8).map((r) => ({
          id: String(r?.properties?.osmId || r?.properties?.id || Math.random()),
          name: r?.properties?.name || r?.properties?.highway || 'Unnamed mapped road',
          highway: r?.properties?.highway || 'unknown',
        }))
        : []

      const actions = recommendedActions(item.category, item.insufficientEvidence, item.exposureCounts || {}, nearbyFacilities.length > 0, intersectingRoads.length)

      const gaps = [...(item.missing || [])]
      if (!osmAvailable) gaps.push('OSM facilities/roads unavailable; nearby facility and road accessibility analysis cannot be verified')
      if (osmAvailable && nearbyFacilities.length === 0) gaps.push(`No mapped facilities found within ${maxDistanceKm} km in available OSM data`)
      if (osmAvailable && roads.length === 0) gaps.push('No mapped OSM road data available for accessibility assessment')
      gaps.push('No live rescue dispatch, vehicle availability, hospital bed availability, or verified safe-route data')

      return {
        id: item.id,
        priority: item.priority,
        category: item.category,
        score: item.score,
        areaHa: item.hectares,
        areaKm2: item.km2,
        reasons: item.reasons || [],
        recommendation: item.recommendation,
        actions,
        center,
        nearbyFacilities,
        intersectingRoads,
        accessibility: {
          canVerifyRoutes: false,
          status: !osmAvailable
            ? 'OSM data unavailable - route accessibility cannot be verified'
            : roads.length === 0
              ? 'No mapped road data - route accessibility cannot be verified'
              : intersectingRoads.length > 0
                ? 'Potentially affected roads detected by geometry intersection; on-ground verification required'
                : 'No road-flood intersections detected by geometry heuristic; route safety not verified',
          note: 'Never treat map geometry alone as confirmation a road is safe or passable.',
        },
        gaps,
      }
    })
}
