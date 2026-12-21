-- ZAM Operation: allow supervisors to execute their built-in task categories.
-- Scope: standard, non-hourly checklist tasks only; no data, role assignments,
-- RLS policies, or grants are broadened. Existing profile, branch, shift,
-- active-template, protected inventory-task, and branch-exception checks remain.
-- Rollback: restore the function body and ACL from
-- 20261122190000_riwaq_assignments_scopes_quality.sql.

CREATE OR REPLACE FUNCTION public.can_employee_execute_checklist_template(
  p_template_id uuid,
  p_branch_id uuid,
  p_shift_type text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.checklist_templates AS t
    JOIN public.profiles AS p ON p.id = (SELECT auth.uid()) AND p.status = 'active'
    JOIN public.branches AS b ON b.id = p_branch_id
    WHERE t.id = p_template_id
      AND t.is_active IS TRUE
      AND p.branch_id = p_branch_id
      AND b.lifecycle_status IS DISTINCT FROM 'planned'
      AND p_shift_type IN ('Morning', 'Evening')
      AND (p.shift_type = 'Both' OR p.shift_type = p_shift_type)
      AND (t.shift_type = 'Both' OR t.shift_type = p_shift_type)
      AND NOT (p.role = 'Waiter' AND b.name = 'زام المنح' AND p_shift_type = 'Morning')
      AND NOT (b.name = 'زام الحي' AND t.task_type = 'restroom_check')
      AND NOT (b.id = '41f2dea8-238a-4550-abc8-b1a8a505f3d2'::uuid AND t.category = 'الصالة')
      AND (
        (
          COALESCE(t.task_type, 'standard') = 'inventory_count'
          AND p.role = 'Supervisor'
        )
        OR (
          COALESCE(t.task_type, 'standard') = 'inventory_request'
          AND p.role IN ('Owner', 'Admin', 'Supervisor')
        )
        OR (
          COALESCE(t.task_type, 'standard') NOT IN ('inventory_request', 'inventory_count')
          AND COALESCE(t.frequency, 'daily') <> 'hourly'
          AND (
            EXISTS (
              SELECT 1 FROM public.checklist_template_assignments AS a
              WHERE p.role IN ('Barista', 'Kitchen', 'Waiter', 'Supervisor')
                AND p.shift_type IN ('Morning', 'Evening', 'Both')
                AND a.profile_id = p.id AND a.template_id = t.id AND a.is_active IS TRUE
            )
            OR (
              p.role = 'Supervisor'
              AND t.category IN ('المشرف', 'إشراف', 'مهام المشرفين')
            )
            OR EXISTS (
              SELECT 1 FROM public.employee_task_categories AS c
              WHERE c.profile_id = p.id AND c.category = t.category
            )
            OR (
              NOT EXISTS (SELECT 1 FROM public.employee_task_categories AS c WHERE c.profile_id = p.id)
              AND CASE p.role
                WHEN 'Barista' THEN t.category = 'البار'
                WHEN 'Waiter' THEN t.category = 'الصالة'
                WHEN 'Kitchen' THEN t.category = 'المطبخ'
                ELSE false
              END
            )
          )
        )
      )
      AND (
        EXISTS (
          SELECT 1 FROM public.checklist_template_branches AS s
          WHERE s.template_id = t.id AND s.branch_id = p_branch_id
        )
        OR (
          NOT EXISTS (SELECT 1 FROM public.checklist_template_branches AS s WHERE s.template_id = t.id)
          AND (t.branch_id IS NULL OR t.branch_id = p_branch_id)
        )
      )
  );
$function$;

-- Preserve the live function's existing execution ACL.
REVOKE ALL ON FUNCTION public.can_employee_execute_checklist_template(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_employee_execute_checklist_template(uuid, uuid, text) TO authenticated;
