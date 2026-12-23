DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clients','sites','project_phases','phase_measurements','milestones','tasks','task_assignees','task_dependencies','task_comments','attachments','employees','employee_compensations','certifications','teams','team_members','project_assignments','attendances','leave_requests','timesheets','timesheet_entries','daily_reports','report_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

ALTER TABLE project_phases ADD CONSTRAINT phases_values CHECK (weight > 0 AND budget >= 0 AND progress BETWEEN 0 AND 100);
ALTER TABLE phase_measurements ADD CONSTRAINT measurements_progress CHECK (progress BETWEEN 0 AND 100);
ALTER TABLE tasks ADD CONSTRAINT tasks_values CHECK (progress BETWEEN 0 AND 100 AND estimated_hours >= 0);
ALTER TABLE task_dependencies ADD CONSTRAINT no_self_dependency CHECK (task_id <> depends_on_id);
ALTER TABLE attendances ADD CONSTRAINT attendance_hours CHECK (hours BETWEEN 0 AND 24 AND overtime_hours BETWEEN 0 AND hours);
ALTER TABLE leave_requests ADD CONSTRAINT leave_dates CHECK (end_date >= start_date);
ALTER TABLE timesheet_entries ADD CONSTRAINT entry_hours CHECK (hours >= 0 AND overtime_hours >= 0 AND hours + overtime_hours > 0 AND hours + overtime_hours <= 24);
ALTER TABLE employee_compensations ADD CONSTRAINT pay_positive CHECK (monthly_salary >= 0 AND hourly_rate >= 0 AND overtime_multiplier >= 1);
-- One report per project, site and day: a duplicate submission cannot be stored.
CREATE UNIQUE INDEX daily_reports_one_per_day ON daily_reports
  (project_id, report_date, COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid));
