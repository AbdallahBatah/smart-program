# Pharmacy program installer. Runs from Pharmacy-Setup.cmd, which carries the program inside it.
# Installs to a folder, brings its own Node.js, creates the database on first start, saves the server link, adds icons.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -AssemblyName System.Windows.Forms
$title = 'تثبيت برنامج الصيدلية'
function Say($t) { Write-Host "  $t" }
function Fail($t) { [System.Windows.Forms.MessageBox]::Show($t, $title, 'OK', 'Error') | Out-Null; exit 1 }

try {
  # ---- 1. Folder ----
  $root = 'C:\Pharmacy'
  try { New-Item -ItemType Directory -Force -Path $root | Out-Null; [IO.File]::WriteAllText("$root\.write-test", 'x'); Remove-Item "$root\.write-test" }
  catch { $root = Join-Path $env:LOCALAPPDATA 'Pharmacy'; New-Item -ItemType Directory -Force -Path $root | Out-Null }
  $update = Test-Path "$root\data\pharmacy.db"
  $oldVersion = ''
  if (Test-Path "$root\version.json") { try { $oldVersion = (Get-Content "$root\version.json" -Raw | ConvertFrom-Json).version } catch { } }
  elseif ($update) { $oldVersion = 'سابق' }
  $newVersion = '__VERSION__'
  Say "Folder: $root"
  if ($update) {
    $answer = [System.Windows.Forms.MessageBox]::Show("البرنامج مثبّت على هذا الجهاز (الإصدار $oldVersion).`n`nسيُحدَّث إلى الإصدار $newVersion.`nكل بياناتك تبقى كما هي: المواد، الفواتير، المستخدمون، الإعدادات. وتُؤخذ نسخة احتياطية منها قبل التحديث.`n`nهل تريد المتابعة؟", $title, 'YesNo', 'Question')
    if ($answer -ne 'Yes') { exit 0 }
  }

  # ---- 2. Stop a running copy, then unpack the program (the data folder is never touched) ----
  Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
  # Safety copy of the database before replacing the program files (kept in data\backups).
  if ($update) {
    $bk = "$root\data\backups"
    New-Item -ItemType Directory -Force -Path $bk | Out-Null
    $stamp = Get-Date -Format 'yyyy-MM-dd-HHmm'
    foreach ($f in 'pharmacy.db', 'pharmacy.db-wal', 'pharmacy.db-shm') { if (Test-Path "$root\data\$f") { Copy-Item "$root\data\$f" "$bk\before-update-$stamp-$f" -Force } }
    Say "Backup saved in $bk"
  }
  Say 'Unpacking the program...'
  $self = [IO.File]::ReadAllText($env:PHARMACY_SETUP_FILE)
  $mark = '#PROGRAM' + '-ZIP#'
  $b64 = $self.Substring($self.LastIndexOf($mark) + $mark.Length).Trim()
  $zip = Join-Path $env:TEMP 'pharmacy-program.zip'
  [IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($b64))
  foreach ($d in 'server', 'public', 'windows', 'scripts') { if (Test-Path "$root\$d") { Remove-Item "$root\$d" -Recurse -Force } }
  Expand-Archive -Path $zip -DestinationPath $root -Force
  Remove-Item $zip -Force
  New-Item -ItemType Directory -Force -Path "$root\data" | Out-Null

  # ---- 3. Node.js: a private copy inside the program folder (no system install, no admin rights) ----
  $node = "$root\node\node.exe"
  $ok = $false
  if (Test-Path $node) { try { $v = (& $node -p "process.versions.node").Split('.'); $ok = ([int]$v[0] -gt 22) -or ([int]$v[0] -eq 22 -and [int]$v[1] -ge 13) } catch { $ok = $false } }
  if (-not $ok) {
    Say 'Downloading Node.js from nodejs.org (about 30 MB)...'
    $base = 'https://nodejs.org/dist/latest-v22.x'
    try { $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content }
    catch { Fail "تعذر تنزيل Node.js. تأكد من اتصال الإنترنت ثم شغّل ملف التثبيت مرة أخرى.`n`n$($_.Exception.Message)" }
    $line = ($sums -split "`n" | Where-Object { $_ -match 'node-v[\d.]+-win-x64\.zip\s*$' } | Select-Object -First 1)
    if (-not $line) { Fail 'لم أجد نسخة Node.js لنظام Windows 64-bit على nodejs.org.' }
    $hash = ($line -split '\s+')[0]
    $name = ($line -split '\s+')[1]
    $nodeZip = Join-Path $env:TEMP $name
    Invoke-WebRequest -UseBasicParsing "$base/$name" -OutFile $nodeZip
    if ((Get-FileHash $nodeZip -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { Remove-Item $nodeZip -Force; Fail 'ملف Node.js الذي نُزّل لا يطابق بصمته الرسمية. لم يُثبَّت شيء منه. أعد المحاولة.' }
    Say 'Unpacking Node.js...'
    $tmp = Join-Path $env:TEMP 'pharmacy-node'
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    Expand-Archive -Path $nodeZip -DestinationPath $tmp -Force
    if (Test-Path "$root\node") { Remove-Item "$root\node" -Recurse -Force }
    Move-Item (Get-ChildItem $tmp -Directory | Select-Object -First 1).FullName "$root\node"
    Remove-Item $tmp, $nodeZip -Recurse -Force
  }

  # ---- 4. Link to the server (optional; can be set later from the program) ----
  $linked = $false
  $url = [Microsoft.VisualBasic.Interaction]::InputBox("رابط نسخة المتابعة على Replit (مثال: https://my-app.replit.app)`n`nاتركه فارغاً إن أردت ربطه لاحقاً من: التعريفات ← المزامنة مع الخادم.", $title, '')
  if ($url.Trim()) {
    $key = [Microsoft.VisualBasic.Interaction]::InputBox("مفتاح المزامنة: نفس قيمة SYNC_KEY التي وضعتها في Secrets على Replit (16 خانة على الأقل).", $title, '')
    if ($key.Trim()) {
      Push-Location $root
      # A message on the error stream must not abort the installer: check the exit code instead.
      $ErrorActionPreference = 'Continue'
      $out = (& $node --disable-warning=ExperimentalWarning scripts\set-sync.js $url.Trim() $key.Trim() 2>&1 | Out-String).Trim()
      $code = $LASTEXITCODE
      $ErrorActionPreference = 'Stop'
      Pop-Location
      if ($code -eq 0) { $linked = $true } else { [System.Windows.Forms.MessageBox]::Show("لم تُحفظ إعدادات المزامنة: $out`n`nأكمل التثبيت، ثم أدخلها من التعريفات ← المزامنة مع الخادم.", $title) | Out-Null }
    }
  }

  # ---- 5. Icons: desktop, and start with Windows ----
  $w = New-Object -ComObject WScript.Shell
  $s = $w.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Pharmacy.lnk')
  $s.TargetPath = 'wscript.exe'; $s.Arguments = "`"$root\windows\start.vbs`""; $s.WorkingDirectory = $root; $s.IconLocation = "$root\windows\pharmacy.ico"; $s.Description = 'برنامج الصيدلية'; $s.Save()
  $b = $w.CreateShortcut([Environment]::GetFolderPath('Startup') + '\Pharmacy-background.lnk')
  $b.TargetPath = 'wscript.exe'; $b.Arguments = "`"$root\windows\start.vbs`" /background"; $b.WorkingDirectory = $root; $b.Save()

  # ---- 6. Start (the database file is created on first start) ----
  Say 'Starting the program...'
  Start-Process wscript.exe -ArgumentList "`"$root\windows\start.vbs`""
  $next = if ($update) { "تم التحديث إلى الإصدار $newVersion. بياناتك كما هي، ونسخة احتياطية منها محفوظة في $root\data\backups" } else { "تم التثبيت في $root`n`nالخطوة التالية في البرنامج:`n1. أنشئ حساب المدير.`n2. من التعريفات انقل البيانات من آخر نسخة Smart." }
  $sync = if ($linked) { "`n`nالربط مع الخادم محفوظ. بعد نقل البيانات: التعريفات ← المزامنة مع الخادم ← زامن الآن." } else { "`n`nالربط مع الخادم غير مفعّل بعد. فعّله من: التعريفات ← المزامنة مع الخادم." }
  [System.Windows.Forms.MessageBox]::Show("$next$sync`n`nأيقونة Pharmacy على سطح المكتب، والبرنامج يبدأ مع تشغيل Windows.", $title, 'OK', 'Information') | Out-Null
} catch {
  Fail "توقف التثبيت:`n$($_.Exception.Message)`n`nلم تُمس بياناتك. صوّر هذه الرسالة وأرسلها للدعم."
}
