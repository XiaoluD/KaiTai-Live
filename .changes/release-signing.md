---
area: build
type: feature
since: v1.9.7
---

安装包的签名链路已改成可选：配好签名证书就出 Developer ID 签名 + 公证的正式包，没配则与以前完全一样。

- 为什么要做：adhoc 签名（原来唯一的签名方式）在 Gatekeeper 眼里等于没签名，`spctl -a` 直接
  rejected，别人第一次打开必须右键 →「打开」才能绕过；而且在这种签名下，更新链路的
  `codesign --verify` 只能证明「包内自洽」，挡不住安装包被整体替换。
- 配了证书之后的差别：首次打开不再需要右键；`spctl -a` 能放行；更新时的签名校验从
  「自查自洽」升级成有来源背书的校验。**没配证书的版本行为一个字都没变**，这一点是有意的——
  免得因为缺一个 secret 就让 CI 整体红掉。
- 硬化运行时（Hardened Runtime）同时打开。默认会连累两类能力，都已用 entitlements 补上：
  网页 JS 引擎需要 `allow-jit`，随包带的 libmpv 来自 Homebrew、没有同一个 Team ID，
  需要 `disable-library-validation`；连麦还要麦克风与摄像头授权。
- 顺序上有个坑：公证必须在打分发 zip **之前**完成（`notarytool submit` → `stapler staple`
  → 再压缩），否则用户拿到的是没有票据的包，等于白签。
- 现状说明：仓库目前没有付费证书，所以发出去的仍是 adhoc 包，首次打开仍需右键。签名与公证
  的 CI 步骤已经就位，拿到证书后填六个 secret 即可，代码不必再改。公证与 `spctl` 放行这两步
  在本地无法验证，尚未实跑通过。
