# Tiny static server for the offline copy (Windows comes with PowerShell): only this computer can
# reach it, and it only serves the files that are in app\ when it starts.
param([Parameter(Mandatory)][string]$Root)
$ErrorActionPreference = 'Stop'
$mime = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript'; '.css' = 'text/css'; '.wasm' = 'application/wasm'; '.png' = 'image/png'; '.webmanifest' = 'application/manifest+json' }
$Root = (Resolve-Path $Root).Path.TrimEnd('\')
$files = @{}
Get-ChildItem -LiteralPath $Root -Recurse -File | ForEach-Object { $files[$_.FullName.Substring($Root.Length).Replace('\', '/')] = $_.FullName }
if (-not $files.ContainsKey('/index.html')) { throw 'index.html is missing' }
$files['/'] = $files['/index.html']
$server = $null
foreach ($port in 8780..8799) {
  try { $server = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback), $port; $server.ExclusiveAddressUse = $true; $server.Start(); break } catch { $server = $null }
}
if ($null -eq $server) { throw 'No free port' }
$url = "http://127.0.0.1:$port/"
Write-Host "Anode Studio: $url"
Write-Host 'Kapatmak icin bu pencereyi kapat / close this window to quit.'
if (-not $env:ANODE_NO_BROWSER) { Start-Process $url }
# One loop over all connections: browsers open spare ones that stay silent for a while.
$open = New-Object System.Collections.ArrayList
while ($true) {
  $busy = $false
  while ($server.Pending()) { [void]$open.Add(@{ c = $server.AcceptTcpClient(); at = [DateTime]::UtcNow; req = '' }); $busy = $true }
  foreach ($x in @($open)) {
    try {
      if ($x.c.Available -gt 0) {
        $busy = $true
        $s = $x.c.GetStream(); $b = New-Object byte[] $x.c.Available
        $n = $s.Read($b, 0, $b.Length); $x.req += [Text.Encoding]::ASCII.GetString($b, 0, $n)
        if ($x.req.Contains("`r`n`r`n") -or $x.req.Length -gt 65536) {
          $status = '404 Not Found'; $type = 'text/plain'; $body = [Text.Encoding]::ASCII.GetBytes('Not found'); $head = $false
          if ($x.req -cmatch '^(GET|HEAD) (/[^ ?]*)') {
            $head = $Matches[1] -eq 'HEAD'; $f = $files[$Matches[2]]
            if ($f) {
              $status = '200 OK'; $body = [IO.File]::ReadAllBytes($f); $type = $mime[[IO.Path]::GetExtension($f)]
              if (-not $type) { $type = 'application/octet-stream' }
            }
          }
          $h = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $status`r`nContent-Type: $type`r`nContent-Length: $($body.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n")
          $s.Write($h, 0, $h.Length); if (-not $head) { $s.Write($body, 0, $body.Length) }
          $x.c.Client.Shutdown([System.Net.Sockets.SocketShutdown]::Send)
          $x.c.Close(); $open.Remove($x)
        }
      } elseif (([DateTime]::UtcNow - $x.at).TotalSeconds -gt 60) { $x.c.Close(); $open.Remove($x) }
    } catch { try { $x.c.Close() } catch {}; $open.Remove($x) }
  }
  if (-not $busy) { Start-Sleep -Milliseconds 10 }
}
