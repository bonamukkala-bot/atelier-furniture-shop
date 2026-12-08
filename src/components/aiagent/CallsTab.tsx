import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useToast } from '../../context/ToastContext'
import {
  AI_AGENT_COLORS,
  formatDurationMmSs,
  formatIstDateTime,
  getDateRangeStartIso,
  getStatusBadgeStyle,
  maskPhone,
  type DateRangeOption,
  type VoiceConversation,
} from '../../lib/aiAgentUtils'
import CallDetail from './CallDetail'

interface CallsTabProps {
  dateRange: DateRangeOption
}

type OutcomeFilter = 'all' | 'resolved' | 'escalated' | 'unresolved'

const CALL_LIST_COLUMNS =
  'id, call_ref, caller_last10, customer_name, status, summary, started_at, duration_seconds, language, audio_url, created_at'

export default function CallsTab({ dateRange }: CallsTabProps) {
  const { showToast } = useToast()
  const [calls, setCalls] = useState<VoiceConversation[]>([])
  const [loading, setLoading] = useState(true)
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCall, setSelectedCall] = useState<VoiceConversation | null>(null)

  const fetchCalls = useCallback(async () => {
    try {
      const rangeStart = getDateRangeStartIso(dateRange)
      let query = supabase
        .from('voice_conversations')
        .select(CALL_LIST_COLUMNS)
        .order('created_at', { ascending: false })
        .limit(200)

      if (rangeStart) {
        query = query.gte('created_at', rangeStart)
      }

      const { data, error } = await query
      if (error) throw error

      setCalls((data as VoiceConversation[]) ?? [])
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load calls', 'error')
    } finally {
      setLoading(false)
    }
  }, [dateRange, showToast])

  useEffect(() => {
    let cancelled = false

    async function runInitialFetch() {
      setLoading(true)
      try {
        const rangeStart = getDateRangeStartIso(dateRange)
        let query = supabase
          .from('voice_conversations')
          .select(CALL_LIST_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(200)

        if (rangeStart) {
          query = query.gte('created_at', rangeStart)
        }

        const { data, error } = await query
        if (cancelled) return
        if (error) throw error

        setCalls((data as VoiceConversation[]) ?? [])
      } catch (err) {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : 'Failed to load calls', 'error')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void runInitialFetch()
    return () => {
      cancelled = true
    }
  }, [dateRange, showToast])

  const filteredCalls = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return calls.filter((call) => {
      if (outcomeFilter !== 'all') {
        const status = (call.status || '').toLowerCase()
        if (status !== outcomeFilter) return false
      }

      if (q) {
        const name = (call.customer_name || '').toLowerCase()
        const digits = (call.caller_last10 || '').replace(/\D/g, '')
        const last4 = digits.slice(-4)
        const nameMatch = name.includes(q)
        const last4Match = last4.length > 0 && last4.includes(q)
        const digitsMatch = digits.length > 0 && digits.includes(q)
        if (!nameMatch && !last4Match && !digitsMatch) return false
      }

      return true
    })
  }, [calls, outcomeFilter, searchQuery])

  async function handleCallStatusUpdated(callId: string, newStatus: string) {
    setSelectedCall((prev) => (prev && prev.id === callId ? { ...prev, status: newStatus } : prev))
    await fetchCalls()
  }

  const outcomeOptions: { key: OutcomeFilter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'resolved', label: 'Resolved' },
    { key: 'escalated', label: 'Escalated' },
    { key: 'unresolved', label: 'Unresolved' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Filters */}
      <div
        style={{
          display: 'flex',
          gap: 12,
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {outcomeOptions.map((opt) => {
            const active = outcomeFilter === opt.key
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setOutcomeFilter(opt.key)}
                style={{
                  padding: '8px 14px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: active ? AI_AGENT_COLORS.cream : AI_AGENT_COLORS.muted,
                  background: active ? AI_AGENT_COLORS.brown : '#fff',
                  border: `1px solid ${active ? AI_AGENT_COLORS.brown : AI_AGENT_COLORS.border}`,
                  borderRadius: 2,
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

        <div style={{ flex: '1 1 220px', maxWidth: 320 }}>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name or last 4 digits..."
            style={{
              width: '100%',
              border: `1px solid ${AI_AGENT_COLORS.border}`,
              background: '#fff',
              color: AI_AGENT_COLORS.ink,
              padding: '9px 14px',
              fontSize: 13,
              borderRadius: 2,
              fontFamily: 'Inter, sans-serif',
              outline: 'none',
            }}
            onFocus={(e) => (e.currentTarget.style.borderColor = AI_AGENT_COLORS.gold)}
            onBlur={(e) => (e.currentTarget.style.borderColor = AI_AGENT_COLORS.border)}
          />
        </div>
      </div>

      {/* Table */}
      <div className="admin-content-card" style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: '32px 20px', textAlign: 'center', color: AI_AGENT_COLORS.muted, fontSize: 13 }}>
            Loading calls...
          </div>
        ) : calls.length === 0 ? (
          <div style={{ padding: '36px 20px', textAlign: 'center' }}>
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, fontFamily: 'Inter, sans-serif', margin: 0 }}>
              No calls in this range yet. Calls appear here a minute after they end.
            </p>
          </div>
        ) : filteredCalls.length === 0 ? (
          <div style={{ padding: '36px 20px', textAlign: 'center' }}>
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, fontFamily: 'Inter, sans-serif', margin: 0 }}>
              No calls match your filters.
            </p>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontFamily: 'Inter, sans-serif',
                minWidth: '580px',
              }}
            >
              <thead>
                <tr style={{ background: AI_AGENT_COLORS.cream, borderBottom: `1px solid ${AI_AGENT_COLORS.border}` }}>
                  <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: AI_AGENT_COLORS.muted }}>
                    Date and time
                  </th>
                  <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: AI_AGENT_COLORS.muted }}>
                    Caller
                  </th>
                  <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: AI_AGENT_COLORS.muted }}>
                    Duration
                  </th>
                  <th style={{ padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: AI_AGENT_COLORS.muted }}>
                    Outcome
                  </th>
                  <th style={{ padding: '12px 16px', textAlign: 'right', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: AI_AGENT_COLORS.muted }}>
                    Audio
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredCalls.map((call) => {
                  const callerDisplay =
                    call.customer_name && call.customer_name.trim()
                      ? call.customer_name.trim()
                      : maskPhone(call.caller_last10)
                  const badge = getStatusBadgeStyle(call.status)
                  const hasAudio = Boolean(call.audio_url && call.audio_url.trim())

                  return (
                    <tr
                      key={call.id}
                      onClick={() => setSelectedCall(call)}
                      style={{
                        borderBottom: `1px solid ${AI_AGENT_COLORS.border}`,
                        cursor: 'pointer',
                        transition: 'background 0.15s',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = AI_AGENT_COLORS.cream)}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <td style={{ padding: '12px 16px', fontSize: 13, color: AI_AGENT_COLORS.muted, whiteSpace: 'nowrap' }}>
                        {formatIstDateTime(call.started_at || call.created_at)}
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: 13, color: AI_AGENT_COLORS.ink, fontWeight: 500, wordBreak: 'break-word' }}>
                        {callerDisplay}
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: 13, color: AI_AGENT_COLORS.brown, whiteSpace: 'nowrap' }}>
                        {formatDurationMmSs(call.duration_seconds)}
                      </td>
                      <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 10px',
                            borderRadius: 12,
                            fontSize: 11,
                            fontWeight: 600,
                            background: badge.background,
                            color: badge.color,
                            border: badge.border,
                          }}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                        {hasAudio && (
                          <span title="Audio recording available" style={{ display: 'inline-flex', color: AI_AGENT_COLORS.brown }}>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-label="Recording available">
                              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                            </svg>
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <CallDetail
        call={selectedCall}
        onClose={() => setSelectedCall(null)}
        onStatusUpdated={handleCallStatusUpdated}
      />
    </div>
  )
}
