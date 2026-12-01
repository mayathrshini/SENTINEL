export function validateFeatureCollection(value) {
  if (!value || value.type !== 'FeatureCollection' || !Array.isArray(value.features)) {
    throw new TypeError('Expected a GeoJSON FeatureCollection.')
  }

  for (const [index, feature] of value.features.entries()) {
    if (
      feature?.type !== 'Feature' ||
      !feature.geometry ||
      !['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString', 'Point', 'MultiPoint'].includes(
        feature.geometry.type,
      )
    ) {
      throw new TypeError(`GeoJSON feature ${index + 1} has an unsupported or missing geometry.`)
    }
    validateCoordinates(feature.geometry.coordinates, index)
  }

  return value
}

function validateCoordinates(coordinates, featureIndex) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) {
    throw new TypeError(`GeoJSON feature ${featureIndex + 1} has empty coordinates.`)
  }
  if (typeof coordinates[0] === 'number') {
    const [longitude, latitude] = coordinates
    if (
      coordinates.length < 2 ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      longitude < -180 ||
      longitude > 180 ||
      latitude < -90 ||
      latitude > 90
    ) {
      throw new TypeError(`GeoJSON feature ${featureIndex + 1} has an invalid geographic position.`)
    }
    return
  }
  for (const child of coordinates) validateCoordinates(child, featureIndex)
}
