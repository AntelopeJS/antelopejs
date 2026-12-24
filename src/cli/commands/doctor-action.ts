import {
  displayPath,
  FAILURE_EXIT_CODE,
  getProcessUi,
  pluralize,
  type Ui,
  writeData,
} from "../../core/output";
import {
  diagnoseProject,
  type DoctorFinding,
  type DoctorReport,
} from "../../core/runtime";
import { resolveProjectContext } from "./shared/project-command";

interface DoctorOptions {
  project: string;
  env?: string;
  json?: boolean;
}

const COLUMN_GAP = "  ";
const OPEN_ROUTES_TITLE = "Routes open on purpose";
const OPTIONAL_GUARD =
  "optional guard: the handler decides for signed-out callers";
const UNKNOWN_SOURCE = "unknown source";
const FINDING_FIXES =
  "For each one, ask whether it must be public: add the guard that fits, or mark it @PublicRoute(reason) from @antelopejs/interface-auth";

function writeUncutRows(ui: Ui, rows: string[][]): void {
  const widths = (rows.at(0) ?? []).map((_cell, column) =>
    Math.max(...rows.map((row) => row[column].length)),
  );
  rows.forEach((row) =>
    ui.value(
      row
        .map((cell, column) => cell.padEnd(widths[column]))
        .join(COLUMN_GAP)
        .trimEnd(),
    ),
  );
}

function describeSource({ source }: DoctorFinding): string {
  return source ? `${displayPath(source.file)}:${source.line}` : UNKNOWN_SOURCE;
}

function renderReport(report: DoctorReport, ui: Ui): void {
  const { checkedRoutes, findings, openRoutes } = report;
  writeUncutRows(
    ui,
    findings.map((finding) => [
      finding.check,
      finding.route,
      describeSource(finding),
    ]),
  );
  if (openRoutes.length > 0) {
    ui.heading(OPEN_ROUTES_TITLE);
    writeUncutRows(
      ui,
      openRoutes.map((open) => [
        open.route,
        open.access === "public" ? open.reason : OPTIONAL_GUARD,
      ]),
    );
  }
  const checked = pluralize(checkedRoutes, "route");
  if (findings.length === 0) {
    ui.message("success", `No finding in ${checked}`);
    return;
  }
  ui.message("error", `${pluralize(findings.length, "finding")} in ${checked}`);
  ui.message("hint", FINDING_FIXES);
}

export async function runDoctor(options: DoctorOptions): Promise<void> {
  const { environment } = await resolveProjectContext(
    options.project,
    options.env,
  );
  const report = await diagnoseProject(options.project, environment);
  writeData(getProcessUi(), {
    data: report,
    isJson: options.json,
    render: (ui) => renderReport(report, ui),
  });
  if (report.findings.length > 0) {
    process.exitCode = FAILURE_EXIT_CODE;
  }
}
