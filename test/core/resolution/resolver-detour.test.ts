import { expect } from "chai";
import nodeModule from "node:module";
import path from "node:path";

import {
  PathMapper,
  Resolver,
  ResolverDetour,
} from "../../../src/core/modules";

type ModuleResolver = (request: string) => string;

function createResolver(resolvedPath?: string): Resolver {
  const resolver = new Resolver(new PathMapper(() => false));
  if (resolvedPath) {
    resolver.resolve = () => ({ resolvedPath });
  }
  return resolver;
}

function resolveRequest(): string {
  return nodeModule._resolveFilename(
    "request",
    { filename: "/module/index.js" },
    false,
    {},
  );
}

describe("ResolverDetour", () => {
  const processResolver = nodeModule._resolveFilename;
  let originalResolver: ModuleResolver;

  beforeEach(() => {
    originalResolver = (request) => request;
    nodeModule._resolveFilename = originalResolver;
  });

  afterEach(() => {
    nodeModule._resolveFilename = processResolver;
  });

  it("uses one process hook and preserves the newer lease", () => {
    const first = new ResolverDetour(createResolver("first"));
    const second = new ResolverDetour(createResolver("second"));

    first.attach();
    const processHook = nodeModule._resolveFilename;
    second.attach();

    expect(nodeModule._resolveFilename).to.equal(processHook);
    expect(resolveRequest()).to.equal("second");

    first.detach();
    expect(nodeModule._resolveFilename).to.equal(processHook);
    expect(resolveRequest()).to.equal("second");

    second.detach();
    expect(nodeModule._resolveFilename).to.equal(originalResolver);
  });

  it("restores the older lease when the newer lease detaches first", () => {
    const first = new ResolverDetour(createResolver("first"));
    const second = new ResolverDetour(createResolver("second"));

    first.attach();
    second.attach();
    second.detach();

    expect(resolveRequest()).to.equal("first");

    first.detach();
    expect(nodeModule._resolveFilename).to.equal(originalResolver);
  });

  it("uses the resolver that owns the requesting module", () => {
    const firstResolver = createResolver("first");
    const secondResolver = createResolver("second");
    firstResolver.ownsResolutionContext = (_request, parent) =>
      parent?.filename === "/first/index.js";
    secondResolver.ownsResolutionContext = (_request, parent) =>
      parent?.filename === "/second/index.js";
    const first = new ResolverDetour(firstResolver);
    const second = new ResolverDetour(secondResolver);

    first.attach();
    second.attach();

    expect(
      nodeModule._resolveFilename(
        "request",
        { filename: "/first/index.js" },
        false,
        {},
      ),
    ).to.equal("first");
    expect(
      nodeModule._resolveFilename(
        "request",
        { filename: "/second/index.js" },
        false,
        {},
      ),
    ).to.equal("second");

    second.detach();
    first.detach();
  });

  it("attaches and detaches each lease idempotently", () => {
    const detour = new ResolverDetour(createResolver());

    detour.attach();
    const processHook = nodeModule._resolveFilename;
    detour.attach();
    expect(nodeModule._resolveFilename).to.equal(processHook);

    detour.detach();
    detour.detach();
    expect(nodeModule._resolveFilename).to.equal(originalResolver);
  });

  it("lets a hook that wrapped it resolve and load after it is released", () => {
    const detour = new ResolverDetour(createResolver("module"));
    const processLoader = nodeModule._load;
    detour.attach();
    const attachedResolver = nodeModule._resolveFilename;
    const attachedLoader = nodeModule._load;
    nodeModule._resolveFilename = (...args) => attachedResolver(...args);
    nodeModule._load = (...args) => attachedLoader(...args);

    expect(() => detour.detach()).to.throw("hook was replaced externally");
    const resolved = resolveRequest();
    const loaded: unknown = nodeModule._load("node:path", null, false);
    nodeModule._load = processLoader;

    expect(resolved).to.equal("request");
    expect(loaded).to.equal(path);
  });

  it("detects an externally replaced process hook without overwriting it", () => {
    const detour = new ResolverDetour(createResolver());
    const externalResolver = (request: string) => `external:${request}`;

    detour.attach();
    nodeModule._resolveFilename = externalResolver;

    expect(() => detour.detach()).to.throw(
      "Node module resolver hook was replaced externally",
    );
    expect(nodeModule._resolveFilename).to.equal(externalResolver);
  });
});
