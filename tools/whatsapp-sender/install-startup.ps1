# Start the WhatsApp sender hidden whenever this Windows user signs in (Task Scheduler).
# Run once:  powershell -ExecutionPolicy Bypass -File install-startup.ps1
# Remove:    schtasks /Delete /TN "Shayona WhatsApp sender" /F

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node -ErrorAction Stop).Source
$name = 'Shayona WhatsApp sender'

# conhost --headless: no console window on the screen (the program writes its own sender.log).
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$dir\sender.mjs`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# Laptop: keep running on battery; restart if it stops; never stop it after a time limit.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Output "Installed and started '$name'. Its log is $dir\sender.log"
