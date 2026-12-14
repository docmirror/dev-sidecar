/* eslint-disable no-undef -- ObjC / $ 由 osascript 的 JavaScript for Automation 环境提供 */
// 读取 macOS 当前默认网络是否按流量计费。
// 用法：osascript -l JavaScript net-cost.jxa.js
// 输出：{"expensive":bool,"constrained":bool,"satisfied":bool} 或 {"error":"..."}
// expensive = 蜂窝/个人热点，constrained = 低数据模式，两者都按计费网络处理。
// 这是 macOS 上的 PowerShell+WinRT 对应物：系统自带解释器，无需编译任何二进制。
ObjC.import('Network')
ObjC.import('Foundation')

function writeOut (text) {
  const data = $.NSString.alloc.initWithUTF8String(text).dataUsingEncoding($.NSUTF8StringEncoding)
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data)
}

let snapshot = null

function onPathUpdate (path) {
  if (!path || path.isNil()) {
    return
  }
  snapshot = {
    expensive: !!$.nw_path_is_expensive(path),
    constrained: !!$.nw_path_is_constrained(path),
    satisfied: $.nw_path_get_status(path) === 1,
  }
}

try {
  const monitor = $.nw_path_monitor_create()
  $.nw_path_monitor_set_update_handler(monitor, onPathUpdate)
  $.nw_path_monitor_start(monitor)

  // 首次更新是异步回调，最多等 3 秒
  // eslint-disable-next-line no-unmodified-loop-condition -- snapshot 由 ObjC 回调异步赋值
  for (let waited = 0; waited < 60 && snapshot === null; waited++) {
    $.NSThread.sleepForTimeInterval(0.05)
  }
  $.nw_path_monitor_cancel(monitor)
} catch (e) {
  writeOut(JSON.stringify({ error: String(e) }))
  throw e
}

writeOut(JSON.stringify(snapshot || { error: 'no-path' }))
