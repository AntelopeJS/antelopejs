import {
  EventField,
  Filterable,
  RegisterEventStream,
  TimeField,
  WorkspaceEvent,
} from "@antelopejs/interface-event-store";

@RegisterEventStream("page_views", { retention: { days: 90 } })
export class PageView extends WorkspaceEvent {
  @TimeField()
  declare viewedAt: Date;

  @Filterable()
  @EventField("string")
  declare path: string;
}
