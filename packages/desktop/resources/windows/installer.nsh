!macro customInstall
  ; Chromium's sandbox needs read/execute access to the installed runtime files.
  ; https://github.com/electron/electron/issues/49143#issuecomment-3618354787
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-2:(OI)(CI)(RX)"'
  Pop $0
!macroend

; Buff (#1176): перенос установки из папки с именем от opencode.
; Раньше установщик называл папку по имени пакета из исходников — «…\Programs\@opencodedesktop».
; Место прежней установки он берёт из реестра, поэтому обновление так и оставалось бы в ней.
; Если прежняя установка лежит именно там, новая ставится рядом, в папку с нашим именем; прежнюю
; убирает её же удаление, которое установщик запускает сам (данные и настройки оно не трогает).
; Ярлыки при этом создаются заново и ведут в новую папку.
!ifndef BUILD_UNINSTALLER
  Var buffOldInstDir
  Var buffNewInstDir

  !macro customInit
    StrCpy $buffOldInstDir ""
    Push $0
    Push $1
    StrLen $0 "\@opencodedesktop"
    StrCpy $1 $INSTDIR "" -$0
    ${if} $1 == "\@opencodedesktop"
      StrCpy $buffOldInstDir $INSTDIR
      StrCpy $1 $INSTDIR -$0
      StrCpy $INSTDIR "$1\${APP_FILENAME}"
    ${endif}
    Pop $1
    Pop $0
  !macroend
!endif

; Работающую программу установщик ищет по папке установки. При переносе она ещё запущена из
; прежней папки (окно и служба), поэтому на время поиска папка подставляется прежняя — иначе
; удаление прежней установки упёрлось бы в занятые файлы.
; Со своей проверкой шаблон не подключает то, на что опирается его собственная, — подключаем сами.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !ifndef BUILD_UNINSTALLER
    StrCpy $buffNewInstDir $INSTDIR
    ${if} $buffOldInstDir != ""
      StrCpy $INSTDIR $buffOldInstDir
    ${endif}
  !endif
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    StrCpy $INSTDIR $buffNewInstDir
  !endif
!macroend
