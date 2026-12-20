import type { AuthorizationSpec } from "@rat-stack/capability/authorize";
import { defineContract } from "@rat-stack/capability/contract";

import { ReadFailure } from "./failures.js";
import {
  PostInput,
  PostRead,
  PostsInput,
  PostsRead,
  ReceptionInput,
  ReceptionRead,
  SearchInput,
  ThreadInput,
  ThreadRead,
  UserInput,
  UserRead,
} from "./schemas.js";

export const xReadAuthorization = {
  action: "x.read",
  policyClass: "invoke",
  surfaces: ["mcp", "code-mode"],
} as const satisfies AuthorizationSpec;

const shared = {
  annotations: { readOnly: true, openWorld: true },
  authorization: xReadAuthorization,
  failure: ReadFailure,
};

export const xUserContract = defineContract("x_user", {
  ...shared,
  description:
    "Read X profile facts by handle. A display name is not evidence of identity.",
  input: UserInput,
  output: UserRead,
});

export const xPostsContract = defineContract("x_posts", {
  ...shared,
  description:
    "Read a user's posts since a Unix time in milliseconds, optionally matching a case-sensitive RE2 regex over text or expanded URLs.",
  input: PostsInput,
  output: PostsRead,
});

export const xPostContract = defineContract("x_post", {
  ...shared,
  description: "Read a single X post by ID with the available public metrics.",
  input: PostInput,
  output: PostRead,
});

export const xReceptionContract = defineContract("x_reception", {
  ...shared,
  description:
    "Read direct replies, quotes and other authors' posts that link the domain, since a Unix time in milliseconds within the recent search window.",
  input: ReceptionInput,
  output: ReceptionRead,
});

export const xSearchContract = defineContract("x_search", {
  ...shared,
  description:
    "Run an official X API v2 recent-search query since a Unix time in milliseconds within the last seven days.",
  input: SearchInput,
  output: PostsRead,
});

export const xThreadContract = defineContract("x_thread", {
  ...shared,
  description:
    "Summarize a thread with provider-supplied source posts since a Unix time in milliseconds within the recent search window.",
  input: ThreadInput,
  output: ThreadRead,
});
