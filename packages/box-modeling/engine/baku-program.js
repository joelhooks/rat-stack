/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-call, typescript/no-unsafe-assignment, typescript/no-unsafe-argument, typescript/no-unsafe-return, typescript/strict-boolean-expressions, unicorn/prefer-module -- This program runs inside Baku, which supplies its globals and ends it with a top-level return. */
const CAGE = "Cage";

const METRES = 0.001;

const TAG = "box_origin";

const edgeKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

const fail = (why) => {
  throw new Error(`BOX_REFUSED ${why}`);
};

const finished = (name, result) => {
  if (![...result].includes("FINISHED")) {
    fail(`Blender's ${name} did nothing.`);
  }
};

const build = async (cage, size) => {
  await ba.session.reset({});
  const mesh = D.meshes.new(CAGE);
  const object = D.objects.new(CAGE, mesh);

  C.scene.collection.objects.link(object);
  await ba.bulk.mesh_upload({
    object: CAGE,
    positions: Float32Array.from(
      cage.positions.flat(),
      (value) => value * size
    ),
    face_vertices: Int32Array.from(cage.faces.flat()),
    face_sizes: Int32Array.from(cage.faces, (face) => face.length),
  });
  mesh.attributes
    .new({ name: TAG, type: "INT", domain: "POINT" })
    .data.foreach_set(
      "value",
      Int32Array.from(cage.positions, (_, vertex) => vertex + 1)
    );
  object.select_set(true);
  C.view_layer.objects.active = object;

  return object;
};

const setMode = (mode) => {
  if (C.view_layer.objects.active.mode !== mode) {
    finished("mode change", bpy.ops.object.mode_set({ mode }));
  }
};

const select = (object, kind, ids) => {
  setMode("OBJECT");

  const lists = {
    vertices: object.data.vertices,
    edges: object.data.edges,
    faces: object.data.polygons,
  };

  for (const list of Object.values(lists)) {
    list.foreach_set(
      "select",
      Array.from({ length: list.length }, () => false)
    );
  }

  for (const id of ids) {
    lists[kind][id].select = true;
  }

  C.tool_settings.mesh_select_mode = ["vertices", "edges", "faces"].map(
    (name) => name === kind
  );
  setMode("EDIT");
};

const edgeIds = (object, pairs) => {
  const known = new Map(
    Array.from(object.data.edges, (edge, id) => [edgeKey(...edge.vertices), id])
  );

  return pairs.map(([a, b]) => {
    const id = known.get(edgeKey(a, b));

    return id ?? fail(`there is no edge ${a} to ${b}.`);
  });
};

const cageOf = (mesh, size) => ({
  positions: Array.from(mesh.vertices, ({ co }) =>
    [co[0], co[1], co[2]].map((value) => Math.round((value / size) * 1e4) / 1e4)
  ),
  faces: Array.from(mesh.polygons, ({ vertices }) => [...vertices]),
});

const chosen = (list) =>
  [...list].flatMap((item, id) => (item.select ? [id] : []));

const read = (object) => {
  setMode("OBJECT");
  const mesh = object.data;
  const cage = cageOf(mesh, 1);

  const joined = new Set(
    cage.faces.flatMap((face) =>
      face.map((a, corner) => edgeKey(a, face[(corner + 1) % face.length]))
    )
  );

  const loose = [...mesh.edges].filter(
    ({ vertices }) => !joined.has(edgeKey(...vertices))
  ).length;

  if (loose > 0) {
    fail(`it would leave ${loose} edges that belong to no face.`);
  }

  const tags = new Int32Array(mesh.vertices.length);

  mesh.attributes.get(TAG).data.foreach_get("value", tags);

  return {
    cage,
    tags: [...tags],
    vertices: chosen(mesh.vertices),
    faces: chosen(mesh.polygons),
  };
};

const onEdges = (name, run) => (object, move) => {
  select(object, "edges", edgeIds(object, move.edges));
  finished(name, run(bpy.ops.mesh, move));
};

const moves = {
  ExtrudeFaces: (object, { faces }) => {
    select(object, "faces", faces);
    finished("extrude", bpy.ops.mesh.extrude_region({}));
  },
  ExtrudeEdges: onEdges("extrude", (ops) => ops.extrude_region({})),
  Inset: (object, { faces, width, depth, fromBorders }) => {
    select(object, "faces", faces);
    finished(
      "inset",
      bpy.ops.mesh.inset({
        thickness: width,
        depth,
        use_boundary: fromBorders,
        use_even_offset: true,
      })
    );
  },
  Bevel: onEdges("bevel", (ops, { width, segments }) =>
    ops.bevel({
      offset: width / 2,
      segments,
      affect: "EDGES",
      clamp_overlap: true,
    })
  ),
  Cut: (object, { rungs, shares }) => {
    select(object, "edges", edgeIds(object, rungs));
    finished(
      "subdivide",
      bpy.ops.mesh.subdivide({ number_cuts: shares.length, smoothness: 0 })
    );
  },
  Bridge: onEdges("bridge", (ops, { cuts }) =>
    ops.bridge_edge_loops({ number_cuts: cuts, interpolation: "LINEAR" })
  ),
  Fill: onEdges("grid fill", (ops) => ops.fill_grid({})),
  Cap: onEdges("face fill", (ops) => ops.edge_face_add({})),
  MergeToMiddle: (object, { vertices }) => {
    select(object, "vertices", vertices);
    finished("merge", bpy.ops.mesh.merge({ type: "CENTER" }));
  },
  MergeClose: (object, { vertices, distance }) => {
    select(object, "vertices", vertices);
    finished(
      "merge by distance",
      bpy.ops.mesh.remove_doubles({ threshold: distance })
    );
  },
  DissolveEdges: onEdges("dissolve", (ops) =>
    ops.dissolve_edges({ use_verts: true })
  ),
  DissolveVertices: (object, { vertices }) => {
    select(object, "vertices", vertices);
    finished("dissolve", bpy.ops.mesh.dissolve_verts({}));
  },
  DeleteFaces: (object, { faces }) => {
    select(object, "faces", faces);
    finished("delete", bpy.ops.mesh.delete({ type: "FACE" }));
  },
};

const dress = (object, { mirror, levels }, size) => {
  if (mirror) {
    const twin = object.modifiers.new("Mirror", "MIRROR");

    twin.use_clip = true;
    twin.use_mirror_merge = true;
    twin.merge_threshold = 0.001 * size;
  }

  if (levels > 0) {
    const smooth = object.modifiers.new("Subdivision", "SUBSURF");

    smooth.levels = levels;
    smooth.render_levels = levels;
  }
};

const jobs = {
  Edit: async ({ cage, move }) => {
    const object = await build(cage, 1);

    moves[move._tag](object, move);

    return read(object);
  },
  Surface: async ({ cage, options }) => {
    const object = await build(cage, 1);

    dress(object, options, 1);
    C.view_layer.update();

    const { positions, face_vertices, face_sizes } = await ba.bulk.mesh_read({
      object: CAGE,
      evaluated: true,
      normals: false,
    });

    const starts = [0];

    for (const sides of face_sizes) {
      starts.push(starts.at(-1) + sides);
    }

    const faces = Array.from(face_sizes, (sides, face) =>
      Array.from(
        { length: sides },
        (_, corner) => face_vertices[starts[face] + corner]
      )
    );

    return {
      positions: Array.from({ length: positions.length / 3 }, (_, id) =>
        Array.from(
          positions.slice(id * 3, id * 3 + 3),
          (value) => Math.round(value * 1e4) / 1e4
        )
      ),
      faces,
    };
  },
  Save: async ({ cage, options }) => {
    const { name, replace, glb } = options;
    const files = [`${name}.blend`, ...(glb ? [`${name}.glb`] : [])];

    if (!replace && files.some((file) => fs.exists(file))) {
      throw new Error("BOX_NAME_TAKEN");
    }

    const object = await build(cage, METRES);

    dress(object, options, METRES);

    for (const polygon of object.data.polygons) {
      polygon.use_smooth = true;
    }

    object.data.attributes.remove(object.data.attributes.get(TAG));
    C.scene.unit_settings.system = "METRIC";
    C.scene.unit_settings.length_unit = "MILLIMETERS";

    if (glb) {
      await ba.asset.export({ path: `${root}/${name}.glb`, objects: [CAGE] });
    }

    await ba.session.save({ path: `${root}/${name}.blend`, copy: true });

    return { files };
  },
  Open: async ({ name }) => {
    if (!fs.exists(`${name}.blend`)) {
      fail(`there is no saved model called ${name}.`);
    }

    await ba.session.open({ path: `${root}/${name}.blend` });

    const object =
      D.objects.get(CAGE) ?? [...D.objects].find(({ type }) => type === "MESH");

    if (object === undefined || object === null) {
      fail("that file holds no mesh.");
    }

    return {
      cage: cageOf(object.data, METRES),
      mirror: [...object.modifiers].some(({ type }) => type === "MIRROR"),
    };
  },
};

console.log(JSON.stringify(await jobs[job._tag](job)));

return { done: true };
