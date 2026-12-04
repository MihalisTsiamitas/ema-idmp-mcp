# Databricks notebook source
# MAGIC %md
# MAGIC # 02 · On-prem file share → Unity Catalog Volume (χωρίς ADF)
# MAGIC
# MAGIC Το Spark δεν διαβάζει paths `\\server\share`. Εδώ τα αρχεία αντιγράφονται μέσω SMB
# MAGIC (`smbprotocol`, καθαρή Python) σε ένα **Volume** και από εκεί διαβάζονται κανονικά.
# MAGIC
# MAGIC Secrets στο scope: `smb-user`, `smb-password` (README §2).
# MAGIC Το Volume πρέπει να υπάρχει: `CREATE VOLUME catalog.schema.onprem_files`.
# MAGIC
# MAGIC Μέσω relay στο VM (Plan B): στο `unc_dir` βάλε την IP του VM αντί για τον file server,
# MAGIC π.χ. `\\10.10.0.4\Share\Exports`, και στο `smb_port` την πόρτα του relay.

# COMMAND ----------

# MAGIC %pip install -q smbprotocol openpyxl

# COMMAND ----------

import os, sys

sys.path.insert(0, os.path.abspath(".."))

from onprem.fileshare import FileShare, parse_unc

dbutils.widgets.text("unc_dir", r"\\fileserver01\Share\Exports", "Φάκελος UNC")
dbutils.widgets.text("pattern", "*.csv", "Φίλτρο αρχείων (glob)")
dbutils.widgets.dropdown("recursive", "false", ["false", "true"], "Και υποφάκελοι")
dbutils.widgets.text("smb_port", "445", "Πόρτα SMB (10445 κ.λπ. μέσω relay)")
dbutils.widgets.text("domain", "CORP", "Domain")
dbutils.widgets.text("secret_scope", "onprem", "Secret scope")
dbutils.widgets.text("volume_dir", "/Volumes/main/onprem/onprem_files/exports", "Προορισμός (Volume)")

# COMMAND ----------

w = dbutils.widgets.get
server, share, _ = parse_unc(w("unc_dir"))

fs = FileShare(
    server=server,
    username=dbutils.secrets.get(w("secret_scope"), "smb-user"),
    password=dbutils.secrets.get(w("secret_scope"), "smb-password"),
    domain=w("domain") or None,
    port=int(w("smb_port")),
)
fs

# COMMAND ----------

# MAGIC %md ## 1. Τι αρχεία υπάρχουν

# COMMAND ----------

files = fs.list(w("unc_dir"), w("pattern"), recursive=w("recursive") == "true")
print(f"{len(files)} αρχεία")
if files:
    display(spark.createDataFrame([(f["relative"], f["size"], f["modified"]) for f in files],
                                  "relative string, size long, modified timestamp"))

# COMMAND ----------

# MAGIC %md ## 2. Αντιγραφή στο Volume (μόνο όσα άλλαξαν)

# COMMAND ----------

copied = fs.sync_to_volume(w("unc_dir"), w("volume_dir"), w("pattern"),
                           recursive=w("recursive") == "true")
print(f"Αντιγράφηκαν: {sum(c['action'] == 'copied' for c in copied)}, "
      f"αμετάβλητα: {sum(c['action'] == 'skipped' for c in copied)}")

# COMMAND ----------

# MAGIC %md ## 3. Διάβασμα με Spark

# COMMAND ----------

if files and w("pattern").lower().endswith(".csv"):
    df = (spark.read.option("header", "true").option("inferSchema", "true")
          .csv(w("volume_dir")))
    display(df.limit(100))

# COMMAND ----------

# MAGIC %md ## Excel κατευθείαν από το share (χωρίς αντιγραφή)

# COMMAND ----------

# import pandas as pd
# with fs.open(r"\\fileserver01\Share\Exports\report.xlsx") as fh:
#     pdf = pd.read_excel(fh, sheet_name=0)
# display(spark.createDataFrame(pdf))
