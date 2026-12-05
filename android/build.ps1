# Builds the signed APK into C:\Seraph\release with the Android SDK tools (no Gradle, no NDK).
# The signing key in C:\Seraph\keys is needed for every future update: keep it.
$ErrorActionPreference = 'Stop'
$src = 'C:\Seraph\src'
$build = 'C:\Seraph\build\apk'
$llama = 'C:\Seraph\build\android\llama-b13002'
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$tools = "$sdk\build-tools\35.0.0"
$jar = "$sdk\platforms\android-34\android.jar"
$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-21.0.8.9-hotspot'
$java = "$env:JAVA_HOME\bin"
function Test-Step($what) { if ($LASTEXITCODE) { throw "$what failed ($LASTEXITCODE)" } }

if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force "$build\assets", "$build\classes", "$build\dex", "$build\lib\arm64-v8a", 'C:\Seraph\keys', 'C:\Seraph\release' | Out-Null

# the same interface as on Windows
$e = "$src\app\electron"
Copy-Item "$e\ui.js", "$e\agent.js", "$e\brain.js", "$e\modes.js", "$e\work.js", "$e\knowledge.js", "$e\manifest.json", "$src\android\android.js" "$build\assets\"
$logo = 'data:image/png;base64,' + [Convert]::ToBase64String([IO.File]::ReadAllBytes("$src\ref\public\logo.png"))
$html = [IO.File]::ReadAllText("$src\app\index.html", [Text.Encoding]::UTF8).Replace('__LOGO__', $logo)
$html = $html.Replace("'self'", "file:").Replace('<script src="knowledge.js">', "<script src=`"android.js`"></script>`n<script src=`"knowledge.js`">")
if (-not $html.Contains('android.js')) { throw 'index.html anchor missing' }
[IO.File]::WriteAllText("$build\assets\index.html", $html, (New-Object Text.UTF8Encoding $false))
Copy-Item "$llama\LICENSE" "$build\assets\LICENSE-llama.cpp.txt"

# llama.cpp: Android only runs programs shipped as libraries, hence the name of the server
Copy-Item "$llama\llama-server" "$build\lib\arm64-v8a\libllamaserver.so"
foreach ($n in 'llama-server-impl', 'llama-common', 'mtmd', 'llama', 'ggml', 'ggml-base') { Copy-Item "$llama\lib$n.so" "$build\lib\arm64-v8a\" }
Copy-Item "$llama\libggml-cpu-*.so" "$build\lib\arm64-v8a\"

& "$tools\aapt2.exe" compile --dir "$src\android\res" -o "$build\res.zip"; Test-Step 'aapt2 compile'
& "$tools\aapt2.exe" link -o "$build\base.apk" -I $jar --manifest "$src\android\AndroidManifest.xml" -A "$build\assets" "$build\res.zip"; Test-Step 'aapt2 link'
& "$java\javac.exe" --release 11 -encoding utf8 -classpath $jar -d "$build\classes" (Get-ChildItem "$src\android\java" -Recurse -Filter *.java).FullName; Test-Step 'javac'
& "$tools\d8.bat" --release --min-api 28 --lib $jar --output "$build\dex" (Get-ChildItem "$build\classes" -Recurse -Filter *.class).FullName; Test-Step 'd8'
Copy-Item "$build\base.apk" "$build\unaligned.apk"
Push-Location "$build\dex"; & "$java\jar.exe" --update --file "$build\unaligned.apk" classes.dex; Pop-Location; Test-Step 'add code'
Push-Location $build; & "$java\jar.exe" --update --file "$build\unaligned.apk" lib; Pop-Location; Test-Step 'add libraries'
& "$tools\zipalign.exe" -f -p 4 "$build\unaligned.apk" "$build\aligned.apk"; Test-Step 'zipalign'

$store = 'C:\Seraph\keys\angelhosting-ai.jks'; $pass = 'C:\Seraph\keys\angelhosting-ai.pass'
if (-not (Test-Path $store)) {
    $bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [IO.File]::WriteAllText($pass, [Convert]::ToBase64String($bytes))
    & "$java\keytool.exe" -genkeypair -keystore $store -storepass:file $pass -keypass:file $pass -alias app -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=AngelHosting AI'; Test-Step 'keytool'
}
$apk = 'C:\Seraph\release\AngelHostingAI.apk'
& "$tools\apksigner.bat" sign --ks $store --ks-key-alias app --ks-pass "file:$pass" --out $apk "$build\aligned.apk"; Test-Step 'apksigner'
& "$tools\apksigner.bat" verify $apk; Test-Step 'verify'
Remove-Item "$apk.idsig" -ErrorAction SilentlyContinue
"built $apk"
