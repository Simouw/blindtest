/** Keeps the document from scrolling behind a native modal dialog. */
export function lockDialogScroll() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.add('dialog-open');
}

export function unlockDialogScroll() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('dialog-open');
}
