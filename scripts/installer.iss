; Inno Setup script for the PiG desktop app.
; Built by scripts/build-desktop.js, which passes AppVersion, SourceDir, OutputDir and
; SetupIcon as /D defines. Installs for all users (Program Files + admin).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\build\desktop\app\PiG-win32-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\build\desktop"
#endif
; ChineseSimplified.isl is a third-party translation and is not guaranteed to be
; present in a stock Inno Setup 6 install. build-desktop.js sets HasChineseIsl only
; when the file exists, so a CI install (choco install innosetup) compiles with English.
#ifndef HasChineseIsl
  #define HasChineseIsl 0
#endif

[Setup]
AppId={{7D4C2F6E-3B9A-4E51-8C2D-9A6F0B1E5C73}
AppName=PiG
AppVersion={#AppVersion}
AppVerName=PiG {#AppVersion}
AppPublisher=PiG
AppPublisherURL=https://github.com/i314q159/pig_vscode
AppSupportURL=https://github.com/i314q159/pig_vscode/issues
AppUpdatesURL=https://github.com/i314q159/pig_vscode/releases
DefaultDirName={autopf}\PiG
DefaultGroupName=PiG
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=PiG-Setup-{#AppVersion}
#ifdef SetupIcon
SetupIconFile={#SetupIcon}
#endif
UninstallDisplayIcon={app}\PiG.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UsePreviousAppDir=no
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
#if HasChineseIsl
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
#endif

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\PiG"; Filename: "{app}\PiG.exe"
Name: "{group}\{cm:UninstallProgram,PiG}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\PiG"; Filename: "{app}\PiG.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\PiG.exe"; Description: "{cm:LaunchProgram,PiG}"; Flags: nowait postinstall skipifsilent
