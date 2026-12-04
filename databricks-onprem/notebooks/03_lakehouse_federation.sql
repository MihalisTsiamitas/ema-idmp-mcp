-- Databricks notebook source
-- MAGIC %md
-- MAGIC # 03 · On-prem SQL Server ως catalog στο Unity Catalog (Lakehouse Federation)
-- MAGIC
-- MAGIC Αντί για JDBC σε κάθε notebook: ορίζεις **μία φορά** σύνδεση και catalog, και μετά
-- MAGIC όλοι γράφουν απλή SQL, π.χ. `SELECT * FROM onprem_erp.dbo.customers`.
-- MAGIC Τα queries εκτελούνται live στον SQL Server, χωρίς αντιγραφή δεδομένων.
-- MAGIC
-- MAGIC Προαπαιτούμενα:
-- MAGIC * Unity Catalog, και δικαίωμα `CREATE CONNECTION` στο metastore
-- MAGIC * το 00 να δείχνει OK για τον SQL Server
-- MAGIC * classic cluster ή pro/classic SQL warehouse (το serverless θέλει NCC + Private Link, βλ. README)
-- MAGIC
-- MAGIC Άλλαξε host, βάση και ονόματα πριν το τρέξεις.

-- COMMAND ----------

CREATE CONNECTION IF NOT EXISTS onprem_sqlserver01 TYPE sqlserver
OPTIONS (
  host 'sqlserver01.corp.local',
  port '1433',
  user secret ('onprem', 'sql-user'),
  password secret ('onprem', 'sql-password'),
  trustServerCertificate 'true'
);

-- COMMAND ----------

CREATE FOREIGN CATALOG IF NOT EXISTS onprem_erp
USING CONNECTION onprem_sqlserver01
OPTIONS (database 'ERP');

-- COMMAND ----------

-- MAGIC %md ## Δικαιώματα: ποιοι βλέπουν το catalog

-- COMMAND ----------

-- GRANT USE CATALOG, USE SCHEMA, SELECT ON CATALOG onprem_erp TO `data-team`;

-- COMMAND ----------

-- MAGIC %md ## Δοκιμή

-- COMMAND ----------

SHOW SCHEMAS IN onprem_erp;

-- COMMAND ----------

-- SHOW TABLES IN onprem_erp.dbo;
-- SELECT * FROM onprem_erp.dbo.customers LIMIT 10;
