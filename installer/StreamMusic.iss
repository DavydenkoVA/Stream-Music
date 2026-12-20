#ifndef SourceDir
  #define SourceDir "..\artifacts\app"
#endif
[Setup]
AppId={{949744B6-16D9-4509-8BB0-70C24186ED7A}
AppName=Stream Music
AppVersion=0.2.0
DefaultDirName={localappdata}\StreamMusic\app
DefaultGroupName=Stream Music
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir=..\artifacts
OutputBaseFilename=StreamMusic-Setup-0.2.0
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\StreamMusic.exe
CloseApplications=yes

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "task.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\extension\dist\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Управление очередью"; Filename: "http://127.0.0.1:17845/"
Name: "{group}\Запустить Stream Music"; Filename: "{app}\StreamMusic.exe"
Name: "{group}\Расширение Chrome"; Filename: "{app}\extension"
Name: "{group}\Инструкция"; Filename: "{app}\Инструкция.html"

[Run]
Filename: "http://127.0.0.1:17845/"; Description: "Открыть управление очередью"; Flags: shellexec postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\task.ps1"" -Remove"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveTask"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var ExitCode: Integer;
begin
  if CurStep = ssPostInstall then
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\task.ps1') + '"',
      ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
      MsgBox('Не удалось настроить автозапуск. Запустите Stream Music через меню Пуск и проверьте регистрацию задания task.ps1.', mbError, MB_OK);
end;
