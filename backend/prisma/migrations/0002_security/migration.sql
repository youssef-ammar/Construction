-- Tenant context helpers. Unset context yields NULL, so every policy denies.
CREATE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_bypass() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('app.bypass', true), '') = 'on' $$;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON companies
  USING (app_bypass() OR id = app_company_id())
  WITH CHECK (app_bypass() OR id = app_company_id());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['departments','users','sessions','refresh_tokens','password_reset_tokens',
    'security_events','roles','role_permissions','user_roles','projects','project_members',
    'permission_overrides','audit_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

-- Append-only history
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER security_events_append_only BEFORE UPDATE OR DELETE ON security_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Constraints Prisma cannot express
ALTER TABLE companies ADD CONSTRAINT companies_fiscal_month CHECK (fiscal_year_start_month BETWEEN 1 AND 12);
ALTER TABLE companies ADD CONSTRAINT companies_tax_rate CHECK (default_tax_rate BETWEEN 0 AND 100);
ALTER TABLE users ADD CONSTRAINT users_email_lower CHECK (email = lower(email));
ALTER TABLE projects ADD CONSTRAINT projects_money CHECK (contract_value >= 0 AND initial_budget >= 0);
ALTER TABLE projects ADD CONSTRAINT projects_dates
  CHECK (expected_end_date IS NULL OR start_date IS NULL OR expected_end_date >= start_date);
CREATE UNIQUE INDEX permission_overrides_unique ON permission_overrides
  (user_id, permission, COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid));
