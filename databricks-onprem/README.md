# databricks-onprem: on-prem βάσεις από Databricks, χωρίς Azure Data Factory

Notebooks και μια μικρή βιβλιοθήκη Python για να διαβάζεις **on-prem SQL Server** και
**Windows file shares** κατευθείαν από notebook του Azure Databricks. Δεν περνάς από
pipelines του ADF ούτε από το Self-hosted Integration Runtime.

## Γιατί δεν «καλούμε» το Integration Runtime

Το Self-hosted Integration Runtime **δεν ανοίγει κανένα API**. Είναι
agent που μόνο **ρωτάει το ADF** αν έχει δουλειά για να τρέξει (outbound σύνδεση).
Κανείς άλλος δεν μπορεί να του στείλει δουλειά, ούτε το Databricks. Αυτό που κάνει
το IR χρήσιμο είναι η **θέση του στο δίκτυο**: το VM του φτάνει στις on-prem βάσεις.

Γι' αυτό εδώ δίνουμε στο **cluster του Databricks την ίδια δικτυακή διαδρομή** που έχει
το VM του IR, και το notebook μιλά απευθείας στη βάση:

```
Σήμερα:   Databricks ◄── POST ── ADF pipeline ── SHIR (VM) ──► SQL Server / file share

Εδώ:      Databricks notebook ───────── VNet / VPN ─────────► SQL Server  :1433
                                                    └───────► file share  :445

Plan B:   Databricks notebook ──► VM του IR (portproxy) ──► SQL Server / file share
```

Το ADF και το IR δεν αλλάζουν. Μπορούν να τρέχουν παράλληλα μέχρι να γίνει η μετάβαση.

## Περιεχόμενα

| Αρχείο | Τι κάνει |
|---|---|
| `notebooks/00_connectivity_check.py` | **Τρέξε πρώτο.** Ελέγχει DNS και TCP προς κάθε host:port και λέει πού κόβεται η σύνδεση. Δείχνει επίσης την IP του cluster για τους κανόνες firewall. |
| `notebooks/01_sqlserver_read.py` | SQL Server → DataFrame μέσω JDBC: ping, λίστα πινάκων, πίνακας, δικό σου query, παράλληλο διάβασμα, αποθήκευση σε Delta. SQL login ή domain account (NTLM). |
| `notebooks/02_fileshare_to_volume.py` | `\\server\share` → Unity Catalog Volume μέσω SMB (αντιγράφει μόνο όσα άλλαξαν), μετά Spark. Excel κατευθείαν από το share. |
| `notebooks/03_lakehouse_federation.sql` | Ο SQL Server ως **catalog** στο Unity Catalog: `SELECT * FROM onprem_erp.dbo.x`, live, χωρίς αντιγραφή δεδομένων. |
| `onprem/` | Η βιβλιοθήκη που χρησιμοποιούν τα notebooks (`net`, `sqlserver`, `fileshare`). |
| `vm/portproxy.ps1` | **Plan B:** κάνει το VM του IR relay (ρύθμιση `netsh`, όχι πρόγραμμα), αν δεν μπορεί να ανοίξει απευθείας δρόμος. |
| `tests/` | Unit tests (pytest), χωρίς να χρειάζονται Databricks ή on-prem. |

## 1. Τι ζητάμε από την ομάδα infra

Χωρίς αυτά δεν δουλεύει τίποτα. Το notebook 00 δείχνει ποιο λείπει.

1. **Δίκτυο του Databricks.** Το workspace να είναι σε **VNet injection** (ή, για managed
   VNet, peering του managed VNet). Θέλουμε τα CIDR των δύο subnets (host και container).
2. **Peering** του VNet του Databricks με το VNet του VM του IR, ή με το hub που έχει
   το VPN/ExpressRoute gateway (*allow gateway transit* στο hub, *use remote gateways*
   στο VNet του Databricks).
3. **Route προς τα πίσω από το on-prem.** Το VPN/ExpressRoute να ανακοινώνει και τα subnets
   του Databricks, όχι μόνο το subnet του VM. Αυτό λείπει πιο συχνά από όλα: το
   VM φτάνει στις βάσεις, το Databricks δεν φτάνει.
4. **Firewall on-prem:** TCP **1433** (ή η σταθερή πόρτα κάθε instance) προς τους SQL
   Server και TCP **445** προς τους file servers, **μόνο** από τα subnets του Databricks.
5. **DNS:** τα on-prem ονόματα (π.χ. `*.corp.local`) να λύνονται από το VNet του
   Databricks: custom DNS στο VNet ή κανόνας forwarding στο Azure DNS Private Resolver.
   Μέχρι τότε δουλεύουν και IPs.
6. **Λογαριασμοί μόνο για ανάγνωση:** SQL login με `db_datareader` (ή domain service
   account), και read-only δικαίωμα στα shares.

Compute: **classic cluster** (ή pro/classic SQL warehouse για το 03). Το serverless
compute δεν βγαίνει στο VNet σας. Χρειάζεται Network Connectivity Configuration και
Private Link, οπότε άφησέ το για αργότερα.

## 2. Secrets (μία φορά)

Τα credentials **ποτέ** μέσα σε notebook. Με το Databricks CLI:

```bash
databricks secrets create-scope onprem
databricks secrets put-secret onprem sql-user       # ζητάει την τιμή
databricks secrets put-secret onprem sql-password
databricks secrets put-secret onprem smb-user       # για το 02
databricks secrets put-secret onprem smb-password
```

Εναλλακτικά, scope που διαβάζει από Azure Key Vault. Τα ονόματα των keys είναι τα παραπάνω.

## 3. Εκτέλεση

1. Στο Databricks: **Workspace → Create → Git folder** με το URL αυτού του repo.
2. Άνοιξε `databricks-onprem/notebooks/00_connectivity_check`, δώσε τους hosts
   στο widget `targets` και τρέξε. Η στήλη `hint` λέει τι λείπει.
3. Όταν όλα είναι OK: `01` για SQL Server, `02` για file shares, `03` για το Federation.
4. Για τακτική εκτέλεση (αντί για τα triggers του ADF): **Workflows → Jobs** με το
   notebook και schedule. Τα widgets γίνονται παράμετροι του job.

Τα notebooks κάνουν `sys.path.insert(0, "..")`, οπότε το `import onprem` δουλεύει χωρίς
εγκατάσταση. Θέλει Databricks Runtime 14+ μέσα σε Git folder.

## 4. Plan B: relay μέσω του VM του Integration Runtime

Αν το 00 δείχνει ότι **το VM απαντά αλλά οι βάσεις όχι** (συνήθως λείπει το 3 ή το 4
από την ενότητα 1), το VM, που ήδη βλέπει τις βάσεις, γίνεται ενδιάμεσος σταθμός:

```powershell
# Στο VM, ως Administrator. AllowFrom = τα subnets του Databricks.
.\portproxy.ps1 -ListenPort 11433 -TargetHost sqlserver01.corp.local -TargetPort 1433 -AllowFrom 10.20.0.0/24,10.20.1.0/24
.\portproxy.ps1 -ListenPort 10445 -TargetHost fileserver01.corp.local -TargetPort 445  -AllowFrom 10.20.0.0/24,10.20.1.0/24
```

Μετά, στα notebooks: host = IP του VM, port = `11433` (SQL) ή `smb_port = 10445` με
`unc_dir = \\<IP του VM>\Share\...` (file share). Το TLS του SQL Server δουλεύει με
`trustServerCertificate=true` (προεπιλογή), γιατί το όνομα δεν ταιριάζει πια με το
πιστοποιητικό. Το SMB μέσω relay θέλει NTLM, που είναι ήδη η προεπιλογή εκτός domain.

Μειονέκτημα: όλη η κίνηση περνά από ένα VM, και όταν το VM είναι κλειστό σταματούν και
τα notebooks, όπως σταματά σήμερα και το IR. Γι' αυτό είναι Plan B.

## 5. Ασφάλεια

* Μόνο λογαριασμοί read-only. Όλα τα notebooks μόνο διαβάζουν από τις πηγές.
* Credentials μόνο από secret scope. Το `SqlServerSource` δεν τυπώνει το password.
* Firewall ανοιχτό μόνο από τα subnets του Databricks, ποτέ `Any`.
* Για παράλληλο διάβασμα κράτα `num_partitions` 4–8, ώστε να μη φορτώνεται ο
  production SQL Server.
* `trustServerCertificate=true` σημαίνει ότι το πιστοποιητικό δεν ελέγχεται. Αν οι SQL
  Server έχουν πιστοποιητικό από την εσωτερική CA, βάλε `trust_server_certificate=False`.

## 6. Tests (τοπικά)

```bash
pip install pytest
cd databricks-onprem && python -m pytest -q
```

Το SMB στα tests είναι fake, άρα δεν χρειάζεται `smbprotocol` ούτε δίκτυο.
