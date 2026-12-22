; 安装程序和卸载程序里装、卸虚拟麦克风的驱动 VB-CABLE，由 package.json 的 build.nsis.include 引入。
; 装卸都交给程序自己：带 --virtual-mic-driver=install / =uninstall 启动时程序不开窗口，做完以结果作退出码退出
; (src/main/virtual-mic/driver-setup.ts)。驱动包是程序带的 vendor/vbcable(asar 关着，程序的文件在 $INSTDIR\resources\app 下)；
; 没带驱动包的安装包里这两步都不做。VB-CABLE 是 VB-Audio 的捐赠软件(www.vb-cable.com)，装的时候在安装的明细里写一行来源。
; 安装(customInstall)：只在全新安装时做，程序里的更新(命令行带 --updated)不做。系统里没有这个驱动时系统显示确认窗口，
;   选了否、或驱动没装上时，程序照样装好。
; 卸载(customUnInstall)：安装程序运行旧的卸载程序时(命令行带 /KEEP_APP_DATA 或 --updated)不动驱动；用户自己卸载时，
;   系统里装着这个驱动就卸掉(系统显示确认窗口)，选了否或卸不掉时程序照样卸掉。这一步在删程序的文件之前。

!include LogicLib.nsh
!include FileFunc.nsh

; 程序带的 VB-CABLE 安装程序
!define VIRTUAL_MIC_PACKAGE "$INSTDIR\resources\app\vendor\vbcable\VBCABLE_Setup_x64.exe"
; 程序的可执行文件
!define VIRTUAL_MIC_APP "$INSTDIR\${APP_EXECUTABLE_FILENAME}"

!macro customInstall
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "${VIRTUAL_MIC_PACKAGE}"
    Push $0
    DetailPrint "Virtual microphone driver: VB-CABLE by VB-Audio (donationware, www.vb-cable.com)"
    nsExec::Exec '"${VIRTUAL_MIC_APP}" --virtual-mic-driver=install'
    Pop $0
    DetailPrint "Virtual microphone driver: result $0"
    ClearErrors
    Pop $0
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "${VIRTUAL_MIC_PACKAGE}"
  ${AndIf} ${FileExists} "${VIRTUAL_MIC_APP}"
    Push $0
    Push $1
    ; 安装程序运行的卸载带 /KEEP_APP_DATA，用户自己卸载时没有
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/KEEP_APP_DATA" $1
    ${If} ${Errors}
      nsExec::Exec '"${VIRTUAL_MIC_APP}" --virtual-mic-driver=uninstall'
      Pop $1
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  ${EndIf}
!macroend
