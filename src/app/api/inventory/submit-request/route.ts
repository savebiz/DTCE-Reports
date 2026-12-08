import { after, NextResponse, type NextRequest } from 'next/server'
import { getAdminClient } from '@/utils/supabase/admin'
import { notify, getDepartmentRecipientIds, getAdminRecipientIds } from '@/lib/notifications/dispatch'
import { requireAuth, ADMIN_ROLES } from '@/lib/auth/api-guard'
import { getCurrentEvent } from '@/lib/events/current-event'
import { evaluateRequisitionWindow } from '@/lib/events/requisition-windows'

/**
 * POST /api/inventory/submit-request
 * Atomic submission endpoint for:
 *  - Pre-Event Departmental Needs Lists (request_type = 'pre_event') — for Market Purchase
 *  - During-Event Store Requisitions (request_type = 'during_event') — from Stores Stock
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth({ rejectReadOnly: true })
    if (!auth.ok) return auth.response
    const user = { id: auth.ctx.userId }

    const { departmentId, items, requestType: rawType } = await request.json()
    const requestType: 'pre_event' | 'during_event' = rawType === 'pre_event' ? 'pre_event' : 'during_event'
    if (!departmentId || !items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'departmentId and items array are required.' }, { status: 400 })
    }

    const supabaseAdmin = getAdminClient()

    // Requisitions always belong to the current event (decided here, not by the browser)
    const currentEvent = await getCurrentEvent(supabaseAdmin)
    const eventId = currentEvent?.id
    if (!eventId) {
      return NextResponse.json({ error: 'No current event is open for requisitions.' }, { status: 400 })
    }

    // Determine whether the caller is Admin or a Secretariat team member (allowed to digitize paper requisitions on behalf of any department even when online HOD requisitions are hidden)
    let isSecretariatProxy = ADMIN_ROLES.includes(auth.ctx.role)
    if (!isSecretariatProxy) {
      const [{ data: secAssign }, { data: profRow }] = await Promise.all([
        supabaseAdmin
          .from('hod_assignments')
          .select('department_id, departments(name)')
          .eq('profile_id', user.id)
          .eq('event_id', eventId),
        supabaseAdmin
          .from('profiles')
          .select('department_id')
          .eq('id', user.id)
          .maybeSingle(),
      ])
      const hasSecretariatAssign = (secAssign || []).some((row: any) => {
        const dName = Array.isArray(row.departments) ? row.departments[0]?.name : row.departments?.name
        return row.department_id === 'dept-25' || String(dName || '').toLowerCase().includes('secretariat')
      })
      let hasSecretariatProfile = profRow?.department_id === 'dept-25'
      if (!hasSecretariatProfile && profRow?.department_id) {
        const { data: pDept } = await supabaseAdmin
          .from('departments')
          .select('name')
          .eq('id', profRow.department_id)
          .maybeSingle()
        if (pDept?.name?.toLowerCase().includes('secretariat')) {
          hasSecretariatProfile = true
        }
      }
      isSecretariatProxy = hasSecretariatAssign || hasSecretariatProfile
    }

    // Enforce time-window & toggle gating (Secretariat/Admin proxy entries bypass HOD-only live requisition lock)
    const windowState = evaluateRequisitionWindow(currentEvent, requestType)
    if (!windowState.isOpen && !(isSecretariatProxy && requestType === 'during_event')) {
      return NextResponse.json({ error: windowState.message }, { status: 403 })
    }

    // P1 SKU Normalization: Direct HOD Live Event requisitions must reference catalog items in inventory_items;
    // Secretariat proxy entries may include uncatalogued paper slip items if needed.
    if (requestType === 'during_event' && !isSecretariatProxy) {
      const uncatalogued = items.filter((it: any) => !it?.inventory_item_id)
      if (uncatalogued.length > 0) {
        const names = uncatalogued.map((it: any) => it?.name || 'Unknown item').join(', ')
        return NextResponse.json(
          {
            error: `Live Event Store Requisitions require cataloged inventory items. Please select a stocked item from the Stores catalog (or ask Stores to stock it first) for: ${names}`,
          },
          { status: 400 }
        )
      }
    }

    // Non-Secretariat Assistants cannot raise store requisitions or pre-event needs lists (HODs only)
    if (auth.ctx.role === 'assistant' && !isSecretariatProxy) {
      return NextResponse.json(
        { error: 'Only Heads of Department (HODs) can raise store requisitions and pre-event needs lists.' },
        { status: 403 }
      )
    }

    // Non-admins / non-Secretariat may only request for a department they lead as HOD on the current event's team
    if (!isSecretariatProxy) {
      const { data: memberships } = await supabaseAdmin
        .from('hod_assignments')
        .select('department_id, role_in_event')
        .eq('profile_id', user.id)
        .eq('department_id', departmentId)
        .eq('event_id', eventId)
        .limit(1)
      if (!memberships || memberships.length === 0) {
        return NextResponse.json({ error: 'You can only submit requests for your own department.' }, { status: 403 })
      }
      if (memberships[0].role_in_event !== 'hod') {
        return NextResponse.json(
          { error: 'Only Heads of Department (HODs) can raise store requisitions and pre-event needs lists.' },
          { status: 403 }
        )
      }
    }

    // 1. Fetch Department Name
    const { data: dept } = await supabaseAdmin
      .from('departments')
      .select('name')
      .eq('id', departmentId)
      .maybeSingle()

    const deptName = dept?.name || 'Department'

    // 2. Insert Store Request
    const payload = {
      event_id: eventId,
      request_type: requestType,
      department_id: departmentId,
      requester_profile_id: user.id,
      items_json: items.map((it: any) => ({
        ...it,
        requested_quantity: Number(it.quantity) || 1,
        approved_quantity: Number(it.quantity) || 1
      })),
      status: 'pending_coordinator'
    }

    const { data: inserted, error: insertErr } = await supabaseAdmin
      .from('store_requests')
      .insert(payload)
      .select()
      .single()

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 })
    }

    const requestId = inserted.id
    const itemsSummary = items.map((it: any) => `${it.quantity} ${it.unit || 'pcs'} ${it.name}`).join(', ')

    // 3 & 4. Dispatch notifications in the background after returning the response so HODs don't wait
    after(async () => {
      try {
        const [adminIds, deptMemberIds] = await Promise.all([
          getAdminRecipientIds(supabaseAdmin),
          getDepartmentRecipientIds(supabaseAdmin, departmentId),
        ])

        const adminTitle = requestType === 'pre_event' ? `New Pre-Event Needs List: ${deptName}` : `New Store Requisition: ${deptName}`
        const adminBody = requestType === 'pre_event'
          ? `${deptName} submitted their pre-event needs list for market purchase (${itemsSummary}). Pending approval.`
          : `${deptName} submitted a live store requisition (${itemsSummary}). Pending your review and approval.`

        const memberTitle = requestType === 'pre_event' ? `Needs List Sent: ${deptName}` : `Store Requisition Sent: ${deptName}`
        const memberBody = requestType === 'pre_event'
          ? `Your department's pre-event needs list (${itemsSummary}) was sent to the National Coordinator or General Secretary for market purchase approval.`
          : `A store requisition for ${deptName} (${itemsSummary}) was submitted for approval.`

        await Promise.allSettled([
          ...adminIds.map((adminId) =>
            notify({
              recipientId: adminId,
              type: 'requisition_submitted',
              title: adminTitle,
              body: adminBody,
              relatedEntity: { type: 'requisition', id: requestId },
            })
          ),
          ...deptMemberIds.map((memberId) =>
            notify({
              recipientId: memberId,
              type: 'requisition_submitted',
              title: memberTitle,
              body: memberBody,
              relatedEntity: { type: 'requisition', id: requestId },
            })
          ),
        ])
      } catch (notifyErr) {
        console.error('[submit-request] background notification dispatch failed:', notifyErr)
      }
    })

    return NextResponse.json({ success: true, request: inserted })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 })
  }
}
