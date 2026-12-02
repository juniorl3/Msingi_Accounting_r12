# Lists the Windows installers, their SHA-256 and their digital signature. With -RequireSigned it fails unless every installer has a valid signature.
param(
  [Parameter(Mandatory = $true)][string]$Bundle,
  [Parameter(Mandatory = $true)][string]$Out,
  [switch]$RequireSigned
)
$ErrorActionPreference = "Stop"
$files = @(Get-ChildItem -Path $Bundle -Recurse -File -Include "*-setup.exe", "*.msi" -ErrorAction SilentlyContinue)
if ($files.Count -eq 0) { Write-Host "No installer files found in $Bundle"; exit 1 }
$lines = @("Msingi Accounting installer report", "Created: $(Get-Date -Format s)", "")
$bad = 0
foreach ($f in $files) {
  $hash = (Get-FileHash -Algorithm SHA256 -Path $f.FullName).Hash
  $sig = Get-AuthenticodeSignature -FilePath $f.FullName
  $who = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "(none)" }
  $lines += "File:      $($f.Name)"
  $lines += "Size:      $($f.Length) bytes"
  $lines += "SHA-256:   $hash"
  $lines += "Signature: $($sig.Status)"
  $lines += "Signed by: $who"
  $lines += ""
  if ($sig.Status -ne "Valid") { $bad++ }
}
$lines | Set-Content -Path $Out -Encoding UTF8
$lines | ForEach-Object { Write-Host $_ }
if ($RequireSigned -and $bad -gt 0) { Write-Host "SIGNING CHECK FAILED: $bad installer(s) without a valid signature."; exit 1 }
exit 0
