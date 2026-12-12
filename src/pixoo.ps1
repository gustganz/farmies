# Divoom Pixoo over Bluetooth (Windows: the paired device's outgoing serial port, "COMx").
#   pixoo.ps1             prints the paired Pixoos as JSON: [{"name":"Pixoo","address":"B121818BACAE","port":"COM3"}]
#   pixoo.ps1 -Port COM3  opens the port, prints {"open":true} (or {"error":"..."}), then writes every
#                         stdin line (one packet, hex) to the device; exits when stdin closes.
param([string]$Port = '')

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Say($obj) {
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $obj))
  [Console]::Out.Flush()
}

if (-not $Port) {
  $all = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPDeviceID -like 'BTHENUM\*' })
  $found = @()
  foreach ($d in $all) {
    if ($d.Name -notmatch 'pixoo' -or $d.PNPDeviceID -notmatch '^BTHENUM\\DEV_([0-9A-F]{12})\\') { continue }
    $address = $Matches[1]
    # serial port service (SPP) of this device: its id contains the device address
    $com = $all | Where-Object { $_.PNPDeviceID -like '*{00001101-*' -and $_.PNPDeviceID -like "*&$($address)_*" -and $_.Name -match '\((COM\d+)\)' } |
      Select-Object -First 1
    $portName = if ($com -and $com.Name -match '\((COM\d+)\)') { $Matches[1] } else { '' }
    $found += [pscustomobject]@{ name = $d.Name; address = $address; port = $portName }
  }
  Say @($found)
  exit 0
}

$sp = New-Object System.IO.Ports.SerialPort $Port, 115200
$sp.WriteTimeout = 5000
try {
  $sp.Open()
} catch {
  Say @{ error = $_.Exception.Message }
  exit 1
}
Say @{ open = $true }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  $bytes = New-Object byte[] ($line.Length / 2)
  for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($line.Substring($i * 2, 2), 16) }
  try {
    $sp.Write($bytes, 0, $bytes.Length)
    if ($sp.BytesToRead) { $null = $sp.ReadExisting() }
  } catch {
    Say @{ error = $_.Exception.Message }
    exit 1
  }
  # the device needs a moment between packets
  Start-Sleep -Milliseconds 30
}
$sp.Close()
