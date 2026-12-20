Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinMessages.nsh"

!define APPDIR "$LOCALAPPDATA\Programs\batreader"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\batreader"
Name "batreader"
OutFile "${OUTPUT}"
InstallDir "${APPDIR}"
SetCompressor lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductName" "batreader"
VIAddVersionKey "FileDescription" "batreader Setup"
VIAddVersionKey "LegalCopyright" "Copyright 2026 Bob"

!define MUI_WELCOMEPAGE_TITLE "Install batreader"
!define MUI_WELCOMEPAGE_TEXT "Setup installs batreader for your account. If you already use batreader, close it before continuing.$\r$\n$\r$\nYour books, reading progress and vocabulary stay on this computer."
!define MUI_FINISHPAGE_TEXT "Open batreader or batreader Web from Start. You can also type batreader or batreader web in a new terminal.$\r$\n$\r$\nTo remove the app and keep your books, run batreader uninstall or use Settings > Apps."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Remove batreader from your account? Your books, reading progress, settings and vocabulary will stay on this computer."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${IsNativeAMD64}
  ${AndIfNot} ${IsNativeARM64}
    MessageBox MB_ICONSTOP "batreader requires 64-bit Windows on x64 or ARM64." /SD IDOK
    Abort
  ${EndIf}
  StrCpy $INSTDIR "${APPDIR}"
  IfFileExists "$INSTDIR\*.*" 0 ready
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 != "$INSTDIR"
    MessageBox MB_ICONSTOP "Another folder already exists at $INSTDIR. Move it before installing batreader." /SD IDOK
    Abort
  ${EndIf}
  ready:
FunctionEnd

!macro UpdatePath action
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$INSTDIR\path.ps1" ${action}'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "Windows could not update your user Path. Check the setup details and try again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=3000
!macroend

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR\new"
  ${If} ${IsNativeARM64}
    File /oname=node.exe "${STAGING}/node-arm64"
  ${Else}
    File /oname=node.exe "${STAGING}/node-x64"
  ${EndIf}
  File /r "${STAGING}/app/*"
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\app\*.*" 0 activate
  ClearErrors
  Rename "$INSTDIR\app" "$INSTDIR\previous"
  ${If} ${Errors}
    RMDir /r "$INSTDIR\new"
    MessageBox MB_ICONSTOP "Close batreader and run Setup again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  activate:
  ClearErrors
  Rename "$INSTDIR\new" "$INSTDIR\app"
  ${If} ${Errors}
    Rename "$INSTDIR\previous" "$INSTDIR\app"
    RMDir /r "$INSTDIR\new"
    SetErrorLevel 1
    Abort "Windows could not install batreader."
  ${EndIf}
  RMDir /r "$INSTDIR\previous"
  SetOutPath "$INSTDIR\bin"
  File "batreader.cmd"
  SetOutPath "$INSTDIR"
  File "path.ps1"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "batreader"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  SetOutPath "$PROFILE"
  CreateShortcut "$SMPROGRAMS\batreader.lnk" "$INSTDIR\app\node.exe" '$\"$INSTDIR\app\cli\cli.js$\"'
  CreateShortcut "$SMPROGRAMS\batreader Web.lnk" "$INSTDIR\app\node.exe" '$\"$INSTDIR\app\cli\cli.js$\" web'
  !insertmacro UpdatePath install
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${If} $INSTDIR != "${APPDIR}"
  ${OrIf} $0 != "$INSTDIR"
    Abort "Run the uninstaller from the account that installed batreader."
  ${EndIf}
  SetOutPath "$PROFILE"
  ClearErrors
  FileOpen $1 "$INSTDIR\app\node.exe" a
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "Close batreader and try removing it again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  FileClose $1
  !insertmacro UpdatePath uninstall
  Delete "$SMPROGRAMS\batreader.lnk"
  Delete "$SMPROGRAMS\batreader Web.lnk"
  Delete "$INSTDIR\bin\batreader.cmd"
  RMDir "$INSTDIR\bin"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\path.ps1"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
