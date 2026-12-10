import { createClient } from 'jsr:@supabase/supabase-js@2'
import { authenticateWithEmployeePasscode, normalizeEmployeeNumber } from './rate-limit.mjs'
import { verifyTurnstileToken } from './turnstile.mjs'
import { reserveTurnstileTokenOnce } from './turnstile-token-replay.mjs'
import { profileLoginRejection } from './profile-status.mjs'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

type SafeProfile = {
  id: string
  full_name: string
  email: string | null
  role: string | null
  branch_id: string | null
  employee_number: string | null
  status: string | null
  whatsapp_number: string | null
  avatar_url: string | null
  receives_branch_reports: boolean | null
  shift_type: string | null
  passcode_reset_requested: boolean | null
  last_login_at: string | null
  created_at: string | null
  branches: { name: string } | null
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'طريقة الطلب غير مدعومة' }, 405)

  try {
    const body = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ error: 'بيانات الدخول غير صالحة' }, 400)
    }
    const values = body as Record<string, unknown>
    // A fresh Turnstile token is mandatory for every authentication request.
    const turnstile = await verifyTurnstileToken(values.turnstile_token, {
      secretKey: Deno.env.get('TURNSTILE_SECRET_KEY'),
      allowedHostnames: Deno.env.get('TURNSTILE_ALLOWED_HOSTNAMES'),
    })
    if (!turnstile.verified) {
      if (turnstile.status === 503) {
        return jsonResponse({ error: 'تعذر التحقق من الحماية الأمنية. حاول لاحقًا.' }, 503)
      }
      return jsonResponse({ error: 'أكمل التحقق الأمني ثم أعد المحاولة.' }, 403)
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )
    const tokenUse = await reserveTurnstileTokenOnce(
      supabaseAdmin,
      values.turnstile_token,
      Deno.env.get('TURNSTILE_TOKEN_REPLAY_PEPPER'),
    )
    if (!tokenUse.ok) {
      return jsonResponse({ error: 'تعذر التحقق من الحماية الأمنية. حاول لاحقًا.' }, 503)
    }
    if (!tokenUse.accepted) {
      return jsonResponse({ error: 'أكمل التحقق الأمني ثم أعد المحاولة.' }, 403)
    }

    const employeeNumber = normalizeEmployeeNumber(values.employee_number)
    const passcode = values.passcode
    if (!employeeNumber) return jsonResponse({ error: 'أدخل رقمًا وظيفيًا صالحًا' }, 400)
    if (typeof passcode !== 'string') {
      return jsonResponse({ error: 'رقم الموظف أو رمز المرور غير صحيح' }, 401)
    }

    const login = await authenticateWithEmployeePasscode(supabaseAdmin, employeeNumber, passcode)
    if (!login.ok) {
      if (login.status === 400) return jsonResponse({ error: 'أدخل رقمًا وظيفيًا صالحًا' }, 400)
      return jsonResponse({ error: 'تعذر التحقق من حماية تسجيل الدخول. حاول لاحقًا.' }, 503)
    }
    if (!login.authenticated) {
      // Keep invalid credentials, unknown employees, and throttling indistinguishable.
      return jsonResponse({ error: 'رقم الموظف أو رمز المرور غير صحيح' }, 401)
    }

    const profile = login.profile as SafeProfile
    const statusRejection = profileLoginRejection(profile.status)
    if (statusRejection) {
      return jsonResponse({ error: statusRejection.error }, statusRejection.status)
    }

    const { data: existingAuthUser, error: getUserErr } = await supabaseAdmin.auth.admin.getUserById(profile.id)
    if (getUserErr || !existingAuthUser?.user?.email) {
      console.error('No linked auth user for profile', profile.id, getUserErr?.code || 'unknown')
      return jsonResponse({ error: 'حسابك محتاج ربط من الإدارة. اتصل بالمالك/الأدمن.' }, 409)
    }
    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: existingAuthUser.user.email,
    })
    if (linkErr) throw linkErr

    const { error: lastLoginError } = await supabaseAdmin.from('profiles')
      .update({ last_login_at: new Date().toISOString() }).eq('id', profile.id)
    if (lastLoginError) console.error('last_login_at update failed:', lastLoginError.code || 'unknown')

    return jsonResponse({ token_hash: linkData.properties.hashed_token, profile })
  } catch (err) {
    // Do not log request data, employee numbers, passcodes, hashes, or raw database errors.
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code || 'unknown') : 'unknown'
    console.error('login-with-passcode failed:', code)
    return jsonResponse({ error: 'حدث خطأ في الخادم، حاول مرة أخرى' }, 500)
  }
})
