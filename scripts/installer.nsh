; 在安装程序和卸载程序中安装、卸载虚拟麦克风的驱动 VB-CABLE，由 package.json 的 build.nsis.include 引入。
; 安装和卸载均交由程序自身完成：附带 --virtual-mic-driver=install / =uninstall 启动时程序不显示窗口，完成后以结果作为退出码退出
; (src/main/virtual-mic/driver-setup.ts)。驱动包为程序附带的 vendor/vbcable(asar 已关闭，程序的文件位于 $INSTDIR\resources\app 下)；
; 未附带驱动包的安装包不安装、不卸载驱动。VB-CABLE 是 VB-Audio 的捐赠软件(www.vb-cable.com)，安装时在安装明细中写入一行来源。
; 安装(customInstall)：每个用户仅执行一次，全新安装与程序内的更新均计入；执行后在注册表中记录(VIRTUAL_MIC_REG_KEY 下的
;   VIRTUAL_MIC_REG_VALUE)，此后的安装和更新不再执行。系统中不存在该驱动时系统显示确认窗口，选择「否」或驱动未安装成功时，
;   程序仍完成安装，且同样记录为已执行。
; 卸载(customUnInstall)：安装程序运行旧的卸载程序时(命令行带 /KEEP_APP_DATA 或 --updated)不处理驱动和注册表中的记录；
;   用户自行卸载时，系统中已安装该驱动则予以卸载(系统显示确认窗口)，选择「否」或无法卸载时程序仍完成卸载，并删除注册表中的记录。
;   此项在删除程序的文件之前执行。

!include LogicLib.nsh
!include FileFunc.nsh

; 程序附带的 VB-CABLE 安装程序
!define VIRTUAL_MIC_PACKAGE "$INSTDIR\resources\app\vendor\vbcable\VBCABLE_Setup_x64.exe"
; 程序的可执行文件
!define VIRTUAL_MIC_APP "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
; 当前用户的注册表中记录「已执行过驱动安装」的键和值
!define VIRTUAL_MIC_REG_KEY "Software\konkon-lab\FoxPanel"
!define VIRTUAL_MIC_REG_VALUE "VirtualMicDriverOffered"

!macro customInstall
  ${If} ${FileExists} "${VIRTUAL_MIC_PACKAGE}"
    Push $0
    ReadRegStr $0 HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}"
    ${If} $0 == ""
      DetailPrint "Virtual microphone driver: VB-CABLE by VB-Audio (donationware, www.vb-cable.com)"
      nsExec::Exec '"${VIRTUAL_MIC_APP}" --virtual-mic-driver=install'
      Pop $0
      DetailPrint "Virtual microphone driver: result $0"
      WriteRegStr HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}" "1"
    ${EndIf}
    ClearErrors
    Pop $0
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $0
    Push $1
    ; 由安装程序运行的卸载带 /KEEP_APP_DATA，用户自行卸载时不带
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/KEEP_APP_DATA" $1
    ${If} ${Errors}
      ${If} ${FileExists} "${VIRTUAL_MIC_PACKAGE}"
      ${AndIf} ${FileExists} "${VIRTUAL_MIC_APP}"
        nsExec::Exec '"${VIRTUAL_MIC_APP}" --virtual-mic-driver=uninstall'
        Pop $1
      ${EndIf}
      DeleteRegValue HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}"
      DeleteRegKey /ifempty HKCU "${VIRTUAL_MIC_REG_KEY}"
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  ${EndIf}
!macroend
