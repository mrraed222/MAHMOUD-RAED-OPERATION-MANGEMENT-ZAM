(function (root, factory) {
  const schedule = typeof module !== 'undefined' && module.exports
    ? require('./checklist-schedule.js')
    : root.ZamChecklistSchedule;
  const restroom = typeof module !== 'undefined' && module.exports
    ? require('./restroom-hourly.js')
    : root.ZamRestroomHourly;
  const dashboard = factory(schedule, restroom);
  if (typeof module !== 'undefined' && module.exports) module.exports = dashboard;
  if (root) root.ZamChecklistDashboard = dashboard;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (schedule, restroom) {
  'use strict';

  const ROLE_CATEGORY = schedule.ROLE_CATEGORY || { Barista: 'البار', Waiter: 'الصالة', Kitchen: 'المطبخ' };
  const COMPLETED_STATUSES = new Set(['completed', 'done', 'مكتمل', 'منجز']);

  function initialDashboardShift(user, now = new Date(), branchHours = {}) {
    const profileShift = user?.shift_type;
    if (!['Owner', 'Admin'].includes(user?.role) && ['Morning', 'Evening'].includes(profileShift)) {
      return profileShift;
    }
    return schedule.isWithinShiftTaskWindow('Evening', branchHours, now) ? 'Evening' : 'Morning';
  }

  function canSelectDashboardShift(user) {
    return ['Owner', 'Admin', 'Manager'].includes(user?.role) || user?.shift_type === 'Both';
  }

  function isCompleted(log) {
    if (!log) return false;
    const status = String(log.status || 'Completed').trim().toLowerCase();
    return COMPLETED_STATUSES.has(status);
  }

  function assignedCategories(employee, categoriesBy = {}) {
    const assigned = categoriesBy[employee.id];
    if (Array.isArray(assigned) && assigned.length) return assigned;
    return ROLE_CATEGORY[employee.role] ? [ROLE_CATEGORY[employee.role]] : [];
  }

  function assignedTemplateIds(employee, assignmentsByProfile = {}) {
    const assigned = assignmentsByProfile[employee.id];
    return Array.isArray(assigned) ? assigned.map(String) : [];
  }

  function isEmployeeOnShift(employee, shiftType) {
    return !employee.shift_type || employee.shift_type === 'Both' || employee.shift_type === shiftType;
  }

  function tasksForEmployee(templates, employee, {
    branchId,
    branchName,
    branchHours,
    categoriesBy = {},
    assignmentsByProfile = {},
    shiftType,
    includeExpired = false,
    now = new Date()
  } = {}) {
    if (!employee || !shiftType) return [];
    const context = {
      role: employee.role,
      branchId,
      branchName,
      branchHours,
      categories: assignedCategories(employee, categoriesBy),
      assignedTemplateIds: assignedTemplateIds(employee, assignmentsByProfile),
      shiftType
    };
    const isVisible = includeExpired
      ? schedule.isTemplateScheduledForEmployee
      : schedule.isTemplateVisibleForEmployee;
    return (templates || []).filter(task =>
      task && task.is_active !== false && isVisible(task, context, now)
    );
  }

  function isSupervisorTaskVisible(task, { branchId, branchHours, shiftType, includeExpired = false, now = new Date() } = {}) {
    if (!task || task.is_active === false || !schedule.isSupervisorOnlyTask(task)) return false;
    if (!schedule.templateAppliesToBranch(task, branchId)) return false;
    if (!shiftType || ![shiftType, 'Both'].includes(task.shift_type)) return false;
    return includeExpired
      ? schedule.isInventoryTaskScheduled(task, now, branchHours, shiftType)
      : schedule.isInventoryTaskVisible(task, now, branchHours, shiftType);
  }

  function dashboardTasks({
    templates,
    staff,
    categoriesBy = {},
    assignmentsByProfile = {},
    branchId,
    branchName,
    branchHours,
    shiftType,
    currentUserRole,
    includeSupervisorTasks = false,
    now = new Date()
  } = {}) {
    const tasksById = new Map();
    // Branch totals represent due work, not only categories with an active employee profile.
    (templates || []).filter(task =>
      schedule.isTemplateVisibleInBranch(task, { branchId, branchName, branchHours, shiftType }, now)
    ).forEach(task => tasksById.set(task.id, task));

    (staff || []).filter(employee => isEmployeeOnShift(employee, shiftType)).forEach(employee => {
      // Manager summaries retain due tasks after the employee-facing deadline.
      tasksForEmployee(templates, employee, { branchId, branchName, branchHours, categoriesBy, assignmentsByProfile, shiftType, includeExpired: true, now })
        .forEach(task => tasksById.set(task.id, task));
    });

    // Only an active Supervisor can complete inventory requests through the guarded RPC.
    if (currentUserRole === 'Supervisor' || includeSupervisorTasks) {
      (templates || []).filter(task => isSupervisorTaskVisible(task, { branchId, branchHours, shiftType, includeExpired: true, now }))
        .forEach(task => tasksById.set(task.id, task));
    }
    return [...tasksById.values()];
  }

  function taskKey(task, now = new Date()) {
    if (task?.frequency !== 'hourly') return String(task?.id ?? '');
    return `${task.id}:hour:${schedule.riyadhParts(now).hour}`;
  }

  function logMatchesShift(log, task, shiftType) {
    if (log.shift_type) return log.shift_type === shiftType;
    return task.shift_type !== 'Both' && task.shift_type === shiftType;
  }

  function shiftPlanAnchor(shiftType, businessDate) {
    const nextDate = schedule.riyadhDateString(new Date(Date.parse(`${businessDate}T12:00:00+03:00`) + 24 * 60 * 60 * 1000));
    const anchorDate = shiftType === 'Evening' ? nextDate : businessDate;
    const anchorTime = shiftType === 'Evening' ? '02:29:00' : '15:29:00';
    return new Date(`${anchorDate}T${anchorTime}+03:00`);
  }

  function logInsideShift(log, shiftType, branchHours, now, { includeLateCompletions = false, businessDate = null } = {}) {
    const window = schedule.getShiftWindow(shiftType, branchHours,
      businessDate ? shiftPlanAnchor(shiftType, businessDate) : now);
    if (!window.valid) return false;
    if (!log?.created_at) return String(log?.execution_date).slice(0, 10) === window.businessDate;
    const createdAt = Date.parse(log.created_at);
    if (!Number.isFinite(createdAt)) return false;
    if (createdAt >= window.startAt.getTime() && createdAt < window.graceEndAt.getTime()) return true;
    if (!includeLateCompletions || createdAt < window.graceEndAt.getTime()) return false;
    const executionDate = String(log.execution_date || '').slice(0, 10);
    return executionDate === window.businessDate || (shiftType === 'Evening' && executionDate === window.dateTo);
  }

  function completedTaskKeys(tasks, logs, hourlyLogs, {
    branchId,
    branchHours,
    shiftType,
    businessDate = null,
    now = new Date(),
    executedBy = null
  } = {}) {
    const currentHour = schedule.riyadhParts(now).hour;
    const completed = new Set();

    (tasks || []).forEach(task => {
      const key = taskKey(task, now);
      if (task.frequency === 'hourly') {
        const found = (hourlyLogs || []).some(log =>
          String(log.template_id) === String(task.id) && log.branch_id === branchId &&
          Number(log.occurrence_hour) === currentHour && log.shift_type === shiftType &&
          logInsideShift(log, shiftType, branchHours, now, { businessDate }) &&
          (!executedBy || log.executed_by === executedBy) && isCompleted(log)
        );
        if (found) completed.add(key);
        return;
      }

      const found = (logs || []).some(log =>
        String(log.template_id) === String(task.id) && log.branch_id === branchId &&
        logMatchesShift(log, task, shiftType) && logInsideShift(log, shiftType, branchHours, now, { includeLateCompletions: true, businessDate }) &&
        (!executedBy || log.executed_by === executedBy) && isCompleted(log)
      );
      if (found) completed.add(key);
    });
    return completed;
  }

  function isSupervisorTemplateVisibleInBranch(task, { branchId, branchHours, shiftType } = {}, now = new Date()) {
    return !!task && task.is_active !== false && schedule.isSupervisorOnlyTask(task) &&
      schedule.templateAppliesToBranch(task, branchId) &&
      (!shiftType || [shiftType, 'Both'].includes(task.shift_type)) &&
      schedule.isTaskDueForShift(task, shiftType, now, branchHours) &&
      schedule.isTaskTimeVisible(task, now, shiftType);
  }

  function branchProgress({
    templates, staff, categoriesBy = {}, branchId, branchName = '', branchHours = {}, logs = [], hourlyLogs = [],
    hourlyConfig = null, shiftTypes = ['Morning', 'Evening'], allowedCategories = null,
    includeSupervisorTasks = false, now = new Date()
  } = {}) {
    const result = {
      total: 0, done: 0, pct: null, nonHourlyTotal: 0, nonHourlyDone: 0, nonHourlyPct: null,
      hourlyTemplateCount: 0, hourlyShiftPairs: 0, incompleteHourly: false, byShift: {}, byCategory: {}
    };
    if (!branchId) return result;

    const shifts = [...new Set((Array.isArray(shiftTypes) ? shiftTypes : ['Morning', 'Evening'])
      .filter(shift => ['Morning', 'Evening'].includes(shift)))];
    const allowed = Array.isArray(allowedCategories) ? new Set(allowedCategories.map(value => String(value).trim())) : null;
    const businessDate = schedule.riyadhDateString(now);
    const hourlyIds = new Set();
    const categoryCounts = (category, total, done) => {
      const name = String(category || 'غير مصنفة');
      const count = result.byCategory[name] || (result.byCategory[name] = { total: 0, done: 0 });
      count.total += total;
      count.done += done;
    };

    shifts.forEach(shiftType => {
      const planNow = shiftPlanAnchor(shiftType, businessDate);
      const shiftWindow = schedule.getShiftWindow(shiftType, branchHours, planNow);
      if (!shiftWindow.valid) {
        result.byShift[shiftType] = { total: 0, done: 0, hourlyTemplates: 0 };
        return;
      }
      const context = { branchId, branchName, branchHours, shiftType };
      const applicable = (templates || []).filter(task => {
        if (!task || (allowed && !allowed.has(String(task.category || '').trim()))) return false;
        return schedule.isTemplateVisibleInBranch(task, context, planNow) ||
          (includeSupervisorTasks && isSupervisorTemplateVisibleInBranch(task, context, planNow));
      });
      const hourly = applicable.filter(task => String(task.frequency || '').toLowerCase() === 'hourly');
      const ordinary = applicable.filter(task => String(task.frequency || '').toLowerCase() !== 'hourly');
      const completed = completedTaskKeys(ordinary, logs, [], { branchId, branchHours, shiftType, businessDate, now });
      const ordinaryDone = ordinary.filter(task => completed.has(taskKey(task, now))).length;
      let shiftTotal = ordinary.length;
      let shiftDone = ordinaryDone;

      ordinary.forEach(task => categoryCounts(task.category, 1, completed.has(taskKey(task, now)) ? 1 : 0));
      hourly.forEach(task => {
        const id = String(task.id);
        hourlyIds.add(id);
        result.hourlyShiftPairs++;
        if (typeof restroom?.getShiftOccurrences !== 'function') {
          result.incompleteHourly = true;
          return;
        }
        // Branch cards compare against the full daily plan across shifts; upcoming hourly slots stay in the denominator until the shift is complete.
        const taskLogs = (hourlyLogs || []).filter(log => String(log.template_id) === id &&
          String(log.branch_id) === String(branchId) && log.shift_type === shiftType);
        const occurrences = restroom.getShiftOccurrences({
          shiftType,
          businessDate: shiftWindow.businessDate,
          activeFrom: hourlyConfig?.active_from || null,
          logs: taskLogs,
          templateId: task.id,
          now
        }).filter(occurrence => occurrence && occurrence.status !== 'beforeActivation');
        const hourlyDone = occurrences.filter(occurrence => occurrence.status === 'completed').length;
        if (hourlyDone < occurrences.length) result.incompleteHourly = true;
        shiftTotal += occurrences.length;
        shiftDone += hourlyDone;
        categoryCounts(task.category, occurrences.length, hourlyDone);
      });

      result.byShift[shiftType] = { total: shiftTotal, done: shiftDone, hourlyTemplates: hourly.length };
      result.total += shiftTotal;
      result.done += shiftDone;
      result.nonHourlyTotal += ordinary.length;
      result.nonHourlyDone += ordinaryDone;
    });

    result.hourlyTemplateCount = hourlyIds.size;
    result.nonHourlyPct = result.nonHourlyTotal ? Math.round(result.nonHourlyDone / result.nonHourlyTotal * 100) : null;
    result.pct = result.total ? Math.round(result.done / result.total * 100) : null;
    return result;
  }

  return {
    assignedCategories,
    isEmployeeOnShift,
    initialDashboardShift,
    canSelectDashboardShift,
    tasksForEmployee,
    isSupervisorTaskVisible,
    dashboardTasks,
    taskKey,
    logMatchesShift,
    logInsideShift,
    completedTaskKeys,
    branchProgress
  };
});
