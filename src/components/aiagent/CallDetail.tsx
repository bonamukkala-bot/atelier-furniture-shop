import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useToast } from '../../context/ToastContext'
import {
  AI_AGENT_COLORS,
  formatDurationMmSs,
  formatInr,
  formatIstDateTime,
  formatTranscriptTime,
  getStatusBadgeStyle,
  type VoiceConversation,
  type VoiceOrderRequest,
} from '../../lib/aiAgentUtils'

interface CallDetailProps {
  call: VoiceConversation | null
  onClose: () => void
  onStatusUpdated: (callId: string, newStatus: string) => void | Promise<void>
}

interface TranscriptTurn {
  role: 'agent' | 'caller'
  text: string
  time: string | null
}

interface ExtractedDetailItem {
  label: string
  value: string
}

function isEmptyVariable(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (lower === 'na' || lower === 'n/a' || lower === 'not provided') return null
  return trimmed
}

function normalizeTranscript(raw: unknown): TranscriptTurn[] | string | null {
  if (raw === null || raw === undefined) return null

  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed ? trimmed : null
  }

  if (!Array.isArray(raw) || raw.length === 0) return null

  const turns: TranscriptTurn[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const rawText = typeof obj.text === 'string' ? obj.text.trim() : ''
    if (!rawText) continue
    const rawRole = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : ''
    const role: 'agent' | 'caller' =
      rawRole === 'agent' || rawRole === 'assistant' ? 'agent' : 'caller'
    const rawTime = typeof obj.time === 'string' && obj.time.trim() ? obj.time.trim() : null
    turns.push({ role, text: rawText, time: rawTime })
  }

  return turns.length > 0 ? turns : null
}

function getSentimentBadgeStyle(sentiment: string): {
  background: string
  color: string
  border: string
} {
  const s = sentiment.toLowerCase()
  if (s.includes('pos')) {
    return {
      background: AI_AGENT_COLORS.greenBg,
      color: AI_AGENT_COLORS.greenText,
      border: `1px solid ${AI_AGENT_COLORS.greenBorder}`,
    }
  }
  if (s.includes('neg')) {
    return {
      background: AI_AGENT_COLORS.redBg,
      color: AI_AGENT_COLORS.redText,
      border: `1px solid ${AI_AGENT_COLORS.redBorder}`,
    }
  }
  return {
    background: AI_AGENT_COLORS.neutralBg,
    color: AI_AGENT_COLORS.neutralText,
    border: `1px solid ${AI_AGENT_COLORS.neutralBorder}`,
  }
}

export default function CallDetail({ call, onClose, onStatusUpdated }: CallDetailProps) {
  if (!call) return null

  return (
    <CallDetailPanel
      key={call.id}
      call={call}
      onClose={onClose}
      onStatusUpdated={onStatusUpdated}
    />
  )
}

function CallDetailPanel({
  call,
  onClose,
  onStatusUpdated,
}: {
  call: VoiceConversation
  onClose: () => void
  onStatusUpdated: (callId: string, newStatus: string) => void | Promise<void>
}) {
  const { showToast } = useToast()
  const [loadingDetail, setLoadingDetail] = useState(true)
  const [transcript, setTranscript] = useState<unknown>(null)
  const [sentiment, setSentiment] = useState<string | null>(null)
  const [extractedDetails, setExtractedDetails] = useState<ExtractedDetailItem[]>([])
  const [bookingRequest, setBookingRequest] = useState<VoiceOrderRequest | null>(null)

  const [recordingLoading, setRecordingLoading] = useState(Boolean(call.call_ref?.trim()))
  const [recordingState, setRecordingState] = useState<'ready' | 'not_ready' | 'unavailable'>(
    call.call_ref?.trim() ? 'not_ready' : 'unavailable'
  )
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null)
  const [recordingReason, setRecordingReason] = useState<string | null>(
    call.call_ref?.trim() ? null : 'bad_call_ref'
  )
  const [recordingAvailableAt, setRecordingAvailableAt] = useState<string | null>(null)

  const [pendingStatus, setPendingStatus] = useState<'resolved' | 'escalated' | 'unresolved' | null>(null)
  const [updatingStatus, setUpdatingStatus] = useState(false)
  const statusLockRef = useRef(false)

  async function fetchRecordingStatus(callRef: string) {
    const { data, error } = await supabase.functions.invoke('voice-recording', {
      body: { call_ref: callRef },
    })

    if (error) {
      const ctx = (error as { context?: unknown }).context
      const httpStatus =
        ctx &&
        typeof ctx === 'object' &&
        'status' in ctx &&
        typeof (ctx as { status?: unknown }).status === 'number'
          ? (ctx as { status: number }).status
          : null
      const reason = httpStatus ? `function_error (${httpStatus})` : 'function_error'
      return { state: 'unavailable' as const, url: null, reason, availableAt: null }
    }

    if (!data || typeof data !== 'object') {
      return { state: 'unavailable' as const, url: null, reason: 'api_bad_json', availableAt: null }
    }

    const res = data as { status?: string; url?: string; reason?: string; available_at?: unknown }
    const reason =
      typeof res.reason === 'string' && res.reason.trim() ? res.reason.trim() : null
    const availableAt =
      typeof res.available_at === 'string' && res.available_at.trim()
        ? res.available_at.trim()
        : null

    if (res.status === 'ready' && typeof res.url === 'string' && res.url.startsWith('https://')) {
      return { state: 'ready' as const, url: res.url, reason: null, availableAt: null }
    }
    if (res.status === 'not_ready') {
      return { state: 'not_ready' as const, url: null, reason, availableAt }
    }
    return { state: 'unavailable' as const, url: null, reason, availableAt: null }
  }

  async function handleRetryRecording() {
    const ref = call.call_ref?.trim()
    if (!ref || recordingLoading) return
    setRecordingLoading(true)
    try {
      const outcome = await fetchRecordingStatus(ref)
      setRecordingState(outcome.state)
      setRecordingUrl(outcome.url)
      setRecordingReason(outcome.reason)
      setRecordingAvailableAt(outcome.availableAt)
    } catch {
      setRecordingState('unavailable')
      setRecordingUrl(null)
      setRecordingReason('function_error')
      setRecordingAvailableAt(null)
    } finally {
      setRecordingLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false

    async function loadDetail() {
      try {
        const ref = call.call_ref?.trim() || ''
        const transcriptPromise = supabase
          .from('voice_conversations')
          .select('transcript')
          .eq('id', call.id)
          .maybeSingle()

        const rawPromise = ref
          ? supabase
              .from('voice_webhook_raw')
              .select('payload')
              .filter('payload->>call_id', 'eq', ref)
              .limit(1)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null })

        const recordingPromise = ref
          ? fetchRecordingStatus(ref)
          : Promise.resolve({
              state: 'unavailable' as const,
              url: null,
              reason: 'bad_call_ref',
              availableAt: null,
            })

        const rawCaller = call.caller_last10?.trim() || ''
        const digitsCaller = rawCaller.replace(/\D/g, '')
        const callerKey = digitsCaller.length >= 10 ? digitsCaller.slice(-10) : rawCaller
        const anchorRaw = call.started_at || call.created_at
        const anchorMs = anchorRaw ? Date.parse(anchorRaw) : Number.NaN
        const twoHoursMs = 2 * 60 * 60 * 1000

        const bookingPromise =
          callerKey && Number.isFinite(anchorMs)
            ? supabase
                .from('voice_order_requests')
                .select(
                  'id, caller_last10, customer_name, product_id, product_name, quantity, unit_price, delivery_zone_id, delivery_fee, total, house_no, street_area, pincode, delivery_address, address_lat, address_lng, fee_to_confirm, transferred_to_owner, status, created_at'
                )
                .eq('caller_last10', callerKey)
                .gte('created_at', new Date(anchorMs - twoHoursMs).toISOString())
                .lte('created_at', new Date(anchorMs + twoHoursMs).toISOString())
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle()
            : Promise.resolve({ data: null, error: null })

        const [transcriptRes, rawRes, recordingOutcome, bookingRes] = await Promise.all([
          transcriptPromise,
          rawPromise,
          recordingPromise,
          bookingPromise,
        ])

        if (cancelled) return

        setRecordingState(recordingOutcome.state)
        setRecordingUrl(recordingOutcome.url)
        setRecordingReason(recordingOutcome.reason)
        setRecordingAvailableAt(recordingOutcome.availableAt)
        setRecordingLoading(false)

        if (bookingRes.error) {
          showToast(bookingRes.error.message || 'Failed to load booking details', 'error')
          setBookingRequest(null)
        } else {
          setBookingRequest((bookingRes.data as VoiceOrderRequest | null) ?? null)
        }

        if (transcriptRes.error) {
          showToast(transcriptRes.error.message || 'Failed to load call transcript', 'error')
        } else {
          setTranscript(transcriptRes.data?.transcript ?? null)
        }

        if (!rawRes.error && rawRes.data && rawRes.data.payload && typeof rawRes.data.payload === 'object') {
          const payload = rawRes.data.payload as Record<string, unknown>
          const callReport =
            payload.call_report && typeof payload.call_report === 'object'
              ? (payload.call_report as Record<string, unknown>)
              : null

          if (callReport) {
            const rawSentiment = isEmptyVariable(callReport.sentiment)
            setSentiment(rawSentiment)

            const vars =
              callReport.extracted_variables && typeof callReport.extracted_variables === 'object'
                ? (callReport.extracted_variables as Record<string, unknown>)
                : null

            if (vars) {
              const items: ExtractedDetailItem[] = [
                { label: 'Caller name', value: isEmptyVariable(vars.caller_name) ?? '' },
                { label: 'Product', value: isEmptyVariable(vars.order_product) ?? '' },
                { label: 'Callback message', value: isEmptyVariable(vars.callback_message) ?? '' },
                { label: 'Callback number', value: isEmptyVariable(vars.callback_phone_number) ?? '' },
              ].filter((item) => item.value.length > 0)

              setExtractedDetails(items)
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : 'Failed to load call details', 'error')
        }
      } finally {
        if (!cancelled) {
          setLoadingDetail(false)
          setRecordingLoading(false)
        }
      }
    }

    void loadDetail()
    return () => {
      cancelled = true
    }
  }, [call.id, call.call_ref, showToast])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !updatingStatus) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [updatingStatus, onClose])

  async function handleConfirmStatusChange() {
    if (!pendingStatus || updatingStatus || statusLockRef.current) return
    statusLockRef.current = true
    setUpdatingStatus(true)

    try {
      const { error } = await supabase
        .from('voice_conversations')
        .update({ status: pendingStatus })
        .eq('id', call.id)

      if (error) {
        showToast(error.message || 'Could not update call status', 'error')
        return
      }

      const targetLabel =
        pendingStatus === 'resolved'
          ? 'Resolved'
          : pendingStatus === 'escalated'
            ? 'Escalated'
            : 'Unresolved'

      showToast(`Call marked as ${targetLabel}`, 'success')
      const updated = pendingStatus
      setPendingStatus(null)
      await onStatusUpdated(call.id, updated)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update call status', 'error')
    } finally {
      statusLockRef.current = false
      setUpdatingStatus(false)
    }
  }

  const displayName =
    call.customer_name && call.customer_name.trim()
      ? call.customer_name.trim()
      : call.caller_last10 && call.caller_last10.trim()
        ? call.caller_last10.trim()
        : 'Unknown caller'

  const showPhoneSubline = Boolean(
    call.customer_name &&
      call.customer_name.trim() &&
      call.caller_last10 &&
      call.caller_last10.trim()
  )

  const badge = getStatusBadgeStyle(call.status)
  const currentStatus = (call.status || '').toLowerCase()
  const parsedTranscript = normalizeTranscript(transcript)

  const statusButtons: {
    key: 'resolved' | 'escalated' | 'unresolved'
    label: string
    activeBg: string
    activeText: string
    activeBorder: string
  }[] = [
    {
      key: 'resolved',
      label: 'Mark resolved',
      activeBg: AI_AGENT_COLORS.greenBar,
      activeText: '#FFFFFF',
      activeBorder: AI_AGENT_COLORS.greenBar,
    },
    {
      key: 'escalated',
      label: 'Mark escalated',
      activeBg: AI_AGENT_COLORS.amberBar,
      activeText: '#FFFFFF',
      activeBorder: AI_AGENT_COLORS.amberBar,
    },
    {
      key: 'unresolved',
      label: 'Mark unresolved',
      activeBg: AI_AGENT_COLORS.redBar,
      activeText: '#FFFFFF',
      activeBorder: AI_AGENT_COLORS.redBar,
    },
  ]

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(43,36,32,0.45)',
        zIndex: 50,
      }}
      onClick={() => {
        if (!updatingStatus) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="call-detail-title"
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          width: '100%',
          maxWidth: '500px',
          height: '100vh',
          background: '#fff',
          boxShadow: '-4px 0 24px rgba(0,0,0,0.15)',
          zIndex: 51,
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '20px 24px',
            borderBottom: `1px solid ${AI_AGENT_COLORS.border}`,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: AI_AGENT_COLORS.gold,
                fontFamily: 'Inter, sans-serif',
                marginBottom: 4,
              }}
            >
              Call details
            </div>
            <h2
              id="call-detail-title"
              style={{
                fontFamily: 'Fraunces, serif',
                fontSize: 20,
                fontWeight: 400,
                color: AI_AGENT_COLORS.ink,
                margin: 0,
                wordBreak: 'break-word',
              }}
            >
              {displayName}
            </h2>
            {showPhoneSubline && (
              <div
                style={{
                  fontSize: 13,
                  color: AI_AGENT_COLORS.brown,
                  fontFamily: 'Inter, sans-serif',
                  marginTop: 2,
                }}
              >
                {call.caller_last10}
              </div>
            )}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                marginTop: 8,
                fontSize: 12,
                color: AI_AGENT_COLORS.muted,
                fontFamily: 'Inter, sans-serif',
              }}
            >
              <span>{formatIstDateTime(call.started_at || call.created_at)}</span>
              <span>·</span>
              <span>{formatDurationMmSs(call.duration_seconds)}</span>
              <span
                style={{
                  display: 'inline-block',
                  padding: '2px 9px',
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
            </div>
          </div>

          <button
            type="button"
            aria-label="Close call details"
            disabled={updatingStatus}
            onClick={onClose}
            style={{
              background: 'none',
              border: `1px solid ${AI_AGENT_COLORS.border}`,
              borderRadius: 2,
              padding: '8px 10px',
              cursor: updatingStatus ? 'not-allowed' : 'pointer',
              color: AI_AGENT_COLORS.muted,
              display: 'flex',
              minHeight: '40px',
              minWidth: '40px',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Scrollable Content */}
        <div
          style={{
            flex: 1,
            padding: '20px 24px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {/* Audio Box */}
          <div>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: AI_AGENT_COLORS.muted,
                marginBottom: 8,
                fontFamily: 'Inter, sans-serif',
              }}
            >
              Recording
            </div>
            <div
              style={{
                background: AI_AGENT_COLORS.cream,
                border: `1px solid ${AI_AGENT_COLORS.border}`,
                borderRadius: 4,
                padding: '12px 14px',
              }}
            >
              {recordingLoading ? (
                <div
                  style={{
                    fontSize: 13,
                    color: AI_AGENT_COLORS.muted,
                    fontFamily: 'Inter, sans-serif',
                  }}
                >
                  Loading recording...
                </div>
              ) : recordingState === 'ready' && recordingUrl ? (
                <audio controls preload="none" src={recordingUrl} style={{ width: '100%' }} />
              ) : (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 13,
                        color: AI_AGENT_COLORS.muted,
                        fontFamily: 'Inter, sans-serif',
                      }}
                    >
                      {recordingState === 'not_ready'
                        ? "Recording isn't ready yet. Try again in a minute."
                        : "Recording couldn't be loaded"}
                    </div>
                    {recordingState === 'not_ready' && recordingAvailableAt && (
                      <div
                        style={{
                          fontSize: 12,
                          color: AI_AGENT_COLORS.muted,
                          fontFamily: 'Inter, sans-serif',
                          marginTop: 2,
                        }}
                      >
                        OmniDimension says it will be available at {recordingAvailableAt}
                      </div>
                    )}
                    {recordingReason && (
                      <div
                        style={{
                          fontSize: 11,
                          color: AI_AGENT_COLORS.muted,
                          fontFamily: 'Inter, sans-serif',
                          marginTop: 2,
                        }}
                      >
                        Reason: {recordingReason}
                      </div>
                    )}
                  </div>
                  {call.call_ref?.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleRetryRecording()}
                      style={{
                        padding: '6px 12px',
                        fontSize: 12,
                        fontWeight: 600,
                        background: '#fff',
                        color: AI_AGENT_COLORS.brown,
                        border: `1px solid ${AI_AGENT_COLORS.border}`,
                        borderRadius: 2,
                        cursor: 'pointer',
                        fontFamily: 'Inter, sans-serif',
                      }}
                    >
                      Check again
                    </button>
                  )}
                </div>
              )}
              <div
                style={{
                  fontSize: 11,
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                  marginTop: 8,
                }}
              >
                Recordings are for staff only.
              </div>
            </div>
          </div>

          {/* Summary & Sentiment */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                Summary
              </div>
              {sentiment && (
                <span
                  style={{
                    ...getSentimentBadgeStyle(sentiment),
                    padding: '2px 9px',
                    borderRadius: 12,
                    fontSize: 11,
                    fontWeight: 600,
                    fontFamily: 'Inter, sans-serif',
                    textTransform: 'capitalize',
                  }}
                >
                  {sentiment}
                </span>
              )}
            </div>
            <p
              style={{
                margin: 0,
                fontSize: 13,
                lineHeight: 1.6,
                color: call.summary?.trim() ? AI_AGENT_COLORS.ink : AI_AGENT_COLORS.muted,
                fontFamily: 'Inter, sans-serif',
                whiteSpace: 'pre-line',
              }}
            >
              {call.summary?.trim() || 'No summary'}
            </p>
          </div>

          {/* Details from the call (extracted_variables) */}
          {extractedDetails.length > 0 && (
            <div
              style={{
                background: AI_AGENT_COLORS.cream,
                border: `1px solid ${AI_AGENT_COLORS.border}`,
                borderRadius: 4,
                padding: '14px 16px',
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: AI_AGENT_COLORS.muted,
                  marginBottom: 10,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                Details from the call
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(110px, 140px) 1fr',
                  rowGap: 8,
                  columnGap: 12,
                  fontSize: 13,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                {extractedDetails.map((item) => (
                  <div key={item.label} style={{ display: 'contents' }}>
                    <span style={{ color: AI_AGENT_COLORS.muted, fontWeight: 500 }}>
                      {item.label}
                    </span>
                    <span style={{ color: AI_AGENT_COLORS.ink, wordBreak: 'break-word' }}>
                      {item.value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Booking from this call */}
          <div
            style={{
              background: AI_AGENT_COLORS.cream,
              border: `1px solid ${AI_AGENT_COLORS.border}`,
              borderRadius: 4,
              padding: '14px 16px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: 10,
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                Booking from this call
              </div>
              {bookingRequest && (bookingRequest.fee_to_confirm || bookingRequest.transferred_to_owner) && (
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  {bookingRequest.fee_to_confirm && (
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '2px 9px',
                        borderRadius: 12,
                        fontSize: 11,
                        fontWeight: 600,
                        fontFamily: 'Inter, sans-serif',
                        background: AI_AGENT_COLORS.amberBg,
                        color: AI_AGENT_COLORS.amberText,
                        border: `1px solid ${AI_AGENT_COLORS.amberBorder}`,
                      }}
                    >
                      Fee to confirm
                    </span>
                  )}
                  {bookingRequest.transferred_to_owner && (
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '2px 9px',
                        borderRadius: 12,
                        fontSize: 11,
                        fontWeight: 600,
                        fontFamily: 'Inter, sans-serif',
                        background: AI_AGENT_COLORS.greenBg,
                        color: AI_AGENT_COLORS.greenText,
                        border: `1px solid ${AI_AGENT_COLORS.greenBorder}`,
                      }}
                    >
                      Transferred to owner
                    </span>
                  )}
                </div>
              )}
            </div>

            {loadingDetail ? (
              <div
                style={{
                  fontSize: 13,
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                Checking booking...
              </div>
            ) : !bookingRequest ? (
              <div
                style={{
                  fontSize: 13,
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                No booking from this call
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(110px, 140px) 1fr',
                  rowGap: 8,
                  columnGap: 12,
                  fontSize: 13,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                <span style={{ color: AI_AGENT_COLORS.muted, fontWeight: 500 }}>Item</span>
                <span style={{ color: AI_AGENT_COLORS.ink, fontWeight: 500, wordBreak: 'break-word' }}>
                  {(bookingRequest.product_name?.trim() || 'Unknown product')} &times;{' '}
                  {bookingRequest.quantity ?? 1}
                </span>

                <span style={{ color: AI_AGENT_COLORS.muted, fontWeight: 500 }}>Total</span>
                <span style={{ color: AI_AGENT_COLORS.ink, fontWeight: 500 }}>
                  {formatInr(bookingRequest.total)}
                </span>

                <span style={{ color: AI_AGENT_COLORS.muted, fontWeight: 500 }}>
                  Delivery address
                </span>
                <span style={{ color: AI_AGENT_COLORS.ink, wordBreak: 'break-word' }}>
                  {bookingRequest.delivery_address?.trim() ||
                    [bookingRequest.house_no, bookingRequest.street_area, bookingRequest.pincode]
                      .filter(Boolean)
                      .join(', ') ||
                    '—'}
                </span>
              </div>
            )}
          </div>

          {/* Transcript */}
          <div>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: AI_AGENT_COLORS.muted,
                marginBottom: 10,
                fontFamily: 'Inter, sans-serif',
              }}
            >
              Transcript
            </div>

            {loadingDetail ? (
              <div
                style={{
                  padding: '16px',
                  background: AI_AGENT_COLORS.cream,
                  border: `1px solid ${AI_AGENT_COLORS.border}`,
                  borderRadius: 4,
                  fontSize: 13,
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                Loading transcript...
              </div>
            ) : !parsedTranscript ? (
              <div
                style={{
                  padding: '16px',
                  background: AI_AGENT_COLORS.cream,
                  border: `1px solid ${AI_AGENT_COLORS.border}`,
                  borderRadius: 4,
                  fontSize: 13,
                  color: AI_AGENT_COLORS.muted,
                  fontFamily: 'Inter, sans-serif',
                }}
              >
                No transcript for this call
              </div>
            ) : typeof parsedTranscript === 'string' ? (
              <div
                style={{
                  maxHeight: 340,
                  overflowY: 'auto',
                  padding: '14px',
                  background: AI_AGENT_COLORS.cream,
                  border: `1px solid ${AI_AGENT_COLORS.border}`,
                  borderRadius: 4,
                  fontSize: 13,
                  lineHeight: 1.6,
                  color: AI_AGENT_COLORS.ink,
                  fontFamily: 'Inter, sans-serif',
                  whiteSpace: 'pre-line',
                }}
              >
                {parsedTranscript}
              </div>
            ) : (
              <div
                style={{
                  maxHeight: 340,
                  overflowY: 'auto',
                  padding: '14px',
                  background: '#FAF7F2',
                  border: `1px solid ${AI_AGENT_COLORS.border}`,
                  borderRadius: 4,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {parsedTranscript.map((turn, index) => {
                  const isAgent = turn.role === 'agent'
                  const displayTime = formatTranscriptTime(turn.time)
                  return (
                    <div
                      key={`${turn.role}-${index}`}
                      style={{
                        alignSelf: isAgent ? 'flex-start' : 'flex-end',
                        maxWidth: '85%',
                        background: isAgent ? '#FFFFFF' : 'rgba(184, 135, 75, 0.14)',
                        border: `1px solid ${
                          isAgent ? AI_AGENT_COLORS.border : 'rgba(184, 135, 75, 0.38)'
                        }`,
                        borderRadius: 8,
                        padding: '8px 12px',
                        fontFamily: 'Inter, sans-serif',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          marginBottom: 4,
                          fontSize: 10,
                          fontWeight: 600,
                          color: isAgent ? AI_AGENT_COLORS.muted : AI_AGENT_COLORS.amberText,
                        }}
                      >
                        <span>{isAgent ? 'Agent' : 'Caller'}</span>
                        {displayTime && <span style={{ fontWeight: 500 }}>{displayTime}</span>}
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          lineHeight: 1.5,
                          color: AI_AGENT_COLORS.ink,
                          whiteSpace: 'pre-line',
                          wordBreak: 'break-word',
                        }}
                      >
                        {turn.text}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer Status Actions */}
        <div
          style={{
            padding: '14px 24px',
            borderTop: `1px solid ${AI_AGENT_COLORS.border}`,
            background: AI_AGENT_COLORS.cream,
          }}
        >
          {pendingStatus ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  fontSize: 13,
                  color: AI_AGENT_COLORS.ink,
                  fontFamily: 'Inter, sans-serif',
                  fontWeight: 500,
                }}
              >
                Update status to{' '}
                <strong>
                  {pendingStatus === 'resolved'
                    ? 'Resolved'
                    : pendingStatus === 'escalated'
                      ? 'Escalated'
                      : 'Unresolved'}
                </strong>
                ?
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  disabled={updatingStatus}
                  onClick={() => setPendingStatus(null)}
                  style={{
                    padding: '8px 14px',
                    fontSize: 12,
                    fontWeight: 600,
                    background: '#fff',
                    color: AI_AGENT_COLORS.brown,
                    border: `1px solid ${AI_AGENT_COLORS.border}`,
                    borderRadius: 2,
                    cursor: updatingStatus ? 'not-allowed' : 'pointer',
                    opacity: updatingStatus ? 0.6 : 1,
                    fontFamily: 'Inter, sans-serif',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={updatingStatus}
                  onClick={handleConfirmStatusChange}
                  style={{
                    padding: '8px 14px',
                    fontSize: 12,
                    fontWeight: 600,
                    background: AI_AGENT_COLORS.brown,
                    color: AI_AGENT_COLORS.cream,
                    border: `1px solid ${AI_AGENT_COLORS.brown}`,
                    borderRadius: 2,
                    cursor: updatingStatus ? 'not-allowed' : 'pointer',
                    opacity: updatingStatus ? 0.6 : 1,
                    fontFamily: 'Inter, sans-serif',
                  }}
                >
                  {updatingStatus ? 'Updating...' : 'Confirm'}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {statusButtons.map((btn) => {
                const isCurrent = currentStatus === btn.key
                return (
                  <button
                    key={btn.key}
                    type="button"
                    disabled={updatingStatus || isCurrent}
                    onClick={() => setPendingStatus(btn.key)}
                    style={{
                      flex: '1 1 110px',
                      padding: '9px 10px',
                      fontSize: 12,
                      fontWeight: 600,
                      borderRadius: 2,
                      fontFamily: 'Inter, sans-serif',
                      cursor: isCurrent || updatingStatus ? 'default' : 'pointer',
                      background: isCurrent ? btn.activeBg : '#fff',
                      color: isCurrent ? btn.activeText : AI_AGENT_COLORS.brown,
                      border: `1px solid ${isCurrent ? btn.activeBorder : AI_AGENT_COLORS.border}`,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {btn.label}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
