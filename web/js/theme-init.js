// Runs before the stylesheets paint to avoid a light/dark flash.
// Kept as an external file so the strict CSP (`script-src 'self'`) allows it.
(function initTheme() {
  try {
    const saved = localStorage.getItem('rm-theme');
    const savedSkin = localStorage.getItem('rm-skin');
    const systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const dark = saved === 'dark' || saved === 'light' ? saved === 'dark' : systemDark;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (savedSkin === 'shinkawa' || savedSkin === 'cyberpunk' || savedSkin === 'sketch' || savedSkin === 'impasto') {
      document.documentElement.dataset.skin = savedSkin;
    } else {
      delete document.documentElement.dataset.skin;
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#0c0e12' : '#f5f6f8';
  } catch (_) {
    // localStorage can be unavailable in hardened browser profiles; fall back to the CSS default.
  }
})();
