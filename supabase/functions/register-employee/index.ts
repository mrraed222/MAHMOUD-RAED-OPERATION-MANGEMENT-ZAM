import { createClient } from 'jsr:@supabase/supabase-js@2'
import { validateRegistrationPayload } from './validation.mjs'
import { duplicateRegistrationResponse, logSafeCleanupError, persistPendingProfile } from './profile-persistence.mjs'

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

function isMissingPasscodeRpc(error: { code?: string } | null) {
  return error?.code === 'PGRST202' || error?.code === '42883'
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

    // The database RPC calculates the keyed, deterministic fingerprint. Only the
    // temporary legacy branch below reads the old plaintext column before cutover.
    const { data: codeExists, error: passcodeLookupError } = await supabaseAdmin
      .rpc('profiles_passcode_exists', { p_passcode: passcode })
    const legacyProfileSchema = isMissingPasscodeRpc(passcodeLookupError)
    if (passcodeLookupError && !legacyProfileSchema) throw passcodeLookupError

    let duplicatePasscode = codeExists === true
    if (legacyProfileSchema) {
      const { data: existingPasscode, error: legacyPasscodeLookupError } = await supabaseAdmin
        .from('profiles').select('id').eq('passcode', passcode).maybeSingle()
      if (legacyPasscodeLookupError) throw legacyPasscodeLookupError
      duplicatePasscode = Boolean(existingPasscode)
    }
    if (duplicatePasscode) return jsonResponse({ error: 'رمز المرور مستخدم بالفعل، اختر رمزًا مختلفًا.' }, 409)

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

    let newProfile: unknown
    try {
      newProfile = await persistPendingProfile({
        supabaseAdmin,
        authUserId,
        legacyProfileSchema,
        profile: { full_name, employee_number, email, whatsapp_number, passcode, role, branch_id, avatar_url },
        onCleanupError: logSafeCleanupError,
      })
    } catch (profileError) {
      const duplicateResponse = duplicateRegistrationResponse(profileError)
      if (duplicateResponse) {
        return jsonResponse({ error: duplicateResponse.error }, duplicateResponse.status)
      }
      throw profileError
    }

    return jsonResponse({ profile: newProfile })
  } catch {
    // Never log request bodies, passcodes, hashes, or raw database errors.
    console.error('register-employee request failed')
    return jsonResponse({ error: 'حدث خطأ أثناء التسجيل، حاول مرة أخرى.' }, 500)
  }
})
