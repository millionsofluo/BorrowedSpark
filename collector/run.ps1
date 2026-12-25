param(
  [int]$Port = 8765
)

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
python .\collector\server.py --host 127.0.0.1 --port $Port
