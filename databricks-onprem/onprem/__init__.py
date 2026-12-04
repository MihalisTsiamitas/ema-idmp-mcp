"""Direct access from Azure Databricks to on-premises SQL Server and file shares.

No Azure Data Factory, no Self-hosted Integration Runtime: the cluster talks to
the on-prem hosts over the same private network path (VPN/ExpressRoute) that
the Integration Runtime VM uses.
"""

from .net import check_many, tcp_check, parse_targets
from .sqlserver import SqlServerSource
from .fileshare import FileShare, parse_unc

__all__ = [
    "check_many",
    "tcp_check",
    "parse_targets",
    "SqlServerSource",
    "FileShare",
    "parse_unc",
]
