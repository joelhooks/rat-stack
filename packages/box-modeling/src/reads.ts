import type { Patch, Form } from "./patch.js";
import { partStamp, SETTINGS } from "./shared-model.js";
import { item } from "./vector.js";

export const readsOf = (
  form: Form,
  part: string | null,
  patch: typeof Patch.Type,
  looked: readonly number[]
) => {
  const place = new Map(form.points.map((id, vertex) => [id, vertex]));

  const named = (id: string) => {
    const vertex = place.get(id);

    return vertex === undefined ? [] : [vertex];
  };

  const touched = new Set([
    ...looked,
    ...patch.points.flatMap(({ id }) => named(id)),
    ...patch.faces.flatMap(({ was, now }) =>
      [...(was ?? []), ...(now ?? [])].flatMap(named)
    ),
  ]);

  const beside = form.cage.faces.flatMap((face, id) =>
    face.some((vertex) => touched.has(vertex)) ? [id] : []
  );

  const around = new Set([
    ...touched,
    ...beside.flatMap((face) => [...item(form.cage.faces, face)]),
  ]);

  return {
    points: [...around].map((vertex) => item(form.points, vertex)),
    faces: beside.map((face) => item(form.faces, face)),
    names: [part === null ? SETTINGS : partStamp(part)],
  };
};
