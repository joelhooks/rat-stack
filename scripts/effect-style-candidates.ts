import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const nameOf = (node: ESTree.Node) => {
  const key = node.type === "MemberExpression" ? node.property : node;

  if (key.type === "Identifier") {
    return key.name;
  }

  return key.type === "Literal" ? key.value : undefined;
};

const isFixed = (value: ESTree.Expression): boolean => {
  if (value.type !== "CallExpression") {
    return false;
  }

  const name = nameOf(value.callee);

  return (
    name === "Literal" ||
    (name === "annotate" &&
      value.callee.type === "MemberExpression" &&
      value.callee.object.type !== "Super" &&
      isFixed(value.callee.object))
  );
};

const storedMessage = defineRule({
  create(context) {
    const checkClass = (node: ESTree.Class) => {
      const base = node.superClass;
      const fields = node.superTypeArguments?.params[0];

      if (
        base?.type === "CallExpression" &&
        nameOf(base.callee) === "TaggedError" &&
        fields?.type === "TSTypeLiteral" &&
        fields.members.some(
          (field) =>
            field.type === "TSPropertySignature" &&
            nameOf(field.key) === "message"
        )
      ) {
        context.report({ node: base.callee, messageId: "stored" });
      }
    };

    return {
      CallExpression(node) {
        const factory = node.callee;

        if (factory.type !== "CallExpression") {
          return;
        }

        const name = nameOf(factory.callee);

        if (name !== "TaggedError" && name !== "TaggedErrorClass") {
          return;
        }

        const [, schema] = node.arguments;

        const fields =
          schema?.type === "CallExpression" &&
          nameOf(schema.callee) === "Struct"
            ? schema.arguments[0]
            : schema;

        if (
          fields?.type !== "ObjectExpression" ||
          (name === "TaggedError" && fields.properties.length === 1)
        ) {
          return;
        }

        if (
          fields.properties.some(
            (field) =>
              field.type === "Property" &&
              nameOf(field.key) === "message" &&
              !isFixed(field.value)
          )
        ) {
          context.report({ node: factory.callee, messageId: "stored" });
        }
      },
      ClassDeclaration: checkClass,
      ClassExpression: checkClass,
    };
  },
  meta: {
    messages: {
      stored:
        "This tagged error stores a message. Callers may be relying on prose. Fix: review whether typed fields and a `get message()` would express the reason.",
    },
    type: "suggestion",
  },
});

export const ruleName = "rat-stack-patterns/tagged-error-no-message-only";

const directive = defineRule({
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match =
            /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?\s+/u.exec(
              comment.value
            );

          if (comment.type === "Shebang" || !match) {
            continue;
          }

          const rules = comment.value.slice(match[0].length);
          const [names = ""] = rules.split(/\s+--/u, 1);

          if (names.split(/[\s,]+/u).includes(ruleName)) {
            const index =
              comment.start + 2 + match[0].length + names.indexOf(ruleName);

            context.report({
              loc: context.sourceCode.getLocFromIndex(index),
              message: /\s+--\s*\S/u.test(rules) ? "exception" : "unreasoned",
            });
          }
        }
      },
    };
  },
  meta: { messages: {}, type: "suggestion" },
});

export default definePlugin({
  meta: { name: "effect-style-audit" },
  rules: { directive, "stored-message": storedMessage },
});
