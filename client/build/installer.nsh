; 설치 프로그램에 끼워 넣는 부분(electron-builder 가 build\installer.nsh 를 저절로 읽는다).
; 새 버전을 설치할 때 이전 프로그램 폴더를 통째로 지우는데, 그 안의 data 폴더(붙여넣어 보낸 사진 원본)는 남겨야 한다.
; 그래서 지우기 직전에 옆으로 옮겨 두었다가 설치가 끝나면 되돌린다. 옛 버전 위에 설치할 때도 동작한다.
!include "getProcessInfo.nsh"
Var pid
!ifndef BUILD_UNINSTALLER
  Var dataKeep                           ; 옮겨 둔 자리(이전 버전을 지울 때 레지스트리도 지워지므로 변수에 둔다)
!endif

!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING        ; 원래 하던 일: 켜져 있는 프로그램 닫기
  !ifndef BUILD_UNINSTALLER
    Push $R8
    ReadRegStr $R8 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R8 != ""
    ${andIf} ${FileExists} "$R8\data\*.*"
      ClearErrors
      Rename "$R8\data" "$R8.data-keep"  ; 같은 드라이브 안이라 옮기는 데 시간이 걸리지 않는다
      ${if} ${Errors}
        ClearErrors
        MessageBox MB_OK|MB_ICONEXCLAMATION "보낸 사진이 들어 있는 data 폴더를 옮기지 못해 설치를 멈췄습니다.$\r$\n$R8\data 를 열어 둔 프로그램을 닫고 다시 설치해 주세요." /SD IDOK
        SetErrorLevel 2
        Quit
      ${endIf}
      StrCpy $dataKeep "$R8.data-keep"
    ${endIf}
    Pop $R8
  !endif
!macroend

!macro customInstall
  ${if} $dataKeep != ""
    ClearErrors
    Rename "$dataKeep" "$INSTDIR\data"
    ${if} ${Errors}                      ; 설치 위치를 다른 드라이브로 바꾼 경우
      ClearErrors
      CreateDirectory "$INSTDIR\data"
      CopyFiles /SILENT "$dataKeep\*.*" "$INSTDIR\data"
      ${ifNot} ${Errors}
        RMDir /r "$dataKeep"
      ${endIf}
    ${endIf}
  ${endIf}
!macroend
