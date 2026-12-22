; Quern for Windows NSIS installer hooks
; Cleans up per-user registry entries on real uninstall only.
; During an update install, Tauri passes /UPDATE and sets $UpdateMode = 1,
; so user settings, protocol handlers, and backup keys are preserved across updates.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "QuernWindows"
    DeleteRegKey HKCU "Software\Classes\quern"

    ; Restore or remove HKCU stremio:// ONLY if it belongs to Quern (case-insensitive check)
    ReadRegStr $0 HKCU "Software\Classes\stremio\shell\open\command" ""
    System::Call 'shlwapi::StrStrIW(w r0, w "quern-windows.exe") p .r1'
    ${If} $1 != 0
      ReadRegStr $2 HKCU "Software\Quern\StremioBackup" "Existed"
      ${If} $2 == "1"
        ReadRegStr $3 HKCU "Software\Quern\StremioBackup" "Root"
        ReadRegStr $4 HKCU "Software\Quern\StremioBackup" "HadUrlProtocol"
        ReadRegStr $5 HKCU "Software\Quern\StremioBackup" "Command"
        ${If} $5 != ""
          WriteRegStr HKCU "Software\Classes\stremio" "" "$3"
          ${If} $4 == "1"
            WriteRegStr HKCU "Software\Classes\stremio" "URL Protocol" ""
          ${Else}
            DeleteRegValue HKCU "Software\Classes\stremio" "URL Protocol"
          ${EndIf}
          WriteRegStr HKCU "Software\Classes\stremio\shell\open\command" "" "$5"
        ${Else}
          DeleteRegKey HKCU "Software\Classes\stremio"
        ${EndIf}
      ${Else}
        DeleteRegKey HKCU "Software\Classes\stremio"
      ${EndIf}
    ${EndIf}

    ; Always remove Quern's backup key on real uninstall
    DeleteRegKey HKCU "Software\Quern\StremioBackup"
    DeleteRegKey /ifempty HKCU "Software\Quern"
  ${EndIf}
!macroend
