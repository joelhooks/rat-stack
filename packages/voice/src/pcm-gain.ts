export const PCM_CEILING = Math.floor(32_768 * 10 ** (-1 / 20));

const clampSample = (sample: number, factor: number): number => {
  if (sample === 0) {
    return 0;
  }

  if (!Number.isFinite(factor)) {
    return sample > 0 ? PCM_CEILING : -PCM_CEILING;
  }

  const scaled = Math.round(sample * factor);

  if (scaled > PCM_CEILING) {
    return PCM_CEILING;
  }

  if (scaled < -PCM_CEILING) {
    return -PCM_CEILING;
  }

  return scaled;
};

export const applyPcmGain = (pcm: Uint8Array, gainDb: number): Uint8Array => {
  if (gainDb === 0 || pcm.byteLength < 2) {
    return pcm;
  }

  const factor = 10 ** (gainDb / 20);
  const samples = Math.floor(pcm.byteLength / 2);
  const input = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Uint8Array(pcm.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  for (let index = 0; index < samples; index += 1) {
    const offset = index * 2;
    view.setInt16(
      offset,
      clampSample(input.getInt16(offset, true), factor),
      true
    );
  }

  return out;
};
