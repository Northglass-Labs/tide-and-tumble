// A copy of the app template's scripts/release/test/secret-env.test.ts at c674013 (Northglass-Labs/app-template#22),
// the test of scripts/lib/secret-env.mjs, its SSH remote on an example host (this repository is public, and its opsec
// test allows no address but example ones). Change both in the template first.
import { describe, expect, it } from "vitest";
import { secretName, secretVariables } from "../../scripts/lib/secret-env.mjs";

describe("secretName()", () => {
  it("names a secret by its last word: a token, secret, key, password, credentials, auth or PAT", () => {
    // Words split on _, - and camelCase, a digit before a capital included (x2Auth is x2 Auth).
    for (const name of [
      "CLOUDFLARE_API_TOKEN",
      "GITHUB_TOKEN",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "npm_config__authToken",
      "AWS_SECRET_ACCESS_KEY",
      "CF_API_KEY",
      "cloudflare_client_secret",
      "DATABASE_PASSWORD",
      "GITHUB_PAT",
      "NPM_AUTH",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "MAPBOX_APIKEY",
      "SERVICE_AUTHTOKEN",
      "x2Auth",
      "oauth2Token",
    ]) {
      expect(secretName(name), name).toBe(true);
    }
  });

  it("names none that is public, a file, path or folder that holds or names one, or merely contains the word", () => {
    for (const name of [
      "STRIPE_PUBLISHABLE_KEY",
      "KITTY_PUBLIC_KEY",
      "VITE_PUBLIC_SITE_KEY",
      "SSH_KEY_FILE",
      "GPG_KEY_PATH",
      "PASSWORD_STORE_DIR",
      "GNOME_KEYRING_CONTROL",
      "GNOME_KEYRING_PID",
      "SSH_AUTH_SOCK",
      "XAUTHORITY",
      "SDL_VIDEO_COMPAT",
      "CLOUDFLARE_ACCOUNT_ID",
      "PATH",
      "HOME",
    ]) {
      expect(secretName(name), name).toBe(false);
    }
  });
});

describe("secretName(), names that start SECRET_, end _WEBHOOK, or are MYSQL_PWD", () => {
  it("names a secret when its first word is SECRET, whatever follows", () => {
    for (const name of ["SECRET_SAUCE", "SECRET_PASSPHRASE", "SECRET_VALUE", "secret_value", "secretValue", "SECRET-SAUCE"]) {
      expect(secretName(name), name).toBe(true);
    }
  });

  it("names none that only begins with the letters, holds the word elsewhere, or is a file, path or folder", () => {
    // SECRETARY_NAME is a person's job; MY_SECRET_NOTE and NOT_SECRET_NAME are not prefixed; SECRETS_DIR is a folder;
    // SECRET_NAME, SECRET_ID and SECRET_ARN name a secret rather than hold one.
    for (const name of ["SECRETARY_NAME", "SECRETS_DIR", "SECRETLY_FAST", "MY_SECRET_NOTE", "NOT_SECRET_NAME", "SECRET_FILE", "SECRET_KEY_FILE", "SECRET_PATH", "SECRET_DIR"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("names a secret when its last word is WEBHOOK, or WEBHOOK is followed by URL: a webhook's address is the secret", () => {
    for (const name of ["SLACK_WEBHOOK", "DISCORD_WEBHOOK", "slackWebhook", "WEBHOOK", "SLACK_WEBHOOK_URL", "WEBHOOK_URL", "TEAMS_WEBHOOK_URI"]) {
      expect(secretName(name), name).toBe(true);
    }
  });

  it("names none that is a webhook's public address, or only near the word", () => {
    for (const name of ["WEBHOOK_URL_PUBLIC", "PUBLIC_WEBHOOK", "NEXT_PUBLIC_WEBHOOK_URL", "WEBHOOK_ID", "WEBHOOK_PORT", "WEBHOOK_SECRET_FILE", "WEBHOOK_FILE"]) {
      expect(secretName(name), name).toBe(false);
    }
    // Its secret, by the rules already here.
    expect(secretName("WEBHOOK_SECRET")).toBe(true);
  });

  it("names MYSQL_PWD, the password the mysql client reads, but never PWD, the working directory", () => {
    for (const name of ["MYSQL_PWD", "mysql_pwd"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["PWD", "OLDPWD", "MYSQL_HOST", "MYSQL_PWD_FILE", "MYSQL_PWDX"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("is overridden by --allow-env like any other name", () => {
    const env = { SLACK_WEBHOOK: "stand-in", SECRET_SAUCE: "stand-in", MYSQL_PWD: "stand-in", SECRETARY_NAME: "Jo" };

    expect(secretVariables(env)).toEqual(["MYSQL_PWD", "SECRET_SAUCE", "SLACK_WEBHOOK"]);
    expect(secretVariables(env, ["MYSQL_PWD", "SLACK_WEBHOOK"])).toEqual(["SECRET_SAUCE"]);
  });
});

describe("secretName(), what a review found it passed", () => {
  it("names a password by PASS, PASSWD or PASSPHRASE as its last word", () => {
    for (const name of ["SMTP_PASS", "DB_PASS", "DB_PASSWD", "LDAP_PASSWD", "GPG_PASSPHRASE", "SSH_PASSPHRASE", "ssh-passphrase"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["BYPASS", "PASS_THROUGH", "COMPASS_DIR", "PASSENGER_COUNT"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("names PWD as the last word of a name with two or more words, never PWD or OLDPWD alone", () => {
    for (const name of ["POSTGRES_PWD", "DB_PWD", "MYSQL_PWD", "dbPwd"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["PWD", "OLDPWD", "MYSQL_PWD_FILE"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("names a connection string, a DSN and a hook's address", () => {
    for (const name of ["AZURE_STORAGE_CONNECTION_STRING", "DB_CONNECTION_STRING", "SENTRY_DSN", "dsn", "SLACK_HOOK_URL", "ZAPIER_HOOK_URL", "SLACK_WEBHOOK_URL"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["STRING", "CONNECTION_TIMEOUT", "CONNECTION_STRING_FILE", "PUBLIC_DSN", "SENTRY_DSN_PUBLIC", "NEXT_PUBLIC_HOOK_URL"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("names a URL, URI or URLS whose earlier words say SECRET, TOKEN, PASSWORD, WEBHOOK or HOOK", () => {
    for (const name of ["WEBHOOK_SECRET_URL", "DB_PASSWORD_URL", "API_TOKEN_URI", "SIGNED_TOKEN_URLS", "SECRET_URL", "HOOK_URL", "WEBHOOK_URI"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["API_URL", "DATABASE_URL_PUBLIC", "TOKENIZER_URL", "HOOKS_URL", "REDIRECT_URL", "WEBHOOK_URL_PUBLIC"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("strips trailing digits before matching, so a numbered copy is caught as the original is", () => {
    for (const name of ["GITHUB_TOKEN_2", "GITHUB_TOKEN2", "SLACK_WEBHOOK2", "SLACK_WEBHOOK_2", "SLACK_WEBHOOK_URL_2", "DB_PASS_3", "CF_API_KEY_10", "SECRET2_KEY"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["SHA256", "BASE64", "ID_2", "NODE_22", "SECRETARY_2"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("allows a name that describes a secret rather than holds it: its last word is NAME, ID or ARN", () => {
    for (const name of ["SECRET_NAME", "SECRET_ID", "SECRET_ARN", "SECRET_KEY_NAME", "SECRET_MANAGER_ARN", "SECRET_FILE", "SECRET_PATH"]) {
      expect(secretName(name), name).toBe(false);
    }
    // Held, not described.
    for (const name of ["SECRET_SAUCE", "SECRET_VALUE", "SECRET_KEY_BASE"]) {
      expect(secretName(name), name).toBe(true);
    }
  });

  it("keeps PUBLIC and PUBLISHABLE exempt over every new rule", () => {
    for (const name of ["PUBLIC_DB_PASS", "NEXT_PUBLIC_DB_PWD", "STRIPE_PUBLISHABLE_CONNECTION_STRING", "PUBLIC_SECRET_URL", "PUBLIC_SECRET_THING", "SENTRY_DSN_PUBLIC"]) {
      expect(secretName(name), name).toBe(false);
    }
  });
});

describe("secretName(), the second review", () => {
  it("names a hook, a cookie, a JWT, and webhooks written another way", () => {
    for (const name of ["ZAPIER_HOOK", "SESSION_COOKIE", "ADMIN_JWT", "SLACK_WEBHOOKS", "SLACK_WEBHOOK_ENDPOINT", "DISCORD_WEBHOOK_LINK", "session-cookie", "adminJwt"]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["PUBLIC_COOKIE", "NEXT_PUBLIC_HOOK", "COOKIE_DOMAIN", "JWT_ISSUER", "HOOK_DIR", "COOKIES_ENABLED", "WEBHOOK_ENDPOINT_PUBLIC", "ENDPOINT", "LINK"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("allows a name that describes a secret by its version, store, provider or backend, as by NAME, ID and ARN", () => {
    for (const name of ["SECRET_VERSION", "SECRET_STORE", "SECRET_PROVIDER", "SECRET_BACKEND", "SECRET_KEY_VERSION"]) {
      expect(secretName(name), name).toBe(false);
    }
    expect(secretName("SECRET_VALUE")).toBe(true);
  });

  it("leaves a Sentry DSN refused: it is harmless, but allowing it would be a rule of its own (--allow-env)", () => {
    expect(secretName("SENTRY_DSN")).toBe(true);
    expect(secretVariables({ SENTRY_DSN: "stand-in" }, ["SENTRY_DSN"])).toEqual([]);
  });
});

describe("secretVariables(), in the environments a release runs in", () => {
  // Names only, never values. The variables of a GitHub-hosted runner's steps (docs: "Default environment variables"
  // and the ubuntu image) and of a macOS login shell: none is a secret, and none may be newly refused.
  const runner = [
    "CI", "GITHUB_ACTION", "GITHUB_ACTION_PATH", "GITHUB_ACTION_REPOSITORY", "GITHUB_ACTIONS", "GITHUB_ACTOR", "GITHUB_ACTOR_ID",
    "GITHUB_API_URL", "GITHUB_BASE_REF", "GITHUB_ENV", "GITHUB_EVENT_NAME", "GITHUB_EVENT_PATH", "GITHUB_GRAPHQL_URL",
    "GITHUB_HEAD_REF", "GITHUB_JOB", "GITHUB_OUTPUT", "GITHUB_PATH", "GITHUB_REF", "GITHUB_REF_NAME", "GITHUB_REF_PROTECTED",
    "GITHUB_REF_TYPE", "GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID", "GITHUB_REPOSITORY_OWNER", "GITHUB_REPOSITORY_OWNER_ID",
    "GITHUB_RETENTION_DAYS", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID", "GITHUB_RUN_NUMBER", "GITHUB_SERVER_URL", "GITHUB_SHA",
    "GITHUB_STATE", "GITHUB_STEP_SUMMARY", "GITHUB_TRIGGERING_ACTOR", "GITHUB_WORKFLOW", "GITHUB_WORKFLOW_REF",
    "GITHUB_WORKFLOW_SHA", "GITHUB_WORKSPACE", "RUNNER_ARCH", "RUNNER_DEBUG", "RUNNER_ENVIRONMENT", "RUNNER_NAME", "RUNNER_OS",
    "RUNNER_TEMP", "RUNNER_TOOL_CACHE", "RUNNER_WORKSPACE", "ImageOS", "ImageVersion", "ACCEPT_EULA", "AGENT_TOOLSDIRECTORY",
    "ANDROID_HOME", "ANDROID_NDK", "ANDROID_NDK_HOME", "ANDROID_NDK_LATEST_HOME", "ANDROID_NDK_ROOT", "ANDROID_SDK_ROOT",
    "ANT_HOME", "AZURE_EXTENSION_DIR", "BOOTSTRAP_HASKELL_NONINTERACTIVE", "CHROME_BIN", "CHROMEWEBDRIVER", "CONDA",
    "DEBIAN_FRONTEND", "DOTNET_MULTILEVEL_LOOKUP", "DOTNET_NOLOGO", "DOTNET_SKIP_FIRST_TIME_EXPERIENCE", "EDGEWEBDRIVER",
    "GECKOWEBDRIVER", "GHCUP_INSTALL_BASE_PREFIX", "GRADLE_HOME", "HOMEBREW_CLEANUP_PERIODIC_FULL_DAYS", "HOMEBREW_NO_AUTO_UPDATE",
    "JAVA_HOME", "JAVA_HOME_17_X64", "JAVA_HOME_21_X64", "JAVA_HOME_8_X64", "LEIN_HOME", "LEIN_JAR", "NVM_DIR", "PIPX_BIN_DIR",
    "PIPX_HOME", "POWERSHELL_DISTRIBUTION_CHANNEL", "POWERSHELL_UPDATECHECK", "SELENIUM_JAR_PATH", "SGX_AESM_ADDR", "SWIFT_PATH",
    "VCPKG_INSTALLATION_ROOT", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR",
  ];
  const mac = [
    "HOME", "PATH", "PWD", "OLDPWD", "SHELL", "TERM", "TERM_PROGRAM", "TERM_SESSION_ID", "TMPDIR", "USER", "LOGNAME", "LANG",
    "LC_ALL", "SSH_AUTH_SOCK", "XPC_SERVICE_NAME", "XPC_FLAGS", "SECURITYSESSIONID", "__CFBundleIdentifier",
    "__CF_USER_TEXT_ENCODING", "COMMAND_MODE", "LaunchInstanceID", "GPG_TTY", "GIT_ASKPASS", "VSCODE_GIT_ASKPASS_NODE",
    "VSCODE_GIT_IPC_HANDLE", "HOMEBREW_PREFIX", "HOMEBREW_CELLAR", "HOMEBREW_REPOSITORY", "npm_config_cache", "npm_config_prefix",
    "npm_config_user_agent", "npm_config_registry", "npm_lifecycle_event", "npm_package_name", "npm_execpath", "NODE_ENV",
    "EDITOR", "PAGER", "LESS", "MANPATH", "INFOPATH", "SHLVL", "COLORTERM", "CLAUDECODE", "ZDOTDIR", "HISTFILE", "SECRETS_DIR",
  ];

  it("refuses no variable name a GitHub-hosted runner's steps or a macOS login shell hold", () => {
    const env = Object.fromEntries([...runner, ...mac].map((name) => [name, "x"]));

    expect(secretVariables(env)).toEqual([]);
  });

  it("holds the same for the real environment of this run, by name", () => {
    // On a workstation a secret may well be set (that is what the rule is for); on GitHub's runner none is.
    if (process.env.GITHUB_ACTIONS === "true") {
      expect(secretVariables(process.env)).toEqual([]);
    }
  });
});

describe("secretVariables()", () => {
  it("names the variables set whose name says they hold a secret, sorted", () => {
    const env = { GH_TOKEN: "stand-in", AWS_SECRET_ACCESS_KEY: "stand-in", SSH_KEY_FILE: "/home/someone/.ssh/id", PATH: "/usr/bin" };

    expect(secretVariables(env)).toEqual(["AWS_SECRET_ACCESS_KEY", "GH_TOKEN"]);
  });

  it("names a variable whose value is a URL with a password in it, whatever its name", () => {
    const env = {
      DATABASE_URL: "postgres://app:hunter2@db.example:5432/app",
      HTTPS_PROXY: "http://someone:pw@proxy.example:8080",
      CACHE_URL: "redis://:hunter2@cache.example:6379",
      MIRROR: "https://app:pa?ss#word@mirror.example/",
      PLAIN_URL: "https://example.com/path",
      USER_ONLY: "https://someone@example.com/",
      PORT_ONLY: "http://proxy.example:8080",
      SSH_REMOTE: "git+ssh://git@git.example:org/repo.git",
    };

    expect(secretVariables(env)).toEqual(["CACHE_URL", "DATABASE_URL", "HTTPS_PROXY", "MIRROR"]);
  });

  it("names none that is empty, and none it is told to allow", () => {
    const env = { EMPTY_TOKEN: "", GH_TOKEN: "stand-in", NPM_TOKEN: "stand-in" };

    expect(secretVariables(env)).toEqual(["GH_TOKEN", "NPM_TOKEN"]);
    expect(secretVariables(env, ["GH_TOKEN"])).toEqual(["NPM_TOKEN"]);
  });

  it.runIf(process.env.GITHUB_ACTIONS === "true")(
    "finds none in a GitHub runner's own environment, where deploy.yml's build job prepares the release",
    () => {
      // The build job's Prepare step is given no secret; if GitHub ever put one in every step's environment, the
      // release would stop there, so CI says so on every pull request first.
      expect(secretVariables(process.env)).toEqual([]);
    },
  );
});
