'use client'

import { DtceWorkspaceLoader } from '@/components/ui/dtce-workspace-loader'

import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { getClient, isMock, mockDepartments, mockEventDays, Profile, DailyReport, Department } from '@/utils/supabase'
import { showToast } from '@/components/ui/toast'
import { PushPermissionBanner } from '@/components/push-permission-banner'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { syncQueuedSubmissions, getSyncQueue } from '@/utils/offline'
import { useRealtimeSubscription } from '@/hooks/use-realtime-subscription'
import { fetchEnhancedStoreRequests } from '@/utils/batch-queries'
import { KPIGridSkeleton, TableSkeleton } from '@/components/ui/skeleton-loader'
import { Calendar, Layers, Package, FileEdit, Lock, MessageSquare } from 'lucide-react'
import { evaluateDailyReportWindow } from '@/lib/events/reporting-windows'
import { getCurrentEvent, getEventDays, getDepartmentAssignment, hasSubmittedFeedbackForEvent, isFeedbackEnabled, isLiveRequisitionsEnabled, isPreEventNeedsEnabled } from '@/lib/events/current-event'
import { ModernSelect } from '@/components/ui/modern-select'

export default function MyDepartmentDashboard() {
  const router = useRouter()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [department, setDepartment] = useState<Department | null>(null)
  const [eventDays, setEventDays] = useState<any[]>([])
  const [reports, setReports] = useState<any[]>([])
  const [allDepartments, setAllDepartments] = useState<Department[]>([])
  const [currentEventId, setCurrentEventId] = useState<string | null>(null)
  const [currentEvent, setCurrentEvent] = useState<any>(null)

  // Connection & Sync States
  const [isOnline, setIsOnline] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [pendingSyncCount, setPendingSyncCount] = useState(0)

  // Stores fulfillment state
  const [approvedRequests, setApprovedRequests] = useState<any[]>([])
  const [actionLoading, setActionLoading] = useState(false)

  const triggerSyncRef = useRef<() => void>(() => {})

  useEffect(() => {
    const onFeedbackSubmitted = (e: any) => {
      const ts = e?.detail?.submitted_at || new Date().toISOString()
      setProfile((prev: any) => (prev ? { ...prev, feedback_submitted_at: ts } : prev))
    }
    const onConfigUpdate = async () => {
      const ev = await getCurrentEvent(getClient())
      setCurrentEvent(ev)
    }
    window.addEventListener('dtce:feedback-submitted', onFeedbackSubmitted as EventListener)
    window.addEventListener('dtce:event-config-updated', onConfigUpdate)
    return () => {
      window.removeEventListener('dtce:feedback-submitted', onFeedbackSubmitted as EventListener)
      window.removeEventListener('dtce:event-config-updated', onConfigUpdate)
    }
  }, [])

  // 1. Monitor network state
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setIsOnline(navigator.onLine)
      const handleOnline = () => {
        setIsOnline(true)
        triggerSyncRef.current()
      }
      const handleOffline = () => setIsOnline(false)

      window.addEventListener('online', handleOnline)
      window.addEventListener('offline', handleOffline)
      return () => {
        window.removeEventListener('online', handleOnline)
        window.removeEventListener('offline', handleOffline)
      }
    }
  }, [])

  // Reload reports when active department changes (for acting admins)
  useEffect(() => {
    if (profile?.department_id && (profile.role === 'super_admin' || profile.role === 'coordinator')) {
      const reloadReports = async () => {
        const supabase = getClient()
        let repsQuery = supabase
          .from('daily_reports')
          .select('*')
          .eq('department_id', profile.department_id)
        if (currentEventId) repsQuery = repsQuery.eq('event_id', currentEventId)
        const { data: reps } = await repsQuery
        setReports(reps || [])

        const isStores = profile.department_id === 'dept-29' ||
                         department?.name?.toLowerCase().includes('store')

  const isFinanceDept = department?.name?.toLowerCase().includes('finance')
        if (isStores) {
          if (!isMock) {
            let appReqsQuery = supabase
              .from('store_requests')
              .select('*')
              .in('status', ['approved', 'in_progress', 'partially_fulfilled'])
            if (currentEventId) appReqsQuery = appReqsQuery.eq('event_id', currentEventId)
            const { data: appReqs } = await appReqsQuery.order('created_at', { ascending: false })
            
            if (appReqs) {
              const duringOnly = appReqs.filter((r: any) => (r.request_type || 'during_event') === 'during_event')
              const enhanced = await Promise.all(duringOnly.map(async (r: any) => {
                const { data: reqProfile } = await supabase.from('profiles').select('full_name, email').eq('id', r.requester_profile_id).maybeSingle()
                const { data: requesterDept } = await supabase.from('departments').select('name').eq('id', r.department_id).maybeSingle()
                return {
                  ...r,
                  requester: reqProfile || { full_name: 'Unknown HOD', email: '' },
                  department: requesterDept || { name: 'Unknown Department' }
                }
              }))
              setApprovedRequests(enhanced)
            }
          }
        }
      }
      reloadReports()
    }
  }, [profile?.department_id, department?.name, currentEventId])

  // 2. Load User Profile and Data
  const loadData = useCallback(async () => {
    const supabase = getClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      router.push('/login')
      return
    }

    // Fetch profile
    const { data: prof } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle()
    
    let activeProfile = prof
    if (!activeProfile && user) {
      const meta = user.user_metadata as any
      activeProfile = {
        id: user.id,
        email: user.email || '',
        full_name: meta?.full_name || user.email?.split('@')[0] || 'Department HOD',
        role: meta?.role || 'hod',
        department_id: meta?.department_id || null,
        username: meta?.username || user.email?.split('@')[0] || 'user',
        must_change_password: false,
        is_active: true
      }
    }

    const currentEvent = await getCurrentEvent(supabase)
    const eventId = currentEvent?.id ?? null
    setCurrentEventId(eventId)
    setCurrentEvent(currentEvent)

    if (activeProfile) {
      if (!isMock) {
        const assignment = await getDepartmentAssignment(supabase, activeProfile.id, eventId)
        if (assignment?.department_id) {
          activeProfile.department_id = assignment.department_id
        }
      }

      const isAdmin = activeProfile.role === 'super_admin' || activeProfile.role === 'coordinator'
      let sortedDepts: Department[] = []
      if (isAdmin) {
        const { data: depts } = await supabase.from('departments').select('*')
        sortedDepts = ((depts || mockDepartments) as Department[]).sort((a,b) => a.name.localeCompare(b.name))
        setAllDepartments(sortedDepts)
        
        if (!activeProfile.department_id && sortedDepts.length > 0) {
          activeProfile.department_id = sortedDepts[0].id
        }
      }

      let activeDept: any = null
      if (activeProfile.department_id) {
        const { data: dbDept } = await supabase
          .from('departments')
          .select('*')
          .eq('id', activeProfile.department_id)
          .maybeSingle()
        if (dbDept) {
          activeDept = dbDept
        } else {
          activeDept = mockDepartments.find(d => d.id === activeProfile.department_id)
        }
      }
      if (activeDept) {
        setDepartment(activeDept)
      }
      setProfile(activeProfile)

      // Fetch days of the current event only
      const days = await getEventDays(supabase, eventId)
      setEventDays(days)

      // Fetch existing reports for the current event
      let repsQuery = supabase
        .from('daily_reports')
        .select('*')
        .eq('department_id', activeProfile.department_id)
      if (eventId) repsQuery = repsQuery.eq('event_id', eventId)
      const { data: reps } = await repsQuery
      setReports(reps || [])

      // Fetch store requisitions if Stores department
      const isStores = activeProfile.department_id === 'dept-29' ||
                       activeDept?.name?.toLowerCase().includes('store') ||
                       department?.name?.toLowerCase().includes('store')
      if (isStores) {
        if (!isMock) {
          let appReqsQuery = supabase
            .from('store_requests')
            .select('*')
          if (eventId) appReqsQuery = appReqsQuery.eq('event_id', eventId)
          const { data: appReqs } = await appReqsQuery.order('created_at', { ascending: false })
          
          if (appReqs) {
            const duringOnly = appReqs.filter((r: any) => (r.request_type || 'during_event') === 'during_event')
            const enhanced = await fetchEnhancedStoreRequests(supabase, duringOnly)
            setApprovedRequests(enhanced)
          }
        } else {
          setApprovedRequests([
            {
              id: 'req-mock-stores-1',
              items_json: [{ name: 'Mattresses', quantity: 50, category: 'durable' }],
              status: 'approved',
              created_at: new Date().toISOString(),
              requester: { full_name: 'Elder Robert', email: 'reg@dtce.org' },
              department: { name: 'Registration' }
            }
          ])
        }
      }
    }

    // Load offline sync queue
    const queue = await getSyncQueue()
    setPendingSyncCount(queue.length)
  }, [department?.name, router])

  // Shared Platform-Wide Realtime Subscription scoped to current department
  useRealtimeSubscription({
    channelName: `hod-dept-dashboard-${profile?.department_id}`,
    subscriptions: [
      {
        table: 'daily_reports',
        filter: profile?.department_id ? `department_id=eq.${profile.department_id}` : undefined,
      },
      {
        table: 'department_narratives',
        filter: profile?.department_id ? `department_id=eq.${profile.department_id}` : undefined,
      },
      {
        table: 'store_requests',
      },
    ],
    onDataChange: () => loadData(),
    enabled: !!profile?.department_id,
  })

  useEffect(() => {
    loadData()
  }, [loadData])

  // 3. Trigger Offline Sync
  const triggerSync = async () => {
    if (!isOnline || syncing) return
    setSyncing(true)
    try {
      const { syncedCount, errors } = await syncQueuedSubmissions(getClient())
      if (syncedCount > 0) {
        showToast(`Successfully uploaded ${syncedCount} offline report(s)!`, 'success')
        loadData()
      }
    } catch (e: any) {
      console.error(e)
    } finally {
      setSyncing(false)
    }
  }
  triggerSyncRef.current = triggerSync

  // 4. Update Request Status (Stores Fulfillment)
  const handleUpdateReqStatus = async (reqId: string, newStatus: 'pending_coordinator' | 'approved' | 'in_progress' | 'partially_fulfilled' | 'delivered' | 'declined') => {
    setActionLoading(true)
    const supabase = getClient()
    const labelMap: Record<string, string> = {
      pending_coordinator: 'Pending Approval',
      approved: 'Approved',
      in_progress: 'In Progress',
      partially_fulfilled: 'Partially Fulfilled',
      delivered: 'Delivered',
      declined: 'Declined'
    }
    if (isMock) {
      showToast(`Requisition marked as ${labelMap[newStatus]} (Mock Mode)`, 'success')
      setApprovedRequests(prev => prev.map(r => r.id === reqId ? { ...r, status: newStatus } : r))
      setActionLoading(false)
      return
    }

    try {
      const res = await fetch('/api/update-store-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: reqId, status: newStatus }),
      })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Failed to update request')

      showToast(`Requisition updated to ${labelMap[newStatus]}!`, 'success')
      loadData()
    } catch (e: any) {
      showToast(`Failed to update request: ${e.message}`, 'error')
    } finally {
      setActionLoading(false)
    }
  }

  // Status pill helper
  const getStatusPill = (dayId: string) => {
    const report = reports.find(r => r.event_day_id === dayId)
    if (!report) {
      return (
        <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-500/10 text-red-700 dark:text-red-400 px-2.5 py-0.5 text-xs font-bold border border-red-500/20 uppercase tracking-wider font-sans">
          Missing
        </span>
      )
    }

    switch (report.status) {
      case 'draft':
        return (
          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 px-2.5 py-0.5 text-xs font-bold border border-amber-500/20 uppercase tracking-wider font-sans">
            Draft
          </span>
        )
      case 'submitted':
        return (
          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-400 px-2.5 py-0.5 text-xs font-bold border border-blue-500/20 uppercase tracking-wider font-sans">
            Submitted
          </span>
        )
      case 'reviewed':
        return (
          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-purple-500/10 text-purple-700 dark:text-purple-400 px-2.5 py-0.5 text-xs font-bold border border-purple-500/20 uppercase tracking-wider font-sans">
            Reviewed
          </span>
        )
      case 'approved':
        return (
          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 px-2.5 py-0.5 text-xs font-bold border border-emerald-500/20 uppercase tracking-wider font-sans">
            Approved
          </span>
        )
      default:
        return null
    }
  }

  const getButtonText = (dayId: string) => {
    const report = reports.find(r => r.event_day_id === dayId)
    if (!report) return "Enter today's data"
    if (report.status === 'draft') return 'Continue draft'
    return 'View submission'
  }

  const openEntryForm = (day: any) => {
    router.push(`/my-department/daily-log?dayId=${day.id}`)
  }

  if (!profile) {
    return <DtceWorkspaceLoader title="Department Portal" steps={['Verifying department roster…', 'Loading event schedule…', 'Preparing department desk…']} />
  }

  // HODs and assistants who are not on the current event's team (e.g. a former
  // HOD after new officers were appointed) see a plain explanation instead of
  // an empty department.
  if (!isMock && !profile.department_id && (profile.role === 'hod' || profile.role === 'assistant')) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--background)' }}>
        <div className="max-w-md w-full rounded-2xl border border-border p-6 space-y-3 text-center">
          <h1 className="text-xl font-bold text-foreground">You are not assigned to a department</h1>
          <p className="text-base text-muted-foreground">
            Your account is not on a department team for the current event. If you think this is a mistake, please contact the Secretariat.
          </p>
        </div>
      </div>
    )
  }

  const isStoresDept = profile.department_id === 'dept-29' ||
                       profile.department_id === '43fe996e-db9b-4e94-8311-99528b8bb690' ||
                       department?.name?.toLowerCase().includes('store')

  const isSecretariatDept = profile.department_id === 'dept-25' ||
                            department?.name?.toLowerCase().includes('secretariat')

  const isFinanceDept = department?.name?.toLowerCase().includes('finance')
  const overallDailyWindow = evaluateDailyReportWindow(eventDays[0] || null, new Date(), 6, currentEvent)
  const canBypassDailyLock = profile?.role === 'super_admin' || Boolean(profile?.username?.toLowerCase().startsWith('qa.'))
  const isDailyWorkspaceLocked = !canBypassDailyLock && !overallDailyWindow.isOpen

  return (
    <div className="min-h-screen" style={{ background: 'var(--background)' }}>

      {/* Connectivity Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 md:px-6 py-2.5 border-b border-border/40 bg-background/50 backdrop-blur-xs text-xs">
        <div className="flex items-center gap-2">
          <span
            className="h-2 w-2 rounded-full"
            style={{
              background: isOnline ? '#10B981' : '#F59E0B',
              boxShadow: isOnline ? '0 0 6px #10B981' : '0 0 6px #F59E0B',
            }}
          />
          <span className={isOnline ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-semibold text-amber-700 dark:text-amber-400"}>
            {isOnline ? 'Connected' : 'Offline Mode'}
          </span>
        </div>
        {pendingSyncCount > 0 && (
          <div className="flex items-center gap-3">
            <span className="text-amber-700 dark:text-amber-400 font-semibold">{pendingSyncCount} pending upload(s)</span>
            {isOnline && (
              <button
                className="min-h-[34px] rounded-lg px-3 py-1 text-[11px] font-semibold text-white transition-all bg-amber-600 hover:bg-amber-500 text-white whitespace-nowrap shadow-xs"
                onClick={triggerSync}
                disabled={syncing}
              >
                {syncing ? 'Syncing…' : 'Sync Now'}
              </button>
            )}
          </div>
        )}
      </div>

      <main className="mx-auto max-w-4xl px-4 md:px-6 py-8 space-y-6">
        {/* Background Web Push Alert Banner */}
        <PushPermissionBanner userId={profile?.id} />

        {/* End-of-Event Feedback Callout Banner (Visible while active & unsubmitted for current event) */}
        {isFeedbackEnabled(currentEvent) &&
          (profile.role === 'hod' || profile.role === 'assistant') &&
          !hasSubmittedFeedbackForEvent((profile as any)?.feedback_submitted_at, currentEvent) && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 shadow-xs animate-fade-in-up">
              <div className="flex items-start gap-3">
                <div className="h-9 w-9 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
                  <MessageSquare className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs sm:text-sm font-bold text-foreground">
                    {currentEvent?.name || 'Event'} Feedback Survey is Open
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Share your experience with daily reporting and advise on online vs. manual store requisitions (under 60 seconds).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('dtce:open-feedback-modal'))}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-950 shrink-0 cursor-pointer shadow-sm transition-transform hover:scale-[1.01]"
                style={{ background: 'linear-gradient(135deg, #F59E0B, #D97706)' }}
              >
                Give Feedback Now
              </button>
            </div>
          )}

        <div className="space-y-6 animate-fade-in-up">
          {/* Department Switcher for Admin/Coordinators */}
          {(profile.role === 'super_admin' || profile.role === 'coordinator') && allDepartments.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 bg-card border border-border/50 p-4 rounded-xl shadow-xs">
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Act on behalf of:</span>
              <ModernSelect
                value={profile.department_id || ''}
                onChange={(e) => {
                  const newDeptId = e.target.value
                  setProfile({ ...profile, department_id: newDeptId })
                  const d = allDepartments.find(ad => ad.id === newDeptId)
                  if (d) setDepartment(d)
                }}
                className="w-full sm:w-auto bg-background border border-border/60 rounded-lg text-xs font-semibold px-3 py-1.5 text-foreground h-10 sm:h-9"
              >
                {allDepartments.map(d => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </ModernSelect>
            </div>
          )}

          {/* Page Header */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                <span className="text-[11px] font-bold tracking-widest text-muted-foreground uppercase">HOD Controls</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight">
                {department?.name || 'Department'} Dashboard
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">Fill daily reporting metrics for each event day.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                disabled={isDailyWorkspaceLocked}
                title={isDailyWorkspaceLocked ? overallDailyWindow.message : undefined}
                className={`flex items-center gap-1.5 h-9 rounded-lg px-4 text-xs font-bold transition-all shadow-xs ${
                  isDailyWorkspaceLocked
                    ? 'bg-muted text-muted-foreground border border-border cursor-not-allowed opacity-70'
                    : 'bg-blue-600 hover:bg-blue-500 text-white cursor-pointer'
                }`}
                onClick={() => !isDailyWorkspaceLocked && router.push('/my-department/daily-log')}
              >
                {isDailyWorkspaceLocked ? <Lock className="w-3.5 h-3.5" /> : <Calendar className="w-3.5 h-3.5" />}
                {isDailyWorkspaceLocked ? 'Daily Logs Locked' : 'Daily Logs Workspace'}
              </button>
              {isSecretariatDept && (
                <button
                  className="flex items-center gap-1.5 h-9 rounded-lg px-3.5 text-xs font-bold transition-all border border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 cursor-pointer shadow-xs"
                  onClick={() => router.push('/dashboard/manual-entry')}
                >
                  <FileEdit className="w-3.5 h-3.5" />
                  Manual Paper Entry
                </button>
              )}
              {isStoresDept ? (
                <>
                  {isPreEventNeedsEnabled(currentEvent) && (
<button
                    className="flex items-center gap-1.5 h-9 rounded-lg px-4 text-xs font-bold transition-all border border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 cursor-pointer shadow-xs"
                    onClick={() => router.push('/my-department/market-list')}
                  >
                    <Package className="w-3.5 h-3.5" />
                    Pre-Event Market List
                  </button>
                  )}
                  <button
                    className="flex items-center gap-1.5 h-9 rounded-lg px-4 text-xs font-bold transition-all border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 cursor-pointer shadow-xs"
                    onClick={() => router.push('/my-department/inventory')}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Inventory Catalog
                  </button>
                  <button
                    className="flex items-center gap-1.5 h-9 rounded-lg px-4 text-xs font-bold transition-all border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 cursor-pointer shadow-xs"
                    onClick={() => router.push('/my-department/store-fulfillment')}
                  >
                    <Package className="w-3.5 h-3.5" />
                    Live Fulfillment {approvedRequests.length > 0 && `(${approvedRequests.length})`}
                  </button>
                </>
              ) : (isLiveRequisitionsEnabled(currentEvent) || isPreEventNeedsEnabled(currentEvent)) ? (
                <button
                  className={`${profile?.role === 'assistant' ? 'hidden' : 'flex'} items-center gap-1.5 h-9 rounded-lg px-3.5 text-xs font-semibold transition-all border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-700 dark:text-blue-400 cursor-pointer shadow-xs`}
                  onClick={() => router.push('/my-department/store-request')}
                >
                  <Package className="w-3.5 h-3.5" />
                  {isPreEventNeedsEnabled(currentEvent) && isLiveRequisitionsEnabled(currentEvent)
                    ? 'Needs List & Store Request'
                    : isPreEventNeedsEnabled(currentEvent)
                      ? 'Pre-Event Needs List'
                      : 'Store Requisitions'}
                </button>
              ) : null}
              {isFinanceDept && !isStoresDept && isPreEventNeedsEnabled(currentEvent) && (
                <button
                  className="flex items-center gap-1.5 h-9 rounded-lg px-4 text-xs font-bold transition-all border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 cursor-pointer shadow-xs"
                  onClick={() => router.push('/my-department/market-list')}
                >
                  <Package className="w-3.5 h-3.5" />
                  Approved Market List
                </button>
              )}
              {profile?.role !== 'assistant' && (
                <>
                  <button
                    className="flex items-center gap-1.5 h-9 rounded-lg px-3.5 text-xs font-semibold transition-all border border-border/70 bg-card hover:bg-accent/60 text-foreground cursor-pointer shadow-xs"
                    onClick={() => router.push('/my-department/team')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                    Manage Team
                  </button>
                  <button
                    className="flex items-center gap-1.5 h-9 rounded-lg px-3.5 text-xs font-semibold transition-all border border-border/70 bg-card hover:bg-accent/60 text-foreground cursor-pointer shadow-xs"
                    onClick={() => router.push('/my-department/narrative')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                    Event Narrative
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Day Checklist */}
          <div className="glass-card overflow-hidden">
            <div className="px-5 py-3 border-b border-border/40 bg-card/40 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Event Daily Reporting Checklist</span>
              <span className="text-xs text-muted-foreground font-mono">{eventDays.length} Days</span>
            </div>
            {eventDays.length === 0 ? (
              <div className="text-center py-12 px-5 space-y-4">
                <span className="flex justify-center text-muted-foreground"><Calendar className="h-8 w-8" /></span>
                <p className="text-[13px] text-muted-foreground italic">No active event days found in the database.</p>
                {isDailyWorkspaceLocked ? (
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5" /> {overallDailyWindow.message}
                  </p>
                ) : (
                  <button
                    onClick={() => router.push('/my-department/daily-log')}
                    className="h-9 rounded-xl px-5 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-black cursor-pointer transition-all"
                  >
                    Go to Daily Logs Workspace
                  </button>
                )}
              </div>
            ) : (
              eventDays.map((day) => {
                const shortDay = new Date(`${day.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short' })
                const dayWin = evaluateDailyReportWindow(day, new Date(), 6, currentEvent)
                const isDayLocked = !canBypassDailyLock && !dayWin.isOpen
                const opensShort = dayWin.opensAt
                  ? dayWin.opensAt.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short' })
                  : 'Event Day'
                return (
                  <div
                    key={day.id}
                    className="border-b border-border/40 last:border-b-0 hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors"
                  >
                    {/* ── MOBILE: single compact row (hidden on sm+) ── */}
                    <div className="flex items-center gap-2 px-3.5 py-2.5 sm:hidden">
                      <span className="font-tabular text-[10px] font-bold text-slate-500 shrink-0 w-10">
                        Day {day.day_number}
                      </span>
                      <span className="text-[12px] font-semibold text-foreground shrink-0">
                        {shortDay}
                      </span>
                      <div className="shrink-0">
                        {getStatusPill(day.id)}
                      </div>
                      <div className="ml-auto shrink-0">
                        <button
                          disabled={isDayLocked}
                          title={isDayLocked ? dayWin.message : undefined}
                          onClick={() => !isDayLocked && openEntryForm(day)}
                          className={`min-h-[38px] rounded-lg px-3.5 text-[11px] font-bold whitespace-nowrap border transition-all duration-150 flex items-center gap-1 ${
                            isDayLocked
                              ? 'border-border/60 bg-muted/40 text-muted-foreground cursor-not-allowed'
                              : 'cursor-pointer border-border bg-card hover:bg-blue-600 hover:text-white hover:border-blue-500 text-foreground'
                          }`}
                        >
                          {isDayLocked ? <><Lock className="w-3 h-3" /> Opens {opensShort}</> : <>{getButtonText(day.id)} ›</>}
                        </button>
                      </div>
                    </div>

                    {/* ── DESKTOP: original spacious layout (hidden on mobile) ── */}
                    <div className="hidden sm:flex sm:items-center justify-between px-5 py-4 gap-3">
                      <div className="flex items-center gap-4 min-w-0">
                        <span className="font-tabular text-[11px] font-bold text-slate-500 shrink-0">
                          Day {day.day_number}
                        </span>
                        <span className="text-[14px] font-semibold text-foreground truncate">
                          {new Date(`${day.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' })}
                        </span>
                        <div className="shrink-0">
                          {getStatusPill(day.id)}
                        </div>
                      </div>
                      <div className="shrink-0">
                        <button
                          disabled={isDayLocked}
                          title={isDayLocked ? dayWin.message : undefined}
                          onClick={() => !isDayLocked && openEntryForm(day)}
                          className={`h-8 rounded-lg px-4 text-[12px] font-bold whitespace-nowrap border transition-all duration-150 flex items-center gap-1.5 shadow-xs ${
                            isDayLocked
                              ? 'border-border/60 bg-muted/40 text-muted-foreground cursor-not-allowed'
                              : 'cursor-pointer border-border bg-card hover:bg-blue-600 hover:text-white hover:border-blue-500 text-foreground'
                          }`}
                        >
                          {isDayLocked ? <><Lock className="w-3.5 h-3.5" /> Opens {opensShort}</> : getButtonText(day.id)}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
