// A dashboard made in Simple Viz, shown by Simple Budget itself: the shared runtime (simple-viz-to-budget-core/react)
// draws it over the engine in this window, so it works without Simple Viz. Filters, the page shown and parameter
// values are the viewer's and are kept, also when the dashboard is published again.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, History, Home, MoreHorizontal, PencilRuler, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { Canvas } from "simple-viz-to-budget-core/react/Canvas";
import { RuntimeProvider, type Host } from "simple-viz-to-budget-core/react/context";
import { resetFilters, setDash, useDash } from "simple-viz-to-budget-core/react/store";
import { setFormula } from "simple-viz-to-budget-core/calc/compile";
import { comparePackages, parsePackage, type DashboardPackage } from "simple-viz-to-budget-core/package/index";
import { coerceParam, type CalcField, type Parameter } from "simple-viz-to-budget-core/types/charts";
import type { RelationInfo } from "simple-viz-to-budget-core/types/engine";
import { useApp, toast } from "../app/store";
import { api, errorMessage } from "../lib/ipc";
import type { VizRevision, VizSaved, VizSummary, VizUserState } from "../lib/types";
import { Btn, IconBtn, Menu, MenuContent, MenuItem, MenuSep, MenuTrigger, Modal, cx } from "../ui";
import { Empty, Page } from "../ui/page";
import { connector, prepare } from "./connector";

const fileName = (name: string) => `${name.replace(/[^\w .()-]+/g, "-").slice(0, 120) || "Dashboard"}.simpleviz`;

/** Saving a change made here (a restored revision): a conflict means Simple Viz published meanwhile. */
function savedOrConflict(r: VizSaved): boolean {
  if ("saved" in r) return true;
  toast(`This dashboard changed meanwhile (revision ${r.conflict.revision}, by ${r.conflict.savedBy}). Showing that one.`, "error");
  return false;
}

export default function VizDashboard({ summary, picker, banner, footer, onChanged }: { summary: VizSummary; picker?: ReactNode; banner?: ReactNode; footer?: ReactNode; onChanged: (select?: string | null) => void }) {
  const data = useApp((s) => s.data);
  const dark = useApp((s) => s.dark);
  const [pkg, setPkg] = useState<DashboardPackage | null>(null);
  const [params, setParams] = useState<Parameter[]>([]);
  const [calcs, setCalcs] = useState<CalcField[]>([]);
  const [relations, setRelations] = useState<RelationInfo[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [force, setForce] = useState(0);
  const canvasRef = useRef<HTMLDivElement>(null);
  const kept = useRef<VizUserState>({});
  const active = useDash((s) => s.active);

  // The package and the viewer's saved choices.
  useEffect(() => {
    let live = true;
    setPkg(null);
    setError(null);
    api.vizGet(summary.id).then(
      (d) => {
        if (!live) return;
        const { pkg } = parsePackage(d.body);
        const st = (kept.current = d.userState ?? {});
        setParams(pkg.params.map((p) => (st.params && p.name in st.params ? { ...p, value: coerceParam(p, st.params[p.name]) } : p)));
        setCalcs(pkg.calcs);
        setDash({ mode: "view", selected: [], marks: {}, drill: {}, active: pkg.dashboards.some((x) => x.id === st.active) ? st.active! : pkg.home, selections: (st.selections ?? {}) as never });
        setPkg(pkg);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [summary.id, summary.revision]);

  // Its tables, loaded again only when Simple Budget's data changes them.
  useEffect(() => {
    if (!pkg || !data) return;
    let live = true;
    prepare(pkg, data).then(
      (r) => {
        if (!live) return;
        setRelations((cur) => (r.changed || !cur.length ? r.relations : cur));
        if (r.changed) setDataVersion((v) => v + 1);
        setRefreshedAt(Date.now());
        setError(null);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [pkg, data, force]);

  // The viewer's choices, kept a moment after they change.
  useEffect(() => {
    if (!pkg) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const keep = (patch: VizUserState) => {
      kept.current = { ...kept.current, ...patch };
      clearTimeout(t);
      t = setTimeout(() => void api.vizState(summary.id, kept.current).catch(() => {}), 600);
    };
    const off = useDash.subscribe((s, p) => (s.selections !== p.selections || s.active !== p.active) && keep({ active: s.active ?? undefined, selections: s.selections }));
    keepParams.current = (ps) => keep({ params: Object.fromEntries(ps.map((p) => [p.name, p.value])) });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [pkg, summary.id]);
  const keepParams = useRef<(ps: Parameter[]) => void>(() => {});

  const host: Host = useMemo(
    () => ({
      dark,
      openUrl: (url) => setLink(url),
      notify: (m, kind) => toast(m, kind === "error" ? "error" : "info"),
      setParam: (name, value) =>
        setParams((ps) => {
          const next = ps.map((p) => (p.name.toLowerCase() === name.toLowerCase() ? { ...p, value: coerceParam(p, value) } : p));
          keepParams.current(next);
          return next;
        }),
      setSetValues: (name, values) => setCalcs((cs) => cs.map((c) => (c.set && c.name.toLowerCase() === name.toLowerCase() ? { ...c, set: { field: c.set.field, values }, formula: setFormula(c.set.field, values) } : c))),
      refresh: () => setForce((n) => n + 1),
    }),
    [dark],
  );
  const workbook = useMemo(() => (pkg ? { charts: pkg.charts, calcs, params, models: pkg.models, maps: pkg.maps } : null), [pkg, calcs, params]);
  const runtime = useMemo(() => (workbook ? { workbook, relations, dataVersion, connector, host } : null), [workbook, relations, dataVersion, host]);
  const dash = pkg?.dashboards.find((d) => d.id === active) ?? pkg?.dashboards[0];

  const exportFile = async () => {
    try {
      const d = await api.vizGet(summary.id);
      if (await api.saveExport(fileName(summary.name), new TextEncoder().encode(JSON.stringify(JSON.parse(d.body), null, 2)))) toast("Dashboard file saved", "success");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  const edit = () => api.vizEdit(summary.id).then(() => toast("Opening it in Simple Viz…"), (e) => toast(errorMessage(e), "error"));

  const actions = (
    <>
      {picker}
      <IconBtn label="Refresh" onClick={() => setForce((n) => n + 1)}>
        <RefreshCw className="size-4" />
      </IconBtn>
      <Btn size="sm" onClick={edit}>
        <PencilRuler className="size-3.5" /> Edit in Simple Viz
      </Btn>
      <Menu>
        <MenuTrigger asChild>
          <IconBtn label="More">
            <MoreHorizontal className="size-4" />
          </IconBtn>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem icon={<RotateCcw />} onSelect={() => dash && resetFilters(dash.id)}>
            Reset filters
          </MenuItem>
          <MenuItem icon={<History />} onSelect={() => setHistory(true)}>
            History…
          </MenuItem>
          <MenuItem icon={<Home />} onSelect={() => api.vizHome(summary.home ? null : summary.id).then(() => (toast(summary.home ? "Overview shows its own dashboard again" : "Shown on Overview", "success"), onChanged(summary.id)), (e) => toast(errorMessage(e), "error"))}>
            {summary.home ? "Stop showing on Overview" : "Show on Overview"}
          </MenuItem>
          <MenuItem icon={<Download />} onSelect={exportFile}>
            Save as a .simpleviz file…
          </MenuItem>
          <MenuSep />
          <MenuItem icon={<Trash2 />} className="text-danger" onSelect={() => setDeleting(true)}>
            Delete…
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );

  const subtitle = (
    <>
      From Simple Viz · revision {summary.revision} · {refreshedAt ? `updated ${new Date(refreshedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "loading…"}
    </>
  );
  return (
    <Page title={summary.name} subtitle={subtitle} actions={actions} wide>
      {banner}
      {pkg && pkg.dashboards.length > 1 && (
        <div role="tablist" aria-label="Pages" className="mb-3 flex flex-wrap gap-1">
          {pkg.dashboards.map((d) => (
            <button key={d.id} role="tab" aria-selected={d.id === dash?.id} onClick={() => setDash({ active: d.id })} className={cx("rounded-lg px-3 py-1.5 text-[13px]", d.id === dash?.id ? "bg-accent-soft font-medium text-accent-ink" : "text-text-2 hover:bg-panel")}>
              {d.name}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <Empty title="This dashboard can’t be shown" action={<Btn onClick={() => setForce((n) => n + 1)}>Try again</Btn>}>
          {error}
        </Empty>
      ) : runtime && dash ? (
        <div className="h-[calc(100vh-190px)] min-h-[420px] overflow-hidden rounded-xl border border-border bg-panel" aria-label={`Dashboard ${dash.name}`}>
          <RuntimeProvider value={runtime}>
            <Canvas d={dash} edit={false} canvasRef={canvasRef} />
          </RuntimeProvider>
        </div>
      ) : (
        <div className="h-[calc(100vh-190px)] min-h-[420px] animate-pulse rounded-xl border border-border bg-panel" />
      )}
      {footer}
      <Modal
        open={!!link}
        onOpenChange={(o) => !o && setLink(null)}
        title="Open this link?"
        description="A link in this dashboard opens outside Simple Budget."
        footer={
          <>
            <Btn variant="ghost" onClick={() => setLink(null)}>
              Cancel
            </Btn>
            <Btn variant="primary" onClick={() => (api.openLink(link!).catch((e) => toast(errorMessage(e), "error")), setLink(null))}>
              Open
            </Btn>
          </>
        }
      >
        <p className="break-all rounded-lg bg-panel px-3 py-2 font-mono text-[12px]">{link}</p>
      </Modal>
      <Modal
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete “${summary.name}”?`}
        description="It leaves your dashboards. Publishing it again from Simple Viz brings it back, with its history."
        footer={
          <>
            <Btn variant="ghost" onClick={() => setDeleting(false)}>
              Cancel
            </Btn>
            <Btn variant="danger" onClick={() => api.vizDelete(summary.id).then(() => (setDeleting(false), onChanged(null)), (e) => toast(errorMessage(e), "error"))}>
              Delete
            </Btn>
          </>
        }
      />
      {history && <HistoryDialog summary={summary} close={() => setHistory(false)} restored={() => (setHistory(false), onChanged(summary.id))} />}
    </Page>
  );
}

function HistoryDialog({ summary, close, restored }: { summary: VizSummary; close: () => void; restored: () => void }) {
  const [revs, setRevs] = useState<VizRevision[] | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [changes, setChanges] = useState<string[] | null>(null);
  useEffect(() => {
    api.vizHistory(summary.id).then(setRevs, (e) => toast(errorMessage(e), "error"));
  }, [summary.id]);
  useEffect(() => {
    if (pick === null) return;
    setChanges(null);
    Promise.all([api.vizRevision(summary.id, pick), api.vizGet(summary.id)]).then(
      ([old, cur]) => setChanges(comparePackages(parsePackage(cur.body).pkg, parsePackage(old).pkg)),
      (e) => toast(errorMessage(e), "error"),
    );
  }, [pick, summary.id]);
  const restore = async () => {
    try {
      if (savedOrConflict(await api.vizRestore(summary.id, pick!))) toast(`Revision ${pick} restored`, "success");
      restored();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="History"
      description="Every time this dashboard was published or changed here. Restoring makes an earlier revision the current one, as a new revision."
      width={560}
      footer={
        <>
          <Btn variant="ghost" onClick={close}>
            Close
          </Btn>
          <Btn variant="primary" disabled={pick === null || pick === summary.revision} onClick={restore}>
            Restore revision {pick ?? ""}
          </Btn>
        </>
      }
    >
      <div className="grid max-h-[50vh] grid-cols-[220px_1fr] gap-3 overflow-hidden">
        <ul aria-label="Revisions" className="overflow-y-auto">
          {revs?.map((r) => (
            <li key={r.revision}>
              <button onClick={() => setPick(r.revision)} className={cx("w-full rounded-lg px-2.5 py-1.5 text-left text-[12.5px]", pick === r.revision ? "bg-accent-soft text-accent-ink" : "hover:bg-panel")}>
                <span className="font-medium">Revision {r.revision}</span>
                {r.revision === summary.revision && <span className="text-text-3"> · current</span>}
                <span className="block text-[11.5px] text-text-3">
                  {new Date(r.savedAt).toLocaleString()} · {r.savedBy}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="overflow-y-auto text-[12.5px]">
          {pick === null ? (
            <p className="text-text-3">Choose a revision to see how it differs from the current one.</p>
          ) : !changes ? null : changes.length ? (
            <ul aria-label="Differences" className="list-disc space-y-1 pl-4">
              {changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="text-text-3">The same as the current revision.</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
