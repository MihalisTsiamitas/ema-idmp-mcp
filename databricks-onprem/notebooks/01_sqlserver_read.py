# Databricks notebook source
# MAGIC %md
# MAGIC # 01 · On-prem SQL Server → DataFrame (χωρίς ADF)
# MAGIC
# MAGIC Απευθείας JDBC από το cluster στον SQL Server. Ο driver του SQL Server υπάρχει ήδη στο
# MAGIC Databricks Runtime.
# MAGIC
# MAGIC **Credentials:** μόνο από secret scope, ποτέ γραμμένα στο notebook. Στήσιμο: README §2.
# MAGIC Προτείνεται login **μόνο για ανάγνωση** (db_datareader).
# MAGIC
# MAGIC | auth | τι σημαίνει |
# MAGIC |---|---|
# MAGIC | `sql`  | SQL Server login |
# MAGIC | `ntlm` | λογαριασμός domain (π.χ. service account), χρειάζεται και `domain` |

# COMMAND ----------

import os, sys

sys.path.insert(0, os.path.abspath(".."))

from onprem.sqlserver import SqlServerSource, credentials_from_secrets

dbutils.widgets.text("host", "sqlserver01.corp.local", "Host ή IP")
dbutils.widgets.text("port", "1433", "Πόρτα (κενό = μέσω instance)")
dbutils.widgets.text("instance", "", "Named instance (προαιρετικό)")
dbutils.widgets.text("database", "", "Βάση")
dbutils.widgets.dropdown("auth", "sql", ["sql", "ntlm"], "Auth")
dbutils.widgets.text("domain", "", "Domain (μόνο για ntlm)")
dbutils.widgets.text("secret_scope", "onprem", "Secret scope")
dbutils.widgets.text("table", "", "Πίνακας, π.χ. dbo.Customers")
dbutils.widgets.text("target_table", "", "Αποθήκευση σε Delta (catalog.schema.table, κενό = όχι)")

# COMMAND ----------

w = dbutils.widgets.get
user, password = credentials_from_secrets(dbutils, w("secret_scope"))

src = SqlServerSource(
    host=w("host"),
    port=int(w("port")) if w("port").strip() else None,
    instance=w("instance") or None,
    database=w("database"),
    auth=w("auth"),
    domain=w("domain") or None,
    user=user,
    password=password,
)
print(src)  # the password is not printed
print(src.jdbc_url())

# COMMAND ----------

# MAGIC %md ## 1. Σύνδεση: ποιος server, ποια βάση, με ποιον χρήστη

# COMMAND ----------

src.ping(spark)

# COMMAND ----------

# MAGIC %md ## 2. Τι πίνακες υπάρχουν

# COMMAND ----------

display(src.list_tables(spark))

# COMMAND ----------

# MAGIC %md ## 3. Διάβασμα πίνακα

# COMMAND ----------

table = w("table")
if table:
    df = src.read_table(spark, table)
    display(df.limit(100))
else:
    print("Συμπλήρωσε το widget 'table'.")

# COMMAND ----------

# MAGIC %md ## 4. Δικό σου query (εκτελείται στον SQL Server)
# MAGIC Το φιλτράρισμα γίνεται στον server, οπότε στο cluster έρχονται μόνο οι γραμμές που χρειάζεσαι.

# COMMAND ----------

query = """
SELECT TOP 100 *
FROM INFORMATION_SCHEMA.COLUMNS
ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION
"""
display(src.read_query(spark, query))

# COMMAND ----------

# MAGIC %md ## 5. Μεγάλοι πίνακες: παράλληλο διάβασμα
# MAGIC Δώσε αριθμητική στήλη (π.χ. ID) με min/max. Κράτα τα partitions χαμηλά (4–8) για να μη
# MAGIC φορτωθεί ο server παραγωγής.

# COMMAND ----------

# bounds = src.read_query(spark, "SELECT MIN(ID) AS lo, MAX(ID) AS hi FROM dbo.BigTable").first()
# big = src.read_table(spark, "dbo.BigTable",
#                      partition_column="ID", lower_bound=bounds.lo, upper_bound=bounds.hi,
#                      num_partitions=8)
# display(big.limit(100))

# COMMAND ----------

# MAGIC %md ## 6. Αποθήκευση σε Delta (προαιρετικό)

# COMMAND ----------

target = w("target_table")
if table and target:
    (src.read_table(spark, table)
        .write.mode("overwrite").option("overwriteSchema", "true")
        .saveAsTable(target))
    print(f"Γράφτηκε: {target}")
else:
    print("Παράλειψη: χρειάζονται τα widgets 'table' και 'target_table'.")
