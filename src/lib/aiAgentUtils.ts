export type DateRangeOption = 'today' | '7d' | '30d' | 'all'

export interface VoiceOrderRequest {
  id: string
  caller_last10: string | null
  customer_name: string | null
  product_id: string | null
  product_name: string | null
  quantity: number | null
  unit_price: number | null
  delivery_zone_id: string | null
  delivery_fee: number | null
  total: number | null
  house_no: string | null
  street_area: string | null
  pincode: string | null
  delivery_address?: string | null
  address_lat?: number | null
  address_lng?: number | null
  fee_to_confirm?: boolean | null
  transferred_to_owner?: boolean | null
  status: 'draft' | 'pending_review' | 'approved' | 'rejected' | string
  created_at: string
}

export interface VoiceTicket {
  id: string
  caller_last10: string | null
  reason: string | null
  summary: string | null
  status: 'open' | 'resolved' | string
  created_at: string
  resolved_at: string | null
}

export interface VoiceConversation {
  id: string
  call_ref: string | null
  caller_last10: string | null
  customer_name: string | null
  status: 'resolved' | 'escalated' | 'unresolved' | string
  summary: string | null
  transcript?: unknown
  started_at: string | null
  duration_seconds: number | null
  language: string | null
  audio_url: string | null
  created_at: string
}

export interface VoiceCallLog {
  id: string
  created_at: string
  caller_last10: string | null
  product_hint: string | null
  result: string | null
  orders_found: number | null
}

export const AI_AGENT_COLORS = {
  ink: '#2B2420',
  brown: '#4A3728',
  gold: '#B8874B',
  muted: '#6B7259',
  border: '#E4DDD1',
  cream: '#FAF7F2',
  greenText: '#384E2E',
  greenBg: 'rgba(74, 93, 62, 0.14)',
  greenBorder: 'rgba(74, 93, 62, 0.35)',
  greenBar: '#4A5D3E',
  amberText: '#8A5F25',
  amberBg: 'rgba(184, 135, 75, 0.16)',
  amberBorder: 'rgba(184, 135, 75, 0.4)',
  amberBar: '#B8874B',
  redText: '#A84B3B',
  redBg: 'rgba(192, 82, 60, 0.12)',
  redBorder: 'rgba(192, 82, 60, 0.35)',
  redBar: '#C0523C',
  neutralText: '#4B5563',
  neutralBg: 'rgba(107, 114, 128, 0.12)',
  neutralBorder: 'rgba(107, 114, 128, 0.3)',
} as const

export function getDateRangeStartIso(range: DateRangeOption): string | null {
  if (range === 'all') return null

  const istDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

  const [y, m, d] = istDateStr.split('-').map(Number)
  const istMidnightUtc = new Date(Date.UTC(y, m - 1, d, 0, 0, 0) - 5.5 * 60 * 60 * 1000)

  if (range === 'today') {
    return istMidnightUtc.toISOString()
  }

  const daysBack = range === '7d' ? 6 : 29
  return new Date(istMidnightUtc.getTime() - daysBack * 24 * 60 * 60 * 1000).toISOString()
}

export function formatIstDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ''

  return `${get('day')} ${get('month')} ${get('year')}, ${get('hour')}:${get('minute')}`
}

export function formatTranscriptTime(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  const utcMatch = trimmed.match(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/)
  const isoCandidate = utcMatch ? `${trimmed.replace(' ', 'T')}Z` : trimmed
  const date = new Date(isoCandidate)

  if (Number.isNaN(date.getTime())) {
    return trimmed
  }

  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(date)

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ''

  const hour = get('hour')
  const minute = get('minute')
  const second = get('second')
  const dayPeriod = get('dayPeriod').toLowerCase()

  if (!hour || !minute || !second) return trimmed
  return `${hour}:${minute}:${second}${dayPeriod ? ` ${dayPeriod}` : ''}`
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return 'Unknown'
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 0) return 'Unknown'
  const last4 = digits.slice(-4)
  return `XXXXXX${last4}`
}

export function formatDurationMmSs(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00'
  }
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

export function formatTalkTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '0h 0m'
  }
  const totalMinutes = Math.round(seconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return `${hours}h ${mins}m`
}

export function formatInr(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—'
  }
  return `₹${Math.round(Number(value)).toLocaleString('en-IN')}`
}

export function getStatusBadgeStyle(status: string | null | undefined): {
  label: string
  background: string
  color: string
  border: string
} {
  const s = (status || '').toLowerCase()
  switch (s) {
    case 'resolved':
    case 'approved':
      return {
        label: s === 'approved' ? 'Approved' : 'Resolved',
        background: AI_AGENT_COLORS.greenBg,
        color: AI_AGENT_COLORS.greenText,
        border: `1px solid ${AI_AGENT_COLORS.greenBorder}`,
      }
    case 'pending_review':
      return {
        label: 'Pending review',
        background: AI_AGENT_COLORS.amberBg,
        color: AI_AGENT_COLORS.amberText,
        border: `1px solid ${AI_AGENT_COLORS.amberBorder}`,
      }
    case 'escalated':
      return {
        label: 'Escalated',
        background: AI_AGENT_COLORS.amberBg,
        color: AI_AGENT_COLORS.amberText,
        border: `1px solid ${AI_AGENT_COLORS.amberBorder}`,
      }
    case 'unresolved':
      return {
        label: 'Unresolved',
        background: AI_AGENT_COLORS.redBg,
        color: AI_AGENT_COLORS.redText,
        border: `1px solid ${AI_AGENT_COLORS.redBorder}`,
      }
    case 'open':
      return {
        label: 'Open',
        background: AI_AGENT_COLORS.redBg,
        color: AI_AGENT_COLORS.redText,
        border: `1px solid ${AI_AGENT_COLORS.redBorder}`,
      }
    case 'rejected':
      return {
        label: 'Rejected',
        background: AI_AGENT_COLORS.redBg,
        color: AI_AGENT_COLORS.redText,
        border: `1px solid ${AI_AGENT_COLORS.redBorder}`,
      }
    case 'draft':
      return {
        label: 'Draft',
        background: AI_AGENT_COLORS.neutralBg,
        color: AI_AGENT_COLORS.neutralText,
        border: `1px solid ${AI_AGENT_COLORS.neutralBorder}`,
      }
    default:
      return {
        label: s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : 'Unknown',
        background: AI_AGENT_COLORS.neutralBg,
        color: AI_AGENT_COLORS.neutralText,
        border: `1px solid ${AI_AGENT_COLORS.neutralBorder}`,
      }
  }
}
