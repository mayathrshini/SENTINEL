export function getCoordinateBounds(locations) {
  if (locations.length === 0) {
    return null
  }

  return locations.reduce(
    (bounds, location) => ({
      minLatitude: Math.min(bounds.minLatitude, location.latitude),
      maxLatitude: Math.max(bounds.maxLatitude, location.latitude),
      minLongitude: Math.min(bounds.minLongitude, location.longitude),
      maxLongitude: Math.max(bounds.maxLongitude, location.longitude),
    }),
    {
      minLatitude: Infinity,
      maxLatitude: -Infinity,
      minLongitude: Infinity,
      maxLongitude: -Infinity,
    },
  )
}

export function projectCoordinates(location, bounds, padding = 12) {
  if (!bounds || !Number.isFinite(location?.latitude) || !Number.isFinite(location?.longitude)) {
    return null
  }

  const latitudeSpan = bounds.maxLatitude - bounds.minLatitude || 1
  const longitudeSpan = bounds.maxLongitude - bounds.minLongitude || 1
  const availableRange = 100 - padding * 2
  const x = padding + ((location.longitude - bounds.minLongitude) / longitudeSpan) * availableRange
  const y = padding + ((bounds.maxLatitude - location.latitude) / latitudeSpan) * availableRange

  return { x, y }
}
