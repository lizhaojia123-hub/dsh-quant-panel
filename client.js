window.__ModuleLoader__.load({id:`dsh-quant-panel`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});let react=require(`react`);

/* 谷形选股 — DSHM 客户端入口
 * 在侧栏底部注册一个「谷」按钮，点击弹出全屏面板，内嵌宿主端 /quant/ 页面。
 */

var BTN = {
  display: `flex`, alignItems: `center`, justifyContent: `center`,
  width: `32px`, height: `32px`, borderRadius: `8px`, border: `none`,
  cursor: `pointer`, fontSize: `15px`, fontWeight: `800`, lineHeight: `1`,
  background: `linear-gradient(145deg, #e0b642, #9a7620)`, color: `#14100a`,
  boxShadow: `0 2px 8px rgba(224,182,66,.35)`, fontFamily: `inherit`,
}

var MASK = {
  position: `fixed`, inset: `0`, zIndex: `99999`,
  background: `#0d1014`, display: `flex`, flexDirection: `column`,
}

var BAR = {
  display: `flex`, alignItems: `center`, gap: `10px`, flex: `none`,
  padding: `10px 14px`, background: `#161b23`, borderBottom: `1px solid #262e3a`,
  paddingTop: `calc(10px + env(safe-area-inset-top))`,
}

var TITLE = { fontSize: `15px`, fontWeight: `700`, color: `#e6edf3`, fontFamily: `inherit` }
var SPACER = { flex: `1` }

var CLOSE = {
  width: `32px`, height: `32px`, borderRadius: `8px`, border: `1px solid #262e3a`,
  background: `#1c222c`, color: `#8b98a8`, fontSize: `16px`, cursor: `pointer`,
  display: `flex`, alignItems: `center`, justifyContent: `center`, fontFamily: `inherit`,
}

var FRAME = { flex: `1`, width: `100%`, border: `none`, background: `#0d1014`, display: `block` }

function QuantPanel() {
  var state = react.useState(false)
  var open = state[0], setOpen = state[1]

  var children = [
    react.createElement(`button`, {
      key: `btn`, style: BTN, title: `谷形选股`, onClick: function () { setOpen(true) },
    }, `谷`),
  ]

  if (open) {
    children.push(react.createElement(`div`, { key: `mask`, style: MASK },
      react.createElement(`div`, { style: BAR },
        react.createElement(`span`, { style: TITLE }, `谷形选股`),
        react.createElement(`div`, { style: SPACER }),
        react.createElement(`button`, {
          style: CLOSE, title: `关闭`, onClick: function () { setOpen(false) },
        }, `✕`),
      ),
      react.createElement(`iframe`, { src: `/quant/`, style: FRAME, title: `谷形选股` }),
    ))
  }

  return react.createElement(react.Fragment, null, children)
}

var inject = [`slots`]

function apply(ctx) {
  ctx.slots.inject(`sidebar.footer.action`, function () {
    return ctx.slots.register({ name: `sidebar.footer.action`, id: `quant-panel` }, QuantPanel)
  })
}

exports.apply = apply
exports.inject = inject
return module.exports}});
