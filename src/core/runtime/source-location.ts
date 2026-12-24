import { readFileSync } from "node:fs";
import { type Debugger, type Runtime, Session } from "node:inspector";
import { SourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isNumber, isObject, isString } from "../../utils";

export interface SourcePosition {
  /** Absolute path of the source file, or of the compiled one without a source map. */
  file: string;
  /** Line of the declaration, from 1. */
  line: number;
}

export interface FunctionOrClass {
  readonly name: string;
}

interface ScriptPosition {
  scriptId: string;
  lineNumber: number;
  columnNumber: number;
}

type Script = Debugger.ScriptParsedEventDataType;

const TARGET_GLOBAL = "__ajsLocatedDeclaration";
const LOCATION_PROPERTY = "[[FunctionLocation]]";
const PROXY_TARGET_PROPERTY = "[[Target]]";
const FILE_PROTOCOL = "file:";
const SOURCE_MAP_VERSION = 3;

function isScriptPosition(value: unknown): value is ScriptPosition {
  return (
    isObject(value) &&
    isString(value.scriptId) &&
    isNumber(value.lineNumber) &&
    isNumber(value.columnNumber)
  );
}

function readSourceMap(file: string, url: string): SourceMap | undefined {
  try {
    const map: unknown = JSON.parse(
      readFileSync(path.resolve(path.dirname(file), url), "utf8"),
    );
    if (
      !isObject(map) ||
      !isString(map.mappings) ||
      !Array.isArray(map.sources) ||
      !map.sources.every(isString)
    ) {
      return undefined;
    }
    return new SourceMap({
      file,
      version: SOURCE_MAP_VERSION,
      sources: map.sources,
      sourcesContent: [],
      names: [],
      mappings: map.mappings,
      sourceRoot: isString(map.sourceRoot) ? map.sourceRoot : "",
    });
  } catch {
    return undefined;
  }
}

/**
 * Finds where functions and classes are declared, through an inspector
 * session on this process and the source maps next to the compiled files.
 * The session slows the process down while it is open, so close it. Closing
 * it erases the block coverage V8 holds, so a test runs it in a child process.
 */
export class DeclarationLocator {
  private readonly session = new Session();
  private readonly scripts = new Map<string, Script>();
  private readonly sourceMaps = new Map<string, SourceMap | undefined>();

  constructor() {
    this.session.connect();
    this.session.on("Debugger.scriptParsed", ({ params }) => {
      this.scripts.set(params.scriptId, params);
    });
    this.session.post("Debugger.enable");
  }

  close(): void {
    this.session.disconnect();
  }

  locate(target: FunctionOrClass): SourcePosition | undefined {
    Object.defineProperty(globalThis, TARGET_GLOBAL, {
      value: target,
      configurable: true,
    });
    try {
      let objectId: string | undefined;
      this.session.post(
        "Runtime.evaluate",
        { expression: `globalThis.${TARGET_GLOBAL}` },
        (_error, answer) => {
          objectId = answer?.result.objectId;
        },
      );
      const position = this.scriptPositionOf(objectId);
      return position && this.sourcePositionOf(position);
    } finally {
      Reflect.deleteProperty(globalThis, TARGET_GLOBAL);
    }
  }

  private scriptPositionOf(
    objectId: string | undefined,
  ): ScriptPosition | undefined {
    if (objectId === undefined) {
      return undefined;
    }
    let internals: Runtime.InternalPropertyDescriptor[] = [];
    this.session.post(
      "Runtime.getProperties",
      { objectId, ownProperties: true },
      (_error, answer) => {
        internals = answer?.internalProperties ?? [];
      },
    );
    const valueOf = (name: string) =>
      internals.find((property) => property.name === name)?.value;
    const location: unknown = valueOf(LOCATION_PROPERTY)?.value;
    return isScriptPosition(location)
      ? location
      : this.scriptPositionOf(valueOf(PROXY_TARGET_PROPERTY)?.objectId);
  }

  private sourcePositionOf({
    scriptId,
    lineNumber,
    columnNumber,
  }: ScriptPosition): SourcePosition | undefined {
    const script = this.scripts.get(scriptId);
    if (!script?.url.startsWith(FILE_PROTOCOL)) {
      return undefined;
    }
    const file = fileURLToPath(script.url);
    const entry = this.sourceMapOf(file, script.sourceMapURL)?.findEntry(
      lineNumber,
      columnNumber,
    );
    if (!entry || !("originalSource" in entry)) {
      return { file, line: lineNumber + 1 };
    }
    return {
      file: entry.originalSource.startsWith(FILE_PROTOCOL)
        ? fileURLToPath(entry.originalSource)
        : path.resolve(path.dirname(file), entry.originalSource),
      line: entry.originalLine + 1,
    };
  }

  private sourceMapOf(
    file: string,
    url: string | undefined,
  ): SourceMap | undefined {
    if (!this.sourceMaps.has(file)) {
      this.sourceMaps.set(file, url ? readSourceMap(file, url) : undefined);
    }
    return this.sourceMaps.get(file);
  }
}
