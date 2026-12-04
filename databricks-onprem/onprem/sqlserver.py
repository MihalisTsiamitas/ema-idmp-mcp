"""Read on-prem SQL Server from Spark over JDBC.

The Microsoft SQL Server JDBC driver ships with Databricks Runtime, so nothing
needs installing on the cluster.
"""

from __future__ import annotations

from dataclasses import dataclass, field

DRIVER = "com.microsoft.sqlserver.jdbc.SQLServerDriver"
APP_NAME = "databricks-onprem"

_FORBIDDEN = set(";{}=")


def _check(name: str, value: str | None) -> None:
    if value is not None and _FORBIDDEN & set(value):
        raise ValueError(f"Το {name} δεν επιτρέπεται να περιέχει ; {{ }} ή =: {value!r}")


@dataclass
class SqlServerSource:
    """One SQL Server database.

    auth:
      * ``"sql"``  - SQL Server login (user / password).
      * ``"ntlm"`` - Windows / domain account from Linux via NTLM
        (user without the domain, plus ``domain``, e.g. ``"CORP"``).

    Named instances: give ``instance`` and leave ``port`` empty only if UDP 1434
    (SQL Browser) is reachable from Databricks. Prefer a fixed ``port``: when
    both are given the driver uses the port and ignores the instance.
    """

    host: str
    database: str
    user: str
    password: str = field(repr=False)
    port: int | None = None
    instance: str | None = None
    auth: str = "sql"
    domain: str | None = None
    encrypt: bool = True
    trust_server_certificate: bool = True
    login_timeout: int = 15

    def __post_init__(self) -> None:
        if not self.host:
            raise ValueError("Λείπει το host")
        if not self.database:
            raise ValueError("Λείπει το database")
        if self.auth not in ("sql", "ntlm"):
            raise ValueError("Το auth πρέπει να είναι 'sql' ή 'ntlm'")
        if self.auth == "ntlm" and not self.domain:
            raise ValueError("Με auth='ntlm' χρειάζεται και domain (π.χ. 'CORP')")
        for name in ("host", "database", "instance", "domain"):
            _check(name, getattr(self, name))
        if "\\" in self.host:
            raise ValueError(
                "Βάλε το named instance στο πεδίο instance, όχι μέσα στο host "
                "(SERVER\\INSTANCE)."
            )

    # -- connection --------------------------------------------------------

    def jdbc_url(self) -> str:
        server = self.host
        if self.instance:
            server += "\\" + self.instance
            if self.port:
                server += f":{self.port}"
        else:
            server += f":{self.port or 1433}"

        props = [
            f"databaseName={self.database}",
            f"encrypt={str(self.encrypt).lower()}",
            f"trustServerCertificate={str(self.trust_server_certificate).lower()}",
            f"loginTimeout={self.login_timeout}",
            f"applicationName={APP_NAME}",
        ]
        if self.auth == "ntlm":
            props += [
                "integratedSecurity=true",
                "authenticationScheme=NTLM",
                f"domain={self.domain}",
            ]
        return f"jdbc:sqlserver://{server};" + ";".join(props)

    def options(self) -> dict[str, str]:
        """Spark JDBC options, credentials included."""
        return {
            "url": self.jdbc_url(),
            "driver": DRIVER,
            "user": self.user,
            "password": self.password,
        }

    def reader(self, spark, fetchsize: int = 10_000):
        r = spark.read.format("jdbc")
        for key, value in self.options().items():
            r = r.option(key, value)
        return r.option("fetchsize", str(fetchsize))

    # -- reads -------------------------------------------------------------

    def read_query(self, spark, query: str, fetchsize: int = 10_000):
        """Run a SELECT on the server (pushdown) and return a DataFrame."""
        return self.reader(spark, fetchsize).option("query", query).load()

    def read_table(
        self,
        spark,
        table: str,
        *,
        partition_column: str | None = None,
        lower_bound: int | str | None = None,
        upper_bound: int | str | None = None,
        num_partitions: int | None = None,
        fetchsize: int = 10_000,
    ):
        """Read a whole table, e.g. ``"dbo.Customers"``.

        For big tables give a numeric or date ``partition_column`` with its
        bounds and ``num_partitions``: Spark then opens that many parallel
        connections, each reading one slice. Keep ``num_partitions`` low
        (4-8) so the production server is not overloaded.
        """
        r = self.reader(spark, fetchsize).option("dbtable", table)
        parts = (partition_column, lower_bound, upper_bound, num_partitions)
        if any(p is not None for p in parts):
            if any(p is None for p in parts):
                raise ValueError(
                    "Για παράλληλο διάβασμα χρειάζονται και τα 4: partition_column, "
                    "lower_bound, upper_bound, num_partitions"
                )
            r = (
                r.option("partitionColumn", partition_column)
                .option("lowerBound", str(lower_bound))
                .option("upperBound", str(upper_bound))
                .option("numPartitions", str(num_partitions))
            )
        return r.load()

    def list_tables(self, spark):
        """Tables and views of the database (INFORMATION_SCHEMA)."""
        return self.read_query(
            spark,
            "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE "
            "FROM INFORMATION_SCHEMA.TABLES",
        ).orderBy("TABLE_SCHEMA", "TABLE_NAME")

    def ping(self, spark) -> dict:
        """One-row query that proves login + database access, with server info."""
        row = self.read_query(
            spark,
            "SELECT @@SERVERNAME AS server_name, DB_NAME() AS database_name, "
            "SUSER_SNAME() AS login_name, CAST(SERVERPROPERTY('ProductVersion') "
            "AS nvarchar(128)) AS product_version",
        ).first()
        return row.asDict()


def credentials_from_secrets(
    dbutils, scope: str, user_key: str = "sql-user", password_key: str = "sql-password"
) -> tuple[str, str]:
    """Read user / password from a Databricks secret scope."""
    return dbutils.secrets.get(scope, user_key), dbutils.secrets.get(scope, password_key)
