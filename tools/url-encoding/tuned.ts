export const isSafe = (url: string) =>
  !/[^\dA-Za-z;/?:@&=+$,_.!~*'()#-]/u.test(url);

export const encode = (url: string) =>
  encodeURI(url.toWellFormed()).replaceAll(/%25(?=[\dA-Fa-f]{2})/gu, "%");

export const withQuickCheck = (encodeUrl: typeof encode) => (url: string) =>
  isSafe(url) ? url : encodeUrl(url);
