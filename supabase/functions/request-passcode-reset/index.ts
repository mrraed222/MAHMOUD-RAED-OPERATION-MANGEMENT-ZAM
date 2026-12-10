import { createClient } from 'jsr:@supabase/supabase-js@2'
import { buildResetRequestEmail } from './email-template.mjs'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { email } = await req.json()
    if (!email || typeof email !== 'string') {
      return new Response(JSON.stringify({ error: 'البريد الإلكتروني مطلوب' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('full_name, role, email, branches(name)')
      .eq('email', email.trim())
      .maybeSingle()

    const resendKey = Deno.env.get('RESEND_API_KEY')

    if (profile) {
      // Keep the pending request visible in staff management.
      await supabaseAdmin.from('profiles').update({ passcode_reset_requested: true }).eq('email', email.trim())
    }

    if (profile && resendKey) {
      const { data: owner } = await supabaseAdmin.from('profiles').select('email').eq('role', 'Owner').maybeSingle()
      const ownerEmail = owner?.email || 'mrraed222@gmail.com'
      const message = buildResetRequestEmail(profile)

      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'ZAM Operations <onboarding@resend.dev>',
          to: [ownerEmail],
          subject: message.subject,
          html: message.html,
        }),
      }).catch(() => console.error('request-passcode-reset email delivery failed'))
    }

    // Always return the same response whether the email exists or not.
    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch {
    console.error('request-passcode-reset request failed')
    return new Response(JSON.stringify({ error: 'حدث خطأ' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
