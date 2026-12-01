$ErrorActionPreference = "Stop"

$interfaces = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
  Where-Object {
    $_.OperationalStatus -eq [System.Net.NetworkInformation.OperationalStatus]::Up -and
    $_.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback
  }

$preferred = $interfaces | Where-Object {
  "$($_.Name) $($_.Description)" -notmatch "vEthernet|WSL|Docker|Hyper-V|Loopback|Virtual"
}

foreach ($interface in @($preferred) + @($interfaces)) {
  $properties = $interface.GetIPProperties()
  if ($properties.GatewayAddresses.Count -eq 0) {
    continue
  }

  $address = $properties.UnicastAddresses |
    Where-Object {
      $_.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
      -not $_.Address.IPAddressToString.StartsWith("169.254.")
    } |
    Select-Object -First 1

  if ($address) {
    Write-Output $address.Address.IPAddressToString
    exit 0
  }
}

Write-Output "localhost"
