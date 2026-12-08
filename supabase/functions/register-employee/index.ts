import { createClient } from 'jsr:@supabase/supabase-js@2'
import { validateRegistrationPayload } from './validation.mjs'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'طريقة الطلب غير مدعومة.' }, 405)

  try {
    const rawBody = await req.text()
    if (rawBody.length > 16_384) return jsonResponse({ error: 'بيانات التسجيل أكبر من الحد المسموح.' }, 413)

    let body: unknown
    try {
      body = JSON.parse(rawBody)
    } catch {
      return jsonResponse({ error: 'صيغة بيانات التسجيل غير صالحة.' }, 400)
    }
    const validation = validateRegistrationPayload(body)
    if ('error' in validation) return jsonResponse({ error: validation.error }, 400)
    const { full_name, employee_number, email, whatsapp_number, passcode, role, branch_id, avatar_url } = validation.value

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceRoleKey) throw new Error('Registration service configuration is missing')
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey)

    if (branch_id) {
      const { data: branch, error: branchError } = await supabaseAdmin
        .from('branches').select('id').eq('id', branch_id).maybeSingle()
      if (branchError) throw branchError
      if (!branch) return jsonResponse({ error: 'الفرع المحدد غير موجود.' }, 400)
    }

    const { data: existingPasscode, error: passcodeLookupError } = await supabaseAdmin
      .from('profiles').select('id').eq('passcode', passcode).maybeSingle()
    if (passcodeLookupError) throw passcodeLookupError
    if (existingPasscode) return jsonResponse({ error: 'رمز المرور مستخدم بالفعل، اختر رمزًا مختلفًا.' }, 409)

    const { data: existingEmail, error: emailLookupError } = await supabaseAdmin
      .from('profiles').select('id').eq('email', email).maybeSingle()
    if (emailLookupError) throw emailLookupError
    if (existingEmail) return jsonResponse({ error: 'البريد الإلكتروني مسجل بالفعل.' }, 409)

    const { data: existingNumber, error: numberLookupError } = await supabaseAdmin
      .from('profiles').select('id').eq('employee_number', employee_number).maybeSingle()
    if (numberLookupError) throw numberLookupError
    if (existingNumber) return jsonResponse({ error: 'الرقم الوظيفي مستخدم بالفعل.' }, 409)

    // الحساب لا يصل إلى التطبيق قبل مراجعة الإدارة؛ لا ترسل هذه العملية أي بريد.
    const { data: authResult, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { full_name, role },
    })
    if (authError) {
      console.error('register-employee auth creation failed:', authError.code || 'unknown')
      return jsonResponse({ error: 'تعذر إنشاء الحساب؛ تحقق من بيانات التسجيل أو تواصل مع الإدارة.' }, 409)
    }
    const authUserId = authResult.user?.id
    if (!authUserId) throw new Error('Auth user id was not returned')

    const { data: newProfile, error: insertError } = await supabaseAdmin
      .from('profiles')
      .insert([{
        id: authUserId,
        full_name,
        employee_number,
        email,
        whatsapp_number,
        passcode,
        role,
        branch_id,
        avatar_url,
        status: 'pending',
      }])
      .select('id, full_name, email, role, branch_id, employee_number, status, whatsapp_number, avatar_url, receives_branch_reports, shift_type, created_at')
      .single()

    if (insertError) {
      const { error: cleanupError } = await supabaseAdmin.auth.admin.deleteUser(authUserId)
      if (cleanupError) console.error('register-employee Auth cleanup failed:', cleanupError.code || 'unknown')
      throw insertError
    }

    return jsonResponse({ profile: newProfile })
  } catch {
    console.error('register-employee request failed')
    return jsonResponse({ error: 'حدث خطأ أثناء التسجيل، حاول مرة أخرى.' }, 500)
  }
})
