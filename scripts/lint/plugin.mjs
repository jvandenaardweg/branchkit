/**
 * Lint rules of our own. Each stands for a kind of bug that we had more than once, and that no rule of oxlint sees.
 * plugin.test.mjs has the code that each of them has to find, and the code that it has to leave alone.
 */

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);

const isCallTo = (node, name) =>
  node?.type === "CallExpression" && node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.name === name;

const isString = (node) => node?.type === "Literal" && typeof node.value === "string";

function enclosing(node, matches) {
  let at = node.parent;

  while (at && !matches(at)) {
    at = at.parent;
  }

  return at;
}

const enclosingFunction = (node) => enclosing(node, ({ type }) => FUNCTIONS.has(type) || type === "Program");

const rule = (message, create) => ({
  create: (context) => create(context, (node, data) => context.report({ data, messageId: "found", node })),
  meta: { messages: { found: message }, schema: [], type: "problem" },
});

/** Whether a `spawn` with these options gives us a pipe to write to. By itself it does. */
function hasInput(options) {
  const stdio = options?.properties?.find((property) => property.key?.name === "stdio")?.value;

  return ["pipe", undefined].includes(stdio?.type === "ArrayExpression" ? stdio.elements[0]?.value : stdio?.value);
}

/** A program that can't start, or that ends before it has read everything, is an event. Without a listener it ends our own process. */
const spawnNeedsErrorListener = rule(
  "Listen for 'error' on {{what}}: without a listener, that event ends the whole process.",
  (context, report) => ({
    CallExpression(node) {
      if (node.callee.type !== "Identifier" || node.callee.name !== "spawn") {
        return;
      }

      if (node.parent.type !== "VariableDeclarator" || node.parent.id.type !== "Identifier") {
        report(node, { what: "the program, so keep it in a variable" });

        return;
      }

      const child = node.parent.id.name;
      const text = context.sourceCode.getText(enclosingFunction(node));

      for (const what of [child, ...(hasInput(node.arguments.at(-1)) ? [`${child}.stdin`] : [])]) {
        const name = what.replace(".", "[?!]?\\.");

        // `once` of node:events listens for it too.
        if (!new RegExp(`\\b${name}[?!]?\\s*\\.(on|once)\\(\\s*"error"|\\bonce\\(${name},`, "u").test(text)) {
          report(node, { what });
        }
      }
    },
  })
);

const programNeedsLimit = rule("{{what}}", (_context, report) => ({
  CallExpression(node) {
    const name = node.callee.name;
    const [program] = node.arguments;
    const options = node.arguments.at(-1);
    const has = (key) => options?.properties?.some((property) => property.key?.name === key);

    if (["execFileSync", "execSync", "spawnSync"].includes(name) && !has("timeout")) {
      report(node, { what: "Give it a `timeout`: nothing else can happen while a program that never ends is waited for." });
    }

    if (["execFile", "execFileAsync", "execFileSync", "spawn", "spawnSync"].includes(name) && program?.value === "git") {
      report(node, { what: "Use execGit from node: it leaves out the variables of a git hook, which name another repository." });
    }

    if (name === "spawn" && program?.value === "sh" && !has("detached")) {
      report(node, {
        what: "Start a shell with `detached: true` and end it with killProcessGroup: a kill ends the shell, and not what it started.",
      });
    }
  },
}));

/** What stands for "there is nothing", and so can't be told from "it could not be read". */
function isEmptyAnswer(node) {
  switch (node?.type) {
    case "ArrayExpression":
      return node.elements.length === 0;
    case "NewExpression":
      return ["Map", "Set"].includes(node.callee.name) && node.arguments.length === 0;
    case "TSAsExpression":
      return isEmptyAnswer(node.expression);
    default:
      return false;
  }
}

const noErrorAsEmpty = rule(
  "A failure is not an empty answer: whoever reads it takes 'could not look' for 'there is none'. Let the error through, or return undefined or null and say what that means.",
  (_context, report) => ({
    CallExpression(node) {
      const [fallback] = node.arguments;

      if (isCallTo(node, "catch") && fallback?.type === "ArrowFunctionExpression" && isEmptyAnswer(fallback.body)) {
        report(node.callee.property);
      }
    },
    ReturnStatement(node) {
      // One in an `if` has looked at which error it is.
      const place = enclosing(node, ({ type }) => FUNCTIONS.has(type) || ["CatchClause", "IfStatement"].includes(type));

      if (isEmptyAnswer(node.argument) && place?.type === "CatchClause") {
        report(node);
      }
    },
  })
);

const abortOnlyInHelper = rule(
  "Use onAbort from core: a signal that was already aborted never fires 'abort', so what listens for it alone waits forever.",
  (_context, report) => ({
    CallExpression(node) {
      if (isCallTo(node, "addEventListener") && node.arguments[0]?.value === "abort") {
        report(node);
      }
    },
  })
);

/** As with a program: a connection that gets lost while nothing waits for it is an event. */
const pgClientOnlyInHelper = rule(
  "Use newClient from node's pg-client.ts: a lost connection without a listener for 'error' ends the whole process.",
  (_context, report) => ({
    NewExpression(node) {
      if (["Client", "Pool"].includes(node.callee.name ?? node.callee.property?.name)) {
        report(node);
      }
    },
  })
);

const noPlainError = rule(
  "Throw a RefusalError or a CodedError: a script goes by the exit code and the `code` in --json, and a plain Error has neither.",
  (_context, report) => ({
    NewExpression(node) {
      if (node.callee.name === "Error") {
        report(node);
      }
    },
  })
);

/** stdout is for the answer only: with --json a script reads all of it. */
const stdoutOnlyInIo = rule(
  "Print through the Io that the command gets: what a script reads from stdout is the answer and nothing else.",
  (_context, report) => ({
    MemberExpression(node) {
      if (node.object.name === "process" && node.property.name === "stdout") {
        report(node);
      }

      if (node.object.name === "console" && ["debug", "info", "log", "table"].includes(node.property.name)) {
        report(node);
      }
    },
    Property(node) {
      const [, stdout] = node.value.elements ?? [undefined, node.value];

      if (node.key.name === "stdio" && ["inherit", 1].includes(stdout?.value)) {
        report(node);
      }
    },
  })
);

const noParallelQueries = rule(
  "One connection runs one query at a time: wait for each, or give each a connection of its own.",
  (context, report) => ({
    CallExpression(node) {
      const [list] = node.arguments;

      if (!(isCallTo(node, "all") && node.callee.object.name === "Promise")) {
        return;
      }

      const seen = new Set();

      for (const element of list?.elements ?? []) {
        if (isCallTo(element, "query")) {
          const client = context.sourceCode.getText(element.callee.object);

          if (seen.has(client)) {
            report(element);
          }

          seen.add(client);
        }
      }
    },
  })
);

const noJsonCast = rule(
  "`as` checks nothing: read what is in there as `unknown`, and take only the fields that have the right type.",
  (context, report) => ({
    TSAsExpression(node) {
      const parsed = node.expression.type === "AwaitExpression" ? node.expression.argument : node.expression;

      if (
        isCallTo(parsed, "parse") &&
        parsed.callee.object.name === "JSON" &&
        !/^(unknown|Record<string, unknown>)$/u.test(context.sourceCode.getText(node.typeAnnotation))
      ) {
        report(node);
      }
    },
  })
);

/** A constant in capitals, or one of two texts: no quotes come from outside. */
const isConstant = (node) =>
  isString(node) ||
  (node.type === "Identifier" && /^[A-Z][A-Z\d_]*$/u.test(node.name)) ||
  (node.type === "ConditionalExpression" && isConstant(node.consequent) && isConstant(node.alternate));

const SQL = /\b(ALTER|COMMENT ON|CREATE|DELETE|DROP|INSERT|SELECT|SET|UPDATE|WHERE)\b/u;

const noQuotedValueInSql = rule(
  "Use quoteLiteral, or a parameter: quotes around a value break on a quote or a backslash in it.",
  (_context, report) => ({
    TemplateLiteral(node) {
      if (!node.quasis.some(({ value }) => SQL.test(value.raw))) {
        return;
      }

      node.expressions.forEach((expression, index) => {
        if (!isConstant(expression) && node.quasis[index].value.raw.endsWith("'") && node.quasis[index + 1].value.raw.startsWith("'")) {
          report(expression);
        }
      });
    },
  })
);

const GIT = new Set(["askGit", "execGit"]);

const gitNeedsSeparator = rule(
  "Put `--` or `--end-of-options` before it: a name that starts with - would be read as an option of git.",
  (_context, report) => ({
    CallExpression(node) {
      const [list] = node.arguments;

      if (!(GIT.has(node.callee.name) && list?.type === "ArrayExpression")) {
        return;
      }

      let isSafe = false;

      list.elements.forEach((element, index) => {
        const before = list.elements[index - 1];

        isSafe ||= isString(element) && ["--", "--end-of-options"].includes(element.value);

        if (
          !isSafe &&
          ["CallExpression", "Identifier", "MemberExpression"].includes(element.type) &&
          !(isString(before) && before.value.startsWith("-"))
        ) {
          report(element);
        }
      });
    },
  })
);

const DATABASE_CHANGE = /\b(ALTER|CREATE|DROP) DATABASE\b/u;

const databaseChangeOnlyInCore = rule(
  "Only worktree-ops.ts in core makes, renames and drops databases: it takes the locks, and refuses the base and what is protected.",
  (_context, report) => ({
    Literal(node) {
      if (isString(node) && DATABASE_CHANGE.test(node.value) && enclosing(node, ({ callee }) => callee?.property?.name === "query")) {
        report(node);
      }
    },
    TemplateLiteral(node) {
      if (node.quasis.some(({ value }) => DATABASE_CHANGE.test(value.raw))) {
        report(node);
      }
    },
  })
);

export default {
  meta: { name: "branchkit" },
  rules: {
    "abort-only-in-helper": abortOnlyInHelper,
    "database-change-only-in-core": databaseChangeOnlyInCore,
    "git-needs-separator": gitNeedsSeparator,
    "no-error-as-empty": noErrorAsEmpty,
    "no-json-cast": noJsonCast,
    "no-parallel-queries": noParallelQueries,
    "no-plain-error": noPlainError,
    "no-quoted-value-in-sql": noQuotedValueInSql,
    "pg-client-only-in-helper": pgClientOnlyInHelper,
    "program-needs-limit": programNeedsLimit,
    "spawn-needs-error-listener": spawnNeedsErrorListener,
    "stdout-only-in-io": stdoutOnlyInIo,
  },
};
