/* app.js — sample web app proving the mochichromium webview runs real JS. */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  /* Engine identity: the CEF/Chromium version baked into the User-Agent. */
  var ua = navigator.userAgent || "";
  var m = ua.match(/Chrome\/([0-9.]+)/);
  $("engine").textContent = m ? "Chromium " + m[1] : "Chromium";
  $("ua").textContent = ua.length > 34 ? ua.slice(0, 34) + "…" : ua;
  $("ua").title = ua;
  $("now").textContent = new Date().toLocaleTimeString();
  $("href").textContent = location.href;

  /* Click counter. */
  var n = 0;
  $("ping").addEventListener("click", function () {
    n++;
    $("clicks").textContent = n + " klik";
  });

  /* Live echo — proves DOM events + rendering update in real time. */
  var q = $("q"), echo = $("echo");
  q.addEventListener("input", function () {
    echo.textContent = q.value ? "kamu mengetik: " + q.value : "…";
  });

  /* Simple rAF frame counter to show the render loop is alive. */
  var frames = 0, last = performance.now();
  function tick(t) {
    frames++;
    if (t - last >= 1000) {
      $("fps").textContent = frames + " fps";
      frames = 0;
      last = t;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  /* Report to any embedding host (harmless when opened standalone). */
  console.log("[mochichromium] webview app loaded:", location.href);
})();
