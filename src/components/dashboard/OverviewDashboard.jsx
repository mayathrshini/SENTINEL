import { useMemo, useState } from 'react'
import Icon from '../ui/Icon.jsx'
import {
  filterZones,
  getAssessmentStatistics,
  getZoneById,
  getZoneDetections,
  getZoneRiskCategory,
  getZones,
} from '../../features/disaster-assessment/assessment.js'
import { DATA_STATUS_NOTICE } from '../../features/disaster-assessment/data/floodDemoData.js'
import DisasterMap from '../../features/geospatial/DisasterMap.jsx'
import EvidenceEnginePanel from '../../features/evidence-validation/EvidenceEnginePanel.jsx'
import { summarizeFloodAssessment } from '../../features/geospatial/floodAssessment.js'
import { assessFloodRisk } from '../../features/risk-assessment/riskPrioritization.js'
import { buildEmergencyResponsePlans } from '../../features/rescue-planning/responsePlanning.js'

const activity = []
const alerts = []
const recommendations = []

const detectionIcons = {
  person: 'people',
  building: 'buildings',
  vehicle: 'route',
  road: 'route',
  damage: 'assessment',
}

function formatNumber(value) {
  return value.toLocaleString('en-US')
}

function formatTimestamp(value) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function MetricCard({ label, value, detail, icon, tone }) {
  return (
    <article className="metric-card">
      <div className={`metric-icon ${tone}`}><Icon name={icon} size={19} /></div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      <div className="metric-detail">{detail}</div>
    </article>
  )
}

function formatMaybeNumber(value, digits = 2) {
  if (value === 'Not available' || value == null || value === '') return 'Not available'
  const num = Number(value)
  if (!Number.isFinite(num)) return String(value)
  return num.toFixed(digits)
}

function formatConfidence(value) {
  if (value === 'Not available' || value == null || value === '') return 'Not available'
  const num = Number(value)
  if (!Number.isFinite(num)) return String(value)
  return num <= 1 ? `${(num * 100).toFixed(1)}%` : num.toFixed(2)
}

function FloodAssessmentPanel({ assessment }) {
  const hasAssessment = Boolean(assessment)
  return (
    <section className="panel assessment-panel" aria-labelledby="flood-assessment-title">
      <div className="panel-heading compact-heading assessment-heading">
        <div>
          <div className="section-eyebrow">DISASTER ASSESSMENT · UPLOADED GEOJSON</div>
          <h2 id="flood-assessment-title">Flood assessment summary</h2>
        </div>
        <span className="data-status-tag">{hasAssessment ? 'UPLOADED · UNVERIFIED' : 'NO UPLOAD'}</span>
      </div>

      {!hasAssessment ? (
        <p className="assessment-empty">
          Upload a flood assessment GeoJSON from the map panel to calculate flooded area and visualize polygons.
          No mock flood data is displayed.
        </p>
      ) : (
        <div className="assessment-content">
          <div className="assessment-facts">
            <div className="assessment-fact">
              <span>Flooded area</span>
              <strong>{formatMaybeNumber(assessment.hectares, 2)} ha</strong>
              <small>{formatMaybeNumber(assessment.km2, 4)} km²</small>
            </div>
            <div className="assessment-fact">
              <span>Polygons / features</span>
              <strong>{assessment.polygonCount}</strong>
              <small>{assessment.featureCount} GeoJSON feature(s)</small>
            </div>
            <div className="assessment-fact">
              <span>Severity / confidence</span>
              <strong>{assessment.severity}</strong>
              <small>Confidence: {formatConfidence(assessment.confidence)}</small>
            </div>
          </div>

          <dl className="assessment-meta">
            <div><dt>Uploaded file</dt><dd>{assessment.fileName || 'Not available'}</dd></div>
            <div><dt>Source</dt><dd>{assessment.source}</dd></div>
            <div><dt>Assessment date</dt><dd>{assessment.assessmentDate}</dd></div>
            <div><dt>Traceability</dt><dd>Uploaded assessment data; not verified satellite detection.</dd></div>
          </dl>

          <div className="data-notice"><span className="status-dot" /> Click flood polygons on the map to inspect available properties. Missing values are shown as Not available.</div>
        </div>
      )}
    </section>
  )
}

function ZoneAssessmentPanel({ zone }) {
  if (!zone) {
    return (
      <section className="panel assessment-panel" aria-labelledby="assessment-title">
        <div className="panel-heading compact-heading">
          <div>
            <div className="section-eyebrow">ASSESSMENT DATA</div>
            <h2 id="assessment-title">No verified zone assessment</h2>
          </div>
        </div>
        <p className="assessment-empty">
          No verified zone-level assessment is available for this study area. Uploaded flood GeoJSON is shown in the flood assessment summary above; no people, buildings, or blocked roads are being inferred.
        </p>
      </section>
    )
  }

  const detections = getZoneDetections(zone.id)
  const risk = getZoneRiskCategory(zone)

  return (
    <section className="panel assessment-panel" aria-labelledby="assessment-title">
      <div className="panel-heading compact-heading assessment-heading">
        <div>
          <div className="section-eyebrow">SELECTED ZONE · {zone.id}</div>
          <h2 id="assessment-title">{zone.name} assessment</h2>
        </div>
        <span className={`badge risk-${risk.toLowerCase()} risk-badge`}><i />{risk}</span>
      </div>

      <div className="assessment-content">
        <div className="assessment-facts">
          <div className="assessment-fact">
            <span>People detected</span>
            <strong>{formatNumber(zone.peopleDetected)}</strong>
            <small>{zone.confirmedVictims} confirmed · {zone.unconfirmedVictims} unconfirmed</small>
          </div>
          <div className="assessment-fact">
            <span>Buildings affected</span>
            <strong>{formatNumber(zone.buildingsAffected)}</strong>
            <small>{zone.damageSeverity} damage severity</small>
          </div>
          <div className="assessment-fact">
            <span>Road accessibility</span>
            <strong className={`access-${zone.roadAccessibility.toLowerCase()}`}>{zone.roadAccessibility}</strong>
            <small>{zone.blockedRoads.length} blocked road{zone.blockedRoads.length === 1 ? '' : 's'}</small>
          </div>
        </div>

        <dl className="assessment-meta">
          <div><dt>Flood severity</dt><dd>{zone.floodSeverity}</dd></div>
          <div><dt>Coordinates</dt><dd>{zone.latitude.toFixed(4)}, {zone.longitude.toFixed(4)}</dd></div>
          <div><dt>Observed</dt><dd><time dateTime={zone.observedAt}>{formatTimestamp(zone.observedAt)}</time></dd></div>
          <div><dt>Source</dt><dd>{zone.source}</dd></div>
        </dl>

        {zone.blockedRoads.length > 0 && (
          <div className="blocked-road-list">
            <h3><Icon name="route" size={14} /> Blocked roads</h3>
            <ul>
              {zone.blockedRoads.map((road) => <li key={road.id}>{road.name}</li>)}
            </ul>
          </div>
        )}

        <div className="detection-heading">
          <h3>Detection records</h3>
          <span>{detections.length} observations</span>
        </div>
        <div className="detection-list">
          {detections.map((detection) => (
            <article className="detection-item" key={detection.id}>
              <span className={`detection-icon detection-${detection.objectType}`}>
                <Icon name={detectionIcons[detection.objectType]} size={14} />
              </span>
              <div className="detection-copy">
                <div className="detection-title">
                  <strong>{detection.objectType}</strong>
                  <span>{detection.id}</span>
                  <span className="detection-confidence">{Math.round(detection.confidence * 100)}%</span>
                </div>
                <p>{detection.description}{detection.victimStatus ? ` · ${detection.victimStatus}` : ''}</p>
                <div className="detection-meta">
                  <time dateTime={detection.observedAt}>{formatTimestamp(detection.observedAt)}</time>
                  <span>{detection.location.latitude.toFixed(4)}, {detection.location.longitude.toFixed(4)}</span>
                  <span>{detection.source}</span>
                </div>
              </div>
            </article>
          ))}
        </div>
        <div className="data-notice"><span className="status-dot" /> {DATA_STATUS_NOTICE}</div>
      </div>
    </section>
  )
}

function ZonesTable({ zones, selectedZoneId, onSelectZone }) {
  return (
    <section className="panel zones-panel" aria-labelledby="zones-title">
      <div className="panel-heading zones-heading">
        <div>
          <div className="section-eyebrow">PRIORITY AREAS · REAL RESULTS ONLY</div>
          <h2 id="zones-title">Affected zones</h2>
        </div>
        <span className="count-badge">{zones.length} zones</span>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Zone</th>
              <th scope="col">Risk / flood severity</th>
              <th scope="col">People</th>
              <th scope="col">Buildings</th>
              <th scope="col">Accessibility</th>
              <th scope="col">Evidence status</th>
            </tr>
          </thead>
          <tbody>
            {zones.map((zone) => {
              const risk = getZoneRiskCategory(zone)
              return (
                <tr className={zone.id === selectedZoneId ? 'selected-zone-row' : ''} key={zone.id}>
                  <td>
                    <button
                      className="zone-select-button"
                      type="button"
                      onClick={() => onSelectZone(zone.id)}
                      aria-pressed={zone.id === selectedZoneId}
                      aria-label={`Show ${zone.name} assessment`}
                    >
                      <span className="zone-name">{zone.name}</span>
                      <span className="zone-code">{zone.id}</span>
                    </button>
                  </td>
                  <td>
                    <span className={`badge risk-${risk.toLowerCase()}`}><i />{risk}</span>
                    <span className="severity-caption">{zone.floodSeverity}</span>
                  </td>
                  <td className="numeric-cell">{formatNumber(zone.peopleDetected)}</td>
                  <td className="numeric-cell">{formatNumber(zone.buildingsAffected)}</td>
                  <td><span className={`access-label access-${zone.roadAccessibility.toLowerCase()}`}>{zone.roadAccessibility}</span></td>
                  <td>
                    <span className={`badge evidence-${zone.evidenceStatus.toLowerCase().replaceAll(' ', '-')}`}>
                      {zone.evidenceStatus}
                    </span>
                  </td>
                </tr>
              )
            })}
            {zones.length === 0 && (
              <tr><td className="empty-table" colSpan="6">No real affected-zone records are available.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function ActivityPanel() {
  return (
    <section className="panel side-panel" aria-labelledby="activity-title">
      <div className="panel-heading compact-heading">
        <div>
          <div className="section-eyebrow">AGENT SERVICE · NOT CONNECTED</div>
          <h2 id="activity-title">Recent agent activity</h2>
        </div>
      </div>
      <div className="activity-list">
        {activity.map((item) => (
          <article className="activity-item" key={item.title}>
            <span className={`activity-icon ${item.tone}`}><Icon name={item.icon} size={15} /></span>
            <div className="activity-copy">
              <h3>{item.title}</h3>
              <p>{getZoneById(item.zoneId)?.name} · {item.detail}</p>
            </div>
            <time>{item.time}</time>
          </article>
        ))}
        {activity.length === 0 && <p className="panel-empty-state">No agent activity has been received.</p>}
      </div>
      <div className="panel-disclaimer">No agents are connected in this prototype.</div>
    </section>
  )
}

function AlertsPanel() {
  return (
    <section className="panel side-panel" aria-labelledby="alerts-title">
      <div className="panel-heading compact-heading">
        <div>
          <div className="section-eyebrow">EVIDENCE VALIDATION · NOT CONNECTED</div>
          <h2 id="alerts-title">Evidence alerts <span className="alert-count">{alerts.length}</span></h2>
        </div>
        <button className="icon-button small-icon-button" type="button" aria-label="More evidence alert options">···</button>
      </div>
      <div className="alert-list">
        {alerts.map((alert) => (
          <article className={`alert-item alert-${alert.tone}`} key={alert.type}>
            <span className="alert-icon"><Icon name="warning" size={16} /></span>
            <div className="alert-copy">
              <div className="alert-title-row"><h3>{alert.type}</h3><time>{alert.age}</time></div>
              <p><strong>{getZoneById(alert.zoneId)?.name}:</strong> {alert.description}</p>
            </div>
          </article>
        ))}
        {alerts.length === 0 && <p className="panel-empty-state">No evidence alerts are available.</p>}
      </div>
    </section>
  )
}

function RiskPrioritizationPanel({ assessment, osmFeatures, selectedId, onSelect }) {
  const analysis = useMemo(() => {
    if (!assessment?.geojson) return null
    return assessFloodRisk(assessment.geojson, osmFeatures)
  }, [assessment, osmFeatures])

  const selected = analysis?.ranked.find((item) => item.id === selectedId) || null

  return (
    <section className="panel side-panel recommendations-panel" aria-labelledby="risk-priority-title">
      <div className="panel-heading compact-heading">
        <div>
          <div className="section-eyebrow">RISK PRIORITIZATION · RULE-BASED</div>
          <h2 id="risk-priority-title">Priority response areas</h2>
        </div>
        <span className="draft-badge">EXPLAINABLE</span>
      </div>

      {!analysis ? (
        <p className="panel-empty-state">Upload a flood assessment GeoJSON to calculate explainable risk priorities. No fake data is generated.</p>
      ) : (
        <div className="risk-priority-content">
          <div className="risk-summary-grid" aria-label="Risk summary">
            {['Critical', 'High', 'Medium', 'Low'].map((category) => (
              <div className={`risk-summary-chip risk-chip-${category.toLowerCase()}`} key={category}>
                <span>{category}</span>
                <strong>{analysis.summary[category] || 0}</strong>
              </div>
            ))}
            <div className="risk-summary-chip risk-chip-insufficient">
              <span>Insufficient</span>
              <strong>{analysis.summary['Insufficient Evidence'] || 0}</strong>
            </div>
          </div>

          <div className="risk-method-note">
            Transparent rule-based scoring (0-100 when evidence sufficient): severity 0-25, confidence 0-15, flooded area 0-25, geographic exposure 0-25. Missing/insufficient evidence is labeled; no population/casualty/damage data is invented.
          </div>

          <div className="recommendation-list risk-priority-list">
            {analysis.ranked.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`recommendation-item risk-priority-item${selectedId === item.id ? ' recommendation-selected' : ''}`}
                onClick={() => onSelect?.(selectedId === item.id ? null : item)}
                aria-pressed={selectedId === item.id}
              >
                <span className="recommendation-number">{item.priority ?? '—'}</span>
                <span className="recommendation-copy">
                  <span className="recommendation-title">{item.category} · {item.evidence.geometryType}</span>
                  <span className="recommendation-detail">
                    {item.score !== null ? `Score ${item.score}/100` : 'Score not justified'} · {item.hectares.toFixed(2)} ha · {item.reasons[0]}
                  </span>
                </span>
                <span className={`recommendation-tag tag-${item.category === 'Critical' ? 'immediate' : item.category === 'High' ? 'urgent' : item.category === 'Medium' ? 'medium' : 'low'}`}>
                  {item.category === 'Insufficient Evidence' ? 'INSUFFICIENT' : item.category.toUpperCase()}
                </span>
              </button>
            ))}
          </div>

          {selected && (
            <div className="risk-detail">
              <h3>Selected priority area</h3>
              <dl className="assessment-meta">
                <div><dt>Priority / category</dt><dd>{selected.priority ?? 'Not assigned'} · {selected.category}</dd></div>
                <div><dt>Score</dt><dd>{selected.score !== null ? `${selected.score}/100` : 'Not justified due to insufficient evidence'}</dd></div>
                <div><dt>Affected area</dt><dd>{selected.hectares.toFixed(2)} ha ({selected.km2.toFixed(4)} km²)</dd></div>
                <div><dt>Why</dt><dd>{selected.reasons.join(' | ')}</dd></div>
                <div><dt>GeoJSON evidence</dt><dd>Severity: {String(selected.severity)}; Confidence: {String(selected.confidence)}; Properties: {Object.keys(selected.evidence.properties).length}</dd></div>
                <div><dt>Geographic exposure</dt><dd>{analysis.osmAvailable ? `Buildings ${selected.exposureCounts.buildings}, settlements ${selected.exposureCounts.settlements}, roads ${selected.exposureCounts.roads}, facilities ${selected.exposureCounts.facilities} (geometric intersection heuristic)` : 'OSM exposure unavailable'}</dd></div>
                <div><dt>Missing / limitations</dt><dd>{selected.missing.join(' | ')}</dd></div>
                <div><dt>Recommended action</dt><dd>{selected.recommendation}</dd></div>
              </dl>
            </div>
          )}
        </div>
      )}
      <div className="panel-disclaimer">Rule-based prioritization · requires human review · no population/casualty/damage inferred</div>
    </section>
  )
}

function RescuePlanningPanel({ assessment, osmFeatures, selectedId, onSelect }) {
  const plans = useMemo(() => {
    if (!assessment?.geojson) return []
    const analysis = assessFloodRisk(assessment.geojson, osmFeatures)
    return buildEmergencyResponsePlans({ riskAnalysis: analysis, osmFeatures })
  }, [assessment, osmFeatures])

  const selected = plans.find((p) => p.id === selectedId) || null

  return (
    <section className="panel rescue-panel" aria-labelledby="rescue-title">
      <div className="panel-heading">
        <div>
          <div className="section-eyebrow">EMERGENCY RESPONSE · EVIDENCE-BASED PLANNING</div>
          <h2 id="rescue-title">Rescue &amp; response planning</h2>
        </div>
        <span className="draft-badge">PLANNING ONLY</span>
      </div>

      {!assessment?.geojson ? (
        <p className="panel-empty-state">Upload a flood assessment GeoJSON to generate evidence-based response plans. No live dispatch or fake resources are shown.</p>
      ) : plans.length === 0 ? (
        <p className="panel-empty-state">No actionable response plans generated. Risk evidence may be insufficient; review risk prioritization details.</p>
      ) : (
        <div className="rescue-content">
          <div className="rescue-list">
            {plans.map((plan) => (
              <button
                key={plan.id}
                type="button"
                className={`rescue-plan-item${selectedId === plan.id ? ' selected' : ''}`}
                onClick={() => onSelect?.(selectedId === plan.id ? null : plan)}
                aria-pressed={selectedId === plan.id}
              >
                <div className="rescue-plan-head">
                  <span className="recommendation-number">{plan.priority ?? '—'}</span>
                  <strong>{plan.category}</strong>
                  <span>{plan.areaHa.toFixed(2)} ha</span>
                </div>
                <div className="rescue-plan-reason">{plan.reasons[0] || plan.recommendation}</div>
              </button>
            ))}
          </div>

          {selected && (
            <div className="rescue-detail">
              <h3>Priority zone response plan</h3>
              <dl className="assessment-meta">
                <div><dt>Priority / risk</dt><dd>{selected.priority ?? 'Not assigned'} · {selected.category} {selected.score !== null ? `(Score ${selected.score}/100)` : ''}</dd></div>
                <div><dt>Why prioritized</dt><dd>{selected.reasons.join(' | ')}</dd></div>
                <div><dt>Recommended actions</dt><dd>{selected.actions.map((a) => `${a.action} [${a.priority}]: ${a.reason}`).join(' || ')}</dd></div>
                <div><dt>Nearby facilities</dt><dd>{selected.nearbyFacilities.length ? selected.nearbyFacilities.map((f) => `${f.name} (${f.type}, ${f.amenity}, ${(f.distanceM/1000).toFixed(2)} km)`).join(' | ') : 'Unavailable in available OSM data within 5 km'}</dd></div>
                <div><dt>Road/accessibility</dt><dd>{selected.accessibility.status}. Intersecting roads: {selected.intersectingRoads.length ? selected.intersectingRoads.map((r) => `${r.name} (${r.highway})`).join(', ') : 'None detected by heuristic / unavailable'}. {selected.accessibility.note}</dd></div>
                <div><dt>Information gaps / verification</dt><dd>{selected.gaps.join(' | ')}</dd></div>
              </dl>
            </div>
          )}
        </div>
      )}
      <div className="panel-disclaimer">Recommendations are rule-based planning support using available GeoJSON/OSM data. Not live dispatch, not verified safe routes, and no invented facilities/resources.</div>
    </section>
  )
}

export default function OverviewDashboard({ search }) {
  const allZones = getZones()
  const [selectedZoneId, setSelectedZoneId] = useState(allZones[0]?.id ?? null)
  const [floodAssessment, setFloodAssessment] = useState(null)
  const [osmFeatures, setOsmFeatures] = useState(null)
  const [selectedRiskId, setSelectedRiskId] = useState(null)
  const statistics = getAssessmentStatistics(allZones)
  const visibleZones = filterZones(allZones, { query: search })
  const selectedZone =
    visibleZones.find((zone) => zone.id === selectedZoneId) ?? visibleZones[0] ?? null

  const confirmedAndUnconfirmed =
    statistics.confirmedVictims + statistics.unconfirmedVictims

  const assessmentSummary = useMemo(() => {
    if (!floodAssessment?.geojson) return null
    return summarizeFloodAssessment(floodAssessment.geojson, {
      fileName: floodAssessment.fileName,
      uploadedAt: floodAssessment.uploadedAt,
    })
  }, [floodAssessment])

  const selectedRiskFeature = useMemo(() => {
    if (!floodAssessment?.geojson || !selectedRiskId) return null
    const features = floodAssessment.geojson.features || []
    const index = features.findIndex((f, i) => String(f?.properties?.id || f?.id || `flood-feature-${i + 1}`) === selectedRiskId)
    if (index < 0) return null
    return { ...features[index], properties: { ...(features[index].properties || {}), __riskSelected: true } }
  }, [floodAssessment, selectedRiskId])

  const rescuePlans = useMemo(() => {
    if (!floodAssessment?.geojson) return []
    const analysis = assessFloodRisk(floodAssessment.geojson, osmFeatures)
    return buildEmergencyResponsePlans({ riskAnalysis: analysis, osmFeatures })
  }, [floodAssessment, osmFeatures])

  const selectedRescuePlan = useMemo(() => rescuePlans.find((p) => p.id === selectedRiskId) || null, [rescuePlans, selectedRiskId])

  return (
    <div className="dashboard-content" id="overview">
      <div className="page-intro">
        <div>
          <div className="section-eyebrow">
            {DATA_STATUS_NOTICE} <span className="intro-divider">/</span> FLOOD ASSESSMENT
          </div>
          <h2>Situation overview</h2>
          <p>Umargam, Valsad district, Gujarat · no verified flood assessment is currently loaded.</p>
        </div>
        <div className="incident-chip"><Icon name="water" size={16} /><span>Satellite study area</span><i /></div>
      </div>

      <section className="metrics-grid" aria-label="Incident summary">
        <MetricCard
          label="Affected zones"
          value={formatNumber(statistics.affectedZones)}
          detail={`${statistics.riskCounts.Critical} critical · ${statistics.riskCounts.High} high risk`}
          icon="assessment"
          tone="amber"
        />
        <MetricCard
          label="People detected"
          value={formatNumber(statistics.peopleDetected)}
          detail="No verified detections"
          icon="people"
          tone="blue"
        />
        <MetricCard
          label="Buildings affected"
          value={formatNumber(statistics.buildingsAffected)}
          detail="No real building observations"
          icon="buildings"
          tone="violet"
        />
        <MetricCard
          label="Blocked roads"
          value={formatNumber(statistics.blockedRoads)}
          detail="No verified route reports"
          icon="route"
          tone="red"
        />
      </section>

      <div className="primary-grid">
        <div className="map-activity-column">
          <DisasterMap
            onFloodAssessmentChange={(value) => {
              setFloodAssessment(value)
              setSelectedRiskId(null)
            }}
            onOsmFeaturesChange={setOsmFeatures}
            selectedRiskFeature={selectedRiskFeature}
            rescueFacilities={selectedRescuePlan?.nearbyFacilities || []}
          />
          <ActivityPanel />
        </div>
        <div className="assessment-stack">
          <FloodAssessmentPanel assessment={assessmentSummary} />
          <ZoneAssessmentPanel zone={selectedZone} />
        </div>
      </div>

      <RescuePlanningPanel
        assessment={floodAssessment}
        osmFeatures={osmFeatures}
        selectedId={selectedRiskId}
        onSelect={(item) => setSelectedRiskId(item?.id || null)}
      />

      <EvidenceEnginePanel />

      <div className="secondary-grid">
        <ZonesTable
          zones={visibleZones}
          selectedZoneId={selectedZone?.id}
          onSelectZone={setSelectedZoneId}
        />
        <div className="secondary-side">
          <AlertsPanel />
          <RiskPrioritizationPanel
            assessment={floodAssessment}
            osmFeatures={osmFeatures}
            selectedId={selectedRiskId}
            onSelect={(item) => setSelectedRiskId(item?.id || null)}
          />
        </div>
      </div>
    </div>
  )
}
