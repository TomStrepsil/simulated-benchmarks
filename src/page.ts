import { readFileSync } from "node:fs";
import path from "node:path";
import { packageRoot } from "./files.ts";
import type { ReleaseTag } from "./commits.ts";
import type { Failure, Point } from "./point.ts";
import type { RebuildLog } from "./records.ts";
import { nameOf, type Runtime } from "./runtime.ts";

export interface Marker {
  sha: string;
  kind: "era" | "image";
  text: string;
}

export interface SeriesPoint {
  sha: string;
  position: number;
  release: string;
  era?: string;
  pr?: number;
  cycles: number;
  instructions: number;
}

export interface Chart {
  benchmark: string;
  group: string;
  title: string;
  series: { scenario: string; points: SeriesPoint[] }[];
  gaps: { sha: string; position: number; scenario: string; reason: string }[];
}

export interface Release {
  tag: string;
  /** The last point at or before the release, in first-parent order. */
  sha: string;
  position: number;
}

/** A rebuild staged beside the history, and how far it has got. */
export interface StageProgress {
  done: number;
  total: number;
  because: string[];
}

const IMAGE_ID_LENGTH = 19;
const UNRELEASED = "unreleased";
const imageOf = ({ key, image }: Point) => `${nameOf(key.runtime)} ${image.version}, valgrind ${image.valgrind}, image ${image.id.slice(0, IMAGE_ID_LENGTH)}`;

/** The points in first-parent order. */
export const ordered = (points: Point[]) => points.toSorted((x, y) => x.commit.position - y.commit.position);

/**
 * Where the era changes, at the commit that changed the exports, an expected
 * break; and where the image changes, as an image built on a runner can
 * without its key changing. The points share one key, as a history never
 * mixes keys.
 */
export function markersOf(points: Point[]): Marker[] {
  return points.flatMap((point, index) => {
    const previous = points[index - 1];
    if (!previous) return [];
    return [
      ...(point.commit.era !== previous.commit.era && point.commit.era ? [{ sha: point.commit.sha, kind: "era" as const, text: point.commit.era }] : []),
      ...(point.image.id !== previous.image.id ? [{ sha: point.commit.sha, kind: "image" as const, text: imageOf(point) }] : [])
    ];
  });
}

/** The release that first ships the package at `position`, the oldest at or after it, from `releases` newest first. */
export const releaseOf = (position: number, releases: ReleaseTag[]) => releases.findLast((release) => release.position >= position)?.tag ?? UNRELEASED;

/**
 * A chart per benchmark, a series per scenario, and where a scenario's
 * output was wrong, with why. Charts are grouped by their benchmark's first
 * label at its latest point and titled by the rest, or by its id.
 */
export function chartsOf(points: Point[], releases: ReleaseTag[]): Chart[] {
  const benchmarks = [...new Set(points.flatMap(({ results }) => results.map(({ benchmark }) => benchmark)))];
  return benchmarks
    .map((benchmark) => {
      const labels = points.findLast((point) => point.benchmarks[benchmark])?.benchmarks[benchmark].labels ?? [];
      const rows = points.flatMap((point) => point.results.filter((result) => result.benchmark === benchmark).map((result) => ({ point, result })));
      return {
        benchmark,
        group: labels[0] ?? "",
        title: labels.slice(1).join(", ") || benchmark,
        series: [...Map.groupBy(rows, ({ result }) => result.scenario)].map(([scenario, group]) => ({
          scenario,
          points: group.map(({ point: { commit }, result }) => ({
            sha: commit.sha,
            position: commit.position,
            release: releaseOf(commit.position, releases),
            ...(commit.era && { era: commit.era }),
            ...(commit.pr && { pr: commit.pr }),
            cycles: result.cycles,
            instructions: result.instructions
          }))
        })),
        gaps: points.flatMap(({ commit, gaps }) =>
          gaps
            .filter((gap) => gap.benchmark === benchmark && gap.reason !== "unsupported")
            .map(({ scenario, reason, detail }) => ({
              sha: commit.sha,
              position: commit.position,
              scenario,
              reason: reason === "simulation-failed" ? `simulation failed: ${detail}` : detail
            }))
        )
      };
    })
    .toSorted((x, y) => x.group.localeCompare(y.group) || x.title.localeCompare(y.title));
}

export interface ScenarioChange {
  benchmark: string;
  scenario: string;
  /** The cost's fractional change from the point before: 0.1 is 10% costlier. */
  change: number;
}

export interface CommitChange {
  sha: string;
  position: number;
  release: string;
  era?: string;
  subject: string;
  pr?: number;
  /** The point compared with, absent when the commit isn't compared: the first point, or the first in another image. */
  since?: string;
  uncompared?: "first" | "image";
  changes: ScenarioChange[];
}

const resultKey = ({ benchmark, scenario }: { benchmark: string; scenario: string }) => `${benchmark}\0${scenario}`;

/** For each point, how each scenario's cost moved from the point before it, over the scenarios with a result at both. */
export function changesOf(points: Point[], releases: ReleaseTag[]): CommitChange[] {
  return points.map((point, index) => {
    const { sha, position, era, subject, pr } = point.commit;
    const commit = { sha, position, release: releaseOf(position, releases), ...(era && { era }), subject, ...(pr && { pr }) };
    const previous = points[index - 1];
    if (!previous) return { ...commit, uncompared: "first", changes: [] };
    if (point.image.id !== previous.image.id) return { ...commit, uncompared: "image", changes: [] };
    const before = new Map(previous.results.map((result) => [resultKey(result), result.cycles]));
    const changes = point.results.flatMap((result) => {
      const cyclesBefore = before.get(resultKey(result));
      return cyclesBefore === undefined ? [] : [{ benchmark: result.benchmark, scenario: result.scenario, change: result.cycles / cyclesBefore - 1 }];
    });
    return { ...commit, since: previous.commit.sha, changes };
  });
}

/** Each release, newest first, at the last point at or before it. */
export function releasePoints(points: Point[], releases: ReleaseTag[]): Release[] {
  return releases.flatMap(({ tag, position }) => {
    const point = points.findLast(({ commit }) => commit.position <= position);
    return point ? [{ tag, sha: point.commit.sha, position: point.commit.position }] : [];
  });
}


const escapeScript = (json: string) => json.replaceAll("<", "\\u003c");

/** The page's script and stylesheet, inlined so the page is one file wherever it's served or opened. */
const asset = (file: string) => readFileSync(path.join(packageRoot(), "page", file), "utf8");
/** Keeps an inlined script from closing its element early. */
const escapeScriptEnd = (script: string) => script.replaceAll("</script", "<\\/script");

/** The history page: the data inline, and charts drawn in the browser. */
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (character) => HTML_ESCAPES[character]);
const DATE_LENGTH = 10;

/** A link to one runtime's page, from another's. */
export interface RuntimeLink {
  runtime: Runtime;
  href: string;
  current: boolean;
}

export interface PageOptions {
  title: string;
  /** The runtime whose history it is. */
  runtime: Runtime;
  /** Every runtime's page, this one's included, where there's more than one. */
  runtimes: RuntimeLink[];
  /** The branch whose history it is. */
  branch: string;
  failures: Failure[];
  releases: ReleaseTag[];
  /** The repository's URL, for links to commits and PRs. */
  repository: string;
  stage?: StageProgress;
  rebuild?: RebuildLog;
}

function statusOf({ stage, rebuild }: PageOptions): string {
  const notes = [
    ...(stage ? [`A rebuild is staged (${stage.because.join("; ")}): ${stage.done} of ${stage.total} commits are measured. Until it reaches the first, this page shows the history before it.`] : []),
    ...(rebuild ? [`Last rebuilt on ${rebuild.at.slice(0, DATE_LENGTH)} (${rebuild.because.join("; ")}).`] : [])
  ];
  return notes.map((note) => `<p class="explain">${escapeHtml(note)}</p>`).join("\n    ");
}

/** Links to each runtime's page, the current one marked, or nothing for one runtime. */
function runtimeLinks(links: RuntimeLink[]): string {
  if (links.length === 0) return "";
  const items = links.map(({ runtime, href, current }) =>
    current ? `<strong aria-current="page">${nameOf(runtime)}</strong>` : `<a href="${escapeHtml(href)}">${nameOf(runtime)}</a>`
  );
  return `<nav class="runtimes" aria-label="Runtimes">${items.join(" ")}</nav>`;
}

/** The history page: the data inline, and charts drawn in the browser. */
export function pageOf(points: Point[], options: PageOptions): string {
  const { failures, releases, repository } = options;
  const inOrder = ordered(points);
  const data = {
    charts: chartsOf(inOrder, releases),
    changes: changesOf(inOrder, releases),
    failures,
    markers: markersOf(inOrder),
    commits: inOrder.map(({ commit: { sha, era, pr } }) => ({ sha, ...(era && { era }), ...(pr && { pr }) })),
    latestScenarios: [...new Set(inOrder.at(-1)?.results.map(({ scenario }) => scenario))],
    releases: releasePoints(inOrder, releases),
    repository
  };
  const title = escapeHtml(options.title);
  const runtime = nameOf(options.runtime);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>${asset("style.css")}</style>
</head>
<body>
<main>
  <header>
    <h1>${title}</h1>
    ${runtimeLinks(options.runtimes)}
    <p class="lede">The simulated cost of each benchmark on ${runtime}, at each of the ${inOrder.length} commits on <code>${escapeHtml(options.branch)}</code> that changed the package.</p>
    ${statusOf(options)}
    <div class="controls"><strong>Scenarios</strong> <span id="scenarios"></span></div>
  </header>

  <section id="changes">
    <h2>How much each commit changed the cost</h2>
    <p class="explain">Each column is one commit, compared with the commit measured before it, over the scenarios shown that have a result at both. The dot is the median scenario's change, and the line spans the lowest to the highest. Red is costlier, green cheaper. Shaded bands mark the eras of the package's exports, and a dashed line a new simulation image, which isn't compared across.</p>
    <div class="card"><div class="chart-box tall"><canvas id="changes-chart" role="img" aria-label="The median, lowest and highest change in simulated cost at each commit, from the commit before it"></canvas></div></div>
  </section>

  <section id="benchmarks">
    <h2>Cost of each benchmark over time</h2>
    <p class="explain">A line per scenario, as a multiple of its cost at the chosen commit. A cross marks a commit with no point, where its output was wrong or it threw; its tooltip says why. A scenario a commit can't express has no point there.</p>
    <div class="controls"><strong>Relative to</strong> <select id="reference"></select></div>
    <div id="charts"></div>
  </section>

  <section id="commits">
    <h2>Every commit measured</h2>
    <p class="explain">Newest first. Changes are from the last commit before it with a point, skipping any whose simulation failed, over the scenarios shown that have a result at both.</p>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Commit</th><th>Subject</th><th>Release</th><th class="num">Median</th><th class="num">Lowest</th><th class="num">Highest</th><th>Largest move</th></tr></thead>
        <tbody id="commit-rows"></tbody>
      </table>
    </div>
  </section>

  <details class="notes">
    <summary>How this was measured</summary>
    <p>Each scenario ran alone on ${runtime}, simulated under valgrind with its optimising compilers off, which repeats whatever machine runs it, though on some runtimes to within a few instructions where a GC lands in the measured run. Costs on one runtime don't compare with another's. The cost is in CodSpeed's own scaled units, so the page compares costs only with each other.</p>
    <p>Each commit's package was packed and installed under the harness by name, with the dependencies its lockfile resolved. Each era of the package's exports is bound onto the same API, so a line continues across an era change, though the change of binding there can move it too. A scenario whose output was wrong at a commit has no point there, and isn't compared.</p>
    <p>Click a point or a column for its commit, or shift-click for its PR.</p>
  </details>
</main>
  <script type="application/json" id="data">${escapeScript(JSON.stringify(data))}</script>
  <script type="module">${escapeScriptEnd(asset("client.js"))}</script>
</body>
</html>
`;
}
