param(
  [Parameter(Mandatory = $true)]
  [string]$Path
)

$ErrorActionPreference = 'Stop'

$connectionString = 'Provider=Microsoft.Jet.OLEDB.4.0;Data Source={0};Extended Properties="Excel 8.0;HDR=NO;IMEX=1";' -f $Path
$connection = New-Object System.Data.OleDb.OleDbConnection($connectionString)

try {
  $connection.Open()
  $schema = $connection.GetOleDbSchemaTable(
    [System.Data.OleDb.OleDbSchemaGuid]::Tables,
    $null
  )

  $result = @()
  foreach ($schemaRow in $schema.Rows) {
    $tableName = [string]$schemaRow['TABLE_NAME']
    if (-not $tableName.EndsWith('$')) {
      continue
    }

    $command = $connection.CreateCommand()
    $escapedTableName = $tableName.Replace(']', ']]')
    $command.CommandText = "SELECT * FROM [$escapedTableName]"
    $adapter = New-Object System.Data.OleDb.OleDbDataAdapter($command)
    $table = New-Object System.Data.DataTable
    [void]$adapter.Fill($table)

    $rows = @()
    foreach ($dataRow in $table.Rows) {
      $cells = @()
      foreach ($value in $dataRow.ItemArray) {
        if ($value -eq [DBNull]::Value) {
          $cells += ''
        } else {
          $cells += [string]$value
        }
      }
      $rows += ,$cells
    }

    $result += [pscustomobject]@{
      name = $tableName.TrimEnd('$')
      rowCount = $rows.Count
      columnCount = $table.Columns.Count
      rows = $rows
    }
  }

  $result | ConvertTo-Json -Depth 8 -Compress
} finally {
  $connection.Close()
}
