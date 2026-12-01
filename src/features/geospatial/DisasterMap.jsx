import { useEffect, useMemo, useState } from 'react'
import L from 'leaflet'
import { CircleMarker, GeoJSON, MapContainer, Polygon, Popup, ScaleControl, TileLayer, useMapEvents } from 'react-leaflet'
import { validateFeatureCollection } from './geoJson.js'
import { formatPropertyValue, validateFloodAssessmentGeoJson } from './floodAssessment.js'
import aoi from '../../../config/umargam-aoi.json'
import SatelliteSearchPanel from '../satellite/SatelliteSearchPanel.jsx'
import 'leaflet/dist/leaflet.css'

function collection(features) {
  return { type: 'FeatureCollection', features }
}

function featureLabel(feature) {
  return feature?.properties?.name || feature?.properties?.highway || feature?.properties?.place ||
    feature?.properties?.building || feature?.properties?.waterway || feature?.properties?.amenity ||
    'OpenStreetMap feature'
}

function TileLoadMonitor({ onError, onSuccess }) {
  const map = useMapEvents({
    tileerror: () => onError('Map tiles could not be loaded. Check internet access or try the alternate basemap.'),
    load: () => onSuccess(),
    tileload: () => onSuccess(),
  })

  useEffect(() => {
    const timer = setTimeout(() => map.invalidateSize(), 0)
    return () => clearTimeout(timer)
  }, [map])

  return null
}

function MapLayers({
  showAoi,
  showFlood,
  floodGeoJson,
  selectedRiskFeature,
  rescueFacilities,
  showRoads,
  roads,
  showBuildings,
  buildings,
  showWater,
  water,
  showSettlements,
  settlements,
  showFacilities,
  facilities,
}) {
  return (
    <>
      {showAoi && (
        <>
          <Polygon
            positions={aoi.geometry.coordinates[0].map(([longitude, latitude]) => [latitude, longitude])}
            pathOptions={{ color: '#56d3a3', weight: 2, fillColor: '#56d3a3', fillOpacity: 0.06, dashArray: '7 5' }}
          >
            <Popup>Approximate 3.5 km Umargam working-area boundary. Not an official administrative boundary.</Popup>
          </Polygon>
          <CircleMarker
            center={[aoi.centre.latitude, aoi.centre.longitude]}
            radius={5}
            pathOptions={{ color: '#dce5e6', fillColor: '#56d3a3', fillOpacity: 1, weight: 2 }}
          >
            <Popup>{aoi.centre.place} Â· sourced OpenStreetMap reference point, not a flood detection</Popup>
          </CircleMarker>
        </>
      )}
      {showFlood && floodGeoJson && (
        <GeoJSON
          key="uploaded-flood-geojson"
          data={floodGeoJson}
          style={{ color: '#2bb3d4', weight: 2, fillColor: '#31c4e8', fillOpacity: 0.32 }}
          onEachFeature={(feature, layer) => {
            const props = feature?.properties && typeof feature.properties === 'object' ? feature.properties : {}
            const entries = Object.entries(props)
            const rows = (entries.length ? entries : [['Info', 'No properties available']])
              .slice(0, 12)
              .map(([key, value]) => `<tr><th>${String(key)}</th><td>${String(formatPropertyValue(value))}</td></tr>`)
              .join('')
            layer.bindPopup(`<div class=\"flood-popup\"><strong>Flood assessment feature</strong><table>${rows}</table>${entries.length > 12 ? '<div class=\"flood-popup-note\">Showing first 12 properties.</div>' : ''}</div>`)
          }}
        />
      )}
      {showFlood && selectedRiskFeature && (
        <GeoJSON
          key={`risk-selected-${selectedRiskFeature.properties?.id || selectedRiskFeature.id || 'feature'}`}
          data={selectedRiskFeature}
          style={{ color: '#ffcc66', weight: 3, fillColor: '#ffcc66', fillOpacity: 0.12, dashArray: '4 3' }}
        />
      )}
      {Array.isArray(rescueFacilities) && rescueFacilities.map((facility) => (
        facility?.coordinates ? (
          <CircleMarker
            key={`rescue-facility-${facility.id}`}
            center={[facility.coordinates[1], facility.coordinates[0]]}
            radius={7}
            pathOptions={{ color: '#7ee787', fillColor: '#7ee787', fillOpacity: 0.95, weight: 2 }}
          >
            <Popup>
              <strong>{facility.name}</strong><br />
              Type: {facility.type} ({facility.amenity})<br />
              Distance: {facility.distanceM != null ? `${(facility.distanceM / 1000).toFixed(2)} km` : 'Not available'}<br />
              Source: OSM mapped facility (availability not verified)
            </Popup>
          </CircleMarker>
        ) : null
      ))}
      {showRoads && roads && (
        <GeoJSON
          key="osm-roads"
          data={roads}
          style={{ color: '#d6bd82', weight: 2, opacity: 0.75 }}
          onEachFeature={(feature, layer) => layer.bindPopup(featureLabel(feature))}
        />
      )}
      {showBuildings && buildings && (
        <GeoJSON
          key="osm-buildings"
          data={buildings}
          style={{ color: '#b59a72', weight: 1, fillColor: '#b59a72', fillOpacity: 0.16 }}
          onEachFeature={(feature, layer) => layer.bindPopup(featureLabel(feature))}
        />
      )}
      {showWater && water && (
        <GeoJSON
          key="osm-water"
          data={water}
          style={{ color: '#4aaec2', weight: 2, fillColor: '#4aaec2', fillOpacity: 0.2 }}
          onEachFeature={(feature, layer) => layer.bindPopup(featureLabel(feature))}
        />
      )}
      {showSettlements && settlements && (
        <GeoJSON
          key="osm-settlements"
          data={settlements}
          pointToLayer={(_feature, latlng) => L.circleMarker(latlng, {
            radius: 5,
            color: '#f0d788',
            fillColor: '#f0d788',
            fillOpacity: 0.85,
            weight: 1,
          })}
          onEachFeature={(feature, layer) => layer.bindPopup(featureLabel(feature))}
        />
      )}
      {showFacilities && facilities && (
        <GeoJSON
          key="osm-facilities"
          data={facilities}
          pointToLayer={(_feature, latlng) => L.circleMarker(latlng, {
            radius: 6,
            color: '#d8a6e2',
            fillColor: '#d8a6e2',
            fillOpacity: 0.9,
            weight: 1,
          })}
          style={{ color: '#d8a6e2', weight: 2, fillColor: '#d8a6e2', fillOpacity: 0.2 }}
          onEachFeature={(feature, layer) => layer.bindPopup(`${featureLabel(feature)} Â· OSM mapped, verify operational status`)}
        />
      )}
    </>
  )
}

export default function DisasterMap({ onFloodAssessmentChange, onOsmFeaturesChange, selectedRiskFeature, rescueFacilities = [] }) {
  const [context, setContext] = useState(null)
  const [contextError, setContextError] = useState('')
  const [floodGeoJson, setFloodGeoJson] = useState(null)
  const [geoJsonError, setGeoJsonError] = useState('')
  const [floodFileName, setFloodFileName] = useState('')
  const [tileError, setTileError] = useState('')
  const [showAoi, setShowAoi] = useState(true)
  const [showFlood, setShowFlood] = useState(true)
  const [showRoads, setShowRoads] = useState(false)
  const [showBuildings, setShowBuildings] = useState(false)
  const [showWater, setShowWater] = useState(false)
  const [showSettlements, setShowSettlements] = useState(false)
  const [showFacilities, setShowFacilities] = useState(false)
  const [showSatelliteBasemap, setShowSatelliteBasemap] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/osm/context', { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json()
        if (!response.ok) {
          throw new Error(payload.error || `OSM context request failed (HTTP ${response.status}).`)
        }
        if (payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) {
          throw new Error('OSM context service returned invalid GeoJSON.')
        }
        setContext(payload)
      })
      .catch((error) => {
        if (error.name !== 'AbortError') {
          setContextError(error.message || 'OSM road and settlement context is unavailable.')
        }
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/flood/geojson', { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 404) return null
        const payload = await response.json()
        if (!response.ok) {
          throw new Error(payload.error || `Flood GeoJSON request failed (HTTP ${response.status}).`)
        }
        return validateFeatureCollection(payload)
      })
      .then((payload) => {
        if (payload) {
          setFloodGeoJson(payload)
          setFloodFileName('outputs/flood_extent.geojson')
          onFloodAssessmentChange?.({ geojson: payload, fileName: 'outputs/flood_extent.geojson', uploadedAt: null, source: 'server' })
        }
      })
      .catch((error) => {
        if (error.name !== 'AbortError') {
          setGeoJsonError(error.message || 'Unable to load processed flood GeoJSON.')
        }
      })
    return () => controller.abort()
  }, [])

  const roads = useMemo(
    () => context && collection(context.features.filter((feature) => feature.properties?.kind === 'road')),
    [context],
  )
  const settlements = useMemo(
    () => context && collection(context.features.filter((feature) => feature.properties?.kind === 'settlement')),
    [context],
  )
  const buildings = useMemo(
    () => context && collection(context.features.filter((feature) => feature.properties?.kind === 'building')),
    [context],
  )
  const water = useMemo(
    () => context && collection(context.features.filter((feature) =>
      feature.properties?.kind === 'waterway' || feature.properties?.kind === 'waterbody')),
    [context],
  )
  const facilities = useMemo(
    () => context && collection(context.features.filter((feature) => feature.properties?.kind === 'facility')),
    [context],
  )

  useEffect(() => {
    onOsmFeaturesChange?.(context?.features || null)
  }, [context, onOsmFeaturesChange])

  async function loadFloodGeoJson(event) {
    const file = event.target.files?.[0]
    setGeoJsonError('')
    setFloodGeoJson(null)
    setFloodFileName('')
    onFloodAssessmentChange?.(null)
    if (!file) return
    if (file.size > 15 * 1024 * 1024) {
      setGeoJsonError('GeoJSON exceeds the 15 MB browser display limit.')
      event.target.value = ''
      return
    }

    try {
      const parsed = JSON.parse(await file.text())
      const validated = validateFloodAssessmentGeoJson(parsed)
      setFloodGeoJson(validated)
      setFloodFileName(file.name)
      onFloodAssessmentChange?.({ geojson: validated, fileName: file.name, uploadedAt: new Date().toISOString() })
    } catch (error) {
      setGeoJsonError(error.message || 'Unable to read the selected GeoJSON.')
      event.target.value = ''
    }
  }

  return (
    <section className="panel map-panel" aria-labelledby="map-title">
      <div className="panel-heading">
        <div>
          <div className="section-eyebrow">OPENSTREETMAP Â· UMARGAM, VALSAD, GUJARAT</div>
          <h2 id="map-title">Study area &amp; geospatial results</h2>
        </div>
        <span className="map-live-badge">REAL MAP Â· NO FLOOD DETECTIONS</span>
      </div>

      <div className="map-layer-toolbar" aria-label="Map layer controls">
        <label><input type="checkbox" checked={showAoi} onChange={(event) => setShowAoi(event.target.checked)} /> Study area</label>
        <label><input type="checkbox" checked={showFlood} disabled={!floodGeoJson} onChange={(event) => setShowFlood(event.target.checked)} /> Flood GeoJSON</label>
        <label><input type="checkbox" checked={showRoads} disabled={!roads?.features.length} onChange={(event) => setShowRoads(event.target.checked)} /> OSM roads</label>
        <label><input type="checkbox" checked={showBuildings} disabled={!buildings?.features.length} onChange={(event) => setShowBuildings(event.target.checked)} /> OSM buildings</label>
        <label><input type="checkbox" checked={showWater} disabled={!water?.features.length} onChange={(event) => setShowWater(event.target.checked)} /> OSM water / rivers</label>
        <label><input type="checkbox" checked={showSettlements} disabled={!settlements?.features.length} onChange={(event) => setShowSettlements(event.target.checked)} /> OSM settlements</label>
        <label><input type="checkbox" checked={showFacilities} disabled={!facilities?.features.length} onChange={(event) => setShowFacilities(event.target.checked)} /> Mapped facilities</label>
        <label title="Public Esri imagery basemap; not a Copernicus Sentinel product">
          <input type="checkbox" checked={showSatelliteBasemap} onChange={(event) => setShowSatelliteBasemap(event.target.checked)} />
          Public satellite basemap
        </label>
        <label className="geojson-upload">
          Load flood GeoJSON
          <input type="file" accept=".json,.geojson,application/geo+json,application/json" onChange={loadFloodGeoJson} />
        </label>
      </div>

      <div className="map-visual leaflet-map-visual" aria-label="Interactive map of the Umargam study area">
        <MapContainer
          center={[aoi.centre.latitude, aoi.centre.longitude]}
          zoom={13}
          scrollWheelZoom={false}
          preferCanvas
          className="leaflet-map"
        >
          <TileLoadMonitor onError={setTileError} onSuccess={() => setTileError('')} />
          {!showSatelliteBasemap ? (
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              eventHandlers={{
                tileerror: () => setTileError('OpenStreetMap tiles could not be loaded. Check internet access or switch to the public satellite basemap.'),
                load: () => setTileError(''),
              }}
            />
          ) : (
            <TileLayer
              attribution='Tiles &copy; Esri - Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              eventHandlers={{
                tileerror: () => setTileError('Public satellite basemap tiles could not be loaded. Check internet access or switch back to OpenStreetMap.'),
                load: () => setTileError(''),
              }}
            />
          )}
          <ScaleControl metric />
          <MapLayers
            showAoi={showAoi}
            showFlood={showFlood}
            floodGeoJson={floodGeoJson}
            selectedRiskFeature={selectedRiskFeature}
            rescueFacilities={rescueFacilities}
            showRoads={showRoads}
            roads={roads}
            showBuildings={showBuildings}
            buildings={buildings}
            showWater={showWater}
            water={water}
            showSettlements={showSettlements}
            settlements={settlements}
            showFacilities={showFacilities}
            facilities={facilities}
          />
        </MapContainer>
        {!floodGeoJson && (
          <div className="map-no-results">No processed flood polygons. Upload a GeoJSON result to inspect it.</div>
        )}
        {tileError && (
          <div className="map-tile-error" role="status">{tileError}</div>
        )}
      </div>
      <div className="map-meta">
        <span>
          {aoi.centre.latitude.toFixed(5)}, {aoi.centre.longitude.toFixed(5)} Â· AOI is an approximate working buffer
        </span>
        <span>{context
          ? `${roads.features.length} roads Â· ${buildings.features.length} buildings Â· ${water.features.length} water features Â· ${settlements.features.length} settlements Â· ${facilities.features.length} facilities`
          : contextError || 'Loading OSM contextâ€¦'}</span>
      </div>
      <div className="map-meta map-source-meta">
        <span>
          AOI: <a href={aoi.provenance.placeSourceUrl} target="_blank" rel="noreferrer">OpenStreetMap place source</a>
          {' Â· '}NavIC: unavailable (no compatible receiver)
        </span>
        <span>{floodGeoJson ? 'Flood GeoJSON loaded Â· provenance not independently verified' : 'Flood extent: not loaded (search/upload or place outputs/flood_extent.geojson)'}</span>
      </div>
      {geoJsonError && <p className="map-upload-error" role="alert">{geoJsonError}</p>}
      {floodFileName && !geoJsonError && (
        <p className="map-upload-status" role="status">Loaded flood assessment: <strong>{floodFileName}</strong> · Uploaded assessment data, not verified satellite detection.</p>
      )}
      {contextError && <p className="map-upload-error" role="status">OSM context unavailable: {contextError}</p>}
      <SatelliteSearchPanel />
    </section>
  )
}
