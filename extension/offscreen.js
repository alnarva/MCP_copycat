setInterval(() => {
  chrome.runtime.sendMessage({ type: "DEBCHROME_KEEPALIVE" }).catch(() => {});
}, 20000);
