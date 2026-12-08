---
area: watch
type: fix
since: v1.9.0
---

修复"说话降背景音"从不生效：LiveKit 事件名误写 activeSpeakers（正确为 activeSpeakersChanged），避让逻辑是死代码；通话条新增「背景音」滑杆调节避让深度（0%=关闭，默认 30%，记住设置）。
