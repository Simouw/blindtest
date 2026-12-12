/** Keeps the document from scrolling behind a native modal dialog. */
let lockedScrollY = 0;
let skipRestore = false;

export function lockDialogScroll() {
  if (typeof document === 'undefined') return;
  if (!document.documentElement.classList.contains('dialog-open')) {
    lockedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
  }
  document.documentElement.classList.add('dialog-open');
}

/** Use when closing a dialog because the app is navigating to a new screen. */
export function skipNextScrollRestore() {
  skipRestore = true;
}

export function unlockDialogScroll() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('dialog-open');
  if (skipRestore) {
    skipRestore = false;
    return;
  }
  // Locking `html` overflow can reset the scroll offset on mobile Chrome.
  // Restore the position the user came from when the modal closes.
  window.scrollTo(0, lockedScrollY);
  requestAnimationFrame(() => window.scrollTo(0, lockedScrollY));
}

/** Unmount cleanup must never move the page. */
export function releaseDialogScroll() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('dialog-open');
}
