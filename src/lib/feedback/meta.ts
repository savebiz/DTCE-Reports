export type RequisitionPreference =
  | 'online_much_better'
  | 'online_better'
  | 'hybrid'
  | 'manual_paper'
  | 'not_applicable'

export const REQUISITION_PREFERENCE_LABELS: Record<RequisitionPreference, string> = {
  online_much_better: 'Online Requisition (Much Better than Paper)',
  online_better: 'Online Requisition (With Minor Improvements)',
  hybrid: 'Hybrid (Online Platform + Paper Backup)',
  manual_paper: 'Manual Paper Requisition (Like Congress)',
  not_applicable: 'Did Not Use Online Requisition at Convention',
}

interface EncodedReqMeta {
  used: boolean
  pref: RequisitionPreference
  reason?: string
}

const META_REGEX = /^<!--DTCE_REQ:(\{[\s\S]*?\})-->\n?/

export function preferenceToEaseScore(pref: RequisitionPreference | null | undefined): number {
  switch (pref) {
    case 'online_much_better':
      return 5
    case 'online_better':
      return 4
    case 'hybrid':
      return 3
    case 'manual_paper':
      return 2
    case 'not_applicable':
    default:
      return 3
  }
}

export function encodeFeedbackComments(params: {
  usedConventionReq?: boolean | null
  reqPreference?: RequisitionPreference | null
  reqReason?: string | null
  additionalComments?: string | null
}): string | null {
  const cleanComments = params.additionalComments?.trim() || ''

  if (typeof params.usedConventionReq !== 'boolean') {
    return cleanComments || null
  }

  const pref: RequisitionPreference = params.usedConventionReq
    ? params.reqPreference || 'online_much_better'
    : 'not_applicable'

  const meta: EncodedReqMeta = {
    used: params.usedConventionReq,
    pref,
  }
  const cleanReason = params.reqReason?.trim()
  if (params.usedConventionReq && cleanReason) {
    meta.reason = cleanReason
  }

  const header = `<!--DTCE_REQ:${JSON.stringify(meta)}-->`
  return cleanComments ? `${header}\n${cleanComments}` : header
}

export function parseFeedbackEntry<T extends { additional_comments?: string | null }>(
  entry: T
): T & {
  used_convention_requisition: boolean | null
  requisition_preference: RequisitionPreference | null
  requisition_preference_reason: string | null
} {
  const raw = entry.additional_comments || ''
  const match = raw.match(META_REGEX)
  if (!match) {
    return {
      ...entry,
      used_convention_requisition: null,
      requisition_preference: null,
      requisition_preference_reason: null,
    }
  }

  let parsed: EncodedReqMeta | null = null
  try {
    parsed = JSON.parse(match[1]) as EncodedReqMeta
  } catch {
    parsed = null
  }

  const stripped = raw.replace(META_REGEX, '').trim()

  return {
    ...entry,
    additional_comments: stripped || null,
    used_convention_requisition: parsed ? Boolean(parsed.used) : null,
    requisition_preference: parsed?.pref || null,
    requisition_preference_reason: parsed?.reason?.trim() || null,
  }
}
