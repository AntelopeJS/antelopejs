import { expect } from "chai";

import { writeConfig } from "../../../src/cli";
import {
  useConfigProject,
  writeSourceAndRead,
} from "../../helpers/config-source";
import { readText } from "../../helpers/temp";

describe("writeConfig on an inline map holding a comment", () => {
  const project = useConfigProject();
  const source = `export default {
  name: "shop",
  modules: { /* keep */ api: "1.0.0" },
};
`;

  it("keeps the comment when it removes a module", async () => {
    const config = await writeSourceAndRead(
      project,
      source.replace('api: "1.0.0" }', 'api: "1.0.0", web: "1.0.0" }'),
    );
    config.modules = { api: "1.0.0" };

    await writeConfig(project.folder, config);

    expect(readText(project.configPath)).to.include("/* keep */");
  });

  it("keeps the comment when adding a module takes the map past the line width", async () => {
    const wide = `export default {
  name: "shop",
  modules: { /* keep */ api: "1.0.0", web: "1.0.0", worker: "1.0.0" },
};
`;
    const config = await writeSourceAndRead(project, wide);
    config.modules = { ...config.modules, mail: "1.0.0" };

    await writeConfig(project.folder, config);

    expect(readText(project.configPath)).to.include("/* keep */");
  });
});
