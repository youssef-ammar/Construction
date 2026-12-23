DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expenses','client_payments']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

ALTER TABLE expenses ADD CONSTRAINT expense_amount CHECK (amount > 0);
ALTER TABLE client_payments ADD CONSTRAINT payment_amount CHECK (amount > 0);
ALTER TABLE employee_compensations ADD CONSTRAINT daily_rate_positive CHECK (daily_rate >= 0);
