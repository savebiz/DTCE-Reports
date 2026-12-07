'use client'

import React, { useEffect, useState, useCallback } from 'react'
import { getClient, isMock, Department } from '@/utils/supabase'
import { getCurrentEventId } from '@/lib/events/current-event'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/ui/number-field'
import { ModernSelect } from '@/components/ui/modern-select'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { showToast } from '@/components/ui/toast'
import { Building2, Package, Plus, Trash2, Send, ClipboardList, CheckCircle2, Clock } from 'lucide-react'

interface CatalogItem {
  id: string
  name: string
  unit: string
  category: 'consumable' | 'durable'
  current_stock: number
  reserved_stock?: number | null
}

interface SlipItem {
  inventory_item_id: string | null
  name: string
  unit: string
  category: 'consumable' | 'durable'
  quantity: number
}

interface RecentTicket {
  id: string
  status: string
  created_at: string
  items_json: Array<{ name: string; quantity?: number; requested_quantity?: number; unit?: string }>
}

interface Props {
  departments: Department[]
  selectedDeptId: string
  onSelectDept: (deptId: string) => void
}

const STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  pending_coordinator: { label: 'Pending Approval', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' },
  approved: { label: 'Approved', cls: 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30' },
  in_progress: { label: 'In Progress', cls: 'bg-purple-500/15 text-purple-600 dark:text-purple-400 border-purple-500/30' },
  partially_fulfilled: { label: 'Partially Fulfilled', cls: 'bg-pink-500/15 text-pink-600 dark:text-pink-400 border-pink-500/30' },
  ready_for_collection: { label: 'Ready for Collection', cls: 'bg-amber-500/20 text-amber-600 dark:text-amber-400 border-amber-500/40' },
  delivered: { label: 'Delivered', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
  declined: { label: 'Declined', cls: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30' },
}

export function SecretariatManualRequisition({ departments, selectedDeptId, onSelectDept }: Props) {
  const [catalog, setCatalog] = useState<CatalogItem[]>([])
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>('custom')
  const [customName, setCustomName] = useState('')
  const [customUnit, setCustomUnit] = useState('pcs')
  const [customCategory, setCustomCategory] = useState<'consumable' | 'durable'>('consumable')
  const [qty, setQty] = useState<number>(1)

  const [slipItems, setSlipItems] = useState<SlipItem[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [recentTickets, setRecentTickets] = useState<RecentTicket[]>([])
  const [loadingTickets, setLoadingTickets] = useState(false)

  const selectedDept = departments.find(d => d.id === selectedDeptId) || null

  useEffect(() => {
    async function loadCatalog() {
      if (isMock) return
      const supabase = getClient()
      const { data } = await supabase
        .from('inventory_items')
        .select('id, name, unit, category, current_stock, reserved_stock')
        .order('name', { ascending: true })
      if (data) {
        setCatalog(data as CatalogItem[])
        if (data.length > 0) setSelectedCatalogId(data[0].id)
      }
    }
    loadCatalog()
  }, [])

  const loadRecentForDept = useCallback(async (deptId: string) => {
    if (!deptId || isMock) {
      setRecentTickets([])
      return
    }
    setLoadingTickets(true)
    try {
      const supabase = getClient()
      const eventId = await getCurrentEventId(supabase)
      let q = supabase
        .from('store_requests')
        .select('id, status, created_at, items_json, request_type')
        .eq('department_id', deptId)
        .order('created_at', { ascending: false })
        .limit(15)
      if (eventId) q = q.eq('event_id', eventId)
      const { data } = await q
      const filtered = ((data || []) as any[]).filter(r => r.request_type !== 'pre_event').slice(0, 10)
      setRecentTickets(filtered as RecentTicket[])
    } finally {
      setLoadingTickets(false)
    }
  }, [])

  useEffect(() => {
    loadRecentForDept(selectedDeptId)
  }, [selectedDeptId, loadRecentForDept])

  const handleAddItem = () => {
    const cleanQty = Math.max(1, Math.floor(Number(qty) || 1))
    if (selectedCatalogId !== 'custom') {
      const cat = catalog.find(c => c.id === selectedCatalogId)
      if (!cat) return
      setSlipItems(prev => {
        const idx = prev.findIndex(p => p.inventory_item_id === cat.id)
        if (idx !== -1) {
          const next = [...prev]
          next[idx] = { ...next[idx], quantity: next[idx].quantity + cleanQty }
          return next
        }
        return [
          ...prev,
          {
            inventory_item_id: cat.id,
            name: cat.name,
            unit: cat.unit || 'pcs',
            category: cat.category || 'consumable',
            quantity: cleanQty,
          },
        ]
      })
      setQty(1)
      return
    }

    const trimmed = customName.trim()
    if (!trimmed) {
      showToast('Enter an item name before adding.', 'warning')
      return
    }
    setSlipItems(prev => [
      ...prev,
      {
        inventory_item_id: null,
        name: trimmed,
        unit: customUnit || 'pcs',
        category: customCategory,
        quantity: cleanQty,
      },
    ])
    setCustomName('')
    setQty(1)
  }

  const handleRemoveItem = (idx: number) => {
    setSlipItems(prev => prev.filter((_, i) => i !== idx))
  }

  const handleSubmit = async () => {
    if (!selectedDeptId) {
      showToast('Select a target department first.', 'warning')
      return
    }
    if (slipItems.length === 0) {
      showToast('Add at least one item to the requisition slip.', 'warning')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch('/api/inventory/submit-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          departmentId: selectedDeptId,
          requestType: 'during_event',
          items: slipItems,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to submit requisition')
      showToast(`Logged store requisition for ${selectedDept?.name || 'department'}.`, 'success')
      setSlipItems([])
      await loadRecentForDept(selectedDeptId)
    } catch (err: any) {
      showToast(err.message || 'Submission failed', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Department Selector */}
      <Card className="glass-card border-border/50 shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
            <Building2 className="h-4 w-4 text-blue-500" />
            Step 1: Select Requesting Department
          </CardTitle>
          <CardDescription className="text-xs text-muted-foreground">
            Transcribe physical store requisition slips on behalf of any department while online HOD requisitions are turned off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="max-w-md space-y-1.5">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">
              Target Department
            </Label>
            <Select value={selectedDeptId} onValueChange={(val) => onSelectDept(val || '')}>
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
        </CardContent>
      </Card>

      {selectedDept && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left: Build Requisition Slip */}
          <Card className="glass-card border-border/50 lg:col-span-1">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <Package className="h-4 w-4 text-emerald-500" />
                Add Items to Requisition Slip
              </CardTitle>
              <CardDescription className="text-xs">
                Pick from Stores stock or choose &ldquo;Other / Paper Slip Item&rdquo; for uncatalogued items.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Item Source
                </Label>
                <ModernSelect
                  value={selectedCatalogId}
                  onChange={(e) => setSelectedCatalogId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground"
                >
                  {catalog.map((c) => {
                    const avail = Math.max(0, (Number(c.current_stock) || 0) - (Number(c.reserved_stock) || 0))
                    return (
                      <option key={c.id} value={c.id}>
                        {c.name} ({avail} {c.unit} avail.)
                      </option>
                    )
                  })}
                  <option value="custom">+ Other / Paper Slip Item (Free Text)</option>
                </ModernSelect>
              </div>

              {selectedCatalogId === 'custom' && (
                <div className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Item Description</Label>
                    <Input
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="e.g. A4 Paper, Whiteboard Marker"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Unit</Label>
                      <ModernSelect
                        value={customUnit}
                        onChange={(e) => setCustomUnit(e.target.value)}
                        className="w-full h-9 rounded-md border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="pcs">pcs</option>
                        <option value="packs">packs</option>
                        <option value="reams">reams</option>
                        <option value="boxes">boxes</option>
                        <option value="rolls">rolls</option>
                        <option value="bottles">bottles</option>
                        <option value="sets">sets</option>
                      </ModernSelect>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Type</Label>
                      <ModernSelect
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value as 'consumable' | 'durable')}
                        className="w-full h-9 rounded-md border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="consumable">Consumable</option>
                        <option value="durable">Durable (Returnable)</option>
                      </ModernSelect>
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Quantity Requested
                </Label>
                <NumberField value={qty} onChange={(v) => setQty(Math.max(1, v))} min={1} />
              </div>

              <Button
                type="button"
                variant="outline"
                onClick={handleAddItem}
                className="w-full h-10 text-xs font-bold cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 mr-1.5" />
                Add Item to Slip
              </Button>
            </CardContent>
          </Card>

          {/* Right: Current Slip + Recent Department Requisitions */}
          <div className="lg:col-span-2 space-y-6">
            <Card className="glass-card border-border/50">
              <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-bold flex items-center gap-2">
                    <ClipboardList className="h-4 w-4 text-blue-500" />
                    Requisition Slip for {selectedDept.name} ({slipItems.length})
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Review items transcribed from the physical slip before submitting for approval.
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {slipItems.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                    No items added yet. Use the form on the left to add items from the department&apos;s paper slip.
                  </div>
                ) : (
                  <div className="divide-y divide-border/60 rounded-xl border border-border/60 overflow-hidden">
                    {slipItems.map((it, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-3 px-4 py-2.5 bg-background/50">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-foreground truncate">{it.name}</p>
                          <p className="text-[11px] text-muted-foreground capitalize">
                            {it.quantity} {it.unit} · {it.category}
                            {!it.inventory_item_id && ' · Paper Slip Item'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(idx)}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                          aria-label="Remove item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    type="button"
                    disabled={submitting || slipItems.length === 0}
                    onClick={handleSubmit}
                    className="h-10 px-5 text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5 mr-1.5" />
                    {submitting ? 'Submitting...' : `Submit Requisition for ${selectedDept.name}`}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Recent Logged Requisitions */}
            <Card className="glass-card border-border/50">
              <CardHeader className="pb-3">
                <CardTitle className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" />
                  Recent Store Requisitions — {selectedDept.name}
                </CardTitle>
              </CardHeader>
              <CardContent>
                {loadingTickets ? (
                  <p className="text-xs text-muted-foreground">Loading recent requisitions...</p>
                ) : recentTickets.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No store requisitions logged yet for {selectedDept.name} in this event.</p>
                ) : (
                  <div className="space-y-2.5">
                    {recentTickets.map((t) => {
                      const badge = STATUS_LABELS[t.status] || { label: t.status, cls: 'bg-muted text-muted-foreground border-border' }
                      const summary = (t.items_json || [])
                        .map(i => `${i.requested_quantity ?? i.quantity ?? 1} ${i.unit || 'pcs'} ${i.name}`)
                        .join(', ')
                      return (
                        <div key={t.id} className="rounded-xl border border-border/60 bg-background/40 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-foreground truncate">{summary || 'Store Requisition'}</p>
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              {new Date(t.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                            </p>
                          </div>
                          <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border whitespace-nowrap w-fit ${badge.cls}`}>
                            <CheckCircle2 className="h-3 w-3" />
                            {badge.label}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  )
}
