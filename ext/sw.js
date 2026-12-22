// 行程栏只在你点了图标的那个标签页出现，其他标签页不受影响
const setup = () => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
};
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
setup();

chrome.action.onClicked.addListener((tab) => {
  // 两个调用都不能等（await），否则 Chrome 会认为不是用户点击触发的，拒绝打开
  chrome.sidePanel.setOptions({ tabId: tab.id, path: 'ext/panel.html?tab=' + tab.id, enabled: true }).catch(() => {});
  chrome.sidePanel.open({ tabId: tab.id }).catch((e) => console.warn('打开行程栏失败', e));
});
