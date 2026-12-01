function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

export function validateSearchRange(startDate, endDate) {
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) {
    throw new TypeError('Enter valid start and end dates.')
  }
  if (startDate > endDate) {
    throw new RangeError('The start date must be on or before the end date.')
  }
}

export async function searchSatelliteProducts({ startDate, endDate, phase, signal }) {
  validateSearchRange(startDate, endDate)
  if (!['pre', 'post'].includes(phase)) {
    throw new TypeError('Image phase must be pre or post.')
  }

  const query = new URLSearchParams({ startDate, endDate, phase })
  const response = await fetch(`/api/satellite/search?${query}`, { signal })
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error(`Satellite catalogue returned invalid JSON (HTTP ${response.status}).`)
  }

  if (!response.ok) {
    throw new Error(payload.error || `Satellite catalogue request failed (HTTP ${response.status}).`)
  }
  if (!Array.isArray(payload.products)) {
    throw new Error('Satellite catalogue response is missing its product list.')
  }
  return payload
}
