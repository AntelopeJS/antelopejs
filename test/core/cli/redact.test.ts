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
    ].join("\n");

    expect(redactSecrets(text)).to.equal(text);
  });
});
