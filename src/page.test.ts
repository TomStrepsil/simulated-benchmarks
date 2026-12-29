import { readFileSync } from "node:fs";
import { point, result, sha } from "../test/records.ts";
import { changesOf, chartsOf, markersOf, pageOf, releaseOf, releasePoints, type PageOptions } from "./page.ts";

const releases = [
  { tag: "v2.0.0", position: 6 },
  { tag: "v1.0.0", position: 3 }
];
const PAGE_OPTIONS: PageOptions = { title: "History", branch: "main", runtime: "node", runtimes: [], failures: [], releases: [], repository: "https://example.test" };

describe("markersOf", () => {
  it("marks where the era changes, and where the image changes", () => {
    const points = [point("a", 1, { era: "v1" }), point("b", 2, { era: "v2" }), point("c", 3, { era: "v2" }), point("d", 4, { era: "v2", image: "image-2" })];

    expect(markersOf(points)).toEqual([
      { sha: sha("b"), kind: "era", text: "v2" },
      { sha: sha("d"), kind: "image", text: "Node 24.20.0, valgrind 3.26.0-0codspeed14, image image-2" }
    ]);
  });
});

describe("chartsOf", () => {
  it("gives a chart per benchmark, grouped by its first label and titled by the rest, with a series per scenario", () => {
    const [chart] = chartsOf([point("a", 1, { results: [result("regex"), result("regex", "large")], labels: { regex: ["strategies", "regex", "serial"] } })], []);

    expect(chart).toMatchObject({ benchmark: "regex", group: "strategies", title: "regex, serial" });
    expect(chart.series.map(({ scenario }) => scenario)).toEqual(["small", "large"]);
  });

  it("titles a chart with no labels by its benchmark's id, ungrouped", () => {
    expect(chartsOf([point("a", 1, { results: [result("regex")] })], [])[0]).toMatchObject({ group: "", title: "regex" });
  });

  it("marks where a scenario's output was wrong or its simulation failed, but not where the commit can't express it", () => {
    const points = [
      point("a", 1, { results: [result("regex")] }),
      point("b", 2, { gaps: [{ benchmark: "regex", scenario: "small", reason: "invalid", detail: "expected 3, got 4" }] }),
      point("c", 3, { gaps: [{ benchmark: "regex", scenario: "large", reason: "unsupported", detail: "streams is undefined at this commit" }] }),
      point("d", 4, { gaps: [{ benchmark: "regex", scenario: "large", reason: "simulation-failed", detail: "exited with status 1" }] })
    ];

    expect(chartsOf(points, [])[0].gaps).toEqual([
      { sha: sha("b"), position: 2, scenario: "small", reason: "expected 3, got 4" },
      { sha: sha("d"), position: 4, scenario: "large", reason: "simulation failed: exited with status 1" }
    ]);
  });

  it("labels each point with the release that first shipped it", () => {
    const points = [point("a", 1, { results: [result("regex")] }), point("b", 5, { results: [result("regex")] }), point("c", 7, { results: [result("regex")] })];

    expect(chartsOf(points, releases)[0].series[0].points.map(({ release }) => release)).toEqual(["v1.0.0", "v2.0.0", "unreleased"]);
  });
});

describe("changesOf", () => {
  it("gives each scenario's change from the point before, over the scenarios with a result at both", () => {
    const points = [
      point("a", 1, { results: [result("regex", "small", 100), result("regex", "large", 100)] }),
      point("b", 2, { results: [result("regex", "small", 125), result("regex", "medium", 100)] })
    ];

    expect(changesOf(points, [])[1]).toMatchObject({ sha: sha("b"), since: sha("a"), changes: [{ benchmark: "regex", scenario: "small", change: 0.25 }] });
  });

  it("compares neither the first point, nor the first in a new image", () => {
    const points = [point("a", 1, { results: [result("regex")] }), point("b", 2, { results: [result("regex")], image: "image-2" })];

    expect(changesOf(points, []).map(({ uncompared, changes }) => ({ uncompared, changes }))).toEqual([
      { uncompared: "first", changes: [] },
      { uncompared: "image", changes: [] }
    ]);
  });
});

describe("releaseOf", () => {
  it.each([
    [1, "v1.0.0"],
    [3, "v1.0.0"],
    [4, "v2.0.0"],
    [7, "unreleased"]
  ])("labels the commit at position %i with the first release to ship it, %s", (position, release) => {
    expect(releaseOf(position, releases)).toBe(release);
  });
});

describe("releasePoints", () => {
  it("puts each release at the last point at or before it", () => {
    expect(releasePoints([point("a", 1), point("b", 5)], releases)).toEqual([
      { tag: "v2.0.0", sha: sha("b"), position: 5 },
      { tag: "v1.0.0", sha: sha("a"), position: 1 }
    ]);
  });
});

describe("pageOf", () => {
  it("inlines its script and stylesheet from page/, so it's one file wherever it's served or opened", () => {
    const html = pageOf([], PAGE_OPTIONS);

    expect(html).toContain(`<script type="module">${readFileSync(new URL("../page/client.js", import.meta.url), "utf8")}</script>`);
    expect(html).toContain(`<style>${readFileSync(new URL("../page/style.css", import.meta.url), "utf8")}</style>`);
  });

  it("embeds the data without a closing tag breaking out of its script", () => {
    const html = pageOf([point("a", 1, { subject: "[1] </script> (#2)" })], PAGE_OPTIONS);

    expect(html.match(/<\/script>/g)).toHaveLength(2);
  });

  it("names the runtime simulated on, and links each runtime's page, marking this one's", () => {
    const html = pageOf([], {
      ...PAGE_OPTIONS,
      runtime: "deno",
      runtimes: [
        { runtime: "node", href: "index.html", current: false },
        { runtime: "deno", href: "deno.html", current: true }
      ]
    });

    expect(html).toContain("on Deno");
    expect(html).toContain('<nav class="runtimes" aria-label="Runtimes"><a href="index.html">Node</a> <strong aria-current="page">Deno</strong></nav>');
  });

  it("links no runtimes when only one is simulated", () => {
    expect(pageOf([], PAGE_OPTIONS)).not.toContain('class="runtimes"');
  });

  it("titles the page with the title given, escaped", () => {
    expect(pageOf([], { ...PAGE_OPTIONS, title: "a <b> history" })).toContain("<h1>a &lt;b&gt; history</h1>");
  });

  it("says how far a staged rebuild has got, and why, and when the history was last rebuilt", () => {
    const html = pageOf([], {
      ...PAGE_OPTIONS,
      stage: { done: 3, total: 10, because: ["the harness changed"] },
      rebuild: { at: "2026-11-01T10:00:00.000Z", because: ["the simulation image changed"] }
    });

    expect(html).toContain("A rebuild is staged (the harness changed): 3 of 10 commits are measured.");
    expect(html).toContain("Last rebuilt on 2026-11-01 (the simulation image changed).");
  });
});
