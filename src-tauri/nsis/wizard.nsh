; Nemo brand installer wizard (prototype C, "brand immersive").
;
; The UI is drawn by the NemoWiz plugin (nsis/wizard/nemowiz.c, 32-bit DLL) in
; an overlay window that covers the stock NSIS wizard frame:
;   C1 welcome  ->  C2 install location + options  ->  C3 installing  ->  C4 done
;
; installer.nsi declares three pages that use the functions below:
;   Page custom NemoWizardPage      ; C1 + C2, starts the install
;   Page instfiles                  ; stock page, hidden, runs Section Install
;   Page custom NemoFinishPage      ; C4
;
; Keep this file ASCII-only: the plugin renders all localised text itself.
; Language: the wizard defaults to Simplified Chinese (forced below, whatever
; the system UI language is); every page carries a [Chinese][English] switch
; and GetLang reports the final choice so $LANGUAGE can be synced with it.

; Choices reported by the wizard. .onInit presets them for silent / passive
; installs where the wizard pages are skipped.
Var WizResult
Var WizDir
Var WizDesktop
Var WizStartMenu
Var WizPrevVersion
Var WizVersionKind
Var WizLang
Var NemoDirWritable

; C1 welcome -> C2 location / options. Blocks inside the plugin until the user
; clicks "Install", "Cancel" or closes the window.
Function NemoWizardPage
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Abort
  ${EndIf}

  ; Classify the existing installation so C1 can word its tagline.
  ClearErrors
  ReadRegStr $WizPrevVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $WizPrevVersion == ""
    StrCpy $WizVersionKind "new"
  ${Else}
    nsis_tauri_utils::SemverCompare "${VERSION}" $WizPrevVersion
    Pop $VersionCompareResult
    ${If} $VersionCompareResult = 1
      StrCpy $WizVersionKind "upgrade"
    ${ElseIf} $VersionCompareResult = -1
      StrCpy $WizVersionKind "downgrade"
    ${Else}
      StrCpy $WizVersionKind "same"
    ${EndIf}
  ${EndIf}

  ; The installer runs as the current user.  If the recorded install folder
  ; (e.g. C:\Program Files\... from an older or manual pick) is not writable
  ; for this account, fall back to the per-user default and treat the run as a
  ; fresh install; otherwise every File would pop NSIS's stock Abort/Retry/
  ; Ignore error box and the install would end up "succeeding" with 0 files.
  NemoWiz::DirWritable "$INSTDIR"
  Pop $NemoDirWritable
  ${If} $NemoDirWritable != "1"
    StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    StrCpy $WizPrevVersion ""
    StrCpy $WizVersionKind "new"
  ${EndIf}

  ; Prefer Simplified Chinese by default, regardless of the system UI language.
  ; The plugin shows a [Chinese][English] switch on every page to flip it.
  StrCpy $LANGUAGE 2052

  ; existingVersion appVersion installDir estimatedKB language versionKind defaultDir
  ; defaultDir = the per-user folder the wizard may switch to when the user picks
  ; a folder this account cannot write to (see offer_default_dir in nemowiz.c).
  NemoWiz::Page1 "$WizPrevVersion" "${VERSION}" "$INSTDIR" "${ESTIMATEDSIZE}" "$LANGUAGE" "$WizVersionKind" "$LOCALAPPDATA\${PRODUCTNAME}"
  Pop $WizResult
  ${If} $WizResult != "install"
    ; "Cancel" on C1 (or the window was closed): leave without installing.
    Quit
  ${EndIf}

  ; Mirror the language chosen in the wizard into NSIS's own (hidden) pages so
  ; stock strings and error messages match the overlay.
  NemoWiz::GetLang
  Pop $WizLang
  ${If} $WizLang != ""
    StrCpy $LANGUAGE $WizLang
  ${EndIf}

  NemoWiz::GetDir
  Pop $WizDir
  ${If} $WizDir != ""
    StrCpy $INSTDIR $WizDir
  ${EndIf}

  NemoWiz::GetOption "desktop"
  Pop $WizDesktop
  ${If} $WizDesktop == ""
    StrCpy $WizDesktop 1
  ${EndIf}

  NemoWiz::GetOption "startmenu"
  Pop $WizStartMenu
  ${If} $WizStartMenu == ""
    StrCpy $WizStartMenu 1
  ${EndIf}

  ; Switch the overlay to C3 before NSIS creates the hidden instfiles page.
  NemoWiz::EnterInstall
FunctionEnd

; C4 done. "Launch" starts the app right away; either choice closes the wizard.
Function NemoFinishPage
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Abort
  ${EndIf}

  NemoWiz::Done
  Pop $WizResult
  ${If} $WizResult == "launch"
    Call RunMainBinary
  ${EndIf}
FunctionEnd
