export const normalizeFoldkitCopyTabOrder = (legacy: ParentNode) => {
  for (const button of legacy.querySelectorAll('button.copy[tabindex="0"]')) {
    button.removeAttribute("tabindex");
  }
};
