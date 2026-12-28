/**
 * The words somebody has selected in the document, or null when the selection is
 * elsewhere (`undefined`) so the caller can tell "nothing selected" from "looked away".
 *
 * Other people's carets are drawn inside the text with their names, and a selection that
 * crosses one would quote the name as if it were written there.
 */
export function selectedQuote(selection: Selection | null): string | null | undefined {
  if (selection === null || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  if (element === null || element.closest('.prose') === null) return undefined;
  if (range.collapsed) return null;

  const copy = range.cloneContents();
  for (const caret of copy.querySelectorAll('.caret')) caret.remove();
  const text = [...copy.childNodes]
    .map((child) => child.textContent ?? '')
    .join(element.classList.contains('prose') ? ' ' : '')
    .replace(/\s+/gu, ' ')
    .trim();
  return text === '' ? null : text;
}
