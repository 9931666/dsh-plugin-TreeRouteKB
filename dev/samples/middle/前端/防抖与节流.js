// 防抖与节流：实现与使用场景

/**
 * 防抖 debounce：事件停止触发 delay 毫秒后才执行一次。
 * 适合搜索框输入、窗口 resize 等「只关心最后一次」的场景。
 */
function debounce(fn, delay = 300) {
  let timer = null
  return function debounced(...args) {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn.apply(this, args)
    }, delay)
  }
}

/**
 * 节流 throttle：固定时间窗口内最多执行一次。
 * 适合滚动加载、鼠标移动等「需要持续但不要太频繁」的场景。
 */
function throttle(fn, interval = 200) {
  let last = 0
  return function throttled(...args) {
    const now = Date.now()
    if (now - last >= interval) {
      last = now
      fn.apply(this, args)
    }
  }
}

// 带首次立即执行与末次补执行的节流（更完整）
function throttleAdvanced(fn, interval = 200, options = {}) {
  const { leading = true, trailing = true } = options
  let last = 0
  let timer = null
  return function throttled(...args) {
    const now = Date.now()
    if (!last && !leading) last = now
    const remaining = interval - (now - last)
    if (remaining <= 0) {
      if (timer) { clearTimeout(timer); timer = null }
      last = now
      fn.apply(this, args)
    } else if (!timer && trailing) {
      timer = setTimeout(() => {
        last = leading ? Date.now() : 0
        timer = null
        fn.apply(this, args)
      }, remaining)
    }
  }
}

module.exports = { debounce, throttle, throttleAdvanced }
