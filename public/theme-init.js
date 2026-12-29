try {
  var t = localStorage.getItem("rustmusic.theme");
  var bg = t === "dark" ? "#0b0b10" : "#f3f5f8";
  document.documentElement.style.background = bg;
  var fs = Number(localStorage.getItem("rustmusic.uiFontScale"));
  if (fs >= 0.85 && fs <= 1.2 && Math.abs(fs - 1) >= 0.005) {
    document.documentElement.style.setProperty("--ui-font-scale", String(Math.round(fs * 100) / 100));
  }
} catch (e) {}
