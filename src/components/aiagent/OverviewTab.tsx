import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useToast } from '../../context/ToastContext'
import {
  AI_AGENT_COLORS,
  formatTalkTime,
  getDateRangeStartIso,
  type DateRangeOption,
} from '../../lib/aiAgentUtils'

interface OverviewTabProps {
  dateRange: DateRangeOption
}

interface OverviewStats {
  callsHandled: number
  bookingRequestsInRange: number
  resolvedRateLabel: string
  totalTalkTimeLabel: string
  totalLookups: number
  answeredLookups: number
  outcomeCounts: {
    resolved: number
    escalated: number
    unresolved: number
  }
  languages: { name: string; count: number; percent: number }[]
  waitingRequests: number
  openTickets: number
  resolvedTickets: number
}

interface StatCardProps {
  label: string
  value: number | string
  subtext?: string
  loading: boolean
  accent?: string
}

function OverviewCard({
  label,
  value,
  subtext,
  loading,
  accent = AI_AGENT_COLORS.gold,
}: StatCardProps) {
  return (
    <div
      style={{
        background: '#fff',
        border: `1px solid ${AI_AGENT_COLORS.border}`,
        borderRadius: 16,
        padding: '24px 20px 20px',
        boxShadow: '0 2px 12px rgba(74,55,40,0.06)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: accent }} />
      <div
        className="stat-card-value"
        style={{
          fontSize: 'clamp(1.35rem, 3vw, 2.25rem)',
          fontWeight: 700,
          lineHeight: 1.15,
          color: accent,
          fontFamily: 'Fraunces, serif',
        }}
      >
        {loading ? (
          <span
            style={{
              display: 'inline-block',
              width: 52,
              height: 32,
              background: 'linear-gradient(90deg, #E4DDD1 25%, #FAF7F2 50%, #E4DDD1 75%)',
              backgroundSize: '200% 100%',
              animation: 'shimmer 1.4s infinite',
              borderRadius: 4,
            }}
          />
        ) : (
          value
        )}
      </div>
      <div
        style={{
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: '0.06em',
          color: AI_AGENT_COLORS.muted,
          fontFamily: 'Inter, sans-serif',
        }}
      >
        {label}
      </div>
      {subtext && !loading && (
        <div
          style={{
            fontSize: 12,
            fontWeight: 500,
            color: AI_AGENT_COLORS.brown,
            fontFamily: 'Inter, sans-serif',
          }}
        >
          {subtext}
        </div>
      )}
    </div>
  )
}

export default function OverviewTab({ dateRange }: OverviewTabProps) {
  const { showToast } = useToast()
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<OverviewStats>({
    callsHandled: 0,
    bookingRequestsInRange: 0,
    resolvedRateLabel: '-',
    totalTalkTimeLabel: '0h 0m',
    totalLookups: 0,
    answeredLookups: 0,
    outcomeCounts: { resolved: 0, escalated: 0, unresolved: 0 },
    languages: [],
    waitingRequests: 0,
    openTickets: 0,
    resolvedTickets: 0,
  })

  useEffect(() => {
    let cancelled = false

    async function fetchOverview() {
      setLoading(true)
      try {
        const rangeStart = getDateRangeStartIso(dateRange)

        let convCountQuery = supabase
          .from('voice_conversations')
          .select('*', { count: 'exact', head: true })
        let convRowsQuery = supabase
          .from('voice_conversations')
          .select('status, duration_seconds, language')
          .order('created_at', { ascending: false })
          .limit(200)
        let reqRangeQuery = supabase
          .from('voice_order_requests')
          .select('*', { count: 'exact', head: true })
        let lookupsTotalQuery = supabase
          .from('voice_call_logs')
          .select('*', { count: 'exact', head: true })
        let lookupsAnsweredQuery = supabase
          .from('voice_call_logs')
          .select('*', { count: 'exact', head: true })
          .gt('orders_found', 0)

        if (rangeStart) {
          convCountQuery = convCountQuery.gte('created_at', rangeStart)
          convRowsQuery = convRowsQuery.gte('created_at', rangeStart)
          reqRangeQuery = reqRangeQuery.gte('created_at', rangeStart)
          lookupsTotalQuery = lookupsTotalQuery.gte('created_at', rangeStart)
          lookupsAnsweredQuery = lookupsAnsweredQuery.gte('created_at', rangeStart)
        }

        const [
          convCountRes,
          convRowsRes,
          reqRangeRes,
          lookupsTotalRes,
          lookupsAnsweredRes,
          waitingReqRes,
          openTicketsRes,
          resolvedTicketsRes,
        ] = await Promise.all([
          convCountQuery,
          convRowsQuery,
          reqRangeQuery,
          lookupsTotalQuery,
          lookupsAnsweredQuery,
          supabase
            .from('voice_order_requests')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'pending_review'),
          supabase
            .from('voice_tickets')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'open'),
          supabase
            .from('voice_tickets')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'resolved'),
        ])

        if (cancelled) return

        const firstError = [
          convCountRes.error,
          convRowsRes.error,
          reqRangeRes.error,
          lookupsTotalRes.error,
          lookupsAnsweredRes.error,
          waitingReqRes.error,
          openTicketsRes.error,
          resolvedTicketsRes.error,
        ].find(Boolean)

        if (firstError) {
          showToast(firstError.message || 'Failed to load AI agent overview', 'error')
        }

        const convRows = (convRowsRes.data ?? []) as {
          status: string | null
          duration_seconds: number | null
          language: string | null
        }[]

        let resolved = 0
        let escalated = 0
        let unresolved = 0
        let totalDurationSec = 0
        const langMap = new Map<string, number>()

        for (const row of convRows) {
          const s = (row.status || '').toLowerCase()
          if (s === 'resolved') resolved += 1
          else if (s === 'escalated') escalated += 1
          else if (s === 'unresolved') unresolved += 1

          if (typeof row.duration_seconds === 'number' && Number.isFinite(row.duration_seconds)) {
            totalDurationSec += row.duration_seconds
          }

          const rawLang = typeof row.language === 'string' ? row.language.trim() : ''
          if (rawLang) {
            langMap.set(rawLang, (langMap.get(rawLang) ?? 0) + 1)
          }
        }

        const callsHandled = convCountRes.count ?? convRows.length
        const sampleTotal = convRows.length
        const resolvedRateLabel =
          sampleTotal === 0 || callsHandled === 0
            ? '-'
            : `${Math.round((resolved / sampleTotal) * 100)}%`

        const langTotal = Array.from(langMap.values()).reduce((sum, n) => sum + n, 0)
        const languages = Array.from(langMap.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([name, count]) => ({
            name,
            count,
            percent: langTotal > 0 ? Math.round((count / langTotal) * 100) : 0,
          }))

        setStats({
          callsHandled,
          bookingRequestsInRange: reqRangeRes.count ?? 0,
          resolvedRateLabel,
          totalTalkTimeLabel: formatTalkTime(totalDurationSec),
          totalLookups: lookupsTotalRes.count ?? 0,
          answeredLookups: lookupsAnsweredRes.count ?? 0,
          outcomeCounts: { resolved, escalated, unresolved },
          languages,
          waitingRequests: waitingReqRes.count ?? 0,
          openTickets: openTicketsRes.count ?? 0,
          resolvedTickets: resolvedTicketsRes.count ?? 0,
        })
      } catch (err) {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : 'Failed to load AI agent overview', 'error')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void fetchOverview()
    return () => {
      cancelled = true
    }
  }, [dateRange, showToast])

  const outcomeTotal =
    stats.outcomeCounts.resolved + stats.outcomeCounts.escalated + stats.outcomeCounts.unresolved

  const outcomeRows = [
    {
      label: 'Resolved',
      count: stats.outcomeCounts.resolved,
      color: AI_AGENT_COLORS.greenBar,
      textColor: AI_AGENT_COLORS.greenText,
    },
    {
      label: 'Escalated',
      count: stats.outcomeCounts.escalated,
      color: AI_AGENT_COLORS.amberBar,
      textColor: AI_AGENT_COLORS.amberText,
    },
    {
      label: 'Unresolved',
      count: stats.outcomeCounts.unresolved,
      color: AI_AGENT_COLORS.redBar,
      textColor: AI_AGENT_COLORS.redText,
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* Row 1: Range Metrics */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 16,
        }}
      >
        <OverviewCard
          label="Calls handled"
          value={stats.callsHandled}
          loading={loading}
          accent={AI_AGENT_COLORS.brown}
        />
        <OverviewCard
          label="Booking requests"
          value={stats.bookingRequestsInRange}
          loading={loading}
          accent={AI_AGENT_COLORS.gold}
        />
        <OverviewCard
          label="Resolved rate"
          value={stats.resolvedRateLabel}
          loading={loading}
          accent={AI_AGENT_COLORS.greenBar}
        />
        <OverviewCard
          label="Total talk time"
          value={stats.totalTalkTimeLabel}
          loading={loading}
          accent={AI_AGENT_COLORS.ink}
        />
        <OverviewCard
          label="Order status lookups"
          value={stats.totalLookups}
          subtext={`${stats.answeredLookups} answered`}
          loading={loading}
          accent={AI_AGENT_COLORS.muted}
        />
      </div>

      {/* Row 2: Queue & Ticket Status Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 16,
        }}
      >
        <OverviewCard
          label="Booking requests waiting"
          value={stats.waitingRequests}
          loading={loading}
          accent={AI_AGENT_COLORS.gold}
        />
        <OverviewCard
          label="Open tickets"
          value={stats.openTickets}
          loading={loading}
          accent={AI_AGENT_COLORS.redBar}
        />
        <OverviewCard
          label="Resolved tickets"
          value={stats.resolvedTickets}
          loading={loading}
          accent={AI_AGENT_COLORS.greenBar}
        />
      </div>

      {/* Outcome Bars & Languages Spoken */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 20,
        }}
      >
        {/* Outcome Bars */}
        <div className="admin-content-card">
          <h2
            style={{
              fontFamily: 'Fraunces, serif',
              fontSize: 18,
              fontWeight: 400,
              color: AI_AGENT_COLORS.ink,
              margin: '0 0 16px',
            }}
          >
            Call outcomes
          </h2>
          {loading ? (
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, margin: 0 }}>
              Loading outcomes...
            </p>
          ) : outcomeTotal === 0 ? (
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, margin: 0 }}>
              No calls recorded for this date range yet.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {outcomeRows.map((item) => {
                const pct = outcomeTotal > 0 ? Math.round((item.count / outcomeTotal) * 100) : 0
                return (
                  <div key={item.label}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 13,
                        fontFamily: 'Inter, sans-serif',
                        marginBottom: 6,
                      }}
                    >
                      <span style={{ color: item.textColor, fontWeight: 600 }}>{item.label}</span>
                      <span style={{ color: AI_AGENT_COLORS.ink, fontWeight: 500 }}>
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div
                      style={{
                        height: 8,
                        background: AI_AGENT_COLORS.cream,
                        border: `1px solid ${AI_AGENT_COLORS.border}`,
                        borderRadius: 4,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: item.color,
                          transition: 'width 0.3s ease',
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Languages Spoken */}
        <div className="admin-content-card">
          <h2
            style={{
              fontFamily: 'Fraunces, serif',
              fontSize: 18,
              fontWeight: 400,
              color: AI_AGENT_COLORS.ink,
              margin: '0 0 16px',
            }}
          >
            Languages spoken
          </h2>
          {loading ? (
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, margin: 0 }}>
              Loading languages...
            </p>
          ) : stats.languages.length === 0 ? (
            <p style={{ fontSize: 13, color: AI_AGENT_COLORS.muted, margin: 0 }}>
              Not recorded yet
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {stats.languages.map((lang) => (
                <div key={lang.name}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 13,
                      fontFamily: 'Inter, sans-serif',
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ color: AI_AGENT_COLORS.ink, fontWeight: 500 }}>{lang.name}</span>
                    <span style={{ color: AI_AGENT_COLORS.muted, fontWeight: 500 }}>
                      {lang.count} ({lang.percent}%)
                    </span>
                  </div>
                  <div
                    style={{
                      height: 8,
                      background: AI_AGENT_COLORS.cream,
                      border: `1px solid ${AI_AGENT_COLORS.border}`,
                      borderRadius: 4,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${lang.percent}%`,
                        height: '100%',
                        background: AI_AGENT_COLORS.gold,
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
