\set ON_ERROR_STOP on

CREATE ROLE authenticated NOLOGIN;
CREATE ROLE anon NOLOGIN;

CREATE TABLE public.checklist_templates (
  id uuid PRIMARY KEY,
  category text,
  shift_type text,
  frequency text,
  branch_id uuid,
  task_title text,
  instructions text,
  requires_photo boolean,
  target_time time,
  day_of_week integer,
  days_of_week integer[] NOT NULL DEFAULT '{}'::integer[],
  day_of_month integer,
  allows_notes boolean,
  task_type text,
  sort_order integer,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.checklist_template_branches (
  template_id uuid NOT NULL,
  branch_id uuid NOT NULL
);
CREATE FUNCTION public.has_admin_permission(perm text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT perm = 'templates'
     AND pg_catalog.current_setting('zam_test.can_manage_templates', true) = 'true'
$$;

\ir ../supabase/migrations/20261130155828_20261130165000_atomic_checklist_template_group_reorder.sql

DO $$
BEGIN
  IF NOT pg_catalog.has_function_privilege('authenticated', 'public.reorder_checklist_template_groups(uuid[],integer[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must be able to call the guarded RPC';
  END IF;
  IF pg_catalog.has_function_privilege('anon', 'public.reorder_checklist_template_groups(uuid[],integer[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not be able to call the guarded RPC';
  END IF;
END;
$$;

INSERT INTO public.checklist_templates (
  id, category, shift_type, frequency, branch_id, task_title, instructions,
  requires_photo, target_time, day_of_week, days_of_week, day_of_month,
  allows_notes, task_type, sort_order, is_active
) VALUES
  ('10000000-0000-4000-8000-000000000001', 'الصالة', 'Morning', 'daily', '20000000-0000-4000-8000-000000000001', 'A', 'تنظيف', false, '08:00', null, '{}', null, true, 'standard', 10, true),
  ('10000000-0000-4000-8000-000000000002', 'الصالة', 'Morning', 'daily', '20000000-0000-4000-8000-000000000002', 'A', 'تنظيف', false, '08:00', null, '{}', null, true, 'standard', 10, true),
  ('10000000-0000-4000-8000-000000000003', 'الصالة', 'Morning', 'daily', '20000000-0000-4000-8000-000000000003', 'B', 'مسح', false, '09:00', null, '{}', null, true, 'standard', 20, true),
  ('10000000-0000-4000-8000-000000000004', 'الصالة', 'Morning', 'daily', '20000000-0000-4000-8000-000000000004', 'C', 'تعقيم', false, '10:00', null, '{}', null, true, 'standard', 30, true),
  ('10000000-0000-4000-8000-000000000005', 'الصالة', 'Morning', 'daily', '20000000-0000-4000-8000-000000000005', 'Archived', '', false, null, null, '{}', null, true, 'standard', 40, false);

SET zam_test.can_manage_templates = 'false';
SET ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.reorder_checklist_template_groups(
      ARRAY['10000000-0000-4000-8000-000000000003'::uuid, '10000000-0000-4000-8000-000000000004'::uuid],
      ARRAY[1, 2]
    );
    RAISE EXCEPTION 'expected authorization rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%صلاحية إدارة قوالب المهام%' THEN RAISE; END IF;
  END;
END;
$$;
RESET ROLE;

SET zam_test.can_manage_templates = 'true';
SET ROLE authenticated;
SELECT public.reorder_checklist_template_groups(
  ARRAY[
    '10000000-0000-4000-8000-000000000003'::uuid,
    '10000000-0000-4000-8000-000000000001'::uuid,
    '10000000-0000-4000-8000-000000000002'::uuid,
    '10000000-0000-4000-8000-000000000004'::uuid
  ],
  ARRAY[1, 2, 2, 3]
);
RESET ROLE;

DO $$
BEGIN
  IF (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000003') <> 10
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000001') <> 20
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000002') <> 20
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000004') <> 30 THEN
    RAISE EXCEPTION 'the reordered group positions or duplicate-row updates are incorrect';
  END IF;
END;
$$;

DO $$
BEGIN
  BEGIN
    PERFORM public.reorder_checklist_template_groups(
      ARRAY[
        '10000000-0000-4000-8000-000000000003'::uuid,
        '10000000-0000-4000-8000-000000000003'::uuid
      ],
      ARRAY[1, 2]
    );
    RAISE EXCEPTION 'expected duplicate-ID rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%معرّفات قوالب مكررة%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.reorder_checklist_template_groups(
      ARRAY[
        '10000000-0000-4000-8000-000000000003'::uuid,
        '10000000-0000-4000-8000-000000000005'::uuid
      ],
      ARRAY[1, 2]
    );
    RAISE EXCEPTION 'expected inactive-row rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%تغيّرت القوالب أو أُرشف بعضها%' THEN RAISE; END IF;
  END;
END;
$$;

CREATE FUNCTION public.zam_test_skip_one_template_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id = '10000000-0000-4000-8000-000000000004'::uuid THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zam_test_skip_one_template_update
BEFORE UPDATE ON public.checklist_templates
FOR EACH ROW EXECUTE FUNCTION public.zam_test_skip_one_template_update();

DO $$
BEGIN
  BEGIN
    PERFORM public.reorder_checklist_template_groups(
      ARRAY[
        '10000000-0000-4000-8000-000000000004'::uuid,
        '10000000-0000-4000-8000-000000000003'::uuid,
        '10000000-0000-4000-8000-000000000001'::uuid,
        '10000000-0000-4000-8000-000000000002'::uuid
      ],
      ARRAY[1, 2, 3, 3]
    );
    RAISE EXCEPTION 'expected the incomplete UPDATE count to abort';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%لم يُحدّث الخادم جميع القوالب%' THEN RAISE; END IF;
  END;
  IF (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000003') <> 10
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000001') <> 20
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000002') <> 20
     OR (SELECT sort_order FROM public.checklist_templates WHERE id = '10000000-0000-4000-8000-000000000004') <> 30 THEN
    RAISE EXCEPTION 'the failed partial update did not roll back atomically';
  END IF;
END;
$$;

DROP TRIGGER zam_test_skip_one_template_update ON public.checklist_templates;
DROP FUNCTION public.zam_test_skip_one_template_update();
SELECT 'atomic checklist template reorder test passed' AS result;
