export interface ApprovedOgArtwork {
  readonly routePath: `/${string}`;
  readonly assetId: string;
  readonly file: string;
  readonly url: URL;
  readonly caption: string;
  readonly sha256: string;
  readonly briefDigest: string;
}
