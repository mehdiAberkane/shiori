; NSIS installer hooks for Shiori (SHI-33)
; Adds "Ouvrir avec Shiori" to the Windows Explorer folder context menu (per-user HKCU)

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithShiori" "" "Ouvrir avec Shiori"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithShiori" "Icon" "$INSTDIR\Shiori.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenWithShiori\command" "" '"$INSTDIR\Shiori.exe" "%1"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenWithShiori"
!macroend
