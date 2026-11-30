-- Local draft only: do not apply to a live project without explicit owner approval.
-- Reorders a complete UI scope in one transaction, preserving duplicate template definitions.
-- No table RLS policy is created or changed; authorization reuses has_admin_permission('templates').
BEGIN;

CREATE OR REPLACE FUNCTION public.reorder_checklist_template_groups(
  p_template_ids uuid[],
  p_group_indexes integer[]
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_expected integer;
  v_active_count integer;
  v_scope_count integer;
  v_group_count integer;
  v_min_group_index integer;
  v_max_group_index integer;
  v_invalid_group_count integer;
  v_updated_count integer;
BEGIN
  IF NOT public.has_admin_permission('templates') THEN
    RAISE EXCEPTION 'لا تملك صلاحية إدارة قوالب المهام';
  END IF;

  IF p_template_ids IS NULL OR p_group_indexes IS NULL
     OR pg_catalog.cardinality(p_template_ids) < 2
     OR pg_catalog.cardinality(p_template_ids) <> pg_catalog.cardinality(p_group_indexes)
     OR pg_catalog.array_position(p_template_ids, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_group_indexes, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'ترتيب القوالب غير صالح';
  END IF;

  v_expected := pg_catalog.cardinality(p_template_ids);
  IF v_expected <> (
    SELECT pg_catalog.count(DISTINCT supplied.template_id)::integer
    FROM pg_catalog.unnest(p_template_ids) AS supplied(template_id)
  ) THEN
    RAISE EXCEPTION 'تتضمن قائمة الترتيب معرّفات قوالب مكررة';
  END IF;

  SELECT pg_catalog.min(supplied.group_index)::integer,
         pg_catalog.max(supplied.group_index)::integer,
         pg_catalog.count(DISTINCT supplied.group_index)::integer
    INTO v_min_group_index, v_max_group_index, v_group_count
    FROM pg_catalog.unnest(p_group_indexes) AS supplied(group_index);
  IF v_min_group_index <> 1 OR v_group_count < 2 OR v_max_group_index <> v_group_count THEN
    RAISE EXCEPTION 'مؤشرات ترتيب مجموعات القوالب غير متتابعة';
  END IF;

  -- Lock the complete submitted set in a stable order before validation and update.
  PERFORM 1
    FROM public.checklist_templates AS t
   WHERE t.id = ANY (p_template_ids)
   ORDER BY t.id
   FOR UPDATE;

  SELECT pg_catalog.count(*)::integer,
         pg_catalog.count(DISTINCT ROW(t.category, t.shift_type, COALESCE(t.frequency, 'daily')))::integer
    INTO v_active_count, v_scope_count
    FROM public.checklist_templates AS t
   WHERE t.id = ANY (p_template_ids)
     AND t.is_active IS TRUE;
  IF v_active_count <> v_expected THEN
    RAISE EXCEPTION 'تغيّرت القوالب أو أُرشف بعضها؛ لم يُحفظ الترتيب';
  END IF;
  IF v_scope_count <> 1 THEN
    RAISE EXCEPTION 'يجب أن تنتمي القوالب إلى الفئة والوردية والتكرار نفسيهما';
  END IF;

  -- Each repeated group index must contain branch copies of one identical template definition.
  SELECT pg_catalog.count(*)::integer
    INTO v_invalid_group_count
    FROM (
      SELECT supplied.group_index
        FROM ROWS FROM (pg_catalog.unnest(p_template_ids), pg_catalog.unnest(p_group_indexes))
             AS supplied(template_id, group_index)
        JOIN public.checklist_templates AS t ON t.id = supplied.template_id
       GROUP BY supplied.group_index
      HAVING pg_catalog.count(DISTINCT pg_catalog.jsonb_build_array(
        (t.branch_id IS NULL AND NOT EXISTS (
          SELECT 1
            FROM public.checklist_template_branches AS branch_scope
           WHERE branch_scope.template_id = t.id
        )),
        t.task_title,
        t.category,
        t.shift_type,
        t.instructions,
        COALESCE(t.requires_photo, false),
        pg_catalog.left(t.target_time::text, 5),
        COALESCE(t.frequency, 'daily'),
        t.day_of_week,
        ARRAY(
          SELECT DISTINCT day_value
            FROM pg_catalog.unnest(COALESCE(t.days_of_week, '{}'::integer[])) AS days(day_value)
           ORDER BY day_value
        ),
        t.day_of_month,
        COALESCE(t.allows_notes, true),
        COALESCE(t.task_type, 'standard'),
        COALESCE(t.sort_order, 0)
      )) <> 1
    ) AS invalid_groups;
  IF v_invalid_group_count > 0 THEN
    RAISE EXCEPTION 'تحتوي إحدى مجموعات الترتيب على قوالب مختلفة';
  END IF;

  UPDATE public.checklist_templates AS t
     SET sort_order = supplied.group_index * 10
    FROM ROWS FROM (pg_catalog.unnest(p_template_ids), pg_catalog.unnest(p_group_indexes))
         AS supplied(template_id, group_index)
   WHERE t.id = supplied.template_id
     AND t.is_active IS TRUE;
  GET DIAGNOSTICS v_updated_count = ROW_COUNT;
  IF v_updated_count <> v_expected THEN
    RAISE EXCEPTION 'لم يُحدّث الخادم جميع القوالب؛ أُلغي الترتيب بالكامل';
  END IF;

  RETURN v_updated_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.reorder_checklist_template_groups(uuid[], integer[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_checklist_template_groups(uuid[], integer[])
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
