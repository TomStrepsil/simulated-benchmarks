import { Chart, registerables } from "https://esm.sh/chart.js@4.4.0";
Chart.register(...registerables);
const { charts, changes, failures, markers, commits, latestScenarios, releases, repository } = JSON.parse(document.getElementById("data").textContent);
const order = new Map(commits.map((commit, index) => [commit.sha, index]));
const scenarios = [...new Set([...latestScenarios, ...charts.flatMap((chart) => chart.series.map((series) => series.scenario))])];
const SERIES_COLOURS = ["--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-6"];
const NOTICEABLE = 0.01;
const CHANGE_TICKS = [-0.75, -0.5, -0.2, -0.05, 0, 0.05, 0.2, 0.5, 1, 2];
const LEAST_CHANGE_SHOWN = 0.05;
const CHANGE_SPREAD = 8;
const shown = new Set(scenarios);
let referencePosition = releases[0]?.position ?? 0;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const colourOf = (scenario) => css(SERIES_COLOURS[scenarios.indexOf(scenario) % SERIES_COLOURS.length]);
const short = (sha) => sha.slice(0, 7);
const labelOf = (index) => {
  const commit = commits[index];
  return commit ? (commit.pr ? "#" + commit.pr : short(commit.sha)) : "";
};
const percent = new Intl.NumberFormat("en", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
const ratio = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const wholePercent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" });
const toneOf = (change) => (change > NOTICEABLE ? "costlier" : change < -NOTICEABLE ? "cheaper" : "flat");
const toneColour = (change) => css({ costlier: "--bad", cheaper: "--ok", flat: "--neutral" }[toneOf(change)]);
const scenarioLabel = ({ benchmark, scenario }) => benchmark + ", " + scenario;
const eraText = (era) => (era ? " · " + era : "");
const towardsChange = (change) => Math.sign(change) * Math.log1p(Math.abs(Math.log1p(change)) * CHANGE_SPREAD);
const fromChange = (value) => Math.exp(Math.sign(value) * Math.expm1(Math.abs(value)) / CHANGE_SPREAD) - 1;
const open = (event, target) => {
  const toPr = event.native.shiftKey && target.pr;
  window.open(toPr ? repository + "/pull/" + target.pr : repository + "/commit/" + target.sha, "_blank");
};

const select = document.getElementById("reference");
for (const release of releases) select.append(new Option(release.tag + " (" + short(release.sha) + ")", String(release.position)));
select.append(new Option("the first point of each series", "0"));
select.addEventListener("change", () => {
  referencePosition = Number(select.value);
  renderBenchmarks();
});

for (const scenario of scenarios) {
  const label = document.createElement("label");
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
  box.addEventListener("change", () => {
    if (box.checked) shown.add(scenario);
    else shown.delete(scenario);
    render();
  });
  label.append(box, " " + scenario);
  document.getElementById("scenarios").append(label);
}

function summaryOf(commit) {
  const moves = commit.changes.filter((move) => shown.has(move.scenario)).toSorted((x, y) => x.change - y.change);
  if (moves.length === 0) return undefined;
  const middle = Math.floor(moves.length / 2);
  const median = moves.length % 2 ? moves[middle].change : (moves[middle - 1].change + moves[middle].change) / 2;
  const largest = moves.reduce((best, move) => (Math.abs(move.change) > Math.abs(best.change) ? move : best));
  return { count: moves.length, median, lowest: moves[0].change, highest: moves.at(-1).change, largest };
}

const eraBands = {
  id: "eraBands",
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart;
    const eraMarkers = markers.filter((marker) => marker.kind === "era");
    const starts = commits.some((commit) => commit.era) ? [{ index: 0, text: commits[0]?.era ?? "" }, ...eraMarkers.map((marker) => ({ index: order.get(marker.sha), text: marker.text }))] : [];
    starts.forEach((start, band) => {
      const end = starts[band + 1]?.index ?? commits.length;
      const left = Math.max(chartArea.left, scales.x.getPixelForValue(start.index - 0.5));
      const right = Math.min(chartArea.right, scales.x.getPixelForValue(end - 0.5));
      if (right <= left) return;
      ctx.save();
      if (band % 2 === 0) {
        ctx.fillStyle = css("--band");
        ctx.fillRect(left, chartArea.top, right - left, chartArea.bottom - chartArea.top);
      }
      ctx.fillStyle = css("--muted");
      ctx.font = "500 11px " + css("--sans");
      ctx.fillText(start.text, left + 4, chartArea.top + 12);
      ctx.restore();
    });
    for (const marker of markers.filter((marker) => marker.kind !== "era")) {
      const x = scales.x.getPixelForValue(order.get(marker.sha) - 0.5);
      if (x < chartArea.left || x > chartArea.right) continue;
      ctx.save();
      ctx.strokeStyle = css("--muted");
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.fillStyle = css("--muted");
      ctx.font = "500 11px " + css("--sans");
      ctx.fillText(marker.text, x + 4, chartArea.bottom - 6);
      ctx.restore();
    }
  }
};

const ranges = {
  id: "ranges",
  beforeDatasetsDraw(chart) {
    const { ctx, scales } = chart;
    for (const { x, summary } of chart.data.datasets[0].data) {
      ctx.save();
      ctx.strokeStyle = toneColour(summary.median);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(scales.x.getPixelForValue(x), scales.y.getPixelForValue(towardsChange(summary.lowest)));
      ctx.lineTo(scales.x.getPixelForValue(x), scales.y.getPixelForValue(towardsChange(summary.highest)));
      ctx.stroke();
      ctx.restore();
    }
  }
};

const commitAxis = () => ({
  type: "linear",
  min: -0.5,
  max: commits.length - 0.5,
  grid: { display: false },
  afterBuildTicks: (axis) => {
    axis.ticks = Array.from(commits, (_, index) => ({ value: index }));
  },
  ticks: { autoSkip: true, maxRotation: 0, callback: (value) => labelOf(value) }
});

function themeCharts() {
  Chart.defaults.color = css("--muted");
  Chart.defaults.borderColor = css("--grid");
  Chart.defaults.font.family = css("--sans");
}

let changesChart;
function renderChanges() {
  changesChart?.destroy();
  const compared = changes.flatMap((commit) => {
    const summary = summaryOf(commit);
    return summary ? [{ x: order.get(commit.sha), y: towardsChange(summary.median), commit, summary }] : [];
  });
  const low = Math.min(-LEAST_CHANGE_SHOWN, ...compared.map(({ summary }) => summary.lowest));
  const high = Math.max(LEAST_CHANGE_SHOWN, ...compared.map(({ summary }) => summary.highest));
  const ticks = CHANGE_TICKS.filter((tick) => tick >= low && tick <= high);
  changesChart = new Chart(document.getElementById("changes-chart"), {
    type: "scatter",
    data: {
      datasets: [{
        data: compared,
        pointRadius: 4,
        pointHoverRadius: 6,
        pointBackgroundColor: (context) => toneColour(context.raw?.summary.median ?? 0),
        pointBorderWidth: 0
      }]
    },
    options: {
      parsing: false,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: commitAxis(),
        y: {
          min: towardsChange(low) * 1.05,
          max: towardsChange(high) * 1.05,
          afterBuildTicks: (axis) => {
            axis.ticks = ticks.map((tick) => ({ value: towardsChange(tick) }));
          },
          ticks: { callback: (value) => (value === 0 ? "0" : wholePercent.format(fromChange(value))) },
          grid: { color: (context) => (context.tick?.value === 0 ? css("--muted") : css("--grid")) },
          title: { display: true, text: "change from the commit before" }
        }
      },
      onClick: (event, elements, chart) => {
        const element = elements[0];
        if (element) open(event, chart.data.datasets[0].data[element.index].commit);
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: (items) => items[0].raw.commit.subject,
            label: ({ raw: { commit, summary } }) => [
              short(commit.sha) + " · " + commit.release + eraText(commit.era),
              "Median " + percent.format(summary.median) + ", from " + percent.format(summary.lowest) + " to " + percent.format(summary.highest) + ", over " + summary.count + " scenarios",
              "Largest: " + percent.format(summary.largest.change) + ", " + scenarioLabel(summary.largest),
              "Since " + short(commit.since),
              "Click for the commit" + (commit.pr ? ", shift-click for #" + commit.pr : "")
            ]
          }
        }
      }
    },
    plugins: [eraBands, ranges]
  });
}

function relative(points) {
  const reference = points.findLast((p) => p.position <= referencePosition) ?? points[0];
  return points.map((p) => ({ x: order.get(p.sha), y: p.cycles / reference.cycles, point: p, reference }));
}

const benchmarkCharts = [];
function renderBenchmarks() {
  for (const instance of benchmarkCharts.splice(0)) instance.destroy();
  const root = document.getElementById("charts");
  root.replaceChildren();
  for (const [group, inGroup] of Map.groupBy(charts, (chart) => chart.group)) {
    if (group) root.append(Object.assign(document.createElement("h3"), { textContent: group }));
    const grid = Object.assign(document.createElement("div"), { className: "grid" });
    root.append(grid);
    for (const chart of inGroup) {
      const card = Object.assign(document.createElement("div"), { className: "card" });
      const box = Object.assign(document.createElement("div"), { className: "chart-box" });
      const canvas = document.createElement("canvas");
      box.append(canvas);
      card.append(Object.assign(document.createElement("h4"), { textContent: chart.title }), box);
      grid.append(card);
      const series = chart.series.filter((s) => shown.has(s.scenario)).toSorted((x, y) => scenarios.indexOf(x.scenario) - scenarios.indexOf(y.scenario));
      const gaps = chart.gaps.filter((gap) => !gap.scenario || shown.has(gap.scenario));
      benchmarkCharts.push(new Chart(canvas, {
        type: "line",
        data: {
          datasets: [
            ...series.map((s) => ({
              label: s.scenario,
              data: relative(s.points),
              borderColor: colourOf(s.scenario),
              backgroundColor: colourOf(s.scenario),
              borderWidth: 1.75,
              pointRadius: 2
            })),
            ...(gaps.length > 0 ? [{
              label: "no point",
              type: "scatter",
              data: gaps.map((gap) => ({ x: order.get(gap.sha), y: 1, gap })),
              pointStyle: "crossRot",
              pointRadius: 6,
              borderColor: css("--bad")
            }] : [])
          ]
        },
        options: {
          parsing: false,
          maintainAspectRatio: false,
          animation: false,
          scales: {
            x: commitAxis(),
            y: {
              ticks: { callback: (value) => ratio.format(value) + "×" },
              grid: { color: (context) => (context.tick?.value === 1 ? css("--muted") : css("--grid")) }
            }
          },
          onClick: (event, elements, instance) => {
            const element = elements[0];
            if (!element) return;
            const raw = instance.data.datasets[element.datasetIndex].data[element.index];
            open(event, raw.point ?? { ...raw.gap, pr: commits[order.get(raw.gap.sha)].pr });
          },
          plugins: {
            legend: { labels: { boxWidth: 14, boxHeight: 3 } },
            tooltip: {
              callbacks: {
                label: (item) => {
                  if (item.raw.gap) return ["No point at " + short(item.raw.gap.sha) + (item.raw.gap.scenario ? ", " + item.raw.gap.scenario : ""), item.raw.gap.reason];
                  const p = item.raw.point;
                  return [
                    item.dataset.label + ": " + item.raw.y.toFixed(4) + "× " + short(item.raw.reference.sha) + "'s cost",
                    short(p.sha) + " " + p.release + eraText(p.era) + (p.pr ? ", #" + p.pr : ""),
                    "simulated cost " + p.cycles.toLocaleString() + ", instructions " + p.instructions.toLocaleString(),
                    "Click for the commit" + (p.pr ? ", shift-click for #" + p.pr : "")
                  ];
                }
              }
            }
          }
        },
        plugins: [eraBands]
      }));
    }
  }
}

function cell(content, className) {
  const td = document.createElement("td");
  td.append(content);
  if (className) td.className = className;
  return td;
}

function link(text, href) {
  return Object.assign(document.createElement("a"), { textContent: text, href, target: "_blank", rel: "noopener" });
}

function note(text, className) {
  const td = cell(text, "note " + (className ?? ""));
  td.colSpan = 4;
  return td;
}

const UNCOMPARED = {
  first: "The first point, so nothing to compare with",
  image: "A new simulation image, so not compared with the commit before"
};

function renderTable() {
  const rows = [...changes.map((commit) => ({ commit })), ...failures.map((failure) => ({ failure }))]
    .toSorted((x, y) => (y.commit ?? y.failure).position - (x.commit ?? x.failure).position);
  document.getElementById("commit-rows").replaceChildren(...rows.map(({ commit, failure }) => {
    const row = commit ?? failure;
    const tr = document.createElement("tr");
    tr.append(
      cell(link(short(row.sha), repository + "/commit/" + row.sha), "mono"),
      cell(row.pr ? link(row.subject, repository + "/pull/" + row.pr) : row.subject),
      cell(commit ? commit.release : "—")
    );
    if (failure) {
      const details = document.createElement("details");
      details.append(Object.assign(document.createElement("summary"), { textContent: "Simulation failed, so no point" }), Object.assign(document.createElement("pre"), { textContent: failure.error }));
      tr.append(note(details, "costlier"));
      return tr;
    }
    if (commit.uncompared) {
      tr.append(note(UNCOMPARED[commit.uncompared]));
      return tr;
    }
    const summary = summaryOf(commit);
    if (!summary) {
      tr.append(note("No scenario shown was measured at both this commit and " + short(commit.since)));
      return tr;
    }
    tr.append(
      ...[summary.median, summary.lowest, summary.highest].map((change) => cell(percent.format(change), "num " + toneOf(change))),
      cell(percent.format(summary.largest.change) === percent.format(0) ? "—" : percent.format(summary.largest.change) + ", " + scenarioLabel(summary.largest), toneOf(summary.largest.change))
    );
    return tr;
  }));
}

function render() {
  themeCharts();
  renderChanges();
  renderBenchmarks();
  renderTable();
}

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
render();
