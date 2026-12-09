// 顶栏样式快照的**比对口径**（单点维护）：谁读谁就 require 这里。
//
// 两套属性集分开写的原因：它们是两类判据，容差不同。
//   STRICT —— 主题层直接负责的值，必须逐字相等（没有容差可言）
//   LOOSE  —— 布局派生值，字体度量在不同机器上有亚像素差，给 ±1px
module.exports = {
  STRICT: [
    'color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor',
    'borderTopWidth', 'borderTopStyle', 'borderRadius', 'boxShadow', 'opacity',
    'fontSize', 'fontWeight', 'letterSpacing', 'fontFamily', 'lineHeight',
    'display', 'position', 'textAlign', 'whiteSpace', 'overflow', 'textOverflow',
    'transition', 'cursor', 'appRegion', 'WebkitAppRegion',
  ],
  LOOSE: ['width', 'height', 'padding', 'margin', 'gap'],
};
