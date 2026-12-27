import { expect } from "chai";

import { ConfigParser } from "../../../src/core/config";

describe("ConfigParser templates that make up a whole string", () => {
  it("keeps the type and the text of the value they reference", () => {
    const values = {
      apiKey: "12345678901234567890",
      release: "1.10",
      flag: "true",
      nothing: "null",
      port: 5432,
      enabled: true,
    };
    const copies = Object.fromEntries(
      Object.keys(values).map((key) => [`${key}Copy`, `\${${key}}`]),
    );

    expect(
      new ConfigParser().processTemplates({ ...values, ...copies }),
    ).to.deep.include({
      apiKeyCopy: "12345678901234567890",
      releaseCopy: "1.10",
      flagCopy: "true",
      nothingCopy: "null",
      portCopy: 5432,
      enabledCopy: true,
    });
  });
});
