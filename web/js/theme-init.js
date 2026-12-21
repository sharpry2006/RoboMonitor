// Runs before the stylesheets paint to avoid a light/dark flash.
// Kept as an external file so the strict CSP (`script-src 'self'`) allows it.
(function initTheme() {
  try {
    const saved = localStorage.getItem('rm-theme');
    const systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const dark = saved === 'dark' || saved === 'light' ? saved === 'dark' : systemDark;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#1b1c1f' : '#f2f3f5';
  } catch (_) {
    // localStorage can be unavailable in hardened browser profiles; fall back to the CSS default.
  }
})();
