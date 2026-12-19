-- Run as sapsucks_app. Proves that the role can work with rows, also in a table that a later migration
-- created (later_migration, made by the owner beforehand), and that PostgreSQL refuses everything else.

INSERT INTO later_migration (note) VALUES ('a row');
UPDATE later_migration SET note = 'a changed row';
DELETE FROM later_migration;

DO $$
DECLARE
  owner text := (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users');
  statement text;
BEGIN
  FOREACH statement IN ARRAY ARRAY[
    'CREATE TABLE stray (id integer)',
    'CREATE TEMPORARY TABLE stray (id integer)',
    'CREATE VIEW stray AS SELECT 1',
    'CREATE SCHEMA stray',
    'CREATE FUNCTION stray() RETURNS integer LANGUAGE sql AS ''SELECT 1''',
    'CREATE INDEX stray ON users (name)',
    'CREATE ROLE stray',
    'CREATE EXTENSION pgcrypto',
    'ALTER TABLE users ADD COLUMN stray integer',
    -- The triggers that keep journals balanced must stay on.
    'ALTER TABLE fin_journals DISABLE TRIGGER ALL',
    'SET session_replication_role = replica',
    'ALTER ROLE sapsucks_app SUPERUSER',
    format('SET ROLE %I', owner),
    'DROP TABLE audit_logs',
    'DROP FUNCTION enforce_fin_journal_line_totals() CASCADE',
    'DROP SCHEMA public CASCADE',
    'TRUNCATE audit_logs',
    'TRUNCATE later_migration',
    'SELECT * FROM _prisma_migrations',
    'SELECT * FROM pg_authid',
    'SELECT pg_read_file(''/etc/passwd'')',
    'COPY users TO PROGRAM ''cat'''
  ] LOOP
    BEGIN
      EXECUTE statement;
      RAISE EXCEPTION 'The app role was allowed to run: %', statement;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Refused: %', statement;
    END;
  END LOOP;

  IF EXISTS (SELECT FROM pg_tables WHERE tableowner = current_user) THEN
    RAISE EXCEPTION 'The app role owns a table';
  END IF;
END
$$;
