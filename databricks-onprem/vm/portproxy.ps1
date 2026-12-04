<#
.SYNOPSIS
  Plan B: the Integration Runtime VM as a TCP relay from Databricks to on-prem.

.DESCRIPTION
  Use this ONLY if notebook 00 shows that Databricks reaches the VM but not the
  on-prem hosts (typically: the on-prem side has no route back to the
  Databricks subnets, or its firewall only allows the VM's IP).

  It is a one-off Windows setting (netsh portproxy), not a program: nothing runs
  on the VM afterwards and the Integration Runtime service is not touched.
  Databricks then connects to <VM-IP>:<ListenPort> instead of the on-prem host.

  Run as Administrator on the VM. The firewall rule only lets the Databricks
  subnets in.

.EXAMPLE
  # SQL Server: Databricks -> VM:11433 -> sqlserver01:1433
  .\portproxy.ps1 -ListenPort 11433 -TargetHost sqlserver01.corp.local -TargetPort 1433 `
                  -AllowFrom 10.20.0.0/24,10.20.1.0/24

.EXAMPLE
  # File share: Databricks -> VM:10445 -> fileserver01:445
  # (445 is taken by the VM's own SMB server, so use another port;
  #  in notebook 02 pass port=10445 to FileShare)
  .\portproxy.ps1 -ListenPort 10445 -TargetHost fileserver01.corp.local -TargetPort 445 `
                  -AllowFrom 10.20.0.0/24,10.20.1.0/24

.EXAMPLE
  .\portproxy.ps1 -List
  .\portproxy.ps1 -Remove -ListenPort 11433
#>
[CmdletBinding(DefaultParameterSetName = "Add")]
param(
    [Parameter(ParameterSetName = "Add", Mandatory)]
    [Parameter(ParameterSetName = "Remove", Mandatory)]
    [ValidateRange(1, 65535)] [int] $ListenPort,

    [Parameter(ParameterSetName = "Add", Mandatory)] [string] $TargetHost,
    [Parameter(ParameterSetName = "Add", Mandatory)] [ValidateRange(1, 65535)] [int] $TargetPort,

    # Databricks host + container subnets (CIDR). Required: never open to everyone.
    [Parameter(ParameterSetName = "Add", Mandatory)] [string[]] $AllowFrom,

    [Parameter(ParameterSetName = "Remove", Mandatory)] [switch] $Remove,
    [Parameter(ParameterSetName = "List", Mandatory)] [switch] $List
)

$ErrorActionPreference = "Stop"
$ruleName = { param($p) "databricks-onprem relay $p" }

if ($List) {
    netsh interface portproxy show v4tov4
    Get-NetFirewallRule -DisplayName "databricks-onprem relay *" -ErrorAction SilentlyContinue |
        Select-Object DisplayName, Enabled, Direction, Action
    return
}

if ($Remove) {
    netsh interface portproxy delete v4tov4 listenport=$ListenPort listenaddress=0.0.0.0
    Remove-NetFirewallRule -DisplayName (& $ruleName $ListenPort) -ErrorAction SilentlyContinue
    Write-Host "Removed relay on port $ListenPort."
    return
}

# portproxy needs the IP Helper service.
Set-Service iphlpsvc -StartupType Automatic
Start-Service iphlpsvc

# Fail early if the VM itself cannot reach the target.
$probe = Test-NetConnection -ComputerName $TargetHost -Port $TargetPort -WarningAction SilentlyContinue
if (-not $probe.TcpTestSucceeded) {
    throw "The VM cannot reach ${TargetHost}:${TargetPort} itself; a relay would not help."
}
# Resolve once so the relay does not depend on DNS at connect time.
$targetIp = $probe.RemoteAddress.IPAddressToString

netsh interface portproxy add v4tov4 listenport=$ListenPort listenaddress=0.0.0.0 `
    connectport=$TargetPort connectaddress=$targetIp | Out-Null

Remove-NetFirewallRule -DisplayName (& $ruleName $ListenPort) -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName (& $ruleName $ListenPort) -Direction Inbound -Action Allow `
    -Protocol TCP -LocalPort $ListenPort -RemoteAddress $AllowFrom | Out-Null

Write-Host "Relay ready: <this VM's IP>:$ListenPort -> $TargetHost ($targetIp):$TargetPort"
Write-Host "Allowed from: $($AllowFrom -join ', ')"
Write-Host "If the target IP changes, run this script again."
