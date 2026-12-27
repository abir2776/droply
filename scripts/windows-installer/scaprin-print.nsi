Unicode true
Name "Scaprin Print"
OutFile "${OUTPUT}"
RequestExecutionLevel user
CRCCheck force
SetCompressor /SOLID lzma
ShowInstDetails show
AutoCloseWindow true
InstallDir "$LOCALAPPDATA\Programs\Scaprin Print"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Scaprin Print"
VIAddVersionKey "FileDescription" "Scaprin Print Setup"
VIAddVersionKey "FileVersion" "${VERSION}.0"
VIAddVersionKey "LegalCopyright" "Scaprin"

!include LogicLib.nsh
!include x64.nsh
!include WinVer.nsh

!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\Scaprin Print"
!define AppDir "$INSTDIR\packages\${PACKAGE_ID}"
!define AppExe "${AppDir}\Scaprin Print.exe"

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Scaprin Print requires 64-bit Windows 10 or later."
    Abort
  ${EndIf}
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Scaprin Print"
FunctionEnd

Section "Scaprin Print"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "install-printer.ps1"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-printer.ps1" -ArchiveUrl "${ARCHIVE_URL}" -ExpectedHash "${ARCHIVE_SHA256}" -PackagePath "${AppDir}"'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_ICONSTOP "Scaprin Print could not be installed. Check your internet connection and the setup details, then run this installer again."
    SetErrorLevel 1
    Abort
  ${EndIf}

  SetOutPath "${AppDir}"
  CreateShortCut "$SMPROGRAMS\Scaprin Print.lnk" "${AppExe}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UninstallKey}" "DisplayName" "Scaprin Print"
  WriteRegStr HKCU "${UninstallKey}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UninstallKey}" "Publisher" "Scaprin"
  WriteRegStr HKCU "${UninstallKey}" "DisplayIcon" '${AppExe}'
  WriteRegStr HKCU "${UninstallKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UninstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${UninstallKey}" "NoRepair" 1
  Exec '"${AppExe}"'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Scaprin Print"
  Delete "$SMPROGRAMS\Scaprin Print.lnk"
  DeleteRegKey HKCU "${UninstallKey}"
  RMDir /r /REBOOTOK "$INSTDIR\packages"
  Delete /REBOOTOK "$INSTDIR\Uninstall.exe"
  RMDir /REBOOTOK "$INSTDIR"
SectionEnd
