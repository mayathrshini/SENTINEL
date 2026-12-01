import {
  FLOOD_DETECTIONS,
  FLOOD_SEVERITIES,
  FLOOD_ZONES,
  RISK_CATEGORIES,
} from './data/floodDemoData.js'

const riskBySeverity = Object.freeze({
  Extreme: 'Critical',
  Severe: 'High',
  Moderate: 'Elevated',
  Minor: 'Low',
})

export function getZones() {
  return FLOOD_ZONES
}

export function getZoneById(zoneId, zones = getZones()) {
  return zones.find((zone) => zone.id === zoneId) ?? null
}

export function getZoneRiskCategory(zone) {
  return riskBySeverity[zone.floodSeverity] ?? 'Unknown'
}

export function filterZones(
  zones = getZones(),
  { riskCategory = 'All', floodSeverity = 'All', query = '' } = {},
) {
  const normalizedQuery = query.trim().toLocaleLowerCase()

  return zones.filter((zone) => {
    const matchesRisk = riskCategory === 'All' || getZoneRiskCategory(zone) === riskCategory
    const matchesSeverity = floodSeverity === 'All' || zone.floodSeverity === floodSeverity
    const searchableFields = [
      zone.id,
      zone.name,
      zone.floodSeverity,
      getZoneRiskCategory(zone),
      zone.roadAccessibility,
      zone.damageSeverity,
      zone.evidenceStatus,
      ...zone.blockedRoads.map((road) => road.name),
    ]
    const matchesQuery =
      !normalizedQuery ||
      searchableFields.join(' ').toLocaleLowerCase().includes(normalizedQuery)

    return matchesRisk && matchesSeverity && matchesQuery
  })
}

export function getAssessmentStatistics(zones = getZones()) {
  const statistics = {
    affectedZones: zones.length,
    peopleDetected: 0,
    confirmedVictims: 0,
    unconfirmedVictims: 0,
    buildingsAffected: 0,
    blockedRoads: 0,
    riskCounts: Object.fromEntries(RISK_CATEGORIES.map((category) => [category, 0])),
  }

  for (const zone of zones) {
    statistics.peopleDetected += zone.peopleDetected
    statistics.confirmedVictims += zone.confirmedVictims
    statistics.unconfirmedVictims += zone.unconfirmedVictims
    statistics.buildingsAffected += zone.buildingsAffected
    statistics.blockedRoads += zone.blockedRoads.length

    const riskCategory = getZoneRiskCategory(zone)
    if (riskCategory in statistics.riskCounts) {
      statistics.riskCounts[riskCategory] += 1
    }
  }

  return statistics
}

export function getZoneDetections(zoneId, detections = FLOOD_DETECTIONS) {
  return detections.filter((detection) => detection.zoneId === zoneId)
}

function isValidLocation(location) {
  return (
    Number.isFinite(location?.latitude) &&
    location.latitude >= -90 &&
    location.latitude <= 90 &&
    Number.isFinite(location?.longitude) &&
    location.longitude >= -180 &&
    location.longitude <= 180
  )
}

export function validateDemoDataset(zones = getZones(), detections = FLOOD_DETECTIONS) {
  const issues = []
  const zoneIds = new Set()
  const detectionIds = new Set()

  for (const zone of zones) {
    if (!zone.id || zoneIds.has(zone.id)) {
      issues.push(`Zone ID is missing or duplicated: ${zone.id || '(missing)'}`)
    }
    zoneIds.add(zone.id)

    if (!zone.name || !isValidLocation(zone)) {
      issues.push(`Zone ${zone.id} has an invalid name or coordinate`)
    }
    if (!FLOOD_SEVERITIES.includes(zone.floodSeverity)) {
      issues.push(`Zone ${zone.id} has an unknown flood severity`)
    }
    if (!riskBySeverity[zone.floodSeverity]) {
      issues.push(`Zone ${zone.id} has no risk category`)
    }
    if (!Number.isFinite(Date.parse(zone.observedAt)) || !zone.source?.trim()) {
      issues.push(`Zone ${zone.id} has an invalid observation timestamp or source`)
    }
    if (!['Severe', 'Moderate', 'Minor'].includes(zone.damageSeverity)) {
      issues.push(`Zone ${zone.id} has an unknown damage severity`)
    }
    if (!['Restricted', 'Limited', 'Accessible'].includes(zone.roadAccessibility)) {
      issues.push(`Zone ${zone.id} has an unknown road accessibility value`)
    }
    if (!['Conflicting', 'Verified', 'Needs review', 'Outdated'].includes(zone.evidenceStatus)) {
      issues.push(`Zone ${zone.id} has an unknown evidence display status`)
    }

    const counts = [
      zone.peopleDetected,
      zone.confirmedVictims,
      zone.unconfirmedVictims,
      zone.buildingsAffected,
    ]
    if (counts.some((count) => !Number.isInteger(count) || count < 0)) {
      issues.push(`Zone ${zone.id} has an invalid assessment count`)
    }
    if (zone.confirmedVictims + zone.unconfirmedVictims > zone.peopleDetected) {
      issues.push(`Zone ${zone.id} victim counts exceed people detected`)
    }
    if (!Array.isArray(zone.blockedRoads)) {
      issues.push(`Zone ${zone.id} blocked roads must be an array`)
    } else {
      for (const road of zone.blockedRoads) {
        if (!road.id || !road.name || !isValidLocation(road.start) || !isValidLocation(road.end)) {
          issues.push(`Zone ${zone.id} has an invalid blocked road`)
        }
      }
    }
  }

  for (const detection of detections) {
    if (!detection.id || detectionIds.has(detection.id)) {
      issues.push(`Detection ID is missing or duplicated: ${detection.id || '(missing)'}`)
    }
    detectionIds.add(detection.id)

    if (!zoneIds.has(detection.zoneId)) {
      issues.push(`Detection ${detection.id} references an unknown zone`)
    }
    if (!['person', 'building', 'vehicle', 'road', 'damage'].includes(detection.objectType)) {
      issues.push(`Detection ${detection.id} has an unknown object type`)
    }
    if (!detection.description?.trim() || !isValidLocation(detection.location)) {
      issues.push(`Detection ${detection.id} has an invalid description or coordinate`)
    }
    if (!Number.isFinite(Date.parse(detection.observedAt)) || !detection.source?.trim()) {
      issues.push(`Detection ${detection.id} has an invalid observation timestamp or source`)
    }
    if (!Number.isFinite(detection.confidence) || detection.confidence < 0 || detection.confidence > 1) {
      issues.push(`Detection ${detection.id} confidence must be between 0 and 1`)
    }
  }

  return issues
}
