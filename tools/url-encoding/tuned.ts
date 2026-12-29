export const isSafe = (url: string) =>
  !/[^\dA-Za-z;/?:@&=+$,_.!~*'()#-]/u.test(url);

export const tuned = (url: string) => {
  if (isSafe(url)) {
    return url;
  }

  return encodeURI(url.toWellFormed()).replaceAll(
    /%25(?=[\dA-Fa-f]{2})/gu,
    "%"
  );
};
