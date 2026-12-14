param([ValidateSet('install', 'uninstall')] [string] $Action)
$ErrorActionPreference = 'Stop'
$bin = Join-Path $PSScriptRoot 'bin'
$user = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$receipt = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall\batreader', $true)

# Preserve unexpanded variables, registry type and paths longer than the NSIS string limit.
$original = $user.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$kind = if ($null -eq $original) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $user.GetValueKind('Path') }
$entries = @($original -split ';')
if ($Action -eq 'install') {
    if ($entries -notcontains $bin) {
        $value = if ($null -eq $original) { $bin } else { "$bin;$original" }
        $user.SetValue('Path', $value, $kind)
        $receipt.SetValue('AddedPath', 1)
    }
} elseif ($receipt.GetValue('AddedPath') -eq 1 -and $entries -contains $bin) {
    $remaining = @($entries | Where-Object { $_ -ne $bin })
    if ($remaining.Count) { $user.SetValue('Path', ($remaining -join ';'), $kind) }
    else { $user.DeleteValue('Path') }
}
