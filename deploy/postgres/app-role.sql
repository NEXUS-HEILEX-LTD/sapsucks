-- The role SAPSucks connects to PostgreSQL as. It can read and change rows and nothing else: it owns
-- nothing and cannot create, alter, drop or truncate anything.
--
-- Run this with psql after every migration, as the role that runs the migrations and owns the tables.
-- It is safe to repeat. Docker Compose does it in the app-role service; for managed PostgreSQL see
-- docs/PRODUCTION.md. APP_DB_PASSWORD must be set in the environment.

\getenv app_password APP_DB_PASSWORD

SELECT 'CREATE ROLE sapsucks_app' WHERE to_regrole('sapsucks_app') IS NULL \gexec
ALTER ROLE sapsucks_app LOGIN PASSWORD :'app_password';

-- By default every role may create temporary tables, and in databases that started before PostgreSQL 15
-- also tables in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO sapsucks_app', current_database()) \gexec

-- Start from nothing, so that rights someone added by hand do not stay.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sapsucks_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM sapsucks_app;
REVOKE ALL ON SCHEMA public FROM sapsucks_app;

GRANT USAGE ON SCHEMA public TO sapsucks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sapsucks_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO sapsucks_app;
-- The migration history belongs to the migrations.
REVOKE ALL ON TABLE _prisma_migrations FROM sapsucks_app;

-- Tables of later migrations: the running app can use them as soon as they exist.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sapsucks_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO sapsucks_app;

-- Two more defaults that only a superuser can change: every role may use the other databases and
-- create large objects. Managed databases keep them.
SELECT rolsuper AS is_superuser FROM pg_roles WHERE rolname = current_user \gset
\if :is_superuser
REVOKE ALL ON DATABASE postgres, template1 FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea) FROM PUBLIC;
\endif

-- Stop the deployment if the role can still do more, for example because it existed before as a
-- superuser, belongs to another role or owns a table.
DO $$
DECLARE
  app oid := 'sapsucks_app'::regrole;
  excess text;
BEGIN
  SELECT string_agg(problem, '; ') INTO excess FROM (
    SELECT 'it is a superuser or may manage roles, databases or replication' FROM pg_roles
    WHERE oid = app AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
    UNION ALL
    SELECT format('it belongs to the role %s', roleid::regrole) FROM pg_auth_members WHERE member = app
    UNION ALL
    SELECT 'it owns database objects' WHERE EXISTS (
      SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = app AND deptype = 'o'
    )
    UNION ALL
    SELECT 'it may create schemas or temporary tables'
    WHERE has_database_privilege(app, current_database(), 'CREATE, TEMPORARY')
    UNION ALL
    SELECT 'it may create objects in the public schema' WHERE has_schema_privilege(app, 'public', 'CREATE')
    UNION ALL
    SELECT format('it may truncate %s or add triggers or foreign keys to it', oid::regclass) FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
      AND has_table_privilege(app, oid, 'TRUNCATE, REFERENCES, TRIGGER')
  ) AS found (problem);

  IF excess IS NOT NULL THEN
    RAISE EXCEPTION 'sapsucks_app has more rights than the app may have: %', excess
      USING HINT = 'Remove these rights, or drop the role and deploy again.';
  END IF;
END
$$;
