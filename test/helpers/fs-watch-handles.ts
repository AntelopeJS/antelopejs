import { type EventEmitter, errorMonitor } from "node:events";
import fs from "node:fs";

const openWatchers = new Set<EventEmitter>();

fs.watch = new Proxy(fs.watch, {
  apply(watch, _thisArgument, args: Parameters<typeof fs.watch>) {
    const watcher = watch(...args);
    const events: EventEmitter = watcher;
    const forget = () => openWatchers.delete(events);
    openWatchers.add(events);
    events.once("close", forget);
    events.once(errorMonitor, forget);
    return watcher;
  },
});

/**
 * How many watchers `fs.watch` opened since this file was first imported and
 * that neither closed nor failed: a failed watcher releases its handle without
 * a `close` event. Node can list its open handles, but Bun lists none.
 */
export function countFsWatchHandles(): number {
  return openWatchers.size;
}
