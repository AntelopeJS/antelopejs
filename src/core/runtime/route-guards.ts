import { Logging } from "@antelopejs/interface-core/logging";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import path from "node:path";

import { isFunction, isObject, isString } from "../../utils";
import type { ModuleManager } from "../modules";
import { pluralize } from "../output";
import type { FunctionOrClass } from "./source-location";

const Logger = new Logging.Channel("loader");

const API_INTERFACE = "@antelopejs/interface-api";
const AUTH_INTERFACE = "@antelopejs/interface-auth";
const ANSWERING_MODES = ["handler", "websocket"];
const REFUSAL_STATUSES: unknown[] = [401, 403];
const OK_STATUS = 200;
const REQUEST_ORIGIN = "http://localhost";
const PROVIDER_TIMEOUT_MS = 1000;
const PROJECT_SOURCES = ["local", "local-folder"];
const INSTALLED_PACKAGES = "node_modules";
const LISTED_UNGUARDED_ROUTES = 5;

type ParameterProvider = (...args: never[]) => void;

type ParameterValue = object | string | number | boolean | null | undefined;

interface ComputedParameter {
  provider?: ParameterProvider;
}

interface ControllerClass extends FunctionOrClass {
  prototype: object;
}

interface HttpRefusal {
  getStatus(): number;
}

interface RouteHandler {
  mode: string;
  method: string;
  location: string;
  callback: FunctionOrClass;
  parameters: readonly (ComputedParameter | null)[];
  properties: Readonly<Record<PropertyKey, ComputedParameter>>;
  controller: ControllerClass;
  module?: string;
}

interface AnonymousContext {
  rawRequest: IncomingMessage;
  rawResponse: ServerResponse;
  url: URL;
  routeParameters: Record<string, string>;
  response: object;
}

interface ApiInterface {
  HTTPResult: new (status: number) => object;
  getRegisteredRouteHandlers(): readonly { handler: RouteHandler }[];
  computeParameter(
    context: AnonymousContext,
    parameter: ComputedParameter,
    controller: ControllerClass["prototype"],
  ): Promise<ParameterValue>;
}

interface AuthInterface {
  GetPublicRoute(route: RouteHandler): { reason: unknown } | undefined;
  IsAuthProvider(provider: ParameterProvider | undefined): boolean;
}

/**
 * Who a route answers: `guarded` refuses a caller who is not signed in,
 * `optional-auth` reads who calls and leaves the refusal to the handler,
 * `public` carries a `@PublicRoute` marker, whose reason may be blank, and
 * `unguarded` does none of these.
 */
type RouteAccess =
  | { kind: "guarded" | "optional-auth" | "unguarded" }
  | { kind: "public"; reason: string };

export interface CheckedRoute {
  endpoint: `${string} ${string}`;
  access: RouteAccess;
  handler: RouteHandler;
  moduleFolder?: string;
}

type ProviderOutcome = "refuses" | "reads-caller" | "answers";

function isApiInterface(value: unknown): value is ApiInterface {
  return (
    isObject(value) &&
    isFunction(value.HTTPResult) &&
    isFunction(value.getRegisteredRouteHandlers) &&
    isFunction(value.computeParameter)
  );
}

function isAuthInterface(value: unknown): value is AuthInterface {
  return (
    isObject(value) &&
    isFunction(value.GetPublicRoute) &&
    isFunction(value.IsAuthProvider)
  );
}

function loadedInterfaces<Interface>(
  { resolver }: ModuleManager,
  name: string,
  isInterface: (value: unknown) => value is Interface,
): Interface[] {
  return resolver.instances
    .keysOf(name)
    .map((key) => resolver.readInstance(key, isInterface))
    .filter((loaded) => loaded !== undefined);
}

function isRefusal(error: unknown): error is HttpRefusal {
  return (
    isObject(error) &&
    isFunction(error.getStatus) &&
    REFUSAL_STATUSES.includes(error.getStatus())
  );
}

async function valueBeforeTimeout(
  work: Promise<ParameterValue>,
): Promise<{ value: ParameterValue } | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PROVIDER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work.then((value) => ({ value })), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function anonymousContext(
  api: ApiInterface,
  route: RouteHandler,
  onCredentialsRead: () => void,
): AnonymousContext {
  const rawRequest = new IncomingMessage(new Socket());
  rawRequest.method = route.method.toUpperCase();
  rawRequest.url = route.location;
  rawRequest.push(null);
  const headers = Object.defineProperty({}, "authorization", {
    get: onCredentialsRead,
  });
  Object.defineProperty(rawRequest, "headers", { value: headers });
  const url = new URL(REQUEST_ORIGIN);
  url.pathname = route.location;
  return {
    rawRequest,
    rawResponse: new ServerResponse(rawRequest),
    url,
    routeParameters: {},
    response: new api.HTTPResult(OK_STATUS),
  };
}

async function runProviderAnonymously(
  api: ApiInterface,
  route: RouteHandler,
  parameter: ComputedParameter,
  isAuthProvider: boolean,
): Promise<ProviderOutcome> {
  let hasReadCredentials = false;
  const context = anonymousContext(api, route, () => {
    hasReadCredentials = true;
  });
  const controller = {};
  Object.setPrototypeOf(controller, route.controller.prototype);
  try {
    const settled = await valueBeforeTimeout(
      api.computeParameter(context, parameter, controller),
    );
    if (isAuthProvider) {
      const neverAnswers = settled === undefined;
      return neverAnswers ? "refuses" : "reads-caller";
    }
    const findsNoCaller = settled !== undefined && settled.value === undefined;
    return hasReadCredentials && findsNoCaller ? "reads-caller" : "answers";
  } catch (error) {
    return isAuthProvider || isRefusal(error) ? "refuses" : "answers";
  }
}

async function accessOf(
  api: ApiInterface,
  auths: AuthInterface[],
  route: RouteHandler,
): Promise<RouteAccess> {
  const properties = Reflect.ownKeys(route.properties).flatMap((key) =>
    Object.hasOwn(route.properties, key) ? [route.properties[key]] : [],
  );
  const outcomes = await Promise.all(
    [...route.parameters, ...properties]
      .filter((parameter) => parameter !== null)
      .filter(({ provider }) => provider !== undefined)
      .map((parameter) =>
        runProviderAnonymously(
          api,
          route,
          parameter,
          auths.some((auth) => auth.IsAuthProvider(parameter.provider)),
        ),
      ),
  );
  if (outcomes.includes("refuses")) {
    return { kind: "guarded" };
  }
  const mark = auths
    .map((auth) => auth.GetPublicRoute(route))
    .find((found) => found !== undefined);
  if (mark) {
    const reason = isString(mark.reason) ? mark.reason.trim() : "";
    return { kind: "public", reason };
  }
  return {
    kind: outcomes.includes("reads-caller") ? "optional-auth" : "unguarded",
  };
}

export function isInstalledPath(target: string): boolean {
  return target.split(path.sep).includes(INSTALLED_PACKAGES);
}

function isProjectModule(manager: ModuleManager, id: string): boolean {
  const manifest = manager.getModule(id)?.manifest;
  return (
    manifest === undefined ||
    (PROJECT_SOURCES.includes(manifest.source.type) &&
      !isInstalledPath(manifest.folder))
  );
}

/**
 * Checks who each route of the project's own modules answers, by running what
 * computes its parameters and controller properties as a request without
 * credentials does. The handlers themselves never run, and the modules only
 * have to be constructed. A route whose module is unknown is checked too.
 */
export async function checkRouteGuards(
  manager: ModuleManager,
): Promise<CheckedRoute[]> {
  const auths = loadedInterfaces(manager, AUTH_INTERFACE, isAuthInterface);
  const routes = loadedInterfaces(manager, API_INTERFACE, isApiInterface)
    .flatMap((api) =>
      api.getRegisteredRouteHandlers().map(({ handler }) => ({ api, handler })),
    )
    .filter(
      ({ handler: { mode, module } }) =>
        ANSWERING_MODES.includes(mode) &&
        (module === undefined || isProjectModule(manager, module)),
    );
  return Promise.all(
    routes.map(async ({ api, handler }) => ({
      endpoint: `${handler.method.toUpperCase()} ${handler.location}` as const,
      access: await accessOf(api, auths, handler),
      handler,
      moduleFolder:
        handler.module === undefined
          ? undefined
          : manager.getModule(handler.module)?.manifest.folder,
    })),
  );
}

export async function warnUnguardedRoutes(
  manager: ModuleManager,
): Promise<void> {
  const endpoints = (await checkRouteGuards(manager))
    .filter(({ access }) => access.kind === "unguarded")
    .map(({ endpoint }) => endpoint);
  if (endpoints.length === 0) {
    return;
  }
  const listed = endpoints.slice(0, LISTED_UNGUARDED_ROUTES).join(", ");
  const unlisted = endpoints.length - LISTED_UNGUARDED_ROUTES;
  const more = unlisted > 0 ? ` and ${unlisted} more` : "";
  Logger.Warn(
    `No guard protects ${pluralize(endpoints.length, "route")}: ${listed}${more}. Run ajs doctor to see where each is declared, then add a guard or mark it @PublicRoute(reason).`,
  );
}
