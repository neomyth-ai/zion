; Zion 4.2.0 for Windows 10 & Windows 11 — Modern Per-User / All-Users Inno Setup 6 Installer
; Built by NeoMyth.ai (https://github.com/neomyth-ai/zion)

#ifndef AppVersion
  #define AppVersion "4.2.0"
#endif
#ifndef AppArch
  #define AppArch "x64"
#endif
#ifndef StageDir
  #define StageDir "..\..\build\stage-x64"
#endif

[Setup]
AppId={{9F4E82C1-7B3A-4D19-AE56-3C8F2A91E704}
AppName=Zion
AppVersion={#AppVersion}
AppVerName=Zion {#AppVersion}
AppPublisher=NeoMyth.ai
AppPublisherURL=https://github.com/neomyth-ai/zion
AppSupportURL=https://github.com/neomyth-ai/zion/issues
AppUpdatesURL=https://github.com/neomyth-ai/zion/releases
DefaultDirName={autopf}\Zion
DefaultGroupName=Zion
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible arm64
ArchitecturesInstallIn64BitMode=x64compatible arm64
SetupIconFile=..\assets\zion.ico
UninstallDisplayIcon={app}\Zion.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no
OutputDir=..\..\build
OutputBaseFilename=Zion-Setup-{#AppVersion}-Windows-{#AppArch}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "addtopath"; Description: "Add 'zion' CLI & AI Agent MCP command to user PATH"; GroupDescription: "AI Filmmaker & AI Agent Integration:"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Zion"; Filename: "{app}\Zion.exe"; Comment: "Zion — 3D Cinema Camera, Set-Blocking & AI Agent Previz Studio"
Name: "{autodesktop}\Zion"; Filename: "{app}\Zion.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}\bin"; Tasks: addtopath; Check: NeedsAddPath(ExpandConstant('{app}\bin'))

[Run]
Filename: "{app}\Zion.exe"; Description: "Launch Zion 3D Cinema Camera Studio"; Flags: nowait postinstall skipifsilent

[Code]
function NeedsAddPath(Param: string): boolean;
var
  OrigPath: string;
begin
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Environment', 'Path', OrigPath) then
  begin
    Result := True;
    exit;
  end;
  Result := Pos(';' + Uppercase(Param) + ';', ';' + Uppercase(OrigPath) + ';') = 0;
end;

function HasWebView2Runtime(): Boolean;
var
  Ver: String;
begin
  Result :=
    (RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0')) or
    (RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0'));
end;
