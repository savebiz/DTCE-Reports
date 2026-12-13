'use client'

import React, { useEffect, useState, useMemo, useCallback, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { getClient, mockDepartments, mockEventDays, Profile, Department } from '@/utils/supabase'
import { showToast } from '@/components/ui/toast'
import { PushPermissionBanner } from '@/components/push-permission-banner'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import dynamic from 'next/dynamic'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { CheckCircle2, RotateCcw, Check, AlertCircle, X, Calendar, ShoppingCart, Package, FileEdit, Clock } from 'lucide-react'
import { useRealtimeSubscription } from '@/hooks/use-realtime-subscription'
import { KPIGridSkeleton, MatrixGridSkeleton, TableSkeleton } from '@/components/ui/skeleton-loader'
import { InventoryReportsView } from '@/components/inventory/inventory-reports-view'
import { DataTablePagination } from '@/components/ui/data-table-pagination'
import { RegistrationInsightPanel } from '@/components/registration/registration-insight-panel'
import { getCurrentEvent, getEventDays, isPreEventNeedsEnabled } from '@/lib/events/current-event'
import { isGeneralSecretary, isReadOnlyObserver } from '@/lib/auth/titles'
import { isClassProgramDept } from '@/lib/events/department-archetypes'
import { DtceWorkspaceLoader } from '@/components/ui/dtce-workspace-loader'
import { ModernSelect } from '@/components/ui/modern-select'

const SchemaFormRenderer = dynamic(() => import('@/components/schema-form-renderer').then(mod => mod.SchemaFormRenderer), { ssr: false })

interface Comment {
  id: string
  reportId: string
  author: string
  text: string
  timestamp: string
}

interface StoreRequestTicket {
  id: string
  request_type?: 'pre_event' | 'during_event'
  items_json: Array<{ inventory_item_id?: string | null; name: string; quantity: number; requested_quantity?: number; approved_quantity?: number; category?: string; unit?: string }>
  status: 'pending_coordinator' | 'approved' | 'declined' | 'in_progress' | 'partially_fulfilled' | 'ready_for_collection' | 'delivered'
  reviewer_comments?: string
  reviewed_at?: string
  created_at: string
  requester_profile_id: string
  department_id: string
  assigned_approver_id?: string
  department?: { name: string }
  requester?: { full_name: string; email: string }
}

const parseOfferingAmount = (val: any): number => {
  if (val === null || val === undefined) return 0
  if (typeof val === 'number') return isNaN(val) ? 0 : val
  if (typeof val === 'string') {
    const cleaned = val.replace(/[^0-9.]/g, '')
    const num = parseFloat(cleaned)
    return isNaN(num) ? 0 : num
  }
  return 0
}

const isSameEventDay = (dayIdA?: string, dayIdB?: string, daysList: any[] = []) => {
  if (!dayIdA || !dayIdB) return false
  if (dayIdA === dayIdB) return true

  const normA = dayIdA.startsWith('day-') ? dayIdA.replace('day-', '') : dayIdA
  const normB = dayIdB.startsWith('day-') ? dayIdB.replace('day-', '') : dayIdB

  if (normA === normB) return true

  const objA = daysList.find(d => d.id === dayIdA || `day-${d.day_number}` === dayIdA || String(d.day_number) === normA)
  const objB = daysList.find(d => d.id === dayIdB || `day-${d.day_number}` === dayIdB || String(d.day_number) === normB)

  if (objA && objB) return objA.id === objB.id || objA.day_number === objB.day_number
  if (objA) return objA.id === dayIdB || `day-${objA.day_number}` === dayIdB || String(objA.day_number) === dayIdB || String(objA.day_number) === normB
  if (objB) return objB.id === dayIdA || `day-${objB.day_number}` === dayIdA || String(objB.day_number) === dayIdA || String(objB.day_number) === normA

  return false
}

const STATUS_CONFIG: Record<string, { label: string; bg: string; color: string; border: string }> = {
  pending_coordinator:  { label: 'Pending', bg: 'rgba(245,158,11,0.1)', color: '#D97706', border: '1px solid rgba(245,158,11,0.2)' },
  approved:            { label: 'Approved', bg: 'rgba(59,130,246,0.1)', color: '#2563EB', border: '1px solid rgba(59,130,246,0.2)' },
  in_progress:         { label: 'In Progress', bg: 'rgba(139,92,246,0.1)', color: '#7C3AED', border: '1px solid rgba(139,92,246,0.2)' },
  partially_fulfilled: { label: 'Partial', bg: 'rgba(236,72,153,0.1)', color: '#DB2777', border: '1px solid rgba(236,72,153,0.2)' },
  ready_for_collection:{ label: 'Ready for Collection', bg: 'rgba(245,158,11,0.2)', color: '#D97706', border: '1px solid rgba(245,158,11,0.4)' },
  declined:            { label: 'Declined', bg: 'rgba(239,68,68,0.1)', color: '#DC2626', border: '1px solid rgba(239,68,68,0.2)' },
  delivered:           { label: 'Delivered', bg: 'rgba(16,185,129,0.1)', color: '#059669', border: '1px solid rgba(16,185,129,0.2)' },
}

function SecretariatDashboardContent() {
  const router = useRouter()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [departments, setDepartments] = useState<Department[]>([])
  const [eventDays, setEventDays] = useState<any[]>([])
  const [reports, setReports] = useState<any[]>([])
  const [narratives, setNarratives] = useState<any[]>([])
  const [storeRequests, setStoreRequests] = useState<StoreRequestTicket[]>([])
  const [approvers, setApprovers] = useState<Profile[]>([])
  
  const [selectedCell, setSelectedCell] = useState<{ dept: Department; day: any } | null>(null)
  const [isSheetOpen, setIsSheetOpen] = useState(false)
  const [activeReport, setActiveReport] = useState<any | null>(null)
  const [activeNarrative, setActiveNarrative] = useState<any | null>(null)
  
  const [reviewerNote, setReviewerNote] = useState('')
  const [reportActionLoading, setReportActionLoading] = useState(false)

  const [selectedReq, setSelectedReq] = useState<StoreRequestTicket | null>(null)
  const [actionComments, setActionComments] = useState('')
  const [delegateId, setDelegateId] = useState<string>('none')
  const [actionLoading, setActionLoading] = useState(false)

  const searchParams = useSearchParams()
  const tabParam = searchParams?.get('tab')

  const [activeTab, setActiveTab] = useState('overview')
  const [preEventNeedsEnabled, setPreEventNeedsEnabled] = useState(false)
  const [selectedFocusDays, setSelectedFocusDays] = useState<string[]>(['all'])

  // Pagination State for Dashboard Tables & Consoles
  const [matrixPage, setMatrixPage] = useState(1)
  const [matrixPageSize, setMatrixPageSize] = useState(10)

  const [reqsPage, setReqsPage] = useState(1)
  const [reqsPageSize, setReqsPageSize] = useState(5)

  const [challengesPage, setChallengesPage] = useState(1)
  const [challengesPageSize, setChallengesPageSize] = useState(5)

  useEffect(() => {
    if (tabParam) {
      setActiveTab(tabParam)
    }
  }, [tabParam])
  
  // Challenge Resolutions state
  const [resolutionsMap, setResolutionsMap] = useState<Record<string, any>>({})
  const [resolvingItem, setResolvingItem] = useState<any | null>(null)
  const [resolutionNoteInput, setResolutionNoteInput] = useState('')
  const [resolvingLoading, setResolvingLoading] = useState(false)
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null)
  const [challengeFilter, setChallengeFilter] = useState<'all' | 'open' | 'acknowledged' | 'resolved'>('all')
  const [updatingChallengeItem, setUpdatingChallengeItem] = useState<any | null>(null)
  const [progressNoteInput, setProgressNoteInput] = useState('')
  const [sendingUpdateLoading, setSendingUpdateLoading] = useState(false)
  
  const isCoordinatorAssistant = profile?.role === 'assistant'

  const loadResolutions = useCallback(async () => {
    try {
      const res = await fetch('/api/challenges/resolve')
      const data = await res.json()
      if (data.resolutions && Array.isArray(data.resolutions)) {
        const map: Record<string, any> = {}
        data.resolutions.forEach((r: any) => {
          map[r.challenge_key] = r
        })
        setResolutionsMap(map)
      }
    } catch (err) {
      console.warn('Failed to load challenge resolutions:', err)
    }
  }, [])

  const loadData = useCallback(async () => {
    const supabase = getClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      router.push('/login')
      return
    }

    const { data: prof } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle()

    if (prof) {
      setProfile(prof)
    }

    const { data: depts } = await supabase.from('departments').select('*')
    const deptList = ((depts || mockDepartments) as Department[]).sort((a, b) => a.name.localeCompare(b.name))
    setDepartments(deptList)

    // Everything on this dashboard is for the current event only. Day cells
    // match by day number, so mixing events would put Convention Day 1 into
    // Congress Day 1.
    const currentEvent = await getCurrentEvent(supabase)
    const currentEventId = currentEvent?.id ?? null
    setPreEventNeedsEnabled(isPreEventNeedsEnabled(currentEvent))

    const days = currentEventId ? await getEventDays(supabase, currentEventId) : []
    const activeDays = days.length > 0 ? days : (currentEventId ? [] : mockEventDays)
    setEventDays(activeDays)
    if (activeDays.length > 0) {
        setSelectedFocusDays(prev => (prev.length === 1 && prev[0] === 'day-1' ? [activeDays[0].id] : prev))
    }

    let repsQuery = supabase.from('daily_reports').select('*')
    if (currentEventId) repsQuery = repsQuery.eq('event_id', currentEventId)
    const { data: reps } = await repsQuery
    setReports(reps || [])

    let narrsQuery = supabase.from('department_narratives').select('*')
    if (currentEventId) narrsQuery = narrsQuery.eq('event_id', currentEventId)
    const { data: narrs } = await narrsQuery
    setNarratives(narrs || [])

    let reqsQuery = supabase.from('store_requests').select('*')
    if (currentEventId) reqsQuery = reqsQuery.eq('event_id', currentEventId)
    const { data: reqsData } = await reqsQuery.order('created_at', { ascending: false })

    if (reqsData) {
      const enhanced: StoreRequestTicket[] = reqsData.map((r: any) => {
        const dept = deptList.find(d => d.id === r.department_id)
        return {
          ...r,
          department: dept || { name: 'Department' }
        }
      })
      setStoreRequests(enhanced)
    }

    const { data: allUsers } = await supabase
      .from('profiles')
      .select('*')
      .in('role', ['super_admin', 'coordinator', 'national_coordinator', 'assistant'])
    setApprovers(allUsers || [])

    await loadResolutions()
  }, [loadResolutions, router])

  const refreshAllData = useCallback(() => {
    loadData()
  }, [loadData])

  // Shared Platform-Wide Realtime Subscription for Executive Dashboard Oversight
  useRealtimeSubscription({
    channelName: 'secretariat-dashboard-oversight',
    subscriptions: [
      { table: 'daily_reports' },
      { table: 'department_narratives' },
      { table: 'store_requests' },
      { table: 'challenge_resolutions' }
    ],
    onDataChange: refreshAllData,
  })

  useEffect(() => {
    loadData()
  }, [loadData])

  const visibleStoreRequests = useMemo(() => {
    const base = preEventNeedsEnabled
      ? storeRequests
      : storeRequests.filter(r => r.request_type !== 'pre_event')
    if (isCoordinatorAssistant && profile?.id) {
      return base.filter(r => r.assigned_approver_id === profile.id)
    }
    return base
  }, [storeRequests, preEventNeedsEnabled, isCoordinatorAssistant, profile])

  const handleCellClick = (dept: Department, day: any) => {
    const rep = reports.find(r => 
      r.department_id === dept.id && 
      isSameEventDay(r.event_day_id, day.id, eventDays)
    )
    const narr = narratives.find(n => 
      n.department_id === dept.id && 
      isSameEventDay(n.event_day_id, day.id, eventDays)
    )
    setSelectedCell({ dept, day })
    setActiveReport(rep || null)
    setActiveNarrative(narr || null)
    setReviewerNote(rep?.metrics_data?.reviewer_feedback?.note || '')
    setReportActionLoading(false)
    setIsSheetOpen(true)
  }

  const handleStatusChange = async (newStatus: string, feedbackNote?: string) => {
    if (isReadOnlyObserver(profile)) {
      showToast('Read-only oversight accounts cannot review or approve reports.', 'error')
      return
    }
    if (!activeReport || !profile) return
    setReportActionLoading(true)
    const supabase = getClient()
    try {
      const existingMetrics = activeReport.metrics_data || {}
      const updatedMetrics = {
        ...existingMetrics,
        reviewer_feedback: feedbackNote?.trim()
          ? {
              note: feedbackNote.trim(),
              reviewer_name: profile.full_name || profile.email,
              reviewer_id: profile.id,
              timestamp: new Date().toISOString(),
              action: newStatus,
            }
          : existingMetrics.reviewer_feedback,
      }

      const { error } = await supabase
        .from('daily_reports')
        .update({ status: newStatus, metrics_data: updatedMetrics })
        .eq('id', activeReport.id)

      if (error) throw error
      showToast(`Report status updated to ${newStatus.toUpperCase()}`, 'success')
      setIsSheetOpen(false)
      loadData()
    } catch (err: any) {
      setReportActionLoading(false)
      showToast(`Failed to update status: ${err.message}`, 'error')
    }
  }

  // Store Requisition Actions (routed through server API to enforce RBAC, stock reservations & notifications)
  const handleReqAction = async (status: 'approved' | 'declined') => {
    if (!selectedReq) return
    setActionLoading(true)
    try {
      const res = await fetch('/api/update-store-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: selectedReq.id,
          status,
          reviewerComments: actionComments,
        }),
      })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Failed to update requisition')
      showToast(`Requisition ${status}!`, 'success')
      setSelectedReq(null)
      setActionComments('')
      loadData()
    } catch (err: any) {
      showToast(`Failed: ${err.message}`, 'error')
    } finally {
      setActionLoading(false)
    }
  }

  const handleDelegate = async () => {
    if (!selectedReq) return
    setActionLoading(true)
    try {
      const res = await fetch('/api/delegate-store-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: selectedReq.id,
          assignedApproverId: delegateId === 'none' ? null : delegateId,
        }),
      })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Delegation failed')
      showToast('Authority delegated successfully!', 'success')
      setSelectedReq(null)
      setDelegateId('none')
      loadData()
    } catch (err: any) {
      showToast(`Delegation failed: ${err.message}`, 'error')
    } finally {
      setActionLoading(false)
    }
  }

  const kpis = useMemo(() => {
    const isAll = selectedFocusDays.includes('all')

    let activeDayIds: string[] = []
    if (isAll) {
      activeDayIds = eventDays.length > 0 ? eventDays.map(d => d.id) : ['day-1', 'day-2', 'day-3', 'day-4', 'day-5', 'day-6']
    } else {
      selectedFocusDays.forEach(id => {
        if (id === 'days-1-3') {
          activeDayIds.push('day-1', 'day-2', 'day-3')
        } else if (id === 'days-4-6') {
          activeDayIds.push('day-4', 'day-5', 'day-6')
        } else {
          activeDayIds.push(id)
        }
      })
      activeDayIds = Array.from(new Set(activeDayIds))
    }

    const matchedReports = reports.filter(r => 
      isAll || activeDayIds.some(dayId => isSameEventDay(r.event_day_id, dayId, eventDays))
    )

    const submittedCount = matchedReports.filter(r => ['submitted', 'reviewed', 'approved'].includes(r.status)).length
    const numDaysSelected = activeDayIds.length > 0 ? activeDayIds.length : 1
    const expectedSubmissionsCount = departments.length * numDaysSelected
    const missingCount = Math.max(0, expectedSubmissionsCount - submittedCount)
    const needingReview = matchedReports.filter(r => r.status === 'submitted').length

    const pendingReqs = visibleStoreRequests.filter(r => r.status === 'pending_coordinator').length
    const approvedReqs = visibleStoreRequests.filter(r => r.status === 'approved' || r.status === 'in_progress' || r.status === 'partially_fulfilled').length
    const deliveredReqs = visibleStoreRequests.filter(r => r.status === 'delivered').length

    let offeringSum = 0
    matchedReports.forEach(r => {
      const deptName = departments.find(d => d.id === r.department_id)?.name
      if (isClassProgramDept(deptName)) return

      const mData = r.metrics_data || {}
      const rawVal = mData.offering ?? mData.offering_amount ?? mData.total_offering ?? mData.offering_collected ?? mData.custom_schema?.offering ?? mData.custom_schema?.total_offering ?? 0
      offeringSum += parseOfferingAmount(rawVal)
    })

    let selectedDaysLabel = 'All Event Days'
    if (!isAll) {
      if (selectedFocusDays.length === 1) {
        if (selectedFocusDays[0] === 'days-1-3') selectedDaysLabel = 'Days 1 – 3'
        else if (selectedFocusDays[0] === 'days-4-6') selectedDaysLabel = 'Days 4 – 6'
        else {
          const dObj = eventDays.find(d => isSameEventDay(d.id, selectedFocusDays[0], eventDays))
          selectedDaysLabel = dObj ? `Day ${dObj.day_number}` : selectedFocusDays[0].toUpperCase()
        }
      } else {
        selectedDaysLabel = `${selectedFocusDays.length} Selected Days`
      }
    }

    return {
      reporting: submittedCount,
      expectedSubmissions: expectedSubmissionsCount,
      complianceRate: expectedSubmissionsCount > 0 ? Math.round((submittedCount / expectedSubmissionsCount) * 100) : 0,
      missing: missingCount,
      review: needingReview,
      pendingReqs,
      approvedReqs,
      deliveredReqs,
      offeringSum,
      selectedDaysLabel,
      isAll
    }
  }, [reports, departments, selectedFocusDays, eventDays, visibleStoreRequests])

  // Department Performance Rankings
  const deptRankings = useMemo(() => {
    return departments.map(d => {
      const deptReports = reports.filter(r => r.department_id === d.id)
      const approvedCount = deptReports.filter(r => r.status === 'approved').length
      const submittedCount = deptReports.filter(r => ['submitted', 'reviewed', 'approved'].includes(r.status)).length
      const complianceRate = eventDays.length > 0 ? Math.round((submittedCount / eventDays.length) * 100) : 0
      return {
        id: d.id,
        name: d.name,
        totalSubmitted: submittedCount,
        approvedCount,
        complianceRate
      }
    }).sort((a, b) => b.complianceRate - a.complianceRate || b.totalSubmitted - a.totalSubmitted)
  }, [departments, reports, eventDays])

  const aggregatedChallenges = useMemo(() => {
    const list: Array<{
      id: string
      departmentId: string
      deptName: string
      dayNumber: number | string
      dayId: string
      challenges: string
      solutions?: string
      status: 'open' | 'acknowledged' | 'resolved'
      resolutionNote?: string
      resolvedByName?: string
      resolvedAt?: string
    }> = []

    reports.forEach(r => {
      const dn = r.metrics_data?.daily_narrative || {}
      const challengeText = dn.challenges || r.metrics_data?.custom_schema?.challenges || ''
      const solutionText = dn.recommendations || r.metrics_data?.custom_schema?.recommendations || ''

      if (challengeText && String(challengeText).trim().length > 0) {
        const dept = departments.find(d => d.id === r.department_id)
        const day = eventDays.find(e => isSameEventDay(e.id, r.event_day_id, eventDays))
        const key = `rep-${r.id}`
        const res = resolutionsMap[key]
        list.push({
          id: key,
          departmentId: r.department_id,
          deptName: dept?.name || 'Department',
          dayNumber: day?.day_number || 1,
          dayId: r.event_day_id,
          challenges: String(challengeText).trim(),
          solutions: solutionText ? String(solutionText).trim() : undefined,
          status: res?.resolution_status === 'resolved' ? 'resolved' : res?.resolution_status === 'acknowledged' ? 'acknowledged' : 'open',
          resolutionNote: res?.resolution_note || undefined,
          resolvedByName: res?.resolved_by_name || undefined,
          resolvedAt: res?.resolved_at || undefined,
        })
      }
    })

    narratives.forEach(n => {
      if (n.challenges && n.challenges.trim().length > 0) {
        const dept = departments.find(d => d.id === n.department_id)
        const day = eventDays.find(e => isSameEventDay(e.id, n.event_day_id, eventDays))
        const key = `narr-${n.id}`
        const res = resolutionsMap[key]
        const exists = list.some(item => item.deptName === (dept?.name || 'Department') && item.challenges === n.challenges.trim())
        if (!exists) {
          list.push({
            id: key,
            departmentId: n.department_id,
            deptName: dept?.name || 'Department',
            dayNumber: day?.day_number || 1,
            dayId: n.event_day_id,
            challenges: n.challenges.trim(),
            solutions: n.solutions ? n.solutions.trim() : undefined,
            status: res?.resolution_status === 'resolved' ? 'resolved' : res?.resolution_status === 'acknowledged' ? 'acknowledged' : 'open',
            resolutionNote: res?.resolution_note || undefined,
            resolvedByName: res?.resolved_by_name || undefined,
            resolvedAt: res?.resolved_at || undefined,
          })
        }
      }
    })

    // Open challenges at top; Resolved challenges at bottom, sorted by most-recently-resolved first
    // Keep Open & Receiving Attention in stable order so acknowledging a card flips it in place;
    // move Treated items to the bottom sorted by most-recently-treated first.
    const activeItems = list.filter(i => i.status !== 'resolved')
    const resolvedItems = list.filter(i => i.status === 'resolved').sort((a, b) => {
      return new Date(b.resolvedAt || 0).getTime() - new Date(a.resolvedAt || 0).getTime()
    })

    return [...activeItems, ...resolvedItems]
  }, [reports, narratives, departments, eventDays, resolutionsMap])

  const handleConfirmResolve = async () => {
    if (!resolvingItem) return
    setResolvingLoading(true)

    try {
      const res = await fetch('/api/challenges/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeKey: resolvingItem.id,
          status: 'resolved',
          resolutionNote: resolutionNoteInput.trim() || undefined,
          departmentId: resolvingItem.departmentId,
          dayNumber: resolvingItem.dayNumber,
          challengeText: resolvingItem.challenges,
        })
      })
      const data = await res.json()

      if (data.success && data.resolution) {
        setResolutionsMap(prev => ({
          ...prev,
          [resolvingItem.id]: data.resolution
        }))
        showToast(`Challenge for ${resolvingItem.deptName} marked as treated / resolved`, 'success')
        setResolvingItem(null)
        setResolutionNoteInput('')
      } else {
        showToast(data.error || 'Failed to update challenge status', 'error')
      }
    } catch (err: any) {
      showToast(`Error: ${err.message}`, 'error')
    } finally {
      setResolvingLoading(false)
    }
  }

  const handleAcknowledgeChallenge = async (item: { id: string; departmentId: string; deptName: string; dayNumber: number | string; challenges: string }) => {
    if (isReadOnlyObserver(profile)) return
    setAcknowledgingId(item.id)
    try {
      const res = await fetch('/api/challenges/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeKey: item.id,
          status: 'acknowledged',
          departmentId: item.departmentId,
          dayNumber: item.dayNumber,
          challengeText: item.challenges,
        }),
      })
      const data = await res.json()
      if (data.success && data.resolution) {
        setResolutionsMap(prev => ({
          ...prev,
          [item.id]: data.resolution,
        }))
        showToast(`Notified ${item.deptName} HOD that their challenge is receiving attention`, 'success')
      } else {
        showToast(data.error || 'Failed to acknowledge challenge', 'error')
      }
    } catch (err: any) {
      showToast(`Error: ${err.message}`, 'error')
    } finally {
      setAcknowledgingId(null)
    }
  }

  const filteredChallenges = useMemo(() => {
    if (challengeFilter === 'all') return aggregatedChallenges
    return aggregatedChallenges.filter(c => c.status === challengeFilter)
  }, [aggregatedChallenges, challengeFilter])

  const handleSendChallengeUpdate = async () => {
    if (!updatingChallengeItem || isReadOnlyObserver(profile)) return
    const note = progressNoteInput.trim()
    if (!note) {
      showToast('Please enter a short progress update for the HOD.', 'warning')
      return
    }
    setSendingUpdateLoading(true)
    try {
      const res = await fetch('/api/challenges/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeKey: updatingChallengeItem.id,
          status: 'acknowledged',
          resolutionNote: note,
          departmentId: updatingChallengeItem.departmentId,
          dayNumber: updatingChallengeItem.dayNumber,
          challengeText: updatingChallengeItem.challenges,
        }),
      })
      const data = await res.json()
      if (data.success && data.resolution) {
        setResolutionsMap(prev => ({
          ...prev,
          [updatingChallengeItem.id]: data.resolution,
        }))
        showToast(`Progress update sent to ${updatingChallengeItem.deptName} HOD`, 'success')
        setUpdatingChallengeItem(null)
        setProgressNoteInput('')
      } else {
        showToast(data.error || 'Failed to send progress update', 'error')
      }
    } catch (err: any) {
      showToast(`Error: ${err.message}`, 'error')
    } finally {
      setSendingUpdateLoading(false)
    }
  }

  const handleReopenChallenge = async (challengeKey: string, deptName: string) => {
    try {
      const res = await fetch('/api/challenges/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeKey,
          status: 'open'
        })
      })
      const data = await res.json()

      if (data.success) {
        setResolutionsMap(prev => ({
          ...prev,
          [challengeKey]: { resolution_status: 'open' }
        }))
        showToast(`Challenge for ${deptName} reopened`, 'success')
      } else {
        showToast(data.error || 'Failed to reopen challenge', 'error')
      }
    } catch (err: any) {
      showToast(`Error: ${err.message}`, 'error')
    }
  }

  const getCellStatusClass = (deptId: string, dayId: string): string => {
    const report = reports.find(r => r.department_id === deptId && isSameEventDay(r.event_day_id, dayId, eventDays))
    if (!report) return 'bg-red-500/12 text-red-700 dark:text-red-300 border border-red-500/25'
    switch (report.status) {
      case 'draft':     return 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border border-slate-500/25'
      case 'submitted': return 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/25'
      case 'reviewed':  return 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25'
      case 'approved':  return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-700 dark:text-emerald-400 border border-emerald-500/25'
      default:          return 'bg-muted text-muted-foreground border border-border'
    }
  }

  const getCellStatusLabel = (deptId: string, dayId: string) => {
    const report = reports.find(r => r.department_id === deptId && isSameEventDay(r.event_day_id, dayId, eventDays))
    if (!report) return 'Missing'
    return report.status.charAt(0).toUpperCase() + report.status.slice(1)
  }

  if (!profile) {
    return <DtceWorkspaceLoader title="Executive Desk" steps={['Verifying executive session…', 'Loading event telemetry…', 'Synchronizing reports…']} />
  }

  return (
    <div className="min-h-screen" style={{ background: 'var(--background)' }}>
      <main className="max-w-[1400px] mx-auto px-4 md:px-6 py-8 space-y-6">

        {/* Background Web Push Alert Banner */}
        <PushPermissionBanner userId={profile?.id} />

        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 animate-fade-in-up">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="h-2 w-2 rounded-full bg-purple-400 animate-ping" />
              <span className="text-[11px] font-semibold tracking-widest text-purple-700 dark:text-purple-400 uppercase">
                {profile?.role === 'national_coordinator' ? (isGeneralSecretary(profile) ? 'General Secretary Executive Desk' : 'National Coordinator Executive Desk') : isCoordinatorAssistant ? 'Coordinator Assistant View' : 'Secretariat Command Centre'}
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {profile?.role === 'national_coordinator' ? 'National Operations Dashboard' : 'Secretariat Command Centre'}
            </h1>
            <p className="text-[13px] text-muted-foreground mt-0.5">
              Comprehensive analytics, performance tracking, and store requisitions oversight.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5 text-purple-500 flex-shrink-0" />
                <span className="text-[12px] font-semibold text-muted-foreground">Focus Day:</span>
                <ModernSelect
                  value={selectedFocusDays.length === 1 ? selectedFocusDays[0] : selectedFocusDays.includes('all') ? 'all' : 'custom'}
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === 'all') setSelectedFocusDays(['all'])
                    else if (val === 'days-1-3') setSelectedFocusDays(['days-1-3'])
                    else if (val === 'days-4-6') setSelectedFocusDays(['days-4-6'])
                    else setSelectedFocusDays([val])
                  }}
                  className="h-8 rounded-lg px-3 text-[12px] font-medium text-foreground bg-card border border-border cursor-pointer outline-none focus:ring-1 focus:ring-purple-500"
                >
                  <option value="all" className="bg-card text-foreground">All Event Days (Total)</option>
                  <option value="days-1-3" className="bg-card text-foreground">Days 1 – 3 (First Half)</option>
                  <option value="days-4-6" className="bg-card text-foreground">Days 4 – 6 (Second Half)</option>
                  {eventDays.map(d => (
                    <option key={d.id} value={d.id} className="bg-card text-foreground">
                      Day {d.day_number} — {new Date(d.date).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}
                    </option>
                  ))}
                  {selectedFocusDays.length > 1 && !selectedFocusDays.includes('all') && !selectedFocusDays.includes('days-1-3') && !selectedFocusDays.includes('days-4-6') && (
                    <option value="custom" className="bg-card text-foreground">Custom ({selectedFocusDays.length} Days Selected)</option>
                  )}
                </ModernSelect>
              </div>

              <Button size="sm" variant="outline" onClick={() => router.push('/dashboard/store-requisitions')} className="text-xs h-9">
                Store Requisitions Console ({kpis.pendingReqs} Pending)
              </Button>
            </div>

            {/* Multi-Day Selection Toggle Badges */}
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mr-1">Filter Days:</span>
              <button
                onClick={() => setSelectedFocusDays(['all'])}
                className={`px-3 py-1.5 min-h-[32px] rounded-md text-[10px] font-bold transition-all cursor-pointer border ${
                  selectedFocusDays.includes('all')
                    ? 'bg-purple-600 text-white border-purple-500 shadow-xs'
                    : 'bg-muted/40 text-muted-foreground border-border/40 hover:bg-muted'
                }`}
              >
                All Days
              </button>
              {eventDays.map(d => {
                const isSel = !selectedFocusDays.includes('all') && selectedFocusDays.some(id => isSameEventDay(id, d.id, eventDays))
                return (
                  <button
                    key={d.id}
                    onClick={() => {
                      if (selectedFocusDays.includes('all')) {
                        setSelectedFocusDays([d.id])
                      } else {
                        if (isSel) {
                          const next = selectedFocusDays.filter(id => !isSameEventDay(id, d.id, eventDays))
                          setSelectedFocusDays(next.length === 0 ? ['all'] : next)
                        } else {
                          setSelectedFocusDays([...selectedFocusDays.filter(id => id !== 'days-1-3' && id !== 'days-4-6'), d.id])
                        }
                      }
                    }}
                    className={`px-3 py-1.5 min-h-[32px] rounded-md text-[10px] font-bold transition-all cursor-pointer border ${
                      isSel
                        ? 'bg-purple-600 text-white border-purple-500 shadow-xs'
                        : 'bg-muted/40 text-muted-foreground border-border/40 hover:bg-muted'
                    }`}
                  >
                    Day {d.day_number}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Tab Switcher (Linear Cohesive Track) */}
        <div className="p-1 bg-muted/40 dark:bg-slate-800/40 rounded-xl border border-border/30 flex overflow-x-auto sm:flex-wrap items-center gap-1">
          {[
            { key: 'overview', label: 'Overview & Matrix' },
            { key: 'store-requisitions', label: `Store Requisitions (${kpis.pendingReqs})` },
            { key: 'challenges', label: `Reported Challenges (${aggregatedChallenges.length})` },
          ].map(t => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key as any)}
              className={`text-xs font-semibold px-3.5 py-1.5 min-h-[36px] rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === t.key
                  ? 'bg-background text-foreground shadow-xs border border-border/50 font-bold'
                  : 'text-muted-foreground hover:text-foreground hover:bg-background/40'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* TAB 1: OVERVIEW & MATRIX (KPI Cards are rendered ONLY here as requested) */}
        {activeTab === 'overview' && (
          <div className="space-y-6 animate-fade-in-up">
            {/* KPI Cards Bar (Stripe Pattern Elevation & Typography) */}
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Reporting Submissions</span>
                <span className="text-2xl sm:text-3xl font-extrabold font-mono text-foreground mt-2 mb-0.5 tracking-tight block truncate">
                  {kpis.reporting} <span className="text-xs font-sans text-muted-foreground">/ {kpis.expectedSubmissions}</span>
                </span>
                <span className="text-[10px] text-emerald-600 dark:text-emerald-700 dark:text-emerald-400 font-semibold block truncate">{kpis.complianceRate}% compliance</span>
              </div>

              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Missing Reports</span>
                <span className="text-2xl sm:text-3xl font-extrabold font-mono mt-2 mb-0.5 tracking-tight block truncate" style={{ color: kpis.missing > 0 ? '#EF4444' : '#10B981' }}>{kpis.missing}</span>
                <span className="text-[10px] text-muted-foreground font-medium block truncate">Pending submission</span>
              </div>

              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Awaiting Review</span>
                <span className="text-2xl sm:text-3xl font-extrabold font-mono text-blue-600 dark:text-blue-400 mt-2 mb-0.5 tracking-tight block truncate">{kpis.review}</span>
                <span className="text-[10px] text-muted-foreground font-medium block truncate">Daily reports pending</span>
              </div>

              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-amber-700 dark:text-amber-700 dark:text-amber-400 uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Pending Store Reqs</span>
                <span className="text-2xl sm:text-3xl font-extrabold font-mono text-amber-600 dark:text-amber-700 dark:text-amber-400 mt-2 mb-0.5 tracking-tight block truncate">{kpis.pendingReqs}</span>
                <span className="text-[10px] text-muted-foreground font-medium block truncate">Requires approval</span>
              </div>

              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-emerald-700 dark:text-emerald-700 dark:text-emerald-400 uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Fulfilled Store Reqs</span>
                <span className="text-2xl sm:text-3xl font-extrabold font-mono text-emerald-600 dark:text-emerald-700 dark:text-emerald-400 mt-2 mb-0.5 tracking-tight block truncate">{kpis.deliveredReqs}</span>
                <span className="text-[10px] text-muted-foreground font-medium block truncate">Delivered by Stores</span>
              </div>

              <div className="bg-card rounded-xl p-3 sm:p-4 border border-border/50 shadow-[0_1px_3px_rgba(15,42,74,0.06),0_1px_2px_rgba(15,42,74,0.04)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-all duration-150 hover:shadow-[0_3px_8px_rgba(15,42,74,0.08)] min-w-0 overflow-hidden">
                <span className="text-[10px] sm:text-[11px] font-bold text-purple-700 dark:text-purple-700 dark:text-purple-400 uppercase tracking-wide sm:tracking-wider leading-tight block line-clamp-2">Recorded Offering</span>
                <span className="text-[1.15rem] sm:text-xl lg:text-2xl font-extrabold font-mono text-purple-600 dark:text-purple-700 dark:text-purple-400 mt-2 mb-0.5 tracking-tight block truncate">
                  ₦{kpis.offeringSum.toLocaleString()}
                </span>
                <span className="text-[10px] text-muted-foreground font-medium block truncate">
                  {kpis.selectedDaysLabel} aggregate
                </span>
              </div>
            </div>

            {/* Registration Two-Channel & Pre-Event Fulfillment Analytics (Super Admin & National Coordinator ONLY) */}
            {(profile?.role === 'super_admin' || profile?.role === 'national_coordinator' || profile?.role === 'coordinator') && (
              <RegistrationInsightPanel userRole={profile?.role} />
            )}

            <div className="glass-card overflow-hidden animate-fade-in-up-delay-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 sm:px-5 py-3.5 border-b border-border">
                <div className="flex items-center gap-2">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-muted-foreground" strokeWidth="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
                  <span className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wide">Department Submission Matrix</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: 'rgba(16,185,129,0.4)' }} />Approved</span>
                  <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: 'rgba(59,130,246,0.4)' }} />Reviewed</span>
                  <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: 'rgba(245,158,11,0.4)' }} />Submitted</span>
                  <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: 'rgba(239,68,68,0.3)' }} />Missing</span>
                </div>
              </div>
              <div className="overflow-x-auto scrollbar-hide">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-border bg-muted/30">
                      <th className="py-2.5 px-3 sm:px-4 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground min-w-[140px] sm:w-56 border-r border-border sticky left-0 z-10 bg-card">
                        Department
                      </th>
                      {eventDays.map((day) => (
                        <th key={day.id} className="py-2.5 px-3 text-center text-[11px] font-semibold uppercase tracking-wider text-muted-foreground border-r border-border" style={{ minWidth: '96px' }}>
                          Day {day.day_number}
                          <div className="text-[10px] font-normal text-muted-foreground normal-case tracking-normal">
                            {new Date(`${day.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {departments.slice((matrixPage - 1) * matrixPageSize, matrixPage * matrixPageSize).map((dept) => (
                      <tr key={dept.id} className="border-b border-border/50 hover:bg-muted/10 transition-colors">
                        <td className="py-2 px-3 sm:px-4 text-xs sm:text-[13px] font-medium text-foreground border-r border-border sticky left-0 z-10 bg-card">
                          {dept.name}
                        </td>
                        {eventDays.map((day) => (
                          <td key={day.id} className="p-1.5 border-r border-border/50">
                            <button
                              onClick={() => handleCellClick(dept, day)}
                              className={`w-full rounded-md py-1 px-2 text-[11px] font-semibold font-tabular tracking-[0.03em] whitespace-nowrap transition-all duration-150 cursor-pointer ${getCellStatusClass(dept.id, day.id)}`}
                            >
                              {getCellStatusLabel(dept.id, day.id)}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="p-4 border-t border-border/50">
                <DataTablePagination
                  currentPage={matrixPage}
                  totalPages={Math.ceil(departments.length / matrixPageSize)}
                  totalItems={departments.length}
                  pageSize={matrixPageSize}
                  onPageChange={setMatrixPage}
                  onPageSizeChange={setMatrixPageSize}
                />
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: STORE REQUISITIONS CONSOLE */}
        {activeTab === 'store-requisitions' && (
          <div className="space-y-4 animate-fade-in-up">
            <Card className="glass-card border-none">
              <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold text-foreground uppercase tracking-wider">
                    {preEventNeedsEnabled ? 'Pre-Event Needs Lists & Live Store Requisitions' : 'Store Requisitions'}
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {preEventNeedsEnabled
                      ? 'Review departmental Pre-Event Needs Lists (for market purchase) and Live Store Requisitions (from Central Stores stock).'
                      : 'Review departmental store requisitions (from Central Stores stock).'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {preEventNeedsEnabled && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => router.push('/dashboard/market-list')}
                    className="text-xs h-8 cursor-pointer border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20 font-bold"
                  >
                    <ShoppingCart className="h-3.5 w-3.5" /> Pre-Event Market Analytics
                  </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => router.push('/dashboard/store-requisitions')}
                    className="text-xs h-8 cursor-pointer font-bold"
                  >
                    Open Full Approvals Console &rarr;
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {visibleStoreRequests.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No needs lists or store requisitions found.</p>
                ) : (
                  visibleStoreRequests
                    .slice((reqsPage - 1) * reqsPageSize, reqsPage * reqsPageSize)
                    .map((req) => {
                    const cfg = STATUS_CONFIG[req.status] || STATUS_CONFIG.pending_coordinator
                    const isPreEvent = req.request_type === 'pre_event'
                    return (
                      <div key={req.id} className="border border-border rounded-xl p-4 space-y-3 bg-background/25">
                        <div className="flex justify-between items-start gap-4">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13px] font-bold text-foreground">
                                {req.department?.name} Department
                              </span>
                              {isPreEvent ? (
                                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/30">
                                  <ShoppingCart className="h-3.5 w-3.5 inline mr-1.5" /> Pre-Event Needs List (Market Purchase)
                                </span>
                              ) : (
                                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-700 dark:text-amber-400 border border-amber-500/30">
                                  <Package className="h-3.5 w-3.5 inline mr-1.5" /> Live Event Store Requisition
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-muted-foreground block mt-0.5">
                              Submitted on {new Date(req.created_at).toLocaleDateString()}
                            </span>
                          </div>
                          <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full" style={{ background: cfg.bg, color: cfg.color, border: cfg.border }}>
                            {isPreEvent && req.status === 'approved' ? 'Approved for Market Purchase' : cfg.label}
                          </span>
                        </div>

                        <div className="p-3 bg-background/40 border border-border rounded-lg space-y-2">
                          <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest block font-sans">Requisition Items:</span>
                          <div className="space-y-1.5 text-xs">
                            {(Array.isArray(req.items_json) ? req.items_json : []).map((it: any, idx: number) => {
                              const reqQty = it.requested_quantity ?? it.quantity
                              const appQty = it.approved_quantity ?? it.quantity
                              const isAdjusted = reqQty !== undefined && appQty !== undefined && reqQty !== appQty

                              return (
                                <div key={idx} className="flex justify-between items-center p-2 rounded-lg bg-background/60 border border-border/40">
                                  <span className="text-foreground font-semibold">{it.name}</span>
                                  <div className="flex items-center gap-2 font-mono">
                                    {isAdjusted ? (
                                      <span className="text-xs">
                                        <span className="line-through text-muted-foreground mr-1">Req: {reqQty}</span>
                                        <span className="font-bold text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">Approved: {appQty}</span>
                                      </span>
                                    ) : (
                                      <span className="font-bold text-foreground bg-muted/40 px-2 py-0.5 rounded">
                                        × {appQty || reqQty}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>

                        {req.reviewer_comments && (
                          <div className="text-[11px] p-2 bg-background/50 border border-border rounded-lg text-muted-foreground">
                            <strong>Remarks:</strong> {req.reviewer_comments}
                          </div>
                        )}

                        <div className="flex gap-2 justify-end pt-1">
                          {req.status === 'pending_coordinator' ? (
                            <Button 
                              size="sm" 
                              variant="outline" 
                              onClick={() => router.push(`/dashboard/store-requisitions?id=${req.id}`)} 
                              className="text-xs h-8 cursor-pointer border-blue-500/30 text-blue-700 dark:text-blue-400 hover:bg-blue-500/15 hover:text-blue-800 dark:hover:text-blue-300 transition-colors font-semibold"
                            >
                              Review &amp; Approve &rarr;
                            </Button>
                          ) : (
                            <Button 
                              size="sm" 
                              variant="outline" 
                              onClick={() => router.push(`/dashboard/store-requisitions?id=${req.id}`)} 
                              className="text-xs h-8 cursor-pointer border-border text-foreground hover:bg-accent transition-colors font-semibold"
                            >
                              View Details &rarr;
                            </Button>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}

                <DataTablePagination
                  currentPage={reqsPage}
                  totalPages={Math.ceil(visibleStoreRequests.length / reqsPageSize)}
                  totalItems={visibleStoreRequests.length}
                  pageSize={reqsPageSize}
                  onPageChange={setReqsPage}
                  onPageSizeChange={setReqsPageSize}
                  pageSizeOptions={[5, 10, 20]}
                />
              </CardContent>
            </Card>
          </div>
        )}

        {/* TAB 3: DEPT PERFORMANCE RANKINGS */}
        {activeTab === 'rankings' && (
          <Card className="glass-card border-none animate-fade-in-up">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground uppercase tracking-wider">
                Department Performance Leaderboard
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {deptRankings.map((dept, index) => (
                  <div key={dept.id} className="flex items-center justify-between p-3 rounded-xl border border-border bg-background/25">
                    <div className="flex items-center gap-3">
                      <span className={`h-7 w-7 rounded-full flex items-center justify-center font-bold text-xs ${
                        index === 0 ? 'bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40' :
                        index === 1 ? 'bg-slate-400/20 text-slate-300 border border-slate-400/40' :
                        index === 2 ? 'bg-orange-600/20 text-orange-700 dark:text-orange-400 border border-orange-600/40' :
                        'bg-muted text-muted-foreground'
                      }`}>
                        #{index + 1}
                      </span>
                      <div>
                        <p className="text-xs font-bold text-foreground">{dept.name}</p>
                        <p className="text-[10px] text-muted-foreground">{dept.totalSubmitted} report(s) submitted • {dept.approvedCount} approved</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold text-emerald-700 dark:text-emerald-400">{dept.complianceRate}%</p>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Compliance</p>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {/* TAB 3: INVENTORY OVERSIGHT (Read-Only National Coordinator Oversight) */}
        {activeTab === 'inventory-oversight' && profile?.role !== 'coordinator' && !isCoordinatorAssistant && (
          <div className="animate-fade-in-up">
            <InventoryReportsView readOnly={true} />
          </div>
        )}

        {/* TAB 4: REPORTED CHALLENGES */}
        {activeTab === 'challenges' && (
          <Card className="glass-card border-none animate-fade-in-up">
            <CardHeader className="flex flex-row items-center justify-between gap-4 flex-wrap">
              <div>
                <CardTitle className="text-base font-bold text-foreground uppercase tracking-wider">
                  Aggregated Operational Challenges &amp; Solutions
                </CardTitle>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Review departmental bottlenecks, track resolutions, and log corrective actions.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setChallengeFilter('all'); setChallengesPage(1) }}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-all cursor-pointer ${
                    challengeFilter === 'all'
                      ? 'bg-foreground text-background border-foreground'
                      : 'text-muted-foreground bg-muted/40 border-border hover:text-foreground'
                  }`}
                >
                  All ({aggregatedChallenges.length})
                </button>
                <button
                  type="button"
                  onClick={() => { setChallengeFilter('open'); setChallengesPage(1) }}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-all cursor-pointer ${
                    challengeFilter === 'open'
                      ? 'bg-red-600 text-white border-red-600'
                      : 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-500/20 hover:bg-red-500/20'
                  }`}
                >
                  {aggregatedChallenges.filter(c => c.status === 'open').length} Open
                </button>
                <button
                  type="button"
                  onClick={() => { setChallengeFilter('acknowledged'); setChallengesPage(1) }}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-all cursor-pointer ${
                    challengeFilter === 'acknowledged'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/25 hover:bg-amber-500/20'
                  }`}
                >
                  {aggregatedChallenges.filter(c => c.status === 'acknowledged').length} Receiving Attention
                </button>
                <button
                  type="button"
                  onClick={() => { setChallengeFilter('resolved'); setChallengesPage(1) }}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-all cursor-pointer ${
                    challengeFilter === 'resolved'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/20 hover:bg-emerald-500/20'
                  }`}
                >
                  {aggregatedChallenges.filter(c => c.status === 'resolved').length} Treated
                </button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {filteredChallenges.length === 0 ? (
                <p className="text-xs text-muted-foreground italic p-4 text-center">
                  {aggregatedChallenges.length === 0
                    ? 'No operational challenges reported across departments yet.'
                    : 'No challenges match the selected status filter.'}
                </p>
              ) : (
                filteredChallenges
                  .slice((challengesPage - 1) * challengesPageSize, challengesPage * challengesPageSize)
                  .map((item) => {
                    const isResolved = item.status === 'resolved'
                    const isAcknowledged = item.status === 'acknowledged'

                    return (
                      <div
                        key={item.id}
                        className={`p-4 rounded-xl border transition-all duration-200 space-y-3 ${
                          isResolved
                            ? 'bg-slate-100/90 dark:bg-slate-900/40 border-emerald-300 dark:border-emerald-500/20 shadow-xs'
                            : 'bg-card border-border hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        {/* Header Row */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-slate-100">{item.deptName} Department</span>
                            <span className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-500/10 px-2 py-0.5 rounded-full border border-purple-200 dark:border-purple-500/20">
                              Day {item.dayNumber}
                            </span>
                          </div>
                          {isResolved ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-500/30">
                              <CheckCircle2 size={12} />
                              <span>Treated / Resolved</span>
                            </span>
                          ) : isAcknowledged ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 dark:text-amber-400 bg-amber-100 dark:bg-amber-500/15 px-2.5 py-0.5 rounded-full border border-amber-300 dark:border-amber-500/30">
                              <Clock size={12} />
                              <span>Receiving Attention</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-400 bg-rose-100 dark:bg-rose-500/10 px-2.5 py-0.5 rounded-full border border-rose-200 dark:border-rose-500/30">
                              <AlertCircle size={12} />
                              <span>Open Bottlenecks</span>
                            </span>
                          )}
                        </div>

                        {/* Content Row */}
                        <div className="text-xs space-y-2">
                          <div>
                            <strong className="text-slate-600 dark:text-slate-400 uppercase tracking-wider text-[10px] block font-bold mb-0.5">Challenge:</strong>
                            <p className={isResolved ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-rose-600 dark:text-rose-400 font-semibold'}>
                              {item.challenges}
                            </p>
                          </div>
                          {item.solutions && (
                            <div>
                              <strong className="text-slate-600 dark:text-slate-400 uppercase tracking-wider text-[10px] block font-bold mt-1 mb-0.5">Proposed Solution:</strong>
                              <p className="text-emerald-700 dark:text-emerald-700 dark:text-emerald-400 font-semibold">
                                {item.solutions}
                              </p>
                            </div>
                          )}
                        </div>

                        {/* Resolution Audit Note */}
                        {item.resolutionNote && (
                          <div className={`p-3 rounded-lg border text-xs space-y-1 ${
                            isResolved
                              ? 'bg-emerald-100/70 dark:bg-emerald-950/30 border-emerald-300/80 dark:border-emerald-500/30'
                              : 'bg-amber-100/60 dark:bg-amber-950/25 border-amber-300/70 dark:border-amber-500/30'
                          }`}>
                            <div className={`flex items-center justify-between text-[10px] font-bold uppercase ${
                              isResolved ? 'text-emerald-800 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-400'
                            }`}>
                              <span>{isResolved ? 'Resolution Note:' : 'Latest Progress Update:'}</span>
                              <span>{item.resolvedAt ? new Date(item.resolvedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</span>
                            </div>
                            <p className={isResolved ? 'text-emerald-900 dark:text-emerald-200 font-medium' : 'text-amber-950 dark:text-amber-200 font-medium'}>
                              {item.resolutionNote}
                            </p>
                          </div>
                        )}

                        {/* Footer Actions (Super Admin & National Coordinator ONLY) */}
                        {(profile?.role === 'super_admin' || profile?.role === 'national_coordinator' || profile?.role === 'coordinator') && !isReadOnlyObserver(profile) && (
                          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                            {isResolved ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleReopenChallenge(item.id, item.deptName)}
                                className="h-8 px-3 text-xs border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer transition-colors shadow-2xs"
                              >
                                <RotateCcw size={12} className="mr-1.5" />
                                <span>Reopen Challenge</span>
                              </Button>
                            ) : (
                              <>
                                {isAcknowledged ? (
                                  <>
                                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-lg border border-amber-500/25">
                                      HOD Notified{item.resolvedByName ? ` · ${item.resolvedByName}` : ''}{item.resolvedAt ? ` · ${new Date(item.resolvedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        setUpdatingChallengeItem(item)
                                        setProgressNoteInput(item.resolutionNote || '')
                                      }}
                                      className="h-8 px-3 text-xs border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 font-semibold cursor-pointer shadow-xs"
                                    >
                                      <span>Send Update</span>
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={acknowledgingId === item.id}
                                    onClick={() => handleAcknowledgeChallenge(item)}
                                    className="h-8 px-3 text-xs border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 font-semibold cursor-pointer shadow-xs"
                                  >
                                    <Clock size={13} className="mr-1.5" />
                                    <span>{acknowledgingId === item.id ? 'Notifying…' : 'Acknowledge & Notify HOD'}</span>
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    setResolvingItem(item)
                                    setResolutionNoteInput('')
                                  }}
                                  className="h-8 px-3 text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer shadow-xs"
                                >
                                  <Check size={13} className="mr-1.5" />
                                  <span>Mark as Treated</span>
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })
              )}

              <DataTablePagination
                currentPage={challengesPage}
                totalPages={Math.ceil(filteredChallenges.length / challengesPageSize)}
                totalItems={filteredChallenges.length}
                pageSize={challengesPageSize}
                onPageChange={setChallengesPage}
                onPageSizeChange={setChallengesPageSize}
                pageSizeOptions={[5, 10, 20]}
              />
            </CardContent>
          </Card>
        )}

      </main>

      {/* Report Review Slide-over Panel */}
      <Sheet open={isSheetOpen} onOpenChange={setIsSheetOpen}>
        <SheetContent className="sm:max-w-[540px] overflow-y-auto w-full bg-card border-l border-border/40">
          {/* ── Header ─────────────────────────────────── */}
          <SheetHeader className="px-5 sm:px-6 pr-12 pt-6 pb-5 border-b border-border/40 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/10 border border-amber-500/20">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-500"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 18v-1"/><path d="M14 18v-3"/></svg>
                </span>
                <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Report Review</span>
              </div>
              {activeReport && (
                <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md border"
                  style={
                    activeReport.status === 'submitted' ? { background: 'rgba(59,130,246,0.08)', color: '#3B82F6', borderColor: 'rgba(59,130,246,0.2)' } :
                    activeReport.status === 'reviewed'  ? { background: 'rgba(139,92,246,0.08)', color: '#8B5CF6', borderColor: 'rgba(139,92,246,0.2)' } :
                    activeReport.status === 'approved'  ? { background: 'rgba(16,185,129,0.08)', color: '#10B981', borderColor: 'rgba(16,185,129,0.2)' } :
                                                         { background: 'rgba(245,158,11,0.08)', color: '#D97706', borderColor: 'rgba(245,158,11,0.2)' }
                  }
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{
                    background: activeReport.status === 'submitted' ? '#3B82F6' :
                                activeReport.status === 'reviewed'  ? '#8B5CF6' :
                                activeReport.status === 'approved'  ? '#10B981' : '#D97706'
                  }} />
                  {activeReport.status === 'submitted' ? 'Pending Review' :
                   activeReport.status === 'reviewed'  ? 'Reviewed' :
                   activeReport.status === 'approved'  ? 'Approved' : 'Draft'}
                </span>
              )}
            </div>
            <SheetTitle className="text-lg font-extrabold text-foreground tracking-tight">
              {selectedCell?.dept.name}
            </SheetTitle>
            <SheetDescription className="text-xs text-muted-foreground flex items-center gap-1.5">
              <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>
              Day {selectedCell?.day.day_number} &mdash; {selectedCell?.day && new Date(`${selectedCell.day.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' })}
            </SheetDescription>
          </SheetHeader>

          {activeReport ? (
            <div className="px-6 py-5 space-y-5">

              {/* ── Section 1: Attendance ─────────────── */}
              <section>
                <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                  <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                  Attendance Summary
                </h3>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg p-3 bg-muted/30 dark:bg-muted/10 border border-border/40 text-center">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">Morning</span>
                    <span className="text-xl font-extrabold font-mono text-foreground mt-0.5 block tracking-tight">{activeReport.attendance_morning ?? 0}</span>
                  </div>
                  <div className="rounded-lg p-3 bg-muted/30 dark:bg-muted/10 border border-border/40 text-center">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">Evening</span>
                    <span className="text-xl font-extrabold font-mono text-foreground mt-0.5 block tracking-tight">{activeReport.attendance_evening ?? 0}</span>
                  </div>
                  <div className="rounded-lg p-3 bg-amber-500/8 dark:bg-amber-500/10 border border-amber-500/20 text-center">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-700 dark:text-amber-400 block">Combined</span>
                    <span className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-700 dark:text-amber-400 mt-0.5 block tracking-tight">
                      {(Number(activeReport.attendance_morning || 0) + Number(activeReport.attendance_evening || 0)).toLocaleString()}
                    </span>
                  </div>
                </div>
              </section>

              {/* ── Section 2: Workforce Breakdown ────── */}
              {activeReport.metrics_data?.workforce && (() => {
                const wf = activeReport.metrics_data.workforce || {}
                const rows = [
                  { label: 'Teachers / Leaders', m: Number(wf.teachersMale || 0), f: Number(wf.teachersFemale || 0) },
                  { label: 'Teenagers',          m: Number(wf.teenagersMale || 0), f: Number(wf.teenagersFemale || 0) },
                  { label: 'Pre-Teens',          m: Number(wf.preteensMale || 0),  f: Number(wf.preteensFemale || 0) },
                  { label: 'Children',           m: Number(wf.childrenMale || 0),  f: Number(wf.childrenFemale || 0) },
                ]
                const totalM = rows.reduce((s, r) => s + r.m, 0)
                const totalF = rows.reduce((s, r) => s + r.f, 0)
                const hasData = totalM + totalF > 0
                if (!hasData) return null
                return (
                  <section>
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                      <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/></svg>
                      Workforce Breakdown
                    </h3>
                    <div className="rounded-lg border border-border/40 overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-muted/30 dark:bg-muted/10 border-b border-border/30">
                            <th className="text-left px-3 py-2 font-bold text-[10px] uppercase tracking-wider text-muted-foreground">Category</th>
                            <th className="text-center px-3 py-2 font-bold text-[10px] uppercase tracking-wider text-muted-foreground">Male</th>
                            <th className="text-center px-3 py-2 font-bold text-[10px] uppercase tracking-wider text-muted-foreground">Female</th>
                            <th className="text-right px-3 py-2 font-bold text-[10px] uppercase tracking-wider text-muted-foreground">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(r => (
                            <tr key={r.label} className="border-b border-border/20 last:border-0">
                              <td className="px-3 py-1.5 font-medium text-foreground">{r.label}</td>
                              <td className="text-center px-3 py-1.5 font-mono text-muted-foreground">{r.m}</td>
                              <td className="text-center px-3 py-1.5 font-mono text-muted-foreground">{r.f}</td>
                              <td className="text-right px-3 py-1.5 font-mono font-bold text-foreground">{r.m + r.f}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-amber-500/5 dark:bg-amber-500/8">
                            <td className="px-3 py-2 font-extrabold text-amber-600 dark:text-amber-700 dark:text-amber-400 text-[11px]">Total</td>
                            <td className="text-center px-3 py-2 font-mono font-bold text-amber-600 dark:text-amber-700 dark:text-amber-400">{totalM}</td>
                            <td className="text-center px-3 py-2 font-mono font-bold text-amber-600 dark:text-amber-700 dark:text-amber-400">{totalF}</td>
                            <td className="text-right px-3 py-2 font-mono font-extrabold text-amber-600 dark:text-amber-700 dark:text-amber-400 text-sm">{totalM + totalF}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </section>
                )
              })()}

              {/* ── Section 3: Financial Offering ─────── */}
              {(activeReport.metrics_data?.offering !== undefined || activeReport.metrics_data?.total_offering !== undefined) && (
                <section>
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                    <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-purple-500"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/></svg>
                    Financial Record
                  </h3>
                  <div className="rounded-lg p-3.5 bg-purple-500/5 dark:bg-purple-500/10 border border-purple-500/15 flex items-center justify-between gap-3">
                    <div>
                      <span className="text-[11px] font-bold text-purple-600 dark:text-purple-700 dark:text-purple-400 block">Recorded Offering</span>
                      <span className="text-[10px] text-muted-foreground">Event session collection</span>
                    </div>
                    <span className="text-xl font-extrabold font-mono text-purple-600 dark:text-purple-700 dark:text-purple-400 tracking-tight shrink-0">
                      ₦{(Number(activeReport.metrics_data?.offering || activeReport.metrics_data?.total_offering || 0)).toLocaleString()}
                    </span>
                  </div>
                </section>
              )}

              {/* ── Section 4: Custom Schema Metrics (Non-schema extra fields, formatted cleanly) ──── */}
              {(() => {
                const customSchema = activeReport.metrics_data?.custom_schema
                if (!customSchema || typeof customSchema !== 'object') return null
                const schemaFieldNames = new Set<string>(
                  (selectedCell?.dept.default_metrics_schema?.fields || []).map((f: any) => f.name)
                )
                const extraEntries = Object.entries(customSchema).filter(
                  ([key, val]) => !schemaFieldNames.has(key) && val !== null && val !== undefined && val !== ''
                )
                if (extraEntries.length === 0) return null

                const formatLabel = (k: string) =>
                  k.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

                const formatCell = (k: string, v: any): string => {
                  if (v === null || v === undefined || v === '') return '—'
                  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
                  if (typeof v === 'number') {
                    return /offering|amount|cost|budget|price|naira/i.test(k)
                      ? `₦${v.toLocaleString()}`
                      : v.toLocaleString()
                  }
                  if (Array.isArray(v)) {
                    return v.map(x => (typeof x === 'object' ? Object.values(x || {}).join(' · ') : String(x))).join(', ')
                  }
                  if (typeof v === 'object') {
                    return Object.entries(v)
                      .map(([sk, sv]) => `${formatLabel(sk)}: ${sv ?? '—'}`)
                      .join(' · ')
                  }
                  return String(v)
                }

                const scalarEntries = extraEntries.filter(([, v]) => typeof v !== 'object')
                const structuredEntries = extraEntries.filter(([, v]) => typeof v === 'object')

                return (
                  <section className="space-y-3">
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                      <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                      Operational Metrics
                    </h3>

                    {scalarEntries.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        {scalarEntries.map(([key, val]) => (
                          <div key={key} className="rounded-lg p-2.5 bg-muted/20 dark:bg-muted/10 border border-border/30">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                              {formatLabel(key)}
                            </span>
                            <span className="font-mono font-bold text-foreground text-sm mt-0.5 block break-words">
                              {formatCell(key, val)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {structuredEntries.map(([key, val]) => {
                      if (Array.isArray(val)) {
                        const rows = val.filter(r => r !== null && r !== undefined)
                        if (rows.length === 0) return null
                        if (typeof rows[0] === 'object' && !Array.isArray(rows[0])) {
                          const cols = Array.from(
                            new Set(rows.flatMap((r: any) => Object.keys(r || {})))
                          )
                          return (
                            <div key={key} className="rounded-xl border border-border/40 bg-muted/15 overflow-hidden">
                              <div className="px-3 py-2 border-b border-border/30 flex items-center justify-between bg-muted/25">
                                <span className="text-[11px] font-bold uppercase tracking-wider text-foreground">
                                  {formatLabel(key)}
                                </span>
                                <span className="text-[10px] font-mono text-muted-foreground">
                                  {rows.length} {rows.length === 1 ? 'row' : 'rows'}
                                </span>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="border-b border-border/30 bg-muted/15">
                                      {cols.map(col => (
                                        <th key={col} className="text-left px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                                          {formatLabel(col)}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-border/20">
                                    {rows.map((row: any, rIdx: number) => (
                                      <tr key={rIdx} className="hover:bg-muted/10">
                                        {cols.map(col => (
                                          <td key={col} className="px-3 py-2 text-foreground align-top whitespace-pre-wrap">
                                            {formatCell(col, row?.[col])}
                                          </td>
                                        ))}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )
                        }
                        return (
                          <div key={key} className="rounded-lg p-2.5 bg-muted/20 dark:bg-muted/10 border border-border/30">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                              {formatLabel(key)}
                            </span>
                            <span className="text-xs font-medium text-foreground mt-0.5 block">
                              {rows.map(String).join(', ')}
                            </span>
                          </div>
                        )
                      }

                      const subEntries = Object.entries(val as Record<string, any>)
                      if (subEntries.length === 0) return null
                      return (
                        <div key={key} className="rounded-xl border border-border/40 bg-muted/15 overflow-hidden">
                          <div className="px-3 py-2 border-b border-border/30 bg-muted/25">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-foreground">
                              {formatLabel(key)}
                            </span>
                          </div>
                          <div className="divide-y divide-border/20">
                            {subEntries.map(([sk, sv]) => (
                              <div key={sk} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                                <span className="text-muted-foreground font-medium">{formatLabel(sk)}</span>
                                <span className="font-mono font-semibold text-foreground text-right">{formatCell(sk, sv)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </section>
                )
              })()}

              {/* ── Section 5: SchemaFormRenderer (dept custom schema) ── */}
              {selectedCell?.dept.default_metrics_schema?.fields && (
                <section>
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                    <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>
                    Department-Specific Fields
                  </h3>
                  <div className="rounded-lg p-3.5 bg-muted/20 dark:bg-muted/10 border border-border/30">
                    <SchemaFormRenderer
                      fields={selectedCell.dept.default_metrics_schema.fields}
                      value={{
                        ...(activeReport.metrics_data || {}),
                        ...(activeReport.metrics_data?.custom_schema && typeof activeReport.metrics_data.custom_schema === 'object'
                          ? activeReport.metrics_data.custom_schema
                          : {}),
                      }}
                      onChange={() => {}}
                      readOnly={true}
                    />
                  </div>
                </section>
              )}

              {/* ── Section 6: Daily Narrative ────────── */}
              {(() => {
                const dn = activeReport.metrics_data?.daily_narrative || {}
                const narrativeSections = [
                  { label: 'Key Achievements',         value: dn.achievements || activeNarrative?.key_achievements },
                  { label: 'Overview',                 value: dn.overview },
                  { label: 'Challenges',               value: dn.challenges || activeNarrative?.challenges },
                  { label: 'Recommendations',          value: dn.recommendations || activeNarrative?.solutions || activeNarrative?.plans_for_tomorrow },
                ].filter(s => s.value && String(s.value).trim().length > 0)

                if (narrativeSections.length === 0 && !activeNarrative) return null

                return (
                  <section>
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                      <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/><line x1="10" x2="8" y1="9" y2="9"/></svg>
                      Daily Narrative
                    </h3>
                    {narrativeSections.length === 0 ? (
                      <p className="text-xs text-muted-foreground italic">No narrative notes were submitted for this day.</p>
                    ) : (
                      <div className="space-y-2">
                        {narrativeSections.map(s => (
                          <div key={s.label} className="rounded-lg p-3 bg-muted/20 dark:bg-muted/10 border border-border/30">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-700 dark:text-amber-400 block mb-1">{s.label}</span>
                            <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap">{s.value}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )
              })()}

              {/* ── Previous Reviewer Feedback (from metrics_data) ── */}
              {activeReport.metrics_data?.reviewer_feedback?.note && (
                <div className="flex gap-2.5 rounded-lg p-3 bg-amber-500/5 dark:bg-amber-500/8 border border-amber-500/15">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-500 flex-shrink-0 mt-0.5"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                  <div className="text-xs space-y-0.5">
                    <span className="font-bold text-amber-700 dark:text-amber-700 dark:text-amber-400 block">Previous Reviewer Feedback</span>
                    <p className="text-foreground leading-relaxed">{activeReport.metrics_data.reviewer_feedback.note}</p>
                    {activeReport.metrics_data.reviewer_feedback.reviewer_name && (
                      <span className="text-[10px] text-muted-foreground">
                        — {activeReport.metrics_data.reviewer_feedback.reviewer_name}, {new Date(activeReport.metrics_data.reviewer_feedback.timestamp).toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* ── Action Bar ────────────────────────── */}
              {isReadOnlyObserver(profile) ? (
                <div className="pt-4 border-t border-border/40">
                  <div className="rounded-xl border border-border/60 bg-muted/30 px-4 py-3 text-xs text-muted-foreground flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground/80">Read-Only Oversight Mode</span>
                    <span className="text-[11px]">Viewing only — report review &amp; approval actions are disabled.</span>
                  </div>
                </div>
              ) : (
              <div className="pt-4 border-t border-border/40 space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="reviewer-feedback" className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                    Reviewer Feedback
                  </label>
                  <Textarea
                    id="reviewer-feedback"
                    value={reviewerNote}
                    onChange={e => setReviewerNote(e.target.value)}
                    placeholder="Add instructions, corrections needed, or approval notes..."
                    rows={2}
                    className="text-xs text-foreground bg-background border-border/50 focus:border-amber-500/50 focus:ring-amber-500/20"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={reportActionLoading}
                    onClick={() => handleStatusChange('draft', reviewerNote)}
                    className="w-full sm:flex-1 h-10 px-2.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-500/20 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer transition-colors whitespace-nowrap justify-center shrink-0"
                  >
                    {reportActionLoading ? (
                      <svg className="animate-spin h-3.5 w-3.5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                    ) : (
                      <><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mr-1 shrink-0"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg> Return to Draft</>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={reportActionLoading || activeReport.status === 'reviewed'}
                    onClick={() => handleStatusChange('reviewed', reviewerNote)}
                    className="w-full sm:flex-1 h-10 px-2.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-500/20 hover:bg-blue-50 dark:hover:bg-blue-500/10 cursor-pointer transition-colors disabled:opacity-40 whitespace-nowrap justify-center shrink-0"
                  >
                    {reportActionLoading ? (
                      <svg className="animate-spin h-3.5 w-3.5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                    ) : (
                      <><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mr-1 shrink-0"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg> Mark Reviewed</>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    disabled={reportActionLoading || activeReport.status === 'approved'}
                    onClick={() => handleStatusChange('approved', reviewerNote)}
                    className="w-full sm:flex-1 h-10 px-2.5 text-[11px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-colors disabled:opacity-40 whitespace-nowrap justify-center shrink-0"
                  >
                    {reportActionLoading ? (
                      <svg className="animate-spin h-3.5 w-3.5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                    ) : (
                      <><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mr-1 shrink-0"><polyline points="20 6 9 17 4 12"/></svg> Approve</>
                    )}
                  </Button>
                </div>
              </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-20 px-6 text-center space-y-3">
              <div className="h-12 w-12 rounded-xl bg-muted/30 border border-border/40 flex items-center justify-center">
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">No report filed</p>
                <p className="text-xs text-muted-foreground mt-0.5">This department has not submitted a report for this day.</p>
                {profile?.role !== 'national_coordinator' && profile?.role !== 'coordinator' && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setIsSheetOpen(false)
                      router.push(`/dashboard/manual-entry?deptId=${selectedCell?.dept.id}&dayId=${selectedCell?.day.id}`)
                    }}
                    className="mt-4 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-black cursor-pointer shadow-xs"
                  >
                    <FileEdit className="h-3.5 w-3.5 mr-1.5" /> Digitise Manual Paper Report
                  </Button>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* ── RESOLUTION CONFIRMATION MODAL ── */}
      {updatingChallengeItem && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/50 dark:bg-slate-950/80 backdrop-blur-md animate-fade-in">
          <div className="max-w-md w-full bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock size={18} className="text-amber-500" />
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">Send Progress Update to HOD</h3>
              </div>
              <button
                onClick={() => setUpdatingChallengeItem(null)}
                aria-label="Close modal"
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-muted/50 border border-border space-y-1 text-xs">
              <div className="flex justify-between items-center text-muted-foreground font-semibold">
                <span>{updatingChallengeItem.deptName} Department</span>
                <span>Day {updatingChallengeItem.dayNumber}</span>
              </div>
              <p className="text-rose-600 dark:text-rose-400 font-sans mt-1">&ldquo;{updatingChallengeItem.challenges}&rdquo;</p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Progress Update Message
              </Label>
              <Textarea
                value={progressNoteInput}
                onChange={(e) => setProgressNoteInput(e.target.value)}
                placeholder="e.g. Technical & Maintenance team has been dispatched to repair the water tank."
                className="bg-background border-border text-xs text-foreground min-h-[90px] focus:border-amber-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setUpdatingChallengeItem(null)}
                className="text-xs border-border text-foreground hover:bg-accent"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSendChallengeUpdate}
                disabled={sendingUpdateLoading}
                className="text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white"
              >
                {sendingUpdateLoading ? 'Sending…' : 'Send Update & Notify HOD'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {resolvingItem && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/50 dark:bg-slate-950/80 backdrop-blur-md animate-fade-in">
          <div className="max-w-md w-full bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-700 dark:text-emerald-400" />
                <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">Mark Challenge as Treated</h3>
              </div>
              <button
                onClick={() => setResolvingItem(null)}
                aria-label="Close modal"
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-muted/50 border border-border space-y-1 text-xs">
              <div className="flex justify-between items-center text-muted-foreground font-semibold">
                <span>{resolvingItem.deptName} Department</span>
                <span>Day {resolvingItem.dayNumber}</span>
              </div>
              <p className="text-red-600 dark:text-red-700 dark:text-red-400 font-sans mt-1">"{resolvingItem.challenges}"</p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Resolution Note <span className="text-muted-foreground font-normal">(Optional: What was done to address this?)</span>
              </Label>
              <Textarea
                value={resolutionNoteInput}
                onChange={(e) => setResolutionNoteInput(e.target.value)}
                placeholder="e.g. Dispatched 50 extra mattresses via General Welfare and assigned 2 additional personnel."
                className="bg-background border-border text-xs text-foreground min-h-[90px] focus:border-emerald-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setResolvingItem(null)}
                className="text-xs border-border text-foreground hover:bg-accent"
              >
                Cancel
              </Button>
              <Button
                onClick={handleConfirmResolve}
                disabled={resolvingLoading}
                className="text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                {resolvingLoading ? 'Saving...' : 'Confirm Treated'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function SecretariatDashboard() {
  return (
    <Suspense fallback={<DtceWorkspaceLoader title="Executive Desk" steps={['Loading event telemetry…', 'Fetching department reports…', 'Preparing overview…']} />}>
      <SecretariatDashboardContent />
    </Suspense>
  )
}
