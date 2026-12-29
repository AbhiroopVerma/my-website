/* Loaded first, before anything is drawn. Two small jobs:
   1. Refuse to run inside someone else's page (clickjacking). frame-ancestors only works as
      a real response header, which GitHub Pages can't send, so this is the stand-in.
   2. Turn off the easy ways to save things: right-click, dragging pictures out, Ctrl/Cmd+S.
      This is a speed bump, not a lock. Anything a browser can show, a browser has downloaded. */
(() => {
  "use strict";

  if (window.top !== window.self) {
    document.documentElement.classList.add("framed");
    document.addEventListener("DOMContentLoaded", () => {
      const a = document.createElement("a");
      a.className = "framed-exit";
      a.href = "https://abhiroopverma.com/";
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "Open abhiroopverma.com";
      document.body.append(a);
    });
  }

  // Links keep their menu (new tab, copy link, saving the resume), and so does selected text
  // (copy, translate, read aloud).
  document.addEventListener("contextmenu", (e) => {
    if (String(window.getSelection())) return;
    if (e.target instanceof Element && e.target.closest("a[href], input, textarea")) return;
    e.preventDefault();
  });

  // Text and links can still be dragged; pictures can't.
  document.addEventListener("dragstart", (e) => {
    if (e.target instanceof Element && e.target.closest("canvas, img, svg") && !e.target.closest("a[href]")) e.preventDefault();
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") e.preventDefault();
  }, true);
})();
