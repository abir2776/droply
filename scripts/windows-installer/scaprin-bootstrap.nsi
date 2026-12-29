Unicode true
Name "Scaprin Print Setup"
OutFile "${OUTPUT}"
RequestExecutionLevel user
CRCCheck force
AutoCloseWindow true
ShowInstDetails show

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Scaprin Print"
VIAddVersionKey "FileDescription" "Scaprin Print Online Setup"
VIAddVersionKey "FileVersion" "${VERSION}.0"

!include LogicLib.nsh
!include x64.nsh
!include WinVer.nsh

Page instfiles

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Scaprin Print requires 64-bit Windows 10 or later."
    Abort
  ${EndIf}
FunctionEnd

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "download-printer.ps1"
  DetailPrint "Downloading Scaprin Print. Keep this window open."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\download-printer.ps1" -InstallerUrl "${INSTALLER_URL}" -ExpectedHash "${INSTALLER_SHA256}"'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_ICONSTOP "Scaprin Print setup could not finish. Check the message above or download the offline installer from scaprin.com."
    SetErrorLevel 1
    Abort
  ${EndIf}
SectionEnd
