; -- MBBIDE StarterPack installer (Inno Setup) --
;
; Installs the MochiBerry BundleIDE for Windows x86_64:
;   - core   : MBBIDE, the Kotlin host (module :server). It serves the embedded
;              workbench and opens an app window of the OS web engine
;              (Microsoft Edge --app = the WebView2 engine). A jlink runtime is
;              bundled, so no system Java is needed.
;   - wsl1   : optional "Lite Alpine Linux" as a WSL1 distro named MochiAlpine
;   - mbjs   : optional MochiBerry engine bundle (mbjs server + Node backend)
;
; Driver-style flow: welcome -> system check -> components -> install ->
; restart (if WSL had to be enabled) -> automatic resume after reboot -> finish.
; No visible PowerShell/cmd windows; every long step updates the status label
; and writes %LOCALAPPDATA%\MBBIDE\setup.log. Errors show the log tail with
; Abort / Retry / Ignore.
;
; Build with windows-x86_64/launcher/build-setup.sh (requires Inno Setup 6.3+
; and the staged bundle in windows-x86_64/dist/MochiIDE-win-x64).
;
; Restart/resume follows the official Inno Setup pattern from
; Examples/CodePrepareToInstall.iss: a RunOnce entry relaunches Setup with
; /restart=1 and all pages are skipped on the resumed run.

#define AppName "MBBIDE"
#ifndef AppVersion
  #define AppVersion "0.0.3-alpha"
#endif
#ifndef BundleDir
  #define BundleDir "..\dist\MochiIDE-win-x64"
#endif
#ifndef RootfsFile
  #define RootfsFile "..\dist\mbbide-alpine-rootfs-x86_64.tar.gz"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

#define RootfsFileName "mbbide-alpine-rootfs-x86_64.tar.gz"
#define DistroName "MochiAlpine"

#define KotlinExe "{app}\mochi-ide.exe"

[Setup]
AppId={{6D1C2E96-7B0A-4C51-9A57-9C7F3B2D6A11}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=MochiBerry
DefaultDirName={localappdata}\MochiBerryIDE
DefaultGroupName=Mochi IDE
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.14393
CloseApplications=no
RestartIfNeededByRun=yes
OutputDir={#OutputDir}
OutputBaseFilename=MBBIDE-Setup-{#AppVersion}-x64
SetupIconFile=mochiide.ico
UninstallDisplayIcon={app}\mochiide.ico
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
WizardResizable=no
ShowLanguageDialog=no
ExtraDiskSpaceRequired=419430400
SetupMutex=MBBIDE-Setup-Running

[Types]
Name: "full"; Description: "Lengkap (disarankan)"
Name: "compact"; Description: "IDE saja (tanpa Lite Alpine)"
Name: "custom"; Description: "Kustom"; Flags: iscustom

[Components]
Name: "core"; Description: "MBBIDE - host Kotlin (jendela app Edge/WebView2)"; Types: full compact custom; Flags: fixed
Name: "wsl1"; Description: "Lite Alpine Linux (WSL1) - terminal Linux offline (disarankan)"; Types: full
Name: "mbjs"; Description: "Bundle engine MochiBerry (mbjs + backend Node, opsional)"; Types: custom

[Tasks]
Name: "desktopicon"; Description: "Shortcut di Desktop"; GroupDescription: "Shortcut:"; Flags: checkedonce

[Files]
Source: "{#BundleDir}\mochi-ide.exe"; DestDir: "{app}"; Components: core; Flags: ignoreversion
#ifndef NativeMode
Source: "{#BundleDir}\mochi-ide-server.jar"; DestDir: "{app}"; Components: core; Flags: ignoreversion
Source: "{#BundleDir}\runtime\*"; DestDir: "{app}\runtime"; Components: core; Flags: ignoreversion recursesubdirs createallsubdirs
#endif
Source: "{#BundleDir}\mochiide.ico"; DestDir: "{app}"; Components: core; Flags: ignoreversion
Source: "{#BundleDir}\mbjs\*"; DestDir: "{app}\mbjs"; Components: mbjs; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#RootfsFile}"; Flags: dontcopy

[Icons]
Name: "{group}\Mochi IDE"; Filename: "{#KotlinExe}"; Parameters: ""; IconFilename: "{app}\mochiide.ico"
Name: "{group}\Mochi IDE (server saja)"; Filename: "{#KotlinExe}"; Parameters: "--no-window"; IconFilename: "{app}\mochiide.ico"
Name: "{group}\Stop IDE Server"; Filename: "{#KotlinExe}"; Parameters: "--stop"; IconFilename: "{app}\mochiide.ico"
Name: "{group}\Mochi IDE (engine mbjs)"; Filename: "{app}\mbjs\MochiIDE.exe"; Parameters: "--portable --port 8090"; Components: mbjs
Name: "{group}\Lihat Log Setup"; Filename: "{sys}\notepad.exe"; Parameters: """{localappdata}\MBBIDE\setup.log"""
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Mochi IDE"; Filename: "{#KotlinExe}"; Parameters: ""; IconFilename: "{app}\mochiide.ico"; Tasks: desktopicon

[Run]
Filename: "{#KotlinExe}"; Parameters: ""; Description: "Buka Mochi IDE"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{#KotlinExe}"; Parameters: "--stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopKotlinIde"; Check: FileExists(ExpandConstant('{app}\mochi-ide.exe'))
Filename: "{app}\mbjs\MochiIDE.exe"; Parameters: "--stop --quiet --install-dir ""{app}\mbjs"""; Flags: runhidden waituntilterminated; RunOnceId: "StopMbjsServer"; Check: DirExists(ExpandConstant('{app}\mbjs'))

[UninstallDelete]
Type: files; Name: "{app}\.installed"
Type: files; Name: "{app}\.wsl-imported"
Type: filesandordirs; Name: "{app}\wsl"

[Messages]
ButtonBack=Kembali
ButtonNext=Lanjut >
ButtonInstall=Instal
ButtonFinish=Selesai
ButtonCancel=Batal
ButtonYes=Ya
ButtonNo=Tidak

[Code]
const
  RunOnceKey = 'Software\Microsoft\Windows\CurrentVersion\RunOnce';
  RunOnceName = 'MBBIDE Setup resume';
  WslFeature = 'Microsoft-Windows-Subsystem-Linux';
  DistroName = '{#DistroName}';
  RootfsFileName = '{#RootfsFileName}';

var
  Restarted: Boolean;
  RestartNeeded: Boolean;
  WslCapable: Boolean;
  WinMajor, WinMinor, WinBuild: Integer;
  LogPath: String;
  LastError: String;
  ProbeError: String;
  CheckPage: TWizardPage;
  CheckMemo: TNewMemo;

{ ------------------------------------------------------------------ helpers }

function BoolStr(const B: Boolean): String;
begin
  if B then Result := 'true' else Result := 'false';
end;

function ContainsText(const Haystack, Needle: String): Boolean;
begin
  Result := Pos(Lowercase(Needle), Lowercase(Haystack)) > 0;
end;

procedure AppLog(const Line: String);
begin
  if LogPath = '' then Exit;
  SaveStringToFile(LogPath,
    '[' + GetDateTimeString('yyyy-mm-dd hh:nn:ss', '-', ':') + '] ' + Line + #13#10, True);
end;

function ReadLogTail(const FileName: String; MaxLines: Integer): String;
var
  L: TStringList;
  I, First: Integer;
begin
  Result := '';
  L := TStringList.Create;
  try
    if FileExists(FileName) then L.LoadFromFile(FileName);
    First := L.Count - MaxLines;
    if First < 0 then First := 0;
    for I := First to L.Count - 1 do begin
      if I > First then Result := Result + #13#10;
      Result := Result + L.Strings[I];
    end;
  finally
    L.Free;
  end;
end;

function ErrorDialogWithLog(const Title, Detail: String): Integer;
var
  Msg: String;
begin
  Msg := Title + #13#10#13#10 + Detail + #13#10#13#10 +
    'Log terakhir (' + LogPath + '):' + #13#10 +
    ReadLogTail(LogPath, 16) + #13#10#13#10 +
    'Abort = batalkan setup, Retry = coba lagi, Ignore = lewati Lite Alpine (WSL1).';
  Result := SuppressibleMsgBox(Msg, mbError, MB_ABORTRETRYIGNORE, IDABORT);
end;

function Quote(const S: String): String;
begin
  Result := '"' + S + '"';
end;

function AddParam(const S, P, V: String): String;
begin
  Result := S;
  if V <> '""' then
    Result := Result + ' /' + P + '=' + V;
end;

function AddSimpleParam(const S, P: String): String;
begin
  Result := S + ' /' + P;
end;

{ Runs a batch file hidden and captures its redirected output. }
function RunHiddenCapture(const Batch: String; var Output: String; var ExitCode: Integer): Boolean;
var
  CmdFile, OutFile: String;
  S: AnsiString;
  RC: Integer;
begin
  CmdFile := ExpandConstant('{tmp}\mbbide-probe.cmd');
  OutFile := ExpandConstant('{tmp}\mbbide-probe.out');
  DeleteFile(OutFile);
  Result := SaveStringToFile(CmdFile,
    '@echo off' + #13#10 +
    Batch + ' > "' + OutFile + '" 2>&1' + #13#10 +
    'exit /b %ERRORLEVEL%' + #13#10, False);
  Output := '';
  ExitCode := -1;
  if not Result then Exit;
  RC := -1;
  if Exec(ExpandConstant('{cmd}'), '/d /c ""' + CmdFile + '""', '', SW_HIDE, ewWaitUntilTerminated, RC) then
    ExitCode := RC;
  if FileExists(OutFile) then begin
    if LoadStringFromFile(OutFile, S) then Output := S;
    DeleteFile(OutFile);
  end;
  Result := ExitCode >= 0;
end;

{ wsl.exe writes UTF-16 when redirected; keep printable ASCII + newlines. }
function SanitizeWslOutput(const S: String): String;
var
  I: Integer;
  C: Char;
begin
  Result := '';
  for I := 1 to Length(S) do begin
    C := S[I];
    if (C = #13) or (C = #10) or ((C >= #32) and (C <= #126)) then
      Result := Result + C;
  end;
end;

function ProbeWslDistros: String;
var
  Raw: String;
  RC: Integer;
begin
  Result := '';
  ProbeError := '';
  if not RunHiddenCapture('wsl.exe -l -q', Raw, RC) then begin
    ProbeError := 'tidak bisa menjalankan cmd.exe';
    Exit;
  end;
  Raw := SanitizeWslOutput(Raw);
  if RC <> 0 then begin
    ProbeError := Trim(Raw);
    if ProbeError = '' then ProbeError := 'wsl.exe exit code ' + IntToStr(RC);
    Exit;
  end;
  Result := Raw;
end;

procedure ComputeCapabilities;
var
  V: TWindowsVersion;
begin
  WinMajor := 0;
  WinMinor := 0;
  WinBuild := 0;
  GetWindowsVersionEx(V);
  WinMajor := V.Major;
  WinMinor := V.Minor;
  WinBuild := V.Build;
  WslCapable := IsWin64 and (WinBuild >= 14393);
  AppLog('windows ' + IntToStr(WinMajor) + '.' + IntToStr(WinMinor) + ' build ' +
    IntToStr(WinBuild) + ', 64-bit=' + BoolStr(IsWin64) + ', wsl-capable=' + BoolStr(WslCapable));
end;

procedure SetStage(const Text: String; Percent: Integer);
begin
  AppLog(Text);
  if WizardForm = nil then Exit;
  if Percent > 100 then Percent := 100;
  if Percent < 0 then Percent := 0;
  WizardForm.StatusLabel.Caption := Text;
  WizardForm.ProgressGauge.Max := 100;
  WizardForm.ProgressGauge.Position := Percent;
  WizardForm.StatusLabel.Update;
  WizardForm.ProgressGauge.Update;
  WizardForm.Update;
end;

procedure StopExistingServer;
var
  RC: Integer;
  Exe, Args, Legacy: String;
begin
  Exe := ExpandConstant('{#KotlinExe}');
  Args := '--stop';
  if FileExists(Exe) then begin
    AppLog('stopping a running Mochi IDE (new app)');
    RC := -1;
    Exec(Exe, Args, '', SW_HIDE, ewWaitUntilTerminated, RC);
    AppLog('stop exit code: ' + IntToStr(RC));
  end;
  Legacy := ExpandConstant('{app}\MochiIDE.exe');
  if FileExists(Legacy) then begin
    AppLog('stopping a running Mochi IDE (legacy mbjs launcher)');
    RC := -1;
    Exec(Legacy, '--stop --quiet --install-dir "' + ExpandConstant('{app}') + '"', '',
      SW_HIDE, ewWaitUntilTerminated, RC);
    AppLog('legacy stop exit code: ' + IntToStr(RC));
  end;
  Sleep(500);
end;

{ ------------------------------------------------------- restart / resume }

procedure CreateRunOnceEntry;
var
  RunOnceData: String;
begin
  RunOnceData := Quote(ExpandConstant('{srcexe}')) + ' /restart=1';
  RunOnceData := AddParam(RunOnceData, 'LANG', Quote(ExpandConstant('{language}')));
  RunOnceData := AddParam(RunOnceData, 'DIR', Quote(WizardDirValue));
  RunOnceData := AddParam(RunOnceData, 'GROUP', Quote(WizardGroupValue));
  if WizardNoIcons then
    RunOnceData := AddSimpleParam(RunOnceData, 'NOICONS');
  RunOnceData := AddParam(RunOnceData, 'TYPE', Quote(WizardSetupType(False)));
  RunOnceData := AddParam(RunOnceData, 'COMPONENTS', Quote(WizardSelectedComponents(False)));
  RunOnceData := AddParam(RunOnceData, 'TASKS', Quote(WizardSelectedTasks(False)));

  if Length(RunOnceData) > 255 then
    AppLog('WARNING: RunOnce command is ' + IntToStr(Length(RunOnceData)) +
      ' chars, over the 260-char limit');
  AppLog('RunOnce: ' + RunOnceData);
  RegWriteStringValue(HKA, RunOnceKey, RunOnceName, RunOnceData);
end;

{ ------------------------------------------------------------- WSL stage 1 }

function EnableWslFeature(var NeedsReboot: Boolean): Boolean;
var
  RC: Integer;
begin
  NeedsReboot := False;
  LastError := '';
  RC := -1;
  AppLog('dism enable WSL feature');
  if not Exec(ExpandConstant('{sys}\dism.exe'),
    '/online /enable-feature /featurename:' + WslFeature + ' /all /norestart',
    '', SW_HIDE, ewWaitUntilTerminated, RC) then begin
    LastError := 'dism.exe tidak bisa dijalankan';
    Result := False;
    Exit;
  end;
  AppLog('dism exit code: ' + IntToStr(RC));
  if RC = 0 then
    Result := True
  else if (RC = 3010) or (RC = 1641) then begin
    NeedsReboot := True;
    Result := True;
  end else begin
    LastError := 'dism.exe gagal (kode ' + IntToStr(RC) + ': ' + SysErrorMessage(RC) + ')';
    Result := False;
  end;
end;

{ ------------------------------------------------------------- WSL stage 2 }

function ImportWslDistro: Boolean;
var
  RC: Integer;
  TarPath, WslDir: String;
  Imported: Boolean;
begin
  Result := False;
  LastError := '';
  TarPath := ExpandConstant('{tmp}\' + RootfsFileName);
  WslDir := ExpandConstant('{app}\wsl');
  ForceDirectories(WslDir);
  try
    ExtractTemporaryFile(RootfsFileName);
  except
    LastError := 'rootfs Alpine tidak ditemukan di paket setup';
    AppLog('ExtractTemporaryFile failed: ' + RootfsFileName);
    Exit;
  end;
  AppLog('importing ' + DistroName + ' into ' + WslDir);

  RC := -1;
  if not Exec(ExpandConstant('{sys}\wsl.exe'),
    '--import ' + DistroName + ' "' + WslDir + '" "' + TarPath + '" --version 1',
    '', SW_HIDE, ewWaitUntilTerminated, RC) then begin
    LastError := 'wsl.exe tidak bisa dijalankan';
    Exit;
  end;
  Imported := (RC = 0);
  AppLog('wsl --import exit code: ' + IntToStr(RC));

  if not Imported then begin
    { Older inbox WSL does not know --version; import and pin version 1. }
    AppLog('retrying wsl --import without --version');
    RC := -1;
    Exec(ExpandConstant('{sys}\wsl.exe'),
      '--import ' + DistroName + ' "' + WslDir + '" "' + TarPath + '"',
      '', SW_HIDE, ewWaitUntilTerminated, RC);
    AppLog('wsl --import (legacy) exit code: ' + IntToStr(RC));
    Imported := (RC = 0);
    if Imported then begin
      RC := -1;
      Exec(ExpandConstant('{sys}\wsl.exe'), '--set-version ' + DistroName + ' 1',
        '', SW_HIDE, ewWaitUntilTerminated, RC);
      AppLog('wsl --set-version 1 exit code: ' + IntToStr(RC));
    end;
  end;

  if not Imported then begin
    LastError := 'wsl --import gagal (kode ' + IntToStr(RC) + ': ' + SysErrorMessage(RC) + ')';
    Exit;
  end;

  SaveStringToFile(ExpandConstant('{app}\.wsl-imported'), DistroName + #13#10, False);
  Result := True;

  RC := -1;
  Exec(ExpandConstant('{sys}\wsl.exe'), '-d ' + DistroName + ' -- test -x /usr/bin/mbjs',
    '', SW_HIDE, ewWaitUntilTerminated, RC);
  if RC = 0 then
    AppLog('MochiBerry found inside ' + DistroName + ' (/usr/bin/mbjs)')
  else
    AppLog('stock Alpine imported (no /usr/bin/mbjs inside the distro)');
end;

procedure RunWslStage;
var
  Choice, Attempt: Integer;
  Ok, NeedsReboot: Boolean;
  Distros: String;
begin
  SetStage('Memeriksa WSL...', 96);
  if not WslCapable then begin
    AppLog('wsl1 component skipped: OS not capable');
    Exit;
  end;
  if not FileExists(ExpandConstant('{sys}\wsl.exe')) then begin
    AppLog('wsl1 component skipped: wsl.exe not found');
    Exit;
  end;

  Distros := ProbeWslDistros;
  if ContainsText(Distros, DistroName) then begin
    AppLog('distro ' + DistroName + ' already exists; import skipped');
    SetStage('Lite Alpine (' + DistroName + ') sudah terpasang', 100);
    Exit;
  end;

  Ok := False;
  Attempt := 0;
  while not Ok do begin
    SetStage('Mengaktifkan WSL (1/2)... bisa 1-2 menit', 96);
    Ok := EnableWslFeature(NeedsReboot);
    if not Ok then begin
      Attempt := Attempt + 1;
      Choice := ErrorDialogWithLog('Gagal mengaktifkan WSL', LastError);
      if Choice = IDABORT then begin
        AppLog('user aborted at WSL enable');
        Abort;
      end;
      if Choice = IDIGNORE then begin
        AppLog('user ignored WSL enable failure');
        Exit;
      end;
      AppLog('retrying WSL enable (attempt ' + IntToStr(Attempt + 1) + ')');
    end;
  end;

  if NeedsReboot then begin
    RestartNeeded := True;
    CreateRunOnceEntry;
    SetStage('WSL diaktifkan - restart diperlukan untuk melanjutkan', 100);
    AppLog('restart required before Lite Alpine import; RunOnce registered');
    Exit;
  end;

  Ok := False;
  Attempt := 0;
  while not Ok do begin
    SetStage('Mengimpor Lite Alpine (WSL1)... bisa 1-2 menit', 98);
    Ok := ImportWslDistro;
    if not Ok then begin
      Attempt := Attempt + 1;
      Choice := ErrorDialogWithLog('Gagal mengimpor Lite Alpine (WSL1)', LastError);
      if Choice = IDABORT then begin
        AppLog('user aborted at WSL import');
        Abort;
      end;
      if Choice = IDIGNORE then begin
        AppLog('user ignored WSL import failure');
        Exit;
      end;
      AppLog('retrying WSL import (attempt ' + IntToStr(Attempt + 1) + ')');
    end;
  end;
  SetStage('Lite Alpine (WSL1) siap', 100);
end;

{ ------------------------------------------------------------- check page }

function SystemLineWsl: String;
begin
  if not WslCapable then
    Result := 'tidak didukung di Windows ini (butuh Windows 10 1607+ 64-bit)'
  else if not FileExists(ExpandConstant('{sys}\wsl.exe')) then
    Result := 'wsl.exe tidak ditemukan'
  else if ProbeError <> '' then
    Result := 'ada, tetapi pemeriksaan gagal (' + ProbeError + ')'
  else
    Result := 'siap; diaktifkan otomatis bila belum aktif';
end;

function SystemLineDistro(const Distros: String): String;
begin
  if ContainsText(Distros, DistroName) then
    Result := DistroName + ' sudah ada - impor dilewati'
  else if not WslCapable then
    Result := 'tidak tersedia (WSL tidak didukung)'
  else
    Result := DistroName + ' belum ada - akan diimpor sebagai WSL1';
end;

procedure FillCheckMemo;
var
  Distros, ArchLine, InstLine: String;
begin
  Distros := ProbeWslDistros;
  if IsWin64 then ArchLine := '64-bit' else ArchLine := '32-bit';
  if FileExists(ExpandConstant('{app}\usr\bin\mbjs.exe')) then
    InstLine := 'terdeteksi di ' + ExpandConstant('{app}') + ' - akan diperbarui'
  else
    InstLine := 'belum ada - instalasi baru';

  CheckMemo.Lines.Clear;
  CheckMemo.Lines.Add('Windows       : ' + IntToStr(WinMajor) + '.' + IntToStr(WinMinor) +
    ' build ' + IntToStr(WinBuild) + ' (' + ArchLine + ')');
  CheckMemo.Lines.Add('Paket         : Mochi IDE (host Kotlin) + runtime jlink (tertanam, offline)');
  CheckMemo.Lines.Add('Jendela       : mesin web OS - Microsoft Edge --app (engine WebView2)');
  CheckMemo.Lines.Add('Lite Alpine   : Alpine minirootfs x86_64 untuk WSL1');
  CheckMemo.Lines.Add('WSL           : ' + SystemLineWsl);
  CheckMemo.Lines.Add('Distro        : ' + SystemLineDistro(Distros));
  CheckMemo.Lines.Add('Instalasi     : ' + InstLine);
  CheckMemo.Lines.Add('');
  CheckMemo.Lines.Add('Catatan:');
  CheckMemo.Lines.Add('- MBBIDE + MochiBerry tetap jalan tanpa komponen Lite Alpine.');
  CheckMemo.Lines.Add('- Jika WSL baru diaktifkan, Windows perlu restart 1x.');
  CheckMemo.Lines.Add('  Setup terbuka otomatis setelah login dan melanjutkan impor.');
  CheckMemo.Lines.Add('- Log: ' + LogPath);

  AppLog('check page: win=' + IntToStr(WinBuild) + ' arch64=' + BoolStr(IsWin64) +
    ' wsl=' + SystemLineWsl + ' distro=' + SystemLineDistro(Distros));
end;

{ ------------------------------------------------------------ setup events }

function InitializeSetup: Boolean;
begin
  LogPath := ExpandConstant('{localappdata}\MBBIDE\setup.log');
  ForceDirectories(ExpandConstant('{localappdata}\MBBIDE'));
  AppLog('----- {#AppName} Setup {#AppVersion} -----');

  ComputeCapabilities;
  RestartNeeded := False;

  Restarted := ExpandConstant('{param:restart|0}') = '1';
  AppLog('restart mode: ' + BoolStr(Restarted));

  if not Restarted then begin
    Result := not RegValueExists(HKA, RunOnceKey, RunOnceName);
    if not Result then begin
      AppLog('blocked manual run: restart resume still pending');
      MsgBox('Windows perlu di-restart untuk melanjutkan instalasi Lite Alpine (WSL1).' + #13#10 +
        'Setup akan terbuka otomatis setelah login.' + #13#10#13#10 +
        'Windows must restart to continue the Lite Alpine (WSL1) installation.' + #13#10 +
        'Setup will resume automatically after you log in.', mbError, MB_OK);
    end;
  end else
    Result := True;
end;

procedure InitializeWizard;
begin
  CheckPage := CreateCustomPage(wpWelcome, 'Cek Sistem',
    'Setup memeriksa kesiapan Windows. Tekan Lanjut untuk memilih komponen.');

  CheckMemo := TNewMemo.Create(CheckPage);
  CheckMemo.Parent := CheckPage.Surface;
  CheckMemo.Left := 0;
  CheckMemo.Top := 0;
  CheckMemo.Width := CheckPage.SurfaceWidth;
  CheckMemo.Height := CheckPage.SurfaceHeight;
  CheckMemo.ReadOnly := True;
  CheckMemo.ScrollBars := ssVertical;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = CheckPage.ID then
    FillCheckMemo;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpSelectComponents then begin
    if WizardIsComponentSelected('wsl1') and (not WslCapable) then begin
      AppLog('wsl1 deselected: OS not capable');
      SuppressibleMsgBox('Lite Alpine (WSL1) tidak didukung di Windows ini.' + #13#10 +
        'Komponen dilewati; MBBIDE tetap akan diinstal.', mbInformation, MB_OK, IDOK);
      WizardSelectComponents('core');
    end;
  end;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := Restarted;
end;

function NeedRestart: Boolean;
begin
  Result := RestartNeeded;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then begin
    StopExistingServer;
  end else if CurStep = ssPostInstall then begin
    if WizardIsComponentSelected('wsl1') then begin
      if not WslCapable then
        AppLog('wsl1 selected but OS not capable; skipping WSL stage')
      else
        RunWslStage;
    end else
      AppLog('wsl1 component not selected');
  end else if CurStep = ssDone then begin
    if Restarted and (not RestartNeeded) then begin
      RegDeleteValue(HKA, RunOnceKey, RunOnceName);
      AppLog('cleared RunOnce entry');
    end;
    AppLog('setup done (restart needed=' + BoolStr(RestartNeeded) + ')');
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RC: Integer;
begin
  if CurUninstallStep = usUninstall then begin
    if FileExists(ExpandConstant('{app}\.wsl-imported')) then begin
      RC := -1;
      Exec(ExpandConstant('{sys}\wsl.exe'), '--unregister ' + DistroName, '',
        SW_HIDE, ewWaitUntilTerminated, RC);
    end;
  end;
end;
