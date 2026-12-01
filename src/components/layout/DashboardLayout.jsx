import { useState } from 'react'
import Icon from '../ui/Icon.jsx'
import OverviewDashboard from '../dashboard/OverviewDashboard.jsx'

const navigation = [
  { label: 'Overview', icon: 'overview', id: 'overview' },
  { label: 'Disaster Assessment', icon: 'assessment', id: 'assessment' },
  { label: 'Evidence Intelligence', icon: 'evidence', id: 'evidence' },
  { label: 'Verification Requests', icon: 'verification', id: 'verification' },
  { label: 'Rescue Planning', icon: 'rescue', id: 'rescue' },
]

export default function DashboardLayout() {
  const [collapsed, setCollapsed] = useState(false)
  const [search, setSearch] = useState('')

  return (
    <div className={`workspace${collapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <a className="brand" href="#overview" aria-label="SENTINEL overview">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="sentinel" size={20} />
          </span>
          <span className="brand-name">SENTINEL</span>
        </a>

        <div className="nav-label">COMMAND</div>
        <nav>
          <ul className="nav-list">
            {navigation.map((item, index) => (
              <li key={item.id}>
                <a
                  className={`nav-link${index === 0 ? ' active' : ''}`}
                  href={`#${item.id}`}
                  aria-current={index === 0 ? 'page' : undefined}
                  title={collapsed ? item.label : undefined}
                >
                  <Icon name={item.icon} size={18} />
                  <span className="nav-link-label">{item.label}</span>
                  {index === 0 && <span className="nav-active-mark" />}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="nav-label nav-label-secondary">SYSTEM</div>
        <nav aria-label="System navigation">
          <a
            className="nav-link"
            href="#settings"
            title={collapsed ? 'Settings' : undefined}
          >
            <Icon name="settings" size={18} />
            <span className="nav-link-label">Settings</span>
          </a>
        </nav>

        <div className="sidebar-bottom">
          <div className="workspace-status">
            <span className="status-dot" />
            <span className="nav-link-label">Monitoring · no verified event</span>
          </div>
          <button
            className="collapse-button"
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <Icon name={collapsed ? 'expand' : 'collapse'} size={17} />
            <span className="nav-link-label">
              {collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            </span>
          </button>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="topbar-title">
            <span className="topbar-kicker">SENTINEL COMMAND</span>
            <h1>Overview</h1>
          </div>
          <div className="topbar-tools">
            <label className="search-field">
              <Icon name="search" size={17} />
              <input
                type="search"
                placeholder="Search zones, reports..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search affected zones"
              />
              <kbd>/</kbd>
            </label>
            <span className="emergency-status">
              <span className="emergency-pulse" />
              NO VERIFIED EVENT
            </span>
            <button className="icon-button notification-button" type="button" aria-label="Notifications, 3 unread">
              <Icon name="bell" size={19} />
              <span className="notification-count">3</span>
            </button>
            <div className="profile" aria-label="Operations coordinator">
              <span className="profile-avatar">OC</span>
              <span className="profile-label">Ops Control</span>
              <Icon name="chevron-down" size={15} />
            </div>
          </div>
        </header>

        <div className="dashboard-scroll">
          <OverviewDashboard search={search} />
          <footer className="dashboard-footer">
            <span>SENTINEL INCIDENT WORKSPACE</span>
            <span>REAL-DATA PIPELINE · NO FLOOD RESULTS LOADED</span>
          </footer>
        </div>
      </main>
    </div>
  )
}
