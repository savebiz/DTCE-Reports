'use client'

import { DtceWorkspaceLoader } from '@/components/ui/dtce-workspace-loader'
import { isUsheringDept, isAttendanceDept, computeUsheringAttendance } from '@/lib/events/department-archetypes'

import React, { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { getClient, isMock, mockDepartments, mockEventDays, Profile, Department } from '@/utils/supabase'
import { showToast } from '@/components/ui/toast'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SchemaFormRenderer } from '@/components/schema-form-renderer'
import { NumberField } from '@/components/ui/number-field'
import { CurrencyField } from '@/components/ui/currency-field'
import { FileEdit, ShieldCheck, CheckCircle2, Save, ArrowLeft, Building2, Calendar, UserCheck, AlertCircle, ShoppingCart } from 'lucide-react'
import { SecretariatManualRequisition } from '@/components/inventory/secretariat-manual-requisition'
import { getCurrentEventId, getEventDays, getDepartmentAssignment } from '@/lib/events/current-event'

// Departments without workforce attendance breakdown
const DEPTS_WITHOUT_ATTENDANCE = ['dept-6', 'dept-9', 'dept-13', 'dept-19', 'dept-20', 'dept-25', 'dept-26', 'dept-29', 'dept-30', 'dept-39']

function ManualEntryContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const initDeptId = searchParams?.get('deptId')
  const initDayId = searchParams?.get('dayId')
  const [entryMode, setEntryMode] = useState<'report' | 'requisition'>(
    searchParams?.get('mode') === 'requisition' ? 'requisition' : 'report'
  )

  const [profile, setProfile] = useState<Profile | null>(null)
  const [departments, setDepartments] = useState<Department[]>([])
  const [eventDays, setEventDays] = useState<any[]>([])

  // Target Selections
  const [selectedDeptId, setSelectedDeptId] = useState<string>(initDeptId || '')
  const [selectedDayId, setSelectedDayId] = useState<string>(initDayId || '')

  // Active Report State
  const [reportId, setReportId] = useState<string | null>(null)
  const [existingReport, setExistingReport] = useState<any | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  // Form Fields
  const [attendanceMorning, setAttendanceMorning] = useState<number>(0)
  const [attendanceEvening, setAttendanceEvening] = useState<number>(0)
  const [workforce, setWorkforce] = useState({
    teachersMale: 0,
    teachersFemale: 0,
    teenagersMale: 0,
    teenagersFemale: 0,
    preteensMale: 0,
    preteensFemale: 0,
    childrenMale: 0,
    childrenFemale: 0,
  })
  const [offering, setOffering] = useState<number>(0)
  const [metricsData, setMetricsData] = useState<Record<string, any>>({})
  const [dailyOverview, setDailyOverview] = useState('')
  const [dailyAchievements, setDailyAchievements] = useState('')
  const [dailyChallenges, setDailyChallenges] = useState('')
  const [dailyRecommendations, setDailyRecommendations] = useState('')

  // 1. Initial Load & Authentication
  useEffect(() => {
    async function init() {
      const supabase = getClient()
      const { data: { user } } = await supabase.auth.getUser()

      if (!user && !isMock) {
        router.push('/login')
        return
      }

      if (user) {
        const { data: prof } = await supabase.from('profiles').select('*').eq('id', user.id).single()
        if (prof) {
          let isSecretariatUser = false
          if (prof.department_id) {
            const { data: dept } = await supabase.from('departments').select('name').eq('id', prof.department_id).maybeSingle()
            if (dept?.name?.toLowerCase().includes('secretariat')) {
              isSecretariatUser = true
            }
          }
          if (!isSecretariatUser) {
            const assignment = await getDepartmentAssignment(
              supabase,
              prof.id,
              await getCurrentEventId(supabase),
              'department_id, event_id, role_in_event, created_at, departments(name)'
            )
            const assignedDeptName = (assignment?.departments as any)?.name
            if (assignedDeptName?.toLowerCase().includes('secretariat') || assignment?.department_id === 'dept-25') {
              isSecretariatUser = true
            }
          }

          if (prof.role === 'super_admin' || isSecretariatUser || prof.department_id === 'dept-25') {
            setProfile(prof)
          } else {
            showToast('Access restricted: Manual paper report entry is managed by Secretariat Desk.', 'error')
            router.push(prof.role === 'coordinator' || prof.role === 'national_coordinator' ? '/dashboard' : '/my-department')
            return
          }
        }
      } else {
        setProfile({
          id: 'mock-admin',
          email: 'admin@dtce.org',
          full_name: 'Secretariat Admin',
          role: 'super_admin',
        } as Profile)
      }

      // Load Departments
      let deptsList: Department[] = []
      if (isMock) {
        deptsList = mockDepartments as Department[]
      } else {
        const { data: depts } = await supabase.from('departments').select('*').order('name')
        deptsList = depts || []
      }
      setDepartments(deptsList)

      // Load Event Days
      let daysList: any[] = []
      if (isMock) {
        daysList = mockEventDays
      } else {
        daysList = await getEventDays(supabase, await getCurrentEventId(supabase))
      }
      setEventDays(daysList)

      // Set Default Selections if not passed via URL
      if (!initDeptId && deptsList.length > 0) {
        setSelectedDeptId(deptsList[0].id)
      }
      if (!initDayId && daysList.length > 0) {
        setSelectedDayId(daysList[0].id)
      }
    }

    init()
  }, [router, initDeptId, initDayId])

  // 2. Fetch existing report whenever department or day selection changes
  useEffect(() => {
    if (!selectedDeptId || !selectedDayId) return

    async function loadTargetReport() {
      setLoading(true)
      const supabase = getClient()

      let rep: any = null
      if (isMock) {
        const mockStore = require('@/utils/supabase/mockClient').getMockStore()
        rep = mockStore.dailyReports.find((r: any) =>
          r.department_id === selectedDeptId &&
          (r.event_day_id === selectedDayId || r.event_day_id === `day-${selectedDayId.replace('day-', '')}`)
        )
      } else {
        const { data } = await supabase
          .from('daily_reports')
          .select('*')
          .eq('department_id', selectedDeptId)
          .eq('event_day_id', selectedDayId)
          .maybeSingle()
        rep = data
      }

      if (rep) {
        setReportId(rep.id)
        setExistingReport(rep)
        setAttendanceMorning(rep.attendance_morning || 0)
        setAttendanceEvening(rep.attendance_evening || 0)

        const mData = rep.metrics_data || {}
        setWorkforce({
          teachersMale: mData.workforce?.teachersMale || 0,
          teachersFemale: mData.workforce?.teachersFemale || 0,
          teenagersMale: mData.workforce?.teenagersMale || 0,
          teenagersFemale: mData.workforce?.teenagersFemale || 0,
          preteensMale: mData.workforce?.preteensMale || 0,
          preteensFemale: mData.workforce?.preteensFemale || 0,
          childrenMale: mData.workforce?.childrenMale || 0,
          childrenFemale: mData.workforce?.childrenFemale || 0,
        })
        setOffering(mData.offering || mData.total_offering || 0)
        setMetricsData(mData.custom_schema || {})

        const dn = mData.daily_narrative || {}
        setDailyOverview(dn.overview || '')
        setDailyAchievements(dn.achievements || '')
        setDailyChallenges(dn.challenges || '')
        setDailyRecommendations(dn.recommendations || '')
      } else {
        // Reset form for fresh paper report entry
        setReportId(null)
        setExistingReport(null)
        setAttendanceMorning(0)
        setAttendanceEvening(0)
        setWorkforce({
          teachersMale: 0,
          teachersFemale: 0,
          teenagersMale: 0,
          teenagersFemale: 0,
          preteensMale: 0,
          preteensFemale: 0,
          childrenMale: 0,
          childrenFemale: 0,
        })
        setOffering(0)
        setMetricsData({})
        setDailyOverview('')
        setDailyAchievements('')
        setDailyChallenges('')
        setDailyRecommendations('')
      }

      setLoading(false)
    }

    loadTargetReport()
  }, [selectedDeptId, selectedDayId])

  // Selected Objects
  const selectedDept = departments.find(d => d.id === selectedDeptId)
  const selectedDay = eventDays.find(d => d.id === selectedDayId || `day-${d.day_number}` === selectedDayId)
  const hasWorkforce = selectedDept ? !DEPTS_WITHOUT_ATTENDANCE.includes(selectedDept.id) : true

  // 3. Save / Submit Handler
  const handleSubmit = async (submitStatus: 'draft' | 'submitted') => {
    if (!profile || !selectedDept || !selectedDay) {
      showToast('Please select a valid department and event day.', 'error')
      return
    }

    setSaving(true)
    const supabase = getClient()

    let finalOffering = offering
    if (selectedDept.name.toLowerCase().includes('ushering') && (metricsData.teachers_meeting || metricsData.toddlers_section || metricsData.junior_section || metricsData.pre_teens_section || metricsData.teenagers_section || !reportId)) {
      const sumArr = (arr: any[]) => Array.isArray(arr) ? arr.reduce((sum, r) => sum + (Number(r?.offering) || 0), 0) : 0
      finalOffering = sumArr(metricsData.teachers_meeting) + sumArr(metricsData.toddlers_section) + sumArr(metricsData.junior_section) + sumArr(metricsData.pre_teens_section) + sumArr(metricsData.teenagers_section)
    }

    const payload = {
      event_id: selectedDay.event_id,
      event_day_id: selectedDay.id,
      department_id: selectedDept.id,
      submitted_by: profile.id,
      submitted_on_behalf_by: profile.id,
      attendance_morning: attendanceMorning,
      attendance_evening: attendanceEvening,
      status: submitStatus,
      metrics_data: {
        custom_schema: metricsData,
        workforce,
        offering: finalOffering,
        schema_version: selectedDept.name.toLowerCase().includes('ushering') ? 2 : undefined,
        daily_narrative: {
          overview: dailyOverview,
          achievements: dailyAchievements,
          challenges: dailyChallenges,
          recommendations: dailyRecommendations,
        },
        proxy_entry: {
          entered_by_name: profile.full_name || profile.email,
          entered_by_id: profile.id,
          timestamp: new Date().toISOString(),
          is_manual_paper_entry: true,
        },
      },
    }

    try {
      if (reportId) {
        const { error } = await supabase
          .from('daily_reports')
          .update(payload)
          .eq('id', reportId)
        if (error) throw error
      } else {
        const { data, error } = await supabase
          .from('daily_reports')
          .insert(payload)
          .select()
        if (error) throw error
        if (data && data.length > 0) {
          setReportId(data[0].id)
        }
      }

      showToast(
        submitStatus === 'submitted'
          ? `Paper report for ${selectedDept.name} submitted successfully!`
          : `Draft report for ${selectedDept.name} saved!`,
        'success'
      )
      router.push('/dashboard')
    } catch (err: any) {
      showToast(`Failed to save manual report: ${err.message}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="max-w-[1200px] mx-auto px-4 md:px-6 py-8 space-y-6">
      {/* ── Page Top Header ────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-border/40">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0 border border-amber-500/20">
              Secretariat Desk Proxy Portal
            </span>
          </div>
          <h1 className="text-2xl font-black text-foreground tracking-tight flex items-center gap-2">
            <FileEdit className="h-6 w-6 text-amber-500" />
            Offline / Manual Paper Report Entry
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Digitize physical paper reports submitted by department HODs due to network issues or offline preference.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => router.push('/dashboard')}
          className="h-9 px-4 text-xs font-semibold border-border/60 hover:bg-accent/60 cursor-pointer"
        >
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
          Back to Command Centre
        </Button>
      </div>

      {/* ── Secretariat Proxy Mode Switcher ─────────── */}
      <div className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-border/60 bg-card/60 p-1">
        <button
          type="button"
          onClick={() => setEntryMode('report')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition-all cursor-pointer ${
            entryMode === 'report'
              ? 'bg-amber-500 text-slate-950 shadow-xs'
              : 'text-muted-foreground hover:text-foreground hover:bg-accent/50'
          }`}
        >
          <FileEdit className="h-3.5 w-3.5" />
          Daily Paper Report Entry
        </button>
        <button
          type="button"
          onClick={() => setEntryMode('requisition')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition-all cursor-pointer ${
            entryMode === 'requisition'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-muted-foreground hover:text-foreground hover:bg-accent/50'
          }`}
        >
          <ShoppingCart className="h-3.5 w-3.5" />
          Store Requisition Entry
        </button>
      </div>

      {entryMode === 'requisition' ? (
        <SecretariatManualRequisition
          departments={departments}
          selectedDeptId={selectedDeptId}
          onSelectDept={setSelectedDeptId}
        />
      ) : (
        <>
      {/* ── Target Selection Bar ───────────────────── */}
      <Card className="glass-card border-border/50 shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
            <Building2 className="h-4 w-4 text-amber-500" />
            Step 1: Select Target Department & Event Day
          </CardTitle>
          <CardDescription className="text-xs text-muted-foreground">
            Choose the department whose paper report you are transcribing into the system.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Department Select */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest flex items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5" />
              Target Department
            </Label>
            <Select value={selectedDeptId} onValueChange={(val) => setSelectedDeptId(val || '')}>
              <SelectTrigger className="h-10 text-xs font-medium bg-background border-border/60">
                <SelectValue placeholder="Select Department...">
                  {selectedDept?.name || 'Select Department...'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {departments.map((dept) => (
                  <SelectItem key={dept.id} value={dept.id} className="text-xs">
                    {dept.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Event Day Select */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5" />
              Event Day
            </Label>
            <Select value={selectedDayId} onValueChange={(val) => setSelectedDayId(val || '')}>
              <SelectTrigger className="h-10 text-xs font-medium bg-background border-border/60">
                <SelectValue placeholder="Select Event Day...">
                  {selectedDay ? `Day ${selectedDay.day_number} — ${new Date(`${selectedDay.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}` : 'Select Event Day...'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {eventDays.map((day) => (
                  <SelectItem key={day.id} value={day.id} className="text-xs">
                    Day {day.day_number} &mdash; {new Date(`${day.date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* ── Status & Audit Notice Bar ──────────────── */}
      {existingReport && (
        <div className="rounded-xl p-4 bg-amber-500/8 dark:bg-amber-500/10 border border-amber-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-500 flex-shrink-0 mt-0.5" />
            <div className="text-xs space-y-0.5">
              <span className="font-bold text-amber-700 dark:text-amber-400 block">
                Existing Report Detected ({existingReport.status.toUpperCase()})
              </span>
              <p className="text-muted-foreground">
                A report for <strong>{selectedDept?.name}</strong> on <strong>Day {selectedDay?.day_number}</strong> already exists in the system. Submitting here will update and overwrite the digitized record with the physical paper report data.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 whitespace-nowrap self-start sm:self-center">
            <UserCheck className="h-3 w-3" />
            Proxy Edit Mode
          </span>
        </div>
      )}

      {/* ── Digitization Form ──────────────────────── */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-16 text-center space-y-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
          <p className="text-xs font-semibold text-muted-foreground">Loading department schema &amp; existing entries...</p>
        </div>
      ) : selectedDept && selectedDay ? (
        <div className="space-y-6">

          {/* Section 1: Attendance (Only for Attendance Departments) */}
          {isAttendanceDept(selectedDept.name) && !isUsheringDept(selectedDept.name) && (
            <Card className="glass-card border-border/50 shadow-xs">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground">
                  1. Core Daily Attendance
                </CardTitle>
                <CardDescription className="text-xs text-muted-foreground">
                  Enter total attendees logged on the paper report for morning and evening sessions.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="m-att" className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Morning Session</Label>
                  <NumberField
                    id="m-att"
                    value={attendanceMorning}
                    onChange={setAttendanceMorning}
                    className="h-10 font-mono text-base text-center"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="e-att" className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Evening Session</Label>
                  <NumberField
                    id="e-att"
                    value={attendanceEvening}
                    onChange={setAttendanceEvening}
                    className="h-10 font-mono text-base text-center"
                  />
                </div>
              </CardContent>
            </Card>
          )}
          {isUsheringDept(selectedDept.name) && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              Ushering Service Attendance is auto-derived from the section tables below (Morning: {computeUsheringAttendance(metricsData).morning.toLocaleString()} · Evening: {computeUsheringAttendance(metricsData).evening.toLocaleString()}).
            </div>
          )}

          {/* Section 2: Universal Department Workforce on Duty */}
          {true && (
            <Card className="glass-card border-border/50 shadow-xs">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground">
                  Department Workforce on Duty Today
                </CardTitle>
                <CardDescription className="text-xs text-muted-foreground">
                  Transcribe on-duty workers (Teachers M/F, Teenagers M/F) from the paper report.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center text-[10px] font-bold text-muted-foreground uppercase tracking-wider pb-2 border-b border-border/40">
                  <div className="text-left">Category</div>
                  <div>Male</div>
                  <div>Female</div>
                </div>

                {/* Teachers */}
                <div className="grid grid-cols-3 gap-2 items-center text-xs py-1">
                  <span className="font-semibold text-foreground">Teachers / Helpers</span>
                  <NumberField
                    value={workforce.teachersMale}
                    onChange={(val) => setWorkforce(w => ({ ...w, teachersMale: val }))}
                    className="h-9 font-mono text-center"
                  />
                  <NumberField
                    value={workforce.teachersFemale}
                    onChange={(val) => setWorkforce(w => ({ ...w, teachersFemale: val }))}
                    className="h-9 font-mono text-center"
                  />
                </div>

                {/* Teenagers */}
                <div className="grid grid-cols-3 gap-2 items-center text-xs py-1">
                  <span className="font-semibold text-foreground">Teenagers</span>
                  <NumberField
                    value={workforce.teenagersMale}
                    onChange={(val) => setWorkforce(w => ({ ...w, teenagersMale: val }))}
                    className="h-9 font-mono text-center"
                  />
                  <NumberField
                    value={workforce.teenagersFemale}
                    onChange={(val) => setWorkforce(w => ({ ...w, teenagersFemale: val }))}
                    className="h-9 font-mono text-center"
                  />
                </div>

                {/* Pre-Teens */}
                <div className="grid grid-cols-3 gap-2 items-center text-xs py-1">
                  <span className="font-semibold text-foreground">Pre-Teens</span>
                  <NumberField
                    value={workforce.preteensMale}
                    onChange={(val) => setWorkforce(w => ({ ...w, preteensMale: val }))}
                    className="h-9 font-mono text-center"
                  />
                  <NumberField
                    value={workforce.preteensFemale}
                    onChange={(val) => setWorkforce(w => ({ ...w, preteensFemale: val }))}
                    className="h-9 font-mono text-center"
                  />
                </div>

                {/* Children */}
                <div className="grid grid-cols-3 gap-2 items-center text-xs py-1">
                  <span className="font-semibold text-foreground">Children</span>
                  <NumberField
                    value={workforce.childrenMale}
                    onChange={(val) => setWorkforce(w => ({ ...w, childrenMale: val }))}
                    className="h-9 font-mono text-center"
                  />
                  <NumberField
                    value={workforce.childrenFemale}
                    onChange={(val) => setWorkforce(w => ({ ...w, childrenFemale: val }))}
                    className="h-9 font-mono text-center"
                  />
                </div>
              </CardContent>
            </Card>
          )}

          {/* Section 3: Financial Offering */}
          <Card className="glass-card border-border/50 shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground">
                3. Collections &amp; Financials
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground">
                {selectedDept?.name?.toLowerCase().includes('ushering') && (metricsData.teachers_meeting || metricsData.toddlers_section || metricsData.junior_section || metricsData.pre_teens_section || metricsData.teenagers_section || !reportId)
                  ? 'Auto-computed from section offering collections'
                  : 'Record total financial offering collected on the paper report for this day.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {selectedDept?.name?.toLowerCase().includes('ushering') && (metricsData.teachers_meeting || metricsData.toddlers_section || metricsData.junior_section || metricsData.pre_teens_section || metricsData.teenagers_section || !reportId) ? (
                (() => {
                  const sumArr = (arr: any[]) => Array.isArray(arr) ? arr.reduce((sum, r) => sum + (Number(r?.offering) || 0), 0) : 0
                  const tm = sumArr(metricsData.teachers_meeting)
                  const tod = sumArr(metricsData.toddlers_section)
                  const jun = sumArr(metricsData.junior_section)
                  const pt = sumArr(metricsData.pre_teens_section)
                  const tn = sumArr(metricsData.teenagers_section)
                  const total = tm + tod + jun + pt + tn

                  return (
                    <div className="space-y-2.5 font-mono text-xs max-w-md">
                      <div className="flex justify-between items-center py-1.5 border-b border-border/40">
                        <span className="text-muted-foreground font-sans font-medium">Teachers' Meeting:</span>
                        <span className="font-bold text-foreground">₦{tm.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center py-1.5 border-b border-border/40">
                        <span className="text-muted-foreground font-sans font-medium">Toddlers Section:</span>
                        <span className="font-bold text-foreground">₦{tod.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center py-1.5 border-b border-border/40">
                        <span className="text-muted-foreground font-sans font-medium">Junior Section:</span>
                        <span className="font-bold text-foreground">₦{jun.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center py-1.5 border-b border-border/40">
                        <span className="text-muted-foreground font-sans font-medium">Pre-Teens Section:</span>
                        <span className="font-bold text-foreground">₦{pt.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center py-1.5 border-b border-border/40">
                        <span className="text-muted-foreground font-sans font-medium">Teenagers Section:</span>
                        <span className="font-bold text-foreground">₦{tn.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center pt-2 text-sm border-t-2 border-emerald-500/50">
                        <span className="font-bold text-emerald-500 font-sans uppercase tracking-wider">Grand Total Offering:</span>
                        <span className="font-extrabold text-emerald-700 dark:text-emerald-400 font-mono text-base">₦{total.toLocaleString()}</span>
                      </div>
                    </div>
                  )
                })()
              ) : (
                <div className="space-y-1.5 max-w-sm">
                  <Label htmlFor="offering-input" className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">
                    Total Offering Collected
                  </Label>
                  <CurrencyField
                    id="offering-input"
                    value={offering}
                    onChange={setOffering}
                    className="h-10 font-mono text-base"
                  />
                </div>
              )}
            </CardContent>
          </Card>

          {/* Section 4: Department Specific Fields (non-Ushering only) */}
          {selectedDept.default_metrics_schema?.fields && selectedDept.default_metrics_schema.fields.length > 0 && (
            <Card className="glass-card border-border/50 shadow-xs">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground">
                  4. {selectedDept.name} Specific Operational Fields
                </CardTitle>
                <CardDescription className="text-xs text-muted-foreground">
                  Fill specialized metrics defined for the {selectedDept.name} department.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SchemaFormRenderer
                  fields={selectedDept.default_metrics_schema.fields}
                  value={metricsData}
                  onChange={setMetricsData}
                  readOnly={false}
                />
              </CardContent>
            </Card>
          )}

          {/* Section 5: Daily Narrative */}
          <Card className="glass-card border-border/50 shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground">
                5. Executive Daily Narrative
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground">
                Transcribe qualitative notes, achievements, challenges, and recommendations.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Operational Overview</Label>
                <Textarea
                  value={dailyOverview}
                  onChange={(e) => setDailyOverview(e.target.value)}
                  placeholder="Summary of daily activities and operations..."
                  rows={2}
                  className="text-xs bg-background border-border/60"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Key Achievements &amp; Highlights</Label>
                <Textarea
                  value={dailyAchievements}
                  onChange={(e) => setDailyAchievements(e.target.value)}
                  placeholder="Notable accomplishments for the day..."
                  rows={2}
                  className="text-xs bg-background border-border/60"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Challenges &amp; Bottlenecks</Label>
                <Textarea
                  value={dailyChallenges}
                  onChange={(e) => setDailyChallenges(e.target.value)}
                  placeholder="Issues or obstacles encountered..."
                  rows={2}
                  className="text-xs bg-background border-border/60"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Solutions &amp; Recommendations</Label>
                <Textarea
                  value={dailyRecommendations}
                  onChange={(e) => setDailyRecommendations(e.target.value)}
                  placeholder="Action points or support needed..."
                  rows={2}
                  className="text-xs bg-background border-border/60"
                />
              </div>
            </CardContent>
          </Card>

          {/* ── Submit & Auditprovenance Action Bar ─── */}
          <div className="rounded-xl p-4 sm:p-5 bg-card border border-border/60 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 overflow-hidden">
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="h-5 w-5 text-emerald-500 flex-shrink-0" />
              <div className="text-xs min-w-0">
                <span className="font-bold text-foreground block truncate">
                  Submitting On Behalf Of: {selectedDept.name}
                </span>
                <span className="text-muted-foreground block truncate">
                  Filed by Secretariat Staff: {profile?.full_name || profile?.email}
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => handleSubmit('draft')}
                className="w-full sm:w-auto text-xs font-semibold h-10 px-4 border-border/60 hover:bg-accent/60 cursor-pointer justify-center"
              >
                <Save className="mr-1.5 h-4 w-4 shrink-0" />
                <span>Save Proxy Draft</span>
              </Button>
              <Button
                type="button"
                disabled={saving}
                onClick={() => handleSubmit('submitted')}
                className="w-full sm:w-auto text-xs font-bold h-10 px-4 bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer shadow-xs justify-center"
              >
                {saving ? (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                ) : (
                  <>
                    <CheckCircle2 className="mr-1.5 h-4 w-4 shrink-0" />
                    <span>Submit Final Paper Report</span>
                  </>
                )}
              </Button>
            </div>
          </div>

        </div>
      ) : null}
        </>
      )}
    </main>
  )
}

export default function ManualEntryPage() {
  return (
    <Suspense fallback={<DtceWorkspaceLoader title="Manual Entry Hub" steps={['Loading department registry…', 'Preparing schema entries…', 'Initializing digitizer…']} />}>
      <ManualEntryContent />
    </Suspense>
  )
}
