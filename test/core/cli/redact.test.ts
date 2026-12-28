import { expect } from "chai";

import { redactSecrets, remoteFolderName } from "../../../src/core/output";

const PASSWORD = "pw";

describe("remoteFolderName", () => {
  it("gives remotes that differ only in punctuation their own folder", () => {
    const names = [
      "https://host/org/my-mod.git",
      "https://host/org/my_mod.git",
      "https://host/org/my.mod.git",
      "https://host/org-my/mod.git",
    ].map((url) => remoteFolderName(url));

    expect(new Set(names)).to.have.lengthOf(names.length);
    names.forEach((name) => expect(name).to.match(/^\w+$/));
  });
});

describe("redactSecrets", () => {
  const redacted: [string, string][] = [
    [
      "git clone https://ghp_abc@host/r.git",
      "git clone https://***@host/r.git",
    ],
    ["https://u:p@ss@host/r", "https://***@host/r"],
    ["ssh://git:pw@host/r", "ssh://***@host/r"],
    ["GET /x?token=abc&page=2", "GET /x?token=***&page=2"],
    ["GET /x?page=2&sig=abc", "GET /x?page=2&sig=***"],
    [`login --password ${PASSWORD} --force`, "login --password *** --force"],
    ["login --auth-token='a b' -v", "login --auth-token=*** -v"],
    ["NPM_TOKEN=abc npm ci", "NPM_TOKEN=*** npm ci"],
    ["GITHUB_PAT=abc make", "GITHUB_PAT=*** make"],
    [
      "npm config set //r/:_authToken abc",
      "npm config set //r/:_authToken ***",
    ],
    ["-H 'Authorization: Bearer abc.def'", "-H 'Authorization: Bearer ***'"],
    [`curl -u me:${PASSWORD} https://host`, "curl -u me:*** https://host"],
    [`curl -ume:${PASSWORD} https://host`, "curl -ume:*** https://host"],
    [
      "npm config set //r/:_password cGFzcw== --location=project",
      "npm config set //r/:_password *** --location=project",
    ],
    [
      `npm config set registry x && curl -H 'PRIVATE-TOKEN: abc' -u me:${PASSWORD} host`,
      "npm config set registry x && curl -H 'PRIVATE-TOKEN: ***' -u me:*** host",
    ],
    [
      "yarn config set --home npmAuthToken abc && yarn",
      "yarn config set --home npmAuthToken *** && yarn",
    ],
    [
      `yarn config set npmAuthIdent me:${PASSWORD}`,
      "yarn config set npmAuthIdent ***",
    ],
    [
      "curl -H 'PRIVATE-TOKEN: abc' https://host/x",
      "curl -H 'PRIVATE-TOKEN: ***' https://host/x",
    ],
    ['curl -H "X-Api-Key:abc" -v', 'curl -H "X-Api-Key:***" -v'],
    [
      `curl -H 'Authorization: Digest username="me", response="abc"' https://host`,
      "curl -H 'Authorization: Digest ***' https://host",
    ],
    [
      String.raw`curl -H "Authorization: Digest username=\"me\", response=\"abc\"" -v`,
      'curl -H "Authorization: Digest ***" -v',
    ],
    [
      '> Authorization: Digest username="me", response="abc"\n> Accept: */*',
      "> Authorization: Digest ***\n> Accept: */*",
    ],
    [
      `git -c "http.extraHeader=Authorization: Basic abc" clone https://host/r`,
      `git -c "http.extraHeader=Authorization: Basic ***" clone https://host/r`,
    ],
    [`DB_PASS=${PASSWORD} ./migrate`, "DB_PASS=*** ./migrate"],
    [`MYSQL_PWD=${PASSWORD} mysql`, "MYSQL_PWD=*** mysql"],
    ["GPG_PASSPHRASE='a b' gpg", "GPG_PASSPHRASE=*** gpg"],
    [
      "GET /x.tgz?X-Amz-Date=1&X-Amz-Signature=abc&v=2",
      "GET /x.tgz?X-Amz-Date=1&X-Amz-Signature=***&v=2",
    ],
  ];

  redacted.forEach(([input, expected]) => {
    it(`hides the secret of ${input}`, () => {
      expect(redactSecrets(input)).to.equal(expected);
    });
  });

  it("keeps URLs and commands that hold no secret", () => {
    const text = [
      "git clone ssh://git@host/r git@host:org/r.git",
      "https://host:8080/@scope/pkg?page=2",
      "npm login --password-stdin",
      "pnpm add @scope/token@1.0.0 --filter ./app",
      "PWD=/home/me OLDPWD=/tmp bypass=1 --pass-through=1 make",
      "docker pull org/build-token:1.2.0",
      "npm config set registry https://host/",
      "git push -u origin main",
      "Missing token: set NPM_TOKEN, then run the command again",
    ].join("\n");

    expect(redactSecrets(text)).to.equal(text);
  });
});
