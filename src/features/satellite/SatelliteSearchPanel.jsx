import { useState } from 'react'
import { searchSatelliteProducts } from './SatelliteDataService.js'

const dateFields = [
  { name: 'preStart', label: 'Pre-event start' },
  { name: 'preEnd', label: 'Pre-event end' },
  { name: 'postStart', label: 'Post-event start' },
  { name: 'postEnd', label: 'Post-event end' },
]

function formatAcquisitionDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Acquisition date unavailable'
    : new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(date)
}

function ProductList({ phase, products }) {
  if (products.length === 0) {
    return <p className="satellite-empty">No Sentinel-1 GRD products found in this date range.</p>
  }

  return (
    <ul className="satellite-products">
      {products.map((product) => (
        <li className="satellite-product" key={product.id}>
          <div className="satellite-product-heading">
            <strong>{product.name}</strong>
            <span className="data-status-tag">REAL · CDSE</span>
          </div>
          <dl>
            <div><dt>Phase</dt><dd>{phase}</dd></div>
            <div><dt>Acquired</dt><dd>{formatAcquisitionDate(product.acquisitionDate)}</dd></div>
            <div><dt>Satellite / product</dt><dd>{product.platform} · {product.productType}</dd></div>
            <div><dt>Source</dt><dd>Copernicus Data Space Ecosystem</dd></div>
          </dl>
          {product.downloadAvailable ? (
            <a className="product-download" href={`/api/satellite/download/${encodeURIComponent(product.id)}`}>
              Download original product
            </a>
          ) : (
            <span className="product-unavailable">Download requires CDSE credentials</span>
          )}
        </li>
      ))}
    </ul>
  )
}

export default function SatelliteSearchPanel() {
  const [dates, setDates] = useState({
    preStart: '',
    preEnd: '',
    postStart: '',
    postEnd: '',
  })
  const [results, setResults] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  function updateDate(event) {
    setDates((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function search(event) {
    event.preventDefault()
    setError('')
    setResults(null)
    setLoading(true)
    try {
      const [pre, post] = await Promise.all([
        searchSatelliteProducts({
          startDate: dates.preStart,
          endDate: dates.preEnd,
          phase: 'pre',
        }),
        searchSatelliteProducts({
          startDate: dates.postStart,
          endDate: dates.postEnd,
          phase: 'post',
        }),
      ])
      setResults({ pre, post })
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Satellite catalogue search failed.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="satellite-search" aria-labelledby="satellite-search-title">
      <div className="satellite-search-heading">
        <div>
          <div className="section-eyebrow">COPERNICUS DATA SPACE · SENTINEL-1 GRD</div>
          <h3 id="satellite-search-title">Search acquisition catalogue</h3>
        </div>
        <span className="catalogue-live"><i /> Live catalogue · not demo data</span>
      </div>
      <form className="satellite-search-form" onSubmit={search}>
        {['pre', 'post'].map((phase) => (
          <fieldset key={phase}>
            <legend>{phase === 'pre' ? 'Pre-event window' : 'Post-event window'}</legend>
            {dateFields.filter((field) => field.name.startsWith(phase)).map((field) => (
              <label key={field.name}>
                <span>{field.label}</span>
                <input
                  type="date"
                  name={field.name}
                  value={dates[field.name]}
                  onChange={updateDate}
                  required
                />
              </label>
            ))}
          </fieldset>
        ))}
        <button className="quiet-button satellite-search-button" type="submit" disabled={loading}>
          {loading ? 'Searching catalogue…' : 'Search Sentinel-1 GRD'}
        </button>
      </form>
      <p className="satellite-aoi-note">
        Search is spatially limited to the Umargam working area. Catalogue results are metadata;
        search does not download imagery.
      </p>
      {error && <p className="satellite-error" role="alert">{error}</p>}
      {results && (
        <div className="satellite-results" aria-live="polite">
          <div>
            <h4>Pre-event products <span>{results.pre.products.length}</span></h4>
            <ProductList phase="Pre-event" products={results.pre.products} />
          </div>
          <div>
            <h4>Post-event products <span>{results.post.products.length}</span></h4>
            <ProductList phase="Post-event" products={results.post.products} />
          </div>
        </div>
      )}
    </section>
  )
}
