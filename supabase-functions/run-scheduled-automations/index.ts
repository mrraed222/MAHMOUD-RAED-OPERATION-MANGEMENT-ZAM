// كل الاستعلامات عبر REST مباشرة بمفتاح service_role.
// @ts-ignore ملف المساعد محلي ويُضمّن مع دالة Supabase عند النشر.
import { authorizeAutomationRequest, buildBranchPerformanceKpis, inventorySummaryLine, inventoryWorkDayWindow, buildChecklistShiftSummary, buildPendingBranchShiftTasks, buildPendingEmployeeTasks, dedupeDailyReports, escapeHtml, isBranchOperational, isPostMidnightTimeMatch, isScheduledChecklistTask, isScheduledTimeDue, missedReportIdempotencyKey, missedReportShifts, needsPreviousDateDataForSchedules, occurrenceDateForSchedule, profileMatchesReminderShift, riyadhClockDate, SCHEDULED_AUTOMATION_GRACE_MINUTES, scheduledDateForTime, scheduledReminderShift, shouldRunMissedReportSchedule, templateAppliesToBranch, timeMatches } from './automation-helpers.mjs'
// @ts-ignore حزم خارجية تُحل عند نشر Supabase.
import { jsPDF } from 'npm:jspdf@4.2.1'
// @ts-ignore ملف المساعد محلي ويُضمّن مع دالة Supabase عند النشر.
import { buildAutomationSummaryPdf } from './automation-pdf.mjs'

// ============ وصول قاعدة البيانات عبر REST ============
const SB_URL = Deno.env.get('SUPABASE_URL') || ''
const SR_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
const NO_EARLY_SCHEDULE_TYPES = new Set(['missed_report_alert', 'supervisor_task_reminder'])
const FONT_ASSET_URL = 'https://raw.githubusercontent.com/mrraed222/MAHMOUD-RAED-OPERATION-MANGEMENT-ZAM/69c8cab2662f96eced304428b768c32c82e2d43f/supabase/functions/send-report-copy/assets/ZamArabicSans-Regular.ttf'
const LOGO_ASSET_URL = 'https://raw.githubusercontent.com/mrraed222/MAHMOUD-RAED-OPERATION-MANGEMENT-ZAM/main/assets/logo/zam-logo.png'
let fontBase64Promise: Promise<string | null> | null = null
let logoDataUriPromise: Promise<string | null> | null = null

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  }
  return btoa(binary)
}

async function loadFontBase64(): Promise<string | null> {
  if (!fontBase64Promise) {
    fontBase64Promise = (async () => {
      try {
        const response = await fetch(FONT_ASSET_URL)
        if (!response.ok) return null
        return bytesToBase64(new Uint8Array(await response.arrayBuffer()))
      } catch { return null }
    })()
  }
  const value = await fontBase64Promise
  if (!value) fontBase64Promise = null
  return value
}

async function loadLogoDataUri(): Promise<string | null> {
  if (!logoDataUriPromise) {
    logoDataUriPromise = (async () => {
      try {
        const response = await fetch(LOGO_ASSET_URL)
        if (!response.ok) return null
        return `data:image/png;base64,${bytesToBase64(new Uint8Array(await response.arrayBuffer()))}`
      } catch { return null }
    })()
  }
  const value = await logoDataUriPromise
  if (!value) logoDataUriPromise = null
  return value
}

async function summaryPdfAttachment(filename: string, input: any) {
  const fontBase64 = await loadFontBase64()
  if (!fontBase64) return []
  try {
    const bytes = await buildAutomationSummaryPdf({ jsPDF, fontBase64, logoDataUri: await loadLogoDataUri(), ...input })
    return [{ filename, content: bytesToBase64(bytes) }]
  } catch (error) {
    console.error('summary PDF build failed:', error)
    return []
  }
}

function sbHeaders(prefer?: string): Record<string, string> {
  const h: Record<string, string> = {
    apikey: SR_KEY,
    Authorization: `Bearer ${SR_KEY}`,
    'Content-Type': 'application/json',
  }
  if (prefer) h['Prefer'] = prefer
  return h
}

async function sbGet(table: string, select = '*'): Promise<any[]> {
  const res = await fetch(`${SB_URL}/rest/v1/${table}?select=${encodeURIComponent(select)}&limit=10000`, { headers: sbHeaders() })
  if (!res.ok) throw new Error(`sbGet ${table} failed: ${res.status} ${await res.text()}`)
  return await res.json()
}

async function sbGetFiltered(table: string, filter: string, select = '*'): Promise<any[]> {
  const res = await fetch(`${SB_URL}/rest/v1/${table}?select=${encodeURIComponent(select)}&${filter}&limit=10000`, { headers: sbHeaders() })
  if (!res.ok) throw new Error(`sbGet ${table} failed: ${res.status} ${await res.text()}`)
  return await res.json()
}

async function sbRpc(name: string, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: sbHeaders(), body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`sbRpc ${name} failed: ${res.status}`)
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

async function sbPatch(table: string, filter: string, body: any) {
  const res = await fetch(`${SB_URL}/rest/v1/${table}?${filter}`, { method: 'PATCH', headers: sbHeaders('return=minimal'), body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`sbPatch ${table} failed: ${res.status} ${await res.text()}`)
}

async function sbInsert(table: string, body: any, mergeDuplicates = false) {
  const prefer = mergeDuplicates ? 'return=minimal,resolution=merge-duplicates' : 'return=minimal'
  const res = await fetch(`${SB_URL}/rest/v1/${table}`, { method: 'POST', headers: sbHeaders(prefer), body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`sbInsert ${table} failed: ${res.status} ${await res.text()}`)
}

// ============ قوالب الإيميل (هوية زام) ============
function emailShell(titleAr: string, bodyHtml: string, accentColor = '#33210d') {
  return `
  <div dir="rtl" style="font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:#f6f3f2;padding:32px 16px;">
    <table role="presentation" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e4e2e1;box-shadow:0 2px 8px rgba(75,54,33,0.08);width:100%;">
      <tr><td style="background:${accentColor};padding:28px 32px;text-align:center;">
        <div style="color:#ffffff;font-size:22px;font-weight:700;letter-spacing:0.5px;">☕ ZAM Operations</div>
        <div style="color:#e1c1a4;font-size:13px;margin-top:4px;">${titleAr}</div>
      </td></tr>
      <tr><td style="padding:32px;color:#1b1c1c;font-size:14px;line-height:1.8;">${bodyHtml}</td></tr>
      <tr><td style="background:#f6f3f2;padding:16px 32px;text-align:center;font-size:11px;color:#80756c;border-top:1px solid #e4e2e1;">
        رسالة تلقائية من نظام زام لإدارة العمليات &mdash; لا ترد على هذا البريد
      </td></tr>
    </table>
  </div>`
}

function sectionTitle(text: string) {
  return `<div style="font-size:15px;font-weight:700;color:#33210d;margin:20px 0 10px;border-bottom:2px solid #e1c1a4;padding-bottom:6px;">${text}</div>`
}

function listBlock(items: string[]) {
  if (!items.length) return '<div style="color:#80756c;font-size:13px;">لا يوجد</div>'
  return `<ul style="margin:0;padding-right:20px;color:#1b1c1c;">${items.map(i => `<li style="margin-bottom:6px;">${i}</li>`).join('')}</ul>`
}

function formatRiyal(value: any): string {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return 'غير متوفر'
  const amount = Number(value)
  if (!Number.isFinite(amount)) return 'غير متوفر'
  return `${amount.toLocaleString('ar-SA', { maximumFractionDigits: 2 })}\u00a0ر.س`
}

function escapeEmailTextWithIsolatedRatios(value: any): string {
  return escapeHtml(value).replace(/(\d+\s*\/\s*\d+)/g, '<bdi dir="ltr" style="unicode-bidi:isolate;white-space:nowrap;">$1</bdi>')
}

function emailKpiCell(label: string, value: string | number, detail = '', color = '#33210d') {
  const valueText = String(value)
  const currencyStyle = /(?:\u00a0|\s)ر\.س$/.test(valueText) ? 'font-size:15px;white-space:nowrap;' : ''
  return `<td width="50%" style="padding:5px;vertical-align:top;">
    <table role="presentation" width="100%" style="border:1px solid #e4e2e1;border-radius:12px;background:#fbf9f8;">
      <tr><td style="padding:14px 12px;text-align:center;">
        <div style="font-size:20px;font-weight:700;color:${color};${currencyStyle}">${escapeEmailTextWithIsolatedRatios(value)}</div>
        <div style="font-size:12px;font-weight:700;color:#4e453d;margin-top:3px;">${escapeHtml(label)}</div>
        ${detail ? `<div style="font-size:11px;color:#80756c;margin-top:4px;">${escapeEmailTextWithIsolatedRatios(detail)}</div>` : ''}
      </td></tr>
    </table>
  </td>`
}

function emailKpiGrid(cells: string[]) {
  const rows: string[] = []
  for (let index = 0; index < cells.length; index += 2) {
    const pair = cells.slice(index, index + 2)
    if (pair.length === 1) pair.push('<td width="50%" style="padding:5px;"></td>')
    rows.push(`<tr>${pair.join('')}</tr>`)
  }
  return `<table role="presentation" width="100%" style="border-collapse:collapse;margin:8px 0 14px;">${rows.join('')}</table>`
}

function alertBanner(title: string, detail: string) {
  return `<table role="presentation" width="100%" style="margin:0 0 12px;border:1px solid #f0c9c4;border-right:4px solid #ba1a1a;border-radius:12px;background:#fff6f4;">
    <tr><td style="padding:14px 16px;">
      <div style="font-size:15px;font-weight:700;color:#7d1712;">${escapeHtml(title)}</div>
      <div style="font-size:13px;color:#4e453d;margin-top:4px;">${escapeHtml(detail)}</div>
    </td></tr>
  </table>`
}

function alertTaskCard(title: string, metadata: string, note = '') {
  return `<table role="presentation" width="100%" style="margin:0 0 8px;border:1px solid #e4e2e1;border-radius:10px;background:#ffffff;">
    <tr><td style="padding:12px 14px;">
      <div style="font-size:14px;font-weight:700;color:#33210d;">${escapeHtml(title)}</div>
      <div style="font-size:12px;color:#6a5d52;margin-top:3px;">${escapeHtml(metadata)}</div>
      ${note ? `<div style="font-size:12px;color:#4e453d;margin-top:7px;">${escapeHtml(note)}</div>` : ''}
    </td></tr>
  </table>`
}

function branchPerformanceCard(branch: any, stats: any, wasteCount: number, issueCount: number, supervisors: Record<string, string> = {}) {
  const shiftNames: Record<string, string> = { Morning: 'الصباحية', Evening: 'المسائية' }
  const shiftTitles: Record<string, string> = {
    Morning: 'ملخص الوردية الصباحية',
    Evening: 'ملخص الوردية المسائية',
  }
  const shiftTypes = ['Morning', 'Evening']
  const reportsByShift = new Map<string, any>(stats.reportShifts.map((row: any) => [row.shiftType, row]))
  const checklistsByShift = new Map<string, any>(stats.checklistByShift.map((row: any) => [row.shiftType, row]))
  const submittedShifts = stats.reportShifts.filter((row: any) => row.submitted).length
  const reportStatus = !stats.expectedShifts
    ? 'لا توجد ورديات ضمن النطاق'
    : (submittedShifts === stats.expectedShifts
      ? 'تم تسليم التقارير'
      : (submittedShifts > 0 ? `تم تسليم ${submittedShifts} من ${stats.expectedShifts}` : 'لم يتم تسليم التقرير'))
  const statusColor = !stats.expectedShifts ? '#6a5d52' : (submittedShifts === stats.expectedShifts ? '#257443' : '#a2241b')
  const shiftSections = shiftTypes.map((shiftType) => {
    const report = reportsByShift.get(shiftType)
    const checklist = checklistsByShift.get(shiftType)
    const submitted = Boolean(report?.submitted)
    const salesValue = submitted && report.salesReportCount ? formatRiyal(report.sales) : 'غير متوفر'
    const salesDetail = !submitted
      ? 'لا توجد تقارير مستلمة'
      : (report.salesReportCount ? 'من تقرير الوردية المستلم' : 'لا توجد أرقام مبيعات في التقرير')
    const taskValue = checklist?.total ? `${checklist.done} / ${checklist.total}` : 'لا توجد مهام'
    const pendingValue = checklist?.total ? String(checklist.total - checklist.done) : '—'
    const duplicateDetail = report?.duplicateReportCount
      ? `استُبعد ${report.duplicateReportCount} تقرير مكرر؛ اعتُمد الأحدث`
      : (submitted ? 'حالة التقرير المسلّم' : 'بانتظار التقرير')
    return `${sectionTitle(`${shiftTitles[shiftType] || `ملخص الوردية ${shiftNames[shiftType] || shiftType}`} · المشرف: ${supervisors[shiftType] || 'بدون مشرف مسجل'}`)}${emailKpiGrid([
      emailKpiCell('حالة تسليم التقرير', submitted ? 'تم الاستلام' : 'لم يتم', duplicateDetail, submitted ? '#257443' : '#a2241b'),
      emailKpiCell('مبيعات الوردية', salesValue, salesDetail, '#257443'),
      emailKpiCell('منفذ / إجمالي المهام', taskValue, checklist?.total ? 'مهام هذه الوردية' : 'لا توجد مهام مجدولة', '#33210d'),
      emailKpiCell('مهام متبقية', pendingValue, checklist?.total ? 'في هذه الوردية' : 'لا ينطبق', '#a2241b'),
    ])}`
  }).join('')
  const deliveryValue = stats.expectedShifts ? `${submittedShifts} / ${stats.expectedShifts}` : 'لا توجد ورديات'
  const deliveryDetail = stats.expectedShifts
    ? (submittedShifts === stats.expectedShifts ? 'تم تسليم تقريري الصباح والمساء' : 'حالة التسليم للورديتين')
    : 'لا توجد ورديات ضمن النطاق'
  const duplicateDetail = stats.duplicateReportCount
    ? `استُبعد ${stats.duplicateReportCount} تقرير مكرر؛ اعتُمد الأحدث إنشاءً`
    : 'لا توجد تقارير مكررة'
  const salesValue = stats.salesReportCount ? formatRiyal(stats.sales) : 'غير متوفر'
  const salesDetail = stats.salesReportCount
    ? `مبيعات مسجلة في ${stats.salesReportCount} من ${stats.deliveredReportCount} تقرير مستلم`
    : (stats.deliveredReportCount ? 'لا توجد أرقام مبيعات في التقارير المستلمة' : 'لا توجد تقارير مستلمة')
  const checklistValue = stats.checklist.total ? `${stats.checklist.done} / ${stats.checklist.total}` : 'لا توجد مهام'
  const checklistDetail = stats.checklist.total ? 'مجموع مهام الورديتين' : 'لا توجد مهام مجدولة'
  const pendingValue = stats.checklist.total ? String(stats.checklist.pending) : '—'
  const reportEvidence = stats.deliveredReportCount > 0 ? 'من التقارير المستلمة' : 'لا توجد تقارير مستلمة'
  const wasteValue = stats.deliveredReportCount > 0 ? String(wasteCount) : 'غير متاح'
  const issueValue = stats.deliveredReportCount > 0 ? String(issueCount) : 'غير متاح'
  const overallSection = `${sectionTitle('ملخص إنجاز الفرع بالكامل')}${emailKpiGrid([
    emailKpiCell('تقارير الورديات المسلّمة', deliveryValue, `${deliveryDetail} · ${duplicateDetail}`, stats.expectedShifts && submittedShifts === stats.expectedShifts ? '#257443' : '#a2241b'),
    emailKpiCell('إجمالي المبيعات', salesValue, salesDetail, '#257443'),
    emailKpiCell('منفذ / إجمالي المهام', checklistValue, checklistDetail, '#33210d'),
    emailKpiCell('مهام متبقية', pendingValue, stats.checklist.total ? 'في الفرع بالكامل' : 'لا ينطبق', '#a2241b'),
    emailKpiCell('سجلات الهدر', wasteValue, reportEvidence, '#a2241b'),
    emailKpiCell('مشاكل الورديات', issueValue, reportEvidence, '#a2241b'),
  ])}`

  return `<table role="presentation" width="100%" style="margin:0 0 12px;border:1px solid #ded8d3;border-radius:14px;background:#ffffff;border-collapse:separate;">
    <tr><td style="padding:14px 16px;background:#f8f3ef;border-bottom:1px solid #e4e2e1;">
      <table role="presentation" width="100%"><tr>
        <td style="font-size:16px;font-weight:700;color:#33210d;">${escapeHtml(branch.name || 'فرع')}</td>
        <td align="left" style="font-size:12px;font-weight:700;color:${statusColor};">${escapeHtml(reportStatus)}</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:12px 12px 4px;">
      ${shiftSections}
      ${overallSection}
    </td></tr>
  </table>`
}

// الإرسال عبر Resend من دومين زام + تسجيل كل محاولة في email_logs
async function sendEmail(resendKey: string, to: string[], subject: string, html: string, idempotencyKey?: string, attachments: any[] = []) {
  if (!to.length) return false
  const from = Deno.env.get('RESEND_FROM') || 'ZAM Operations <operations@zam.sa>'
  const recipients = to.join(',')
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json',
    }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers,
      body: JSON.stringify({ from, to, subject, html, ...(attachments.length ? { attachments } : {}) }),
    })
    const ok = res.ok
    let errorMsg: string | null = null
    if (!ok) {
      errorMsg = `Resend ${res.status}: ${await res.text()}`
      console.error('Resend error:', errorMsg)
    }
    try {
      await sbInsert('email_logs', {
        recipient_email: recipients,
        subject,
        body_html: html,
        status: ok ? 'Sent' : 'Failed',
        error_message: errorMsg,
      })
    } catch (logError) { console.error('email_logs write failed:', logError) }
    return ok
  } catch (e) {
    console.error('Resend error:', e)
    try {
      await sbInsert('email_logs', {
        recipient_email: recipients,
        subject,
        body_html: html,
        status: 'Failed',
        error_message: String(e),
      })
    } catch (logError) { console.error('email_logs write failed:', logError) }
    return false
  }
}

Deno.serve(async (req: Request) => {
  const authorized = await authorizeAutomationRequest(req, async candidate => {
    try {
      return (await sbRpc('verify_zam_automation_cron_secret', { p_candidate: candidate })) === true
    } catch {
      return false
    }
  })
  if (!authorized) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const resendKey = Deno.env.get('RESEND_API_KEY')
    const now = riyadhClockDate(new Date())
    const today = now.toISOString().split('T')[0]
    const yesterdayDate = new Date(`${today}T00:00:00.000Z`)
    yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1)
    const yesterday = yesterdayDate.toISOString().split('T')[0]

    if (!resendKey || !SB_URL || !SR_KEY) {
      return new Response(JSON.stringify({ error: 'automation_configuration_missing' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
    }

    const [schedules, allProfiles, taskCategoryRows, allTemplates, branches] = await Promise.all([
      sbGetFiltered('automation_schedules', 'is_active=eq.true', 'id,report_type,branch_id,shift_type,send_time,is_active,last_run_date'),
      sbGetFiltered('profiles', 'status=eq.active', 'id,full_name,email,role,branch_id,shift_type,status,receives_branch_reports'),
      sbGet('employee_task_categories', 'profile_id,category'),
      sbGet('checklist_templates', 'id,task_title,category,shift_type,instructions,branch_id,target_time,frequency,day_of_week,days_of_week,day_of_month,task_type,is_active,checklist_template_branches(branch_id)'),
      sbGet('branches', 'id,name,lifecycle_status'),
    ])
    const staffProfiles = allProfiles.filter((p: any) => p.email)
    const supervisorName = (branchId: string, shift: string) => {
      const match = allProfiles.find((p: any) => p.role === 'Supervisor' && p.branch_id === branchId
        && (p.shift_type === shift || p.shift_type === 'Both' || !p.shift_type))
      return match?.full_name || 'بدون مشرف مسجل'
    }
    const branchById = new Map(branches.map((branch: any) => [branch.id, branch]))
    const isBranchActive = (branchId: string | null) => isBranchOperational(branchById.get(branchId), today)

    const categoriesByProfile: Record<string, string[]> = {}
    for (const row of taskCategoryRows) {
      categoriesByProfile[row.profile_id] = categoriesByProfile[row.profile_id] || []
      categoriesByProfile[row.profile_id].push(row.category)
    }

    const recipientCache = new Map<string, Promise<string[]>>()
    async function resolveRecipients(sch: any): Promise<string[]> {
      const allowedTypes = new Set(['checklist_summary', 'manager_reports_summary', 'missed_report_alert'])
      if (!allowedTypes.has(sch.report_type)) return []
      const cacheKey = `${sch.report_type}|${sch.branch_id || ''}`
      if (!recipientCache.has(cacheKey)) {
        recipientCache.set(cacheKey, sbRpc('get_scheduled_automation_email_recipients', {
          p_report_type: sch.report_type,
          p_branch_id: sch.branch_id || null,
        }).then((rows: any) => {
          if (!Array.isArray(rows)) return []
          return [...new Set(rows.map((row: any) => String(row?.email || '').trim()).filter(Boolean))]
        }))
      }
      return await recipientCache.get(cacheKey)!
    }

    const ROLE_CATEGORY: Record<string, string> = { Barista: 'البار', Waiter: 'الصالة', Kitchen: 'المطبخ' }
    function employeeCategories(emp: any): string[] {
      if (categoriesByProfile[emp.id]?.length) return categoriesByProfile[emp.id]
      return ROLE_CATEGORY[emp.role] ? [ROLE_CATEGORY[emp.role]] : []
    }
    function taskFitsEmployee(t: any, emp: any): boolean {
      if (!t || t.is_active === false || t.active === false || t.task_type === 'inventory_request' || t.task_type === 'inventory_count' || t.frequency === 'hourly') return false
      if (!employeeCategories(emp).includes(t.category)) return false
      if (!isBranchActive(emp.branch_id) || !templateAppliesToBranch(t, emp.branch_id)) return false
      if (emp.shift_type && emp.shift_type !== 'Both' && t.shift_type !== 'Both' && t.shift_type !== emp.shift_type) return false
      return true
    }
    function isDueOnDate(t: any, date: string): boolean {
      return isScheduledChecklistTask(t, new Date(`${date}T12:00:00.000Z`))
    }

    const needsPreviousDateData = needsPreviousDateDataForSchedules(schedules, now, today, NO_EARLY_SCHEDULE_TYPES)
      || schedules.some((schedule: any) => isPostMidnightTimeMatch(
      schedule.send_time,
      now,
      NO_EARLY_SCHEDULE_TYPES.has(schedule.report_type) ? SCHEDULED_AUTOMATION_GRACE_MINUTES : 7,
    ))
      || allTemplates.some((template: any) => template.target_time && isPostMidnightTimeMatch(template.target_time, now))
    const occurrenceDateFilter = needsPreviousDateData ? `in.(${yesterday},${today})` : `eq.${today}`
    const logsForScheduledWork = await sbGetFiltered('checklist_logs', `execution_date=${occurrenceDateFilter}`, 'template_id,branch_id,execution_date,status,shift_type,executed_by')
    const operationalBranches = branches.filter((branch: any) => isBranchOperational(branch, today))
    const operationalBranchIds = new Set(operationalBranches.map((branch: any) => branch.id))

    let ranCount = 0

    // ============ تذكير لحظي عند وقت المهمة (target_time) ============
    {
      const dueTemplates = allTemplates.filter((t: any) => {
        if (!t.target_time || !timeMatches(t.target_time, now)) return false
        const reminderDate = scheduledDateForTime(t.target_time, now, today)
        return isDueOnDate(t, reminderDate)
      })
      if (dueTemplates.length) {
        const reminderDates = [...new Set(dueTemplates.map((t: any) => scheduledDateForTime(t.target_time, now, today)))]
        const reminderDateFilter = reminderDates.length > 1 ? `in.(${reminderDates.join(',')})` : `eq.${reminderDates[0]}`
        const alreadySent = await sbGetFiltered('task_reminder_logs', `log_date=${reminderDateFilter}`, 'template_id,log_date')
        const sentIds = new Set(alreadySent.map((r: any) => r.template_id))
        const staff = staffProfiles.filter((p: any) => ['Barista', 'Waiter', 'Kitchen'].includes(p.role) && isBranchActive(p.branch_id))

        for (const t of dueTemplates) {
          if (sentIds.has(t.id)) continue
          const reminderDate = scheduledDateForTime(t.target_time, now, today)
          const targets = staff.filter((emp: any) => taskFitsEmployee(t, emp) && buildPendingEmployeeTasks(
            [t], logsForScheduledWork, emp, { branchId: emp.branch_id, date: reminderDate, categories: employeeCategories(emp) }
          ).length > 0)
          let reminderOk = true
          if (targets.length) {
            const body = alertBanner('حان موعد تنفيذ المهمة', `موعد التنفيذ ${String(t.target_time).slice(0, 5)} · أُرسل التذكير إلى ${targets.length} موظف مؤهل.`) +
              alertTaskCard(t.task_title, 'مهمة مجدولة ضمن التشيك ليست', t.instructions || '')
            reminderOk = await sendEmail(resendKey, targets.map((e: any) => e.email), `⏰ حان وقت مهمة: ${t.task_title}`, emailShell('تذكير بوقت المهمة', body, '#ba1a1a'))
          }
          if (reminderOk) await sbInsert('task_reminder_logs', { template_id: t.id, log_date: reminderDate }, true)
        }
      }
    }

    const reportsForScheduledWork = (await sbGetFiltered('daily_reports', `report_date=${occurrenceDateFilter}`, 'id,branch_id,report_date,shift_type,total_sales,orders_count,team_status,created_at'))
      .filter((report: any) => operationalBranchIds.has(report.branch_id))

    // Inventory is a direct link, not a checkbox: summaries read the actual
    // inventory_requests for the summary work day (05:30 Riyadh until 02:30
    // after midnight). Loaded lazily, once, only when a summary is due.
    let inventoryRequestsPromise: Promise<any[]> | null = null
    function loadInventoryRequests(): Promise<any[]> {
      if (!inventoryRequestsPromise) {
        const windowStart = inventoryWorkDayWindow(yesterday)?.start
        const windowEnd = inventoryWorkDayWindow(today)?.end
        inventoryRequestsPromise = sbGetFiltered(
          'inventory_requests',
          `created_at=gte.${windowStart}&created_at=lt.${windowEnd}`,
          'id,branch_id,shift_type,created_at',
        ).then((rows: any[]) => rows.filter((row: any) => operationalBranchIds.has(row.branch_id)))
      }
      return inventoryRequestsPromise
    }
    async function inventoryRowsForBranches(scopeBranches: any[], scheduleDate: string): Promise<string[][]> {
      const requests = await loadInventoryRequests()
      return scopeBranches.map((branch: any) => [
        branch.name,
        inventorySummaryLine(requests, { branchId: branch.id, date: scheduleDate }),
      ])
    }

    for (const sch of schedules) {
      if (sch.branch_id && !isBranchActive(sch.branch_id)) continue
      const noEarlySend = NO_EARLY_SCHEDULE_TYPES.has(sch.report_type)
      if (noEarlySend ? !isScheduledTimeDue(sch.send_time, now) : !timeMatches(sch.send_time, now)) continue
      const scheduleDate = occurrenceDateForSchedule(sch, now, today)
      if (sch.last_run_date === scheduleDate) continue
      if (sch.report_type === 'missed_report_alert' && !shouldRunMissedReportSchedule(schedules, sch, now, today, scheduleDate)) continue
      const reportsOnScheduleDate = reportsForScheduledWork.filter((report: any) => report.report_date === scheduleDate)
      let scheduleOk = true

      // ============ ملخص تشيك ليست بالفئات ============
      if (sch.report_type === 'checklist_summary') {
        const scopeBranches = sch.branch_id ? operationalBranches.filter((b: any) => b.id === sch.branch_id) : operationalBranches
        const shifts = sch.shift_type === 'Morning' || sch.shift_type === 'Evening' ? [sch.shift_type] : ['Morning', 'Evening']
        const shiftNames: Record<string, string> = { Morning: 'الوردية الصباحية', Evening: 'الوردية المسائية' }
        const percent = (done: number, total: number) => total ? `${Math.round(done * 100 / total)}%` : '—'
        const branchRows: any[] = []
        const categoryTotals = new Map<string, { shift: string, category: string, done: number, total: number }>()
        const branchShiftRows: string[][] = []
        let grandDone = 0
        let grandTotal = 0
        for (const b of scopeBranches) {
          let branchDone = 0
          let branchTotal = 0
          for (const shift of shifts) {
            const summary = buildChecklistShiftSummary(allTemplates, logsForScheduledWork, { branchId: b.id, shiftType: shift, date: scheduleDate })
            const done = summary.reduce((sum: number, row: any) => sum + row.done, 0)
            const total = summary.reduce((sum: number, row: any) => sum + row.total, 0)
            branchDone += done
            branchTotal += total
            for (const row of summary) {
              const key = `${shift}|${row.category}`
              const entry = categoryTotals.get(key) || { shift: shiftNames[shift], category: row.category, done: 0, total: 0 }
              entry.done += row.done
              entry.total += row.total
              categoryTotals.set(key, entry)
            }
            branchShiftRows.push([b.name, shiftNames[shift], supervisorName(b.id, shift), `${done} / ${total}`, percent(done, total)])
          }
          grandDone += branchDone
          grandTotal += branchTotal
          branchRows.push({ branch: b, done: branchDone, total: branchTotal })
        }
        const categoryRows = [...categoryTotals.values()].map((row: any) =>
          ['كل الفروع', row.shift, row.category, `${row.done} / ${row.total}`, percent(row.done, row.total)])
        const overallPercent = percent(grandDone, grandTotal)
        const branchRanking = branchRows
          .map((row: any) => ({ label: row.branch.name, percent: row.total ? Math.round(row.done * 100 / row.total) : 0, detail: `${row.done} / ${row.total}` }))
          .sort((a: any, b: any) => b.percent - a.percent)
        let body = sectionTitle(`ملخص تنفيذ التشيك ليست - ${scheduleDate}`)
        body += emailKpiGrid([
          emailKpiCell('نسبة التنفيذ العامة', overallPercent, `${grandDone} من ${grandTotal} مهمة`, grandTotal && grandDone === grandTotal ? '#257443' : '#a2241b'),
          emailKpiCell('غير منفذة (عدد فقط)', grandTotal - grandDone, 'في كل الفروع ضمن النطاق', '#a2241b'),
          emailKpiCell('الفروع ضمن النطاق', scopeBranches.length, shifts.map((shift: string) => shiftNames[shift]).join(' + ')),
          emailKpiCell('التاريخ', scheduleDate, 'بتوقيت الرياض'),
        ])
        body += sectionTitle('تنفيذ كل فرع ووردية')
        body += listBlock(branchShiftRows.map((row: string[]) =>
          `${escapeHtml(row[0])} · ${escapeHtml(row[1])} · المشرف: ${escapeHtml(row[2])}: <b>${escapeHtml(row[4])}</b> (${escapeHtml(row[3])})`))
        body += sectionTitle('التنفيذ بالفئات')
        body += listBlock(categoryRows.map((row: string[]) =>
          `${escapeHtml(row[0])} · ${escapeHtml(row[1])} · ${escapeHtml(row[2])}: <b>${escapeHtml(row[4])}</b> (${escapeHtml(row[3])})`))
        const inventoryRows = await inventoryRowsForBranches(scopeBranches, scheduleDate)
        body += sectionTitle('عمليات الجرد')
        body += listBlock(inventoryRows.map((row: string[]) =>
          `${escapeHtml(row[0])} · ${escapeHtml(row[1])}`))
        body += sectionTitle('أعلى الفروع التزاماً')
        body += branchRanking.map((bar: any, index: number) => {
          const color = bar.percent >= 80 ? '#14532d' : bar.percent >= 50 ? '#c98a1b' : '#ba1a1a'
          return `<div style="margin:0 0 10px;"><div style="font-size:13px;margin-bottom:4px;">${index + 1}. ${escapeHtml(bar.label)} · <b>${bar.percent}%</b> <span style="color:#6a5d52;">(${escapeHtml(bar.detail)})</span></div><div style="height:12px;border-radius:99px;background:#e2eae4;overflow:hidden;"><div style="height:100%;width:${bar.percent}%;border-radius:99px;background:${color};"></div></div></div>`
        }).join('')
        body += '<p style="margin:14px 0 0;color:#6a5d52;font-size:12px;">ملخص تنفيذ فقط، والداشبورد الكامل في ملف PDF المرفق.</p>'
        const attachments = await summaryPdfAttachment(`zam-checklist-summary-${scheduleDate}.pdf`, {
          title: 'ملخص تنفيذ التشيك ليست',
          subtitle: `${scheduleDate} · ${shifts.map((shift: string) => shiftNames[shift]).join(' + ')}`,
          kpis: [
            { label: 'نسبة التنفيذ العامة', value: overallPercent, detail: `${grandDone} من ${grandTotal} مهمة`, alert: grandTotal > 0 && grandDone < grandTotal },
            { label: 'غير منفذة (عدد فقط)', value: String(grandTotal - grandDone), detail: 'في كل الفروع ضمن النطاق', alert: grandTotal - grandDone > 0 },
            { label: 'الفروع ضمن النطاق', value: String(scopeBranches.length), detail: shifts.map((shift: string) => shiftNames[shift]).join(' + ') },
          ],
          tables: [
            {
              title: 'تنفيذ كل فرع ووردية',
              columns: [
                { title: 'الفرع', weight: 1.5 },
                { title: 'الوردية', weight: 1.1 },
                { title: 'المشرف المسؤول', weight: 1.4 },
                { title: 'المنفذ / الإجمالي', weight: 1.1, align: 'center' },
                { title: 'النسبة', weight: 0.7, align: 'center' },
              ],
              rows: branchShiftRows,
              emptyMessage: 'لا توجد فروع ضمن النطاق.',
            },
            {
              title: 'التنفيذ بالفئات',
              columns: [
                { title: 'الفرع', weight: 1.4 },
                { title: 'الوردية', weight: 1.1 },
                { title: 'الفئة', weight: 1.2 },
                { title: 'المنفذ / الإجمالي', weight: 1.1, align: 'center' },
                { title: 'النسبة', weight: 0.7, align: 'center' },
              ],
              rows: categoryRows,
              emptyMessage: 'لا توجد مهام مجدولة.',
            },
            {
              title: 'عمليات الجرد',
              columns: [
                { title: 'الفرع', weight: 1.4 },
                { title: 'الجرد', weight: 2 },
              ],
              rows: inventoryRows,
              emptyMessage: 'لا توجد فروع ضمن النطاق.',
            },
          ],
          charts: [{ title: 'أعلى الفروع التزاماً', bars: branchRanking, emptyMessage: 'لا توجد فروع ضمن النطاق.' }],
        })
        scheduleOk = await sendEmail(resendKey, await resolveRecipients(sch), `ملخص تشيك ليست ${overallPercent} - ${scheduleDate}`, emailShell('ملخص تنفيذ التشيك ليست', body), undefined, attachments)
      }

      // ============ ملخص أداء التقارير ============
      if (sch.report_type === 'manager_reports_summary') {
        const scopeBranches = sch.branch_id ? operationalBranches.filter((b: any) => b.id === sch.branch_id) : operationalBranches
        // This single email always contains both shift summaries plus whole-branch achievement.
        const shifts = ['Morning', 'Evening']
        const scopeBranchIds = new Set(scopeBranches.map((branch: any) => branch.id))
        const rawScopeReports = reportsOnScheduleDate.filter((report: any) => scopeBranchIds.has(report.branch_id) && shifts.includes(report.shift_type))
        const canonicalScopeReports = dedupeDailyReports(rawScopeReports)
        const scopeReports = canonicalScopeReports.map((row: any) => row.report)
        const duplicateReportCount = canonicalScopeReports.reduce((sum: number, row: any) => sum + row.duplicateCount, 0)
        const reportIds = [...new Set(scopeReports.map((r: any) => r.id))]
        const waste = reportIds.length ? await sbGetFiltered('waste_logs', `report_id=in.(${reportIds.join(',')})`, 'id,report_id') : []
        const issues = reportIds.length ? await sbGetFiltered('shift_issues', `report_id=in.(${reportIds.join(',')})`, 'id,report_id') : []
        const reportBranchById = new Map(scopeReports.map((report: any) => [report.id, report.branch_id]))
        const countByBranch = (rows: any[]) => rows.reduce((counts: Map<string, number>, row: any) => {
          const branchId = reportBranchById.get(row.report_id)
          if (branchId) counts.set(branchId, (counts.get(branchId) || 0) + 1)
          return counts
        }, new Map<string, number>())
        const wasteByBranch = countByBranch(waste)
        const issuesByBranch = countByBranch(issues)
        const branchPerformance = scopeBranches.map((branch: any) => ({
          branch,
          stats: buildBranchPerformanceKpis(allTemplates, logsForScheduledWork, reportsOnScheduleDate, {
            branchId: branch.id, shiftTypes: shifts, date: scheduleDate,
          }),
        }))
        const deliveredShiftCount = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.deliveredShifts, 0)
        const expectedShiftCount = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.expectedShifts, 0)
        const submittedReportCount = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.deliveredReportCount, 0)
        const salesReportCount = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.salesReportCount, 0)
        const totalSales = branchPerformance.reduce((sum: number, row: any) => sum + (row.stats.sales ?? 0), 0)
        const totalTaskCount = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.checklist.total, 0)
        const totalTaskDone = branchPerformance.reduce((sum: number, row: any) => sum + row.stats.checklist.done, 0)
        const totalWaste = submittedReportCount ? String(waste.length) : 'غير متاح'
        const totalIssues = submittedReportCount ? String(issues.length) : 'غير متاح'
        const deliveryValue = expectedShiftCount ? `${deliveredShiftCount} / ${expectedShiftCount}` : 'لا توجد فروع نشطة'
        const deliveryStatusDetail = expectedShiftCount
          ? (deliveredShiftCount === expectedShiftCount ? 'تم تسليم تقارير كل الورديات المحددة' : (deliveredShiftCount ? 'تم التسليم جزئيًا' : 'لم يتم تسليم أي تقرير'))
          : 'لا توجد ورديات ضمن النطاق'
        const duplicateReportDetail = duplicateReportCount
          ? ` · استُبعد ${duplicateReportCount} تقرير مكرر؛ اعتُمد الأحدث إنشاءً، وعند التعادل الأقل معرّفًا`
          : ''
        const deliveryDetail = `${deliveryStatusDetail}${duplicateReportDetail}`
        const salesDetail = salesReportCount
          ? `مبيعات مسجلة في ${salesReportCount} من ${submittedReportCount} تقرير مستلم`
          : (submittedReportCount ? 'لا توجد أرقام مبيعات في التقارير المستلمة' : 'لا توجد تقارير مستلمة')
        let body = sectionTitle(`ملخص أداء الفروع - ${scheduleDate}`)
        body += `<p style="margin:0 0 8px;color:#6a5d52;font-size:12px;">الفروع النشطة فقط · ${escapeHtml(scheduleDate)}</p>`
        body += emailKpiGrid([
          emailKpiCell('الفروع النشطة', scopeBranches.length, 'ضمن نطاق هذا الملخص'),
          emailKpiCell('تقارير الورديات المسلّمة', deliveryValue, deliveryDetail, expectedShiftCount === 0 ? '#6a5d52' : (deliveredShiftCount === expectedShiftCount ? '#257443' : '#a2241b')),
          emailKpiCell('إجمالي المبيعات', salesReportCount ? formatRiyal(totalSales) : 'غير متوفر', salesDetail, '#257443'),
          emailKpiCell('التشيك ليست المنفذة', totalTaskCount ? `${totalTaskDone} / ${totalTaskCount}` : 'لا توجد مهام', totalTaskCount ? `${totalTaskCount - totalTaskDone} مهمة متبقية` : 'لا توجد مهام مجدولة'),
          emailKpiCell('سجلات الهدر', totalWaste, submittedReportCount ? 'من التقارير المستلمة' : 'لا توجد تقارير مستلمة', '#a2241b'),
          emailKpiCell('مشاكل الورديات', totalIssues, submittedReportCount ? 'من التقارير المستلمة' : 'لا توجد تقارير مستلمة', '#a2241b'),
        ])
        body += sectionTitle('مؤشرات كل فرع')
        body += branchPerformance.map((row: any) => branchPerformanceCard(
          row.branch, row.stats, wasteByBranch.get(row.branch.id) || 0, issuesByBranch.get(row.branch.id) || 0,
          { Morning: supervisorName(row.branch.id, 'Morning'), Evening: supervisorName(row.branch.id, 'Evening') },
        )).join('')
        const inventoryRows = await inventoryRowsForBranches(scopeBranches, scheduleDate)
        body += sectionTitle('عمليات الجرد')
        body += listBlock(inventoryRows.map((row: string[]) =>
          `${escapeHtml(row[0])} · ${escapeHtml(row[1])}`))
        const managerAttachments = await summaryPdfAttachment(`zam-branch-performance-${scheduleDate}.pdf`, {
          title: 'ملخص أداء الفروع وتسليم التقارير',
          subtitle: `${scheduleDate} · الورديتان الصباحية والمسائية`,
          kpis: [
            { label: 'الفروع النشطة', value: String(scopeBranches.length), detail: 'ضمن نطاق هذا الملخص' },
            { label: 'تقارير الورديات المسلّمة', value: deliveryValue, detail: deliveryDetail, alert: expectedShiftCount > 0 && deliveredShiftCount < expectedShiftCount },
            { label: 'إجمالي المبيعات', value: salesReportCount ? formatRiyal(totalSales) : 'غير متوفر', detail: salesDetail },
            { label: 'التشيك ليست المنفذة', value: totalTaskCount ? `${totalTaskDone} / ${totalTaskCount}` : 'لا توجد مهام', detail: totalTaskCount ? `${totalTaskCount - totalTaskDone} مهمة متبقية` : 'لا توجد مهام مجدولة', alert: totalTaskCount > totalTaskDone },
            { label: 'سجلات الهدر', value: totalWaste, detail: submittedReportCount ? 'من التقارير المستلمة' : 'لا توجد تقارير مستلمة' },
            { label: 'مشاكل الورديات', value: totalIssues, detail: submittedReportCount ? 'من التقارير المستلمة' : 'لا توجد تقارير مستلمة' },
          ],
          tables: [{
            title: 'تسليم تقارير كل فرع ووردية',
            columns: [
              { title: 'الفرع', weight: 1.6 },
              { title: 'الصباحية', weight: 1, align: 'center' },
              { title: 'المسائية', weight: 1, align: 'center' },
              { title: 'المهام المنفذة', weight: 1.2, align: 'center' },
              { title: 'المبيعات', weight: 1.2, align: 'center' },
            ],
            rows: branchPerformance.map((row: any) => {
              const byShift = new Map(row.stats.reportShifts.map((item: any) => [item.shiftType, item]))
              return [
                row.branch.name,
                `${byShift.get('Morning')?.submitted ? 'تم الاستلام' : 'لم يتم'} · ${supervisorName(row.branch.id, 'Morning')}`,
                `${byShift.get('Evening')?.submitted ? 'تم الاستلام' : 'لم يتم'} · ${supervisorName(row.branch.id, 'Evening')}`,
                row.stats.checklist.total ? `${row.stats.checklist.done} / ${row.stats.checklist.total}` : 'لا توجد مهام',
                row.stats.salesReportCount ? formatRiyal(row.stats.sales) : 'غير متوفر',
              ]
            }),
            emptyMessage: 'لا توجد فروع ضمن النطاق.',
          }, {
            title: 'عمليات الجرد',
            columns: [
              { title: 'الفرع', weight: 1.4 },
              { title: 'الجرد', weight: 2 },
            ],
            rows: inventoryRows,
            emptyMessage: 'لا توجد فروع ضمن النطاق.',
          }],
        })
        scheduleOk = await sendEmail(resendKey, await resolveRecipients(sch), `ملخص أداء الفروع - ${scheduleDate}`, emailShell('ملخص أداء التقارير', body, '#4b3621'), undefined, managerAttachments)
      }

      // ============ تنبيه تأخر تسليم التقارير ============
      if (sch.report_type === 'missed_report_alert') {
        const scopeBranches = sch.branch_id ? operationalBranches.filter((b: any) => b.id === sch.branch_id) : operationalBranches
        const alertShifts = missedReportShifts(sch, now)
        const shiftNames: Record<string, string> = { Morning: 'الصباحية', Evening: 'المسائية' }
        const reportedKeys = new Set(reportsOnScheduleDate.map((r: any) => `${r.branch_id}|${r.shift_type}`))
        const missing = scopeBranches.flatMap((branch: any) =>
          alertShifts
            .filter((shift: string) => !reportedKeys.has(`${branch.id}|${shift}`))
            .map((shift: string) => ({ branch, shift })))
        if (missing.length) {
          const body = alertBanner('تقارير ورديات لم تصل بعد', `${missing.length} تقرير وردية لم يُستلم بتاريخ ${scheduleDate}.`) +
            missing.map((row: any) => alertTaskCard(
              `${row.branch.name} — الوردية ${shiftNames[row.shift]}`,
              'بانتظار تقرير الوردية',
              'لم يُستلم تقرير هذه الوردية حتى وقت إرسال التنبيه. يرجى تسليمه الآن.',
            )).join('')
          const supervisorEmails = staffProfiles
            .filter((p: any) => p.role === 'Supervisor'
              && missing.some((row: any) => row.branch.id === p.branch_id
                && (p.shift_type === row.shift || p.shift_type === 'Both' || !p.shift_type)))
            .map((p: any) => p.email)
          const recipients = [...new Set([...(await resolveRecipients(sch)), ...supervisorEmails])]
          scheduleOk = await sendEmail(resendKey, recipients, `⚠️ تقارير ورديات لم تصل - ${scheduleDate}`, emailShell('تنبيه تأخر التقارير', body, '#ba1a1a'), missedReportIdempotencyKey(sch, scheduleDate) || undefined)
        }
      }

      // ============ تذكير الموظف بمهامه غير المنفذة (موجّه: فرعه + فئاته + وردية الموظف) ============
      if (sch.report_type === 'employee_task_reminder') {
        const reminderShift = scheduledReminderShift(sch.shift_type, now)
        let staff = staffProfiles.filter((p: any) => ['Barista', 'Waiter', 'Kitchen'].includes(p.role) && isBranchActive(p.branch_id))
        if (sch.branch_id) staff = staff.filter((p: any) => p.branch_id === sch.branch_id)
        staff = staff.filter((p: any) => profileMatchesReminderShift(p.shift_type, sch.shift_type, reminderShift))

        for (const emp of staff) {
          const pending = buildPendingEmployeeTasks(allTemplates, logsForScheduledWork, emp, {
            branchId: emp.branch_id, shiftType: reminderShift, date: scheduleDate, categories: employeeCategories(emp)
          })
          if (!pending.length) continue

          const shiftName: Record<string, string> = { Morning: 'الصباحية', Evening: 'المسائية' }
          const body = `<p style="margin:0 0 12px;">مرحباً <b>${escapeHtml(emp.full_name)}</b>،</p>` +
            alertBanner(`لديك ${pending.length} مهمة غير مكتملة`, `راجع المهام المسندة إلى فرعك ووردية عملك بتاريخ ${scheduleDate}.`) +
            pending.map((row: any) => alertTaskCard(
              row.task.task_title,
              `الوردية ${shiftName[row.shiftType] || row.shiftType}${row.task.target_time ? ` · الموعد ${String(row.task.target_time).slice(0, 5)}` : ''}`,
              row.task.instructions || '',
            )).join('')
          scheduleOk = (await sendEmail(resendKey, [emp.email], `⏰ تذكير: مهام لم تُنفَّذ بعد`, emailShell('تذكير بتنفيذ التشيك ليست', body, '#ba1a1a'))) && scheduleOk
        }
      }

      // ============ تذكير المشرف بمهامه وتقريره ============
      if (sch.report_type === 'supervisor_task_reminder') {
        const reminderShift = scheduledReminderShift(sch.shift_type, now)
        let supervisors = staffProfiles.filter((p: any) => p.role === 'Supervisor' && isBranchActive(p.branch_id))
        if (sch.branch_id) supervisors = supervisors.filter((p: any) => p.branch_id === sch.branch_id)
        supervisors = supervisors.filter((p: any) => profileMatchesReminderShift(p.shift_type, sch.shift_type, reminderShift))

        const reportedBranches = new Set(reportsOnScheduleDate.map((r: any) => `${r.branch_id}|${r.shift_type}`))
        for (const sup of supervisors) {
          const shifts = reminderShift ? [reminderShift] : []
          const supervisorCategories = categoriesByProfile[sup.id]?.length
            ? categoriesByProfile[sup.id]
            : [...new Set(allTemplates.filter((t: any) => templateAppliesToBranch(t, sup.branch_id)).map((t: any) => t.category).filter(Boolean))]
          const pending = reminderShift ? buildPendingBranchShiftTasks(allTemplates, logsForScheduledWork, {
            branchId: sup.branch_id, shiftType: reminderShift, date: scheduleDate, categories: supervisorCategories
          }) : []
          const missingReportShifts = shifts.filter((shift: string) => !reportedBranches.has(`${sup.branch_id}|${shift}`))
          if (!pending.length && !missingReportShifts.length) continue

          let body = `<p>مرحباً <b>${escapeHtml(sup.full_name || '')}</b>،</p>`
          const shiftName: Record<string, string> = { Morning: 'الصباحية', Evening: 'المسائية' }
          if (pending.length) {
            body += alertBanner(`${pending.length} مهمة ما زالت غير مكتملة`, `المهام التالية ضمن نطاق فرعك بتاريخ ${scheduleDate}.`)
            body += pending.map((row: any) => alertTaskCard(
              row.task.task_title,
              `الوردية ${shiftName[row.shiftType] || row.shiftType}${row.task.target_time ? ` · الموعد ${String(row.task.target_time).slice(0, 5)}` : ''}`,
              row.task.instructions || '',
            )).join('')
          }
          if (missingReportShifts.length) {
            body += alertBanner('تقرير الوردية لم يُستلم', 'يرجى التحقق من تسليم التقرير المطلوب.')
            body += missingReportShifts.map((shift: string) => alertTaskCard(
              `تقرير الوردية ${shiftName[shift] || shift}`, 'لم يُسجل تقرير لهذا الفرع والوردية اليوم.',
            )).join('')
          }
          scheduleOk = (await sendEmail(resendKey, [sup.email], `⏰ تذكير مهام وتقرير الشفت`, emailShell('تذكير المشرف', body, '#ba1a1a'))) && scheduleOk
        }
      }

      if (scheduleOk) {
        await sbPatch('automation_schedules', `id=eq.${sch.id}`, { last_run_date: scheduleDate })
        ranCount++
      } else {
        console.error(`Schedule ${sch.id} was not marked complete because at least one email failed or had no recipients.`)
      }
    }

    return new Response(JSON.stringify({ ok: true, ran: ranCount }), { headers: { 'Content-Type': 'application/json' } })
  } catch (err) {
    console.error(err)
    return new Response(JSON.stringify({ error: String(err) }), { status: 500 })
  }
})
