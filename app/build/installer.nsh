; Kaldırırken "Windows ile başlat" kaydı da silinsin (güncellemede korunur).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.copypaste.app"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.CopyPaste"
  ${endIf}
!macroend
