(() => {
  "use strict";

  // These disclosures contain both static and asynchronously rendered targets.
  let pending = null;
  const stopWatching = () => {
    pending?.disconnect();
    pending = null;
  };

  function reveal(target, late = false) {
    const chapter = target.closest("details.chapter");
    if (!chapter) return;
    let opened = false;
    for (let node = target; node; node = node.parentElement) {
      if (node.tagName === "DETAILS" && !node.open) {
        node.open = true;
        opened = true;
      }
      if (node === chapter) break;
    }
    // The browser may already have attempted to scroll while the target was hidden
    // or absent. Do not scroll unrelated content or change keyboard focus.
    if (opened || late) target.scrollIntoView?.();
  }

  document.querySelectorAll("[data-open-chapter]").forEach(link => {
    link.addEventListener("click", () => {
      const chapter = document.getElementById(link.getAttribute("data-open-chapter"));
      if (chapter?.matches("details.chapter")) chapter.open = true;
    });
  });

  function openHash() {
    stopWatching();
    const hash = location.hash;
    let id;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch {
      return; // A malformed external fragment is not a navigation instruction.
    }
    if (!id) return;
    const target = document.getElementById(id);
    if (target) return reveal(target);

    // Wait only inside milestone disclosures, not across the whole document.
    // Once the target exists (or navigation changes), disconnect immediately.
    pending = new MutationObserver(() => {
      if (location.hash !== hash) return stopWatching();
      const resolved = document.getElementById(id);
      if (!resolved) return;
      stopWatching();
      reveal(resolved, true);
    });
    document.querySelectorAll("details.chapter").forEach(chapter => {
      pending.observe(chapter, { childList: true, subtree: true });
    });
  }

  window.addEventListener("hashchange", openHash);
  window.addEventListener("pagehide", stopWatching);
  window.addEventListener("pageshow", event => {
    if (event.persisted) openHash();
  });
  openHash();
})();
