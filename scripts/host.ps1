<#
  One-Click Migration - PowerShell session host.
  One long-lived process per tenant session (source, target, source-spo, target-spo).
  The server writes one JSON line per job on stdin: {"id":"...","b64":"<UTF-8 script, base64>"}
  The host answers on stdout with tagged lines:
    @@OC@@OUT@@<id>@@<text>      any output, warning, information or error text
    @@OC@@RES@@<id>@@<json>      a result object passed to OC-Result
    @@OC@@END@@<id>@@ok|err@@<message>
  Secrets are never written to disk by this host.
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$global:OC_JobId = ''
function global:OC-Write([string]$tag, [string]$text) {
  $clean = ($text -replace "`r", '') -split "`n"
  foreach ($l in $clean) { [Console]::Out.WriteLine("@@OC@@$tag@@$($global:OC_JobId)@@$l") }
  [Console]::Out.Flush()
}
function global:OC-Log([string]$text) { OC-Write 'OUT' $text }
function global:OC-Result($obj) {
  $json = $obj | ConvertTo-Json -Depth 8 -Compress
  [Console]::Out.WriteLine("@@OC@@RES@@$($global:OC_JobId)@@$json")
  [Console]::Out.Flush()
}

[Console]::Out.WriteLine("@@OC@@READY@@-@@$($PSVersionTable.PSVersion.ToString())")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq '__EXIT__') { break }
  if (-not $line.Trim()) { continue }
  try { $job = $line | ConvertFrom-Json } catch { continue }
  $global:OC_JobId = [string]$job.id
  try {
    $code = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$job.b64))
    $sb = [scriptblock]::Create($code)
    . $sb *>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) { OC-Write 'OUT' ("ERROR: " + $_.Exception.Message) }
      elseif ($_ -is [System.Management.Automation.WarningRecord]) { OC-Write 'OUT' ("WARNING: " + $_.Message) }
      elseif ($_ -is [System.Management.Automation.InformationRecord]) { OC-Write 'OUT' ([string]$_.MessageData) }
      elseif ($_ -is [string]) { OC-Write 'OUT' $_ }
      elseif ($null -ne $_) { OC-Write 'OUT' (($_ | Out-String -Width 220).TrimEnd()) }
    }
    [Console]::Out.WriteLine("@@OC@@END@@$($global:OC_JobId)@@ok@@")
  } catch {
    $msg = ($_.Exception.Message -replace "`r?`n", ' ')
    [Console]::Out.WriteLine("@@OC@@END@@$($global:OC_JobId)@@err@@$msg")
  }
  [Console]::Out.Flush()
  $global:OC_JobId = ''
}
