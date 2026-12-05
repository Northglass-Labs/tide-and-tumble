/**
 * Which variables in an environment hold a secret. prepare-release refuses to
 * build with one in reach: the build runs dependency code, and that code can
 * read the environment of the process that started it (`ps -E` on macOS,
 * /proc/<pid>/environ on Linux), so leaving them out of the build's own
 * environment is not enough. Only GitHub's build job is isolated: on a
 * workstation `ps -E` shows the build the environment of every process the
 * same user runs.
 *
 * A copy of the app template's release module file scripts/release/lib/secret-env.mjs
 * at c674013, with its test as test/scripts/secret-env.test.ts, for workflows.mjs
 * (the app template's pull request 22). Change it in the template first.
 */

/** The last words of a secret's name, and what a last word may end with (APIKEY, AUTHTOKEN). */
const SECRET_LAST_WORDS = ["TOKEN", "SECRET", "KEY", "PASSWORD", "CREDENTIALS", "AUTH", "PAT"];
const SECRET_ENDINGS = ["TOKEN", "SECRET", "KEY", "PASSWORD", "CREDENTIALS"];

/**
 * Last words that say a name describes or locates a secret rather than holds
 * one: a file, path or folder (`SECRET_FILE`), a name, an id or an ARN
 * (`SECRET_NAME`, `SECRET_ARN`). They keep a name out of the SECRET_ prefix
 * rule, which would otherwise take everything.
 */
const DESCRIBING_LAST_WORDS = ["FILE", "PATH", "DIR", "DIRECTORY", "FOLDER", "NAME", "ID", "ARN", "VERSION", "STORE", "PROVIDER", "BACKEND"];

/** Names that hold a secret and say so in no word of the rules: the password the mysql client reads. (`PWD` alone is the working directory.) */
const SECRET_NAMES = ["MYSQL_PWD"];

/** Last words that are a credential in themselves: a hook's address, a cookie, a JWT, several webhooks. */
const CREDENTIAL_LAST_WORDS = ["HOOK", "COOKIE", "JWT", "WEBHOOKS"];

/** Last words that, after WEBHOOK, are the webhook's address written another way. */
const WEBHOOK_ADDRESS_WORDS = ["ENDPOINT", "LINK"];

/** Last words that are a password written short: SMTP_PASS, DB_PASSWD, GPG_PASSPHRASE. */
const PASSWORD_WORDS = ["PASS", "PASSWD", "PASSPHRASE"];

/** Earlier words that make a URL, URI or URLS a credential: a webhook's address, a token or password in an address. */
const CREDENTIAL_WORDS = ["SECRET", "TOKEN", "PASSWORD", "WEBHOOK", "HOOK"];

/**
 * A URL with a password in it: after the scheme's `://`, a user name, a
 * colon, a password and `@`. The user name may be empty, as Redis URLs leave
 * it; the password is any run of characters but white space, `/` and `@` (a
 * raw `?` or `#` included).
 */
const URL_WITH_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/i;

/**
 * Whether a variable's name says it holds a secret. The name is split into
 * words on `_`, `-` and camelCase (a digit before a capital included), and
 * trailing digits are dropped (`GITHUB_TOKEN_2`, `SLACK_WEBHOOK2`). It holds
 * a secret when:
 *
 * - its last word is a token, secret, key, password, credentials, auth or PAT,
 *   or ends with one of the first five (`APIKEY`);
 * - its last word is PASS, PASSWD or PASSPHRASE, or PWD in a name of two or
 *   more words (`POSTGRES_PWD`, never `PWD` or `OLDPWD`: the working
 *   directory), or the name is `MYSQL_PWD`;
 * - its last word is DSN, WEBHOOK or WEBHOOKS, HOOK, COOKIE or JWT, or it ends
 *   CONNECTION_STRING, WEBHOOK_ENDPOINT or WEBHOOK_LINK: a DSN, a webhook, a
 *   cookie, a token and a connection string carry their credential in them;
 * - its last word is URL, URI or URLS and an earlier word is SECRET, TOKEN,
 *   PASSWORD, WEBHOOK or HOOK (`SLACK_WEBHOOK_URL`, `SLACK_HOOK_URL`);
 * - its first word is SECRET (`SECRET_SAUCE`, not `SECRETARY_NAME`), unless
 *   its last word describes or locates one rather than holding it: FILE,
 *   PATH, DIR, DIRECTORY, FOLDER, NAME, ID, ARN, VERSION, STORE, PROVIDER or
 *   BACKEND.
 *
 * Never when a word says the value is public (PUBLIC, PUBLISHABLE). A file,
 * path or folder that holds or names a secret (`*_KEY_FILE`,
 * `PASSWORD_STORE_DIR`) is not one, and neither is a name that merely
 * contains one of the words (`GNOME_KEYRING_PID`).
 *
 * @param {string} name
 */
export function secretName(name) {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .split(/[_-]+/)
    .filter((word) => word !== "")
    .map((word) => word.toUpperCase());
  // `GITHUB_TOKEN_2` and `GITHUB_TOKEN2` are the same name as `GITHUB_TOKEN`.
  while (words.length > 1 && /^[0-9]+$/.test(words.at(-1) ?? "")) {
    words.pop();
  }
  const final = words.at(-1) ?? "";
  if (words.length > 0 && /[A-Z_]/.test(final) && /[0-9]$/.test(final)) {
    words[words.length - 1] = final.replace(/[0-9]+$/, "");
  }
  const last = words.at(-1) ?? "";
  const earlier = words.slice(0, -1);
  if (words.some((word) => word === "PUBLIC" || word === "PUBLISHABLE")) {
    return false;
  }
  if (SECRET_NAMES.includes(words.join("_"))) {
    return true;
  }
  if (PASSWORD_WORDS.includes(last) || last === "DSN" || last === "WEBHOOK") {
    return true;
  }
  if (CREDENTIAL_LAST_WORDS.includes(last) || (WEBHOOK_ADDRESS_WORDS.includes(last) && earlier.at(-1) === "WEBHOOK")) {
    return true;
  }
  if (last === "PWD" && words.length >= 2) {
    return true;
  }
  if (last === "STRING" && earlier.at(-1) === "CONNECTION") {
    return true;
  }
  if (["URL", "URI", "URLS"].includes(last) && earlier.some((word) => CREDENTIAL_WORDS.includes(word))) {
    return true;
  }
  if (words[0] === "SECRET" && words.length > 1 && !DESCRIBING_LAST_WORDS.includes(last)) {
    return true;
  }
  return SECRET_LAST_WORDS.includes(last) || SECRET_ENDINGS.some((ending) => last.endsWith(ending));
}

/**
 * The names of the variables set in an environment that hold a secret, by
 * their name (`secretName`) or because their value is a URL with a password
 * in it, but for those `allowed` (--allow-env). An empty value is none.
 * Values are read, never returned.
 *
 * @param {Record<string, string | undefined>} env
 * @param {readonly string[]} [allowed]
 * @returns {string[]}
 */
export function secretVariables(env, allowed = []) {
  return Object.keys(env)
    .filter((key) => {
      const value = env[key];
      return Boolean(value) && !allowed.includes(key) && (secretName(key) || URL_WITH_PASSWORD.test(value ?? ""));
    })
    .sort();
}
