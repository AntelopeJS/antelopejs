/**
 * @param {unknown} body
 * @returns {body is { message: unknown }}
 */
function hasMessage(body) {
  return body instanceof Object && Object.hasOwn(body, "message");
}

/** @param {string | undefined} port */
export async function fixtureMessage(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`);
    /** @type {unknown} */
    const body = await response.json();
    if (body === null) {
      return null;
    }
    return hasMessage(body) ? body.message : undefined;
  } catch {
    return null;
  }
}
