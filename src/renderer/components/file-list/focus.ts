export function shouldFocusFileListContainer(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return !target.closest('input, textarea, select, button, a[href], [role="combobox"], [role="option"], [role="listbox"], [contenteditable="true"]');
}
