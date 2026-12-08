import { getCurrentEventId } from '@/lib/events/current-event'
import { after, NextResponse, type NextRequest } from 'next/server'
import { createClient as createServerClient } from '@/utils/supabase/server'
import { isMock } from '@/utils/supabase'
import { store } from '@/utils/supabase/mockClient'
import { createClient as createSupabaseAdminClient } from '@supabase/supabase-js'
import { getServiceRoleKey } from '@/utils/supabase/admin'
import { requireAuth, ADMIN_ROLES } from '@/lib/auth/api-guard'
import { notify, getDepartmentRecipientIds } from '@/lib/notifications/dispatch'

export interface ChallengeResolutionItem {
  id: string
  challenge_key: string
  resolution_status: 'open' | 'acknowledged' | 'resolved'
  resolution_note?: string
  resolved_by?: string
  resolved_by_name?: string
  resolved_at?: string
  created_at?: string
}

export async function GET(request: NextRequest) {
  try {
    /* guard:GET */
    const guard = await requireAuth()
    if (!guard.ok) return guard.response

    if (isMock) {
      return NextResponse.json({ resolutions: (store as any).challengeResolutions || [] })
    }

    const serviceKey = getServiceRoleKey()
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const supabase = (serviceKey && supabaseUrl) ? createSupabaseAdminClient(supabaseUrl, serviceKey) : await createServerClient()

    const eventId = await getCurrentEventId(supabase)
    let resQuery = supabase.from('challenge_resolutions').select('*')
    if (eventId) resQuery = resQuery.eq('event_id', eventId)
    let { data, error } = await resQuery

    // Fallback when challenge_resolutions.event_id column hasn't been added yet
    if (error && /event_id/i.test(error.message || '')) {
      const retry = await supabase.from('challenge_resolutions').select('*')
      data = retry.data
      error = retry.error
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    return NextResponse.json({ resolutions: data || [] })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    /* guard:POST */
    const guard = await requireAuth({ roles: ADMIN_ROLES, rejectReadOnly: true })
    if (!guard.ok) return guard.response

    const body = await request.json()
    const { challengeKey, status, resolutionNote, departmentId, dayNumber, challengeText } = body as {
      challengeKey: string
      status: 'open' | 'acknowledged' | 'resolved'
      resolutionNote?: string
      departmentId?: string
      dayNumber?: number | string
      challengeText?: string
    }

    if (!challengeKey || !status || !['open', 'acknowledged', 'resolved'].includes(status)) {
      return NextResponse.json({ error: 'challengeKey and status are required' }, { status: 400 })
    }

    let userId = 'mock-admin'
    let userName = 'National Coordinator'

    if (isMock) {
      const u = store.currentUser
      userId = u?.id || 'mock-admin'
      userName = (u as any)?.full_name || (u as any)?.user_metadata?.full_name || 'National Coordinator'

      if (!(store as any).challengeResolutions) {
        ;(store as any).challengeResolutions = []
      }

      const existingIndex = (store as any).challengeResolutions.findIndex((r: any) => r.challenge_key === challengeKey)
      const resItem: ChallengeResolutionItem = {
        id: `res-${Math.random().toString(36).substr(2, 9)}`,
        challenge_key: challengeKey,
        resolution_status: status,
        resolution_note: resolutionNote || undefined,
        resolved_by: userId,
        resolved_by_name: userName,
        resolved_at: status === 'resolved' ? new Date().toISOString() : undefined,
        created_at: new Date().toISOString()
      }

      if (existingIndex >= 0) {
        ;(store as any).challengeResolutions[existingIndex] = {
          ...(store as any).challengeResolutions[existingIndex],
          ...resItem
        }
      } else {
        ;(store as any).challengeResolutions.push(resItem)
      }

      return NextResponse.json({ success: true, resolution: resItem })
    }

    const supabaseUserClient = await createServerClient()
    const { data: { user } } = await supabaseUserClient.auth.getUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    userId = user.id

    const serviceKey = getServiceRoleKey()
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const supabase = (serviceKey && supabaseUrl) ? createSupabaseAdminClient(supabaseUrl, serviceKey) : await createServerClient()

    const { data: prof } = await supabase
      .from('profiles')
      .select('full_name, email')
      .eq('id', userId)
      .maybeSingle()

    userName = prof?.full_name || prof?.email || 'Secretariat Staff'

    const eventId = await getCurrentEventId(supabase)
    const isTracked = status === 'resolved' || status === 'acknowledged'
    const basePayload = {
      challenge_key: challengeKey,
      resolution_status: status,
      resolution_note: isTracked ? (resolutionNote || null) : null,
      resolved_by: isTracked ? userId : null,
      resolved_by_name: isTracked ? userName : null,
      resolved_at: isTracked ? new Date().toISOString() : null
    }
    const payload = eventId ? { ...basePayload, event_id: eventId } : basePayload

    let { data, error } = await supabase
      .from('challenge_resolutions')
      .upsert(payload, { onConflict: 'challenge_key' })
      .select()
      .single()

    // Fallback when challenge_resolutions.event_id column hasn't been added yet
    if (error && eventId && /event_id/i.test(error.message || '')) {
      const retry = await supabase
        .from('challenge_resolutions')
        .upsert(basePayload, { onConflict: 'challenge_key' })
        .select()
        .single()
      data = retry.data
      error = retry.error
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    if (departmentId && (status === 'acknowledged' || status === 'resolved')) {
      const cleanText = (challengeText || '').trim()
      const snippet = cleanText.slice(0, 120)
      const snippetSuffix = snippet ? ` ("${snippet}${cleanText.length > 120 ? '…' : ''}")` : ''
      const daySuffix = dayNumber ? ` — Day ${dayNumber}` : ''

      after(async () => {
        try {
          const recipientIds = await getDepartmentRecipientIds(supabase, departmentId)
          if (recipientIds.length === 0) return

          if (status === 'acknowledged') {
            const hasProgressNote = Boolean(resolutionNote?.trim())
            await Promise.all(
              recipientIds.map((recipientId) =>
                notify({
                  recipientId,
                  title: hasProgressNote ? `Challenge Progress Update${daySuffix}` : `Challenge Received${daySuffix}`,
                  body: hasProgressNote
                    ? `Update on your reported challenge${snippetSuffix} from ${userName}: ${resolutionNote!.trim()}`
                    : `Your reported challenge${snippetSuffix} has been received by ${userName} and is currently receiving attention.`,
                  type: 'general',
                  relatedEntity: { type: 'report', id: challengeKey },
                })
              )
            )
          } else {
            const notePart = resolutionNote?.trim() ? ` Resolution note: ${resolutionNote.trim()}` : ''
            await Promise.all(
              recipientIds.map((recipientId) =>
                notify({
                  recipientId,
                  title: `Challenge Treated${daySuffix}`,
                  body: `Your reported challenge${snippetSuffix} has been marked as treated by ${userName}.${notePart}`,
                  type: 'general',
                  relatedEntity: { type: 'report', id: challengeKey },
                })
              )
            )
          }
        } catch (notifyErr) {
          console.error('[challenges/resolve] Notification dispatch error:', notifyErr)
        }
      })
    }

    return NextResponse.json({ success: true, resolution: data })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 })
  }
}
