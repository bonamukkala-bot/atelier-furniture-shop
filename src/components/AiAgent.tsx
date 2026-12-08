import { useState } from 'react'
import { AI_AGENT_COLORS, type DateRangeOption } from '../lib/aiAgentUtils'
import OverviewTab from './aiagent/OverviewTab'
import CallsTab from './aiagent/CallsTab'

type AiAgentTab = 'overview' | 'requests' | 'tickets' | 'calls'

function AiAgent() {
  const [activeTab, setActiveTab] = useState<AiAgentTab>('overview')
  const [dateRange, setDateRange] = useState<DateRangeOption>('7d')

  const tabs: { key: AiAgentTab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'requests', label: 'New requests' },
    { key: 'tickets', label: 'Tickets' },
    { key: 'calls', label: 'Calls' },
  ]

  const dateRanges: { key: DateRangeOption; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: '7d', label: '7 days' },
    { key: '30d', label: '30 days' },
    { key: 'all', label: 'All' },
  ]

  return (
    <div style={{ maxWidth: '100%', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          marginBottom: 20,
        }}
      >
        <div>
          <h1 className="admin-section-title">AI Agent</h1>
          <p className="admin-section-sub" style={{ marginBottom: 0 }}>
            Voice assistant activity, booking requests, and customer tickets.
          </p>
        </div>

        {/* Shared Date-Range Control */}
        <div
          role="group"
          aria-label="Date range"
          style={{
            display: 'inline-flex',
            border: `1px solid ${AI_AGENT_COLORS.border}`,
            borderRadius: 2,
            background: '#fff',
            overflow: 'hidden',
          }}
        >
          {dateRanges.map((opt) => {
            const active = dateRange === opt.key
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setDateRange(opt.key)}
                style={{
                  padding: '8px 14px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: active ? AI_AGENT_COLORS.cream : AI_AGENT_COLORS.muted,
                  background: active ? AI_AGENT_COLORS.brown : 'transparent',
                  border: 'none',
                  borderRight: `1px solid ${AI_AGENT_COLORS.border}`,
                  cursor: 'pointer',
                  fontFamily: 'Inter, sans-serif',
                  transition: 'all 0.15s ease',
                }}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Tab Bar */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 24 }}>
        {tabs.map((tab) => {
          const active = activeTab === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              style={{
                padding: '9px 18px',
                fontSize: 12,
                fontWeight: 600,
                letterSpacing: '0.04em',
                color: active ? AI_AGENT_COLORS.cream : AI_AGENT_COLORS.muted,
                background: active ? AI_AGENT_COLORS.brown : '#fff',
                border: `1px solid ${AI_AGENT_COLORS.border}`,
                borderRadius: 2,
                cursor: 'pointer',
                fontFamily: 'Inter, sans-serif',
                transition: 'all 0.18s ease',
              }}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {activeTab === 'overview' ? (
        <OverviewTab dateRange={dateRange} />
      ) : activeTab === 'calls' ? (
        <CallsTab dateRange={dateRange} />
      ) : (
        <div className="admin-content-card" style={{ textAlign: 'center', padding: '40px 24px' }}>
          <p style={{ fontSize: 14, color: AI_AGENT_COLORS.muted, fontFamily: 'Inter, sans-serif', margin: 0 }}>
            Coming next
          </p>
        </div>
      )}
    </div>
  )
}

export default AiAgent
