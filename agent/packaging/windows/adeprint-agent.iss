; AdePrint Agent - Instalador Profesional Windows (Inno Setup 6+)
; Compilar con: iscc adeprint-agent.iss

#define MyAppName "AdePrint Agent"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "AdePrint"
#define MyAppURL "http://panel.tudominio.com:7777"
#define MyAppExeName "adeprint-agent.exe"

[Setup]
AppId={{8D6E4A71-9E2C-4F55-A58E-0B5E2C3E9A11}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\AdePrint
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputDir=..\..\dist
OutputBaseFilename=AdePrint-Agent-Setup-{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Files]
Source: "..\..\dist\adeprint-agent_windows_amd64_v1\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
; Opcional: incluir SumatraPDF.exe portable para impresion silenciosa de PDF Carta/A4
; Source: "vendor\SumatraPDF.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
; Acceso directo disfrazado en modo ventana de aplicacion sin barra de direcciones
Name: "{autodesktop}\AdePrint Panel"; Filename: "msedge.exe"; Parameters: "--app={#MyAppURL}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"; Comment: "Abrir Panel de Impresion AdePrint"
Name: "{group}\AdePrint Panel"; Filename: "msedge.exe"; Parameters: "--app={#MyAppURL}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{group}\Desinstalar AdePrint"; Filename: "{uninstallexe}"

[Run]
; Registrar y arrancar el Windows Service automaticamente
Filename: "{app}\{#MyAppExeName}"; Parameters: "--install"; StatusMsg: "Registrando e iniciando servicio AdePrintAgent..."; Flags: runhidden waituntilterminated
; Abrir panel de configuracion al finalizar en modo ventana --app
Filename: "{app}\{#MyAppExeName}"; Parameters: "--open-ui"; Description: "Abrir panel de configuracion de AdePrint"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\{#MyAppExeName}"; Parameters: "--uninstall"; RunOnceId: "UninstallAdePrintService"; Flags: runhidden waituntilterminated

[Code]
procedure EnsureHostsEntry();
var
  HostsPath: String;
  Lines: TArrayOfString;
  I: Integer;
  Line, TrimLine: String;
  Found: Boolean;
begin
  HostsPath := ExpandConstant('{sys}\drivers\etc\hosts');
  Found := False;

  if FileExists(HostsPath) then
  begin
    if LoadStringsFromFile(HostsPath, Lines) then
    begin
      for I := 0 to GetArrayLength(Lines) - 1 do
      begin
        Line := Lines[I];
        TrimLine := Trim(Line);
        if (Length(TrimLine) > 0) and (Copy(TrimLine, 1, 1) <> '#') then
        begin
          if (Pos('127.0.0.1', TrimLine) > 0) and (Pos('panel.tudominio.com', LowerCase(TrimLine)) > 0) then
          begin
            Found := True;
            Break;
          end;
        end;
      end;
    end;
  end;

  if not Found then
  begin
    SaveStringToFile(HostsPath, #13#10 + '127.0.0.1 panel.tudominio.com # AdePrint Local Panel' + #13#10, True);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    EnsureHostsEntry();
  end;
end;
