# مصادر المراجعة الأمنية الإضافية

## Cloudflare Turnstile — التحقق الخادمي

المصدر الرسمي: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

- يجب التحقق من token على الخادم عبر Siteverify؛ نجاح عنصر الواجهة وحده لا يكفي.
- صلاحية token تصل إلى 300 ثانية، وهو مُصمم للاستخدام مرة واحدة.
- كشف الإعادة موزّع ومتأخر الاتساق: Cloudflare يذكر أن طلبات التحقق المتزامنة أو المتقاربة قد تنجح قبل انتشار حالة الاسترداد، وأن هدف الخدمة هو رفض 99% على الأقل من طلبات الإعادة التي تصل بعد 5 ثوانٍ.
- الأثر على ZAM: التحقق الخادمي وحده لا يمنع إعادة الرمز نفسه بالتزامن؛ الإصلاح المنشور يحجز بصمة HMAC للرمز في جدول ذي قيد فريد لمدة قصيرة، ولا يخزن الرمز الخام.

## Supabase Edge Function secrets

المصدر الرسمي: https://supabase.com/docs/guides/functions/secrets

- أسرار الإنتاج تُدار عبر لوحة Supabase أو Supabase CLI، وتقرأها الوظائف عبر `Deno.env.get(...)`.
- توضح الوثائق أن الأسرار الجديدة تصبح متاحة لوظائف Edge مباشرة دون الحاجة إلى إعادة نشر الوظيفة.
- في هذا العمل لم تُكتب أي قيمة سرية أو تُحفظ في ملف محلي.


## Cloudflare Turnstile — إنشاء Widget

المصدر الرسمي: https://developers.cloudflare.com/use-cases/solutions/stop-malicious-bots/

- توضح Cloudflare أن إعداد Widgets يكون على مستوى الحساب، وأن إنشاء الـWidget يتطلب اسمًا ونطاقات مسموحة ووضعًا (Managed أو Non-Interactive أو Invisible)، ثم ينتج مفتاح موقع عام ومفتاح سرّي يجب حفظه بأمان.
- مسار إدارة Widgets الذي ظهر في مواصفة Cloudflare API: `/accounts/{account_id}/challenges/widgets` (قراءة/إنشاء)، مع مسار فرعي لتدوير السر. إعداد ZAM المقصود يقتصر على المضيف `mrraed222.github.io` ووضع Managed.

## Supabase Vault — مفاتيح التجزئة

المصدر الرسمي: https://supabase.com/docs/guides/database/vault

- Vault يخزن الأسرار مشفرة في قاعدة البيانات ويتيح إدارتها من الواجهة أو SQL؛ وظيفة `vault.create_secret(secret, name, description)` تضيف سرًا باسم فريد، و`vault.decrypted_secrets` تعرضه مفكوكًا للاستخدام الداخلي.
- للأمان، عند فحص وجود سر نطلب الاسم فقط، ولا نُرجع قيمة `decrypted_secret` مطلقًا. مفاتيح pepper موجودة في Vault ولا تُكتب في ملفات المشروع.
