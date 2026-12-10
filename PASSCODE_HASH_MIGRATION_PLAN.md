# تسجيل دخول ZAM — الحالة المحلية، مقارنة الإنتاج، ومتطلبات الموافقة

> **الحالة الحالية:** طُبّق ترحيلا حدّ المحاولات وتجزئة الرموز على مشروع Supabase الصحيح؛ أزيل عمود الرمز النصي وأُكدت سلامة الهاش ومحفّز الحماية. نُشرت وظائف `login-with-passcode` و`register-employee` و`request-passcode-reset` بالإصدارات 17 و15 و10، مع `verify_jwt=true`. دُفعت الحزمة المعتمدة إلى `main` بالالتزام `ad1af6e0975b4687f3e980245e526eb6b479936c`، ووصلت واجهة GitHub Pages؛ طابقت نسخة `index.html` الحية الملف المحلي وأعادت HTTP 200 مع واجهة الرقم الوظيفي والرمز وإعداد Turnstile. لم تُنشأ هوية اختبار ولم يُجرَ دخول ناجح حي بعد، لأن جلسة لوحة Supabase تتطلب استلام المتصفح من المالك. اجتازت الاختبارات المحلية وفحوص الاستجابة الآمنة للإنتاج؛ لا يتوفر Deno محليًا لفحص TypeScript.

## الحالة الحالية

- مساحة العمل: `/workspace/zam-audit-implementation`، الفرع المحلي `fix/audit-remediation-20261208`، والتزام إصدار الأمان المنشور على `main` هو `ad1af6e0975b4687f3e980245e526eb6b479936c`؛ كان الأساس قبل النشر `6465943b80a6d378558ec68bc8adc86a4d2d84ee`.
- الترحيلان والوظائف الثلاث نُشرت على Supabase؛ ودُفعت ملفات الواجهة والاختبارات والتوثيق إلى `main` وتحقق نشر GitHub Pages.
- مشروع Supabase المقصود `uuphgpncmiwyigtqhjmd` حالته `ACTIVE_HEALTHY`، ومضيفه يطابق إعداد التطبيق. لم تُنشأ هوية Auth اصطناعية؛ لوحة Supabase عادت إلى صفحة تسجيل الدخول.
- لا يتوفر Deno في بيئة التنفيذ؛ لذلك لم يُجرَ فحص TypeScript باستخدام Deno.

## ما أُنجز محليًا

### تسجيل الدخول وTurnstile

- واجهة الدخول تطلب رقم الموظف ورمز المرور، وتعطل زر الدخول حتى اكتمال التحقق الأمني.
- يُستهلك رمز Turnstile جديد لكل طلب؛ تعيد الواجهة ضبط التحدي بعد كل محاولة. يتحقق الخادم عبر Siteverify قبل فحص بيانات الدخول، ويشترط `action=login` ومطابقة اسم المضيف مع قائمة سماح دقيقة. بعد نجاح Siteverify يحجز الخادم بصمة HMAC للرمز عبر RPC ذي قيد فريد لمدة 10 دقائق؛ لا يُخزن الرمز الخام. لا يُستخدم عنوان IP أو رأس يقدمه العميل كإشارة ثقة. [تشرح Cloudflare صلاحية الرمز (300 ثانية) وكشف الإعادة المتقارب تدريجيًا، بما في ذلك احتمال نجاح تحققات متزامنة](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
- يعمل المسار **بالفشل المغلق** عند نقص مفاتيح Turnstile أو قائمة المضيفين أو سر بصمة الإعادة أو تعذر Siteverify/RPC. أُضيف sitekey العام إلى `index.html`؛ وتأكد في الصفحة الحية وجود إعداد المفتاح والرقم الوظيفي والرمز ومكوّن التحقق الأمني.
- لا يُصدر Edge Function رابط magic link إلا عندما تكون حالة الحساب `active`. تبقى رسائل `pending` و`rejected` الحالية، وتُرفض `suspended` وأي حالة أخرى.

### إصلاحات المراجعة الإضافية

- كان محفّز الإنتاج `trg_prevent_profile_privilege_escalation` يستدعي `prevent_profile_privilege_escalation()` التي تقرأ `NEW.passcode`. استبدل ترحيل الهاش جسم الدالة قبل حذف العمود، وأبقى حراسة الدور والحالة والفرع وبيانات الاعتماد. يتيح للمستخدم مسح علامة إعادة التعيين عند تغيير الرمز الذاتي عبر RPC المعتمد؛ وتبقى الكتابة المباشرة إلى الهاش والعلامة ممنوعة.
- أُزيلت إشارة GUC القابلة للتزوير. يستعيض عنها جدول خاص `private.profile_passcode_write_authorizations` يسجل معرّف المعاملة والعملية والملف مؤقتًا، مع RLS وسحب كل الصلاحيات من أدوار API و`service_role`. يضيف setter الداخلي السجل قبل التحديث ويحذفه ضمن المعاملة نفسها، ويتحقق المحفّز منه. أثبت الاختبار أن محاولة `set_config` مع صلاحية UPDATE مؤقتة لا تسمح بتغيير الهاش أو البصمة أو علامة إعادة التعيين، وأن setter ينجح ويمسح العلامة ولا يترك سجلًا بعد المعاملة.
- تمنع بصمة HMAC المخزنة ذات المفتاح الفريد إعادة استخدام رمز Turnstile بالتزامن حتى لو نجحت عدة طلبات Siteverify متقاربة. صلاحية الحجز 10 دقائق، وحسابه يفشل مغلقًا، وتُخزن البصمة فقط لا الرمز الخام.

### الحد من الإخفاقات وتجزئة الرموز

- يُنشئ RPC ذري واحد حصة لكل رقم موظف معروف، مع قفل معاملي لكل موظف ونوافذ متحركة: 5 إخفاقات في 15 دقيقة و20 إخفاقًا في 24 ساعة. يُسمح بالإخفاق الخامس/العشرين عندما لا تكون الحصة قد استُنفدت قبل الطلب، ثم تُحجب الطلبات اللاحقة حتى انتهاء أقدم إخفاق ذي صلة.
- تُسجل **الأرقام/الرموز الخاطئة فقط**. الدخول الناجح لا يستهلك الحصة، والرقم الوظيفي المجهول لا ينشئ سجلًا. سجلات المعدل تخزن بصمات HMAC للموظف والطوابع الزمنية، لا الرقم أو الرمز الخام. رسالة الحجب مماثلة لرسالة بيانات الدخول الخاطئة.
- ترحيل الهاش يستخدم HMAC fingerprint بمفتاح خاص وbcrypt بكلفة 12 للتحقق؛ يجري فحوصًا مسبقة للأرقام الوظيفية والرموز المكررة/غير الصالحة، ثم يزيل عمود `profiles.passcode` الصريح ضمن معاملة واحدة. لا يوجد ترحيل عكسي يعيد النص الصريح؛ الإصلاح بعد القطع يكون للأمام أو عبر إعادة تعيين الرموز.
- وظيفة التسجيل المنشورة تستخدم RPC التجزئة على المخطط الجديد؛ يبقى مسار التوافق القديم داخل الكود لحالة غياب RPC فقط. مسار إعادة التعيين يهرب القيم الديناميكية في HTML ويزيل محارف التحكم من عنوان البريد.

### إعدادات وفحوص ما قبل القطع — مكتملة

- أُنشئ Turnstile باسم `ZAM Operations Login` للنطاق `mrraed222.github.io`، وأُضيف sitekey العام إلى الواجهة.
- أسرار Edge المطلوبة موجودة، بما فيها `TURNSTILE_SECRET_KEY` و`TURNSTILE_ALLOWED_HOSTNAMES` و`TURNSTILE_TOKEN_REPLAY_PEPPER`؛ لا تُعرض قيمها.
- مفتاحا Vault `zam_profiles_passcode_pepper` و`zam_login_rate_limit_pepper` موجودان، وطول كل منهما 64 بايت؛ لا تُعرض القيم.
- اجتاز preflight الإنتاجي قبل ترحيل الهاش: لا أرقام موظفين نشطة غير صالحة أو مكررة بعد trim، ولا رموز بطول غير صالح أو متصادمة بعد التطبيع.

## حالة الإنتاج بعد القطع

- سُجل الترحيلان في Supabase بالإصدارين `20261210144741` و`20261210144848`. لم يعد عمود `profiles.passcode` النصي موجودًا؛ حقلا `passcode_hash` و`passcode_fingerprint` موجودان، ولا توجد ملفات ناقصة لأي منهما.
- فحص محفّز الحماية أكد أنه لا يقرأ `NEW.passcode` القديم ويقرأ الهاش والبصمة. يوجد قيد فريد لبصمة الرمز وفهرس فريد للرقم الوظيفي. بقي عدد الأرقام النشطة غير الصالحة صفرًا بعد الترحيل.
- أُكدت الوظائف `login-with-passcode` v17 و`register-employee` v15 و`request-passcode-reset` v10؛ كلها `ACTIVE` و`verify_jwt=true`. RPCs الجديدة قابلة للتنفيذ بواسطة `service_role` فقط، وليست متاحة مباشرةً لـ`anon` أو `authenticated`.
- استدعاء RPC الدخول بمعرّف اصطناعي غير موجود رجع `allowed=true`, `authenticated=false`، بلا ملف شخصي. وأعادت فحوص الإنتاج الآمنة النتائج المتوقعة: login دون Turnstile `403`، وتسجيل غير صالح `400`، وطلب reset لبريد اصطناعي على نطاق `.invalid` `200` بلا ملف مطابق.
- فحوص Supabase بعد DDL اكتملت بلا تنبيهات حرجة؛ ظهرت تحذيرات عامة للأداء/الصلاحيات وحماية كلمات المرور المسربة. لا يوجد حد تكرار لطلبات reset؛ خطر متوسط قد يؤدي إلى إغراق إشعارات الإدارة.
- لم تُنشأ هوية Auth اصطناعية أو ملف اختبار؛ يلزم تسجيل دخول المالك إلى لوحة Supabase لإنشاء مستخدم الاختبار وتنظيفه ثم إجراء نجاح الدخول الفعلي بأمان.

### مسار نشر الواجهة

إعداد GitHub Pages هو **Legacy** من الفرع `main` والمسار `/`، والموقع `https://mrraed222.github.io/MAHMOUD-RAED-OPERATION-MANGEMENT-ZAM/`. المستودع عام و`main` غير محمي؛ طابق HEAD البعيد الأساس المعتمد قبل الدفع، ثم تأكد بعده من وصول الالتزام `ad1af6e0975b4687f3e980245e526eb6b479936c` إلى `main`. أعادت الصفحة الحية HTTP 200، وطابق محتوى `index.html` الملف المنشور محليًا مع وجود واجهة الرقم الوظيفي والرمز وإعداد Turnstile. ترحيلات Supabase ووظائف Edge نُشرتا بصورة منفصلة.

لا يمكن جعل تغيير SQL ونشر الوظائف والواجهة عملية ذرية واحدة. انتهت نافذة القطع بين الترحيلين ونشر وظائف Edge؛ واكتمل نشر الواجهة والتحقق منها بعد الدفع إلى `main`. مدة انقطاع الدخول أثناء القطع غير مضمونة.

## نتائج الاختبارات المحلية

- `node --test tools/*.test.mjs`: **89/89 ناجحة**.
- `bash tools/run-profile-passcode-security-rls-test.sh`: نجحت RLS، وتجزئة الرموز، وفحوص preflight، ومحاكاة المحفّز القديم، واختبار GUC المزور والكتابة المباشرة، وتغيير رمز موظف يبدأ بعلامة إعادة تعيين مفعّلة؛ كما تحقق عدم بقاء سجل التفويض بعد المعاملة. رفضت حالات الرقم الوظيفي النشط المفقود والتكرار. استُخدم PostgreSQL محلي مؤقت 16.15 بهويات اصطناعية.
- اختبارات تزامن اصطناعية على PostgreSQL مؤقت: 100 موظف خلف NAT مفترض **100 سماح / 0 رفض**؛ و100 إخفاق لموظف واحد **5 سماح / 95 رفض**؛ و100 طلب متزامن للبصمة نفسها لرمز Turnstile **1 قبول / 99 رفض**.
- `node --test tools/riwaq24/01-login.test.js`: **1/1 ناجح**، ويغطي عقود الصفحة وإجراءاتها وحالاتها وإمكانية الوصول وصياغة JavaScript.
- `git diff --check` و`bash -n tools/run-profile-passcode-security-rls-test.sh`: ناجحان. Deno غير متاح، لذلك TypeScript لم يُفحص بواسطة Deno.
- اختبارات PostgreSQL المحلية استخدمت قاعدة مؤقتة وهويات اصطناعية. فحوص الإنتاج اقتصرت على schema/RPC وطلبات آمنة؛ لم يُختبر تسجيل ناجح ولم يُنشأ مستخدم اختبار أو تُرسل رسالة بريد.

## أثر مجموعة التغيير المقترحة

تتضمن المجموعة تغيير عقد الدخول من الرمز وحده إلى رقم الموظف والرمز، وفرض Turnstile مع منع إعادة الاستخدام المتزامن، وقبول الحسابات النشطة فقط، ونشر مسارات التسجيل وإعادة التعيين المتوافقة، وترحيل الرموز إلى بصمات/هاشات ثم حذف عمود النص الصريح. الترحيل يأخذ قفلًا حصريًا على `profiles`، ويستبدل محفّز الحماية قبل حذف العمود، وينشئ إجراءات RPC مرتبطة بالدخول والتسجيل وتغيير الرمز. لا يوجد تراجع آمن يعيد الرموز القديمة.

أي اختبار إنتاجي للدخول قد يكتب سجل إخفاق، وقد يحدّث `last_login_at` أو ينشئ magic link عند النجاح. لذلك لا يُستخدم حساب موظف حقيقي؛ الاختبار الناجح المتبقي محصور بهوية اصطناعية مؤقتة بدور `Barista` و`branch_id=NULL`، ثم حذف ملفها ومستخدم Auth والتحقق من عدم بقائهما. لا يُختبر التسجيل الذي ينشئ `pending` أو reset لبريد معروف.

### الملفات الـ34 المشمولة بالمراجعة

**الواجهة وعقد الدخول**
- `index.html`
- `assets/supabase-config.js`
- `supabase/functions/login-with-passcode/index.ts`
- `supabase/functions/login-with-passcode/rate-limit.mjs`
- `supabase/functions/login-with-passcode/turnstile.mjs`
- `supabase/functions/login-with-passcode/profile-status.mjs`
- `supabase/functions/login-with-passcode/turnstile-token-replay.mjs`

**التسجيل وإعادة تعيين الرمز**
- `supabase/functions/register-employee/index.ts`
- `supabase/functions/register-employee/validation.mjs`
- `supabase/functions/register-employee/profile-persistence.mjs`
- `supabase/functions/request-passcode-reset/index.ts`
- `supabase/functions/request-passcode-reset/email-template.mjs`

**ترحيلات قاعدة البيانات**
- `supabase/migrations/20261208221500_login_passcode_rate_limit.sql`
- `supabase/migrations/20261208223000_hash_profile_passcodes.sql`

**الاختبارات وأدوات الفحص**
- `tools/profile-passcode-security-rls.sql`
- `tools/profile-passcode-employee-preflight-setup.sql`
- `tools/run-profile-passcode-security-rls-test.sh`
- `tools/login-rate-limit-load-seed.sql`
- `tools/login-rate-limit-concurrency.sql`
- `tools/login-rate-limit-same-employee.sql`
- `tools/login-with-passcode-rate-limit.test.mjs`
- `tools/login-with-passcode-turnstile.test.mjs`
- `tools/login-with-passcode-profile-status.test.mjs`
- `tools/login-with-passcode-turnstile-replay.test.mjs`
- `tools/turnstile-token-replay-concurrency.sql`
- `tools/profile-passcode-hash-contract.test.mjs`
- `tools/register-employee-validation.test.mjs`
- `tools/register-employee-persistence.test.mjs`
- `tools/request-passcode-reset-email.test.mjs`
- `tools/riwaq24/01-login.test.js`

**التوثيق والتغييرات السابقة المحفوظة**
- `README.md`
- `schema.sql`
- `PASSCODE_HASH_MIGRATION_PLAN.md` (هذه الخطة)
- `SECURITY_REVIEW_SOURCES.md` (خلاصة المصادر الرسمية الإضافية)

## التطبيقات المفيدة في Cue وحالتها الحالية

فُحصت حالة التطبيقات قراءةً فقط. المفعّل والمصرّح به حاليًا: Gmail (البحث عن الرسائل وتلخيصها وصياغة الردود)، Google Calendar (الجدول والأحداث)، Google Workspace (البحث عن الملفات وإدارة المستندات)، Trello (لوحات وبطاقات وقوائم تحقق)، Make (تشغيل سيناريوهات Make المجهزة)، وCloudflare (إدارة خدمات الحساب؛ يمكن بحث إعداد Turnstile بعد الموافقة). هذه حالات التفعيل/التفويض التي ظهرت لهذا الحساب، وليست دليلًا على إعداد أي أتمتة تشغيلية بعينها.

لإدارة ZAM: Gmail مناسب لاستلام/تلخيص تقارير الفروع وصياغة رسائلها؛ Calendar لمواعيد الزيارات وتفادي التعارض؛ Workspace لأرشفة ملفات التقارير والإجراءات؛ Trello لمتابعة إجراءات الزيارة؛ Make لأتمتة سيناريوهات معدة مسبقًا. Outlook Mail وOutlook Calendar وSlack موجودة في الكتالوج لكنها غير مفعّلة ولا حسابات موصولة؛ لم يظهر موصل WhatsApp.

## بوابة الموافقة

وافق المالك صراحة على تطبيق ترحيلَي SQL المحددين، ونشر وظائف Edge الثلاث، وإعداد Turnstile والأسرار، ودفع الحزمة المعتمدة إلى `main`، وإجراء اختبار حي محدود بهوية اصطناعية مؤقتة فقط. نُفّذ إعداد الإنتاج والقطع ونشر الوظائف والواجهة، وتأكد نشر صفحة الدخول. لم يُنشأ مستخدم الاختبار لأن لوحة Supabase تعرض صفحة تسجيل الدخول؛ يلزم استلام المالك للمتصفح ثم إثبات الجلسة قبل المتابعة. لا تستخدم حسابًا حقيقيًا ولا السر المحجوز لحذف صور الاختبار الأخرى.

مراجع حدود الثقة التي دعمت ترك الاعتماد على IP:
- [تأمين Supabase Data API](https://supabase.com/docs/guides/api/securing-your-api) يشرح `X-Forwarded-For` في سياق PostgREST، ولا يثبت ضمانًا مماثلًا لـEdge Functions.
- [نقاش Supabase #52496](https://github.com/orgs/supabase/discussions/52496) عن احتمال تزوير رؤوس IP في Edge Functions.
- [مثال تحديد المعدل لـEdge Functions](https://supabase.com/docs/guides/functions/examples/rate-limiting) يعرض Redis لكنه لا يثبت موثوقية رأس IP.
