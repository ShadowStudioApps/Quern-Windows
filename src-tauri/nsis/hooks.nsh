; Quern for Windows NSIS installer hooks
; Cleans up the per-user autostart entry on real uninstall only.
; During an update install, Tauri passes /UPDATE and sets $UpdateMode = 1,
; so the user's "Start with Windows" setting is preserved across updates.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "QuernWindows"
  ${EndIf}
!macroend
