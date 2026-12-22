/* 在 Google 嵌入地图（行程栏里藏着的那个 iframe）里运行：
   等它请求「directions」那层瓦片，把瓦片地址发回行程栏（ext/groute.js 用它来描路线） */
(() => {
  if (window.top === window) return; // 只在被嵌进行程栏时干活
  let sent = false;
  const check = (name) => {
    if (sent || !/2sdirections/.test(name)) return;
    sent = true;
    try { chrome.runtime.sendMessage({ t: 'groute', href: location.href, url: name }); } catch (e) {}
  };
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => check(e.name))).observe({ type: 'resource', buffered: true });
  } catch (e) {
    const iv = setInterval(() => { performance.getEntriesByType('resource').forEach((e) => check(e.name)); if (sent) clearInterval(iv); }, 300);
    setTimeout(() => clearInterval(iv), 30000);
  }
})();
