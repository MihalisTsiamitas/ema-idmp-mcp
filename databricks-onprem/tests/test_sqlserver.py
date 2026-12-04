import pytest

from onprem.sqlserver import DRIVER, SqlServerSource, credentials_from_secrets


def src(**kw):
    base = dict(host="sql01.corp.local", database="ERP", user="reader", password="s3cret")
    base.update(kw)
    return SqlServerSource(**base)


def test_default_url_sql_auth():
    assert src().jdbc_url() == (
        "jdbc:sqlserver://sql01.corp.local:1433;databaseName=ERP;encrypt=true;"
        "trustServerCertificate=true;loginTimeout=15;applicationName=databricks-onprem"
    )


def test_custom_port():
    assert src(port=14330).jdbc_url().startswith("jdbc:sqlserver://sql01.corp.local:14330;")


def test_named_instance_without_port_uses_browser():
    assert src(instance="PROD").jdbc_url().startswith("jdbc:sqlserver://sql01.corp.local\\PROD;")


def test_named_instance_with_port_keeps_both():
    url = src(instance="PROD", port=50123).jdbc_url()
    assert url.startswith("jdbc:sqlserver://sql01.corp.local\\PROD:50123;")


def test_ntlm_adds_domain_properties():
    url = src(auth="ntlm", domain="CORP").jdbc_url()
    assert "integratedSecurity=true" in url
    assert "authenticationScheme=NTLM" in url
    assert url.endswith(";domain=CORP")


def test_strict_certificate_validation():
    url = src(trust_server_certificate=False).jdbc_url()
    assert "trustServerCertificate=false" in url


def test_password_not_in_repr_or_url():
    s = src()
    assert "s3cret" not in repr(s)
    assert "s3cret" not in s.jdbc_url()
    assert s.options()["password"] == "s3cret"


@pytest.mark.parametrize(
    "kw",
    [
        dict(host=""),
        dict(database=""),
        dict(auth="kerberos"),
        dict(auth="ntlm"),  # domain missing
        dict(database="ERP;encrypt=false"),
        dict(host="sql01\\PROD"),
    ],
)
def test_validation(kw):
    with pytest.raises(ValueError):
        src(**kw)


class FakeReader:
    def __init__(self):
        self.opts = {}
        self.fmt = None

    def format(self, fmt):
        self.fmt = fmt
        return self

    def option(self, k, v):
        self.opts[k] = v
        return self

    def load(self):
        return self


class FakeSpark:
    def __init__(self):
        self.read = FakeReader()


def test_read_table_options():
    spark = FakeSpark()
    r = src().read_table(spark, "dbo.Customers")
    assert r.fmt == "jdbc"
    assert r.opts["driver"] == DRIVER
    assert r.opts["dbtable"] == "dbo.Customers"
    assert r.opts["fetchsize"] == "10000"
    assert "partitionColumn" not in r.opts


def test_read_table_partitioned():
    spark = FakeSpark()
    r = src().read_table(
        spark, "dbo.Big", partition_column="ID", lower_bound=1, upper_bound=1000, num_partitions=4
    )
    assert r.opts["partitionColumn"] == "ID"
    assert r.opts["lowerBound"] == "1"
    assert r.opts["upperBound"] == "1000"
    assert r.opts["numPartitions"] == "4"


def test_read_table_partial_partition_args_rejected():
    with pytest.raises(ValueError):
        src().read_table(FakeSpark(), "dbo.Big", partition_column="ID")


def test_read_query():
    r = src().read_query(FakeSpark(), "SELECT 1")
    assert r.opts["query"] == "SELECT 1"
    assert "dbtable" not in r.opts


def test_credentials_from_secrets():
    class Secrets:
        def get(self, scope, key):
            return f"{scope}/{key}"

    class DbUtils:
        secrets = Secrets()

    assert credentials_from_secrets(DbUtils(), "onprem") == ("onprem/sql-user", "onprem/sql-password")
