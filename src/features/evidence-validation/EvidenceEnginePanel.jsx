import { useEffect, useMemo, useRef, useState } from 'react'
import { validateFeatureCollection } from '../geospatial/geoJson.js'

function collectPositions(coordinates, out = []) {
  if (!Array.isArray(coordinates)) return out
  if (typeof coordinates[0] === 'number') {
    out.push([coordinates[0], coordinates[1]])
    return out
  }
  for (const child of coordinates) collectPositions(child, out)
  return out
}

function bboxFromGeoJson(geojson) {
  const positions = []
  for (const feature of geojson?.features || []) collectPositions(feature.geometry?.coordinates, positions)
  if (!positions.length) return null
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity
  for (const [lon, lat] of positions) {
    if (lon < minLon) minLon = lon
    if (lat < minLat) minLat = lat
    if (lon > maxLon) maxLon = lon
    if (lat > maxLat) maxLat = lat
  }
  const lonPad = Math.max((maxLon - minLon) * 0.15, 0.002)
  const latPad = Math.max((maxLat - minLat) * 0.15, 0.002)
  return { minLon: minLon - lonPad, minLat: minLat - latPad, maxLon: maxLon + lonPad, maxLat: maxLat + latPad }
}

function project([lon, lat], bbox, width, height) {
  const x = ((lon - bbox.minLon) / (bbox.maxLon - bbox.minLon || 1)) * width
  const y = height - ((lat - bbox.minLat) / (bbox.maxLat - bbox.minLat || 1)) * height
  return [x, y]
}

function pathFromGeometry(geometry, bbox, width, height) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates
      : []
  return polygons.map((rings) => rings.map((ring) => ring.map((point, index) => {
    const [x, y] = project(point, bbox, width, height)
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`
  }).join(' ') + ' Z').join(' ')).join(' ')
}

function areaFromRing(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0
  let sum = 0
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [lon1, lat1] = ring[i]
    const [lon2, lat2] = ring[i + 1]
    const meanLat = ((lat1 + lat2) / 2) * Math.PI / 180
    const x1 = lon1 * 111320 * Math.cos(meanLat)
    const y1 = lat1 * 110540
    const x2 = lon2 * 111320 * Math.cos(meanLat)
    const y2 = lat2 * 110540
    sum += x1 * y2 - x2 * y1
  }
  return Math.abs(sum) / 2
}

function estimateAreaM2(geojson) {
  let fromProps = 0
  let hasProps = false
  let computed = 0
  for (const feature of geojson?.features || []) {
    const propArea = Number(feature?.properties?.estimated_area_m2)
    if (Number.isFinite(propArea)) { fromProps += propArea; hasProps = true }
    const geometry = feature?.geometry
    const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates]
      : geometry?.type === 'MultiPolygon' ? geometry.coordinates
        : []
    for (const rings of polygons) {
      if (rings[0]) computed += areaFromRing(rings[0])
      for (let i = 1; i < rings.length; i += 1) computed -= areaFromRing(rings[i])
    }
  }
  return { m2: hasProps ? fromProps : Math.max(computed, 0), source: hasProps ? 'feature properties' : 'estimated from geometry' }
}

function formatArea(m2) {
  if (!Number.isFinite(m2) || m2 <= 0) return '0 m²'
  if (m2 >= 1_000_000) return `${(m2 / 1_000_000).toFixed(3)} km²`
  if (m2 >= 10_000) return `${(m2 / 10_000).toFixed(2)} ha`
  return `${Math.round(m2).toLocaleString()} m²`
}

function pickMeta(features) {
  const props = features.find((f) => f?.properties)?.properties || {}
  return {
    source: props.source || props.image_product_identifier || 'Unknown source',
    preDate: props.pre_acquisition_timestamp || 'Not provided',
    postDate: props.acquisition_timestamp || props.post_acquisition_timestamp || 'Not provided',
    confidence: props.mean_probability ?? props.confidence,
    model: props.model_version || props.detection_type || 'Not specified',
    status: props.data_status || 'Unknown',
  }
}

function ComparisonPanel({ title, subtitle, geojson, bbox, highlight }) {
  const width = 320
  const height = 220
  const paths = (geojson?.features || []).map((feature, index) => ({
    d: pathFromGeometry(feature.geometry, bbox, width, height),
    key: feature.properties?.id || index,
  })).filter((p) => p.d)
  return (
    <div className="evidence-compare-panel">
      <div className="evidence-compare-head">
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="evidence-svg" role="img" aria-label={title}>
        <rect x="0" y="0" width={width} height={height} fill="#0d1719" />
        <g stroke="rgba(111,139,144,0.18)" strokeWidth="1">
          {[0, 1, 2, 3, 4].map((i) => <line key={`v${i}`} x1={(i * width) / 4} y1="0" x2={(i * width) / 4} y2={height} />)}
          {[0, 1, 2, 3, 4].map((i) => <line key={`h${i}`} x1="0" y1={(i * height) / 4} x2={width} y2={(i * height) / 4} />)}
        </g>
        <rect x="8" y="8" width={width - 16} height={height - 16} fill="none" stroke="rgba(86,211,163,0.35)" strokeDasharray="6 4" />
        {paths.map((path) => (
          <path key={path.key} d={path.d} fill={highlight ? 'rgba(70,185,209,0.35)' : 'none'} stroke={highlight ? '#46b9d1' : 'rgba(220,229,230,0.55)'} strokeWidth={highlight ? 2 : 1.5} />
        ))}
        {!paths.length && <text x={width / 2} y={height / 2} fill="#829194" fontSize="12" textAnchor="middle">No detection overlay</text>}
      </svg>
    </div>
  )
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size'
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`
  return `${bytes} B`
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Unable to load uploaded image.'))
    img.src = url
  })
}

function ImageMetadata({ label, image, date, source }) {
  return (
    <dl className="image-meta">
      <div><dt>{label} file</dt><dd>{image?.file?.name || 'Not uploaded'}</dd></div>
      <div><dt>{label} date</dt><dd>{date || 'Not supplied'}</dd></div>
      <div><dt>{label} source</dt><dd>{source || 'Not supplied'}</dd></div>
      <div><dt>{label} size</dt><dd>{image?.file ? formatBytes(image.file.size) : '—'}</dd></div>
      <div><dt>{label} dimensions</dt><dd>{image?.width && image?.height ? `${image.width} × ${image.height}px` : '—'}</dd></div>
    </dl>
  )
}

export default function EvidenceEnginePanel() {
  const [geojson, setGeojson] = useState(null)
  const [geoError, setGeoError] = useState('')
  const [geoLoading, setGeoLoading] = useState(false)

  const [beforeImage, setBeforeImage] = useState(null)
  const [afterImage, setAfterImage] = useState(null)
  const [beforeDate, setBeforeDate] = useState('')
  const [afterDate, setAfterDate] = useState('')
  const [beforeSource, setBeforeSource] = useState('')
  const [afterSource, setAfterSource] = useState('')
  const [imageError, setImageError] = useState('')
  const [viewMode, setViewMode] = useState('side-by-side')
  const [diffStats, setDiffStats] = useState(null)
  const changeCanvasRef = useRef(null)
  const beforeUrlRef = useRef(null)
  const afterUrlRef = useRef(null)

  async function loadFromApi() {
    setGeoLoading(true)
    setGeoError('')
    try {
      const response = await fetch('/api/flood/geojson')
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`)
      setGeojson(validateFeatureCollection(payload))
    } catch (e) {
      setGeoError(e.message || 'Unable to load processed flood GeoJSON.')
    } finally {
      setGeoLoading(false)
    }
  }

  async function onGeoUpload(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setGeoError('')
    try {
      const parsed = JSON.parse(await file.text())
      setGeojson(validateFeatureCollection(parsed))
    } catch (e) {
      setGeoError(e.message || 'Invalid GeoJSON file.')
    } finally {
      event.target.value = ''
    }
  }

  function onImageUpload(kind) {
    return async (event) => {
      const file = event.target.files?.[0]
      if (!file) return
      setImageError('')
      if (!file.type.startsWith('image/')) {
        setImageError('Please upload an image file (PNG, JPEG, TIFF preview, etc.).')
        event.target.value = ''
        return
      }
      const url = URL.createObjectURL(file)
      try {
        const img = await loadImage(url)
        const next = { file, url, width: img.naturalWidth, height: img.naturalHeight }
        if (kind === 'before') {
          if (beforeUrlRef.current) URL.revokeObjectURL(beforeUrlRef.current)
          beforeUrlRef.current = url
          setBeforeImage(next)
        } else {
          if (afterUrlRef.current) URL.revokeObjectURL(afterUrlRef.current)
          afterUrlRef.current = url
          setAfterImage(next)
        }
      } catch (e) {
        URL.revokeObjectURL(url)
        setImageError(e.message || 'Failed to load image.')
      } finally {
        event.target.value = ''
      }
    }
  }

  useEffect(() => {
    loadFromApi()
  }, [])

  useEffect(() => () => {
    if (beforeUrlRef.current) URL.revokeObjectURL(beforeUrlRef.current)
    if (afterUrlRef.current) URL.revokeObjectURL(afterUrlRef.current)
  }, [])

  useEffect(() => {
    let cancelled = false
    async function renderDiff() {
      setDiffStats(null)
      const canvas = changeCanvasRef.current
      if (!canvas || !beforeImage?.url || !afterImage?.url) return
      try {
        const [beforeImg, afterImg] = await Promise.all([loadImage(beforeImage.url), loadImage(afterImage.url)])
        if (cancelled) return
        const width = Math.max(1, Math.min(960, Math.max(beforeImg.naturalWidth, afterImg.naturalWidth)))
        const scale = width / Math.max(beforeImg.naturalWidth, afterImg.naturalWidth)
        const height = Math.max(1, Math.round(Math.max(beforeImg.naturalHeight, afterImg.naturalHeight) * scale))
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return

        const beforeCanvas = document.createElement('canvas')
        beforeCanvas.width = width
        beforeCanvas.height = height
        const bctx = beforeCanvas.getContext('2d', { willReadFrequently: true })
        bctx.drawImage(beforeImg, 0, 0, width, height)

        const afterCanvas = document.createElement('canvas')
        afterCanvas.width = width
        afterCanvas.height = height
        const actx = afterCanvas.getContext('2d', { willReadFrequently: true })
        actx.drawImage(afterImg, 0, 0, width, height)

        const beforeData = bctx.getImageData(0, 0, width, height)
        const afterData = actx.getImageData(0, 0, width, height)
        const output = actx.getImageData(0, 0, width, height)
        let changed = 0
        const total = width * height
        const threshold = 45
        for (let i = 0; i < output.data.length; i += 4) {
          const dr = Math.abs(beforeData.data[i] - afterData.data[i])
          const dg = Math.abs(beforeData.data[i + 1] - afterData.data[i + 1])
          const db = Math.abs(beforeData.data[i + 2] - afterData.data[i + 2])
          const dist = (dr + dg + db) / 3
          if (dist >= threshold) {
            changed += 1
            output.data[i] = 255
            output.data[i + 1] = Math.max(64, 255 - dist)
            output.data[i + 2] = 64
            output.data[i + 3] = 220
          } else {
            output.data[i] = Math.round(afterData.data[i] * 0.45)
            output.data[i + 1] = Math.round(afterData.data[i + 1] * 0.45)
            output.data[i + 2] = Math.round(afterData.data[i + 2] * 0.45)
            output.data[i + 3] = 230
          }
        }
        ctx.putImageData(output, 0, 0)
        if (!cancelled) {
          setDiffStats({
            width,
            height,
            changedPixels: changed,
            totalPixels: total,
            changedPercent: total ? (changed / total) * 100 : 0,
            threshold,
          })
        }
      } catch (e) {
        if (!cancelled) setImageError(e.message || 'Unable to compute visual change view.')
      }
    }
    renderDiff()
    return () => { cancelled = true }
  }, [beforeImage, afterImage])

  const features = geojson?.features || []
  const meta = useMemo(() => pickMeta(features), [features])
  const bbox = useMemo(() => bboxFromGeoJson(geojson), [geojson])
  const area = useMemo(() => estimateAreaM2(geojson), [geojson])
  const confidenceLabel = Number.isFinite(Number(meta.confidence))
    ? `${(Number(meta.confidence) * 100).toFixed(1)}%`
    : 'Not available'

  const imagePairReady = Boolean(beforeImage && afterImage)
  const imageSummary = imagePairReady ? {
    beforeFile: beforeImage.file.name,
    afterFile: afterImage.file.name,
    beforeDate: beforeDate || 'Not supplied',
    afterDate: afterDate || 'Not supplied',
    source: beforeSource || afterSource || 'Not supplied',
    changed: diffStats ? `${diffStats.changedPercent.toFixed(2)}% pixels above threshold` : 'Computing...',
  } : null

  return (
    <section className="panel evidence-panel" aria-labelledby="evidence-title">
      <div className="panel-heading">
        <div>
          <div className="section-eyebrow">EVIDENCE ENGINE · MVP</div>
          <h2 id="evidence-title">Before/after image comparison &amp; evidence</h2>
        </div>
      </div>

      <div className="evidence-report image-comparison-block">
        <div className="evidence-compare-head">
          <strong>Visual image comparison</strong>
          <span>Visual change analysis, not verified flood detection</span>
        </div>

        <div className="image-upload-grid">
          <label className="image-upload-field">
            <span>Before-event image</span>
            <input type="file" accept="image/*" onChange={onImageUpload('before')} />
          </label>
          <label className="image-upload-field">
            <span>After-event image</span>
            <input type="file" accept="image/*" onChange={onImageUpload('after')} />
          </label>
          <label className="image-upload-field">
            <span>Before date (optional)</span>
            <input type="date" value={beforeDate} onChange={(e) => setBeforeDate(e.target.value)} />
          </label>
          <label className="image-upload-field">
            <span>After date (optional)</span>
            <input type="date" value={afterDate} onChange={(e) => setAfterDate(e.target.value)} />
          </label>
          <label className="image-upload-field">
            <span>Before source (optional)</span>
            <input type="text" value={beforeSource} onChange={(e) => setBeforeSource(e.target.value)} placeholder="e.g. Sentinel-1 / user upload" />
          </label>
          <label className="image-upload-field">
            <span>After source (optional)</span>
            <input type="text" value={afterSource} onChange={(e) => setAfterSource(e.target.value)} placeholder="e.g. Sentinel-1 / user upload" />
          </label>
        </div>

        {imageError && <p className="map-upload-error" role="alert">{imageError}</p>}

        <div className="image-side-by-side">
          <figure className="image-frame">
            <figcaption>Before</figcaption>
            {beforeImage ? <img src={beforeImage.url} alt="Before event upload" /> : <div className="image-placeholder">Upload before-event image</div>}
          </figure>
          <figure className="image-frame">
            <figcaption>After</figcaption>
            {afterImage ? <img src={afterImage.url} alt="After event upload" /> : <div className="image-placeholder">Upload after-event image</div>}
          </figure>
        </div>

        <div className="view-toggle-row" role="group" aria-label="Image comparison view">
          {['side-by-side', 'before', 'after', 'change'].map((mode) => (
            <button
              key={mode}
              type="button"
              className={`quiet-button${viewMode === mode ? ' active-view' : ''}`}
              onClick={() => setViewMode(mode)}
            >
              {mode === 'side-by-side' ? 'Side by side' : mode.charAt(0).toUpperCase() + mode.slice(1)}
            </button>
          ))}
        </div>

        <div className="focused-view">
          {viewMode === 'side-by-side' && (
            <p className="panel-empty-state">Side-by-side view is shown above. Select Before, After, or Change for a focused view.</p>
          )}
          {viewMode === 'before' && (
            <figure className="image-frame focused-frame">
              <figcaption>Before view</figcaption>
              {beforeImage ? <img src={beforeImage.url} alt="Before event focused view" /> : <div className="image-placeholder">Upload before-event image</div>}
            </figure>
          )}
          {viewMode === 'after' && (
            <figure className="image-frame focused-frame">
              <figcaption>After view</figcaption>
              {afterImage ? <img src={afterImage.url} alt="After event focused view" /> : <div className="image-placeholder">Upload after-event image</div>}
            </figure>
          )}
          {viewMode === 'change' && (
            <figure className="image-frame focused-frame">
              <figcaption>Change view (visual change analysis, not verified flood detection)</figcaption>
              {imagePairReady ? <canvas ref={changeCanvasRef} className="change-canvas" /> : <div className="image-placeholder">Upload both before and after images to compute change view</div>}
              {diffStats && <div className="diff-stats">Changed pixels: {diffStats.changedPixels.toLocaleString()} / {diffStats.totalPixels.toLocaleString()} ({diffStats.changedPercent.toFixed(2)}%) · threshold {diffStats.threshold}</div>}
            </figure>
          )}
        </div>

        <div className="image-metadata-grid">
          <ImageMetadata label="Before" image={beforeImage} date={beforeDate} source={beforeSource} />
          <ImageMetadata label="After" image={afterImage} date={afterDate} source={afterSource} />
        </div>

        <div className="evidence-report image-summary-report">
          <h3>Image evidence summary</h3>
          {imageSummary ? (
            <dl className="assessment-meta">
              <div><dt>Comparison type</dt><dd>Visual change analysis (not verified flood detection)</dd></div>
              <div><dt>Before image</dt><dd>{imageSummary.beforeFile}</dd></div>
              <div><dt>After image</dt><dd>{imageSummary.afterFile}</dd></div>
              <div><dt>Before date</dt><dd>{imageSummary.beforeDate}</dd></div>
              <div><dt>After date</dt><dd>{imageSummary.afterDate}</dd></div>
              <div><dt>Source</dt><dd>{imageSummary.source}</dd></div>
              <div><dt>Change highlight</dt><dd>{imageSummary.changed}</dd></div>
              <div><dt>Method</dt><dd>Pixel-difference highlight over after image; requires human review and does not confirm floodwater.</dd></div>
            </dl>
          ) : (
            <p className="panel-empty-state">Upload before and after images to generate an image evidence summary.</p>
          )}
        </div>
      </div>

      <div className="evidence-report">
        <div className="panel-heading compact-heading">
          <div>
            <div className="section-eyebrow">GEOJSON EVIDENCE · PRESERVED</div>
            <h3>GeoJSON detection evidence</h3>
          </div>
          <div className="evidence-actions">
            <label className="quiet-button evidence-upload">Load GeoJSON<input type="file" accept=".json,.geojson,application/geo+json,application/json" onChange={onGeoUpload} /></label>
            <button className="quiet-button" type="button" onClick={loadFromApi} disabled={geoLoading}>{geoLoading ? 'Loading…' : 'Refresh'}</button>
          </div>
        </div>

        {geoError && <p className="map-upload-error" role="alert">{geoError}</p>}

        <div className="evidence-comparison">
          <ComparisonPanel title="Pre-event baseline" subtitle={meta.preDate} geojson={geojson} bbox={bbox} highlight={false} />
          <ComparisonPanel title="Post-event detection" subtitle={meta.postDate} geojson={geojson} bbox={bbox} highlight={true} />
        </div>

        <div className="evidence-stats">
          <div className="assessment-fact"><span>Affected area</span><strong>{formatArea(area.m2)}</strong><small>{area.source}</small></div>
          <div className="assessment-fact"><span>Detection features</span><strong>{features.length}</strong><small>GeoJSON polygons/features</small></div>
          <div className="assessment-fact"><span>Confidence</span><strong>{confidenceLabel}</strong><small>{meta.model}</small></div>
          <div className="assessment-fact"><span>Data status</span><strong>{meta.status}</strong><small>Provenance not independently verified</small></div>
        </div>

        <div className="evidence-report">
          <h3>GeoJSON evidence report</h3>
          <dl className="assessment-meta">
            <div><dt>Source</dt><dd>{meta.source}</dd></div>
            <div><dt>Pre-event date</dt><dd>{meta.preDate}</dd></div>
            <div><dt>Post-event date</dt><dd>{meta.postDate}</dd></div>
            <div><dt>Confidence/model</dt><dd>{confidenceLabel} / {meta.model}</dd></div>
            <div><dt>Affected area</dt><dd>{formatArea(area.m2)} ({area.source})</dd></div>
            <div><dt>Visualization</dt><dd>Change overlay rendered from loaded flood GeoJSON; no simulated detections added.</dd></div>
          </dl>
        </div>
      </div>
    </section>
  )
}
