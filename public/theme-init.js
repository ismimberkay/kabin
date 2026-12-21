(function () {
  var THEMES = {
    "booth-dark": { scheme: "dark", metaColor: "#07090d" },
    daylight: { scheme: "light", metaColor: "#f6f3ee" },
    parlamento: { scheme: "dark", metaColor: "#040c16" },
    "warm-booth": { scheme: "dark", metaColor: "#100905" },
    "high-contrast": { scheme: "dark", metaColor: "#010101" },
  };

  var themeId = "booth-dark";
  var storedAnim = null;
  var lang = "tr";
  try {
    var stored = window.localStorage.getItem("kabin.theme.v1");
    if (stored && Object.prototype.hasOwnProperty.call(THEMES, stored)) {
      themeId = stored;
    }
    storedAnim = window.localStorage.getItem("kabin.animations.v1");
    var storedLang = window.localStorage.getItem("kabin.lang.v1");
    if (storedLang === "en" || storedLang === "tr") {
      lang = storedLang;
    }
  } catch (e) {}

  var config = THEMES[themeId];
  var root = document.documentElement;
  root.lang = lang;
  root.dataset.theme = themeId;
  root.dataset.animations = storedAnim === "off" ? "off" : "on";
  root.classList.toggle("dark", config.scheme === "dark");
  root.classList.toggle("light", config.scheme === "light");
  root.style.colorScheme = config.scheme;
  document.title =
    lang === "en"
      ? "Kabin — Simultaneous Interpreting Studio"
      : "Kabin — Simültane Çeviri Stüdyosu";

  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", config.metaColor);
  }
})();
