# Databricks notebook source
# MAGIC %md
# MAGIC # 00 · Έλεγχος δικτύου: φτάνει το cluster στις on-prem βάσεις;
# MAGIC
# MAGIC Τρέξε αυτό **πρώτο**. Ελέγχει DNS και TCP από το cluster προς κάθε host:port,
# MAGIC και λέει σε ποιο σημείο κόβεται η σύνδεση.
# MAGIC
# MAGIC * `1433` → SQL Server (ή η σταθερή πόρτα του named instance)
# MAGIC * `445`  → Windows file share (SMB)
# MAGIC
# MAGIC Βάλε στη λίστα και το **VM του Integration Runtime**: αν το VM φαίνεται αλλά οι βάσεις όχι,
# MAGIC το Databricks έχει δίκτυο προς το Azure VNet αλλά όχι route προς το on-prem. Τότε δες
# MAGIC το Plan B στο README (relay μέσω του VM).
# MAGIC
# MAGIC Χρειάζεται **classic cluster** (όχι serverless), σε workspace με VNet injection.

# COMMAND ----------

import os, sys

sys.path.insert(0, os.path.abspath(".."))  # the databricks-onprem folder of the Git folder

from onprem.net import parse_targets, check_many, local_network_info

dbutils.widgets.text(
    "targets",
    "sqlserver01.corp.local:1433, fileserver01.corp.local:445",
    "host:port, χωρισμένα με κόμμα",
)
dbutils.widgets.text("timeout_sec", "3", "Timeout (sec)")

# COMMAND ----------

# MAGIC %md ## Από πού βγαίνει το cluster
# MAGIC Δώσε αυτή την IP / το subnet της στην ομάδα infra για τους κανόνες firewall.

# COMMAND ----------

info = local_network_info()
print(f"Driver hostname : {info['hostname']}")
print(f"Driver IP       : {info['ip']}")
print(f"DNS servers     : {', '.join(info['dns_servers']) or '-'}")

# COMMAND ----------

# MAGIC %md ## DNS + TCP ανά host

# COMMAND ----------

targets = parse_targets(dbutils.widgets.get("targets"))
results = check_many(targets, timeout=float(dbutils.widgets.get("timeout_sec")))

display(spark.createDataFrame(
    [(r["host"], r["port"], r["ip"], r["status"], r["latency_ms"], r["hint"], r["error"]) for r in results],
    "host string, port int, ip string, status string, latency_ms double, hint string, error string",
))

failed = [r for r in results if not r["ok"]]
print("Όλα OK: συνέχισε στο 01 / 02 / 03." if not failed
      else f"{len(failed)} από {len(results)} δεν απαντούν: δες τη στήλη hint.")
